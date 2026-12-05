// The projects-sidebar scene's script (test/projects-sidebar.mjs, run by `test/look.sh <dir> projects-sidebar`): the
// lead scene's turns, for Hamster Farm's lead at work, and the other projects' leads: Superego's three lanes at work (a long
// `sleep` each), Garden planner's lead asking, githubnext.com's having answered. Each turn names its thread by text from its
// first message (replay.ts's `thread`). `node projects-sidebar.mjs <turns.jsonl>` writes the replay file.
import { writeFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { turns as leadTurns } from './lead.mjs'

let ids = 0
const text = (t) => ({ type: 'text', text: t })
const call = (name, args) => ({ type: 'toolCall', id: `ps-call-${++ids}`, name, arguments: args })
const turn = (thread, content) => ({ thread, content, stopReason: content.some((b) => b.type === 'toolCall') ? 'toolUse' : 'stop' })

/** Superego's lead's lanes: a title and a brief each, at work for as long as the scene runs. */
export const LANES = [
  ['Sidebar on project ids', 'Key the sidebar by project ids, not folders.'],
  ['Sync between daemons', 'Keep project records in step between daemons.'],
  ['Icon picker', 'Give New project an icon picker: emoji and Phosphor names.'],
]
export const GARDEN = 'Plan the photo journal for the garden planner.'
export const NEXT = 'Refresh the projects page with this year’s prototypes.'
/** A thread outside any project, answered and not yet read: the foot's unread. */
export const FRIDAY = 'Draft the Friday update from this week’s merges.'

export const turns = [
  ...leadTurns,
  ...LANES.map(([, brief]) => turn(brief, [call('bash', { command: 'sleep 1200' })])),
  turn(GARDEN, [
    text('One thing first, as it decides the upload lane.'),
    call('ask_user', {
      question: 'Keep the photos in iCloud Drive, or in the app’s own folder?',
      options: [{ label: 'iCloud Drive', description: 'On every device' }, { label: 'Its own folder', description: 'Simpler to back up' }],
    }),
  ]),
  turn(NEXT, [text('The projects page has this year’s prototypes, ready to look at on localhost:3000. Nothing waits on you.')]),
  turn(FRIDAY, [text('Drafted: three merges this week, the Projects sidebar the headline. It’s in friday.md.')]),
]

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  writeFileSync(process.argv[2], turns.map(({ thread, ...message }) => JSON.stringify({ at: 0, provider: 'showcase', model: 'showcase', thread, message: { role: 'assistant', ...message } })).join('\n') + '\n')
}
