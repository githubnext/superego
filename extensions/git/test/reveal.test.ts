// @vitest-environment happy-dom
// git's Changes pane read and revealed in (the kit's diffs, pane-acts.tsx): a read lists its files and the hunks of
// those loaded; a reveal of a hunk fetches its file's patch, marks it (not the composer's target) and says what the
// agent showed; a hunk past the last, a file not in the diff and a stale rev are refused, saying why.
import { afterEach, expect, it } from 'vitest'
import { fakeMachine, mountUi, testThread, type TestMachine, type TestWindow } from '@superegotools/sdk/testing'
import type { PaneActAnswer } from '@superegotools/protocol'
import git from '../src/ui.tsx'
import { CHANGES, DIFF, PATCHES, type Changes } from '../src/shared.ts'

let ui: TestWindow | undefined
afterEach(async () => { await ui?.unmount(); ui = undefined })

const changes: Changes = {
  repo: true, base: 'uncommitted', ref: 'a'.repeat(40), untracked: [], bases: [{ base: 'uncommitted' }], additions: 3, deletions: 2,
  files: [{ path: 'src/parse.ts', change: 'modified', additions: 2, deletions: 1 }, { path: 'src/view.tsx', change: 'modified', additions: 1, deletions: 1 }],
}
const PATCH: Record<string, string> = {
  'src/parse.ts': '@@ -1,2 +1,3 @@\n a\n+b\n c\n@@ -10,2 +11,2 @@ function f() {\n x\n-y\n+Y',
  'src/view.tsx': '@@ -1 +1 @@\n-v\n+V',
}

it('reads its files and hunks, and reveals a hunk, marked, refusing what it must', async () => {
  let tell: ((method: string, params: unknown) => void) | undefined
  const base = fakeMachine({
    threads: [testThread({ id: 't1', title: 'Changes', panes: [{ id: 'd1', kind: CHANGES }] })], extensions: [{ name: 'git', version: '2.4.0' }],
    methods: {
      [DIFF]: () => changes, 'pane.answer': () => ({ taken: true }), 'pane.focus': () => null, 'thread.watch': () => new Promise(() => {}),
      [PATCHES]: (asked) => ({ patches: (asked as { files: { path: string }[] }).files.map((f) => ({ patch: PATCH[f.path] })) }),
    },
  })
  const machine: TestMachine = { ...base, listen(listener) { tell = listener; return base.listen(listener) } }
  ui = await mountUi({ window: true, extensions: [git], machines: [machine], select: { thread: 't1' } })
  // The pane's body (drawn into its column's slot).
  const in1 = (selector: string) => document.querySelector(`.git-changes ${selector}`) ?? document.querySelector(selector)
  await ui.until(() => document.querySelectorAll('.git-changes .diffs-file').length === 2, 'the files listed')
  let n = 0
  const ask = async (act: string, args?: object, rev?: string): Promise<PaneActAnswer> => {
    const request = `r${++n}`
    tell!('pane.act', { request, thread: 't1', pane: 'd1', act, by: 'agent', ...(args ? { args } : {}), ...(rev ? { rev } : {}) })
    await ui!.until(() => base.calls.some((c) => c.method === 'action.run' && c.params.id === 'pane.answer' && c.params.params.request === request), `the answer to ${act}`)
    return base.calls.find((c) => c.method === 'action.run' && c.params.id === 'pane.answer' && c.params.params.request === request)!.params.params.answer
  }

  const shown = await ask('reveal', { path: 'src/parse.ts', hunk: 2 })
  expect(shown).toMatchObject({ ok: true, text: 'Showing src/parse.ts hunk 2 (@@ -10,2 +11,2 @@) in pane d1, marked; the keyboard stays where it was.' })
  await ui.until(() => in1('.pane-moved')?.textContent?.includes('Shown by the agent: src/parse.ts hunk 2') ?? false, 'the note')
  // Marked as the list's selection, not told: nothing for the composer.
  expect(base.calls.filter((c) => c.method === 'action.run' && c.params.id === 'thread.send')).toEqual([])

  const read = await ask('read')
  expect(read.ok && read.text).toContain('- src/parse.ts +2 −1 (modified)\n    1: @@ -1,2 +1,3 @@\n    2: @@ -10,2 +11,2 @@ function f() {')
  const rev = read.ok ? read.rev : undefined
  expect(await ask('reveal', { path: 'src/parse.ts', hunk: 1 }, rev)).toMatchObject({ ok: true })
  expect(await ask('reveal', { path: 'src/parse.ts', hunk: 5 })).toMatchObject({ ok: false, refused: 'invalid', message: "src/parse.ts has 2 hunks in this diff: there's no hunk 5." })
  expect(await ask('reveal', { path: 'src/nope.ts', hunk: 1 })).toMatchObject({ ok: false, refused: 'invalid', message: "src/nope.ts isn't among the 2 files of this diff." })
  expect(await ask('reveal', { path: 'src/view.tsx', line: 1 }, 'old')).toMatchObject({ ok: false, refused: 'stale' })
  await ui.until(() => in1('.pane-moved.is-error') !== null, 'the refusal said in the pane')
})
