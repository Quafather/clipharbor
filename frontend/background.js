import { api, config, mediaName } from './api.js'
import { allowed, needsFetch } from './media.js'
import { defaults, finished, summarize } from './jobs.js'

const store = chrome.storage.local, session = chrome.storage.session
store.setAccessLevel({accessLevel:'TRUSTED_CONTEXTS'})
const message = (op, data = {}) => chrome.runtime.sendMessage({to:'offscreen', op, ...data})
const cancelled = e => /cancel|取消|abort/i.test(e.message)
const remote = code => /^(NETWORK_|SERVER_)/.test(code || '')
let queue = Promise.resolve()
let jobs, prefs, oldState
let tick
const all = () => jobs.flatMap(t => t.tracks)
const source = async t => (await session.get(t.uid))[t.uid]
const snapshot = t => {
  if (!t) return null
  const {url, ...view} = t
  return view
}

async function persist() {
  const active = jobs.filter(t => !finished(t))
  const selected = active.at(-1) || jobs.at(-1)
  const state = JSON.stringify(jobs)
  if (state !== oldState) {
    await store.set({jobs, task:snapshot(selected)})
    oldState = state
    await chrome.action.setBadgeText({text:active.length ? String(active.length) : ''})
  }
  if (active.length) {
    if (!await chrome.alarms.get('watch')) await chrome.alarms.create('watch',{periodInMinutes:0.5})
    if (!tick) tick = setInterval(pollOnce, 1500)
  } else {
    clearInterval(tick)
    tick = null
    await chrome.alarms.clear('watch')
    if (await chrome.offscreen.hasDocument()) await chrome.offscreen.closeDocument().catch(() => {})
  }
}

async function release(p) {
  if (p.rule) {
    await chrome.declarativeNetRequest.updateSessionRules({removeRuleIds:[p.rule]})
    delete p.rule
    delete p.headerKey
  }
  if (p.transfer && await chrome.offscreen.hasDocument()) {
    await message('release',{id:p.transfer}).catch(() => {})
  }
  delete p.transfer
}

async function prepare(p, item) {
  const requestHeaders = []
  for (const header of ['referer','origin']) {
    if (item.headers?.[header]) {
      const value = allowed(item.headers[header])
      requestHeaders.push({header, operation:'set', value:header === 'origin' ? value.origin : value.href})
    }
  }
  const origin = allowed(item.url).origin
  const key = JSON.stringify(requestHeaders)
  // Two requests to the same CDN with different referrers must not share a rule.
  if (all().some(x => x.transfer && x.host === origin && x.headerKey !== key)) return
  p.host = origin
  p.headerKey = key
  if (requestHeaders.length) {
    let rule = 801
    while (all().some(x => x.rule === rule)) rule++
    await chrome.declarativeNetRequest.updateSessionRules({removeRuleIds:[rule], addRules:[{
      id:rule, action:{type:'modifyHeaders', requestHeaders},
      condition:{initiatorDomains:[chrome.runtime.id], urlFilter:'|' + origin + '/', resourceTypes:['xmlhttprequest']}
    }]})
    p.rule = rule
  }
  if (!await chrome.offscreen.hasDocument()) {
    await chrome.offscreen.createDocument({url:'offscreen.html', reasons:['BLOBS'],
      justification:'并行下载媒体分片并按顺序保存到各自的临时文件'})
  }
  p.transfer = crypto.randomUUID()
  p.stage = 'fetching'
  await message('start', {id:p.transfer, part:item, options:prefs})
}

function filename(t,p,ext) {
  const base = mediaName(t.title, ext)
  if (t.tracks.length === 1) return base
  const stem = base.slice('ClipHarbor/'.length, -(ext.length + 1))
  const type = p.audio && ext === 'webm' ? 'weba' : ext
  const suffix = p.index > 1 || (p.index === 1 && type === (t.tracks[0].savedExt || t.tracks[0].ext)) ? '.audio-' + p.index : ''
  return 'ClipHarbor/' + stem + '/' + stem + suffix + '.' + type
}

function measure(p, received, total) {
  const now = Date.now()
  if (total > 0) p.total = total
  if (received >= 0) p.received = received
  if (!p.sampleAt || now - p.sampleAt >= 500) {
    const current = Math.max(0, (p.received - p.previous) * 1000 / (now - p.sampleAt)) || 0
    p.speed = current ? Math.round((p.speed || current)*0.35 + current*0.65) : 0
    p.sampleAt = now
    p.previous = p.received
  }
}

async function download(t, p, url, ext) {
  p.browserId = await chrome.downloads.download({url, filename:filename(t,p,ext), conflictAction:'uniquify'})
  p.savedExt = ext
  p.stage = 'saving'
  p.speed = 0
  if (!p.transfer) {
    p.received = p.previous = 0
    p.sampleAt = Date.now()
  }
}

async function end(p,stage,error) {
  await release(p)
  Object.assign(p,{stage,error,speed:0})
  delete p.host
  delete p.headerKey
  delete p.job
}

async function server(p, reason) {
  await release(p)
  Object.assign(p,{browserId:null, stage:'server', reason, speed:0, received:0})
}

async function attempt(t,p,item) {
  if (t.force) return server(p,'手动选择后端')
  if (!item.url) return server(p,item.reason || '没有可用媒体地址')
  try { allowed(item.url) } catch (e) { return server(p,e.message) }
  const accelerate = prefs.threads !== 1 && (!item.size || item.size > 2097152) && t.range
  if (needsFetch(item) || accelerate) {
    try { return await prepare(p,item) }
    catch (e) {
      await release(p)
      if (cancelled(e)) throw e
      if (item.kind !== 'file') return server(p,'浏览器无法启动分片读取')
    }
  }
  try { await download(t,p,item.url,item.ext) }
  catch (e) {
    if (/NETWORK_|SERVER_|network error|failed to fetch/i.test(e.message)) return server(p,'直连网络请求失败')
    throw e
  }
}

async function startServer(t,p) {
  const data = {url:t.url,key:t.key}
  if (p.id) data.trackId = p.id
  try {
    const {id} = await api('/api/jobs','POST',data)
    Object.assign(p,{stage:'preparing',job:id,errors:0})
  } catch (e) {
    if (e.status === 429) { p.after = Date.now()+5000; return }
    throw e
  }
}

async function check(t,p) {
  if (p.browserId != null) {
    const [d] = await chrome.downloads.search({id:p.browserId})
    if (!d || d.error === 'USER_CANCELED') return end(p,'cancelled')
    if (d.state === 'complete') {
      if (!p.job && !p.transfer && (/^(text\/html|application\/json)/i.test(d.mime || '') || d.fileSize === 0)) {
        return server(p,'直链返回网页或空文件')
      }
      p.total = p.received = d.fileSize > 0 ? d.fileSize : d.bytesReceived || p.received || p.total
      return end(p,'done')
    }
    if (d.state === 'interrupted') {
      if (!p.job && !p.transfer && remote(d.error)) return server(p,'直下失败 ' + d.error)
      return end(p,'failed','下载中断 · '+(d.error || '请重试'))
    }
    if (!p.transfer) measure(p,d.bytesReceived,d.totalBytes)
    return
  }
  if (!p.job) return
  const job = '/api/jobs/'+p.job
  let info,ticket
  try {
    info = await api(job)
    if (info.stage === 'failed') return end(p,'failed',info.error)
    if (info.stage !== 'ready') {
      p.stage = info.stage
      p.errors = 0
      measure(p,info.received,info.total)
      return
    }
    ticket = await api(job+'/ticket','POST',{})
  } catch (e) {
    if (++p.errors <= 3) return
    throw e
  }
  const {endpoint} = await config()
  await download(t,p,endpoint+ticket.path,info.filename.split('.').pop())
}

async function guard(p,fn) {
  try { await fn() }
  catch(e) { await end(p, cancelled(e) ? 'cancelled' : 'failed', e.message) }
}

async function transfer(msg) {
  if (!msg.id) return
  for (const t of jobs) {
    const p = t.tracks.find(x => x.transfer === msg.id && x.stage === 'fetching')
    if (!p) continue
    return guard(p,async () => {
      if (msg.error) {
        if (msg.local) return end(p,'failed',msg.error)
        const item = (await source(t))?.[p.index]
        if (item?.kind === 'file' && /Failed to fetch/i.test(msg.error)) {
          await release(p)
          p.threads = 1
          return download(t,p,item.url,item.ext)
        }
        return server(p,msg.error)
      }
      p.threads = msg.threads
      p.retries = msg.retries
      measure(p,msg.received,msg.total)
      if (msg.blob) {
        p.total = msg.received
        await download(t,p,msg.blob,msg.ext)
      }
    })
  }
}

async function schedule() {
  for (const t of jobs) {
    if (finished(t)) continue
    if (t.stage === 'queued') {
      if (jobs.filter(x => x.stage === 'running').length >= prefs.parallel) continue
      t.stage = 'running'
    }
    const pending = t.tracks.filter(p => p.stage === 'pending')
    if (pending.length) {
      const items = await source(t)
      for (const p of pending) {
        if (t.tracks.filter(x => x.stage === 'fetching').length >= 3) break
        if (!items?.[p.index]) await end(p,'failed','原始链接已失效，请重试')
        else await guard(p, () => attempt(t,p,items[p.index]))
      }
    }
    for (const p of t.tracks) {
      if (p.stage === 'server' && !(p.after > Date.now()) && !all().some(x => x.job && x.browserId == null)) {
        await guard(p, () => startServer(t,p))
      }
    }
    summarize(t)
    if (finished(t)) {
      t.ended = Date.now()
      await session.remove(t.uid)
      if (t.stage === 'done') delete t.url
    }
  }
  if (jobs.some(t => t.stage === 'queued') && jobs.filter(t => t.stage === 'running').length < prefs.parallel) {
    return schedule()
  }
  const history = jobs.filter(finished)
  if (history.length > 100) jobs = jobs.filter(t => !history.slice(0,-100).includes(t))
}

function track(item,index) {
  return {id:item.id,index,ext:item.ext,label:item.label,audio:item.audio,stage:'pending',total:item.size || 0,received:0}
}

async function begin({url,title,row,items,force,range,site}) {
  await config()
  if (!items?.length) throw Error('请重新解析链接')
  const uid = crypto.randomUUID()
  await session.set({[uid]:items})
  jobs.push(summarize({uid,url,title,key:row.key,site,force,range,stage:'queued',created:Date.now(),tracks:items.map(track)}))
}

async function cancel(t) {
  if (!t || finished(t)) return
  for (const p of t.tracks.filter(x => !finished(x))) {
    if (p.browserId != null) await chrome.downloads.cancel(p.browserId).catch(() => {})
    if (p.job) await api('/api/jobs/'+p.job,'DELETE').catch(() => {})
    await end(p,'cancelled')
  }
}

async function retry(t,items,range) {
  if (!t || !finished(t) || !t.url) throw Error('任务不可重试')
  await session.set({[t.uid]:items})
  t.tracks = t.tracks.map((p,i) => p.stage === 'done' ? p : track(items[i],i))
  Object.assign(t,{stage:'queued',range,error:null,ended:null})
}

async function handle(m) {
  if (!jobs) jobs = (await store.get('jobs')).jobs || []
  prefs = {...defaults,...(await store.get('preferences')).preferences}
  const t = m.uid ? jobs.find(t => t.uid === m.uid) : jobs.filter(x => !finished(x)).at(-1) || jobs.at(-1)
  switch (m.action) {
    case 'begin': await begin(m); break
    case 'cancel': await cancel(t); break
    case 'retry': await retry(t,m.items,m.range); break
    case 'clear': jobs = jobs.filter(x => !finished(x)); break
    case 'dismiss': if (t && finished(t)) jobs = jobs.filter(x => x !== t); break
    case 'transfer': await transfer(m); break
    case 'poll': {
      const live = all().some(p => p.stage === 'fetching') && await chrome.offscreen.hasDocument()
        ? await message('status').catch(() => null) : []
      for (const job of jobs.filter(x => x.stage === 'running')) {
        for (const p of job.tracks.filter(x => !finished(x))) {
          if (m.browserId != null && p.browserId !== m.browserId) continue
          if (p.stage === 'fetching' && live && !live.includes(p.transfer)) {
            await end(p,'failed','浏览器下载环境已关闭，请重试')
          } else await guard(p, () => check(job,p))
        }
      }
      break
    }
    default: return
  }
  await schedule()
  await persist()
}

let pollRequest
function pollOnce() {
  if (!pollRequest) pollRequest = dispatch({action:'poll'}).finally(() => {pollRequest = null})
  return pollRequest
}

function dispatch(m) {
  const result = queue.then(() => handle(m))
  queue = result.catch(() => {})
  return result.then(() => ({ok:true}), e => ({error:e.message}))
}

chrome.runtime.onMessage.addListener((msg,sender,respond) => {
  if (sender.id !== chrome.runtime.id || msg.to === 'offscreen') return
  if (msg.action === 'checkButtons') {
    store.get('preferences').then(({preferences}) => respond(preferences?.buttons !== false))
    return true
  }
  if (msg.action === 'player' && sender.tab && /^https?:\/\//.test(sender.url)) {
    const id = crypto.randomUUID()
    session.set({[id]:sender.url}).then(() => chrome.windows.create({
      url:chrome.runtime.getURL('popup.html?player='+id),type:'popup',width:430,height:680
    })).then(() => respond(true), () => respond(false))
    return true
  }
  if (!sender.url?.startsWith(chrome.runtime.getURL(''))) return
  const request = msg.action === 'poll' ? pollOnce() : dispatch(msg)
  request.then(respond)
  return true
})
chrome.alarms.onAlarm.addListener(a => { if (a.name === 'watch') pollOnce() })
chrome.downloads.onChanged.addListener(d => { if (d.state) dispatch({action:'poll',browserId:d.id}) })
chrome.runtime.onStartup.addListener(() => dispatch({action:'poll'}))
chrome.runtime.onInstalled.addListener(() => dispatch({action:'poll'}))
