// @vitest-environment happy-dom
// The composer's target, in the window drawn whole over a real daemon: lines selected in an editor beside the thread
// show as a chip in the composer, go with the message sent (pinned in what the agent is given, the chip under it) and
// come off the composer; a selection whose pane closed says it's stale; one taken off goes with nothing. Selecting wakes
// nothing: no call to the machine until the message is sent. An editor's selection stays the user's through the agent's
// edit: stale where it moved, never a new target.
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import type { Pane } from '@superegotools/protocol'
import { EditorView } from '@codemirror/view'
import { fakeMachine, mountUi, testDaemon, testThread, type TestDaemon, type TestMachine, type TestWindow } from '../../sdk/src/testing.ts'
import { composerTarget, dismissTarget, reportSelection, resetPaneTargets } from '../src/renderer/pane-target.ts'

const $ = (selector: string) => document.querySelector<HTMLElement>(selector)

let daemon: TestDaemon
let ui: TestWindow | undefined
beforeEach(async () => { daemon = await testDaemon({ model: 'echo' }) })
afterEach(async () => { await ui?.unmount(); ui = undefined; await daemon.close(); resetPaneTargets() })

it('sends the lines selected beside the thread with the message, as a chip to take off, stale once their pane closes', async () => {
  const thread = await daemon.thread('hello', { title: 'Here' })
  mkdirSync(thread.cwd, { recursive: true })
  writeFileSync(join(thread.cwd, 'a.ts'), 'export const a = 1\nexport const b = 2\n')
  const editor = await daemon.call<Pane>('pane.open', { thread: thread.id, kind: 'editor', params: { path: 'a.ts' } })
  ui = await mountUi({ window: true, machines: [daemon], select: { thread: thread.id } })
  await ui.until(() => $('.thread__title')?.textContent === thread.title, 'the thread shown')
  const machine = ui.machines[0]!.id
  const here = { machine, thread: thread.id }

  const calls = ui.calls.length
  reportSelection(here, editor.id, { path: 'a.ts', lines: [2, 2], text: 'export const b = 2' })
  await ui.until(() => $('.composer-target')?.textContent?.includes('a.ts:2') ?? false, 'the chip')
  expect(ui.calls.slice(calls).filter((c) => c.method === 'action.run')).toEqual([])

  await ui.type('.composer textarea', 'why this?')
  await ui.key('enter')
  await ui.until(() => !$('.composer-target'), 'the chip off the composer')
  const sent = ui.calls.find((c) => c.method === 'action.run' && c.params.id === 'thread.send')
  expect((sent?.params.params as { view?: unknown }).view).toEqual({ visible: expect.any(Array), selection: { pane: editor.id, path: 'a.ts', lines: [2, 2], text: 'export const b = 2' } })
  await daemon.idle(thread.id)
  const told = await daemon.transcript(thread.id)
  expect(told).toContain(`<selection pane=${editor.id} kind=editor path=a.ts lines=2-2>`)
  expect(told).toContain('export const b = 2')
  await ui.until(() => [...document.querySelectorAll('.msg .attachment--chip')].some((c) => c.textContent?.includes('a.ts:2')), 'the chip under the message')

  // Another selection; its pane closed: still there, stale. Taken off: gone.
  reportSelection(here, editor.id, { path: 'a.ts', lines: [1, 1], text: 'export const a = 1' })
  await ui.until(() => $('.composer-target')?.textContent?.includes('a.ts:1') ?? false, 'the next chip')
  await daemon.call('pane.close', { thread: thread.id, pane: editor.id })
  await ui.until(() => Boolean($('.composer-target.is-stale')), 'the chip stale')
  expect($('.composer-target')?.textContent).toContain('Stale')
  $('.composer-target .attachment__remove')!.click()
  await ui.until(() => !$('.composer-target'), 'the chip taken off')
  await ui.type('.composer textarea', 'and now?')
  await ui.key('enter')
  await ui.until(() => ui!.calls.filter((c) => c.method === 'action.run' && c.params.id === 'thread.send').length === 2, 'sent again')
  const again = ui.calls.filter((c) => c.method === 'action.run' && c.params.id === 'thread.send')[1]
  expect((again?.params.params as { view?: { selection?: unknown } }).view?.selection).toBeUndefined()
})


it("keeps what the user selected in an editor through the agent's edit: stale where it moved, not a new target", async () => {
  let tell: ((method: string, params: unknown) => void) | undefined
  const base = fakeMachine({
    threads: [testThread({ id: 't1', title: 'one', cwd: '/work', panes: [{ id: 'e1', kind: 'editor', params: { path: 'a.ts' } }] })],
    methods: {
      'file.read': () => ({ content: 'one\ntwo\nthree\n' }),
      'file.watch': () => ({ sub: 'w1', content: 'one\ntwo\nthree\n' }),
      'pane.focus': () => null,
      'thread.watch': () => new Promise(() => {}),
    },
  })
  const machine: TestMachine = { ...base, listen(listener) { tell = listener; return base.listen(listener) } }
  ui = await mountUi({ window: true, machines: [machine], select: { thread: 't1' } })
  await ui.until(() => Boolean($('[data-column="e1"] .cm-content')?.textContent?.includes('three')), 'the file in its pane')
  const here = { machine: ui.machines[0]!.id, thread: 't1' }
  const panes: Pane[] = [{ id: 'e1', kind: 'editor', params: { path: 'a.ts' } }]
  const view = EditorView.findFromDOM($('[data-column="e1"] .cm-editor')!)!
  const select = async (from: number, to: number) => { view.dispatch({ selection: { anchor: from, head: to }, userEvent: 'select' }); await ui!.settle() }

  // Selected, then edited below it from outside: the same lines, the same target.
  await select(4, 7)
  expect(composerTarget(here, panes)).toEqual({ pane: 'e1', path: 'a.ts', lines: [2, 2], text: 'two' })
  tell!('file.changed', { sub: 'w1', content: 'one\ntwo\nthree\nfour\n' })
  await ui.until(() => view.state.doc.toString().includes('four'), 'the edit below')
  expect(composerTarget(here, panes)).toEqual({ pane: 'e1', path: 'a.ts', lines: [2, 2], text: 'two' })
  // Sent (taken off), then edited above it: still off, not back as a new one.
  dismissTarget(here, panes)
  tell!('file.changed', { sub: 'w1', content: 'zero\none\ntwo\nthree\nfour\n' })
  await ui.until(() => view.state.doc.toString().startsWith('zero'), 'the edit above')
  expect(composerTarget(here, panes)).toBeUndefined()
  // Selected again, then edited above: what they selected, stale.
  await select(9, 12)
  expect(composerTarget(here, panes)?.lines).toEqual([3, 3])
  tell!('file.changed', { sub: 'w1', content: 'minus\nzero\none\ntwo\nthree\nfour\n' })
  await ui.until(() => view.state.doc.toString().startsWith('minus'), 'another edit above')
  expect(composerTarget(here, panes)).toEqual({ pane: 'e1', path: 'a.ts', lines: [3, 3], text: 'two', stale: 'the file was edited under it' })
})
