// The mat beside a thread with no pane open (run by `test/look.sh <dir> mat`), from a stand-in gh for its pull request:
// one thread in the hamster-farm project as it grows things of its own to show (its changes once it fixed the offline seeds, then a dev
// server it runs, then a pull request attached), each time leading the mat; a thread with nothing of its own (the bare
// mat: the ask and the pane picker's key) and the ask put in its composer; a window too narrow for it (the thread fills
// it), then the mat back with the sidebar hidden; a pane open in a wide window, the mat bare past it; and the mat hidden
// from its corner ("Mat hidden · Undo"). Checks on the way that the thread stands beside it as beside a pane (half the
// room, 640 to 760) and the mat where a pane would open. Light and dark, into $SUPEREGO_SHOWCASE_OUT.
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { openApp, threadRow as row } from './harness.mjs'
import { threads } from './showcase/threads.mjs'

const PR = 'https://github.com/acme/hamster-farm/pull/420'

// The window's widths: a row of 1312 beside the sidebar (the thread at its text column, the mat the rest), and one too
// narrow for the mat with the sidebar shown but not without it.
const WIDE = 1552
const NARROW = 1232

await openApp({ name: 'mat', timeout: 300_000 }, async (t) => {
  const { run, until } = t
  await t.resize(WIDE, 900)
  const project = process.env.SUPEREGO_SHOWCASE_PROJECT
  const scratch = join(process.env.SUPEREGO_HOME, 'scratch')
  mkdirSync(scratch, { recursive: true })
  const show = async (title) => {
    await until(`Boolean(${row(title)})`, `${title} listed`)
    await run(`${row(title)}.click()`)
    await until(`document.querySelector('.thread__title')?.textContent === ${JSON.stringify(title)}`, `${title} shown`)
    await t.settled()
  }
  const lead = `document.querySelector('.pane-mat__lead .pane-mat__title')?.textContent`
  const widths = () => run(`({ thread: document.querySelector('.panes > [data-column="thread"]')?.offsetWidth, mat: document.querySelector('.pane-mat')?.offsetWidth })`)

  // A thread that fixes the offline seeds: its changes lead.
  const { id } = await t.call('thread.start', { cwd: project, title: 'Fix the offline earnings' })
  await t.call('thread.send', { thread: id, text: threads[0].prompt })
  await until(`window.superego.call('local', 'thread.list', {}).then((l) => ['done', 'error'].includes(l.find((t) => t.id === '${id}')?.status.state))`, 'an answer', 120_000)
  await t.call('thread.seen', { thread: id })
  await show('Fix the offline earnings')
  await t.emulateFocus()
  await until(`${lead} === 'Changes' && /\\d+ files?/.test(document.querySelector('.pane-mat__detail')?.textContent ?? '')`, 'its changes leading, counted', 30_000)
  const beside = await widths()
  console.log(`mat: beside the mat at ${WIDE} wide:`, JSON.stringify(beside))
  // A row of 1312: the thread its text column (half the room is less), the mat the rest of the row.
  if (beside.thread !== 640) t.fail(`the thread is ${beside.thread} wide beside the mat, not as beside a pane (640)`)
  if (beside.mat !== 656) t.fail(`the mat is ${beside.mat} wide, not the rest of the row (656)`)
  await t.both('mat-changes')

  // A dev server it runs: its page leads, the changes join the row.
  await t.call('action.run', { id: 'processes.start', params: { thread: id, name: 'dev', command: `printf '\\n  VITE v6.0.0  ready in 312 ms\\n\\n  ➜  Local:   http://localhost:4321/\\n  ➜  Network: http://192.168.1.20:4321/\\n'; sleep 600` } })
  await until(`${lead} === 'Browser' && document.querySelector('.pane-mat__detail')?.textContent === 'localhost:4321'`, 'the dev server leading', 30_000)
  await t.both('mat-server')

  // A pull request attached: it leads, the page and the changes in the row.
  await t.call('action.run', { id: 'github.attach', params: { thread: id, url: PR } })
  await until(`${lead} === '#420'`, 'the pull request leading', 30_000)
  await until(`!/Loading/.test(document.querySelector('.pane-mat__detail')?.textContent ?? 'Loading')`, 'its state', 30_000)
  await t.both('mat-pr')

  // Its lead opens the pane exactly where the mat was; closing it brings the mat back.
  const matLeft = await run(`document.querySelector('.pane-mat').getBoundingClientRect().left`)
  await t.click('.pane-mat__lead')
  await until(`Boolean(document.querySelector('.github-pane'))`, 'the pull request opened beside', 30_000)
  const paneLeft = await run(`document.querySelector('.github-pane').closest('[data-column]').getBoundingClientRect().left`)
  if (Math.abs(paneLeft - matLeft) > 1) t.fail(`the pane opened at ${paneLeft}, not where the mat was (${matLeft})`)
  // In a wide window, what the thread and the pane leave is the mat, bare: nothing offered past a pane.
  await t.resize(2560, 1100)
  await until(`Boolean(document.querySelector('.pane-mat')) && !document.querySelector('.pane-mat__on')`, 'the mat bare past the pane at 2560')
  console.log('mat: past a pane at 2560 wide:', JSON.stringify(await run(`({ columns: [...document.querySelectorAll('.panes > [data-column]')].map((c) => c.offsetWidth), mat: document.querySelector('.pane-mat').offsetWidth })`)))
  await t.both('mat-past-pane')
  await t.resize(WIDE, 900)
  const [pane] = (await t.call('thread.list')).find((x) => x.id === id).panes
  await t.call('pane.close', { thread: id, pane: pane.id })
  await until(`Boolean(document.querySelector('.pane-mat__on'))`, 'the mat back once the pane closed')

  // Too narrow for a pane past the thread: it fills the window, as without the mat; the sidebar hidden, room again.
  await t.resize(NARROW, 900)
  await until(`!document.querySelector('.pane-mat')`, `no mat at ${NARROW} with the sidebar`)
  await t.both('mat-narrow')
  t.key('/')
  await until(`Boolean(document.querySelector('.pane-mat'))`, 'the mat back with the sidebar hidden')
  await t.both('mat-nosidebar')
  t.key('/')
  await until(`!document.querySelector('.pane-mat')`, 'the sidebar shown again')
  await t.resize(WIDE, 900)

  // A thread with nothing of its own: the bare mat; the ask puts its words in the composer, unsent.
  await t.call('thread.start', { cwd: scratch, title: 'Sketch the onboarding' })
  await show('Sketch the onboarding')
  await until(`Boolean(document.querySelector('.pane-mat')) && !document.querySelector('.pane-mat__lead')`, 'the bare mat')
  await t.both('mat-nothing')
  await t.click('.pane-mat__ask')
  await until(`document.querySelector('.composer textarea')?.value.includes('Show me your work in a pane.')`, 'the ask in the composer')
  await t.both('mat-ask')

  // Hidden from its corner: for every thread, with an undo.
  await t.hover('.pane-mat__corner')
  await t.both('mat-corner')
  await t.click('.pane-mat__hide')
  await until(`!document.querySelector('.pane-mat') && document.querySelector('.pane-mat-notice')?.textContent.includes('Mat hidden')`, 'hidden, and said')
  // Undone within the notice's few seconds, from another thread (the shots after, which take longer on a busy machine).
  await show('Fix the offline earnings')
  await until(`!document.querySelector('.pane-mat')`, 'hidden in another thread too')
  await t.click('.pane-mat-notice button')
  await until(`Boolean(document.querySelector('.pane-mat'))`, 'back with Undo')
  // Hidden again for its shots: the notice over the thread's foot.
  await t.hover('.pane-mat__corner')
  await t.click('.pane-mat__hide')
  await until(`!document.querySelector('.pane-mat') && document.querySelector('.pane-mat-notice')?.textContent.includes('Mat hidden')`, 'hidden again, and said')
  await t.both('mat-hidden')
})
