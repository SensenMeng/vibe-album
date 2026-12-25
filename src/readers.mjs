import { open } from 'node:fs/promises'

export const uuid = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i

export async function optional(fn, fallback) {
  try { return await fn() } catch (error) {
    if (error.code === 'ENOENT') return fallback
    throw error
  }
}

export class ReaderRegistry {
  #entries = new Map()

  constructor(adapters) {
    for (const adapter of adapters) {
      if (!adapter || typeof adapter.id !== 'string' || !/^[a-z][a-z0-9-]*$/.test(adapter.id) ||
          typeof adapter.label !== 'string' || !adapter.label || typeof adapter.normalizeId !== 'function' ||
          !['session','list','read'].every(method => typeof adapter.reader?.[method] === 'function')) {
        throw new TypeError('相册适配器必须提供有效的 id、label、normalizeId 和 reader。')
      }
      if (this.#entries.has(adapter.id)) throw new Error('相册客户端重复注册：' + adapter.id)
      this.#entries.set(adapter.id,adapter)
    }
  }

  get(id) {
    const adapter = this.#entries.get(id)
    if (!adapter) throw new Error('不支持该客户端。')
    return adapter
  }

  ids() { return [...this.#entries.keys()] }

  labels() {
    return Object.fromEntries([...this.#entries.values()].map(({id,label}) => [id,label]))
  }

  selection(provider, value) {
    const id = this.get(provider).normalizeId(value)
    if (typeof id !== 'string' || !id) throw new Error('对话标识无效。')
    return {provider,id}
  }
}

export class IncrementalJsonl {
  #cache = new Map()
  #inflight = new Map()

  async read(key, resolveFile, parser) {
    const previous = this.#inflight.get(key)
    const pending = (previous ? previous.catch(() => {}) : Promise.resolve())
      .then(() => this.#read(key,resolveFile,parser))
    this.#inflight.set(key,pending)
    try { return await pending }
    finally { if (this.#inflight.get(key) === pending) this.#inflight.delete(key) }
  }

  async #read(key, resolveFile, {parse,initialize,copy}) {
    const cached = this.#cache.get(key)
    let file = await resolveFile(cached?.file)
    let handle = file && await optional(() => open(file,'r'),null)
    if (!handle && cached?.file && file === cached.file) {
      file = await resolveFile()
      handle = file && await optional(() => open(file,'r'),null)
    }
    if (!handle) throw new Error('找不到这条对话的本地记录。')

    try {
      const info = await handle.stat()
      const signature = [file,info.dev,info.ino].join(':')
      const append = cached?.signature === signature && (cached.size < info.size ||
        (cached.size === info.size && cached.mtime === info.mtimeMs))
      const next = append
        ? {...cached,...copy?.(cached),images:[...cached.images],seen:new Set(cached.seen)}
        : {file,signature,offset:0,row:0,images:[],seen:new Set(),malformed:0}
      if (!append) await initialize?.(next)
      const buffer = Buffer.alloc(256 * 1024)
      let pending = []
      let position = next.offset
      while (position < info.size) {
        const {bytesRead} = await handle.read(buffer,0,Math.min(buffer.length,info.size - position),position)
        if (!bytesRead) break
        let start = 0
        for (let end = buffer.indexOf(10,start); end >= 0 && end < bytesRead; end = buffer.indexOf(10,start)) {
          pending.push(buffer.subarray(start,end))
          const line = Buffer.concat(pending).toString('utf8')
          pending = []
          start = end + 1
          next.offset = position + start
          if (!line.trim()) continue
          let entry
          try { entry = JSON.parse(line) } catch { next.malformed++; continue }
          if (!entry || typeof entry !== 'object') continue
          next.row++
          parse(entry,next)
        }
        if (start < bytesRead) pending.push(Buffer.from(buffer.subarray(start,bytesRead)))
        position += bytesRead
      }
      next.size = info.size
      next.mtime = info.mtimeMs
      next.pending = pending.length > 0
      this.#cache.delete(key)
      this.#cache.set(key,next)
      if (this.#cache.size > 5) this.#cache.delete(this.#cache.keys().next().value)
      return next
    } finally { await handle.close() }
  }
}
