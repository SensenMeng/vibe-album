import { createHash } from 'node:crypto'
import { readFile, stat, writeFile, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
const run = promisify(execFile)
const maxBytes = 35 * 1024 * 1024

export function mimeOf(bytes) {
  if (bytes.subarray(0,8).equals(Buffer.from('89504e470d0a1a0a','hex'))) return 'image/png'
  if (bytes.subarray(0,3).equals(Buffer.from('ffd8ff','hex'))) return 'image/jpeg'
  if (/^GIF8[79]a/.test(bytes.subarray(0,6).toString())) return 'image/gif'
  if (bytes.toString('ascii',0,4) === 'RIFF' && bytes.toString('ascii',8,12) === 'WEBP') return 'image/webp'
  if (bytes.toString('ascii',4,8) === 'ftyp' && /avi[fs]/.test(bytes.toString('ascii',8,40))) return 'image/avif'
  if (bytes.toString('ascii',0,2) === 'BM') return 'image/bmp'
  if (['49492a00','4d4d002a'].includes(bytes.subarray(0,4).toString('hex'))) return 'image/tiff'
  if (/^\s*(?:<\?xml[^?]*\?>\s*)?(?:<!--[\s\S]*?-->\s*)*(?:<!DOCTYPE svg[^>]*>\s*)?<svg(?:\s|>)/i.test(bytes.subarray(0,4096).toString())) return 'image/svg+xml'
  throw new Error('文件内容无法识别为支持的图像格式。')
}

async function* localFiles(ref) {
  for (const path of ref.paths ?? []) {
    try {
      const info = await stat(path)
      if (info.isFile()) yield {path, info}
    } catch (error) {
      if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') throw error
    }
  }
}

function fileStamp(path, info) {
  return hashMedia(JSON.stringify([path, info.dev, info.ino, info.mtimeMs, info.ctimeMs, info.size]))
}

const backupStamp = ref => ref.backup ? hashMedia(ref.backup) : null

export async function mediaStamp(ref) {
  for await (const {path, info} of localFiles(ref)) return fileStamp(path, info)
  return backupStamp(ref)
}

export async function readMedia(ref) {
  if (ref.remote) throw new Error('远程图片仅记录出处，需要在原对话中查看。')
  for await (const {path, info} of localFiles(ref)) {
    try {
      if (info.size > maxBytes) throw new Error('图片超过 35 MiB。')
      const bytes = await readFile(path)
      return {bytes, mime: mimeOf(bytes), path, stamp: fileStamp(path, info)}
    } catch (error) {
      if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') throw error
    }
  }
  const inline = ref.inline ?? ref.backup
  if (!inline) throw new Error('原文件已移走或不在这台电脑上。')
  const encoded = inline.slice(inline.indexOf(',') + 1)
  if (encoded.length > maxBytes * 1.4) throw new Error('图片超过 35 MiB。')
  const bytes = Buffer.from(encoded, 'base64')
  return {bytes, mime: mimeOf(bytes), stamp:backupStamp(ref)}
}

export const hashMedia = bytes => createHash('sha256').update(bytes).digest('hex')

const thumbnails = new Map()
export async function thumbnail(media) {
  if (media.bytes.length < 50_000 && !['image/tiff', 'image/bmp'].includes(media.mime)) return media
  if (media.mime === 'image/svg+xml') return media
  if (process.platform !== 'darwin') return media
  const key = hashMedia(media.bytes)
  if (thumbnails.has(key)) return thumbnails.get(key)
  const task = (async () => {
    const dir = await mkdtemp(join(tmpdir(), 'vibe-album-'))
    try {
      const input = join(dir, 'image')
      const out = join(dir, 'preview.jpg')
      await writeFile(input, media.bytes, {mode: 0o600})
      await run('/usr/bin/sips', ['-Z', '460', '-s', 'format', 'jpeg', input, '--out', out], {timeout: 12000})
      return {bytes: await readFile(out), mime: 'image/jpeg'}
    } finally { await rm(dir, {recursive: true, force: true}) }
  })()
  thumbnails.set(key, task)
  if (thumbnails.size > 120) thumbnails.delete(thumbnails.keys().next().value)
  try { return await task } catch (error) {
    thumbnails.delete(key)
    if (['image/png','image/jpeg','image/gif','image/webp','image/avif'].includes(media.mime)) return media
    throw new Error('无法生成这张图片的缩略图。', {cause: error})
  }
}
