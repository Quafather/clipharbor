import { api, config, mediaName } from './api.js'
import { allowed, needsFetch } from './media.js'

const store = chrome.storage.local
const active = t => t && !['done', 'failed', 'cancelled'].includes(t.stage)
const save = task => store.set({task})
const read = async () => (await store.get('task')).task
const part = t => t.items[t.index]
let queue = Promise.resolve()

function serial(fn) {
  const result = queue.then(fn)
  queue = result.catch(() => {})
  return result
}

const ruleId = 801
const message = (op, data = {}) => chrome.runtime.sendMessage({to:'offscreen', op, ...data})
async function release() {
  await chrome.declarativeNetRequest.updateSessionRules({removeRuleIds:[ruleId]})
  if (await chrome.offscreen.hasDocument()) {
    await message('release').catch(() => {})
    await chrome.offscreen.closeDocument().catch(() => {})
  }
}

async function prepare(t) {
  const p = part(t)
  const requestHeaders = []
  for (const header of ['referer','origin']) {
    if (p.headers?.[header]) {
      const value = allowed(p.headers[header])
      requestHeaders.push({header, operation:'set', value:header === 'origin' ? value.origin : value.href})
    }
  }
  if (requestHeaders.length) {
    const origin = allowed(p.url).origin
    await chrome.declarativeNetRequest.updateSessionRules({removeRuleIds:[ruleId], addRules:[{
      id:ruleId, action:{type:'modifyHeaders', requestHeaders},
      condition:{initiatorDomains:[chrome.runtime.id], urlFilter:'|' + origin + '/', resourceTypes:['xmlhttprequest']}
    }]})
  }
  if (!await chrome.offscreen.hasDocument()) {
    await chrome.offscreen.createDocument({url:'offscreen.html', reasons:['BLOBS'],
      justification:'将单条媒体轨道的分片写到本机临时文件，交给浏览器保存'})
  }
  t.transfer = crypto.randomUUID()
  t.stage = 'fetching'
  await save(t)
  await message('start', {id:t.transfer, part:p})
}

function filename(t, ext) {
  const base = mediaName(t.title, ext)
  if (t.items.length === 1) return base
  const stem = base.slice('ClipHarbor/'.length, -(ext.length + 1))
  const suffix = t.index > 1 || (t.index === 1 && t.firstExt === ext && ext !== 'webm') ? '.audio-' + t.index : ''
  const type = part(t).audio && ext === 'webm' ? 'weba' : ext
  return 'ClipHarbor/' + stem + '/' + stem + suffix + '.' + type
}

async function download(t, url, ext) {
  if (!t.index) t.firstExt = ext
  const browserId = await chrome.downloads.download({url, filename:filename(t, ext), conflictAction:'uniquify'})
  Object.assign(t, {browserId, stage:'saving', received:0, total:0})
  await save(t)
}

async function finish(t, stage, error) {
  await chrome.alarms.clear('watch')
  await release()
  const {title, route, reasons, completed, count} = t
  await save({title, route, reasons, completed, count, stage, error})
}

async function server(t, reason) {
  await release()
  const p = part(t)
  t.transfer = null
  t.browserId = null
  t.reasons.push(p.label + '：' + reason)
  t.route = 'B · 后端中转'
  t.stage = 'preparing'
  await save(t)
  const data = {url:t.url, key:t.key}
  if (p.id) data.trackId = p.id
  const {id} = await api('/api/jobs', 'POST', data)
  t.id = id
  await save(t)
}

const cancelled = e => /cancel|取消|abort/i.test(e.message)
const remote = code => /^(NETWORK_|SERVER_)/.test(code || '')

async function attempt(t) {
  const p = part(t)
  Object.assign(t, {id:null, browserId:null, transfer:null, stage:'starting', retries:0,
    received:0, total:0, label:p.label, route:'A · 浏览器直下'})
  await save(t)
  if (t.force) return server(t, '手动选择后端')
  if (!p.url) return server(t, p.reason || '没有可用媒体地址')
  try { allowed(p.url) } catch (e) { return server(t, e.message) }
  if (needsFetch(p)) {
    try { return await prepare(t) }
    catch (e) {
      await release()
      t.transfer = null
      if (cancelled(e)) return finish(t,'cancelled')
      if (p.kind !== 'file') return server(t, '浏览器无法启动分片读取')
    }
  }
  try { await download(t, p.url, p.ext) }
  catch (e) {
    if (cancelled(e)) return finish(t, 'cancelled')
    if (/NETWORK_|SERVER_|network error|failed to fetch/i.test(e.message)) return server(t, '直连网络请求失败')
    throw e
  }
}

async function begin({url, title, row, items, force}) {
  if (active(await read())) return
  await config()
  if (!items?.length) throw Error('请重新解析链接')
  const t = {url, title, key:row.key, force, items, index:0, completed:0, count:items.length, reasons:[]}
  await release()
  await chrome.alarms.create('watch', {periodInMinutes:0.5})
  await attempt(t)
}

async function advance(t) {
  if (t.transfer) await release()
  t.completed = ++t.index
  if (t.index < t.count) return attempt(t)
  t.route = t.reasons.length === 0 ? 'A · 浏览器直下' : t.reasons.length === t.count ? 'B · 后端中转' : 'A + B · 分轨下载'
  await finish(t, 'done')
}

async function transfer(msg) {
  const t = await read()
  if (!active(t) || !msg.id || t.transfer !== msg.id || t.stage !== 'fetching') return
  if (msg.error) {
    if (msg.local) return finish(t, 'failed', msg.error)
    if (part(t).kind === 'file' && /Failed to fetch/i.test(msg.error)) {
      await release()
      t.transfer = null
      return download(t, part(t).url, part(t).ext)
    }
    return server(t, msg.error)
  }
  if (msg.blob) return download(t, msg.blob, msg.ext)
  await save({...t, received:msg.received, total:msg.total})
}

async function poll() {
  const t = await read()
  if (!active(t)) return chrome.alarms.clear('watch')
  if (!t.items) return finish(t, 'failed', '扩展已升级，请检查浏览器下载记录')
  if (t.stage === 'fetching') {
    if (await chrome.offscreen.hasDocument() && await message('status') === t.transfer) return
    await release()
    return attempt(t)
  }
  if (t.browserId != null) {
    const [d] = await chrome.downloads.search({id:t.browserId})
    if (!d || d.error === 'USER_CANCELED') return finish(t, 'cancelled')
    if (d.state === 'complete') {
      if (!t.id && !t.transfer && (/^(text\/html|application\/json)/i.test(d.mime || '') || d.fileSize === 0)) {
        return server(t, '直链返回网页或空文件')
      }
      return advance(t)
    }
    if (d.state === 'interrupted') {
      if (!t.id && !t.transfer && remote(d.error)) return server(t, '直下失败 ' + d.error)
      return finish(t, 'failed', '下载中断 · ' + (d.error || '请重试'))
    }
    return save({...t, received:d.bytesReceived, total:d.totalBytes})
  }
  if (!t.id) return finish(t, 'failed', '任务启动中断，请重新解析')
  const job = '/api/jobs/' + t.id
  let info, ticket
  try {
    info = await api(job)
    if (info.stage === 'failed') return finish(t, 'failed', info.error)
    if (info.stage !== 'ready') return save({...t, ...info, retries:0})
    ticket = await api(job + '/ticket', 'POST', {})
  } catch (e) {
    if (t.retries++ < 3) return save(t)
    throw e
  }
  const {endpoint} = await config()
  await download(t, endpoint + ticket.path, info.filename.split('.').pop())
}

async function cancel() {
  const t = await read()
  if (!active(t)) return
  if (t.browserId != null) await chrome.downloads.cancel(t.browserId).catch(() => {})
  if (t.id) await api('/api/jobs/' + t.id, 'DELETE').catch(() => {})
  await finish(t, 'cancelled')
}

function dispatch(fn) {
  return serial(async () => {
    try { await fn() }
    catch (e) {
      const t = await read()
      if (active(t)) await finish(t, cancelled(e) ? 'cancelled' : 'failed', e.message)
      return {error:e.message}
    }
    return {ok:true}
  })
}

chrome.runtime.onMessage.addListener((msg, sender, respond) => {
  if (sender.id !== chrome.runtime.id || msg.to === 'offscreen') return
  const actions = {begin:() => begin(msg), poll, cancel, transfer:() => transfer(msg), dismiss:async () => {
    if (!active(await read())) await store.remove('task')
  }}
  if (!Object.hasOwn(actions, msg.action)) return
  dispatch(actions[msg.action]).then(respond)
  return true
})
chrome.alarms.onAlarm.addListener(a => { if (a.name === 'watch') dispatch(poll) })
chrome.downloads.onChanged.addListener(d => {
  if (d.state) dispatch(async () => {
    if ((await read())?.browserId === d.id) await poll()
  })
})
chrome.runtime.onStartup.addListener(() => dispatch(async () => {
  if (active(await read())) {
    await chrome.alarms.create('watch', {periodInMinutes:0.5})
    await poll()
  } else await release()
}))
