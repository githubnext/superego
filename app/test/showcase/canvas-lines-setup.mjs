// The canvas-lines scene's turns (test/canvas-lines.mjs, run by `test/look.sh <dir> canvas-lines`): an agent putting
// two pages, two made from both of them, and one made from the second of those on its canvas, from a dev server here (the
// scene's own, at PORT). `node canvas-lines-setup.mjs <turns.jsonl>` writes the replay file.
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
    round: { kind: 'Poses' },
    frames: [page(1, 'Hero pose sheet', 1280, 800), page(2, 'Hero pose sheet (earlier)', 1280, 800)],
  })]),
  turn([call('canvas_add', {
    round: { kind: 'Drawings', from: ['r1a', 'r1b'] },
    frames: [page(3, 'Generate a simple drawing', 1024, 1024), page(4, 'Generate a simple drawing', 1024, 1024)],
  })]),
  turn([call('canvas_add', { round: { kind: 'One more', from: ['r2b'] }, frames: [page(5, 'Cleaner lines', 1024, 1024)] })]),
  turn([{ type: 'text', text: 'Two poses, two drawings from both, and one more from the second.' }]),
]

export function write(path) {
  writeFileSync(path, TURNS.map((t) => JSON.stringify({ at: 0, provider: 'x', model: 'x', message: { role: 'assistant', ...t } })).join('\n') + '\n')
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) write(process.argv[2])
