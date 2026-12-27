// What a window points at beside a thread for its next message (pane-target.ts): the newest selection in its panes,
// taken off and kept off until it changes, stale once its pane closes or shows another file; the view sent with a
// message; lines selected in a diff by their numbers, as rows of its patch (diffs/selection.ts); and the selection a sent
// message went with, read back from its block (pane-reference.tsx).
import { afterEach, expect, it } from 'vitest'
import type { Pane } from '@superegotools/protocol'
import { composerTarget, dismissSent, dismissTarget, noteEngaged, reportSelection, resetPaneTargets, restoreTarget, selectionLabel, selectionsNow, viewToSend } from '../src/renderer/pane-target.ts'
import { diffSelection } from '../src/renderer/diffs/selection.ts'
import { givenBackSelection, paneReference, sentSelection } from '../src/renderer/pane-reference.tsx'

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
  dismissTarget(here, panes)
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
  expect(viewToSend(here, [], [])).toEqual({ visible: [] })
  noteEngaged(here, 'd2')
  expect(viewToSend(here, panes, ['d2', 'gone'])).toEqual({ last: 'd2', visible: ['d2'] })
  reportSelection(here, 'd2', { path: 'src/a.ts', lines: [88, 90], side: 'new', text: '+x', stale: 'the diff changed under it' })
  expect(viewToSend(here, panes, [])).toEqual({ last: 'd2', visible: [], selection: { pane: 'd2', path: 'src/a.ts', lines: [88, 90], side: 'new', text: '+x', stale: 'the diff changed under it' } })
  dismissTarget(here, panes)
  expect(viewToSend(here, panes, [])?.selection).toBeUndefined()
  expect(selectionLabel({ path: 'src/deep/a.ts', lines: [88, 90], side: 'new' })).toBe('a.ts:88–90')
  expect(selectionLabel({ path: 'a.ts', lines: [7, 7], side: 'old' })).toBe('a.ts:−7')
})

it('keeps each pane\'s selection: the newest that holds is the target, another taking its place once it goes stale or is taken off', () => {
  reportSelection(here, 'd2', { path: 'src/a.ts', lines: [12, 13], side: 'new', text: '+x\n+y' })
  reportSelection(here, 'e1', { path: 'src/a.ts', lines: [7, 8], text: 'a\nb' })
  expect(composerTarget(here, panes)?.pane).toBe('e1')
  // The editor closed: the diff's, still selected there, rather than lines no pane shows.
  const closed = panes.slice(1)
  expect(composerTarget(here, closed)).toEqual({ pane: 'd2', path: 'src/a.ts', lines: [12, 13], side: 'new', text: '+x\n+y' })
  // Taken off: the stale one, as nothing else holds; taken off too, none.
  dismissTarget(here, closed)
  expect(composerTarget(here, closed)).toMatchObject({ pane: 'e1', stale: 'its pane is closed' })
  dismissTarget(here, closed)
  expect(composerTarget(here, closed)).toBeUndefined()
})

it('takes off what a message went with and every selection before it, not one made while it was sending', () => {
  reportSelection(here, 'd2', { path: 'src/a.ts', lines: [12, 13], side: 'new', text: '+x' })
  reportSelection(here, 'e1', { path: 'src/a.ts', lines: [7, 8], text: 'a\nb' })
  const upTo = selectionsNow()
  reportSelection(here, 'e1', { path: 'src/a.ts', lines: [9, 9], text: 'c' })
  dismissSent(here, upTo)
  expect(composerTarget(here, panes)?.lines).toEqual([9, 9])
  dismissSent(here, selectionsNow())
  // Neither the diff's older one comes back.
  expect(composerTarget(here, panes)).toBeUndefined()
  // Longer than goes with a message: cut, and said so.
  reportSelection(here, 'e1', { path: 'src/a.ts', lines: [1, 900], text: 'x'.repeat(5000) })
  expect(composerTarget(here, panes)).toMatchObject({ cut: true, text: 'x'.repeat(4000) })
})

it('brings back the selection a message given back went with, as the target again', () => {
  const thread = { cwd: '/work', panes: [{ id: 'e1', kind: 'editor', params: { path: '/work/src/a.ts' } }] }
  const content = [
    { type: 'text', text: 'why this?' },
    { type: 'text', text: '<panes_open>\n…\n</panes_open>' },
    { type: 'text', text: '<selection pane=e1 kind=editor path=src/a.ts lines=3-4 stale>\nThe user…\n````\na ```\nb\n````\nStale: its pane is closed.\n</selection>' },
  ]
  const selection = givenBackSelection(content, thread)
  expect(selection).toEqual({ pane: 'e1', path: '/work/src/a.ts', lines: [3, 4], text: 'a ```\nb' })
  reportSelection(here, 'e1', { path: '/work/src/a.ts', lines: [3, 4], text: 'a ```\nb' })
  dismissSent(here, selectionsNow())
  restoreTarget(here, selection!)
  expect(composerTarget(here, thread.panes)).toEqual(selection)
  // A diff's path as it was; an editor's closed since, from the thread's folder; the words alone, nothing.
  expect(givenBackSelection([content[0]!, { type: 'text', text: '<selection pane=d2 kind=diff path=src/a.ts lines=2-2 side=new>\n…\n```diff\n+x\n```\nCut short at 4000 characters.\n</selection>' }], thread))
    .toEqual({ pane: 'd2', path: 'src/a.ts', lines: [2, 2], side: 'new', text: '+x', cut: true })
  expect(givenBackSelection([content[0]!, content[2]!], { cwd: '/work', panes: [] })?.path).toBe('/work/src/a.ts')
  expect(givenBackSelection('why this?', thread)).toBeUndefined()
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
  // Words that look like a block are still the words.
  expect(paneReference.read([blocks[1]!], {})).toBeUndefined()
})
