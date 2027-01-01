import { allowed, playlist } from './media.js'

const BLOCK = 2 * 1024 * 1024
const wait = ms => new Promise(resolve => setTimeout(resolve, ms))
const limit = n => [1,4,8,16].includes(n) ? n : 4
const retryable = e => !e.local && !e.permanent
function invalid(message) { return Object.assign(Error(message), {permanent:true}) }

// Fetch a sliding window concurrently. Only drain one body into the writer at a
// time, in source order. This bounds buffering and lets us roll back one block.
export async function stream(part, options, signal, writer, report) {
  let received = 0, total = part.size || 0, threads = 1, last = 0, retries = 0
  const notify = force => {
    if (force || Date.now() - last > 500) {
      last = Date.now()
      report({received, total, threads, retries})
    }
  }
  async function request(url, headers, scope) {
    const res = await fetch(allowed(url), {
      credentials:'omit', redirect:'error', cache:'no-store', headers,
      signal:AbortSignal.any([signal, scope, AbortSignal.timeout(3600000)])
    })
    if (!res.ok || !res.body || /text\/html|application\/json/i.test(res.headers.get('content-type'))) {
      await res.body?.cancel()
      const error = Error('媒体站响应异常 HTTP ' + res.status)
      error.permanent = [400,401,403,404,410,416].includes(res.status)
      throw error
    }
    return res
  }

  async function drain(res, expected, ts = false) {
    const reader = res.body.getReader(), start = received
    try {
      while (true) {
        const {done, value} = await reader.read()
        if (done) break
        if (!value.length) continue
        if (ts && received === start && value[0] !== 0x47) throw invalid('分片不是标准 MPEG-TS')
        if (expected && received + value.length - start > expected) throw invalid('分段长度异常')
        await writer.write(value)
        received += value.length
        notify()
      }
      if (received === start || (expected && received !== start + expected)) throw Error('分段传输不完整')
    } finally { await reader.cancel().catch(() => {}) }
  }

  async function windowed(count, get, consume) {
    const pending = new Map()
    const automatic = !options.threads
    const maximum = automatic ? 8 : limit(options.threads)
    threads = Math.min(count, limit(options.threads))
    let next = 0, successes = 0
    const launch = i => Promise.resolve().then(() => get(i)).catch(error => ({error}))
    notify(true)
    for (let i = 0; i < count; i++) {
      signal.throwIfAborted()
      while (next < count && pending.size < threads) pending.set(next, launch(next++))
      const offset = received
      for (let attempt = 0; ; attempt++) {
        const res = await (attempt ? launch(i) : pending.get(i))
        try {
          if (res.error) throw res.error
          await consume(res, i)
          break
        } catch (e) {
          await res.body?.cancel().catch(() => {})
          if (!retryable(e) || signal.aborted || !options.retry || attempt >= 2) throw e
          if (received !== offset) await writer.truncate(offset)
          received = offset
          retries++
          successes = 0
          if (automatic) threads = Math.max(1, Math.floor(threads / 2))
          notify(true)
          await wait(300 * (attempt + 1))
        }
      }
      pending.delete(i)
      if (automatic && ++successes >= threads && threads < maximum && count - i > threads) {
        threads++
        successes = 0
      }
    }
  }

  let ext = part.ext
  const scope = new AbortController()
  try {
    if (part.kind === 'dash' || part.kind === 'hls') {
      let chunks = part.chunks, ts = false
      if (part.kind === 'hls') {
        const res = await request(part.url, {}, scope.signal)
        const list = playlist(await res.text(), part.url)
        chunks = list.chunks
        ts = !list.init
        if (ts) ext = 'ts'
      }
      await windowed(chunks.length, i => request(chunks[i], {}, scope.signal),
        res => drain(res, res.headers.has('content-encoding') ? 0 : +res.headers.get('content-length'), ts))
    } else {
      let complete = false
      if (options.threads !== 1 && (!part.size || part.size > BLOCK)) {
        const ranged = new AbortController()
        try {
          const first = await request(part.url, {Range:'bytes=0-' + (BLOCK-1)}, ranged.signal)
          if (first.status === 200) {
            total = +first.headers.get('content-length') || total
            await drain(first, first.headers.has('content-encoding') ? 0 : +first.headers.get('content-length'))
          } else {
            const range = /^bytes 0-(\d+)\/(\d+)$/.exec(first.headers.get('content-range'))
            if (!range || !Number.isSafeInteger(+range[2]) || +range[2] < 1) throw invalid('无效分段响应')
            total = +range[2]
            const tag = first.headers.get('etag')
            const validator = tag && !tag.startsWith('W/') ? 'etag' : 'last-modified'
            const version = first.headers.get(validator)
            const end = start => Math.min(total, start + BLOCK) - 1
            const consume = async (res, start) => {
              if (res.status !== 206 || res.headers.get('content-range') !== 'bytes '+start+'-'+end(start)+'/'+total ||
                  (version && res.headers.get(validator) !== version) ||
                  (res.headers.get('content-encoding') || 'identity') !== 'identity') throw invalid('分段范围或文件版本已改变')
              await drain(res, end(start) - start + 1)
            }
            await consume(first, 0)
            if (received < total) {
              await windowed(Math.ceil(total / BLOCK) - 1, i => {
                const start = (i+1) * BLOCK
                const headers = {Range:'bytes=' + start + '-' + end(start)}
                if (version) headers['If-Range'] = version
                return request(part.url, headers, ranged.signal)
              }, (res, i) => consume(res, (i+1) * BLOCK))
            }
            if (received !== total) throw invalid('文件长度不一致')
          }
          complete = true
        } catch (e) {
          ranged.abort()
          if (e.local || signal.aborted) throw e
          await writer.truncate(0)
          received = 0
          threads = 1
        }
      }
      if (!complete) {
        const res = await request(part.url, {}, scope.signal)
        if (res.status !== 200) throw invalid('未取得完整文件')
        total = +res.headers.get('content-length') || total
        await drain(res, res.headers.has('content-encoding') ? 0 : +res.headers.get('content-length'))
      }
    }
    notify(true)
    return {ext, received, threads, retries}
  } finally { scope.abort() }
}
