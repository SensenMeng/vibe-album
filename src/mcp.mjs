import { createInterface } from 'node:readline'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { Album } from './album.mjs'
import { documentFor, dispatch } from './host.mjs'
import { loadRegistry } from './runtime.mjs'
import { conversationNavigation, decodeImage } from './transports/browser.mjs'
import { createMcpTransport } from './transports/mcp-app.mjs'

const provider = process.argv[2]
const registry = await loadRegistry()
const adapter = registry.get(provider)
const album = new Album(registry)
const ui = 'ui://vibe-album/gallery.html'
const uiMime = 'text/html;profile=mcp-app'
const id = {type:'string',minLength:1,description:'本地对话标识'}
const scope = {provider:{type:'string',enum:registry.ids()},id}
const bootstrap = `
  const transport = (${createMcpTransport.toString()})(${decodeImage.toString()})
  const navigation = (${conversationNavigation.toString()})(transport.request,
    ${JSON.stringify(adapter.openConversation ? [provider] : [])})
  const dispose = mountGallery({...settings,...transport,navigation})
  window.addEventListener('pagehide',() => { dispose(); transport.dispose() },{once:true})
`
const token = {type:'string',pattern:'^[a-f0-9]{64}$'}
const schema = (properties = {}, required = []) => ({type:'object',properties,required,additionalProperties:false})
const appTool = (action, inputSchema) => ({
  name:'album_' + action, description:'对话相册界面操作',inputSchema,_meta:{ui:{visibility:['app']}}
})
const tools = [
  {name:'open_album',title:'对话相册',description:'在当前客户端打开本地对话相册。可提供已知的对话标识。',
    inputSchema:schema({id}),_meta:{ui:{resourceUri:ui},...adapter.mcp?.entrypoints}},
  {name:'open_album_window',description:'用户要求时，在 macOS 上打开 Vibe Album 独立窗口。',
    inputSchema:schema({id})},
  appTool('sessions',schema(scope)),
  appTool('active',schema({provider:scope.provider})),
  appTool('list',schema({...scope,refresh:{type:'boolean'}},['provider','id'])),
  appTool('image',schema({...scope,token,preview:{type:'boolean'}},['provider','id','token'])),
  appTool('origin',schema({...scope,token},['provider','id','token'])),
  appTool('origin_file',schema({...scope,token,file:token},['provider','id','token','file'])),
  appTool('reveal',schema({...scope,token},['provider','id','token'])),
  appTool('conversation',schema(scope,['provider','id']))
]
const content = text => [{type:'text',text}]
const result = (text,structuredContent) => ({content:content(text), structuredContent})
const rpcError = (code,message) => Object.assign(new Error(message),{code})

async function tool(name,args,meta) {
  if (!tools.some(t => t.name === name)) throw rpcError(-32602,'Unknown tool')
  try {
    if (name === 'open_album' || name === 'open_album_window') {
      const threadId = args.id === undefined ? adapter.normalizeId(adapter.mcp?.selectionId?.(meta)) :
        registry.selection(provider,args.id).id
      const selection = threadId ? {id:threadId,provider} : null
      if (name === 'open_album_window') {
        if (process.platform !== 'darwin') throw new Error('通过插件打开窗口要求 macOS。')
        const command = [fileURLToPath(new URL('desktop.mjs',import.meta.url)), '--detached']
        if (threadId) command.push('--provider',provider,'--id',threadId)
        const child = spawn(process.execPath,command,{detached:true,stdio:'ignore'})
        await new Promise((resolve,reject) => { child.once('spawn',resolve); child.once('error',reject) })
        child.unref()
        return result('已启动本地相册窗口。')
      }
      return result('本地相册已就绪。如果客户端没有显示相册，可以调用 open_album_window 打开独立窗口。',{selection})
    }
    if (args.provider && args.provider !== provider) throw new Error('请在独立窗口中切换客户端。')
    const action = name.slice('album_'.length)
    const value = await dispatch(album,action,{...args,provider})
    if (action === 'image') {
      if (value.bytes.length > 8 * 1024 * 1024) throw new Error('此图超过内嵌预览上限，可以在独立窗口查看。')
      return result('图片已载入。',{mime:value.mime,data:value.bytes.toString('base64'),stamp:args.preview ? value.stamp : undefined})
    }
    return result('完成。',value ?? {})
  } catch (error) { return {...result(error.message),isError:true} }
}

async function reply(req) {
  try {
    if (req.id === undefined) return
    let value
    switch (req.method) {
      case 'initialize':
        value = {protocolVersion:['2024-11-05','2025-03-26','2025-06-18','2025-11-25'].includes(req.params?.protocolVersion)
          ? req.params.protocolVersion : '2025-11-25',serverInfo:{name:'vibe-album',version:'0.1.4'},
          capabilities:{tools:{},resources:{}}}
        break
      case 'ping': value = {}; break
      case 'tools/list': value = {tools}; break
      case 'resources/list': value = {resources:[{uri:ui,name:'对话相册',mimeType:uiMime}]}; break
      case 'resources/templates/list': value = {resourceTemplates:[]}; break
      case 'resources/read':
        if (req.params?.uri !== ui) throw rpcError(-32002,'Resource not found')
        value = {contents:[{uri:ui,mimeType:uiMime,text:await documentFor({provider,clients:registry.labels()},bootstrap)}]}
        break
      case 'tools/call': value = await tool(req.params?.name,req.params?.arguments ?? {},req.params?._meta); break
      default: throw rpcError(-32601,'Method not found')
    }
    process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:req.id,result:value}) + '\n')
  } catch (error) {
    process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:req?.id ?? null,error:{
      code:typeof error.code === 'number' ? error.code : req ? -32603 : -32700,message:error.message
    }}) + '\n')
  }
}

const lines = createInterface({input:process.stdin,crlfDelay:Infinity})
const sessionRequests = new Set()
for await (const line of lines) {
  let req
  try { req = JSON.parse(line) } catch (error) {
    process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:null,error:{code:-32700,message:error.message}}) + '\n')
    continue
  }
  // An album's image requests can proceed while the conversation picker is loading.
  if (req?.method === 'tools/call' && req.params?.name === 'album_sessions') {
    const pending = reply(req).finally(() => sessionRequests.delete(pending))
    sessionRequests.add(pending)
  } else await reply(req)
}
await Promise.all(sessionRequests)
