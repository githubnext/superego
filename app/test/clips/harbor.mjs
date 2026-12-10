// The demo home's data: Harbor (a small booking web app), its threads and the turns their agent takes, plus two quiet
// projects beside it. Made up throughout: no real project, person or machine but the three every clip shows (this
// computer, mbp, workbox). `node harbor.mjs <home> [clip]` writes the projects' files under <home>/dev and the replay file
// <home>/turns.jsonl, with the clip's own turns (clips.sh runs it before the app starts); scene.mjs makes the projects and threads in the app.
//
// Every turn names its thread (replay.ts's `thread`: text from that thread's first message), so threads take their
// own turns whichever asks first. Tool calls run for real in the project, so their results look like real ones.
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { call, finish, start, text, turn } from './turns.mjs'

/** The projects, by folder (under <home>/dev): name and icon, as the sidebar shows them; made in this order. */
export const PROJECTS = {
  lighthouse: { name: 'Lighthouse', icon: '🗼' },
  dotfiles: { name: 'Dotfiles', icon: '🧰' },
  harbor: { name: 'Harbor', icon: '⚓' },
}

/**
 * The threads on this computer, started in this order (the sidebar lists the newest first), each left in `state`;
 * `unread` stays unread; `conversation`, its project's conversation. The one `shown` is open as a clip starts.
 */
export const THREADS = [
  { project: 'lighthouse', title: 'Fix broken links in the docs', prompt: 'Find and fix the broken links in docs/.', state: 'done', conversation: true },
  { project: 'dotfiles', title: 'Faster shell startup', prompt: 'My shell takes a second to start. Find out why and fix it.', state: 'done', conversation: true },
  { project: 'harbor', title: 'Double booking across DST', prompt: 'Two people got the same 2:30 slot on the night the clocks changed. Find out how.', state: 'done', unread: true },
  { project: 'harbor', title: 'Copy for the confirmation email', prompt: 'Write the copy for the booking confirmation email.', state: 'blocked' },
  { project: 'harbor', title: 'Waitlist for full slots', prompt: 'When a slot is full, let people join a waitlist, and offer the place to the first in line when someone cancels.', state: 'done', shown: true },
]

/** Harbor's threads on the other machines (scene.mjs's fake ones): by machine, title and how long ago they were active. */
export const REMOTE_THREADS = {
  workbox: [{ id: 'wb-load', title: 'Load test the booking API', ago: 40 * 60_000 }],
  mbp: [{ id: 'mbp-ipad', title: 'Check the iPad layout', ago: 3 * 3_600_000 }],
}

export const files = {
  harbor: {
    'README.md': `# Harbor

Book a slot at the harbour's boat ramp: pick a day, pick a time, get a confirmation. A small web app, plain Node, no
framework.

\`\`\`sh
npm start   # http://localhost:3000
npm test
\`\`\`
`,
    'package.json': `{
  "name": "harbor",
  "type": "module",
  "scripts": { "start": "node src/server.mjs", "test": "node scripts/test.mjs" }
}
`,
    'src/slots.mjs': `// A day's slots at the ramp: every half hour from 7:00 to 19:00, two boats each.
export const SEATS = 2

export function slotsFor(day) {
  const slots = []
  for (let minutes = 7 * 60; minutes < 19 * 60; minutes += 30) slots.push({ day, minutes, booked: [] })
  return slots
}

export const full = (slot) => slot.booked.length >= SEATS
`,
    'src/bookings.mjs': `import { full } from './slots.mjs'

/** Book \`name\` into \`slot\`, or say it's full. */
export function book(slot, name) {
  if (full(slot)) return { ok: false, reason: 'full' }
  slot.booked.push(name)
  return { ok: true }
}

/** Cancel \`name\`'s booking in \`slot\`. */
export function cancel(slot, name) {
  slot.booked = slot.booked.filter((n) => n !== name)
}
`,
    'test/bookings.test.mjs': `import { test } from 'node:test'
import assert from 'node:assert/strict'
import { slotsFor } from '../src/slots.mjs'
import { book } from '../src/bookings.mjs'

test('two boats a slot', () => {
  const [slot] = slotsFor('2025-06-14')
  assert.ok(book(slot, 'Ada').ok)
  assert.ok(book(slot, 'Grace').ok)
  assert.deepEqual(book(slot, 'Linus'), { ok: false, reason: 'full' })
})
`,
  },
  lighthouse: {
    'README.md': '# Lighthouse\n\nThe docs site for Harbor.\n',
    'docs/index.md': '# Getting started\n\nSee [booking](booking.md).\n',
  },
  dotfiles: {
    'README.md': '# Dotfiles\n',
    '.zshrc': 'export EDITOR=vim\n',
  },
}

/** The waitlist the shown thread writes. */
const WAITLIST = `import { full } from './slots.mjs'

/** Join \`slot\`'s waitlist; first come, first offered. */
export function join(slot, name) {
  slot.waitlist ??= []
  if (!slot.waitlist.includes(name)) slot.waitlist.push(name)
  return slot.waitlist.length
}

/** A place freed: offered to the first in line, who has an hour to take it. */
export function offerNext(slot, now = Date.now()) {
  if (full(slot) || !slot.waitlist?.length) return undefined
  const name = slot.waitlist.shift()
  return { name, slot, expires: now + 60 * 60_000 }
}
`

const key = (title) => THREADS.find((t) => t.title === title).prompt
const waitlist = key('Waitlist for full slots')
export const turns = [
  turn(key('Fix broken links in the docs'), [text('Two links pointed at pages that were renamed: `booking.md` is `book-a-slot.md` now. Both fixed; every link in `docs/` resolves.')]),
  turn(key('Faster shell startup'), [text('`nvm` was loading on every shell: 0.8s of the 1.1s. It loads on first use now, and a new shell starts in 0.2s.')]),
  turn(key('Double booking across DST'), [text('Found it: slots are keyed by local time, and 2:30 happened twice on the night the clocks went back, so both bookings saw a free seat. Keying slots by UTC fixes it; the fix and a test for that night are on my branch.')]),
  turn(key('Copy for the confirmation email'), [
    text('A draft is ready. One thing first:'),
    call('ask_user', { question: 'Should the email sound like the harbour master, or like the app?', options: [{ label: 'The harbour master' }, { label: 'The app' }] }),
  ]),
  turn(waitlist, [start('Adding a waitlist to full slots'), call('read', { path: 'src/bookings.mjs' })]),
  turn(waitlist, [call('bash', { command: `cat > src/waitlist.mjs <<'EOF'\n${WAITLIST}EOF\nnpm test --silent 2>&1 | tail -3` })]),
  turn(waitlist, [finish('Full slots take a waitlist; a cancellation offers the place to the first in line.')]),
  turn(waitlist, [text(`Done. A full slot now offers **Join the waitlist**, and a cancellation offers the place to the first in line, who has an hour to take it:

\`\`\`js
export function offerNext(slot, now = Date.now()) {
  if (full(slot) || !slot.waitlist?.length) return undefined
  const name = slot.waitlist.shift()
  return { name, slot, expires: now + 60 * 60_000 }
}
\`\`\`

The tests pass. Next I can send the offer by email: want me to use the confirmation email's copy once it's settled?`)]),
]

/** Harbor's gates: `await gate(name)` waits until the clip opens it (`c.gate(name)`). Its folder baked in as it's written. */
const gateModule = (gates) => `// Waits until the clip opens a gate (a file in its gates folder).
import { existsSync } from 'node:fs'

export async function gate(name) {
  while (name && !existsSync(${JSON.stringify(gates)} + '/' + name)) await new Promise((resolve) => setTimeout(resolve, 50))
}
`
/** Harbor's test runner: `node scripts/test.mjs [gate]`, its tests once the gate is open. */
const RUNNER = `// Runs the tests, once the clip's gate (if one is named) is open.
import { spawnSync } from 'node:child_process'
import { gate } from './gate.mjs'

await gate(process.argv[2])
process.exit(spawnSync(process.execPath, ['--test'], { stdio: 'inherit' }).status ?? 1)
`

/**
 * Write the projects' files under `<home>/dev` and the replay file `<home>/turns.jsonl`: the home's turns, and those of
 * the clip `clip` (`<clip>.turns.mjs` beside it: its `turns`, and `files` by project, if it has them).
 */
export async function writeHome(home, clip) {
  const own = clip && existsSync(new URL(`./${clip}.turns.mjs`, import.meta.url)) ? await import(`./${clip}.turns.mjs`) : {}
  mkdirSync(join(home, 'gates'), { recursive: true })
  const all = structuredClone(files)
  all.harbor['scripts/gate.mjs'] = gateModule(join(home, 'gates'))
  all.harbor['scripts/test.mjs'] = RUNNER
  for (const [project, list] of Object.entries(own.files ?? {})) all[project] = { ...all[project], ...list }
  for (const [project, list] of Object.entries(all)) {
    for (const [path, content] of Object.entries(list)) {
      mkdirSync(dirname(join(home, 'dev', project, path)), { recursive: true })
      writeFileSync(join(home, 'dev', project, path), content)
    }
    // Each a repository with a first commit, as a real project is.
    const cwd = join(home, 'dev', project)
    execFileSync('git', ['init', '-q', '-b', 'main'], { cwd })
    // Its own author, as a project of the user's has: the agents' commits are short to read.
    execFileSync('git', ['config', 'user.name', 'Demo'], { cwd })
    execFileSync('git', ['config', 'user.email', 'demo@example.com'], { cwd })
    execFileSync('git', ['add', '-A'], { cwd })
    execFileSync('git', ['commit', '-qm', 'First'], { cwd })
  }
  writeFileSync(join(home, 'turns.jsonl'), [...turns, ...own.turns ?? []].map(({ thread, side, ...message }) => JSON.stringify({ at: 0, provider: 'demo', model: 'demo', thread, ...(side ? { side } : {}), message: { role: 'assistant', ...message } })).join('\n') + '\n')
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) await writeHome(process.argv[2], process.argv[3])
