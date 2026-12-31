import { api } from './api.js'
const $ = id => document.getElementById(id)
const size = n => n > 0 ? (n / 1e6).toFixed(1) + ' MB' : ''
let video, selected, busy = false
const stages = { preparing: '后端正在准备', downloading: '后端下载中', merging: '正在合并音视频',
  saving: '正在保存到本机', done: '已保存到下载目录 / ClipHarbor', cancelled: '已取消', failed: '下载失败' }

function notice(text = '') {
  $('notice').hidden = !text
  $('notice').textContent = text
}

function updateHint() {
  $('hint').textContent = video.duration && selected.size
    ? '预计总码率 ' + (selected.size * 8 / video.duration / 1e6).toFixed(2) + ' Mbps' : ''
}

function codecName(codec) {
  if (!codec || codec === 'none') return ''
  return ({ avc1: 'H.264', h264: 'H.264', hev1: 'H.265', hvc1: 'H.265', hevc: 'H.265',
    av01: 'AV1', av1: 'AV1', vp09: 'VP9' })[codec.split('.')[0]] || codec.split('.')[0].slice(0, 8)
}

function show(info) {
  video = info
  $('title').textContent = info.title
  const clock = info.duration ? Math.floor(info.duration / 60) + ':' + String(Math.floor(info.duration % 60)).padStart(2, '0') : ''
  $('meta').textContent = [info.site, clock].filter(Boolean).join(' · ')
  $('cover').hidden = !info.thumbnail
  $('cover').onerror = () => { $('cover').hidden = true }
  if (info.thumbnail) $('cover').src = info.thumbnail
  $('rows').replaceChildren()
  info.formats.forEach((f, i) => {
    const label = document.createElement('label')
    const radio = document.createElement('input')
    radio.name = 'quality'
    radio.type = 'radio'
    radio.checked = !i
    radio.onchange = () => { selected = f; updateHint() }
    if (!i) selected = f
    const quality = { source: '原始格式', audio: '仅音频' }[f.key] || f.key.split('-')[0] + 'p'
    const text = document.createElement('b')
    text.textContent = quality
    const detail = document.createElement('span')
    detail.textContent = [f.ext.toUpperCase(), codecName(f.codec), f.fps ? +f.fps.toFixed(2) + ' fps' : '', size(f.size)].filter(Boolean).join(' · ')
    const route = document.createElement('em')
    route.textContent = f.key.endsWith('-small') ? '较小源' : f.direct ? '直下优先' : '后端'
    label.append(radio, text, detail, route)
    $('rows').append(label)
  })
  updateHint()
  $('result').hidden = false
}

async function refresh() {
  const { task: t } = await chrome.storage.local.get('task')
  $('job').hidden = !t
  busy = t && !['done', 'failed', 'cancelled'].includes(t.stage)
  $('get').disabled = !!busy
  if (!t) return
  $('route').textContent = t.route
  $('taskTitle').textContent = t.title
  $('stop').textContent = busy ? '取消' : '清除'
  $('bar').hidden = !busy
  let suffix = ''
  if (busy && t.total > 0) {
    const pct = Math.min(100, Math.floor(100 * t.received / t.total))
    $('bar').value = pct
    suffix = ' · ' + pct + '% · ' + size(t.total)
  } else $('bar').removeAttribute('value')
  $('status').textContent = t.error || stages[t.stage] + suffix
}

async function send(action, data = {}) {
  const r = await chrome.runtime.sendMessage({ action, ...data })
  if (r?.error) notice(r.error)
  await refresh()
}
$('settings').onclick = () => chrome.runtime.openOptionsPage()
$('stop').onclick = () => send(busy ? 'cancel' : 'dismiss')
$('get').onclick = async () => {
  $('get').disabled = true
  notice()
  await send('begin', { url: video.url, title: video.title, row: selected, force: $('force').checked })
  $('job').scrollIntoView()
}
$('url').oninput = () => { $('result').hidden = true; notice() }
$('source').onsubmit = async event => {
  event.preventDefault()
  const url = $('url').value.trim()
  if (!/^https?:\/\//i.test(url)) return notice('请输入 HTTP 或 HTTPS 链接')
  notice()
  $('parse').disabled = $('url').disabled = true
  $('parse').textContent = '解析中…'
  $('result').hidden = true
  try {
    const result = await api('/api/parse', 'POST', { url })
    show({ ...result, url, time: Date.now() })
    await chrome.storage.session.set({ video })
  } catch (err) { notice(err.message) }
  finally {
    $('parse').disabled = $('url').disabled = false
    $('parse').textContent = '解析'
  }
}

const { connection } = await chrome.storage.local.get('connection')
if (connection) $('host').textContent = new URL(connection.endpoint).host
else notice('首次使用，请点右上角「设置」导入连接文件。')
const [tab] = await chrome.tabs.query({ active: true, currentWindow: true })
const { video: last } = await chrome.storage.session.get('video')
if (/^https?:\/\//i.test(tab?.url)) $('url').value = tab.url
if (last && Date.now() - last.time < 300000 && (!$('url').value || last.url === $('url').value)) {
  $('url').value = last.url
  show(last)
}
await refresh()
let polling = false
setInterval(async () => {
  if (!busy || polling) return
  polling = true
  try { await send('poll') } finally { polling = false }
}, 1500)
chrome.storage.onChanged.addListener(changes => { if (changes.task) refresh() })
