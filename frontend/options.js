import { api, origin } from './api.js'
const $ = id => document.getElementById(id)
function say(text, ok = false) {
  $('notice').hidden = false
  $('notice').className = ok ? 'good' : ''
  $('notice').textContent = text
}
function load(c) {
  $('endpoint').value = origin(c.endpoint)
  $('token').value = c.token || ''
}
const { connection } = await chrome.storage.local.get('connection')
if (connection) load(connection)
$('local').onclick = () => load({ endpoint: 'http://127.0.0.1:8765' })
$('endpoint').oninput = () => { $('token').value = '' }
$('file').onchange = async () => {
  try {
    load(JSON.parse(await $('file').files[0].text()))
    say('请核对服务地址，然后测试连接并保存。', true)
  } catch { say('连接文件格式不正确') }
}
$('setup').onsubmit = async e => {
  e.preventDefault()
  $('connect').disabled = true
  try {
    const endpoint = origin($('endpoint').value.trim())
    const token = $('token').value.trim()
    const origins = [new URL(endpoint).origin.replace(/:\d+$/, '') + '/*']
    if (!await chrome.permissions.request({ origins })) throw Error('需要授权访问所选后端')
    const { task, connection: old } = await chrome.storage.local.get(['task', 'connection'])
    if (task && !['failed', 'cancelled', 'done'].includes(task.stage)) throw Error('请先完成或取消当前任务')
    const result = await api('/api/check', 'GET', null, { endpoint, token })
    if (result.ok !== true) throw Error('后端响应有误')
    await chrome.storage.local.set({ connection: { endpoint, token } })
    await chrome.storage.session.clear()
    if (old && new URL(old.endpoint).hostname !== new URL(endpoint).hostname) {
      await chrome.permissions.remove({ origins: [old.endpoint.replace(/:\d+$/, '') + '/*'] }).catch(() => {})
    }
    say(result.ffmpeg ? '连接成功，FFmpeg 已就绪。可以打开扩展开始解析。' : '连接成功。后端缺少 FFmpeg，部分格式不可用。', true)
  } catch (err) { say(err.message) }
  finally { $('connect').disabled = false }
}
