// What a window points at beside a thread for its next message (pane-target.ts): the newest selection in its panes,
// taken off and kept off until it changes, stale once its pane closes or shows another file; the view sent with a
// message; lines selected in a diff by their numbers, as rows of its patch (diffs/selection.ts); and the selection a sent
// message went with, read back from its block (pane-reference.tsx).
import { afterEach, expect, it } from 'vitest'
import type { Pane } from '@superegotools/protocol'
import { composerTarget, dismissTarget, noteEngaged, reportSelection, resetPaneTargets, selectionLabel, viewToSend } from '../src/renderer/pane-target.ts'
import { diffSelection } from '../src/renderer/diffs/selection.ts'
import { paneReference, sentSelection } from '../src/renderer/pane-reference.tsx'

afterEach(() => resetPaneTargets())

const here = { machine: 'm', thread: '1' }
const panes: Pane[] = [{ id: 'e1', kind: 'editor', params: { path: 'src/a.ts' } }, { id: 'd2', kind: 'diff', params: { base: 'branch' } }]

it('holds the newest selection beside a thread, off once taken off until it changes, and stale once it no longer holds', () => {
  expect(composerTarget(here, panes)).toBeUndefined()
  reportSelection(here, 'e1', { path: 'src/a.ts', lines: [3, 4], text: 'a\nb' })
  expect(composerTarget(here, panes)).toEqual({ pane: 'e1', path: 'src/a.ts', lines: [3, 4], text: 'a\nb' })
  // Another window's thread, or another thread: its own.
  expect(composerTarget({ machine: 'm', thread: '2' }, panes)).toBeUndefined()
  // Cleared in another pane: this one stands.
  reportSelection(here, 'd2', undefined)
  expect(composerTarget(here, panes)?.pane).toBe('e1')
  dismissTarget(here)
  expect(composerTarget(here, panes)).toBeUndefined()
  // The same again (drawn again, scrolled): still off. Another: on.
  reportSelection(here, 'e1', { path: 'src/a.ts', lines: [3, 4], text: 'a\nb' })
  expect(composerTarget(here, panes)).toBeUndefined()
  reportSelection(here, 'e1', { path: 'src/a.ts', lines: [3, 5], text: 'a\nb\nc' })
  expect(composerTarget(here, panes)?.lines).toEqual([3, 5])
  // Its pane closed, or showing another file: stale, not gone.
  expect(composerTarget(here, panes.slice(1))?.stale).toBe('its pane is closed')
  expect(composerTarget(here, [{ id: 'e1', kind: 'editor', params: { path: 'src/b.ts' } }])?.stale).toBe('its pane shows another file now')
  reportSelection(here, 'e1', undefined)
  expect(composerTarget(here, panes)).toBeUndefined()
})

it('sends what this window shows: the pane last worked in, those on screen, and the selection unless taken off', () => {
  expect(viewToSend(here, [], [])).toBeUndefined()
  noteEngaged(here, 'd2')
  expect(viewToSend(here, panes, ['d2', 'gone'])).toEqual({ last: 'd2', visible: ['d2'] })
  reportSelection(here, 'd2', { path: 'src/a.ts', lines: [88, 90], side: 'new', text: '+x', stale: 'the diff changed under it' })
  expect(viewToSend(here, panes, [])).toEqual({ last: 'd2', visible: [], selection: { pane: 'd2', path: 'src/a.ts', lines: [88, 90], side: 'new', text: '+x', stale: 'the diff changed under it' } })
  dismissTarget(here)
  expect(viewToSend(here, panes, [])?.selection).toBeUndefined()
  expect(selectionLabel({ path: 'src/deep/a.ts', lines: [88, 90], side: 'new' })).toBe('a.ts:88–90')
  expect(selectionLabel({ path: 'a.ts', lines: [7, 7], side: 'old' })).toBe('a.ts:−7')
})

const patch = [
  '@@ -10,4 +10,5 @@ function f() {',
  ' kept',
  '-gone',
  '+new',
  '+also new',
  ' kept too',
  '@@ -40,2 +41,2 @@',
  '-old end',
  '+new end',
  ' last',
].join('\n')

it('reads lines selected in a diff as the rows of its patch between them, by their numbers on the new side where it has any', () => {
  expect(diffSelection(patch, { start: 11, end: 12, side: 'additions' })).toEqual({ text: '+new\n+also new', lines: [11, 12], side: 'new' })
  expect(diffSelection(patch, { start: 11, end: 11, side: 'deletions' })).toEqual({ text: '-gone', lines: [11, 11], side: 'old' })
  // From a removed line to an added one, in the order shown.
  expect(diffSelection(patch, { start: 10, end: 12, side: 'deletions', endSide: 'additions' })).toEqual({ text: ' kept\n-gone\n+new\n+also new', lines: [10, 12], side: 'new' })
  // Across hunks, their head between.
  expect(diffSelection(patch, { start: 13, end: 41, side: 'additions' })!.text).toBe(' kept too\n@@ -40,2 +41,2 @@\n-old end\n+new end')
  // Lines the patch hasn't (it changed since): none.
  expect(diffSelection(patch, { start: 99, end: 100, side: 'additions' })).toBeUndefined()
})

it('reads back the selection a sent message went with, and leaves out its panes block', () => {
  const blocks = [
    { type: 'text', text: 'why this?' },
    { type: 'text', text: '<panes_open>\nOpen beside…\ne1 editor src/a.ts\n</panes_open>' },
    { type: 'text', text: '<selection pane=d2 kind=diff path="src/a b.ts" lines=88-90 side=new stale>\nThe user…\n```diff\n+x\n```\n</selection>' },
  ]
  expect(paneReference.read(blocks, {})).toEqual({ items: [{ path: 'src/a b.ts', lines: [88, 90], side: 'new', stale: true }], blocks: [1, 2] })
  expect(sentSelection('<selection pane=e1 kind=editor path=a.ts lines=2-2>\n…\n</selection>')).toEqual({ path: 'a.ts', lines: [2, 2], stale: false })
  expect(paneReference.read([{ type: 'text', text: 'just words' }], {})).toBeUndefined()
})
