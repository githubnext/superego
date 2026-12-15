// The lead-looks scene's script (test/lead-looks.mjs, run by `test/look.sh <dir> lead-looks`): a lead asking which of
// four bulk-select directions to build, with what it's about to see: an overview screenshot, each direction's own and
// the mockup page (board_ask's `images`, options' `image` and `open`), all in the project's `looks/`, which the scene
// draws first. `node lead-looks.mjs <turns.jsonl>` writes the replay file.
import { writeFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

export const REQUEST = 'Bulk select for threads: show me the directions and let me pick.'
export const QUESTION = 'Which bulk-select direction should we build?'
/** The directions, each drawn as a mockup by the scene (`looks/<key>.png`). */
export const DIRECTIONS = [
  { key: 'a', label: 'A · Checkboxes', description: 'a checkbox on every row, a bar at the top' },
  { key: 'b', label: 'B · Lasso', description: 'drag across rows to select them' },
  { key: 'c', label: 'C · Bundle', description: 'held threads as a bundle on the mat' },
  { key: 'd', label: 'D · Command bar', description: 'select by typing a query' },
]

const call = (name, args) => ({ type: 'toolCall', id: `call-${name}`, name, arguments: args })
const turns = [
  {
    thread: REQUEST.slice(0, 30), stopReason: 'toolUse', content: [call('board_ask', {
      question: `Four directions, mocked up in \`looks/index.html\`.\n\n${QUESTION}`,
      images: ['looks/overview.png'],
      options: DIRECTIONS.map(({ key, label, description }) => ({ label, description, image: `looks/${key}.png` })),
      open: { label: 'Open the mockups', kind: 'browser', params: { path: 'looks/index.html' } },
    })],
  },
  { thread: REQUEST.slice(0, 30), stopReason: 'stop', content: [{ type: 'text', text: 'One question for you on the board: which direction.' }] },
]

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  writeFileSync(process.argv[2], turns.map(({ thread, ...message }) => JSON.stringify({ at: 0, provider: 'showcase', model: 'showcase', thread, message: { role: 'assistant', ...message } })).join('\n') + '\n')
}
