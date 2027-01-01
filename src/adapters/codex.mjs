import { readdir, readFile, stat } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { homedir } from 'node:os'
import { optional, uuid } from '../readers.mjs'
import { openConversationUrl } from '../macos.mjs'
import { addImageEntries, embeds, locator } from '../image-entries.mjs'

function sessionId(file) {
  const id = basename(file, '.jsonl').slice(-36)
  return uuid.test(id) ? id : null
}

async function codexFiles(root) {
  const dirs = ['sessions', 'archived_sessions']
  const results = await Promise.all(dirs.map(async dir => {
    const files = await optional(() => readdir(join(root, dir), {recursive:true, withFileTypes:true}), [])
    return files.filter(e => e.isFile() && e.name.startsWith('rollout-') && sessionId(e.name))
      .map(e => [sessionId(e.name), join(e.parentPath, e.name)])
  }))
  return new Map(results.reverse().flat())
}

function normalizeId(id) {
  return typeof id === 'string' && uuid.test(id) ? id : null
}

export function codexAdapter(jsonl, root = process.env.CODEX_HOME || join(homedir(), '.codex')) {
  async function titles() {
    const index = await optional(() => readFile(join(root, 'session_index.jsonl'), 'utf8'), '')
    const result = new Map()
    for (const line of index.split('\n')) {
      if (!line.trim()) continue
      let value
      try { value = JSON.parse(line) } catch { continue } // Index can be appended while open.
      if (value?.id) result.set(value.id, value.thread_name)
    }
    return result
  }

  return {
    id:'codex',
    label:'Codex',
    normalizeId,
    activityId:event => !event.rootConversationId || event.session_id === event.rootConversationId
      ? event.session_id : null,
    openConversation:id => openConversationUrl('codex://threads/' + id),
    mcp:{
      entrypoints:{'openai/ui':{entrypoints:[{type:'thread'},{type:'global'}]}},
      selectionId(meta) {
        const candidates = [meta?.threadId,meta?.thread_id].map(normalizeId).filter(Boolean)
        return candidates.length === 2 && candidates[0] !== candidates[1] ? null : candidates[0] ?? null
      }
    },
    reader:{
      async session(id) {
        return {title:(await titles()).get(id)}
      },
      async list() {
        const [names, files] = await Promise.all([titles(), codexFiles(root)])
        return (await Promise.all([...files].map(async ([id,file]) => {
          const info = await optional(() => stat(file), null)
          return info && {id, title:names.get(id), updated:info.mtime.toISOString()}
        }))).filter(Boolean)
      },
      async read(id) {
        let files
        function readOne(thread) {
          const images = join(root,'generated_images',thread)
          return jsonl.read('codex:' + thread, async cachedFile => {
            if (cachedFile) return cachedFile
            files ??= await codexFiles(root)
            return files.get(thread)
          }, {
            parse:(entry,state) => readCodex(entry,state,images),
            copy:previous => ({...previous, views:[...(previous.views ?? [])]})
          })
        }

        const child = await readOne(id)
        if (!child.parent) return child
        // Keep the incremental cache local to each file. ImageView offsets depend on it.
        const visited = new Set([id])
        const seen = new Set(child.images.map(image => JSON.stringify([image.key,image.time])))
        const groups = [child.images]
        let state = child
        let cutoff = Infinity
        let warning
        while (state.parent) {
          const parent = state.parent
          cutoff = Math.min(cutoff,state.forkTime)
          if (visited.has(parent) || !Number.isFinite(cutoff)) {
            warning = '分支记录异常，已停止向上读取。'
            break
          }
          visited.add(parent)
          try {
            state = await readOne(parent)
          } catch (error) {
            warning = '无法读取父会话。' + error.message
            break
          }
          const inherited = []
          for (const image of state.images) {
            const event = JSON.stringify([image.key,image.time])
            if (!(Date.parse(image.time) <= cutoff) || seen.has(event)) continue
            seen.add(event)
            inherited.push({...image,key:parent + ':' + image.key,inheritedFrom:parent,location:undefined})
          }
          groups.push(inherited)
        }
        return {...child,images:groups.reverse().flat(),warning}
      }
    }
  }
}

function mapped(value, bases) {
  return value.map(part => {
    const url = part.image_url ?? part.imageUrl ?? part.url ?? part.path
    return {ref: locator(typeof url === 'object' ? url?.url : url, bases, undefined, true)}
  })
}

function readCodex(d, state, imagesDir) {
  const payload = d.payload ?? {}
  if (d.type === 'session_meta' && state.row === 1) {
    state.parent = normalizeId(payload.forked_from_id)
    state.forkTime = Date.parse(payload.timestamp ?? d.timestamp)
  }
  if (d.type === 'session_meta' || d.type === 'turn_context') {
    if (typeof payload.cwd === 'string' && payload.cwd.startsWith('/')) state.cwd = payload.cwd
  }
  const bases = state.cwd ? [state.cwd] : []
  const at = d.timestamp
  const row = 'line-' + state.row
  if (d.type === 'event_msg' && payload.type === 'task_started') {
    state.modern = true
    state.turnId = uuid.test(payload.turn_id ?? '') ? payload.turn_id : undefined
    state.viewCall = null
    state.views = []
  }
  if (d.type === 'event_msg' && ['task_complete','turn_aborted'].includes(payload.type)) {
    if (payload.turn_id === state.turnId || payload.turn_id === undefined) state.turnId = undefined
  }
  if (d.type === 'response_item' && /^(?:custom_tool|function)_call$/.test(payload.type)) {
    // When calls overlap, the transcript gives no trustworthy association for a view event.
    state.viewCall = state.viewCall ? 'overlap' : payload.call_id
    state.views = []
  }
  const turnId = uuid.test(payload.turn_id ?? '') ? payload.turn_id : state.turnId
  const position = turnId ? {turnId} : undefined
  if (d.type === 'event_msg' && payload.type === 'item_completed') {
    state.modern = true
    const item = payload.item ?? {}
    const id = item.id || row
    const parts = Array.isArray(item.content) ? item.content : []
    if (item.type === 'UserMessage') {
      addImageEntries(state, 'upload', id, at,
        mapped(parts.filter(p => ['image','localImage','local_image','input_image'].includes(p.type)), bases), position)
    } else if (item.type === 'AgentMessage') {
      addImageEntries(state, 'reference', id, at, parts.flatMap(p => embeds(p.text, bases)), position)
    } else if (item.type === 'ImageView') {
      const index = state.images.length
      addImageEntries(state, 'tool', id, at, [{ref: locator(item.path, bases, undefined, true)}], position)
      if (state.viewCall && state.viewCall !== 'overlap' && state.images.length > index) {
        (state.views ??= []).push(index)
      }
    } else if (item.type === 'ImageGeneration' || item.kind === 'image_gen.generation') {
      const named = locator(item.savedPath ?? item.saved_path, [imagesDir, ...bases], undefined, true)
      if (named && !named.inline && !named.remote && typeof item.result === 'string' && /^[A-Za-z\d+/=]+$/.test(item.result)) {
        named.backup = 'data:image/png;base64,' + item.result
      }
      const ref = named || (typeof item.result === 'string' && locator(
        item.result.startsWith('data:') ? item.result : 'data:image/png;base64,' + item.result))
      if (item.status === 'completed') addImageEntries(state, 'generated', id, at, [{ref}], position)
    } else if (item.type === 'McpToolCall' && item.status === 'completed') {
      const content = item.result?.content
      if (Array.isArray(content)) {
        addImageEntries(state, 'tool', id, at, content.filter(p => p.type === 'image' && typeof p.data === 'string')
          .map(p => ({ref: locator('data:' + p.mimeType + ';base64,' + p.data)})), position)
      }
    }
  } else if (d.type === 'response_item' && payload.type === 'message' && !state.modern) {
    const parts = Array.isArray(payload.content) ? payload.content : []
    if (payload.role === 'user') addImageEntries(state, 'upload', payload.id || row, at,
      mapped(parts.filter(p => p.type === 'input_image'), bases), position)
    if (payload.role === 'assistant') addImageEntries(state, 'reference', payload.id || row, at,
      parts.flatMap(p => embeds(p.text, bases)), position)
  } else if (d.type === 'response_item' && /^(?:custom_tool|function)_call_output$/.test(payload.type)) {
    const output = Array.isArray(payload.output) ? payload.output : []
    const refs = mapped(output.filter(p => p.type === 'input_image'), bases)
    const views = state.views ?? []
    if (state.modern && state.viewCall === payload.call_id && refs.length === views.length) {
      views.forEach((imageIndex,index) => {
        const existing = state.images[imageIndex]
        const backup = refs[index].ref?.inline
        if (backup) state.images[imageIndex] = {...existing, ref:{...existing.ref,backup}}
      })
    } else if (refs.length) {
      addImageEntries(state, 'tool', payload.call_id || row, at, refs, position)
    }
    state.viewCall = null
    state.views = []
  }
}
