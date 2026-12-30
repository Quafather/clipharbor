import { api, config, mediaName } from './api.js'

const store = chrome.storage.local
const active = t => t && !['done', 'failed', 'cancelled'].includes(t.stage)
const save = task => store.set({ task })
const read = async () => (await store.get('task')).task
let queue = Promise.resolve()

// Serialize alarm, popup and downloads events so only one fallback can be started.
function serial(fn) {
  const result = queue.then(fn)
  queue = result.catch(() => {})
  return result
}

async function finish(t, stage, error) {
  await chrome.alarms.clear('watch')
  await save({ title: t.title, route: t.route, stage, error })
}

async function server(t) {
  const { id } = await api('/api/jobs', 'POST', { url: t.url, key: t.key })
  await save({ ...t, browserId: null, id, stage: 'preparing', route: '后端处理' })
}

async function begin({ url, title, row, force }) {
  if (active(await read())) throw Error('已有任务进行中')
  await config()
  const t = { url, title, key: row.key, route: '浏览器直下', stage: 'starting' }
  await chrome.alarms.create('watch', { periodInMinutes: 0.5 })
  try {
    if (!force && row.direct?.startsWith('https://')) {
      let browserId
      try {
        browserId = await chrome.downloads.download({
          url: row.direct, filename: mediaName(title, row.ext), conflictAction: 'uniquify'
        })
      } catch { /* CDN rejected the direct request */ }
      if (browserId != null) return save({ ...t, stage: 'saving', browserId })
    }
    await server(t)
  } catch (e) {
    await finish(t, 'failed', e.message)
    throw e
  }
}

async function poll() {
  const t = await read()
  if (!active(t)) return chrome.alarms.clear('watch')
  try {
    if (t.browserId != null) {
      const [d] = await chrome.downloads.search({ id: t.browserId })
      if (d?.state === 'complete') return finish(t, 'done')
      if (!d || d.error === 'USER_CANCELED') return finish(t, 'cancelled')
      if (d.state === 'interrupted') {
        if (!t.id && /^(NETWORK_|SERVER_)/.test(d.error || '')) {
          await server(t)
          return
        }
        return finish(t, 'failed', '浏览器下载中断 · ' + (d.error || '请重试'))
      }
      return save({ ...t, received: d.bytesReceived, total: d.totalBytes })
    }
    const job = '/api/jobs/' + t.id
    const info = await api(job)
    if (info.stage === 'failed') return finish(t, 'failed', info.error)
    if (info.stage !== 'ready') return save({ ...t, ...info, retries: 0 })
    const { path } = await api(job + '/ticket', 'POST', {})
    const { endpoint } = await config()
    const filename = mediaName(t.title, info.filename.split('.').pop())
    const browserId = await chrome.downloads.download({ url: endpoint + path, filename, conflictAction: 'uniquify' })
    await save({ ...t, browserId, stage: 'saving', received: 0, total: 0 })
  } catch (e) {
    if (t.id && (t.retries || 0) < 3) return save({ ...t, retries: (t.retries || 0) + 1 })
    await finish(t, 'failed', e.message)
  }
}

async function cancel() {
  const t = await read()
  if (!active(t)) return
  if (t.browserId != null) await chrome.downloads.cancel(t.browserId).catch(() => {})
  if (t.id) await api('/api/jobs/' + t.id, 'DELETE')
  await finish(t, 'cancelled')
}

chrome.runtime.onMessage.addListener((msg, sender, respond) => {
  if (sender.id !== chrome.runtime.id) return
  const actions = { begin: () => begin(msg), poll, cancel, dismiss: async () => {
    if (!active(await read())) await store.remove('task')
  } }
  if (!Object.hasOwn(actions, msg.action)) return
  serial(actions[msg.action]).then(() => respond({ ok: true }), e => respond({ error: e.message }))
  return true
})

chrome.alarms.onAlarm.addListener(a => { if (a.name === 'watch') serial(poll) })
chrome.downloads.onChanged.addListener(d => {
  if (d.state) serial(async () => {
    if ((await read())?.browserId === d.id) await poll()
  })
})
chrome.runtime.onStartup.addListener(() => serial(async () => {
  if (active(await read())) {
    await chrome.alarms.create('watch', { periodInMinutes: 0.5 })
    await poll()
  }
}))
