export function createMcpTransport(decodeImage) {
  const hostRequests = new Map()
  const listener = new AbortController()
  const subscribers = new Set()
  let selection
  let rpcId = 0

  function rpc(method,params) {
    return new Promise((resolve,reject) => {
      const id = ++rpcId
      const timeout = setTimeout(() => {
        hostRequests.delete(id)
        reject(new Error('宿主没有响应。'))
      },15000)
      hostRequests.set(id,{resolve,reject,timeout})
      window.parent.postMessage({jsonrpc:'2.0',id,method,params},'*')
    })
  }

  window.addEventListener('message',event => {
    if (event.source !== window.parent || event.data?.jsonrpc !== '2.0') return
    const {id,result,error,method,params} = event.data
    if (method === 'ui/notifications/tool-result') {
      const next = params?.structuredContent?.selection
      if (next) {
        selection = next
        for (const callback of subscribers) callback(selection)
      }
      return
    }
    const pending = hostRequests.get(id)
    if (!pending) return
    clearTimeout(pending.timeout)
    hostRequests.delete(id)
    if (error) pending.reject(new Error(error.message))
    else pending.resolve(result)
  },{signal:listener.signal})

  const hostReady = rpc('ui/initialize',{
    appInfo:{name:'Vibe Album',version:'0.1.4'},appCapabilities:{},protocolVersion:'2026-01-26'
  }).then(() => {
    window.parent.postMessage({jsonrpc:'2.0',method:'ui/notifications/initialized'},'*')
  })
  const reportSize = new ResizeObserver(() => {
    window.parent.postMessage({jsonrpc:'2.0',method:'ui/notifications/size-changed',
      params:{height:Math.min(760,Math.ceil(document.body.scrollHeight))}},'*')
  })
  reportSize.observe(document.body)

  return {
    async request(action,args = {}) {
      await hostReady
      const value = await rpc('tools/call',{name:'album_' + action,arguments:args})
      if (value.isError) throw new Error(value.content?.[0]?.text || '查询失败。')
      return action === 'image' ? decodeImage(value.structuredContent) : value.structuredContent
    },
    watchSelection(callback) {
      subscribers.add(callback)
      if (selection) callback(selection)
      return () => subscribers.delete(callback)
    },
    dispose() {
      listener.abort()
      reportSize.disconnect()
      for (const {reject,timeout} of hostRequests.values()) {
        clearTimeout(timeout)
        reject(new Error('相册已关闭。'))
      }
      hostRequests.clear()
      subscribers.clear()
    }
  }
}
