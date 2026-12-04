// The studio scene's turns (test/studio.mjs, run by `test/look.sh <dir> studio`): an agent putting a brief and a round
// of five pages from a dev server here (the scene's own, at PORT) on its canvas. `node studio-setup.mjs <turns.jsonl>` writes the replay file.
import { writeFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

/** Where the scene serves its pages. */
export const PORT = 4319
export const ASK = 'Try five hero directions for the landing page on the Studio canvas.'
export const VARIANTS = ['Seventeen terminals', 'Anti-tinkering', 'Zoomed out, zoomed in', 'Blunt letter', 'Six agents']

const text = (t) => ({ type: 'text', text: t })
let ids = 0
const call = (name, args) => ({ type: 'toolCall', id: `call-${++ids}`, name, arguments: args })
const turn = (content) => ({ content, stopReason: content.some((b) => b.type === 'toolCall') ? 'toolUse' : 'stop' })

export const TURNS = [
  turn([call('studio_add', {
    title: 'superego-heroes',
    brief: { ask: 'Hero copy directions: direct, slightly absurd, anti-marketing.', read: '**My read:** drop the generic SaaS headlines; speak to devs already running agents.' },
    round: { kind: 'Hero copy directions', card: '**Round 1: five directions**\n\n1. Deadpan problem\n2. Anti-tinkering\n3. Zoomed out / in\n4. Blunt letter\n5. Six agents\n\n**Questions**\n\n- Which voice is closest to yours?' },
    frames: VARIANTS.map((label, i) => ({ url: `http://127.0.0.1:${PORT}/${i + 1}.html`, label, width: 1280, height: 960 })),
  })]),
  turn([text('Five directions on the canvas.')]),
]

export function write(path) {
  writeFileSync(path, TURNS.map((t) => JSON.stringify({ at: 0, provider: 'x', model: 'x', message: { role: 'assistant', ...t } })).join('\n') + '\n')
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) write(process.argv[2])
