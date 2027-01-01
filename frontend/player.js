;(() => {
  if (globalThis.clipHarborAttached) return
  globalThis.clipHarborAttached = true
  const host = document.createElement('clipharbor-button')
  const shadow = host.attachShadow({mode:'closed'})
  const style = document.createElement('style')
  style.textContent = ':host{display:inline-flex;flex:none;margin:0 6px;vertical-align:middle}button{border:0;font:600 14px system-ui,sans-serif;padding:0 14px;background:#087865;color:white;height:34px;display:flex;align-items:center;gap:6px;white-space:nowrap;cursor:pointer;border-radius:18px;box-shadow:0 2px 8px #0002}button:hover{background:#005e50}svg{width:18px;height:18px}'
  const button = document.createElement('button')
  button.type = 'button'
  button.title = '使用 ClipHarbor 解析并选择清晰度'
  const symbol = document.createElementNS('http://www.w3.org/2000/svg','svg')
  symbol.setAttribute('viewBox','0 0 24 24')
  const arrow = document.createElementNS(symbol.namespaceURI,'path')
  arrow.setAttribute('d','M12 3v12m-5-5 5 5 5-5M3 16v3q0 1 2 1h14q2 0 2-1v-3')
  arrow.setAttribute('fill','none')
  arrow.setAttribute('stroke','currentColor')
  arrow.setAttribute('stroke-width','2')
  symbol.append(arrow)
  button.append(symbol,'下载')
  shadow.append(style,button)
  button.onclick = async e => {
    if (!e.isTrusted) return
    e.stopPropagation()
    button.disabled = true
    try { await chrome.runtime.sendMessage({action:'player'}) }
    finally { button.disabled = false }
  }

  let floating = false, frame = 0, current
  const visible = el => el && el.clientWidth > 0 && el.clientHeight > 0
  function update() {
    frame = 0
    let bar = null
    if (location.hostname === 'www.bilibili.com' && /^\/(video|bangumi\/play)\//.test(location.pathname))
      bar = document.querySelector('.video-toolbar-left,.video-toolbar-right,.video-toolbar-container')
    if (location.hostname === 'www.youtube.com' && location.pathname === '/watch')
      bar = document.querySelector('ytd-watch-metadata #actions #actions-inner, ytd-watch-metadata #actions, #above-the-fold #actions')
    if (visible(bar) && !document.fullscreenElement) {
      floating = false
      host.removeAttribute('style')
      if (host.parentNode !== bar) bar.append(host)
      return
    }
    floating = true
    const video = [...document.querySelectorAll('video')].filter(visible)
      .sort((a,b) => b.clientWidth*b.clientHeight - a.clientWidth*a.clientHeight)[0]
    current = video
    if (!video || video.clientWidth < 240 || document.fullscreenElement) { host.remove(); return }
    const r = video.getBoundingClientRect()
    if (host.parentNode !== document.body) document.body.append(host)
    host.style.cssText = 'position:fixed;z-index:2147483646;top:'+(r.top+12)+'px;left:'+
      (r.right-108)+'px;display:'+(video.matches(':hover') || host.matches(':hover') || (pointer.x >= r.left && pointer.x <= r.right && pointer.y >= r.top && pointer.y <= r.bottom) ? 'inline-flex':'none')
  }
  function schedule() { if (!frame) frame = requestAnimationFrame(update) }
  const pointer = {x:-1,y:-1}
  function move(e) {
    pointer.x = e.clientX
    pointer.y = e.clientY
    if (floating && current) schedule()
  }
  const observer = new MutationObserver(schedule)
  function stop() {
    observer.disconnect()
    window.removeEventListener('pointermove',move,true)
    window.removeEventListener('scroll',schedule,true)
    window.removeEventListener('resize',schedule)
    document.removeEventListener('fullscreenchange',schedule)
    cancelAnimationFrame(frame)
    host.remove()
    globalThis.clipHarborAttached = false
    chrome.runtime.onMessage.removeListener(listener)
  }
  function listener(m) { if (m.action === 'detach') stop() }
  chrome.runtime.sendMessage({action:'checkButtons'}).then(enabled => {
    if (!enabled) return stop()
    chrome.runtime.onMessage.addListener(listener)
    observer.observe(document.body,{childList:true,subtree:true})
    window.addEventListener('pointermove',move,true)
    window.addEventListener('scroll',schedule,true)
    window.addEventListener('resize',schedule)
    document.addEventListener('fullscreenchange',schedule)
    schedule()
  })
})()
