import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { setTimeout as delay } from 'node:timers/promises'
import { composerConversationId, mountComposer } from './composer-widget.mjs'
import { locateAntigravitySource } from './antigravity-source-navigation.mjs'

const binding = 'vibeAlbumHost'
const worldName = 'vibe-album-composer'
const desktop = fileURLToPath(new URL('desktop.mjs',import.meta.url))
const marker = join(homedir(),'Library','Application Support','Antigravity','DevToolsActivePort')
const clients = new Map()
const controller = new AbortController()

function antigravityOrigin(target, port) {
  if (target.type !== 'page' || !target.webSocketDebuggerUrl) return null
  const page = new URL(target.url)
  const socket = new URL(target.webSocketDebuggerUrl)
  if (!['http:','https:'].includes(page.protocol) || !['127.0.0.1','localhost'].includes(page.hostname) ||
    !page.port || socket.protocol !== 'ws:' || socket.hostname !== '127.0.0.1' ||
    Number(socket.port) !== port || !socket.pathname.startsWith('/devtools/page/')) return null
  return /Antigravity|\((?:SSH|WSL):/i.test(target.title) &&
    (page.pathname === '/' || composerConversationId(page.pathname)) ? page.origin : null
}

class ComposerConnection {
  constructor(target, origin) {
    this.origin = origin
    this.socket = new WebSocket(target.webSocketDebuggerUrl)
    this.pending = new Map()
    this.seq = 0
    this.generation = 0
    this.contexts = new Set()
    this.socket.addEventListener('message', event => void this.onMessage(JSON.parse(event.data)))
    this.socket.addEventListener('close', () => {
      this.stopFrame()
      for (const {reject} of this.pending.values()) reject(new Error('Antigravity 窗口已关闭。'))
    })
  }

  async onMessage(message) {
    if (message.id !== undefined) {
      const item = this.pending.get(message.id)
      if (message.error) item?.reject(new Error(message.error.message))
      else item?.resolve(message.result)
      return
    }
    const params = message.params
    if (message.method === 'Runtime.executionContextsCleared') {
      this.contexts.clear()
      this.stopFrame()
    }
    if (message.method === 'Runtime.executionContextCreated' &&
      params.context.name === worldName && params.context.auxData?.frameId === this.frameId) {
      this.contexts.add(params.context.id)
    }
    if (message.method === 'Runtime.executionContextDestroyed') this.contexts.delete(params.executionContextId)
    if (message.method !== 'Runtime.bindingCalled' || params.name !== binding ||
      !this.contexts.has(params.executionContextId)) return
    const contextId = params.executionContextId
    let generation = this.generation
    try {
      const {action,route,request,stepIndex} = JSON.parse(params.payload)
      const id = composerConversationId(route)
      if (route !== '/' && !id) return
      if (action === 'close' || action === 'cancel-frame') { this.stopFrame(); return }
      if (action === 'locate-step') {
        if (id && this.frameServer && Number.isSafeInteger(request) &&
            Number.isSafeInteger(stepIndex) && stepIndex >= 0) {
          return await this.locate(contextId,generation,id,stepIndex,request)
        }
        return
      }
      const args = [desktop,'--provider','antigravity',...(id ? ['--id',id] : [])]
      if (action === 'undock') {
        this.stopFrame()
        const child = spawn(process.execPath,[...args,'--detached'],{detached:true,stdio:'ignore'})
        child.on('error',error => console.error(error.message))
        child.unref()
      } else if (action === 'open') {
        this.stopFrame()
        generation = this.generation
        const child = spawn(process.execPath,[...args,'--no-open','--embed-origin',this.origin],
          {stdio:['ignore','pipe','inherit']})
        this.frameServer = child
        const url = await this.readUrl(child)
        if (generation === this.generation) {
          await this.evaluate(contextId,'globalThis.vibeAlbumComposer?.show(' + JSON.stringify(url) + ')')
        }
      }
    } catch (error) {
      if (generation !== this.generation) return
      console.error('无法打开 Antigravity 相册。',error.message)
      await this.evaluate(contextId,'globalThis.vibeAlbumComposer?.fail("无法加载相册，可以点「独立窗口」。")')
        .catch(() => {})
    }
  }

  async locate(contextId,generation,id,stepIndex,request) {
    let error
    try {
      const args = [this.origin,id,stepIndex].map(value => JSON.stringify(value)).join(',')
      const result = await this.send('Runtime.evaluate',{
        expression:'(' + locateAntigravitySource + ')(' + args + ')',
        awaitPromise:true,returnByValue:true,allowUnsafeEvalBlockedByCSP:false
      },10000)
      if (result.exceptionDetails || !['step','turn'].includes(result.result?.value)) {
        error = '反重力未能定位图片所在的历史步骤。'
      }
    } catch {
      error = '反重力历史步骤加载超时，请重试。'
    }
    if (generation === this.generation) {
      await this.evaluate(contextId,'globalThis.vibeAlbumComposer?.located(...' +
        JSON.stringify([request,error]) + ')').catch(() => {})
    }
  }

  async readUrl(child) {
    const output = createInterface({input:child.stdout})
    try {
      const line = await new Promise((resolve,reject) => {
        const timer = setTimeout(() => finish(reject,new Error('本地相册连接超时。')),4500)
        function finish(callback,value) {
          clearTimeout(timer)
          output.removeListener('line',onLine)
          child.removeListener('error',onError)
          child.removeListener('exit',onExit)
          callback(value)
        }
        const onError = error => finish(reject,error)
        const onExit = () => finish(reject,new Error('本地相册服务退出。'))
        const onLine = line => finish(resolve,line)
        output.once('line',onLine)
        child.once('error',onError)
        child.once('exit',onExit)
      })
      if (!/^http:\/\/127\.0\.0\.1:\d+\/[a-f0-9]{48}\/$/.test(line)) throw new Error('本地相册地址格式无效。')
      return line
    } finally { output.close() }
  }

  async send(method,params,timeoutMs = 2400) {
    const id = ++this.seq
    const reply = new Promise((resolve,reject) => {
      this.pending.set(id,{resolve,reject})
      this.socket.send(JSON.stringify({id,method,params}))
    })
    let timer
    try {
      return await Promise.race([reply,new Promise((_,reject) => {
        timer = setTimeout(() => reject(new Error('Antigravity 调试连接超时。')),timeoutMs)
      })])
    } finally { clearTimeout(timer); this.pending.delete(id) }
  }

  async evaluate(contextId,expression) {
    const value = await this.send('Runtime.evaluate',{contextId,expression,returnByValue:true})
    if (value.exceptionDetails) throw new Error('无法初始化相册输入栏组件。')
    return value.result?.value
  }

  async start() {
    await new Promise((resolve,reject) => {
      const timer = setTimeout(() => reject(new Error('未能连接本机 Antigravity 窗口。')),2400)
      this.socket.addEventListener('open',() => { clearTimeout(timer); resolve() },{once:true})
      this.socket.addEventListener('error',() => { clearTimeout(timer); reject(new Error('本机 Antigravity 调试端口不可用。')) },{once:true})
    })
    await this.send('Page.enable')
    const frame = await this.send('Page.getFrameTree')
    this.frameId = frame.frameTree.frame.id
    await this.send('Runtime.enable')
    await this.send('Runtime.addBinding',{name:binding,executionContextName:worldName})
    const source = `if (window === window.top && location.origin === ${JSON.stringify(this.origin)}) (${mountComposer.toString()})()`
    this.script = (await this.send('Page.addScriptToEvaluateOnNewDocument',{source,worldName})).identifier
    const world = await this.send('Page.createIsolatedWorld',{frameId:this.frameId,worldName})
    this.contexts.add(world.executionContextId)
    const count = await this.evaluate(world.executionContextId,source)
    console.log('Antigravity 相册输入栏已连接。按钮数',count ?? 0)
  }

  stopFrame() {
    this.generation++
    this.frameServer?.kill()
    this.frameServer = null
  }

  async stop() {
    this.stopFrame()
    if (this.socket.readyState === WebSocket.OPEN) {
      await Promise.allSettled([
        ...[...this.contexts].map(id => this.evaluate(id,'globalThis.vibeAlbumComposer?.dispose()')),
        ...(this.script ? [this.send('Page.removeScriptToEvaluateOnNewDocument',{identifier:this.script})] : [])
      ])
    }
    this.socket.close()
  }
}

async function refresh() {
  let targets = []
  let port
  try {
    port = Number((await readFile(marker,'utf8')).split('\n')[0])
    if (Number.isInteger(port) && port > 0 && port <= 65535) {
      const response = await fetch('http://127.0.0.1:' + port + '/json/list',
        {redirect:'error',signal:AbortSignal.timeout(1800)})
      targets = await response.json()
    }
  } catch (error) {
    if (error.code !== 'ENOENT' && error.cause?.code !== 'ECONNREFUSED') throw error
  }
  const seen = new Set()
  for (const target of targets) {
    const origin = antigravityOrigin(target,port)
    if (!origin) continue
    seen.add(target.id)
    const previous = clients.get(target.id)
    if (previous?.socket.readyState === WebSocket.OPEN) continue
    const client = new ComposerConnection(target,origin)
    clients.set(target.id,client)
    try { await client.start() } catch (error) {
      await client.stop()
      clients.delete(target.id)
      throw error
    }
  }
  for (const [id,client] of clients) {
    if (!seen.has(id)) { await client.stop(); clients.delete(id) }
  }
}

if (process.platform !== 'darwin') throw new Error('Antigravity 输入栏组件当前仅支持 macOS。')
for (const signal of ['SIGINT','SIGTERM']) process.on(signal,() => controller.abort())
let lastMessage
try {
  while (!controller.signal.aborted) {
    try { await refresh(); lastMessage = null }
    catch (error) { if (lastMessage !== error.message) console.error(error.message); lastMessage = error.message }
    await delay(3000,undefined,{signal:controller.signal})
  }
} catch (error) { if (error.name !== 'AbortError') throw error }
finally { await Promise.allSettled([...clients.values()].map(client => client.stop())) }
