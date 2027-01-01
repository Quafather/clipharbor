export const defaults = {threads:0, parallel:3, retry:true, buttons:true}
export const finished = t => ['done','failed','cancelled'].includes(t.stage)
export const stages = {queued:'等待中', running:'下载中', pending:'等待直下', fetching:'浏览器读取中',
  server:'等待中转', preparing:'后端正在准备', downloading:'后端下载中', merging:'正在整理文件',
  saving:'正在保存到本机', done:'已保存', cancelled:'已取消', failed:'下载失败'}

export const bytes = n => !(n > 0) ? '0 B' : n < 1e3 ? n + ' B' : n < 1e6 ? (n/1e3).toFixed(1)+' KB' :
  n < 1e9 ? (n/1e6).toFixed(1)+' MB' : (n/1e9).toFixed(2)+' GB'
export const speed = p => !finished(p) && Date.now() - p.sampleAt < 5000 ? p.speed || 0 : 0
export function summarize(t) {
  const parts = t.tracks
  t.count = parts.length
  t.completed = parts.filter(f => f.stage === 'done').length
  t.received = parts.reduce((n,p) => n + (p.received || 0), 0)
  t.total = parts.every(p => p.total > 0) ? parts.reduce((n,p) => n + p.total, 0) : 0
  t.reasons = parts.filter(p => p.reason).map(p => p.label+'：'+p.reason)
  t.route = !t.reasons.length ? 'A · 浏览器直下' : t.reasons.length === parts.length ? 'B · 后端中转' : 'A + B · 分轨下载'
  if (parts.every(finished)) {
    t.stage = parts.some(p => p.stage === 'failed') ? 'failed' : t.completed === t.count ? 'done' : 'cancelled'
    t.error = parts.find(p => p.error)?.error
  }
  return t
}
