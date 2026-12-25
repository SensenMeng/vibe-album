// Runs in the captured Antigravity page's main world. The native pagination
// callback belongs to React and is unavailable in the widget's isolated world.
export async function locateAntigravitySource(origin, conversationId, stepIndex) {
  if (!Number.isSafeInteger(stepIndex) || stepIndex < 0) throw new Error('图片没有可定位的步骤。')
  const frame = document.querySelector('[data-vibe-album="panel"] iframe')
  const active = () => !!frame?.isConnected && location.origin === origin &&
    location.pathname.replace(/\/$/, '') === '/c/' + conversationId
  if (!active()) throw new Error('当前反重力对话已切换。')

  function navigator() {
    let host
    for (const node of document.querySelectorAll('[data-testid="conversation-navigator"],[data-step-list]')) {
      const key = Object.keys(node).find(name => name.startsWith('__reactFiber$'))
      let fiber = key && node[key]
      if (!fiber) continue
      let root = fiber
      while (root.return) root = root.return
      if (root.stateNode?.current && root.stateNode.current !== root && fiber.alternate) fiber = fiber.alternate
      let navigation
      for (; fiber; fiber = fiber.return) {
        const props = fiber.memoizedProps
        if (typeof props?.value?.jumpTo === 'function' && Array.isArray(props.value.turns)) navigation = props.value
        if (props?.conversationId === conversationId && typeof props.navigateTo === 'function' &&
            Array.isArray(props.turns) && props.trajectorySlice && props.sections?.sections instanceof Map) {
          if (navigation?.turns === props.turns) return {host:props,navigation}
          host ??= props
          break
        }
      }
    }
    return {host}
  }

  const sections = host => [...(host?.sections.sections ?? [])]
    .filter(([key]) => !host.sections.pendingDetach?.has(key)).map(([,section]) => section)
  function renderedStep(host) {
    for (const {element} of sections(host)) {
      const node = element.querySelector(`[data-step-index="${stepIndex}"]`)
      if (node?.getClientRects().length && !node.closest('[hidden],[inert]')) return node
    }
  }
  const reveal = (node, kind) => {
    node.scrollIntoView({block:'center',inline:'nearest',behavior:'instant'})
    node.animate([{outline:'2px solid #597bce'},{outline:'2px solid transparent'}],{duration:1700})
    return kind
  }
  const {host,navigation} = navigator()
  if (!host || stepIndex >= host.trajectorySlice.totalStepsLength) {
    throw new Error('当前窗口没有可用的历史步骤定位。')
  }
  const mounted = renderedStep(host)
  if (mounted) return reveal(mounted,'step')
  // The host maps absolute step numbers to its own rendered turns. Jumping by
  // that index also lets its scroll controller hold the historical viewport.
  const turnIndex = host.turns.findLastIndex(item => item.startStepIndex <= stepIndex)
  if (turnIndex < 0 || !navigation?.jumpTo(turnIndex)) {
    host.autoScrollRef?.current?.stopAutoScroll?.()
    host.navigateTo(stepIndex)
  }
  const deadline = performance.now() + 7500
  let groupReadyAt = null
  while (active() && performance.now() < deadline) {
    const {host:current} = navigator()
    const node = renderedStep(current)
    if (node) return reveal(node,'step')
    const slice = current?.trajectorySlice
    const start = slice?.stepsSlice?.startIndex ?? 0
    const end = slice?.stepsSlice?.endIndexExclusive ?? slice?.totalStepsLength
    if (slice) {
      const turn = current.turns.findLast(item => item.startStepIndex <= stepIndex)
      for (const section of sections(current)) {
        if (section.startStepIndex !== turn?.startStepIndex ||
            !section.element?.getClientRects().length) continue
        const now = performance.now()
        groupReadyAt ??= now
        // Give precise step markup time to mount before using a grouped turn.
        if (now - groupReadyAt < (stepIndex >= start && stepIndex < end ? 300 : 550)) break
        const user = stepIndex === turn.startStepIndex ? section.element.querySelector('[data-testid="user-input-step"]') : null
        return reveal(user ?? section.element,user ? 'step' : 'turn')
      }
    }
    await new Promise(resolve => setTimeout(resolve,90))
  }
  throw new Error(active() ? '未能载入图片所在的历史步骤。' : '当前反重力对话已切换。')
}
