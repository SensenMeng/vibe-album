import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const extension = /\.(?:png|jpe?g|webp|gif|avif|svg|bmp|tiff?)$/i

export function locator(value, bases = [], mime, typed = false) {
  if (typeof value !== 'string' || !value || value.includes('\0')) return null
  if (value.startsWith('data:image/') && /^data:image\/[\w.+-]+;base64,[a-z\d+/=\s]+$/i.test(value)) {
    return { inline: value, mime: value.slice(5, value.indexOf(';')) }
  }
  if (/^https?:\/\//i.test(value)) return { remote: value }
  let file = value
  try {
    if (file.startsWith('file:')) file = fileURLToPath(file)
    else file = decodeURIComponent(file)
  } catch { return null }
  if (/^[a-z]+:/i.test(file) || (!typed && !extension.test(file))) return null
  if (file.startsWith('~/')) file = join(homedir(), file.slice(2))
  if (file.startsWith('/')) return { paths: [resolve(file)], mime }
  return bases.length ? { paths: bases.map(base => resolve(base, file)), mime } : null
}

export function embeds(text, bases) {
  if (typeof text !== 'string') return []
  let fence
  const markdown = text.split('\n').filter(line => {
    const marker = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line)
    if (!marker) return !fence
    if (!fence) fence = marker[1]
    else if (marker[1][0] === fence[0] && marker[1].length >= fence.length && !marker[2].trim()) fence = null
    return false
  }).join('\n').replace(/(`+)[^`\n]+\1/g, '')
  const refs = []
  const definitions = new Map()
  for (const match of markdown.matchAll(/^ {0,3}\[([^\]\n]+)\]:[ \t]+(<[^>\n]+>|\S+)/gm)) {
    definitions.set(match[1].toLowerCase(), match[2])
  }
  const image = /(?<!\\)!\[([^\]\n]*)\](?:\(|\[([^\]\n]*)\])?/g
  for (const match of markdown.matchAll(image)) {
    let value
    if (match[0].endsWith('(')) {
      const start = match.index + match[0].length
      let level = 1
      let angle = false
      for (let i = start; i < markdown.length && markdown[i] !== '\n'; i++) {
        const ch = markdown[i]
        if (ch === '\\') { i++; continue }
        if (i === start && ch === '<') angle = true
        if (ch === '>') angle = false
        if (angle) continue
        if (ch === '(') level++
        if (ch === ')' && --level === 0) { value = markdown.slice(start, i); break }
      }
    } else {
      value = definitions.get((match[2] || match[1]).toLowerCase())
    }
    if (!value) continue
    value = value.trim().replace(/\s+["'][^"']*["']$/, '').replace(/^<(.+)>$/, '$1').replace(/\\([()])/g, '$1')
    const ref = locator(value, bases)
    if (ref) refs.push({ref, label: match[1]})
  }
  return refs
}

export function addImageEntries(state, source, sourceId, time, entries, location) {
  // Deduplication is scoped to the source event, never across the whole conversation.
  entries.forEach(({ref, label}, index) => {
    if (!ref) return
    const key = sourceId + ':' + index
    if (state.seen.has(key)) return
    state.seen.add(key)
    state.images.push({key, source, sourceId, time, label, ref, location})
  })
}
