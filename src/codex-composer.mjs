import { readFile, readlink, realpath } from 'node:fs/promises'
import { renameSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { setTimeout as delay } from 'node:timers/promises'
import { Album } from './album.mjs'
import { dispatch, galleryAssets } from './host.mjs'
import { loadRegistry } from './runtime.mjs'
import { conversationNavigation, decodeImage } from './transports/browser.mjs'
import { uuid } from './readers.mjs'
import { codexComposerContext, installCodexComposer } from './codex-composer-widget.mjs'

const run = promisify(execFile)
const worldName = 'vibe-album-codex-composer'
const binding = 'vibeCodexAlbumHost'

export async function composerSource(verify = false, registry) {
  const {markup,css,script} = await galleryAssets()
  const label = (registry ?? await loadRegistry()).get('codex').label
  return `if (window === window.top && location.origin === 'app://-') {
    ${script}
    (${installCodexComposer.toString()})({
      mountGallery, markup:${JSON.stringify(markup)}, css:${JSON.stringify(css)},
      contextFor:${codexComposerContext.toString()}, decodeImage:${decodeImage.toString()},
      conversationNavigation:${conversationNavigation.toString()}, label:${JSON.stringify(label)}, verify:${verify}
    })
  }`
}

export async function composerData(album,href,action,args,thread) {
  const context = codexComposerContext(href,thread)
  if (!context) throw new Error('当前不是本机 Codex 对话。')
  const id = context.id ?? args?.id
  if (action === 'sessions') {
    if (context.id && args?.id && context.id !== args.id) throw new Error('请从相册选择一条本机对话。')
    return album.sessions('codex', id)
  }
  if (!['list','image','origin','origin_file','reveal','conversation'].includes(action)) {
    throw new Error('相册面板不支持此操作。')
  }
  if (!uuid.test(id ?? '') || args?.id !== id || args?.provider !== 'codex') {
    throw new Error('请从相册选择一条本机对话。')
  }
  const result = await dispatch(album,action,{...args,id,provider:'codex'})
  return action === 'image' ? {mime:result.mime,data:result.bytes.toString('base64'),stamp:args.preview ? result.stamp : undefined} : result
}

class WindowConnection {
  constructor(socketUrl,source,album,verify,rememberPath) {
    this.socket = new WebSocket(socketUrl)
    this.source = source
    this.album = album
    this.verify = verify
    this.rememberPath = rememberPath
    this.seq = 0
    this.pending = new Map()
    this.contexts = new Set()
    this.socket.onmessage = event => void this.receive(JSON.parse(event.data))
    this.socket.onclose = () => {
      for (const [,reply] of this.pending) reply.reject(new Error('Codex 窗口已关闭。'))
    }
  }

  async receive(message) {
    if (message.id !== undefined) {
      const pending = this.pending.get(message.id)
      if (message.error) pending?.reject(new Error(message.error.message))
      else pending?.resolve(message.result)
      return
    }
    const data = message.params
    if (message.method === 'Runtime.executionContextsCleared') this.contexts.clear()
    if (message.method === 'Runtime.executionContextDestroyed') this.contexts.delete(data.executionContextId)
    if (message.method === 'Runtime.executionContextCreated' &&
      data.context.name === worldName && data.context.auxData?.frameId === this.frame) {
      this.contexts.add(data.context.id)
    }
    if (message.method !== 'Runtime.bindingCalled' || data.name !== binding ||
      !this.contexts.has(data.executionContextId)) return
    let payload
    try { payload = JSON.parse(data.payload) } catch { return }
    if (this.rememberPath && payload?.action === 'remember-thread') {
      try {
        const id = codexComposerContext(payload.url,payload.thread)?.id
        if (!id || id !== payload.thread) return
        const temporary = this.rememberPath + '.tmp'
        writeFileSync(temporary,id + '\n',{mode:0o600})
        renameSync(temporary,this.rememberPath)
      } catch (error) { console.error('无法保存 Codex 当前对话。',error.message) }
      return
    }
    if (!Number.isSafeInteger(payload?.id)) return
    const {id,action,args,url,thread} = payload
    let result
    let error
    try {
      if (this.verify && action === 'verify-preview') {
        const context = codexComposerContext(url,thread)
        if (!context?.id || context.id !== args?.id) throw new Error('预览不属于当前 Codex 对话。')
        console.log('gallery-preview-rendered')
        result = null
      } else {
        result = await composerData(this.album,url,action,args,thread)
      }
    }
    catch (failure) { error = failure.message }
    await this.evaluate(data.executionContextId,
      'globalThis.vibeCodexComposer?.response(...' + JSON.stringify([id,result,error]) + ')').catch(() => {})
  }

  async send(method,params) {
    const id = ++this.seq
    let timer
    try {
      return await new Promise((resolve,reject) => {
        timer = setTimeout(() => reject(new Error('Codex 调试连接超时。')),3000)
        this.pending.set(id,{resolve,reject})
        this.socket.send(JSON.stringify({id,method,params}))
      })
    } finally { clearTimeout(timer); this.pending.delete(id) }
  }

  async evaluate(contextId,expression) {
    const reply = await this.send('Runtime.evaluate',{expression,contextId,returnByValue:true,allowUnsafeEvalBlockedByCSP:false})
    if (reply.exceptionDetails) throw new Error(reply.exceptionDetails.exception?.description ?? '无法挂载 Codex 相册。')
    return reply.result?.value
  }

  async start() {
    await new Promise((resolve,reject) => {
      const timeout = setTimeout(() => reject(new Error('无法连接 Codex 本机窗口。')),3000)
      this.socket.onopen = () => { clearTimeout(timeout); resolve() }
      this.socket.onerror = () => { clearTimeout(timeout); reject(new Error('Codex 本机调试端口不可用。')) }
    })
    await this.send('Page.enable')
    this.frame = (await this.send('Page.getFrameTree')).frameTree.frame.id
    await this.send('Runtime.enable')
    await this.send('Runtime.addBinding',{name:binding,executionContextName:worldName})
    this.script = (await this.send('Page.addScriptToEvaluateOnNewDocument',{source:this.source,worldName})).identifier
    const world = await this.send('Page.createIsolatedWorld',{frameId:this.frame,worldName})
    this.contexts.add(world.executionContextId)
    const count = await this.evaluate(world.executionContextId,this.source)
    console.log('Codex 相册输入栏已连接。当前窗口按钮数',count ?? 0)
  }

  async close() {
    if (this.socket.readyState === WebSocket.OPEN) {
      await Promise.allSettled([
        ...[...this.contexts].map(id => this.evaluate(id,'globalThis.vibeCodexComposer?.dispose()')),
        ...(this.script ? [this.send('Page.removeScriptToEvaluateOnNewDocument',{identifier:this.script})] : [])
      ])
    }
    this.socket.close()
  }
}

export async function targetList(profile) {
  try {
    const path = join(profile,'DevToolsActivePort')
    const port = Number((await readFile(path,'utf8')).split('\n')[0])
    if (!Number.isInteger(port) || port < 1 || port > 65535) return null
    const response = await fetch('http://127.0.0.1:' + port + '/json/list',
      {redirect:'error',signal:AbortSignal.timeout(1800)})
    if (!response.ok) throw new Error('Codex 本机调试端口返回 HTTP ' + response.status)
    const targets = await response.json()
    return targets.filter(target => {
      if (target.type !== 'page' || !target.url?.startsWith('app://-/') || !target.webSocketDebuggerUrl) return false
      const ws = new URL(target.webSocketDebuggerUrl)
      return ws.protocol === 'ws:' && ws.hostname === '127.0.0.1' && Number(ws.port) === port &&
        ws.pathname.startsWith('/devtools/page/')
    })
  } catch (error) {
    if (error.name === 'TimeoutError') {
      console.warn('Codex 窗口探测超时，将重试。')
      return undefined
    }
    if (error.code === 'ENOENT' || error.cause?.code === 'ECONNREFUSED') return null
    throw error
  }
}

async function hasRunningProfile(profile) {
  try {
    const pid = /-(\d+)$/.exec(await readlink(join(profile,'SingletonLock')))?.[1]
    if (!pid) return false
    process.kill(Number(pid),0)
    return true
  } catch (error) {
    if (error.code === 'EPERM') return true
    if (error.code === 'ENOENT' || error.code === 'ESRCH' || error.code === 'EINVAL') return false
    throw error
  }
}

async function main() {
  if (process.platform !== 'darwin') throw new Error('Codex 输入栏相册当前仅支持 macOS。')
  const {values} = parseArgs({options:{
    launch:{type:'boolean'},profile:{type:'string'},wait:{type:'boolean'},verify:{type:'boolean'},
    remember:{type:'string'}
  }})
  if (values.launch && values.profile) throw new Error('自定义配置只能用于连接已经打开的 Codex。')
  const profile = values.profile || join(homedir(),'Library','Application Support','Codex')
  let targets = await targetList(profile)
  if (targets === null && values.launch) {
    if (await hasRunningProfile(profile)) {
      throw new Error('Codex 还在运行，当前窗口没有开启本机调试。请用 ⌘Q 完整退出，再双击「启动 Codex 相册」。')
    }
    await run('/usr/bin/open',['-a','/Applications/ChatGPT.app','--args',
      '--remote-debugging-address=127.0.0.1','--remote-debugging-port=0'])
  }
  if (values.launch || values.wait || targets === undefined) {
    for (let i = 0; i < 40 && targets == null; i++) {
      await delay(500)
      targets = await targetList(profile)
    }
  }
  if (targets == null) throw new Error(values.wait
    ? '等待本机 Codex 调试端口超时。'
    : '没有找到启用本机调试的 Codex。请完整退出 Codex，再用「启动 Codex 相册」打开。')

  const registry = await loadRegistry()
  const source = await composerSource(values.verify,registry)
  const album = new Album(registry)
  const controller = new AbortController()
  const windows = new Map()
  const stop = () => controller.abort()
  process.once('SIGINT',stop)
  process.once('SIGTERM',stop)
  try {
    while (!controller.signal.aborted && targets !== null) {
      const desired = new Set(targets.map(t => t.id))
      for (const [id,window] of windows) {
        if (desired.has(id) && window.socket.readyState === WebSocket.OPEN) continue
        await window.close()
        windows.delete(id)
      }
      for (const target of targets) {
        if (windows.has(target.id)) continue
        const window = new WindowConnection(target.webSocketDebuggerUrl,source,album,values.verify,values.remember)
        try { await window.start(); windows.set(target.id,window) }
        catch (error) { await window.close(); console.error(error.message) }
      }
      await delay(2000,undefined,{signal:controller.signal})
      do {
        targets = await targetList(profile)
        if (targets === undefined) await delay(2000,undefined,{signal:controller.signal})
      } while (targets === undefined && !controller.signal.aborted)
    }
  } catch (error) { if (error.name !== 'AbortError') throw error }
  finally {
    process.removeListener('SIGINT',stop)
    process.removeListener('SIGTERM',stop)
    await Promise.allSettled([...windows.values()].map(window => window.close()))
  }
}

const entry = process.argv[1] && await realpath(process.argv[1]).catch(() => null)
if (entry && pathToFileURL(entry).href === import.meta.url) {
  await main().catch(error => { console.error(error.message); process.exitCode = 1 })
}
