// git's UI half in a window: Changes sized by its core files, its tests, lockfiles and generated files counted apart
// (said on hover) and listed after the rest, folded until asked for; docs and config after the source, shown.
// @vitest-environment happy-dom
import { createElement } from 'react'
import { afterEach, expect, it } from 'vitest'
import { defineUiExtension, Diff } from '@superegotools/app/ui'
import { fakeMachine, mountUi, testThread, type TestWindow } from '@superegotools/sdk/testing'
import git from '../src/ui.tsx'
import { CHANGES, DIFF, PATCHES, type ChangedFile, type Changes } from '../src/shared.ts'

let ui: TestWindow | undefined
afterEach(async () => { await ui?.unmount(); ui = undefined })

const file = (path: string, additions: number, deletions: number): ChangedFile => ({ path, change: 'modified', additions, deletions })
const changesOf = (files: ChangedFile[]): Changes => ({
  repo: true, base: 'uncommitted', ref: 'a'.repeat(40), files, untracked: [], bases: [{ base: 'uncommitted' }],
  additions: files.reduce((n, f) => n + f.additions, 0), deletions: files.reduce((n, f) => n + f.deletions, 0),
})

async function changes(files: ChangedFile[], more: { untracked?: string[]; generated?: string[] } = {}) {
  const machine = fakeMachine({ threads: [testThread({ id: 't1' })], extensions: [{ name: 'git', version: '2.6.0' }], methods: {
    [DIFF]: () => ({ ...changesOf(files), ...more }),
    [PATCHES]: (params) => ({ patches: (params as { files: { path: string }[] }).files.map((f) => ({ patch: `@@ -1 +1 @@\n-${f.path}\n+${f.path}!` })) }),
  } })
  ui = await mountUi({ extensions: [git], machines: [machine] })
  const pane = await ui.render({ pane: { kind: CHANGES }, thread: 't1' })
  await ui.until(() => pane.container.querySelectorAll('.diffs-file').length === files.length + (more.untracked?.length ?? 0), 'a row for each file', 20_000)
  return pane
}
const rows = () => [...document.querySelectorAll<HTMLElement>('.diffs-file')]
  .map((r) => [r.querySelector('.diffs-file__path')!.getAttribute('title'), r.hasAttribute('data-open'), r.querySelector('.diffs-file__show')?.textContent ?? ''])

it('sizes the changes by their core files, and lists source first, then docs and config, then the rest, folded', async () => {
  const pane = await changes([file('README.md', 1, 0), file('src/a.test.ts', 6, 2), file('pnpm-lock.yaml', 12, 3), file('src/fix.ts', 3, 1), file('dist/app.js', 2, 2)])
  const stat = pane.find('.pane-header__note .diff-size')!
  expect(stat.textContent).toBe('+4 −1')
  expect(stat.getAttribute('aria-label')).toBe('Core changes: +4 −1 · Excluded: 1 test file (+6 −2), 1 lockfile (+12 −3), 1 generated file (+2 −2)')
  expect(rows()).toEqual([
    ['src/fix.ts', true, ''], ['README.md', true, ''],
    ['src/a.test.ts', false, 'Test · Show diff'], ['pnpm-lock.yaml', false, 'Lockfile · Show diff'], ['dist/app.js', false, 'Generated · Show diff'],
  ])
})

it("lists files git doesn't track yet among the rest, after those it does, counted apart", async () => {
  const pane = await changes([file('README.md', 1, 0), file('src/fix.ts', 3, 1)], { untracked: ['NOTES.md', 'src/api.ts', 'src/new.test.ts', 'src/new.ts'], generated: ['src/api.ts'] })
  expect(rows()).toEqual([
    ['src/fix.ts', true, ''], ['src/new.ts', true, ''], ['README.md', true, ''], ['NOTES.md', true, ''],
    ['src/new.test.ts', false, 'Test · Show diff'], ['src/api.ts', false, 'Generated · Show diff'],
  ])
  // Not counted before they're read: no +0 −0.
  const stats = [...document.querySelectorAll('.diffs-file')].map((r) => r.querySelector('.diffs-file__stat')?.textContent ?? '')
  expect(stats).toEqual(['+3 −1', '', '+1 −0', '', '', ''])
  expect(pane.find('.pane-header__note')!.textContent).toBe('2 files · +4 −1 · 4 untracked')
})

it("lists a unified diff's files in the same order in the kit's Diff", async () => {
  const diff = ['README.md', 'package.json', 'src/fix.ts', 'src/a.test.ts'].map((path) => `diff --git a/${path} b/${path}\n--- a/${path}\n+++ b/${path}\n@@ -1 +1,2 @@\n-old\n+new ${path}\n+more`).join('\n')
  const plan = defineUiExtension({ name: 'plan', setup(superego) { superego.pane('plan', { title: 'Plan', component: () => createElement(Diff, { diff }) }) } })
  ui = await mountUi({ extensions: [plan], machines: [fakeMachine({ threads: [testThread({ id: 't1' })] })] })
  await ui.render({ pane: { kind: 'plan' }, thread: 't1' })
  await ui.until(() => rows().length === 4, 'a row for each file', 20_000)
  expect(rows()).toEqual([['src/fix.ts', true, ''], ['README.md', true, ''], ['package.json', true, ''], ['src/a.test.ts', false, 'Test · Show diff']])
  const drawn = () => [...document.querySelectorAll('diffs-container')].map((d) => d.shadowRoot?.textContent ?? '')
  await ui.until(() => drawn().some((text) => text.includes('new src/fix.ts')), 'the source drawn')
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

