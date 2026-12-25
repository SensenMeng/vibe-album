import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const run = promisify(execFile)

export async function revealFile(path) {
  if (process.platform !== 'darwin') throw new Error('访达定位需要 macOS。')
  await run('/usr/bin/open',['-R',path])
  return {ok:true}
}

export async function openConversationUrl(url) {
  if (process.platform !== 'darwin') throw new Error('对话链接需要 macOS。')
  await run('/usr/bin/open',[url])
  return {ok:true}
}
