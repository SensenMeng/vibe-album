import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, appendFile, rename, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { Script, runInNewContext } from 'node:vm'
import { createRegistry } from '../src/runtime.mjs'
import { Album } from '../src/album.mjs'
import { parseMatches } from '../src/swpf.mjs'
import { composerConversationId } from '../src/composer-widget.mjs'
import { codexComposerContext } from '../src/codex-composer-widget.mjs'
import { composerData, composerSource } from '../src/codex-composer.mjs'
import { locateAntigravitySource } from '../src/antigravity-source-navigation.mjs'

const id = '01234567-9abc-4321-8901-23456789abcd'
const id2 = '01234567-9abc-4321-8901-23456789abce'
const turn = '11234567-9abc-4321-8901-23456789abcd'
const nextTurn = '11234567-9abc-4321-8901-23456789abce'
const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aU8sAAAAASUVORK5CYII='
const inline = 'data:image/png;base64,' + png
const timestamp = '2026-12-25T00:00:00.000Z'
const lines = values => values.map(v => JSON.stringify(v)).join('\n') + '\n'
const item = data => ({type:'event_msg', timestamp,payload:{type:'item_completed',item:data}})

async function fixture(t) {
  const base = await mkdtemp(join(tmpdir(),'album-test-'))
  t.after(() => rm(base,{recursive:true,force:true}))
  const codexRoot = join(base,'codex')
  const antigravityRoot = join(base,'antigravity')
  const dir = join(codexRoot,'sessions','2026')
  const archive = join(codexRoot,'archived_sessions')
  const brain = join(antigravityRoot,'brain',id)
  const sys = join(brain,'.system_generated','logs')
  await Promise.all([dir,archive,sys].map(path => mkdir(path,{recursive:true})))
  const first = join(dir,'rollout-2026-12-25T00-00-00-' + id + '.jsonl')
  const second = join(archive,'rollout-2026-12-25T00-00-01-' + id2 + '.jsonl')
  const transcript = join(sys,'transcript.jsonl')
  const photo = join(base,'plot (draft) with spaces.png')
  const missing = join(base,'missing.png')
  await writeFile(photo,Buffer.from(png,'base64'))
  await writeFile(first,lines([
    {type:'session_meta',payload:{cwd:base}},
    {type:'event_msg',payload:{type:'task_started',turn_id:turn}},
    item({type:'UserMessage',id:'u',content:[{type:'image',url:inline}]}),
    item({type:'Extension',kind:'image_gen.generation',id:'g',status:'completed',savedPath:photo}),
    {type:'response_item',payload:{type:'custom_tool_call',call_id:'call-1'}},
    item({type:'ImageView',id:'t',path:missing}),
    {type:'response_item',payload:{type:'custom_tool_call_output',call_id:'call-1',
      output:[{type:'input_image',image_url:inline}]}},
    item({type:'AgentMessage',id:'a',content:[{type:'Text', text:'![结果](<plot (draft) with spaces.png>)\n```md\n![示例](ignore.png)\n```'}]})
  ]))
  await writeFile(second,lines([{type:'response_item',payload:{type:'message',role:'user',
    content:[{type:'input_image',image_url:inline}]}}]))
  await writeFile(transcript,lines([
    {type:'USER_INPUT',step_index:0,created_at:timestamp,media:[{mime_type:'image/png',uri:photo}]},
    {type:'PLANNER_RESPONSE',step_index:1,tool_calls:[{name:'generate_image'}]},
    {type:'GENERIC',step_index:2,media:[{mime_type:'image/png',uri:photo}]},
    {type:'GENERIC',step_index:3,media:[{mime_type:'image/png',uri:photo}]},
    {type:'PLANNER_RESPONSE',step_index:4,content:'![图]('+photo+')\n![远程](https://example.com/image.png)'}
  ]))
  return {base,codexRoot,antigravityRoot,first,second,transcript,photo}
}

test('四类图片，转存的对话，重复出现和增量写入', async t => {
  const paths = await fixture(t)
  const album = new Album(createRegistry(paths))
  assert.equal((await album.sessions()).rows.length,3)
  const a = {provider:'codex',id}
  const first = await album.list(a.provider,id)
  assert.deepEqual(first.rows.map(r => r.source),['upload','generated','tool','reference'])
  assert.deepEqual(first.rows.map(r => r.location?.turnId),[turn,turn,turn,turn])
  assert.equal(first.rows[1].asset,first.rows[3].asset)
  assert.notEqual(first.rows[1].key,first.rows[3].key)
  assert.equal((await album.media({...a,token:first.rows[2].token})).mime,'image/png')
  await assert.rejects(() => album.media({...a,id:id2,token:first.rows[2].token}),/离开当前相册/)
  const oldRows = (await album.list(a.provider,id2)).rows
  assert.equal(oldRows.length,1)
  assert.equal(oldRows[0].location,undefined)
  const next = JSON.stringify({type:'event_msg',timestamp,payload:{
    type:'item_completed',turn_id:nextTurn,item:{type:'ImageView',id:'added',path:paths.photo}
  }})
  await appendFile(paths.first,next.slice(0,20))
  const partial = await album.list(a.provider,id)
  assert.equal(partial.rows.length,4)
  assert.equal(partial.pending,true)
  await appendFile(paths.first,next.slice(20) + '\n')
  const final = await album.list(a.provider,id)
  assert.equal(final.rows.length,5)
  assert.equal(final.pending,false)
  assert.equal(final.rows[2].token,first.rows[2].token)
  assert.equal(final.rows[4].location.turnId,nextTurn)
  const ag = await album.list('antigravity',id)
  assert.deepEqual(ag.rows.map(r => r.source),['upload','generated','tool','reference','reference'])
  assert.deepEqual(ag.rows.map(r => r.location?.stepIndex),[0,2,3,4,4])
  assert.equal(ag.rows.at(-1).remote,true)
  await assert.rejects(() => album.media({provider:'antigravity',id,token:ag.rows.at(-1).token}),/远程/)
})

test('主动刷新核对已请求的文件缩略图，识别同路径的替换', async t => {
  const paths = await fixture(t)
  const album = new Album(createRegistry(paths))
  const provider = 'codex'
  const {rows} = await album.list(provider,id)
  const token = rows.find(row => row.source === 'generated').token
  const args = {provider,id,token,preview:true}
  const first = await album.media(args)
  assert.ok(first.stamp)
  assert.equal((await album.list(provider,id)).thumbnailStamps,undefined)
  assert.deepEqual((await album.list(provider,id,true)).thumbnailStamps,{[token]:first.stamp})

  const replacement = join(paths.base,'replacement.svg')
  await writeFile(replacement,'<svg xmlns="http://www.w3.org/2000/svg" width="3" height="3"/>')
  await rename(replacement,paths.photo)
  // Another panel may already have read the new file when the first panel refreshes.
  const updated = await album.media(args)
  const refreshed = await album.list(provider,id,true)
  assert.equal(refreshed.rows.find(row => row.source === 'generated').token,token)
  assert.notEqual(refreshed.thumbnailStamps[token],first.stamp)
  assert.equal(refreshed.thumbnailStamps[token],updated.stamp)
  assert.equal(updated.mime,'image/svg+xml')
})

test('复用现有实验索引输出，保留多个命中和来源等级', () => {
  const sha = '0'.repeat(64)
  const output = `run_a figures/example with spaces.png ${sha}\nrelated only: []\n{"id":"fig","status":"inferred","paths":["plot.png"]}\nused by: []\nrun_b f.png ${sha}\nsource: unknown\n`
  const matches = parseMatches(output,sha,'/runs')
  assert.equal(matches.length,2)
  assert.equal(matches[0].matchedPath,'figures/example with spaces.png')
  assert.equal(matches[0].records[0].status,'inferred')
  assert.deepEqual(matches[1].records,[])
})

function startMcp(t, provider, paths) {
  const child = spawn(process.execPath,['src/mcp.mjs',provider],{
    env:{...process.env,CODEX_HOME:paths.codexRoot,
      VIBE_ALBUM_ANTIGRAVITY:paths.antigravityRoot,VIBE_ALBUM_STATE:paths.base,
      ...(paths.adapterModule ? {VIBE_ALBUM_ADAPTERS:paths.adapterModule} : {})},
    stdio:['pipe','pipe','inherit']
  })
  t.after(() => child.kill())
  const out = createInterface({input:child.stdout})[Symbol.asyncIterator]()
  let counter = 0
  return async function rpc(method,params) {
    child.stdin.write(JSON.stringify({jsonrpc:'2.0',id:++counter,method,params}) + '\n')
    const {value} = await out.next()
    const response = JSON.parse(value)
    assert.equal(response.id,counter)
    assert.equal(response.error,undefined)
    return response.result
  }
}

function documentConfig(html) {
  const script = html.match(/<script>([\s\S]*?)<\/script>/)[1]
  new Script(script)
  return JSON.parse(script.match(/const config = ([^\n]+)/)[1])
}

test('Antigravity 侧栏与全局入口、UI 资源和图片隔离', async t => {
  const rpc = startMcp(t,'antigravity',await fixture(t))
  const init = await rpc('initialize',{protocolVersion:'2025-11-25'})
  assert.ok(init.capabilities.resources)
  const list = await rpc('tools/list')
  const launch = list.tools.find(t => t.name === 'open_album')
  const uri = launch._meta.ui.resourceUri
  assert.deepEqual(launch._meta['com.google.antigravity/ui'].entrypoints.map(entry => entry.type),['aux_pane','global'])
  assert.deepEqual(list.tools.find(t => t.name === 'album_image')._meta.ui.visibility,['app'])
  const resource = (await rpc('resources/read',{uri})).contents[0]
  assert.equal(resource.mimeType,'text/html;profile=mcp-app')
  assert.equal(documentConfig(resource.text).provider,'antigravity')
  assert.equal(documentConfig(resource.text).clients.antigravity,'Antigravity')
  const open = await rpc('tools/call',{name:'open_album', arguments:{id}})
  assert.deepEqual(open.structuredContent.selection,{provider:'antigravity',id})
  const menu = await rpc('tools/call',{name:'open_album',arguments:{}})
  assert.deepEqual(menu.structuredContent,{selection:null})
  const scoped = await rpc('tools/call',{name:'album_list',arguments:{provider:'codex',id}})
  assert.equal(scoped.isError,true)
  const album = await rpc('tools/call',{name:'album_list',arguments:{provider:'antigravity',id}})
  const frame = await rpc('tools/call',{name:'album_image',arguments:{provider:'antigravity',id,
    token:album.structuredContent.rows[0].token}})
  assert.equal(frame.structuredContent.data,png)
  const session = await rpc('tools/call',{name:'album_sessions',arguments:{provider:'antigravity',id}})
  assert.deepEqual(session.structuredContent.rows.map(row => row.id),[id])
})

test('Codex 侧栏入口接收空参数并绑定已知对话', async t => {
  const rpc = startMcp(t,'codex',await fixture(t))
  await rpc('initialize',{protocolVersion:'2025-06-18'})
  const list = await rpc('tools/list')
  const launch = list.tools.find(tool => tool.name === 'open_album')
  assert.equal(launch.title,'对话相册')
  assert.deepEqual(launch._meta['openai/ui'].entrypoints,[{type:'thread'},{type:'global'}])
  for (const alias of ['threadId','thread_id']) {
    const open = await rpc('tools/call',{name:'open_album',arguments:{},_meta:{[alias]:id}})
    assert.deepEqual(open.structuredContent.selection,{provider:'codex',id})
  }
  for (const _meta of [{},{threadId:'invalid'},{threadId:id,thread_id:id2}]) {
    const open = await rpc('tools/call',{name:'open_album',arguments:{},_meta})
    assert.deepEqual(open.structuredContent,{selection:null})
  }
  const explicit = await rpc('tools/call',{name:'open_album',arguments:{id:id2},_meta:{threadId:id}})
  assert.deepEqual(explicit.structuredContent.selection,{provider:'codex',id:id2})
})

async function startDesktop(t,paths,args = []) {
  const child = spawn(process.execPath,[resolve('src/desktop.mjs'),'--no-open',...args],{
    env:{...process.env,CODEX_HOME:paths.codexRoot,VIBE_ALBUM_ANTIGRAVITY:paths.antigravityRoot,VIBE_ALBUM_STATE:paths.base,
      ...(paths.adapterModule ? {VIBE_ALBUM_ADAPTERS:paths.adapterModule} : {})},
    stdio:['ignore','pipe','inherit']
  })
  t.after(() => child.kill())
  const out = createInterface({input:child.stdout})[Symbol.asyncIterator]()
  const {value:url} = await out.next()
  assert.ok(url.startsWith('http://127.0.0.1:'))
  return url
}

test('独立入口以私有回环地址提供相册和图片', async t => {
  const url = await startDesktop(t,await fixture(t))
  const response = await fetch(url)
  assert.equal(response.status,200)
  assert.match(response.headers.get('Content-Security-Policy'),/frame-ancestors 'none'/)
  assert.ok((await response.text()).includes('Vibe Album'))
  async function call(action,args,headers={}) {
    return fetch(url + 'api',{method:'POST',headers:{'Content-Type':'application/json',...headers},
      body:JSON.stringify({action,args})})
  }
  const result = await (await call('list',{provider:'codex',id})).json()
  const image = await call('image',{provider:'codex',id,token:result.rows[0].token})
  assert.equal(image.headers.get('Content-Type'),'image/png')
  assert.equal(Buffer.from(await image.arrayBuffer()).toString('base64'),png)
  const fileToken = result.rows.find(row => row.source === 'generated').token
  const preview = await call('image',{provider:'codex',id,token:fileToken,preview:true})
  const stamp = preview.headers.get('X-Vibe-Album-Thumbnail')
  assert.ok(stamp)
  const refreshed = await (await call('list',{provider:'codex',id,refresh:true})).json()
  assert.equal(refreshed.thumbnailStamps[fileToken],stamp)
  assert.equal((await call('list',{provider:'codex',id},{Origin:'https://other.example'})).status,404)
  assert.equal((await fetch(new URL('/',url))).status,404)
})

test('输入栏只绑定有效的当前对话，面板仅嵌入指定的本机 Antigravity 窗口', async t => {
  assert.equal(composerConversationId('/c/' + id),id)
  for (const path of ['/','/c/unknown','/c/' + id + '/files']) assert.equal(composerConversationId(path),null)
  const parent = 'http://localhost:20100'
  const url = await startDesktop(t,await fixture(t),['--provider','antigravity','--id',id,'--embed-origin',parent])
  const frameHeaders = {'Sec-Fetch-Site':'cross-site','Sec-Fetch-Dest':'iframe'}
  const frame = await fetch(url,{headers:{...frameHeaders,Referer:parent + '/'}})
  assert.equal(frame.status,200)
  assert.ok(frame.headers.get('Content-Security-Policy').endsWith('frame-ancestors ' + parent))
  const scriptConfig = documentConfig(await frame.text())
  assert.equal(scriptConfig.id,id)
  const blocked = await fetch(url,{headers:{...frameHeaders,Referer:'https://example.test/'}})
  assert.equal(blocked.status,404)
  const api = await fetch(url+'api',{method:'POST',headers:{'Content-Type':'application/json',Origin:parent},
    body:JSON.stringify({action:'sessions',args:{provider:'antigravity'}})})
  assert.equal(api.status,404)
})

test('反重力用宿主轮次加载未挂载的原步骤，合并显示时定位对应轮次', async () => {
  const origin = 'http://127.0.0.1:20100'
  for (const hasExactStep of [true,false]) {
    const visited = []
    const clicks = []
    const makeNode = name => ({
      getClientRects:() => [{}], closest:() => null,
      scrollIntoView:() => visited.push(name), animate:() => {}
    })
    const stepNode = makeNode('step')
    const section = {...makeNode('turn'),querySelector:() => hasExactStep ? stepNode : null}
    const host = {
      conversationId:id, turns:[{startStepIndex:1},{startStepIndex:50}],
      trajectorySlice:{stepsSlice:{startIndex:100},totalStepsLength:120},
      sections:{sections:new Map(),pendingDetach:new Set()},
      navigateTo:step => clicks.push(['raw-step',step])
    }
    const navigation = {turns:host.turns,jumpTo(index) {
      clicks.push(['native-turn',index])
      host.trajectorySlice.stepsSlice = {startIndex:1,endIndexExclusive:50}
      host.sections.sections.set('first',{startStepIndex:1,element:section})
      return true
    }}
    const node = {'__reactFiber$fixture':{memoizedProps:{value:navigation},return:{memoizedProps:host,return:null}}}
    const document = {querySelector:() => ({isConnected:true}),querySelectorAll:() => [node]}
    const locate = runInNewContext('(' + locateAntigravitySource + ')',{
      document,location:{origin,pathname:'/c/' + id},Map,setTimeout,performance
    })
    assert.equal(await locate(origin,id,18),hasExactStep ? 'step' : 'turn')
    assert.deepEqual(clicks,[['native-turn',0]])
    assert.deepEqual(visited,[hasExactStep ? 'step' : 'turn'])
  }
})

test('Codex 输入栏只读取当前本机会话，并复用相册的图片和缩略图接口', async t => {
  const paths = await fixture(t)
  const registry = createRegistry(paths)
  const album = new Album(registry)
  await writeFile(join(paths.codexRoot,'session_index.jsonl'),lines([{id,thread_name:'合成对话标题'}]))
  const url = 'app://-/index.html#/local/' + id
  assert.deepEqual(codexComposerContext(url),{id})
  assert.deepEqual(codexComposerContext('app://-/index.html'),{id:null})
  assert.deepEqual(codexComposerContext('app://-/local/' + id + '?hostId=local'),{id})
  for (const invalid of ['app://-/settings',url + '?hostId=ssh',url + '/files','https://example.test/local/' + id]) {
    assert.equal(codexComposerContext(invalid),null)
  }
  const home = 'app://-/index.html'
  assert.deepEqual(codexComposerContext(home,id),{id})
  assert.equal(codexComposerContext(home,'client-new-thread:' + id),null)
  assert.equal(codexComposerContext(home + '?hostId=ssh',id),null)
  const {rows:selectable} = await composerData(album,home,'sessions',{})
  assert.deepEqual(selectable.map(s => s.id).sort(),[id,id2])
  assert.equal((await composerData(album,home,'list',{id:id2,provider:'codex'})).rows.length,1)
  registry.get('codex').reader.list = async () => { throw new Error('目录不可用') }
  const {rows:sessions} = await composerData(album,url,'sessions',{})
  assert.deepEqual(sessions.map(s => s.id),[id])
  assert.equal(sessions[0].title,'合成对话标题')
  await assert.rejects(() => composerData(album,url,'sessions',{id:id2}),/选择一条本机对话/)
  const {rows} = await composerData(album,url,'list',{id,provider:'codex'})
  assert.deepEqual((await composerData(album,home,'list',{id,provider:'codex'},id)).rows,rows)
  await assert.rejects(() => composerData(album,home,'list',{id:id2,provider:'codex'},id),/选择一条本机对话/)
  const image = await composerData(album,url,'image',{id,provider:'codex',token:rows[0].token,preview:true})
  assert.equal(image.mime,'image/png')
  assert.equal(image.data,png)
  await assert.rejects(() => composerData(album,url,'list',{id:id2,provider:'codex'}),/选择一条本机对话/)
  const source = await composerSource()
  assert.ok(source.includes('attachShadow'))
  new Script(source)
  assert.ok(!source.includes('ALBUM_TEARDOWN'))
})

test('第三客户端通过本地模块接入独立窗口和 MCP，使用自有对话标识和来源定位', async t => {
  const paths = await fixture(t)
  paths.adapterModule = join(paths.base,'synthetic.mjs')
  const thirdId = 'fixture:history-1'
  const reference = {turn:'original',sequence:17}
  await writeFile(paths.adapterModule,`
    const id = ${JSON.stringify(thirdId)}
    const title = '合成客户端历史对话'
    export default {
      id:'fixture',
      label:'Fixture',
      normalizeId(value) { return value === id || value === 'current' ? id : null },
      mcp:{entrypoints:{'fixture/ui':{entrypoints:[{type:'global'}]}},selectionId:meta => meta?.conversation},
      reader:{
        async session() { return {title} },
        async list() { return [{id,title,updated:'2026-12-26T00:00:00.000Z'}] },
        async read() { return {images:[{key:'img-1',source:'upload',sourceId:'original',
          ref:{inline:${JSON.stringify(inline)},mime:'image/png'},location:${JSON.stringify(reference)}}]} }
      }
    }
  `)
  const url = await startDesktop(t,paths,['--provider','fixture','--id','current'])
  const config = documentConfig(await (await fetch(url)).text())
  assert.equal(config.id,thirdId)
  assert.equal(config.clients.fixture,'Fixture')
  async function call(action,args) {
    return fetch(url + 'api',{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({action,args})})
  }
  const sessions = await (await call('sessions',{})).json()
  assert.equal(sessions.rows.find(row => row.provider === 'fixture').id,thirdId)
  const album = await (await call('list',{provider:'fixture',id:'current'})).json()
  const [row] = album.rows
  assert.deepEqual(row.location,reference)
  assert.equal(row.turnId,undefined)
  assert.equal(row.stepIndex,undefined)
  const image = await call('image',{provider:'fixture',id:thirdId,token:row.token})
  assert.equal(Buffer.from(await image.arrayBuffer()).toString('base64'),png)
  assert.equal((await call('list',{provider:'fixture',id})).status,400)

  const rpc = startMcp(t,'fixture',paths)
  const tools = await rpc('tools/list')
  const open = tools.tools.find(tool => tool.name === 'open_album')
  assert.deepEqual(open._meta['fixture/ui'].entrypoints,[{type:'global'}])
  const uri = open._meta.ui.resourceUri
  const resource = (await rpc('resources/read',{uri})).contents[0]
  assert.equal(documentConfig(resource.text).provider,'fixture')
  assert.deepEqual((await rpc('tools/call',{name:'open_album',_meta:{conversation:'current'}}))
    .structuredContent.selection,{provider:'fixture',id:thirdId})
  const mcpList = await rpc('tools/call',{name:'album_list',arguments:{id:thirdId}})
  assert.deepEqual(mcpList.structuredContent.rows,album.rows)
})

test('Codex 多级分支按分支时间读取归档父会话，保留当前分支与不同消息的重复引用', async t => {
  const paths = await fixture(t)
  const third = join(paths.codexRoot,'sessions','rollout-test-' + nextTurn + '.jsonl')
  const meta = (parent,time) => ({type:'session_meta',timestamp:time,payload:{forked_from_id:parent,cwd:paths.base}})
  const ref = (key,time) => ({...item({type:'AgentMessage',id:key,content:[{text:'![图](<plot (draft) with spaces.png>)'}]}),timestamp:time})
  const middle = '2026-12-25T01:00:00Z'
  const last = '2026-12-25T02:00:00Z'
  await writeFile(paths.first,lines([{type:'session_meta',payload:{cwd:paths.base}},ref('first',timestamp),ref('late',last)]))
  await writeFile(paths.second,lines([meta(id,middle),ref('second',middle)]))
  await writeFile(third,lines([meta(id2,last),ref('third',last)]))
  const album = new Album(createRegistry(paths))
  const load = () => album.list('codex',nextTurn)
  const {rows} = await load()
  assert.deepEqual(rows.map(r=>r.sourceId),['first','second','third'])
  assert.deepEqual(rows.map(r=>r.inheritedFrom),[id,id2,undefined])
  assert.equal(new Set(rows.map(r=>r.token)).size,3)
  assert.equal((await album.media({provider:'codex',id:nextTurn,token:rows[0].token})).bytes.toString('base64'),png)
  await appendFile(paths.second,lines([ref('future','2026-12-26T01:00:00Z')]))
  assert.deepEqual((await load()).rows,rows)
  await appendFile(third,lines([ref('fourth',last)]))
  assert.equal((await load()).rows.length,4)
  assert.equal((await album.list('codex',id)).rows.length,2)
})

test('父记录缺失、循环或已有同一事件时仍显示当前分支', async t => {
  const paths = await fixture(t)
  const meta = parent => ({type:'session_meta',timestamp,payload:{forked_from_id:parent}})
  const upload = item({type:'UserMessage',id:'shared',content:[{type:'image',url:inline}]})
  await writeFile(paths.first,lines([meta(id2),upload]))
  await writeFile(paths.second,lines([meta(id),upload]))
  const album = new Album(createRegistry(paths))
  const cycle = await album.list('codex',id)
  assert.equal(cycle.rows.length,1)
  assert.match(cycle.warning,/分支记录异常/)
  await rename(paths.second,paths.second+'.bak')
  const missing = await album.list('codex',id)
  assert.equal(missing.rows.length,1)
  assert.match(missing.warning,/父会话/)
})

test('窗口探测超时可重试，保留现有连接', async t => {
  const {targetList} = await import('../src/codex-composer.mjs')
  const paths = await fixture(t)
  await writeFile(join(paths.base,'DevToolsActivePort'),'12345\n')
  const mock = t.mock.method(globalThis,'fetch',async () => ({ok:true,json:async()=>[]}))
  mock.mock.mockImplementationOnce(async () => { throw new DOMException('timeout','TimeoutError') })
  assert.equal(await targetList(paths.base),undefined)
  assert.deepEqual(await targetList(paths.base),[])
})

test('首次读取超过自动刷新周期时不丢弃结果，手动重试可恢复', async () => {
  const {readFile} = await import('node:fs/promises')
  const source = await readFile(new URL('../src/gallery.js',import.meta.url),'utf8')
  const node = () => ({
    addEventListener(){},removeEventListener(){},removeAttribute(){},setAttribute(){},replaceChildren(){},
    append(){},closest(){return this},getBoundingClientRect(){return {top:0,bottom:1}},style:{removeProperty(){}}
  })
  const elements = new Map()
  const root = {...node(),getElementById(key){
    if (!elements.has(key)) elements.set(key,node())
    return elements.get(key)
  }}
  let tick
  const mount = runInNewContext(source+';mountGallery',{
    document:{body:node(),createElement:node},Option:class {},IntersectionObserver:class {disconnect(){}},
    matchMedia:()=>({matches:false}),setInterval(fn){tick=fn},clearInterval(){}
  })
  const pending = []
  const dispose = mount({root,scrollContainer:node(),options:{id,provider:'codex',fixedSessions:true},
    request:async action => action==='sessions' ? {rows:[],issues:[]} : new Promise((resolve,reject)=>pending.push({resolve,reject}))})
  const settle = () => new Promise(resolve=>setImmediate(resolve))
  await settle()
  tick()
  await settle()
  assert.equal(pending.length,1)
  pending[0].reject(new Error('相册连接超时'))
  await settle()
  assert.match(elements.get('status').textContent,/超时/)
  elements.get('refresh').onclick()
  pending[1].resolve({rows:[]})
  await settle()
  assert.match(elements.get('status').textContent,/暂无图片/)
  dispose()
})
