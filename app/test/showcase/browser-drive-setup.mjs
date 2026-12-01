// The browser-drive scene's turns (test/browser-drive.mjs, run by `test/look.sh <dir> browser-drive`): an agent using
// a Browser pane's page on a dev server here (the scene's own, at PORT). Its first run opens the page, searches and
// takes a screenshot (three steps: rows); its second exports, goes to Reports, reads it, asks the user to sign in (the
// scene takes the page over and hands it back meanwhile), is refused the password field, and answers (more than three
// steps: a filmstrip). Its third goes to the docs on a site beyond this computer (DOCS: the scene serves it in the
// app), which the user is asked about (with a question of the agent's, both waiting in the thread) and allows, resets the sample data there (a confirm the agent answers), and
// answers. Its fourth reads the dev server's Overview, which frames the docs' review widget (another site's frame, run
// apart from the page, allowed with the docs), marks the export reviewed in it and looks. Its fifth searches the
// transactions while the user looks at another thread (no window shows the page: used out of sight), and asks. Refs are `{{ref:<line>}}`, filled in from what the page said (replay.ts). `node browser-drive-setup.mjs
// <turns.jsonl>` writes the replay file.
import { writeFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

/** Where the scene serves its dev server. */
export const PORT = 4318
export const FIRST = 'Click through the transactions page on the dev server. Check that search narrows the list and Export CSV exports the filtered rows.'
export const SECOND = 'Go on: export them, then check Reports.'
export const THIRD = 'Check the export format against the docs, and reset the sample data there.'
export const FOURTH = 'Mark the export reviewed in the docs widget on the Overview page.'
export const FIFTH = 'While I look at something else: search the transactions for fees.'
/** The docs: a site beyond this computer (`.example`, served by the scene inside the app), so the agent asks first. */
export const DOCS = 'https://docs.ledger.example/export'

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
  turn([call('ask_user', { question: 'Reports needs you signed in. Sign in on the page, then say go on?', options: ['Go on'] })]),
  turn([call('browser_type', { ref: '{{ref:textbox "Password"}}', text: 'hunter2' })]),
  turn([text('Export works: 3 rows went out. Reports wants a password, which is yours to type: everything before it checks out.')]),
  // Going to the docs and asking at once: the site's ask and the question wait together, in the order asked.
  turn([call('browser_navigate', { url: DOCS }), call('ask_user', { question: 'The docs have a Reset sample data button. Reset it once the export checks out?', options: ['Reset it', 'Leave it'] })]),
  turn([call('browser_snapshot', {})]),
  turn([call('browser_click', { ref: '{{ref:button "Reset sample data"}}' })]),
  turn([call('browser_dialog', { accept: true })]),
  turn([text('The docs match: CSV with date, payee, category and amount. Sample data reset.')]),
  // Overview frames the docs' widget: read inside it, clicked there, looked at.
  turn([call('browser_navigate', { url: `http://localhost:${PORT}/overview` })]),
  turn([call('browser_snapshot', {})]),
  turn([call('browser_click', { ref: '{{ref:button "Mark reviewed"}}' })]),
  turn([call('browser_screenshot', {})]),
  turn([text('Marked the export reviewed in the docs widget on Overview.')]),
  // Out of sight: the user is on another thread, so no window shows the page.
  turn([call('browser_navigate', { url: `http://localhost:${PORT}/transactions` })]),
  turn([call('browser_snapshot', {})]),
  turn([call('browser_type', { ref: '{{ref:searchbox "Search"}}', text: 'fees' })]),
  turn([call('ask_user', { question: 'Searched for fees: one row, Netto Pay. Export it?', options: ['Export it', 'Leave it'] })]),
  turn([text('Left it as it is.')]),
]

export function write(path) {
  writeFileSync(path, TURNS.map((t) => JSON.stringify({ at: 0, provider: 'x', model: 'x', message: { role: 'assistant', ...t } })).join('\n') + '\n')
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) write(process.argv[2])
