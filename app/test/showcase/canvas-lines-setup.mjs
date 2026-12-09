// The canvas-lines scene's turns (test/canvas-lines.mjs, run by `test/look.sh <dir> canvas-lines`): an agent putting
// its brief, two pages, two made from both of them, one made from the second of those, and three variants of that one
// (a phone's among them) on its canvas, with its notes, from a dev server here (the scene's own, at PORT). `node canvas-lines-setup.mjs <turns.jsonl>` writes the replay file.
import { writeFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

export const PORT = 4320
export const ASK = 'Put the hero poses on the canvas and draw from them.'

let ids = 0
const call = (name, args) => ({ type: 'toolCall', id: `call-${++ids}`, name, arguments: args })
const turn = (content) => ({ content, stopReason: content.some((b) => b.type === 'toolCall') ? 'toolUse' : 'stop' })
const page = (n, label, width, height) => ({ url: `http://127.0.0.1:${PORT}/${n}.html`, label, width, height })

export const TURNS = [
  turn([call('canvas_add', {
    title: 'hero-poses',
    brief: { ask: 'Hero poses, then drawings from them', read: '**My read:** two pose sheets to start, then simple drawings from both, and variants of the one you like.' },
    round: { kind: 'Poses', card: '**My read:** the sheet as it is, and the earlier one.' },
    frames: [page(1, 'Hero pose sheet', 1280, 800), page(2, 'Hero pose sheet (earlier)', 1280, 800)],
  })]),
  turn([call('canvas_add', {
    round: { kind: 'Drawings', from: ['r1a', 'r1b'], card: '**Done:** two drawings, each from both sheets.' },
    frames: [page(3, 'Generate a simple drawing', 1024, 1024), page(4, 'Generate a simple drawing', 1024, 1024)],
  })]),
  turn([call('canvas_add', { round: { kind: 'One more', from: ['r2b'] }, frames: [page(5, 'Cleaner lines', 1024, 1024)] })]),
  turn([call('canvas_add', {
    pick: [{ frame: 'r3a', as: 'chosen' }],
    round: { kind: 'Variants', card: '**Questions**\n- Wider, or as tall as a phone?\n- Keep the outline?' },
    frames: [page(6, 'Wide', 1440, 900), page(7, 'Phone', 390, 844), page(8, 'Desktop', 1920, 1080)],
  })]),
  turn([{ type: 'text', text: 'Two poses, two drawings from both, one more from the second, and three variants of it.' }]),
]

export function write(path) {
  writeFileSync(path, TURNS.map((t) => JSON.stringify({ at: 0, provider: 'x', model: 'x', message: { role: 'assistant', ...t } })).join('\n') + '\n')
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) write(process.argv[2])
