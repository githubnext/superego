// The turns test/themes.mjs replays, before the app starts: `node themes-setup.mjs <turns.jsonl>`. One answer with code
// and a diff in it, for the themes to colour.
import { writeFileSync } from 'node:fs'

const [out] = process.argv.slice(2)
const answer = `Cap the time away instead of wrapping it, so a longer trip never earns less:

\`\`\`ts
// Seeds earned while the game was closed, for a day at most.
export function offlineSeeds(hamsters: Hamster[], awayMs: number): number {
  if (!(awayMs >= 0)) throw new RangeError(\`Not a time away: \${awayMs}\`)
  const minutes = Math.min(awayMs, DAY) / MINUTE // a day at most
  return hamsters.reduce((seeds, h) => seeds + seedsFor(h, minutes * LAPS_PER_MINUTE), 0)
}
\`\`\`

The change:

\`\`\`diff
-  const minutes = (awayMs % DAY) / MINUTE
+  const minutes = Math.min(awayMs, DAY) / MINUTE
\`\`\`
`
const turns = [{ content: [{ type: 'text', text: answer }], stopReason: 'stop' }]
writeFileSync(out, turns.map((message) => JSON.stringify({ at: 0, provider: 'showcase', model: 'showcase', message: { role: 'assistant', ...message } })).join('\n') + '\n')
