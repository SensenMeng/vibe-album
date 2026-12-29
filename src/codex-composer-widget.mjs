export function codexComposerContext(href, composerThread) {
  const url = new URL(href)
  if (url.protocol !== 'app:' || url.hostname !== '-') return null
  const hashRoute = url.hash.startsWith('#/') ? new URL(url.hash.slice(1),'http://127.0.0.1') : null
  if (hashRoute && hashRoute.origin !== 'http://127.0.0.1') return null
  const route = hashRoute || url
  const hostId = route.searchParams.get('hostId') ?? url.searchParams.get('hostId')
  if (hostId && hostId !== 'local') return null
  const id = /^\/local\/([a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12})\/?$/i.exec(route.pathname)?.[1]
  if (id) return {id}
  if (route.pathname === '/' || route.pathname === '/index.html') {
    if (composerThread === undefined || composerThread === null) return {id:null}
    if (typeof composerThread === 'string' &&
        /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(composerThread)) return {id:composerThread}
  }
  return null
}

export function installCodexComposer({
  mountGallery,markup,css,contextFor,decodeImage,conversationNavigation,label,verify
}) {
  if (globalThis.vibeCodexComposer) return globalThis.vibeCodexComposer.count()
  const attr = '[data-vibe-codex-album="button"]'
  const selectors = '[data-codex-composer-root], [data-codex-composer]'
  const leadingControls = '[data-composer-leading-controls]'
  const trailingControls = '[data-composer-trailing-controls]'
  const pending = new Map()
  const doc = new DOMParser().parseFromString(markup,'text/html')
  const theme = new CSSStyleSheet()
  theme.replaceSync(css + `
    :host{display:block;height:100%;overflow:auto;overscroll-behavior:contain;color:var(--fg)}
    @media(prefers-reduced-transparency:no-preference){
      :host{backdrop-filter:blur(24px) saturate(145%)}
    }
    @supports not (backdrop-filter:blur(1px)){:host{background:var(--panel)}}
    #follow{display:none}
    main{padding:16px 18px 22px}.headline{margin:0 0 14px}
    .headline h1{font-size:24px}.top{position:sticky;top:0;z-index:1;padding:8px 12px}
  `)
  let album
  let opener
  let cleanup
  let threadId
  let next = 0
  let frame
  let reportedThread

  function currentContext(button) {
    const route = contextFor(location.href)
    if (!route || route.id) return route
    const root = button?.closest('[data-codex-composer-root]') ??
      [...document.querySelectorAll('[data-codex-composer-root]')]
        .find(node => node.getClientRects().length && !node.closest('[inert],[hidden]'))
    if (root?.getAttribute('data-composer-placement') !== 'thread') return route
    const active = document.querySelector('[data-app-action-sidebar-thread-row][aria-current="page"]')
    const host = active?.getAttribute('data-app-action-sidebar-thread-host-id')
    if (host && host !== 'local') return null
    // Desktop navigation may leave location at /index.html. The composer portal
    // belongs to the visible thread even when its sidebar entry is unavailable.
    const portal = root.querySelector(':scope > [data-above-composer-portal][data-above-composer-conversation-id]')
    const id = portal?.getAttribute('data-above-composer-conversation-id')
    return id ? contextFor(location.href,id) : null
  }

  function remember(context) {
    if (!context?.id || context.id === reportedThread) return
    reportedThread = context.id
    globalThis.vibeCodexAlbumHost(JSON.stringify({action:'remember-thread',url:location.href,thread:context.id}))
  }

  function close(restoreFocus = false) {
    if (!album) return
    cleanup?.()
    for (const [key,request] of pending) {
      clearTimeout(request.timer)
      request.reject(new Error('相册已关闭。'))
      pending.delete(key)
    }
    album.remove()
    album = cleanup = null
    opener.setAttribute('aria-expanded','false')
    if (restoreFocus && opener.isConnected) opener.focus()
  }

  function locateSource({id,provider},row) {
    const {sourceId,location:{turnId} = {}} = row
    if (!threadId || id !== threadId || currentContext(opener)?.id !== id || provider !== 'codex' ||
        !/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(turnId ?? '') ||
        typeof sourceId !== 'string' || sourceId.length > 160) {
      throw new Error('这张图没有可定位的对话记录。')
    }
    const turn = CSS.escape(turnId)
    const item = CSS.escape(sourceId)
    const railAttr = 'data-thread-user-message-navigation-item-id'
    const rail = [...document.querySelectorAll(`button[${railAttr}^="${turn}:"]`)]
      .filter(node => node.getClientRects().length && !node.closest('[hidden]'))
    const marker = rail.find(node => node.getAttribute(railAttr) === turnId + ':' + sourceId) ?? rail[0]
    const unitKey = marker?.getAttribute(railAttr)
    const target = () => {
      const wrapper = document.querySelector(`[data-turn-key="history-content:turn:${turn}"],[data-turn-key="${turn}"]`)
      return wrapper?.querySelector(`[data-history-message-id="${item}"],[data-response-update-item="${item}"]`) ??
        document.querySelector(`[data-response-update-thread="${CSS.escape(id)}"][data-response-update-item="${item}"]`) ??
        document.querySelector(`[data-content-search-unit-key="${CSS.escape(turnId + ':' + sourceId)}"]`) ??
        wrapper ??
        (unitKey ? document.querySelector(`[data-content-search-unit-key="${CSS.escape(unitKey)}"]`) : null)
    }
    const mounted = target()
    if (!mounted && !marker) throw new Error('当前窗口没有可用的轮次定位。')
    close()
    const reveal = node => {
      node.scrollIntoView({block:'center',inline:'nearest',behavior:'instant'})
      node.animate([{outline:'2px solid #597bce'},{outline:'2px solid transparent'}],{duration:1800})
    }
    if (mounted) {
      reveal(mounted)
      return
    }
    marker.click()
    // Codex's native user-message rail can mount turns outside the rendered transcript.
    const deadline = performance.now() + 3000
    const revealWhenMounted = () => {
      if (currentContext()?.id !== id) return
      const node = target()
      if (node) reveal(node)
      else if (performance.now() < deadline) setTimeout(revealWhenMounted,80)
    }
    revealWhenMounted()
  }

  function request(action,args) {
    const context = currentContext(opener)
    if (!context || context.id !== threadId) return Promise.reject(new Error('当前 Codex 对话已切换。'))
    const id = ++next
    return new Promise((resolve,reject) => {
      const timer = setTimeout(() => { pending.delete(id); reject(new Error('读取相册超时。')) },12000)
      pending.set(id,{resolve,reject,timer})
      globalThis.vibeCodexAlbumHost(JSON.stringify({id,action,args,url:location.href,thread:context.id}))
    })
  }

  function response(id,value,error) {
    const item = pending.get(id)
    if (!item) return
    clearTimeout(item.timer)
    pending.delete(id)
    if (error) item.reject(new Error(error))
    else item.resolve(value)
  }

  function position() {
    if (!album) return
    const bounds = opener.getBoundingClientRect()
    const lift = Math.max(16,Math.min(130,innerHeight - bounds.top + 8))
    album.style.bottom = lift + 'px'
    album.style.height = Math.min(620,innerHeight - lift - 16) + 'px'
  }

  function toggle(button) {
    if (album) { close(true); return }
    const context = currentContext(button)
    if (!context) return
    remember(context)
    threadId = context.id
    opener = button
    opener.setAttribute('aria-expanded','true')
    album = document.createElement('section')
    album.dataset.vibeCodexAlbum = 'panel'
    album.setAttribute('role','dialog')
    album.setAttribute('aria-label','对话相册')
    Object.assign(album.style,{
      position:'fixed',right:'16px',width:'min(780px,calc(100vw - 32px))',
      zIndex:'1000',borderRadius:'26px',
      border:'1px solid var(--edge)',boxShadow:'var(--frame-shadow)'
    })
    const shadow = album.attachShadow({mode:'closed'})
    shadow.adoptedStyleSheets = [theme]
    for (const child of doc.body.childNodes) shadow.append(document.importNode(child,true))
    if (threadId) {
      shadow.querySelector('.chooser').style.display = 'none'
    }
    const dismiss = document.createElement('button')
    dismiss.type = 'button'
    dismiss.textContent = '关闭'
    dismiss.setAttribute('aria-label','关闭对话相册')
    dismiss.onclick = () => close(true)
    shadow.getElementById('refresh').after(dismiss)
    document.body.append(album)
    position()
    const fallback = conversationNavigation(request,['codex'])
    cleanup = mountGallery({
      root:shadow,
      scrollContainer:album,
      options:{id:threadId,provider:'codex',clients:{codex:label},showPicker:!threadId,fixedSessions:!!threadId},
      async request(action,args) {
        const value = await request(action,args)
        return action === 'image' ? decodeImage(value) : value
      },
      navigation(selection,row,title) {
        if (!threadId) return fallback(selection,row,title)
        if (!row.location?.turnId) return null
        return {label:'跳到对话原处',run:() => locateSource(selection,row)}
      },
      afterPreview:verify && threadId ? args => request('verify-preview',args) : undefined
    })
    dismiss.focus()
  }

  function newButton() {
    const button = document.createElement('button')
    button.type = 'button'
    button.dataset.vibeCodexAlbum = 'button'
    button.title = '对话相册'
    button.setAttribute('aria-label','对话相册')
    button.setAttribute('aria-haspopup','dialog')
    button.setAttribute('aria-expanded','false')
    Object.assign(button.style,{
      display:'inline-grid',placeItems:'center',width:'26px',height:'26px',flex:'none',
      marginInlineStart:'4px',border:'0',borderRadius:'6px',background:'transparent',color:'inherit',cursor:'pointer'
    })
    const ns = 'http://www.w3.org/2000/svg'
    const icon = document.createElementNS(ns,'svg')
    for (const [key,value] of Object.entries({
      viewBox:'0 0 24 24',width:'17',height:'17',fill:'none',stroke:'currentColor',
      'stroke-width':'1.7','stroke-linecap':'round','stroke-linejoin':'round','aria-hidden':'true'
    })) icon.setAttribute(key,value)
    const picture = document.createElementNS(ns,'path')
    picture.setAttribute('d','M7 3h11a2 2 0 0 1 2 2v1M4 7h13a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V9a2 2 0 0 1 2-2Zm-2 10 4.5-4 3.5 3 3-2.5 6 5M14 11h.01')
    icon.append(picture)
    button.append(icon)
    button.onpointerenter = () => { button.style.background = '#828c8425' }
    button.onpointerleave = () => { button.style.background = 'transparent' }
    button.onclick = event => {
      if (!event.isTrusted) return
      event.stopPropagation()
      toggle(button)
    }
    return button
  }

  function reconcile() {
    frame = null
    const current = currentContext()
    if (document.hasFocus()) remember(current)
    const panelContext = album && currentContext(opener)
    if (album && (!panelContext || panelContext.id !== threadId ||
        current?.id !== threadId || !opener.isConnected)) close()
    if (!current) { for (const button of document.querySelectorAll(attr)) button.remove(); return }
    for (const composer of document.querySelectorAll(selectors)) {
      if (!composer.getClientRects().length || composer.closest('[inert],[hidden]')) continue
      const leading = composer.querySelector(leadingControls)
      const trailing = composer.querySelector(trailingControls)
      const controls = [leading,trailing].find(node =>
        node && getComputedStyle(node).display !== 'none' && !node.closest('[inert],[hidden]'))
      if (!controls) continue
      // The leading group contains a growing spacer around the permissions control.
      // Inserting beside the control keeps the icon with it as the composer widens.
      const anchor = controls === leading && ['permissions','add-context'].map(name =>
        controls.querySelector(`[data-composer-navigation-target="${name}"]`))
        .find(node => node?.getClientRects().length && !node.closest('[inert],[hidden]'))
      const button = composer.querySelector(attr) ?? newButton()
      if (anchor) {
        if (anchor.nextElementSibling !== button) anchor.after(button)
      } else if (button.parentElement !== controls) {
        controls.append(button)
      }
    }
  }

  function defer() {
    if (frame == null) frame = requestAnimationFrame(reconcile)
  }
  function escape(event) {
    if (album && event.key === 'Escape' && !album.matches(':focus-within')) close(true)
  }
  const observer = new MutationObserver(defer)
  observer.observe(document.documentElement,{
    childList:true,subtree:true,attributes:true,
    attributeFilter:['data-above-composer-conversation-id','data-composer-placement','aria-current']
  })
  window.addEventListener('focus',defer)
  window.addEventListener('resize',position)
  window.addEventListener('hashchange',defer)
  window.addEventListener('popstate',defer)
  window.addEventListener('keydown',escape)
  globalThis.vibeCodexComposer = {
    response, count:() => document.querySelectorAll(attr).length,
    dispose() {
      close()
      observer.disconnect()
      cancelAnimationFrame(frame)
      window.removeEventListener('resize',position)
      window.removeEventListener('focus',defer)
      window.removeEventListener('hashchange',defer)
      window.removeEventListener('popstate',defer)
      window.removeEventListener('keydown',escape)
      for (const button of document.querySelectorAll(attr)) button.remove()
      delete globalThis.vibeCodexComposer
    }
  }
  reconcile()
  return globalThis.vibeCodexComposer.count()
}
