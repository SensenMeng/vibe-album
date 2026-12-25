import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { resolve, join } from 'node:path'
const run = promisify(execFile)

export async function findExperiment(sha, {script, roots}) {
  if (!script || !roots?.length) return {status:'unconfigured', matches:[]}
  const matches = []
  const issues = []
  for (const provided of roots) {
    const root = resolve(provided)
    try {
      const {stdout} = await run('python3', [resolve(script), '--root', root, 'find', sha],
        {timeout: 8000, maxBuffer: 1024 * 1024})
      matches.push(...parseMatches(stdout, sha, root))
    } catch (error) {
      if (!String(error.stderr).includes('no exact match in cache')) {
        issues.push({root, message: String(error.stderr || error.message).trim().split('\n').at(-1)})
      }
    }
  }
  return {status: issues.length ? 'incomplete' : matches.length ? 'found' : 'no_match', matches, issues}
}

export function parseMatches(stdout, sha, root) {
  const matches = []
  let match
  for (const line of stdout.split('\n')) {
    if (line.endsWith(' ' + sha)) {
      const [runId, ...name] = line.slice(0, -(sha.length + 1)).split(' ')
      match = { runId, matchedPath: name.join(' '), runPath: join(root, runId), records: [] }
      matches.push(match)
    } else if (match && line.startsWith('{')) {
      match.records.push(JSON.parse(line))
    }
  }
  return matches
}
