// The lead-close scene's script (test/lead-close.mjs, run by `test/look.sh <dir> lead-close`): a lead whose plan has all
// landed and been pushed (board_plan, every lane `landed`, its push gate passed), then cleared (board_clear).
// `node lead-close.mjs <turns.jsonl>` writes the replay file.
import { writeFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

export const REQUEST = 'Ship Hamster Farm 1.0: breeding, the seed shop and save files, then push.'
export const CLEAR = 'Thanks. Clear the board.'
export const TITLE = 'Hamster Farm 1.0'

const call = (name, args) => ({ type: 'toolCall', id: `call-${name}`, name, arguments: args })
const thread = REQUEST.slice(0, 30)
const turns = [
  {
    thread, stopReason: 'toolUse', content: [call('board_plan', {
      title: TITLE, summary: 'Everything landed on main and is pushed.',
      waves: [
        { title: 'Features', lanes: [{ ref: 'Breeding', landed: { sha: 'e5d4f118' } }, { ref: 'Seed shop', landed: { sha: 'c03a5e12' } }, { ref: 'Save files', landed: { sha: '4e1c0a97' } }] },
        { lanes: [{ ref: 'Push to origin', kind: 'gate', landed: true }] },
      ],
    })],
  },
  { thread, stopReason: 'stop', content: [{ type: 'text', text: 'All three landed, and it’s pushed.' }] },
  { thread, stopReason: 'toolUse', content: [{ ...call('board_clear', {}), id: 'call-board_clear' }] },
  { thread, stopReason: 'stop', content: [{ type: 'text', text: 'Cleared.' }] },
]

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  writeFileSync(process.argv[2], turns.map(({ thread, ...message }) => JSON.stringify({ at: 0, provider: 'showcase', model: 'showcase', thread, message: { role: 'assistant', ...message } })).join('\n') + '\n')
}
