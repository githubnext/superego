// Messages from other threads, as a thread shows them (run by `test/look.sh <dir> thread-messages`): a lead that
// started two threads, their reports folded to a line each ("From Dates in UTC · finished."; two at once, under
// Thread reports), one opened to read it whole; and a lane, the brief it was started with whole, the lead's message
// to it folded. Light and dark, into $SUPEREGO_SHOWCASE_OUT. The turns are scripted (replay.ts's `thread`: text from
// that thread's first message); the reports are thread-reports' own.
import { writeFileSync } from 'node:fs'
import { openApp, threadRow } from './harness.mjs'

let ids = 0
const call = (name, args) => ({ type: 'toolCall', id: `call-${++ids}`, name, arguments: args })
const text = (t) => ({ type: 'text', text: t })
const turn = (thread, content) => ({ thread, content, stopReason: content.some((b) => b.type === 'toolCall') ? 'toolUse' : 'stop' })

const REQUEST = 'Land the date fixes, and swap the icons while you are at it.'
const DATES = { title: 'Dates in UTC', prompt: 'Make dates UTC end to end: the importer, the monthly totals and their tests. Commit on your branch.' }
const ICONS = { title: 'Icon set', prompt: 'Swap the icon set for Phosphor, keeping the sizes as they are.' }
const lead = REQUEST.slice(0, 30)
const turns = [
  turn(lead, [text('Starting with the dates.'), call('thread_start', DATES)]),
  turn(lead, [text('Dates in UTC is on it.')]),
  turn(DATES.prompt.slice(0, 30), [text('Dates are UTC now, in the importer and the monthly totals.\n\nAll 48 tests pass. The fix is on `dates-utc`, one commit.')]),
  turn(lead, [call('thread_send', { thread: '{{thread:Dates in UTC}}', text: 'Rebase onto main, then land it.' }), call('thread_start', ICONS)]),
  turn(lead, [text('Asked Dates in UTC to land it, and started Icon set.')]),
  turn(DATES.prompt.slice(0, 30), [text('Rebased onto main and landed it as `4f2a91c`.')]),
  turn(ICONS.prompt.slice(0, 30), [text('Swapped 14 icons for Phosphor\'s, at the same sizes.')]),
  turn(lead, [text('Both are in. The dates fix is on main, and the icons are swapped.')]),
  turn(lead, [text('Nothing left to do.')]),
]
writeFileSync(process.env.SUPEREGO_MODEL.slice('replay:'.length), turns.map(({ thread, ...message }) => JSON.stringify({ at: 0, provider: 'x', model: 'x', thread, message: { role: 'assistant', ...message } })).join('\n') + '\n')

await openApp({ name: 'thread-messages', timeout: 240_000, size: [1100, 760] }, async (t) => {
  const { run, until } = t
  const project = process.env.SUPEREGO_SHOWCASE_PROJECT
  const byTitle = (title) => `window.superego.call('local', 'thread.list', {}).then((l) => l.find((t) => t.title === ${JSON.stringify(title)}))`
  // Ledger a project: the lead's lanes listed under it.
  await t.call('action.run', { id: 'project.create', params: { path: project, name: 'Ledger', icon: '🧾' } })
  const { id } = await t.call('thread.start', { cwd: project, title: 'Date fixes' })
  await t.call('thread.send', { thread: id, text: REQUEST })
  const open = (title) => until(`(() => { const li = ${threadRow(title)}; li?.click(); return Boolean(li) && document.querySelector('.thread__title')?.textContent === ${JSON.stringify(title)} })()`, `${title} shown`)
  await open('Date fixes')
  // The first report, then the other two, close together: one message from both.
  await until(`document.querySelectorAll('.msg-from').length >= 2`, 'the reports in', 120_000)
  await until(`${byTitle('Date fixes')}.then((t) => t?.status.state !== 'working')`, 'the lead done', 60_000)
  for (const thread of await t.call('thread.list', {})) if (thread.status.state === 'error') t.fail(`${thread.title} failed: ${thread.status.msg}`)
  await t.check(`[...document.querySelectorAll('.msg-from .msg-from__who')].some((w) => w.textContent === 'From Dates in UTC')`, 'a report from Dates in UTC, by name')
  await t.check(`[...document.querySelectorAll('.msg-from .msg-from__line')].some((l) => /^finished/i.test(l.textContent))`, "its line saying it finished, without the signature")
  await t.check(`[...document.querySelectorAll('.msg-from .msg-from__who')].some((w) => w.textContent === 'Thread reports')`, "two reports at once, under Thread reports")
  await run(`document.activeElement?.blur()`)
  const end = `document.querySelectorAll('.thread__scroll').forEach((el) => { el.scrollTop = el.scrollHeight })`
  await t.both('thread-messages', end)
  // The first opened, to read it whole.
  await run(`document.querySelector('.msg-from summary').click()`)
  await until(`Boolean(document.querySelector('.msg-from__said'))`, 'opened')
  await t.both('thread-messages-open', `document.querySelector('.msg-from').scrollIntoView({ block: 'center' })`)
  // The lane: its brief whole, the lead's message to it folded.
  await open('Dates in UTC')
  await until(`Boolean(document.querySelector('.msg--by .msg__bubble')) && Boolean(document.querySelector('.msg-from'))`, "the lane's brief and the lead's message")
  await run(`document.activeElement?.blur()`)
  await t.both('thread-messages-lane', end)
})
