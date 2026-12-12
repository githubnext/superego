// git's UI half in a window: Changes sized by its core files, its tests, lockfiles and generated files counted apart
// (said on hover) and listed after the rest, folded until asked for.
// @vitest-environment happy-dom
import { afterEach, expect, it } from 'vitest'
import { fakeMachine, mountUi, testThread, type TestWindow } from '@superegotools/sdk/testing'
import git from '../src/ui.tsx'
import { BRANCH, CHANGES, DIFF, PATCHES, type ChangedFile, type Changes } from '../src/shared.ts'

let ui: TestWindow | undefined
afterEach(async () => { await ui?.unmount(); ui = undefined })

const file = (path: string, additions: number, deletions: number): ChangedFile => ({ path, change: 'modified', additions, deletions })
const changesOf = (files: ChangedFile[]): Changes => ({
  repo: true, base: 'uncommitted', ref: 'a'.repeat(40), files, untracked: [], bases: [{ base: 'uncommitted' }],
  additions: files.reduce((n, f) => n + f.additions, 0), deletions: files.reduce((n, f) => n + f.deletions, 0),
})

async function changes(files: ChangedFile[]) {
  const machine = fakeMachine({ threads: [testThread({ id: 't1' })], extensions: ['git'], methods: {
    [DIFF]: () => changesOf(files),
    [PATCHES]: (params) => ({ patches: (params as { files: { path: string }[] }).files.map((f) => ({ patch: `@@ -1 +1 @@\n-${f.path}\n+${f.path}!` })) }),
  } })
  ui = await mountUi({ extensions: [git], machines: [machine] })
  const pane = await ui.render({ pane: { kind: CHANGES }, thread: 't1' })
  await ui.until(() => pane.container.querySelectorAll('.diffs-file').length === files.length, 'a row for each file', 20_000)
  return pane
}
const rows = () => [...document.querySelectorAll<HTMLElement>('.diffs-file')]
  .map((r) => [r.querySelector('.diffs-file__path')!.getAttribute('title'), r.hasAttribute('data-open'), r.querySelector('.diffs-file__show')?.textContent ?? ''])

it('sizes the changes by their core files, and lists the tests, lockfiles and generated files after them, folded', async () => {
  const pane = await changes([file('src/a.test.ts', 6, 2), file('pnpm-lock.yaml', 12, 3), file('src/fix.ts', 3, 1), file('dist/app.js', 2, 2), file('README.md', 1, 0)])
  const stat = pane.find('.pane-header__note .diff-size')!
  expect(stat.textContent).toBe('+4 −1')
  expect(stat.getAttribute('aria-label')).toBe('Core changes: +4 −1 · Excluded: 1 test file (+6 −2), 1 lockfile (+12 −3), 1 generated file (+2 −2)')
  expect(rows()).toEqual([
    ['src/fix.ts', true, ''], ['README.md', true, ''],
    ['src/a.test.ts', false, 'Test · Show diff'], ['pnpm-lock.yaml', false, 'Lockfile · Show diff'], ['dist/app.js', false, 'Generated · Show diff'],
  ])
})

it("says how much when there's nothing but tests and lockfiles, rather than +0 −0", async () => {
  const pane = await changes([file('test/a.ts', 5, 1), file('yarn.lock', 9, 9)])
  const stat = pane.find('.pane-header__note .diff-size')!
  expect(stat.textContent).toBe('+14 −10')
  expect(stat.classList.contains('diff-size--secondary')).toBe(true)
  expect(stat.getAttribute('aria-label')).toBe('No core changes, only 1 test file (+5 −1), 1 lockfile (+9 −9)')
})

it('shows a plain +N −N, without a breakdown, when every file is the change itself', async () => {
  const pane = await changes([file('src/a.ts', 2, 1), file('src/b.ts', 1, 0)])
  const stat = pane.find('.pane-header__note .diff-size')!
  expect(stat.textContent).toBe('+3 −1')
  expect(stat.hasAttribute('aria-label')).toBe(false)
  expect(rows().map(([, open]) => open)).toEqual([true, true])
})

it("says a project's branch on its page, ahead and behind the one it tracks, from the first of its machines that's connected", async () => {
  const asked: unknown[] = []
  const machine = fakeMachine({ extensions: ['git'], methods: { [BRANCH]: (params) => { asked.push(params); return { branch: 'main', upstream: 'origin/main', ahead: 3, behind: 0 } } } })
  ui = await mountUi({ extensions: [git], machines: [machine] })
  const project = { id: 'acme', name: 'Acme', settings: {}, createdAt: 1, updatedAt: 1, paths: ['/acme'] }
  const facts = await ui.render({ slot: 'project.facts', props: { project } })
  await ui.until(() => Boolean(facts.find('.project-fact')), 'the branch')
  expect(facts.find('.project-fact')?.textContent).toBe('main↑3 ↓0')
  expect(asked).toEqual([{ project: 'acme' }])
  await facts.unmount()
})
