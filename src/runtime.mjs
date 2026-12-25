import { isAbsolute } from 'node:path'
import { pathToFileURL } from 'node:url'
import { IncrementalJsonl, ReaderRegistry } from './readers.mjs'
import { codexAdapter } from './adapters/codex.mjs'
import { antigravityAdapter } from './adapters/antigravity.mjs'

export function createRegistry({codexRoot,antigravityRoot} = {}, extra = []) {
  const jsonl = new IncrementalJsonl()
  return new ReaderRegistry([codexAdapter(jsonl,codexRoot), antigravityAdapter(jsonl,antigravityRoot), ...extra])
}

export async function loadRegistry(options) {
  const path = process.env.VIBE_ALBUM_ADAPTERS
  if (!path) return createRegistry(options)
  if (!isAbsolute(path)) throw new Error('VIBE_ALBUM_ADAPTERS 必须是本地模块的绝对路径。')
  const {default:adapters} = await import(pathToFileURL(path).href)
  return createRegistry(options,Array.isArray(adapters) ? adapters : [adapters])
}
