// Screenshots of a project's page (run by `test/look.sh <dir> project-page`): Hamster Farm, a repository two commits
// ahead of the branch it tracks, opened from its row: its header (its folder, the branch's ↑↓, a worktree left with
// uncommitted changes, this computer), its conversation's line, three pinned panes and Pin a pane, and its Threads (a
// lane of the conversation's among them); then Pin a pane's menu, and a pane's ··· with Pin to project. Light and dark,
// into $SUPEREGO_SHOWCASE_OUT.
import { execFileSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { openApp, projectPages } from './harness.mjs'

const home = process.env.SUPEREGO_HOME
const farm = process.env.SUPEREGO_SHOWCASE_PROJECT
const git = (...args) => execFileSync('git', ['-C', farm, '-c', 'user.name=x', '-c', 'user.email=x@x', ...args], { stdio: 'pipe' })
// Its upstream, a bare clone, two commits behind.
execFileSync('git', ['clone', '-q', '--bare', farm, join(home, 'farm-origin.git')])
git('remote', 'add', 'origin', join(home, 'farm-origin.git'))
git('fetch', '-q', 'origin')
git('branch', '-q', '--set-upstream-to', 'origin/main')
for (const n of [1, 2]) { writeFileSync(join(farm, `balance-${n}.md`), `${n}\n`); git('add', '-A'); git('commit', '-qm', `balance ${n}`) }

await openApp({ name: 'project-page', timeout: 240_000 }, async (t) => {
  const { until, call, run } = t
  await t.resize(1240, 900)
  const action = (id, params) => call('action.run', { id, params })
  const project = await action('project.create', { path: farm, name: 'Hamster Farm', icon: '🐹' })
  const conversation = await call('thread.start', { cwd: farm, title: 'Hamster Farm', noProfile: true })
  await action('project.update', { id: project.id, conversation: conversation.id })
  await call('thread.start', { cwd: farm, title: 'Tune the seed economy', noProfile: true, parent: conversation.id })
  // A thread in a worktree of its own, a file changed there and a run after: counted as uncommitted when it ends.
  const tree = await call('thread.start', { cwd: farm, title: 'Retry the save sync', options: { worktrees: true } })
  writeFileSync(join(tree.facts.worktrees.path, 'retry.ts'), 'export const retries = 3\n')
  await call('thread.send', { thread: tree.id, text: 'Add retries to the save sync.' })
  for (const title of ['Leaderboard health', 'Sprite sheet for the wheel', 'Fix the pricing copy']) await call('thread.start', { cwd: farm, title, noProfile: true })
  await action('project.pin', { id: project.id, kind: 'browser', params: { url: 'https://hamster.farm' }, title: 'hamster.farm' })
  await action('project.pin', { id: project.id, kind: 'diff' })
  await action('project.pin', { id: project.id, kind: 'terminal', title: 'pnpm dev' })

  // Project pages is experimental, off until turned on.
  await projectPages(t)
  await run(`document.querySelector('.psb [data-project="${project.id}"]').click()`)
  await until(`document.querySelector('.project-page')?.dataset.project === ${JSON.stringify(project.id)}`, 'the page')
  await until(`document.querySelectorAll('.project-pin[data-pin]').length === 3`, 'the pins')
  await until(`[...document.querySelectorAll('.project-fact')].some((f) => f.textContent.includes('↑2'))`, 'the branch ahead', 30_000)
  await until(`[...document.querySelectorAll('.project-fact')].some((f) => f.textContent.includes('uncommitted'))`, 'the worktree left uncommitted', 60_000)
  await until(`document.querySelectorAll('.project-section[aria-label="Threads"] .project-row').length >= 5`, 'the threads')
  await run(`document.activeElement?.blur()`)
  await t.settled()
  await t.both('project-page')
  // As narrow as a phone (a window can't be: at its narrowest, zoomed in): the page under the bar.
  await t.resize(600, 860)
  await t.zoom(1.4)
  await until(`Boolean(document.querySelector('.app.is-narrow .app__mobilebar'))`, 'the narrow layout')
  await t.both('project-page-narrow')
  await t.zoom(1)
  await t.resize(1240, 900)

  // Pin a pane's menu.
  await run(`document.querySelector('.project-pin--add').click()`)
  await until(`Boolean(document.querySelector('.project-pin-menu [data-kind]'))`, 'the panes to pin')
  await t.both('project-page-pin-menu')
  t.key('Escape', [])
  await until(`!document.querySelector('.project-pin-menu')`, 'the menu closed')

  // A pin opened beside the conversation, and its ··· saying it's pinned.
  await run(`document.querySelector('.project-pin[data-kind="diff"]').click()`)
  await until(`Boolean(document.querySelector('[data-column] .panes__more button'))`, 'Changes beside the conversation')
  await run(`document.querySelector('[data-column] .panes__more button').click()`)
  await until(`Boolean(document.querySelector('.superego-menu [data-pin]'))`, "the pane's ···")
  await t.both('project-page-pane-menu')
  console.log(`project-page: done in ${process.env.SUPEREGO_SHOWCASE_OUT}`)
})
