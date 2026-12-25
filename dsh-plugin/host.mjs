import { realpath } from 'node:fs/promises'
import { homedir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { pathToFileURL } from 'node:url'

export const inject = ['webServer']
const prefix = '/vibe-album/session'
const actions = new Set(['sessions','list','image','origin','reveal','origin_file'])

export async function apply(ctx) {
  const runtime = process.env.VIBE_ALBUM_RUNTIME || join(homedir(),'Library/Application Support/Vibe Album/runtime/current')
  if (!isAbsolute(runtime)) throw new Error('VIBE_ALBUM_RUNTIME 必须是绝对路径。')
  const release = await realpath(runtime)
  const fromRuntime = name => import(pathToFileURL(join(release,'src',name)).href)
  const [{createRegistry},{Album},{dshAdapter},{documentFor,dispatch},{createLoopbackRequest,conversationNavigation}] =
    await Promise.all(['runtime.mjs','album.mjs','adapters/dsh.mjs','host.mjs','transports/browser.mjs'].map(fromRuntime))
  const dsh = dshAdapter()
  const registry = createRegistry(undefined,[dsh])
  const album = new Album(registry)

  ctx.effect(() => ctx.webServer.register({
    kind:'prefix',path:prefix,auth:'required',
    async handler(req,res,peer) {
      if (peer?.principal.kind !== 'owner') { res.writeHead(403).end(); return }
      const url = new URL(req.url,'http://127.0.0.1')
      const match = /^\/([^/]+)\/(api)?$/.exec(url.pathname.slice(prefix.length))
      const id = dsh.normalizeId(match?.[1])
      if (!id) { res.writeHead(404).end(); return }
      res.setHeader('Cache-Control','no-store')
      res.setHeader('X-Content-Type-Options','nosniff')
      res.setHeader('Referrer-Policy','no-referrer')
      if (!match[2] && req.method === 'GET') {
        res.setHeader('Content-Type','text/html; charset=utf-8')
        res.setHeader('Content-Security-Policy',
          "default-src 'none'; img-src blob:; connect-src 'self'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'self'")
        const bootstrap = `const request = (${createLoopbackRequest.toString()})()
          const navigation = (${conversationNavigation.toString()})(request,[])
          window.addEventListener('pagehide',mountGallery({...settings,request,navigation}),{once:true})`
        res.end(await documentFor({provider:'dsh',id,clients:registry.labels(),fixedSessions:true},bootstrap))
        return
      }
      if (!match[2] || req.method !== 'POST' ||
          !/^application\/json(?:;|$)/i.test(req.headers['content-type'] ?? '') ||
          req.headers['sec-fetch-site'] === 'cross-site' ||
          (req.headers.origin && (!URL.canParse(req.headers.origin) ||
            new URL(req.headers.origin).host !== req.headers.host))) {
        res.writeHead(403).end()
        return
      }
      res.setHeader('Content-Type','application/json; charset=utf-8')
      try {
        let body = ''
        for await (const chunk of req) {
          body += chunk.toString()
          if (body.length > 16_384) throw new Error('请求过长。')
        }
        const {action,args = {}} = JSON.parse(body)
        if (!actions.has(action) || (args.provider && args.provider !== 'dsh') || (args.id && args.id !== id)) {
          res.writeHead(403).end(JSON.stringify({error:'此相册只读取当前 DSH 会话。'}))
          return
        }
        const result = await dispatch(album,action,{...args,provider:'dsh',id})
        if (action === 'image') {
          res.setHeader('Content-Type',result.mime)
          if (args.preview && result.stamp) res.setHeader('X-Vibe-Album-Thumbnail',result.stamp)
          res.setHeader('Content-Security-Policy',"default-src 'none'; sandbox")
          res.end(result.bytes)
        } else res.end(JSON.stringify(result))
      } catch (error) {
        res.writeHead(400).end(JSON.stringify({error:error.message}))
      }
    }
  }), 'vibe-album: DSH session album')
}
