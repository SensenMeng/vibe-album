import { readFile, readdir, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import * as zlib from 'node:zlib'
import { addImageEntries, embeds, locator } from '../image-entries.mjs'

const idPattern = /^(?:session-)?[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i
const storageName = /^session(?:\.v([1-9]\d*))?\.jsonl(\.zstd)?$/
const currentFormats = new Set([3,4])
const maxLogBytes = 64 * 1024 * 1024

const normalizeId = value => typeof value === 'string' && idPattern.test(value) ? value : null

async function entries(path) {
  try { return await readdir(path,{withFileTypes:true}) }
  catch (error) { if (error.code === 'ENOENT') return []; throw error }
}

async function newestLog(directory) {
  let selected
  for (const file of await entries(directory)) {
    const match = storageName.exec(file.name)
    if (!file.isFile() || !match) continue
    const version = Number(match[1] ?? 0)
    const compressed = Boolean(match[2])
    if (!selected || version > selected.version ||
        (version === selected.version && !compressed && selected.compressed)) {
      selected = {path:join(directory,file.name),version,compressed}
    }
  }
  return selected
}

async function readLog(log) {
  if (!currentFormats.has(log.version)) throw new Error('此 DSH 会话使用了未接入的日志版本。')
  const info = await stat(log.path)
  if (info.size > maxLogBytes) throw new Error('DSH 会话日志超过读取上限。')
  const encoded = await readFile(log.path)
  if (!log.compressed) return encoded.toString('utf8')
  if (typeof zlib.zstdDecompress !== 'function') throw new Error('当前 Node.js 缺少 DSH 日志所需的 Zstandard 解压支持。')
  const decode = promisify(zlib.zstdDecompress)
  return (await decode(encoded,{maxOutputLength:maxLogBytes})).toString('utf8')
}

export function dshAdapter(root = process.env.DSH_HOME || join(homedir(),'.dsh')) {
  async function logs(only) {
    const result = new Map()
    for (const workspace of await entries(join(root,'sessions'))) {
      if (!workspace.isDirectory()) continue
      const directory = join(root,'sessions',workspace.name)
      for (const session of await entries(directory)) {
        const id = normalizeId(session.name)
        if (!session.isDirectory() || !id || (only && id !== only)) continue
        const log = await newestLog(join(directory,id))
        if (log) result.set(id,log)
      }
    }
    return result
  }

  function attachment(part) {
    if (part?.type !== 'image') return null
    const object = part.attachment
    const digest = /^sha256:([a-f0-9]{64})$/.exec(object?.attachmentId ?? '')?.[1]
    if (!digest || typeof object.mediaType !== 'string' || !object.mediaType.startsWith('image/')) return null
    const label = typeof object.name === 'string' ? object.name.split(/[\\/]/).at(-1) : undefined
    const file = join(root,'attachments','v1','objects',digest.slice(0,2),digest)
    return {ref:locator(file,[],object.mediaType,true),label}
  }

  async function project(id,log,includeImages) {
    const text = await readLog(log)
    const {mtime} = await stat(log.path)
    const state = {images:[],seen:new Set(),malformed:0,pending:false}
    let title
    let directory
    let first = true
    for (const line of text.split('\n')) {
      if (!line.trim()) continue
      let event
      try { event = JSON.parse(line) }
      catch { if (first) throw new Error('DSH 会话日志标头无法解析。'); state.malformed++; continue }
      if (first) {
        first = false
        if (event?.type !== 'session' || event.id !== id || event.version !== log.version) {
          throw new Error('DSH 会话日志标头与目录不一致。')
        }
        if (typeof event.cwd === 'string' && event.cwd.startsWith('/')) directory = event.cwd
        continue
      }
      if (event?.type === 'session/title' && typeof event.data?.title === 'string') title = event.data.title
      if (!includeImages || !Number.isSafeInteger(event?.seq)) continue
      const type = event.type
      if (!['user/message','assistant/message','tool/result'].includes(type)) continue
      const content = type === 'tool/result' ? event.data?.message?.content : event.data?.content
      if (!Array.isArray(content)) continue
      const sourceId = 'event-' + event.seq
      const time = Number.isFinite(event.time) ? new Date(event.time).toISOString() : undefined
      const position = {eventSeq:event.seq}
      const refs = content.map(attachment).filter(Boolean)
      addImageEntries(state,type === 'user/message' ? 'upload' : type === 'tool/result' ? 'tool' : 'reference',
        sourceId,time,refs,position)
      if (type === 'assistant/message') {
        const links = content.filter(part=>part?.type === 'text').flatMap(part=>embeds(part.text,directory ? [directory] : []))
        addImageEntries(state,'reference',sourceId + '/markdown',time,links,position)
      }
    }
    if (first) throw new Error('DSH 会话日志缺少标头。')
    return {...state,title:title || id,updated:mtime.toISOString()}
  }

  const descriptor = {
    id:'dsh', label:'DeepSeek Harness', normalizeId,
    reader:{
      async session(id) {
        const log = (await logs(id)).get(id)
        if (!log) throw new Error('找不到这条 DSH 会话的本地记录。')
        const {title,updated} = await project(id,log,false)
        return {title,updated}
      },
      async list() {
        const files = await logs()
        const result = []
        for (const [id,log] of files) {
          if (!currentFormats.has(log.version)) continue
          const {title,updated} = await project(id,log,false)
          result.push({id,title,updated})
        }
        return result
      },
      async read(id) {
        const log = (await logs(id)).get(id)
        if (!log) throw new Error('找不到这条 DSH 会话的本地记录。')
        return project(id,log,true)
      }
    }
  }
  return descriptor
}

export default dshAdapter()
