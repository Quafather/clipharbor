import {stream} from './stream.js'

const active = new Map()
const send = data => chrome.runtime.sendMessage({action:'transfer', ...data}).catch(() => {})
async function disk(operation) {
  try { return await operation() }
  catch { throw Object.assign(Error('本机临时存储不可用，请检查磁盘空间'), {local:true}) }
}

const ready = (async () => {
  const root = await navigator.storage.getDirectory()
  for await (const name of root.keys()) {
    if (/^clipharbor(-[\da-f-]+)?\.tmp$/.test(name)) await root.removeEntry(name).catch(() => {})
  }
  return root
})()

async function release(id) {
  const a = active.get(id)
  if (!a) return
  active.delete(id)
  a.controller.abort()
  if (a.url) URL.revokeObjectURL(a.url)
  await a.writer?.abort().catch(() => {})
  await a.root?.removeEntry(a.path).catch(() => {})
}

async function run({part, id, options}) {
  const a = {controller:new AbortController(), path:'clipharbor-'+id+'.tmp'}
  active.set(id, a)
  a.root = await disk(() => ready)
  const handle = await disk(() => a.root.getFileHandle(a.path, {create:true}))
  a.writer = await disk(() => handle.createWritable())
  const result = await stream(part, options, a.controller.signal, {
    write: chunk => disk(() => a.writer.write(chunk)),
    truncate: size => disk(async () => { await a.writer.truncate(size); await a.writer.seek(size) })
  }, data => send({id, ...data}))
  await disk(() => a.writer.close())
  a.writer = null
  const file = await disk(() => handle.getFile())
  if (!active.has(id)) return
  const mime = {mp4:'video/mp4', m4a:'audio/mp4', ts:'video/mp2t', webm:part.audio ? 'audio/webm' : 'video/webm'}
  a.url = URL.createObjectURL(file.slice(0, file.size, mime[result.ext] || 'application/octet-stream'))
  await send({id, blob:a.url, ...result})
}

chrome.runtime.onMessage.addListener((msg, sender, respond) => {
  if (msg.to !== 'offscreen' || sender.id !== chrome.runtime.id) return
  if (msg.op === 'start') {
    run(msg).catch(async e => {
      if (!active.has(msg.id)) return
      await release(msg.id)
      await send({id:msg.id, error:e.message, local:!!e.local})
    })
    respond(true)
  } else if (msg.op === 'release') {
    release(msg.id).then(() => respond(true))
    return true
  } else respond([...active.keys()])
})
