// The canvas scene's turns (test/canvas.mjs, run by `test/look.sh <dir> canvas`): an agent putting a brief and a round
// of five pages from a dev server here (the scene's own, at PORT) on its canvas. `node canvas-setup.mjs <turns.jsonl>` writes the replay file.
import { writeFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

/** Where the scene serves its pages. */
export const PORT = 4319
export const ASK = 'Try five hero directions for the landing page on the canvas.'
export const VARIANTS = ['Seventeen terminals', 'Anti-tinkering', 'Zoomed out, zoomed in', 'Blunt letter', 'Six agents']

const text = (t) => ({ type: 'text', text: t })
let ids = 0
const call = (name, args) => ({ type: 'toolCall', id: `call-${++ids}`, name, arguments: args })
const turn = (content) => ({ content, stopReason: content.some((b) => b.type === 'toolCall') ? 'toolUse' : 'stop' })

/** Round 2's card: a long read, a table wider than a slim card, and questions at the end. */
export const ROUND_2 = [
  '**My read:** you liked the deadpan of A and the bluntness of D, but not the length of D. This round keeps A\'s first line and D\'s close, and cuts everything that explains how Superego works: the page should sound like someone who already uses it, not like a pitch.',
  '',
  'What changed from round 1, frame by frame:',
  '',
  '| Frame | Headline | Subline | Length | Tone | Call to action |',
  '| --- | --- | --- | --- | --- | --- |',
  '| r2a | Seventeen terminals, one of them is yours | Run agents side by side, see what each is doing | 31 words | deadpan | Download for macOS |',
  '| r2b | A letter, shorter | You already run agents. Stop babysitting them. | 18 words | blunt | Get Superego |',
  '',
  'I kept the hero image off both: in round 1 it pulled every eye away from the headline, and your marks were all on the words. The grid of agent cards from C could come back as a second section if you want something to look at.',
  '',
  'Both use the same type scale as round 1 so the copy is the only thing that moved. Long words wrap at 1280 without hyphens; at 960 the headline goes to three lines on r2a, which I think is fine but you may not.',
  '',
  '**Questions**',
  '',
  '- r2a or r2b, or keep going with both?',
  '- Is "babysitting" too cute?',
  '- Should the call to action name the platform?',
].join('\n')

export const TURNS = [
  turn([call('canvas_add', {
    title: 'superego-heroes',
    brief: { ask: 'Hero copy directions: direct, slightly absurd, anti-marketing.', read: '**My read:** drop the generic SaaS headlines; speak to devs already running agents.' },
    round: { kind: 'Hero copy directions', card: '**Round 1: five directions**\n\n1. Deadpan problem\n2. Anti-tinkering\n3. Zoomed out / in\n4. Blunt letter\n5. Six agents\n\n**Questions**\n\n- Which voice is closest to yours?' },
    frames: VARIANTS.map((label, i) => ({ url: `http://127.0.0.1:${PORT}/${i + 1}.html`, label, width: 1280, height: 960 })),
  })]),
  turn([call('canvas_add', {
    round: { kind: 'Merge A and D', from: ['r1a', 'r1d'], card: ROUND_2 },
    frames: [1, 4].map((n) => ({ url: `http://127.0.0.1:${PORT}/${n}.html?merge`, label: `${VARIANTS[n - 1]}, merged`, width: 1280, height: 960 })),
  })]),
  turn([text('Five directions, then a merge of A and D, on the canvas.')]),
]

export function write(path) {
  writeFileSync(path, TURNS.map((t) => JSON.stringify({ at: 0, provider: 'x', model: 'x', message: { role: 'assistant', ...t } })).join('\n') + '\n')
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) write(process.argv[2])
