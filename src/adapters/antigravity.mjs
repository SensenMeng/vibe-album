import { readdir, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { DatabaseSync } from 'node:sqlite'
import { optional, uuid } from '../readers.mjs'
import { addImageEntries, embeds, locator } from '../image-entries.mjs'
import { mountFrameTransport } from '../transports/antigravity-frame.mjs'

export function antigravityAdapter(jsonl, root = process.env.VIBE_ALBUM_ANTIGRAVITY || join(homedir(), '.gemini', 'antigravity')) {
  const brain = join(root, 'brain')
  const transcript = id => join(brain, id, '.system_generated/logs/transcript.jsonl')
  const dbPath = join(root, 'conversation_summaries.db')
  async function summaries(query) {
    if (!await optional(() => stat(dbPath), null)) return
    const db = new DatabaseSync(pathToFileURL(dbPath).href + '?mode=ro&immutable=1', {readOnly:true})
    try { return query(db) } finally { db.close() }
  }

  return {
    id:'antigravity',
    label:'Antigravity',
    normalizeId:id => typeof id === 'string' && uuid.test(id) ? id : null,
    activityId:event => !event.rootConversationId || event.conversationId === event.rootConversationId
      ? event.conversationId : null,
    mcp:{
      entrypoints:{'com.google.antigravity/ui':{entrypoints:[
        {type:'aux_pane',title:'对话相册'}, {type:'global',title:'对话相册'}
      ]}}
    },
    embedDocument:(origin,selection) =>
      `(${mountFrameTransport.toString()})({ ...settings, origin:${JSON.stringify(origin)}, selection:${JSON.stringify(selection)} })`,
    reader:{
      async session(id) {
        const title = await summaries(db => db.prepare(
          'SELECT title FROM conversation_summaries WHERE conversation_id = ?').get(id)?.title)
        return {title}
      },
      async list() {
        const entries = await optional(() => readdir(brain, {withFileTypes:true}), [])
        const names = await summaries(db => db.prepare('SELECT conversation_id, title FROM conversation_summaries').all())
        const titles = new Map(names?.map(row => [row.conversation_id,row.title]))
        return (await Promise.all(entries.filter(e => e.isDirectory() && uuid.test(e.name)).map(async ({name:id}) => {
          const info = await optional(() => stat(transcript(id)), null)
          return info && {id, title:titles.get(id), updated:info.mtime.toISOString()}
        }))).filter(Boolean)
      },
      read(id) {
        return jsonl.read('antigravity:' + id, () => transcript(id), {
          async initialize(state) {
            const raw = await summaries(db => db.prepare(
              'SELECT workspace_uris FROM conversation_summaries WHERE conversation_id = ?').get(id)?.workspace_uris)
            state.workspacePaths = raw ? JSON.parse(raw).filter(x => x.startsWith('file:///')).map(fileURLToPath) : []
          },
          parse:(entry,state) => readAntigravity(entry,state,join(brain,id))
        })
      }
    }
  }
}

function readAntigravity(d, state, brain) {
  const id = 'step-' + (d.step_index ?? state.row)
  const position = Number.isSafeInteger(d.step_index) && d.step_index >= 0 ? {stepIndex:d.step_index} : undefined
  const media = Array.isArray(d.media) ? d.media.filter(m => m.mime_type?.startsWith('image/')) : []
  const bases = [...state.workspacePaths, brain]
  const calls = Array.isArray(d.tool_calls) ? d.tool_calls : []
  // A media-bearing result immediately after a single generate_image call has an explicit tool association.
  const kind = d.type === 'USER_INPUT' ? 'upload'
    : state.singleImageCall === d.step_index - 1 ? 'generated' : 'tool'
  addImageEntries(state, kind, id + '/media', d.created_at, media.map(m => ({ref: locator(m.uri, bases, m.mime_type, true)})), position)
  if (d.type === 'PLANNER_RESPONSE') {
    addImageEntries(state, 'reference', id + '/text', d.created_at, embeds(d.content, bases), position)
    state.singleImageCall = calls.length === 1 && calls[0].name === 'generate_image' ? d.step_index : undefined
  }
}
