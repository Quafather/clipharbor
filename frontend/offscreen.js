import { allowed, playlist } from './media.js'

let active
const send = data => chrome.runtime.sendMessage({action:'transfer', ...data}).catch(() => {})
async function disk(operation) {
  try { return await operation() }
  catch { throw new DOMException('本机临时存储不可用', 'QuotaExceededError') }
}
async function release() {
  const a = active
  active = null
  if (!a) return
  a.controller.abort()
  if (a.url) URL.revokeObjectURL(a.url)
  await a.writer?.abort().catch(() => {})
  await a.root?.removeEntry('clipharbor.tmp').catch(() => {})
}

async function run(part, id) {
  await release()
  const a = active = {id, controller:new AbortController()}
  const request = async url => {
    const response = await fetch(allowed(url), {credentials:'omit', redirect:'error', cache:'no-store',
      signal:AbortSignal.any([a.controller.signal, AbortSignal.timeout(3600000)])})
    if (!response.ok || !response.body || /text\/html|application\/json/i.test(response.headers.get('content-type'))) {
      throw Error('媒体站响应异常 HTTP ' + response.status)
    }
    return response
  }
  let chunks = part.chunks || [part.url], ext = part.ext
  let ts = false
  if (part.kind === 'hls') {
    const res = await request(part.url)
    const list = playlist(await res.text(), part.url)
    chunks = list.chunks
    ts = !list.init
    if (ts) ext = 'ts'
  }
  // Stream to extension-private temporary disk, not an in-memory video blob.
  a.root = await disk(() => navigator.storage.getDirectory())
  const handle = await disk(() => a.root.getFileHandle('clipharbor.tmp', {create:true}))
  a.writer = await disk(() => handle.createWritable())
  let received = 0, last = 0
  for (const link of chunks) {
    const res = await request(link)
    const total = part.size || (chunks.length === 1 ? Number(res.headers.get('content-length')) : 0)
    const reader = res.body.getReader()
    const start = received
    while (true) {
      const {done, value} = await reader.read()
      if (done) break
      if (!value.length) continue
      if (ts && received === start && value[0] !== 0x47) throw Error('分片不是标准 MPEG-TS')
      await disk(() => a.writer.write(value))
      received += value.byteLength
      if (Date.now() - last > 1000) {
        last = Date.now()
        send({id, received, total})
      }
    }
    if (received === start) throw Error('空媒体分片')
  }
  await disk(() => a.writer.close())
  a.writer = null
  if (active !== a) return
  const file = await disk(() => handle.getFile())
  const mime = {mp4:'video/mp4', m4a:'audio/mp4', ts:'video/mp2t', webm:part.audio ? 'audio/webm' : 'video/webm'}
  a.url = URL.createObjectURL(file.slice(0, file.size, mime[ext] || 'application/octet-stream'))
  await send({id, blob:a.url, ext, received})
}

chrome.runtime.onMessage.addListener((msg, sender, respond) => {
  if (msg.to !== 'offscreen' || sender.id !== chrome.runtime.id) return
  if (msg.op === 'start') {
    run(msg.part, msg.id).catch(async e => {
      if (active?.id !== msg.id) return
      await release()
      const local = ['QuotaExceededError','NotAllowedError','NoModificationAllowedError','AbortError','NotFoundError','InvalidStateError'].includes(e.name)
      await send({id:msg.id, error:local ? '本机临时存储不可用或操作取消' : e.message, local})
    })
    respond(true)
  } else if (msg.op === 'release') {
    release().then(() => respond(true))
    return true
  } else respond(active?.id || null)
})
