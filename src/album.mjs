import { readFile, realpath } from 'node:fs/promises'
import { basename, join, relative, resolve, isAbsolute } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createHash } from 'node:crypto'
import { homedir } from 'node:os'
import { readMedia, thumbnail, hashMedia, mediaStamp } from './media.mjs'
import { findExperiment } from './swpf.mjs'

export const stateDir = process.env.VIBE_ALBUM_STATE || join(homedir(), 'Library', 'Application Support', 'Vibe Album')

async function json(path) {
  try { return JSON.parse(await readFile(path,'utf8')) }
  catch (error) { if (error.code === 'ENOENT') return null; throw error }
}
function assetKey(ref) {
  return createHash('sha256').update(ref.inline || ref.remote || JSON.stringify(ref.paths)).digest('hex')
}

export class Album {
  constructor(registry) {
    this.registry = registry
    this.refs = new Map()
    this.artifactFiles = new Map()
  }

  async sessions(provider, id) {
    if (provider !== undefined) this.registry.get(provider)
    const selection = id === undefined ? null : this.registry.selection(provider,id)
    const list = await Promise.allSettled((provider ? [provider] : this.registry.ids()).map(async key => {
      const {reader} = this.registry.get(key)
      const rows = selection ? [{...await reader.session(selection.id),id:selection.id}] : await reader.list()
      return rows.map(row => {
        const selected = this.registry.selection(key,row.id)
        return {...selected,title:row.title || selected.id,updated:row.updated}
      })
    }))
    return {
      rows:list.flatMap(r => r.status === 'fulfilled' ? r.value : [])
        .sort((a,b) => (b.updated ?? '').localeCompare(a.updated ?? '')),
      issues:list.flatMap(r => r.status === 'rejected' ? [r.reason.message] : [])
    }
  }

  async active(provider) {
    const markers = await Promise.all((provider === undefined ? this.registry.ids() : [provider]).map(p => this.marker(p)))
    return markers.filter(Boolean).sort((a,b) => b.at - a.at)[0] ?? null
  }

  async marker(provider) {
    const adapter = this.registry.get(provider)
    const marker = await json(join(stateDir, provider + '.json'))
    const id = marker && adapter.normalizeId(marker.id)
    return id ? {id,provider,at:marker.at} : null
  }

  async list(provider, value, refresh = false) {
    const {id} = this.registry.selection(provider,value)
    const state = await this.registry.get(provider).reader.read(id)
    const group = provider + ':' + id
    const previous = this.refs.get(group)
    const issued = new Map()
    const rows = state.images.map(item => {
      const asset = assetKey(item.ref)
      const token = createHash('sha256').update(JSON.stringify([group,item.key,asset])).digest('hex')
      issued.set(token, {ref:item.ref, preview:previous?.get(token)?.preview ?? {requested:false}})
      const {key, source, sourceId, time, label, ref, location} = item
      const name = ref.paths ? basename(ref.paths[0]) : (label || (ref.remote ? '远程图片' : '内嵌图片'))
      return {key, asset, token, source, sourceId, time, name, label, remote: !!ref.remote,
        ...(item.inheritedFrom ? {inheritedFrom:item.inheritedFrom} : {}),
        ...(location === undefined ? {} : {location})}
    })
    this.refs.delete(group)
    this.refs.set(group, issued)
    if (this.refs.size > 8) this.refs.delete(this.refs.keys().next().value)
    const result = {rows, malformed: state.malformed ?? 0, pending: state.pending ?? false}
    if (state.warning) result.warning = state.warning
    if (refresh) {
      const stamps = await Promise.all([...issued].map(async ([token, {ref, preview}]) => {
        if (!ref.paths || !preview.requested) return
        try { return [token, await mediaStamp(ref)] }
        catch { return [token, null] } // The image request reports the file error on its tile.
      }))
      result.thumbnailStamps = Object.fromEntries(stamps.filter(Boolean))
    }
    return result
  }

  imageRecord({provider, id:value, token}) {
    const {id} = this.registry.selection(provider,value)
    const record = this.refs.get(provider + ':' + id)?.get(token)
    if (!record) throw new Error('图片已离开当前相册，请刷新后重试。')
    return record
  }

  async media(args) {
    const {ref, preview} = this.imageRecord(args)
    if (!args.preview) return readMedia(ref)
    preview.requested = true
    const media = await readMedia(ref)
    return {...await thumbnail(media), stamp:media.stamp}
  }

  async origin(args) {
    const config = (await json(join(stateDir,'config.json')))?.swpf ??
      (await json(fileURLToPath(new URL('../config.local.json',import.meta.url))))?.swpf ?? {}
    const opts = {
      script: process.env.VIBE_ALBUM_SWPF_SCRIPT || config.script,
      roots: process.env.VIBE_ALBUM_SWPF_ROOTS?.split(process.platform === 'win32' ? ';' : ':') || config.roots
    }
    if (!opts.script || !opts.roots?.length) return {status:'unconfigured', matches:[]}
    const bytes = (await this.media(args)).bytes
    const origin = await findExperiment(hashMedia(bytes), opts)
    const files = new Map()
    for (const match of origin.matches) {
      for (const record of match.records) {
        const entries = [
          ...record.paths.map(path => ({path,kind:'产物'})),
          ...(record.generator ? [{path:record.generator,kind:'脚本'}] : [])
        ]
        record.files = entries.map(entry => {
          const file = resolve(match.runPath,entry.path)
          const key = assetKey({paths:[file]})
          files.set(key,{root:match.runPath,file})
          return {...entry,key}
        })
      }
    }
    this.artifactFiles.delete(args.token)
    this.artifactFiles.set(args.token,files)
    if (this.artifactFiles.size > 20) this.artifactFiles.delete(this.artifactFiles.keys().next().value)
    return origin
  }

  async originFile(args) {
    this.imageRecord(args)
    const entry = this.artifactFiles.get(args.token)?.get(args.file)
    if (!entry) throw new Error('请重新查询这张图片的实验来源。')
    const [root,file] = await Promise.all([realpath(entry.root),realpath(entry.file)])
    const subpath = relative(root,file)
    if (!subpath || subpath === '..' || subpath.startsWith('../') || isAbsolute(subpath)) {
      throw new Error('产物不在该实验归档目录里。')
    }
    return file
  }
}
