export function decodeImage({data,mime,stamp}) {
  const blob = new Blob([Uint8Array.from(atob(data),ch => ch.charCodeAt(0))],{type:mime})
  return {blob,stamp}
}

export function conversationNavigation(request, opens) {
  return (selection,row,title) => opens.includes(selection.provider) ? {
    label:'回到对话',
    run:() => request('conversation',selection)
  } : {
    label:'复制对话定位信息',
    async run() {
      await navigator.clipboard.writeText(title + '\n' + selection.id + ' · ' + row.sourceId)
      return {notice:'已复制对话标题、ID 和记录编号。'}
    }
  }
}

export function createLoopbackRequest() {
  return async (action,args = {}) => {
    const response = await fetch('./api',{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({action,args})})
    if (response.ok && action === 'image') {
      return {blob:await response.blob(),stamp:response.headers.get('X-Vibe-Album-Thumbnail')}
    }
    const result = await response.json()
    if (!response.ok) throw new Error(result.error)
    return result
  }
}
