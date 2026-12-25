import { mkdir, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { stateDir } from './album.mjs'
import { loadRegistry } from './runtime.mjs'

const provider = process.argv[2]
let input = ''
for await (const chunk of process.stdin) input += chunk
const event = JSON.parse(input)
const adapter = (await loadRegistry()).get(provider)
const id = adapter.normalizeId(adapter.activityId?.(event))
if (id) {
  await mkdir(stateDir,{mode:0o700,recursive:true})
  const path = join(stateDir,provider + '.json')
  const temporary = path + '.' + randomUUID()
  await writeFile(temporary,JSON.stringify({id,at:Date.now()}),{mode:0o600})
  await rename(temporary,path)
}
console.log('{}')
