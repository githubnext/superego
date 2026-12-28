// @vitest-environment happy-dom
// Reading and acting in panes, in the window (pane-acts.tsx): a machine asks for a read or a reveal in an editor pane
// (`pane.act`), and the pane answers it (`pane.answer`): what's on screen and its rev; lines shown and marked, with a
// note of what the agent showed (Back, ×), the keyboard and the composer's target left as they were; refused, and said,
// for a stale rev, unsaved edits, the user working in it; another file shown in the same pane, not a new one. A pane
// not drawn here says nothing. The user's Go to line goes through the same reveal. And the diff's places and reads
// (diffs/reveal.ts).
import { afterEach, expect, it } from 'vitest'
import { revOf, type PaneActAnswer, type ThreadInfo } from '@superegotools/protocol'
import { EditorView } from '@codemirror/view'
import { fakeMachine, mountUi, testThread, type TestMachine, type TestWindow } from '../../sdk/src/testing.ts'
import { composerTarget, resetPaneTargets } from '../src/renderer/pane-target.ts'
import { resetPaneActs, runPaneAct } from '../src/renderer/pane-acts.tsx'
import { diffRead, diffRev, hunksOf, placeIn, stepFrom } from '../src/renderer/diffs/reveal.ts'

const $ = (selector: string) => document.querySelector<HTMLElement>(selector)

let ui: TestWindow | undefined
afterEach(async () => { await ui?.unmount(); ui = undefined; resetPaneTargets(); resetPaneActs() })

const FILE = Array.from({ length: 40 }, (_, i) => `line ${i + 1}`).join('\n') + '\n'

it('answers a read and a reveal in an editor pane, marked without taking the keyboard, and refuses what it must', async () => {
  let tell: ((method: string, params: unknown) => void) | undefined
  let threads: ThreadInfo[] = [testThread({ id: 't1', title: 'one', cwd: '/work', panes: [{ id: 'e1', kind: 'editor', params: { path: 'a.ts' } }] })]
  const updates: unknown[] = []
  const base = fakeMachine({
    threads,
    methods: {
      'file.read': ({ path }: { path: string }) => ({ content: path === 'a.ts' ? FILE : 'other\nfile\n' }),
      'file.watch': ({ path }: { path: string }) => ({ sub: `w-${path}`, content: path === 'a.ts' ? FILE : 'other\nfile\n' }),
      'pane.focus': () => null,
      'pane.answer': () => ({ taken: true }),
      'pane.update': (params: { pane: string; params: { path: string } }) => {
        updates.push(params)
        threads = [testThread({ ...threads[0]!, panes: [{ id: 'e1', kind: 'editor', params: params.params, by: 'agent' }] })]
        base.setThreads(threads)
        return null
      },
      'thread.watch': () => new Promise(() => {}),
    },
  })
  const machine: TestMachine = { ...base, listen(listener) { tell = listener; return base.listen(listener) } }
  ui = await mountUi({ window: true, machines: [machine], select: { thread: 't1' } })
  await ui.until(() => Boolean($('[data-column="e1"] .cm-content')?.textContent?.includes('line 12')), 'the file in its pane')
  const id = ui.machines[0]!.id
  let n = 0
  const ask = async (act: string, args?: object, rev?: string): Promise<PaneActAnswer> => {
    const request = `r${++n}`
    tell!('pane.act', { request, thread: 't1', pane: 'e1', act, by: 'agent', ...(args ? { args } : {}), ...(rev ? { rev } : {}) })
    await ui!.until(() => base.calls.some((c) => c.method === 'action.run' && c.params.id === 'pane.answer' && c.params.params.request === request), `the answer to ${act}`)
    return base.calls.find((c) => c.method === 'action.run' && c.params.id === 'pane.answer' && c.params.params.request === request)!.params.params.answer
  }

  const read = await ask('read')
  expect(read).toMatchObject({ ok: true, rev: revOf(FILE) })
  expect(read.ok && read.text).toMatch(/^Pane e1 \(editor\): a\.ts, 41 lines\.\nOn screen: lines \d+–\d+\.\nNo unsaved edits/)

  // Revealed: marked, a note with Back; the keyboard where it was, and nothing selected for the composer.
  const focused = document.activeElement
  const shown = await ask('reveal', { line: 30, to: 32 }, revOf(FILE))
  expect(shown).toMatchObject({ ok: true, text: 'Showing a.ts lines 30–32 in pane e1, marked; the keyboard stays where it was.' })
  await ui.until(() => document.querySelectorAll('[data-column="e1"] .cm-revealed').length === 3, 'the lines marked')
  expect($('[data-column="e1"] .pane-moved')?.textContent).toContain('Shown by the agent: a.ts lines 30–32')
  expect(document.activeElement).toBe(focused)
  expect(composerTarget({ machine: id, thread: 't1' }, threads[0]!.panes)).toBeUndefined()
  // A click in it is the user's: the mark and the note go.
  $('[data-column="e1"] .file-editor__main')!.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))
  await ui.until(() => !$('[data-column="e1"] .pane-moved') && !$('[data-column="e1"] .cm-revealed'), 'left to the user')

  // The user's Go to line… (⌘⌥G) goes through the same reveal: marked, no note of the agent's.
  await runPaneAct({ machine: id, thread: 't1', pane: 'e1' }, 'goToLine', {}, { by: 'user' })
  await ui.until(() => Boolean($('[data-column="e1"] .file-editor__goto input')), 'the field')
  await ui.type('[data-column="e1"] .file-editor__goto input', '5-6')
  await ui.key('enter')
  await ui.until(() => document.querySelectorAll('[data-column="e1"] .cm-revealed').length === 2 && !$('.file-editor__goto'), 'lines 5–6 marked')
  expect($('[data-column="e1"] .pane-moved')).toBeNull()
  $('[data-column="e1"] .file-editor__main')!.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))

  // Stale, past the end: refused, nothing moved.
  expect(await ask('reveal', { line: 2 }, 'old')).toMatchObject({ ok: false, refused: 'stale' })
  expect(await ask('reveal', { line: 99 })).toMatchObject({ ok: false, refused: 'invalid', message: 'a.ts has 41 lines: there\'s no line 99.' })
  // The user's keyboard in it: theirs, refused.
  const view = EditorView.findFromDOM($('[data-column="e1"] .cm-editor')!)!
  view.focus()
  expect($('[data-column="e1"]')!.contains(document.activeElement)).toBe(true)
  expect(await ask('reveal', { line: 3 })).toMatchObject({ ok: false, refused: 'busy' })
  ;(document.activeElement as HTMLElement | null)?.blur()
  // Their edits not saved: refused, said in the pane too; another file isn't shown over them either.
  view.dispatch({ changes: { from: 0, insert: 'typed ' }, userEvent: 'input' })
  expect(await ask('reveal', { line: 3 })).toMatchObject({ ok: false, refused: 'dirty' })
  await ui.until(() => $('[data-column="e1"] .pane-moved.is-error')?.textContent?.includes('not saved yet') ?? false, 'the refusal in the pane')
  expect(await ask('reveal', { line: 1, path: 'b.ts' })).toMatchObject({ ok: false, refused: 'dirty' })
  expect(updates).toEqual([])
})

it('shows another file in the same pane, at its lines, as the agent asked', async () => {
  let tell: ((method: string, params: unknown) => void) | undefined
  const updates: unknown[] = []
  const machine0 = fakeMachine({
    threads: [testThread({ id: 't1', title: 'one', cwd: '/work', panes: [{ id: 'e1', kind: 'editor', params: { path: 'a.ts' } }] })],
    methods: {
      'file.read': ({ path }: { path: string }) => ({ content: path === 'a.ts' ? FILE : FILE.replaceAll('line', 'test') }),
      'file.watch': ({ path }: { path: string }) => ({ sub: `w-${path}`, content: path === 'a.ts' ? FILE : FILE.replaceAll('line', 'test') }),
      'pane.focus': () => null,
      'pane.answer': () => ({ taken: true }),
      'pane.update': (params: { pane: string; params: { path: string }; by?: string }) => {
        updates.push(params)
        machine0.setThreads([testThread({ id: 't1', title: 'one', cwd: '/work', panes: [{ id: 'e1', kind: 'editor', params: params.params, ...(params.by ? { by: 'agent' as const } : {}) }] })])
        return null
      },
      'thread.watch': () => new Promise(() => {}),
    },
  })
  const machine: TestMachine = { ...machine0, listen(listener) { tell = listener; return machine0.listen(listener) } }
  ui = await mountUi({ window: true, machines: [machine], select: { thread: 't1' } })
  await ui.until(() => Boolean($('[data-column="e1"] .cm-content')?.textContent?.includes('line 12')), 'the file in its pane')
  tell!('pane.act', { request: 'q1', thread: 't1', pane: 'e1', act: 'reveal', args: { path: 'test/a.test.ts', line: 10, to: 11 }, by: 'agent' })
  await ui.until(() => machine0.calls.some((c) => c.method === 'action.run' && c.params.id === 'pane.answer'), 'the answer')
  const answer = machine0.calls.find((c) => c.method === 'action.run' && c.params.id === 'pane.answer')!.params.params.answer as PaneActAnswer
  expect(answer).toMatchObject({ ok: true, text: 'Showing test/a.test.ts lines 10–11 in pane e1, marked; the keyboard stays where it was.' })
  expect(updates).toEqual([{ thread: 't1', pane: 'e1', params: { path: 'test/a.test.ts' }, by: 'agent' }])
  // One pane still, showing the test, its lines marked.
  expect(document.querySelectorAll('.app__main [data-column]:not([data-column="thread"])').length).toBe(1)
  await ui.until(() => document.querySelectorAll('[data-column="e1"] .cm-revealed').length === 2, 'the lines marked')
  // A pane drawn here answers; one that isn't says nothing.
  expect(await runPaneAct({ machine: ui.machines[0]!.id, thread: 't1', pane: 'nope' }, 'read', {}, { by: 'agent' })).toBeUndefined()
})

const PATCH = '@@ -1,3 +1,4 @@\n a\n-b\n+B\n+C\n c\n@@ -10,2 +11,2 @@ function f() {\n x\n-y\n+Y'

it("finds a place in a diff's hunks, says why not, steps from change to change, and reads its files", () => {
  expect(hunksOf(PATCH).map((h) => [h.old, h.new])).toEqual([[[1, 3], [1, 4]], [[10, 2], [11, 2]]])
  expect(placeIn(PATCH, { path: 'a.ts', hunk: 2 })).toEqual({ range: { start: 11, end: 12, side: 'additions' }, said: 'hunk 2 (@@ -10,2 +11,2 @@)' })
  expect(placeIn(PATCH, { path: 'a.ts', line: 2, to: 3 })).toEqual({ range: { start: 2, end: 3, side: 'additions' }, said: 'lines 2–3' })
  expect(placeIn(PATCH, { path: 'a.ts', line: 2, side: 'old' })).toEqual({ range: { start: 2, end: 2, side: 'deletions' }, said: 'old line 2' })
  expect(placeIn(PATCH, { path: 'a.ts', hunk: 3 })).toEqual({ problem: "a.ts has 2 hunks in this diff: there's no hunk 3." })
  expect(placeIn(PATCH, { path: 'a.ts', line: 40 })).toEqual({ problem: expect.stringContaining("New line 40 isn't in a.ts's hunks here") })
  const files = [{ path: 'a.ts', change: 'modified' as const, additions: 3, deletions: 2 }, { path: 'b.ts', change: 'added' as const, additions: 1, deletions: 0 }]
  const hunks = (i: number) => i === 0 ? 2 : undefined
  expect(stepFrom(files, hunks, undefined, 1)).toEqual({ path: 'a.ts', hunk: 1 })
  expect(stepFrom(files, hunks, { path: 'a.ts', hunk: 1 }, 1)).toEqual({ path: 'a.ts', hunk: 2 })
  expect(stepFrom(files, hunks, { path: 'a.ts', hunk: 2 }, 1)).toEqual({ path: 'b.ts', hunk: 1 })
  expect(stepFrom(files, hunks, { path: 'b.ts', hunk: 1 }, -1)).toEqual({ path: 'a.ts', hunk: 'last' })
  expect(stepFrom(files, hunks, { path: 'b.ts' }, 1)).toBeUndefined()
  // Its rev: the same counts with a hunk moved is another version, and so is more of it loaded.
  const moved = PATCH.replace('@@ -10,2 +11,2 @@', '@@ -20,2 +21,2 @@')
  expect(diffRev(files, (i) => i === 0 ? PATCH : undefined)).toBe(diffRev(files, (i) => i === 0 ? PATCH : undefined))
  expect(diffRev(files, (i) => i === 0 ? moved : undefined)).not.toBe(diffRev(files, (i) => i === 0 ? PATCH : undefined))
  expect(diffRev(files, () => undefined)).not.toBe(diffRev(files, (i) => i === 0 ? PATCH : undefined))
  const read = diffRead({ pane: 'd1', files, stateOf: (i) => i === 0 ? { version: 1, patch: { patch: PATCH } } : { version: 0 }, folded: (i) => i === 1 ? 'test' : undefined, onScreen: ['a.ts'] })
  expect(read).toBe([
    'Pane d1 (diff): 2 files changed. On screen: a.ts.',
    'Files (path, lines added and removed; the hunks of those loaded, numbered for reveal { path, hunk }):',
    '- a.ts +3 −2 (modified)',
    '    1: @@ -1,3 +1,4 @@',
    '    2: @@ -10,2 +11,2 @@ function f() {',
    '- b.ts +1 −0 (added, folded: test): hunks not loaded (reveal { path } loads them)',
  ].join('\n'))
  // Files the list didn't count: by their patches, once those are here, or what's said of one with none.
  const uncounted = ['new.ts', 'later.ts', 'logo.png'].map((path) => ({ path, change: 'added' as const, additions: 0, deletions: 0, uncounted: true }))
  const patches = [{ patch: '@@ -0,0 +1,1 @@\n+secret', additions: 1 }, undefined, { note: 'Binary file' }]
  expect(diffRead({ pane: 'd1', files: uncounted, stateOf: (i) => ({ version: 1, ...(patches[i] ? { patch: patches[i] } : {}) }), folded: () => undefined, onScreen: [] }).split('\n').slice(2)).toEqual([
    '- new.ts +1 −0 (added)', '    1: @@ -0,0 +1,1 @@', '- later.ts (added): hunks not loaded (reveal { path } loads them)', '- logo.png (added): Binary file',
  ])
})
