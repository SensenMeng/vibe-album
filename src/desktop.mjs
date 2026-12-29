import { createServer } from 'node:http'
import { randomBytes } from 'node:crypto'
import { parseArgs } from 'node:util'
import { access } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { spawn } from 'node:child_process'
import { Album } from './album.mjs'
import { documentFor, dispatch } from './host.mjs'
import { loadRegistry } from './runtime.mjs'
import { conversationNavigation, createLoopbackRequest } from './transports/browser.mjs'

const {values} = parseArgs({options:{
  provider:{type:'string'},id:{type:'string'}, browser:{type:'boolean'},
  'no-open':{type:'boolean'}, detached:{type:'boolean'}, 'embed-origin':{type:'string'}
}})
const registry = await loadRegistry()
const adapter = values.provider === undefined ? null : registry.get(values.provider)
const selection = values.id === undefined ? null : registry.selection(values.provider,values.id)
const album = new Album(registry)
const embedOrigin = values['embed-origin']
if (embedOrigin && (!/^https?:\/\/(?:127\.0\.0\.1|localhost):[0-9]+$/.test(embedOrigin) ||
  new URL(embedOrigin).origin !== embedOrigin || !values['no-open'] || !adapter?.embedDocument)) {
  throw new Error('客户端未配置本机内嵌相册。')
}
const embedTransport = embedOrigin ? adapter.embedDocument(embedOrigin,selection) : '{}'
const opens = registry.ids().filter(id => registry.get(id).openConversation)
const html = await documentFor({
  provider:embedOrigin || !selection ? values.provider : undefined,
  initialProvider:values.provider, id:selection?.id, clients:registry.labels(),
  ...(embedOrigin ? {follow:false,embedded:true} : {})
},`
  const request = (${createLoopbackRequest.toString()})()
  const fallback = (${conversationNavigation.toString()})(request,${JSON.stringify(opens)})
  const transport = ${embedTransport}
  const dispose = mountGallery({...settings,request,
    navigation:(...args) => transport.navigation?.(...args) ?? fallback(...args)})
  window.addEventListener('pagehide',() => { dispose(); transport.dispose?.() },{once:true})
`)
const token = randomBytes(24).toString('hex')
let lastRequest = Date.now()
const server = createServer(async (req,res) => {
  const prefix = '/' + token + '/'
  const origin = 'http://127.0.0.1:' + server.address().port
  const embedRequest = embedOrigin && req.method === 'GET' && req.url === prefix &&
    req.headers['sec-fetch-dest'] === 'iframe' && req.headers.referer === embedOrigin + '/'
  if (req.headers.host !== origin.slice(7) || (req.headers.origin && req.headers.origin !== origin) ||
    (!embedRequest && req.headers['sec-fetch-site'] === 'cross-site') || !req.url.startsWith(prefix)) {
    res.writeHead(404).end()
    return
  }
  lastRequest = Date.now()
  res.setHeader('Cache-Control','no-store')
  res.setHeader('Referrer-Policy','no-referrer')
  res.setHeader('X-Content-Type-Options','nosniff')
  res.setHeader('Content-Security-Policy',
    "default-src 'none'; img-src blob:; connect-src 'self'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors " +
    (embedOrigin || "'none'"))
  if (req.method === 'GET' && req.url === prefix) {
    res.setHeader('Content-Type','text/html; charset=utf-8')
    res.end(html)
    return
  }
  if (req.method !== 'POST' || req.url !== prefix + 'api' || req.headers['content-type'] !== 'application/json') {
    res.writeHead(404).end()
    return
  }
  res.setHeader('Content-Type','application/json; charset=utf-8')
  try {
    let body = ''
    for await (const chunk of req) {
      body += chunk.toString()
      if (body.length > 16_384) throw new Error('请求过长。')
    }
    const {action,args} = JSON.parse(body)
    if (embedOrigin && args?.provider && args.provider !== adapter.id) {
      throw new Error('请在独立窗口中切换客户端。')
    }
    const result = await dispatch(album,action,embedOrigin ? {...args,provider:adapter.id} : args ?? {})
    if (action === 'image') {
      res.setHeader('Content-Type',result.mime)
      if (args?.preview && result.stamp) res.setHeader('X-Vibe-Album-Thumbnail',result.stamp)
      res.setHeader('Content-Security-Policy',"default-src 'none'; sandbox")
      res.end(result.bytes)
    } else res.end(JSON.stringify(result))
  } catch (error) { res.writeHead(400).end(JSON.stringify({error:error.message})) }
})
server.listen(0,'127.0.0.1')
await new Promise((resolve,reject) => { server.once('listening',resolve); server.once('error',reject) })
const url = 'http://127.0.0.1:' + server.address().port + '/' + token + '/'
if (!values.detached) console.log(url)
if (!values['no-open'] && process.platform === 'darwin') {
  const native = fileURLToPath(new URL('../native/Vibe Album.app/Contents/MacOS/Vibe Album',import.meta.url))
  let command = '/usr/bin/open'
  let args = [url]
  if (!values.browser) {
    try { await access(native); command = native; args = [url] }
    catch (error) { if (error.code !== 'ENOENT') throw error }
  }
  const child = spawn(command,args,{stdio:'ignore'})
  child.once('error',error => console.error(error.message))
  if (command === native) child.once('exit',() => server.close())
}
if (values.detached) setInterval(() => {
  if (Date.now() - lastRequest > 15 * 60_000) server.close()
}, 60_000).unref()
