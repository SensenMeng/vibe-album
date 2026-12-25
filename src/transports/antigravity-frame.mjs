export function mountFrameTransport({origin,selection}) {
  const listener = new AbortController()
  let next = 0
  const pending = new Map()
  window.addEventListener('message',event => {
    if (event.source !== window.parent || event.origin !== origin ||
        event.data?.type !== 'vibe-album-locate-result') return
    pending.get(event.data.request)?.(event.data.error)
  },{signal:listener.signal})
  window.parent.postMessage({type:'vibe-album-ready'},origin)

  return {
    navigation(current,row) {
      const stepIndex = row.location?.stepIndex
      if (!selection || current.id !== selection.id || current.provider !== selection.provider ||
          !Number.isSafeInteger(stepIndex) || stepIndex < 0) return null
      return {
        label:'跳到对话原处',
        pending:'正在加载图片所在的步骤…',
        run:() => new Promise((resolve,reject) => {
          const request = ++next
          const timer = setTimeout(() => finish('未能完成步骤定位，请重试。'),11500)
          function finish(error) {
            clearTimeout(timer)
            pending.delete(request)
            if (error) reject(new Error(error))
            else resolve()
          }
          pending.set(request,finish)
          window.parent.postMessage({type:'vibe-album-locate-step',request,id:selection.id,stepIndex},origin)
        })
      }
    },
    dispose() {
      listener.abort()
      for (const finish of pending.values()) finish('相册已关闭。')
    }
  }
}
