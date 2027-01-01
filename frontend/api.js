export function origin(value) {
  const u = new URL(value)
  const local = ['127.0.0.1', 'localhost'].includes(u.hostname)
  if ((u.protocol !== 'https:' && !(local && u.protocol === 'http:')) ||
      u.username || u.password || u.pathname !== '/' || u.search || u.hash) {
    throw Error('请输入 HTTPS 服务地址，或本机 HTTP 地址')
  }
  return u.origin
}

export async function config() {
  const { connection } = await chrome.storage.local.get('connection')
  if (!connection) throw Error('请先在设置中连接后端')
  return connection
}

export async function api(path, method = 'GET', data, connection) {
  const { endpoint, token } = connection || await config()
  let res
  try {
    res = await fetch(origin(endpoint) + path, {
      method, redirect: 'error', credentials: 'omit', cache: 'no-store',
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: data ? JSON.stringify(data) : undefined,
      signal: AbortSignal.timeout(path === '/api/parse' ? 58000 : 15000)
    })
  } catch {
    throw Error('无法连接后端，请检查网络、地址和站点权限')
  }
  const body = await res.json().catch(() => null)
  if (!res.ok || !body) throw Object.assign(Error(typeof body?.detail === 'string' ? body.detail : '请求失败 (' + res.status + ')'), {status:res.status})
  return body
}

export function mediaName(title, ext) {
  if (!/^(mp4|m4a|mkv|webm|mov|mp3|ogg|opus|flac|wav|aac|m4v|ts)$/.test(ext)) throw Error('不支持的文件类型')
  const name = Array.from(title.replace(/[\\/:*?"<>|\x00-\x1f\u202a-\u202e\u2066-\u2069]/g, '_'))
    .slice(0, 52).join('').trim().replace(/^\.+|[. ]+$/g, '')
  return 'ClipHarbor/' + (name || 'video') + '.' + ext
}
