// The browser-drive scene's turns (test/browser-drive.mjs, run by `test/look.sh <dir> browser-drive`): an agent using
// a Browser pane's page on a dev server here (the scene's own, at PORT). Its first run opens the page, searches and
// takes a screenshot (three steps: rows); its second exports, goes to Reports, reads it, is refused a site elsewhere,
// asks the user to sign in (the scene takes the page over and hands it back meanwhile), is refused the password field,
// and answers (more than three steps: a filmstrip). Refs are `{{ref:<line>}}`, filled in from what the page said
// (replay.ts). `node browser-drive-setup.mjs <turns.jsonl>` writes the replay file.
import { writeFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

/** Where the scene serves its dev server. */
export const PORT = 4318
export const FIRST = 'Click through the transactions page on the dev server. Check that search narrows the list and Export CSV exports the filtered rows.'
export const SECOND = 'Go on: export them, then check Reports.'

const text = (t) => ({ type: 'text', text: t })
let ids = 0
const call = (name, args) => ({ type: 'toolCall', id: `call-${++ids}`, name, arguments: args })
const turn = (content) => ({ content, stopReason: content.some((b) => b.type === 'toolCall') ? 'toolUse' : 'stop' })

export const TURNS = [
  turn([call('browser_navigate', { url: `http://localhost:${PORT}/transactions` })]),
  turn([call('browser_type', { ref: '{{ref:searchbox "Search"}}', text: 'groceries' })]),
  turn([call('browser_screenshot', {})]),
  turn([text('Search works: "groceries" leaves 3 of 8 rows. Exporting them next.')]),
  turn([call('browser_click', { ref: '{{ref:button "Export CSV"}}' })]),
  turn([call('browser_navigate', { url: '/reports' })]),
  turn([call('browser_snapshot', {})]),
  turn([call('browser_navigate', { url: 'https://example.com/' })]),
  turn([call('ask_user', { question: 'Reports needs you signed in. Sign in on the page, then say go on?', options: ['Go on'] })]),
  turn([call('browser_type', { ref: '{{ref:textbox "Password"}}', text: 'hunter2' })]),
  turn([text('Export works: 3 rows went out. Reports wants a password, which is yours to type: everything before it checks out.')]),
]

export function write(path) {
  writeFileSync(path, TURNS.map((t) => JSON.stringify({ at: 0, provider: 'x', model: 'x', message: { role: 'assistant', ...t } })).join('\n') + '\n')
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) write(process.argv[2])
