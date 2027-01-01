function mountGallery({root:galleryRoot,request:call,options:config = {},navigation,watchSelection,afterPreview,scrollContainer}) {
  const $ = id => galleryRoot.getElementById(id)
  let toolSelection
  let initialized
  const kinds = {all:'全部',upload:'上传',generated:'AI 生成',tool:'工具',reference:'引用'}
  const gallery = { sessions: [], selected: '', follow: config.follow ?? (!config.id && !config.showPicker), filter:'all', sort:false,
    merge:false, rows:[], visible:[], revision:null, version:0, selectionVersion:0, viewer:0,
    status:'选择一条本地对话来查看图片。', issues:'', newImages:new Set(), changedThumbs:new Set() }
  const viewers = $('viewer')
  const surface = galleryRoot.host ?? document.body
  if (config.embedded) surface.classList.add('embedded')
  const wide = !scrollContainer && !config.embedded && window === window.top
    ? matchMedia('(min-width: 940px) and (min-height: 500px)') : null
  function layoutPicker() {
    surface.classList.toggle('wide',wide.matches)
    $('thread').size = wide.matches ? 12 : 1
  }
  $('clarity').oninput = event => surface.style.setProperty('--opacity',1 - event.target.value / 100)
  $('density').oninput = event => {
    const anchor = topTile()
    surface.style.setProperty('--tile-size',event.target.value + 'px')
    restoreAnchor(anchor)
  }
  function glint(event) {
    const lens = event.target.closest('.filters,.actions button,.clarity,.arrow')
    if (lens) lens.style.setProperty('--glint',event.clientX - lens.getBoundingClientRect().left + 'px')
  }
  const scrollRoot = scrollContainer || document.scrollingElement
  let tiles = new Map()
  let sections = new Map()
  let imageUrl, selectedPreview, downloadType, previewAnchor
  let interval
  let disposed = false
  const thumbs = new Set()
  const observedThumbs = new Set()
  let requests = 0
  const queued = []
  const formatDate = new Intl.DateTimeFormat('zh-CN', { dateStyle:'long' })
  const formatTime = new Intl.DateTimeFormat('zh-CN', { hour:'2-digit', minute:'2-digit' })

  function schedule(task) {
    queued.push(task)
    pump()
  }
  function pump() {
    while (requests < 2 && queued.length) {
      requests++
      Promise.resolve().then(queued.shift()).finally(() => { requests--; pump() })
    }
  }

  function context(item) {
    const {provider,id} = threadContext(gallery.selected)
    return {provider,id,...(item ? {token:item.token} : {})}
  }
  function count() {
    $('count').textContent = gallery.selected ? gallery.visible.length + ' / ' + gallery.rows.length + ' 张' : ''
  }
  function updateStatus() {
    const empty = gallery.rows.length > 0 && !gallery.visible.length
    $('showAll').hidden = !empty
    const text = [gallery.status, empty && '「' + kinds[gallery.filter] + '」筛选没有匹配的图片。',gallery.issues]
      .filter(Boolean).join('\n')
    if ($('status').textContent !== text) $('status').textContent = text
  }
  function identity(t) { return t.provider + ':' + t.id }
  function threadContext(key) {
    const separator = key.indexOf(':')
    return {provider:key.slice(0,separator),id:key.slice(separator + 1)}
  }
  function selection(t) { return gallery.sessions.find(s => identity(s) === t) }
  function date(time) {
    const value = new Date(time)
    return time && !Number.isNaN(+value) ? value : null
  }
  function filters() {
    $('filters').replaceChildren(...Object.entries(kinds).map(([key,label]) => {
      const button = document.createElement('button')
      button.textContent = label
      button.setAttribute('aria-pressed',gallery.filter === key)
      button.onclick = () => setFilter(key)
      return button
    }))
  }
  function setFilter(key) {
    if (gallery.filter === key) return
    gallery.filter = key
    for (const [index, name] of Object.keys(kinds).entries()) {
      $('filters').children[index].setAttribute('aria-pressed',name === key)
    }
    render()
  }
  function textElement(tag,value,className) {
    const element = document.createElement(tag)
    element.textContent = value
    if (className) element.className = className
    return element
  }
  const lazy = new IntersectionObserver(entries => {
    for (const {target,isIntersecting} of entries) if (isIntersecting) queueThumb(target)
  }, {root:scrollContainer ?? null,rootMargin:'220px'})

  function queueThumb(thumb) {
    if (!observedThumbs.delete(thumb)) return
    lazy.unobserve(thumb)
    schedule(thumb.loadThumb)
  }

  function loadPanelThumbs() {
    const {top,bottom} = viewport()
    for (const thumb of observedThumbs) {
      const rect = thumb.getBoundingClientRect()
      if (rect.bottom > top - 220 && rect.top < bottom + 220) queueThumb(thumb)
    }
  }

  async function image(item, preview) {
    return call('image', {...context(item),preview})
  }

  function viewport() {
    const area = scrollContainer?.getBoundingClientRect()
    const header = $('refresh').closest('.top')
    return {top:header.getBoundingClientRect().bottom, bottom:area?.bottom ?? window.innerHeight}
  }

  function topTile() {
    const {top,bottom} = viewport()
    for (const row of gallery.visible) {
      const node = tiles.get(row.token).button
      const rect = node.getBoundingClientRect()
      if (rect.bottom > top && rect.top < bottom) return {node, offset:rect.top - top}
    }
  }

  function restoreAnchor(anchor) {
    if (anchor?.node.isConnected) {
      scrollRoot.scrollTop += anchor.node.getBoundingClientRect().top - viewport().top - anchor.offset
    }
  }

  function focusTile(tile) {
    const button = tile?.button
    if (!button) return
    button.focus({preventScroll:true})
    const {top,bottom} = viewport()
    const rect = button.getBoundingClientRect()
    if (rect.top < top) scrollRoot.scrollTop += rect.top - top
    else if (rect.bottom > bottom) scrollRoot.scrollTop += rect.bottom - bottom
  }

  function reconcile(parent, children) {
    let next = parent.firstChild
    for (const child of children) {
      if (child === next) next = next.nextSibling
      else parent.insertBefore(child,next)
    }
    while (next) {
      const current = next
      next = next.nextSibling
      current.remove()
    }
  }

  function releaseThumb(tile) {
    observedThumbs.delete(tile.thumb)
    lazy.unobserve(tile.thumb)
    tile.sequence++
    if (!tile.url) return
    URL.revokeObjectURL(tile.url)
    thumbs.delete(tile.url)
    tile.url = null
  }

  function loadThumb(tile, row) {
    releaseThumb(tile)
    tile.failed = false
    tile.stamp = null
    tile.thumb.textContent = '…'
    tile.thumb.removeAttribute('title')
    const seq = tile.sequence
    const current = () => !disposed && tile.sequence === seq && tile.thumb.isConnected
    const fail = message => {
      if (!current()) return
      tile.failed = true
      tile.thumb.textContent = '无法预览'
      if (message) tile.thumb.title = message
    }
    tile.thumb.loadThumb = async () => {
      if (!current()) return
      try {
        const {blob,stamp} = await image(row,true)
        if (!current()) return
        tile.stamp = stamp
        tile.url = URL.createObjectURL(blob)
        thumbs.add(tile.url)
        const img = new Image()
        img.alt = ''
        img.onerror = () => fail()
        img.src = tile.url
        tile.thumb.replaceChildren(img)
      } catch (error) { fail(error.message) }
    }
  }

  function render() {
    if (disposed) return
    if (viewers.open) { gallery.renderPending = true; return }
    gallery.renderPending = false
    const anchor = topTile()
    const focused = galleryRoot.activeElement
    let rows = gallery.rows.filter(r => gallery.filter === 'all' || r.source === gallery.filter)
    if (gallery.sort) rows.reverse()
    if (gallery.merge) {
      const assets = new Map()
      for (const row of rows) {
        const first = assets.get(row.asset)
        if (first) first.repeats++
        else assets.set(row.asset, {...row,repeats:1})
      }
      rows = [...assets.values()]
    }
    const nextTiles = new Map()
    const nextSections = new Map()
    const pendingThumbs = []
    const occurrences = new Map()
    let section, lastDay
    rows.forEach((row,index) => {
      const time = date(row.time)
      const day = time ? formatDate.format(time) : '日期未知'
      if (day !== lastDay) {
        const occurrence = occurrences.get(day) ?? 0
        occurrences.set(day,occurrence + 1)
        const key = day + ':' + occurrence
        section = sections.get(key) ?? {heading:textElement('h2',day,'day'), grid:textElement('div','','grid')}
        section.children = []
        nextSections.set(key,section)
        lastDay = day
      }
      let tile = tiles.get(row.token)
      if (!tile) {
        const button = textElement('button','','tile')
        const thumb = textElement('span',row.remote ? '远程图片' : '…','thumb')
        const title = textElement('strong','')
        const details = textElement('small','')
        const caption = textElement('span','','caption')
        caption.append(title,details)
        button.append(thumb,caption)
        tile = {button,thumb,title,details,sequence:0}
        button.onclick = () => void showViewer(tile.index)
      }
      tile.index = index
      const title = row.label || row.name
      const details = (row.inheritedFrom ? '父会话 · ' : '') + kinds[row.source] + (time ? ' · ' + formatTime.format(time) : '') +
        (row.repeats > 1 ? ' · ' + row.repeats + ' 次' : '')
      if (title !== tile.title.textContent) tile.title.textContent = title
      if (details !== tile.details.textContent) tile.details.textContent = details
      if (!row.remote && (!tiles.has(row.token) || gallery.changedThumbs.has(row.token))) {
        loadThumb(tile,row)
        pendingThumbs.push(tile.thumb)
      }
      nextTiles.set(row.token,tile)
      section.children.push(tile.button)
    })
    reconcile($('groups'),[...nextSections.values()].flatMap(s => [s.heading,s.grid]))
    for (const section of nextSections.values()) reconcile(section.grid,section.children)
    for (const [token,tile] of tiles) if (!nextTiles.has(token)) releaseThumb(tile)
    tiles = nextTiles
    sections = nextSections
    gallery.changedThumbs.clear()
    gallery.visible = rows
    count()
    updateStatus()
    $('newImages').hidden = !rows.some(row => gallery.newImages.has(row.token))
    if (focused?.isConnected && galleryRoot.activeElement !== focused) focused.focus({preventScroll:true})
    restoreAnchor(anchor)
    for (const thumb of pendingThumbs) {
      observedThumbs.add(thumb)
      lazy.observe(thumb)
    }
    if (scrollContainer) loadPanelThumbs()
  }

  function clientLabel(provider) { return config.clients?.[provider] ?? provider }

  function updateOptions() {
    const select = $('thread')
    const listed = selection(gallery.selected)
    const active = listed && listed.title !== listed.id ? listed : gallery.current ?? listed
    select.replaceChildren(new Option('选择一条对话',''))
    for (const t of gallery.sessions) select.append(new Option(clientLabel(t.provider) + ' · ' + t.title,identity(t)))
    if (active && !listed) {
      select.append(new Option(clientLabel(active.provider) + ' · ' + active.title,gallery.selected))
    }
    select.value = gallery.selected
    let title = active?.title || '选一条对话'
    if (active && title === active.id && (active.id === config.id || active.id === toolSelection?.id)) title = '当前对话'
    const provider = active ? clientLabel(active.provider) : '对话相册'
    if ($('title').textContent !== title) $('title').textContent = title
    if ($('provider').textContent !== provider) $('provider').textContent = provider
  }

  let sessionRequest
  function loadSessions() {
    if (sessionRequest) return sessionRequest
    sessionRequest = (async () => {
      try {
        const args = config.provider ? {provider:config.provider} : {}
        if (config.fixedSessions && config.id) args.id = config.id
        const result = await call('sessions',args)
        if (disposed) return
        gallery.sessions = result.rows
        gallery.issues = result.issues.join('\n')
        const anchor = topTile()
        updateOptions()
        updateStatus()
        restoreAnchor(anchor)
      } catch (error) {
        if (disposed) return
        gallery.issues = error.message
        updateStatus()
      }
    })().finally(() => { sessionRequest = null })
    return sessionRequest
  }

  async function loadTitle(thread) {
    const version = gallery.selectionVersion
    const result = await call('sessions',context()).catch(() => null)
    if (disposed || version !== gallery.selectionVersion) return
    const row = result?.rows.find(row => identity(row) === thread)
    if (row) {
      gallery.current = row
      const anchor = topTile()
      updateOptions()
      restoreAnchor(anchor)
    }
  }

  let listingVersion
  async function show(thread, force = false) {
    if (disposed) return
    const version = ++gallery.version
    const changedThread = thread !== gallery.selected
    if (changedThread) {
      gallery.selectionVersion++
      gallery.viewer++
      selectedPreview = previewAnchor = null
      clearOriginal()
      if (viewers.open) viewers.close()
      gallery.selected = thread
      gallery.revision = null
      gallery.rows = []
      gallery.newImages.clear()
      gallery.changedThumbs.clear()
      queued.length = 0
      const selection = threadContext(thread)
      gallery.current = thread ? {...selection,title:selection.id} : null
      gallery.status = thread ? '正在读取图片…' : '选择一条本地对话来查看图片。'
      updateOptions()
      render()
    }
    if (!thread) return
    try {
      listingVersion = version
      const listing = call('list',force ? {...context(),refresh:true} : context())
      if (changedThread && !selection(thread) && !config.fixedSessions) void loadTitle(thread)
      const result = await listing
      if (disposed || version !== gallery.version) return
      const revision = JSON.stringify(result.rows)
      const changedRows = gallery.revision !== revision
      if (changedRows) {
        if (gallery.revision !== null) {
          const previous = new Set(gallery.rows.map(r => r.token))
          const current = new Set(result.rows.map(r => r.token))
          for (const token of gallery.newImages) if (!current.has(token)) gallery.newImages.delete(token)
          for (const token of current) if (!previous.has(token)) gallery.newImages.add(token)
        }
        gallery.rows = result.rows
        gallery.revision = revision
      }
      if (force) {
        const stamps = result.thumbnailStamps ?? {}
        for (const [token,tile] of tiles) {
          if (tile.failed || (tile.stamp && Object.hasOwn(stamps,token) && stamps[token] !== tile.stamp)) {
            gallery.changedThumbs.add(token)
          }
        }
      }
      gallery.status = [
        result.warning,
        result.rows.length ? '' : '这条对话的本地记录里暂无图片。',
        result.malformed ? `有 ${result.malformed} 条记录无法解析。` : '',
        result.pending ? '最后一条记录仍在写入。' : ''
      ].filter(Boolean).join('\n')
      if (changedRows || gallery.changedThumbs.size) render()
      else updateStatus()
    } catch (error) {
      if (disposed || version !== gallery.version) return
      gallery.status = error.message
      updateStatus()
    } finally {
      if (listingVersion === version) listingVersion = undefined
    }
  }

  let refreshVersion = 0
  let refreshing = false
  async function refresh(full = false) {
    if (disposed || (!full && (refreshing || listingVersion !== undefined))) return
    refreshing = true
    const version = ++refreshVersion
    const selectionVersion = gallery.selectionVersion
    const current = () => !disposed && version === refreshVersion && selectionVersion === gallery.selectionVersion
    if (full) void loadSessions()
    try {
      if (gallery.follow && !viewers.open) {
        const marker = await call('active',config.provider ? {provider:config.provider} : {})
        if (!current() || !gallery.follow) return
        if (marker?.id && !viewers.open) {
          const thread = identity(marker)
          if (selection(thread)) { await show(thread,full); return }
          void loadSessions().then(() => {
            if (current() && gallery.follow && !viewers.open && selection(thread)) void show(thread,full)
          })
        }
      }
      await show(gallery.selected,full)
    } catch (error) {
      if (current()) {
        gallery.status = error.message
        updateStatus()
      }
    } finally { if (version === refreshVersion) refreshing = false }
  }

  function clearOriginal() {
    if (imageUrl) URL.revokeObjectURL(imageUrl)
    imageUrl = null
    viewers.style.removeProperty('--art')
    $('original').removeAttribute('src')
    $('save').disabled = true
    $('copy').disabled = true
  }
  async function showViewer(index) {
    const row = gallery.visible[index]
    if (!row) return
    const generation = ++gallery.viewer
    selectedPreview = index
    clearOriginal()
    $('position').textContent = (index + 1) + ' / ' + gallery.visible.length
    $('name').textContent = row.label || row.name
    const time = date(row.time)
    $('type').textContent = kinds[row.source] + (time ? ' · ' + time.toLocaleString('zh-CN') : '')
    $('source').textContent = '记录 ' + row.sourceId
    $('prev').disabled = index === 0
    $('next').disabled = index === gallery.visible.length - 1
    $('imageError').textContent = row.remote ? '远程引用，请回到原对话查看。' : '正在读取原图…'
    $('notice').textContent = ''
    $('origins').replaceChildren()
    $('origin').disabled = row.remote
    $('file').disabled = row.remote
    const destination = navigation?.(context(),row,$('title').textContent)
    $('threadLink').hidden = !destination
    $('threadLink').textContent = destination?.label ?? ''
    if (!viewers.open) {
      previewAnchor = topTile()
      viewers.showModal()
      $('viewerDetails').setAttribute('aria-expanded',viewers.clientWidth >= 700)
    }
    if (row.remote) return
    try {
      const {blob} = await image(row,false)
      if (generation !== gallery.viewer) return
      imageUrl = URL.createObjectURL(blob)
      downloadType = blob.type
      viewers.style.setProperty('--art','url(' + imageUrl + ')')
      $('original').src = imageUrl
      $('original').alt = row.label || row.name
      $('imageError').textContent = ''
      $('save').disabled = false
      $('copy').disabled = false
      if (afterPreview) {
        void $('original').decode().then(() => {
          if (!disposed && generation === gallery.viewer) return afterPreview(context())
        }).catch(() => {})
      }
    } catch (error) { if (generation === gallery.viewer) $('imageError').textContent = error.message }
  }

  const viewerAction = async handler => {
    const row = gallery.visible[selectedPreview]
    const generation = gallery.viewer
    try { await handler(row,generation) } catch (error) {
      if (generation === gallery.viewer) $('notice').textContent = error.message
    }
  }
  $('origin').onclick = () => void viewerAction(async (row,generation) => {
    $('origins').replaceChildren(textElement('p','正在查询…'))
    const result = await call('origin',context(row))
    if (generation !== gallery.viewer) return
    const area = $('origins')
    area.replaceChildren()
    if (result.status === 'unconfigured') area.append(textElement('p','尚未配置 SWPF 实验归档。'))
    if (result.status === 'no_match') area.append(textElement('p','SWPF 实验归档里没有字节完全一致的文件。'))
    if (result.issues?.length) for (const issue of result.issues) area.append(textElement('p',issue.message))
    for (const match of result.matches) {
      const item = document.createElement('details')
      item.open = true
      item.append(textElement('summary',match.runId),textElement('p',match.matchedPath))
      if (!match.records.length) item.append(textElement('p','来源未知'))
      for (const record of match.records) {
        const status = ({verified:'已核实',inferred:'推断',unknown:'未知'})[record.status] || '未知'
        item.append(textElement('p',status + ' · ' + record.id))
        if (record.basis) item.append(textElement('p',record.basis))
        const list = document.createElement('ul')
        for (const file of record.files ?? []) {
          const li = document.createElement('li')
          const button = textElement('button',file.kind + ' · ' + file.path,'artifact-link')
          button.title = '在访达中显示'
          button.onclick = () => void viewerAction(() => call('origin_file',{...context(row),file:file.key}))
          li.append(button)
          list.append(li)
        }
        for (const input of record.inputs ?? []) list.append(textElement('li','输入 · ' + input))
        item.append(list)
      }
      area.append(item)
    }
  })
  $('file').onclick = () => void viewerAction(row => call('reveal',context(row)))
  $('threadLink').onclick = () => void viewerAction(async (row,generation) => {
    const button = $('threadLink')
    if (button.disabled) return
    const destination = navigation?.(context(),row,$('title').textContent)
    if (!destination) return
    button.disabled = true
    if (destination.pending) $('notice').textContent = destination.pending
    try {
      const result = await destination.run()
      if (generation === gallery.viewer) $('notice').textContent = result?.notice ?? ''
    } finally {
      button.disabled = false
    }
  })
  $('save').onclick = () => {
    if (!imageUrl) return
    const anchor = document.createElement('a')
    anchor.href = imageUrl
    const name = gallery.visible[selectedPreview].name
    const extension = ({'image/jpeg':'jpg','image/svg+xml':'svg','image/tiff':'tiff'})[downloadType] ??
      downloadType?.split('/')[1] ?? 'png'
    anchor.download = /\.(?:png|jpe?g|webp|gif|avif|svg|bmp|tiff?)$/i.test(name) ? name : name + '.' + extension
    anchor.click()
  }
  $('copy').onclick = () => void viewerAction(async (_,generation) => {
    const img = $('original')
    const canvas = document.createElement('canvas')
    canvas.width = img.naturalWidth
    canvas.height = img.naturalHeight
    canvas.getContext('2d').drawImage(img,0,0)
    const png = new Promise((resolve,reject) => canvas.toBlob(blob =>
      blob ? resolve(blob) : reject(new Error('无法复制这张图片。')), 'image/png'))
    await navigator.clipboard.write([new ClipboardItem({'image/png':png})])
    if (generation === gallery.viewer) $('notice').textContent = '已复制图片。'
  })
  $('zoom').onclick = () => {
    const on = $('canvas').classList.toggle('zoom')
    $('zoom').setAttribute('aria-pressed',on)
    $('zoom').textContent = on ? '适应窗口' : '实际大小'
  }
  $('viewerDetails').onclick = e => {
    const button = e.currentTarget
    button.setAttribute('aria-expanded',button.getAttribute('aria-expanded') !== 'true')
  }
  $('close').onclick = () => viewers.close()
  $('prev').onclick = () => void showViewer(selectedPreview - 1)
  $('next').onclick = () => void showViewer(selectedPreview + 1)
  viewers.addEventListener('keydown',e => {
    if (e.key === 'ArrowLeft') { e.preventDefault(); $('prev').click() }
    if (e.key === 'ArrowRight') { e.preventDefault(); $('next').click() }
  })
  viewers.addEventListener('close',() => {
    if (disposed || viewers.open || selectedPreview == null) return
    const token = gallery.visible[selectedPreview]?.token
    gallery.viewer++
    selectedPreview = null
    clearOriginal()
    if (gallery.renderPending) render()
    restoreAnchor(previewAnchor)
    previewAnchor = null
    focusTile(tiles.get(token))
  })

  function follow(value) {
    if (gallery.follow !== value) gallery.selectionVersion++
    gallery.follow = value
    $('follow').setAttribute('aria-pressed',value)
    $('follow').textContent = value ? '跟随活动' : '已固定'
  }
  $('thread').onchange = e => { follow(false); void show(e.target.value) }
  $('refresh').onclick = () => void refresh(true)
  $('follow').onclick = () => { follow(!gallery.follow); if (gallery.follow) void refresh() }
  $('sort').onclick = () => { gallery.sort = !gallery.sort; $('sort').setAttribute('aria-pressed',gallery.sort); render() }
  $('duplicates').onclick = () => { gallery.merge = !gallery.merge; $('duplicates').setAttribute('aria-pressed',gallery.merge); render() }
  $('showAll').onclick = () => {
    setFilter('all')
    $('filters').firstElementChild.focus()
  }
  $('newImages').onclick = () => {
    const added = row => gallery.newImages.has(row.token)
    const row = gallery.sort ? gallery.visible.find(added) : gallery.visible.findLast(added)
    if (!row) return
    for (const item of gallery.visible) gallery.newImages.delete(item.token)
    $('newImages').hidden = true
    focusTile(tiles.get(row.token))
  }
  async function applyToolSelection() {
    if (toolSelection?.id) {
      follow(false)
      await show(identity(toolSelection))
    }
  }

  function initialize() {
    if (scrollContainer) scrollRoot.addEventListener('scroll',loadPanelThumbs,{passive:true})
    if (wide) {
      layoutPicker()
      wide.addEventListener('change',layoutPicker)
    }
    if (matchMedia('(hover: hover) and (prefers-reduced-motion: no-preference)').matches) {
      galleryRoot.addEventListener('pointermove',glint)
    }
    filters()
    follow(gallery.follow)
    updateStatus()
    initialized = true
    if (toolSelection?.id) void applyToolSelection()
    else if (config.id) void show((config.initialProvider || config.provider) + ':' + config.id)
    const version = gallery.selectionVersion
    void loadSessions().then(async () => {
      if (!disposed && !config.id && !config.showPicker && version === gallery.selectionVersion) {
        await refresh()
        if (!disposed && version === gallery.selectionVersion && !toolSelection?.id &&
          !gallery.selected && gallery.sessions.length === 1) await show(identity(gallery.sessions[0]))
      }
    })
    interval = setInterval(() => { if (!document.hidden) void refresh() }, 3500)
  }
  const stopWatching = watchSelection?.(selection => {
    toolSelection = selection
    if (initialized) void applyToolSelection()
  })
  initialize()
  return () => {
    disposed = true
    gallery.version++
    gallery.viewer++
    galleryRoot.removeEventListener('pointermove',glint)
    wide?.removeEventListener('change',layoutPicker)
    clearInterval(interval)
    stopWatching?.()
    scrollRoot.removeEventListener('scroll',loadPanelThumbs)
    lazy.disconnect()
    observedThumbs.clear()
    queued.length = 0
    clearOriginal()
    for (const url of thumbs) URL.revokeObjectURL(url)
    thumbs.clear()
  }
}
