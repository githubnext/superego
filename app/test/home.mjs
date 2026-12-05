// Screenshots of Home on Superego's page (run by `test/look.sh <dir> home`), opened from the sidebar's Superego row: Superego with its conversation empty, Home's briefing
// leading it (a failed thread needing you, what runs next, a worktree left with uncommitted changes); the composer set to
// New thread; then talking to Superego, the sections folded into a strip and one chip opened. Light and dark, into
// $SUPEREGO_SHOWCASE_OUT.
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { openApp } from './harness.mjs'

await openApp({ name: 'home', timeout: 240_000 }, async (t) => {
  const { until, call, run } = t
  await t.resize(1200, 760)
  const project = process.env.SUPEREGO_SHOWCASE_PROJECT
  // A thread in a worktree of its own, a file changed there and a run after: counted as uncommitted when it ends.
  const tree = await call('thread.start', { cwd: project, title: 'Retry the save sync', options: { worktrees: true } })
  writeFileSync(join(tree.facts.worktrees.path, 'retry.ts'), 'export const retries = 3\n')
  await call('thread.send', { thread: tree.id, text: 'Add retries to the save sync.' })
  const other = await call('thread.start', { cwd: project, title: 'Nightly leaderboard health' })
  await call('schedules.add', { thread: other.id, when: 'every 6h', message: 'Look at the nightly leaderboard log.', label: 'Leaderboard health' })

  // Superego, its conversation empty: the briefing.
  await run(`document.querySelector('.psb-superego').click()`)
  await until(`Boolean(document.querySelector('.thread .home'))`, "Home on Superego's page")
  await until(`document.querySelectorAll('.thread .home-section').length >= 2`, 'sections on Home', 60_000)
  await t.settled()
  await t.both('home-superego-briefing')

  // The composer set to start a thread instead.
  await run(`[...document.querySelectorAll('.superego-agent-modes .superego-segmented__item')].find((b) => b.textContent === 'New thread').click()`)
  await until(`document.querySelector('.dock .composer textarea')?.placeholder.startsWith('What should a new thread work on?')`, 'New thread mode')
  await t.both('home-superego-new-thread')
  await run(`[...document.querySelectorAll('.superego-agent-modes .superego-segmented__item')].find((b) => b.textContent.startsWith('Ask')).click()`)

  // Talking: the strip, and a chip opened to its rows.
  const agent = await call('action.run', { id: 'superego-agent.ask', params: {} })
  await call('thread.send', { thread: agent.id, text: 'Anything I should look at?' })
  await until(`Boolean(document.querySelector('.thread .home-strip .home-chip')) && !document.querySelector('.thread .home')`, 'the strip once talking', 60_000)
  await t.settled()
  await t.both('home-superego-talking')
  await run(`document.querySelector('.home-strip .home-chip').click()`)
  await until(`Boolean(document.querySelector('.home-section__popover .home-row'))`, "a chip's rows")
  await t.both('home-superego-chip')
})
