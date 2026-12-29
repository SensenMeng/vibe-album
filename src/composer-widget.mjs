import { uuid } from './readers.mjs'

export function composerConversationId(route) {
  const capture = /^\/c\/([^/]+)\/?$/.exec(route)
  return capture && uuid.test(capture[1]) ? capture[1] : null
}

export function mountComposer() {
  if (globalThis.vibeAlbumComposer) return globalThis.vibeAlbumComposer.count()
  const control = '[data-vibe-album="button"]'
  const ready = 'vibe-album-ready'
  const iconNamespace = 'http://www.w3.org/2000/svg'
  let panel
  let boundRoute
  let frame
  let readyTimer
  let status
  let openButton
  let opener
  let queued
  let locating

  const create = (tag, styles, label) => {
    const node = document.createElement(tag)
    if (styles) node.style.cssText = styles
    if (label) node.textContent = label
    return node
  }
  const send = (action, args) => globalThis.vibeAlbumHost(JSON.stringify({action, route:boundRoute,...args}))
  const close = (notify = true, restoreFocus = false) => {
    if (!panel) return
    clearTimeout(readyTimer)
    panel.remove()
    panel = frame = status = openButton = null
    locating = null
    opener?.setAttribute('aria-expanded','false')
    if (restoreFocus) opener?.focus()
    if (notify) send('close')
  }

  function placePanel() {
    if (!panel) return
    const y = opener.getBoundingClientRect().top
    const lift = Math.min(Math.max(16, innerHeight - y + 8), 108)
    panel.style.bottom = lift + 'px'
    panel.style.height = Math.max(220, Math.min(675, innerHeight - lift - 16)) + 'px'
  }

  function open(control) {
    if (panel) { close(true,true); return }
    boundRoute = location.pathname
    opener = control
    opener.setAttribute('aria-expanded','true')
    panel = create('section',[
      'position:fixed;right:16px;width:min(840px,calc(100vw - 32px));z-index:1000;',
      'display:flex;flex-direction:column;overflow:hidden;border-radius:26px;',
      'color:light-dark(#192337,#fafaff);background:light-dark(#f5f9ff99,#101728ad);',
      'border:1px solid #ffffff70;box-shadow:0 18px 54px #131b4240,inset 0 1px 2px #ffffff80;',
      'color-scheme:light dark;font:13px system-ui'
    ].join(''))
    if (matchMedia('(prefers-reduced-transparency: reduce)').matches || !CSS.supports('backdrop-filter','blur(1px)')) {
      panel.style.background = 'light-dark(#f5f9ff,#161e30)'
    } else {
      panel.style.backdropFilter = 'blur(22px) saturate(145%)'
    }
    panel.dataset.vibeAlbum = 'panel'
    panel.setAttribute('role','dialog')
    panel.setAttribute('aria-label','对话相册')
    const header = create('header','display:flex;gap:8px;align-items:center;padding:8px 12px;border-bottom:1px solid #65746a40')
    const caption = create('strong','flex:1','对话相册')
    header.append(caption)
    const headerButton = 'padding:5px 12px;color:inherit;font:inherit;cursor:pointer;border-radius:22px;border:1px solid #ffffff60;background:#ffffff22;box-shadow:inset 0 1px #ffffff55'
    openButton = create('button',headerButton,'独立窗口')
    openButton.type = 'button'
    openButton.onclick = event => {
      if (!event.isTrusted) return
      send('undock')
      close(false,true)
    }
    const closeButton = create('button',headerButton,'关闭')
    closeButton.type = 'button'
    closeButton.onclick = () => close(true,true)
    header.append(openButton,closeButton)
    status = create('p','padding:6px 14px','正在打开相册…')
    status.setAttribute('role','status')
    panel.append(header,status)
    document.body.append(panel)
    placePanel()
    closeButton.focus()
    send('open')
  }

  function show(url) {
    if (!panel || boundRoute !== location.pathname) return
    frame = create('iframe','display:none;width:100%;flex:1;min-height:0;border:0;')
    frame.title = 'Vibe Album'
    frame.referrerPolicy = 'origin'
    frame.allow = 'clipboard-write'
    frame.src = url
    panel.append(frame)
    readyTimer = setTimeout(() => fail('当前窗口未能加载相册，可以点「独立窗口」。'),6000)
  }

  function fail(message) {
    if (!panel) return
    frame?.remove()
    frame = null
    status.hidden = false
    status.textContent = message
    send('cancel-frame')
  }

  function receive(event) {
    if (!frame || event.source !== frame.contentWindow || event.origin !== new URL(frame.src).origin) return
    if (event.data?.type === ready) {
      clearTimeout(readyTimer)
      status.hidden = true
      frame.style.display = 'block'
    } else if (event.data?.type === 'vibe-album-locate-step' && boundRoute === location.pathname && !locating) {
      const {request,stepIndex,id} = event.data
      if (!Number.isSafeInteger(request) || !Number.isSafeInteger(stepIndex) || stepIndex < 0 ||
          boundRoute.replace(/\/$/,'') !== '/c/' + id) return
      locating = request
      send('locate-step',{request,stepIndex})
    }
  }

  function located(request,error) {
    if (!frame || locating !== request) return
    locating = null
    if (!error) { close(true); return }
    frame.contentWindow.postMessage({type:'vibe-album-locate-result',request,error},new URL(frame.src).origin)
  }

  function button() {
    const node = create('button',[
      'display:inline-grid;place-items:center;flex:none;width:26px;height:26px;padding:0;',
      'border:0;border-radius:6px;background:transparent;color:inherit;cursor:pointer;opacity:.72;'
    ].join(''))
    node.dataset.vibeAlbum = 'button'
    node.type = 'button'
    node.title = '对话相册'
    node.setAttribute('aria-label','对话相册')
    node.setAttribute('aria-haspopup','dialog')
    node.setAttribute('aria-expanded','false')
    const icon = document.createElementNS(iconNamespace,'svg')
    for (const [key,value] of Object.entries({
      viewBox:'0 0 24 24',width:'17',height:'17',fill:'none',stroke:'currentColor',
      'stroke-width':'1.7','stroke-linecap':'round','stroke-linejoin':'round','aria-hidden':'true'
    })) icon.setAttribute(key,value)
    const lines = document.createElementNS(iconNamespace,'path')
    lines.setAttribute('d','M7 3h11a2 2 0 0 1 2 2v1M4 7h13a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V9a2 2 0 0 1 2-2Zm-2 10 4.5-4 3.5 3 3-2.5 6 5M14 11h.01')
    icon.append(lines)
    node.append(icon)
    node.onpointerenter = () => { node.style.opacity = '1'; node.style.background = '#7a8a801c' }
    node.onpointerleave = () => { node.style.opacity = '.72'; node.style.background = 'transparent' }
    node.onclick = event => {
      if (!event.isTrusted) return
      event.stopPropagation()
      open(node)
    }
    return node
  }

  function reconcile() {
    queued = null
    if (panel && boundRoute !== location.pathname) close(true)
    for (const card of document.querySelectorAll('.surface-composer-card')) {
      const model = card.querySelector('[data-testid="model-selector-trigger"]')
      if (!model || card.querySelector(control)) continue
      let anchor = model
      while (anchor.parentElement !== card) {
        const parent = getComputedStyle(anchor.parentElement)
        if (parent.display.endsWith('flex') && parent.flexDirection.startsWith('row')) break
        anchor = anchor.parentElement
      }
      while (anchor.nextElementSibling?.matches(
        '[data-codex-castor-root="composer"],[data-dsh-castor-root="composer"],[data-agy-powertools-root="ring"]'
      )) anchor = anchor.nextElementSibling
      anchor.after(button())
    }
  }
  function onKey(event) {
    if (event.key === 'Escape' && panel) {
      event.stopPropagation()
      close(true,true)
    }
  }
  const observer = new MutationObserver(() => {
    if (queued === null) queued = requestAnimationFrame(reconcile)
  })
  observer.observe(document.documentElement,{childList:true,subtree:true})
  window.addEventListener('message',receive)
  window.addEventListener('resize',placePanel)
  window.addEventListener('keydown',onKey,true)
  reconcile()
  globalThis.vibeAlbumComposer = {
    show, fail, located,
    count:() => document.querySelectorAll(control).length,
    dispose() {
      close(false)
      observer.disconnect()
      cancelAnimationFrame(queued)
      window.removeEventListener('message',receive)
      window.removeEventListener('resize',placePanel)
      window.removeEventListener('keydown',onKey,true)
      for (const entry of document.querySelectorAll(control)) entry.remove()
      delete globalThis.vibeAlbumComposer
    }
  }
  return globalThis.vibeAlbumComposer.count()
}
