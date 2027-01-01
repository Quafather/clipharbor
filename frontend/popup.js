import { api } from './api.js'
import { plan, permissionsFor } from './media.js'
import { defaults, stages, finished, speed, bytes } from './jobs.js'
const $ = id => document.getElementById(id)
const size = n => n > 0 ? (n / 1e6).toFixed(1) + ' MB' : ''
let video, selected, busy = false, shownId
const preferences = {...defaults,...(await chrome.storage.local.get('preferences')).preferences}

function notice(text = '') {
  $('notice').hidden = !text
  $('notice').textContent = text
}

function updateHint() {
  const box = $('tracks')
  box.replaceChildren()
  if (selected.audioId) {
    for (const track of video.audioTracks) {
      const label = document.createElement('label')
      label.className = 'check'
      const checkbox = document.createElement('input')
      checkbox.type = 'checkbox'
      checkbox.value = track.id
      checkbox.checked = track.id === selected.audioId
      label.append(checkbox, ['外部音轨', track.language || track.id, track.ext.toUpperCase(), size(track.size)].filter(Boolean).join(' · '))
      box.append(label)
    }
  }
  $('hint').textContent = selected.audioId ? '视频和所选音轨分开保存到同一目录，首条音轨与视频同名。列表大小含默认音轨。'
    : video.duration && selected.size ? '预计总码率 ' + (selected.size * 8 / video.duration / 1e6).toFixed(2) + ' Mbps' : ''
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
    detail.textContent = [(f.primary?.ext || f.ext).toUpperCase(), codecName(f.codec), f.fps ? +Number(f.fps).toFixed(2) + ' fps' : '', size(f.size)].filter(Boolean).join(' · ')
    const route = document.createElement('em')
    route.textContent = f.key.endsWith('-small') ? '较小源' : f.audioId ? '分轨' : f.primary?.url || f.direct ? '直下优先' : '后端'
    label.append(radio, text, detail, route)
    $('rows').append(label)
  })
  updateHint()
  $('result').hidden = false
}

async function refresh() {
  const { task: t } = await chrome.storage.local.get('task')
  $('job').hidden = !t
  busy = t && !finished(t)
  if (!t) return
  shownId = t.uid
  $('route').textContent = t.route || '等待中'
  $('why').textContent = (t.reasons || []).join(' · ')
  $('taskTitle').textContent = t.title
  $('stop').textContent = busy ? '取消' : '清除'
  $('bar').hidden = !busy
  let suffix = ''
  if (busy && t.total > 0) {
    const pct = Math.min(100, Math.floor(100 * t.received / t.total))
    $('bar').value = pct
    suffix = ' · ' + pct + '% · ' + size(t.total)
  } else $('bar').removeAttribute('value')
  const prefix = t.count > 1 ? (busy ? (t.index + 1) + '/' + t.count + ' ' + t.label : t.completed + '/' + t.count) + ' · ' : ''
  const rate = t.tracks?.reduce((n,p) => n + speed(p),0)
  $('status').textContent = prefix + (t.error || stages[t.stage] + suffix) + (rate ? ' · ' + bytes(rate)+'/s' : '')
}

async function send(action, data = {}) {
  const r = await chrome.runtime.sendMessage({ action, ...data })
  if (r?.error) notice(r.error)
  await refresh()
}
$('settings').onclick = () => chrome.runtime.openOptionsPage()
$('manager').onclick = () => chrome.tabs.create({url:chrome.runtime.getURL('manager.html')})
$('stop').onclick = () => send(busy ? 'cancel' : 'dismiss', {uid:shownId})
$('get').onclick = async () => {
  $('get').disabled = true
  notice()
  try {
    const audio = Array.from($('tracks').querySelectorAll(':checked'), box => box.value)
    const items = plan(video, selected, audio)
    const force = $('force').checked
    const origins = permissionsFor(items, preferences.threads !== 1)
    let range = false
    if (!force && origins.length) range = await chrome.permissions.request({origins})
    await send('begin', { url: video.url, title: video.title, site:video.site, row: {key:selected.key}, items, force, range })
    $('job').scrollIntoView()
  } catch (e) { notice(e.message); await refresh() }
  finally { $('get').disabled = false }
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
const ticket = new URLSearchParams(location.search).get('player')
if (ticket) {
  const link = (await chrome.storage.session.get(ticket))[ticket]
  await chrome.storage.session.remove(ticket)
  if (link) $('url').value = link
  document.body.style.width = '100%'
} else if (/^https?:\/\//i.test(tab?.url)) {
  $('url').value = tab.url
  const u = new URL(tab.url)
  if (!['www.bilibili.com','www.youtube.com'].includes(u.hostname)) {
    const pattern = u.protocol + '//' + u.hostname + '/*'
    const button = $('inject')
    button.hidden = false
    let registered = (await chrome.scripting.getRegisteredContentScripts()).find(s => s.matches.includes(pattern))
    if (registered) button.textContent = '关闭本站播放器下载按钮'
    button.onclick = async () => {
      try {
        if (registered) {
          await chrome.scripting.unregisterContentScripts({ids:[registered.id]})
          await chrome.tabs.sendMessage(tab.id,{action:'detach'}).catch(() => {})
          registered = null
          button.textContent = '在本站启用播放器下载按钮'
          return
        }
        if (!await chrome.permissions.request({origins:[pattern]})) return
        const script = {id:'player-'+crypto.randomUUID(),matches:[pattern],js:['player.js']}
        await chrome.scripting.registerContentScripts([script])
        registered = script
        button.textContent = '关闭本站播放器下载按钮'
        await chrome.scripting.executeScript({target:{tabId:tab.id},files:['player.js']})
      } catch (e) { notice(e.message) }
    }
  }
}
if (location.search === '?new=1') {
  document.body.style.width = '100%'
  $('url').focus()
} else if (last && Date.now() - last.time < 300000 && (!$('url').value || last.url === $('url').value)) {
  $('url').value = last.url
  show(last)
} else if (ticket && connection && $('url').value) $('source').requestSubmit()
await refresh()
let polling = false
setInterval(async () => {
  if (!busy || polling) return
  polling = true
  try { await send('poll') } finally { polling = false }
}, 1500)
chrome.storage.onChanged.addListener(changes => { if (changes.task) refresh() })
