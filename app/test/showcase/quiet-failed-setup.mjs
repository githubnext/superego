// The turns test/quiet-failed.mjs replays, before the app starts: `node quiet-failed-setup.mjs <turns.jsonl>`. A turn
// whose commands fail as an agent's routinely do (no remote to fetch from, a search that finds nothing), a read, and the
// answer.
import { writeFileSync } from 'node:fs'

const [out] = process.argv.slice(2)
let ids = 0
const call = (name, args) => ({ type: 'toolCall', id: `call-${++ids}`, name, arguments: args })
const turns = [
  { content: [
    call('bash', { command: 'set -o pipefail; git fetch -q origin; git log --oneline main..origin/main | head -5' }),
    call('bash', { command: 'grep -rn "awayMs < 0" src/' }),
  ], stopReason: 'toolUse' },
  { content: [call('read', { path: 'src/wheel.mjs' })], stopReason: 'toolUse' },
  { content: [{ type: 'text', text: 'Nothing guards a negative time away: `offlineSeeds` wraps it with `%` instead. The project has no remote, so there was nothing newer on main to check against.' }], stopReason: 'stop' },
]
writeFileSync(out, turns.map((message) => JSON.stringify({ at: 0, provider: 'showcase', model: 'showcase', message: { role: 'assistant', ...message } })).join('\n') + '\n')
