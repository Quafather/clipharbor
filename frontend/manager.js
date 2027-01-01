import { api } from './api.js'
import { bytes, defaults, finished, speed, stages } from './jobs.js'
import { plan, permissionsFor } from './media.js'

const $ = id => document.getElementById(id)
const paths = {
  all:'M3 4h7v7H3zM14 4h7v7h-7zM3 15h7v6H3zM14 15h7v6h-7z',
  running:'M12 3v12m-5-5 5 5 5-5M3 16v4h18v-4',
  queued:'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M12 7v5l4 2',
  done:'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M8 12l3 3 6-6',
  cancelled:'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M9 9l6 6m0-6-6 6',
  failed:'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M12 7v6m0 3v.1',
  settings:'M3 6h5m5 0h8M3 18h9m5 0h4M8 4h5v4H8zM12 16h5v4h-5z',
  server:'M3 4h18v6H3zM3 14h18v6H3zM7 7h1M7 17h1',
  plus:'M12 4v16M4 12h16', search:'M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0m-2 5 6 6',
  trash:'M3 6h18M5 6l1 15h12l1-15M9 6V3h6v3M10 10v7m4-7v7',
  video:'M3 4h18v16H3zM10 8l6 4-6 4z', audio:'M9 17V6l11-3v11M9 17a3 3 0 1 1-6 0 3 3 0 1 1 6 0M20 14a3 3 0 1 1-6 0 3 3 0 1 1 6 0'
}
function icon(name) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg','svg')
  for (const [key,value] of Object.entries({viewBox:'0 0 24 24',stroke:'currentColor','stroke-width':'1.8',
    'stroke-linecap':'round','stroke-linejoin':'round',fill:'none','aria-hidden':'true'})) svg.setAttribute(key,value)
  const path = document.createElementNS(svg.namespaceURI,'path')
  path.setAttribute('d',paths[name])
  svg.append(path)
  return svg
}
function el(tag, text = '', cls = '') {
  const node = document.createElement(tag)
  node.className = cls
  node.textContent = text
  return node
}
let timer
function notify(text) {
  $('note').hidden = false
  $('note').textContent = text
  clearTimeout(timer)
  timer = setTimeout(() => { $('note').hidden = true }, 4000)
}
function button(text, run) {
  const btn = el('button',text)
  btn.onclick = async () => {
    btn.disabled = true
    try { await run() } catch(e) { notify(e.message) }
    finally { btn.disabled = false }
  }
  return btn
}
async function send(action,uid,data = {}) {
  const result = await chrome.runtime.sendMessage({action,uid,...data})
  if (result?.error) throw Error(result.error)
}
let jobs = [], current = 'all', settings = defaults
const filters = {all:'全部任务', running:'下载中', queued:'等待中', done:'已完成', failed:'失败', cancelled:'已取消'}
const pending = new Set()
for (const item of document.querySelectorAll('[data-icon]')) item.prepend(icon(item.dataset.icon))
for (const [key,value] of Object.entries(filters)) {
  const b = button(value, () => {current=key; render()})
  b.dataset.key = key
  b.prepend(icon(key))
  b.append(el('b'))
  $('filters').append(b)
}

async function retry(t) {
  if (pending.has(t.uid)) return
  pending.add(t.uid)
  notify('正在重新解析，仅重试未完成的文件…')
  try {
    const info = await api('/api/parse','POST',{url:t.url})
    const row = info.formats.find(f => f.key === t.key)
    if (!row) throw Error('原清晰度已不可用，请新建下载')
    const tracks = plan(info,row,t.tracks.filter(p => p.audio).map(p => p.id))
    const items = t.tracks.map(p => {
      if (p.stage === 'done') return null
      const f = tracks.find(x => x.id === p.id && !!x.audio === !!p.audio)
      if (!f) throw Error('原轨道已变化，请重新选择格式')
      return f
    })
    const origins = permissionsFor(items.filter(Boolean),settings.threads !== 1)
    const range = !t.force && origins.length > 0 && await chrome.permissions.contains({origins})
    await send('retry',t.uid,{items,range})
    current = 'all'
    notify('已重新加入队列')
  } finally {pending.delete(t.uid); render()}
}

function card(t) {
  const article = el('article')
  article.dataset.uid = t.uid
  const title = el('div','','title'), tile = el('div','','tile'), name = el('div','','name')
  tile.append(icon(t.key === 'audio' ? 'audio' : 'video'))
  const heading = el('strong',t.title)
  heading.title = t.title
  const sub = el('div','','detail')
  const quality = {source:'原始格式',audio:'仅音频'}[t.key] || t.key.split('-')[0]+'p'
  for (const value of [t.site,quality,t.route,new Date(t.created).toLocaleString('zh-CN',{hour12:false})]) {
    if (value) sub.append(el('span',value))
  }
  name.append(heading,sub)
  title.append(tile,name,el('span',filters[t.stage],'badge '+t.stage))
  article.append(title)
  const actions = el('div','','actions')
  for (const p of t.tracks) {
    const row = el('div','','track')
    const bar = el('progress')
    bar.max = 100
    const rate = speed(p)
    const pct = p.stage === 'done' ? 100 : p.total ? Math.min(99,Math.floor(p.received*100/p.total)) : 0
    if (pct || p.total || finished(p) || t.stage === 'queued') bar.value = pct
    const label = p.label + ' · ' + (p.reason ? 'B' : 'A')
    bar.setAttribute('aria-label',label)
    row.append(el('span',label,'label'),bar,el('span',p.total || pct ? pct+'%' : stages[p.stage]),
      el('span',bytes(p.received)+(p.total && !finished(p) ? ' / '+bytes(p.total) : '')))
    if (p.threads) row.append(el('span',p.threads+' 连接'))
    if (p.retries) row.append(el('span','重试 '+p.retries+' 次'))
    if (rate) row.append(el('span',bytes(rate)+'/s'))
    if (p.stage === 'done' && p.browserId != null) {
      row.append(button('打开',()=>chrome.downloads.open(p.browserId)),button('文件夹',()=>chrome.downloads.show(p.browserId)))
    } else if (!finished(p) && t.stage !== 'queued' && p.total) row.append(el('span',stages[p.stage]))
    article.append(row)
    if (p.reason || p.error) article.append(el('p',[p.reason,p.error].filter(Boolean).join(' · '),'reason'))
  }
  const rate = t.tracks.reduce((sum,p) => sum + speed(p),0)
  const eta = rate && t.total > t.received ? Math.ceil((t.total - t.received)/rate) : 0
  const left = eta > 60 ? Math.ceil(eta/60)+' 分钟' : eta+' 秒'
  actions.append(el('small',(t.completed || 0)+' / '+t.tracks.length+' 个文件已保存'+(eta ? ' · 预计剩余 '+left : '')))
  if (!finished(t)) actions.append(button('取消任务',()=>send('cancel',t.uid)))
  else {
    if (t.url) actions.append(button('重试',()=>retry(t)))
    actions.append(button('移除记录',()=>send('dismiss',t.uid)))
  }
  article.append(actions)
  return article
}

function render() {
  $('heading').textContent = filters[current]
  for (const b of $('filters').children) {
    const k = b.dataset.key
    b.classList.toggle('on',k===current)
    b.lastChild.textContent = jobs.filter(t => k==='all' || t.stage===k).length
  }
  const rate = jobs.flatMap(t=>t.tracks).reduce((sum,p)=>sum+speed(p),0)
  $('summary').textContent = jobs.filter(t=>t.stage==='running').length+' 个正在下载　·　'+jobs.filter(t=>t.stage==='queued').length+' 个等待中　·　↓ '+bytes(rate)+'/s'
  const q = $('search').value.toLowerCase().trim()
  const rank = {running:0, queued:1}
  const list = jobs.filter(t => (current==='all'||current===t.stage) && (t.title+' '+(t.site || '')).toLowerCase().includes(q))
    .sort((a,b) => (rank[a.stage] ?? 2) - (rank[b.stage] ?? 2) ||
      (finished(a) ? b.ended - a.ended : a.created - b.created))
  // Leave unchanged cards in place while other downloads update.
  const existing = new Map([...$('list').children].map(n => [n.dataset.uid,n]))
  list.forEach((t,index) => {
    const state = JSON.stringify(t)
    let node = existing.get(t.uid)
    existing.delete(t.uid)
    if (node?.state !== state) {
      const next = card(t)
      next.state = state
      if (node) node.replaceWith(next)
      node = next
    }
    const at = $('list').children[index]
    if (at !== node) $('list').insertBefore(node,at || null)
  })
  for (const node of existing.values()) node.remove()
  $('clear').disabled = !jobs.some(finished)
  $('empty').hidden = !!list.length
  $('emptyTitle').textContent = q ? '没有匹配的任务' : current === 'all' ? '还没有下载任务' : '这里暂无任务'
  $('emptyText').textContent = q ? '试试其他标题或来源。' : '粘贴视频链接，或点击播放器旁的下载按钮。'
}
$('search').oninput = render
$('new').onclick = () => chrome.windows.create({url:chrome.runtime.getURL('popup.html?new=1'),type:'popup',width:430,height:680})
$('connection').onclick = () => chrome.runtime.openOptionsPage()
$('clear').onclick = () => { if (confirm('清除所有已结束的任务记录？本地文件不会删除。')) send('clear') }
$('preferences').onclick = () => {
  for (const [k,v] of Object.entries(settings)) $(k)[typeof v === 'boolean' ? 'checked':'value'] = v
  $('dialog').showModal()
}
$('close').onclick = () => $('dialog').close()
$('form').onsubmit = async event => {
  event.preventDefault()
  settings = {threads:+$('threads').value,parallel:+$('parallel').value,retry:$('retry').checked,buttons:$('buttons').checked}
  await chrome.storage.local.set({preferences:settings})
  $('dialog').close()
  notify('下载设置已保存')
  await send('poll')
}
async function load() {
  const state = await chrome.storage.local.get(['jobs','connection','preferences'])
  jobs = state.jobs || []
  settings = {...defaults,...state.preferences}
  $('node').textContent = state.connection ? new URL(state.connection.endpoint).host : '尚未配置后端'
  render()
}
chrome.storage.onChanged.addListener((c,area) => {
  if (area === 'local' && (c.jobs || c.preferences || c.connection)) load()
})
await load()
