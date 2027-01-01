export function plan(info, row, selectedAudio) {
  const first = row.primary || {url: row.direct, size:row.size, ext: row.ext, kind: 'file', reason: '旧后端没有提供直链'}
  const items = [{...first, label: row.key === 'audio' ? '音频' : '视频'}]
  if (row.audioId) {
    const tracks = (info.audioTracks || []).filter(a => selectedAudio.includes(a.id))
    if (!tracks.length) throw Error('请选择至少一条音轨')
    for (const a of tracks) {
      items.push({...a, label: '音频 ' + (a.language || a.id), audio: true})
    }
  }
  return items
}

export function allowed(value) {
  const u = new URL(value)
  if (!['https:', 'http:'].includes(u.protocol) || u.username || u.password || u.port ||
      /^(\[|localhost$|.*\.localhost$|.*\.local$|127\.|0\.|10\.|169\.254\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/i.test(u.hostname)) {
    throw Error('媒体地址不支持直连')
  }
  return u
}

export function needsFetch(part) {
  return part.kind === 'dash' || part.kind === 'hls' || Object.keys(part.headers || {}).length > 0
}

export function permissionsFor(items, range = false) {
  const origins = new Set()
  for (const p of items) {
    if (!p.url || !(needsFetch(p) || (range && (!p.size || p.size > 2097152)))) continue
    for (const link of [p.url, ...(p.chunks || [])]) {
      try { origins.add(allowed(link).origin + '/*') } catch {}
    }
  }
  return [...origins]
}

// Accept only finite, clear VOD playlists with contiguous TS or fragmented MP4.
export function playlist(text, base) {
  const lines = text.trim().split(/\r?\n/).map(s => s.trim())
  if (lines[0] !== '#EXTM3U' || !lines.includes('#EXT-X-ENDLIST') ||
      lines.some(s => /^#EXT-X-(KEY|SESSION-KEY|STREAM-INF|DISCONTINUITY|BYTERANGE|GAP|PART|I-FRAMES-ONLY)/.test(s))) {
    throw Error('不支持该 HLS 清单类型')
  }
  let init = false
  const chunks = []
  for (const line of lines) {
    if (line.startsWith('#EXT-X-MAP:')) {
      const match = line.match(/URI="([^"]+)"/)
      if (!match || chunks.length || line.includes('BYTERANGE')) throw Error('不支持此初始化分片')
      chunks.push(new URL(match[1], base).href)
      init = true
    } else if (line && !line.startsWith('#')) chunks.push(new URL(line, base).href)
  }
  if (chunks.length <= Number(init) || chunks.length > 10000) throw Error('无有效分片或分片过多')
  return {chunks, init}
}
