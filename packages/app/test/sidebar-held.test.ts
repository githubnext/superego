// Holding threads in the sidebar (sidebar/held.ts) and acting on them together (bundle.tsx): ⌘-click adds or drops one
// (the thread shown held with the first), ⇧-click the rows between, in the sidebar's order across projects, the one
// clicked on top; one left is shown instead; letting go shows the top one where the thread shown wasn't held. The
// actions run thread by thread on each one's machine and say which failed (Snooze all's: window-bundle.test.ts).
import { describe, expect, it } from 'vitest'
import type { MachineEntry } from '../src/shared/bridge.ts'
import { heldAt, holdClick, letGo } from '../src/renderer/sidebar/held.ts'
import { archiveAll, focusAll, type Bundled } from '../src/renderer/bundle.tsx'
import { testThread } from '../../sdk/src/testing.ts'

// Two projects, in the sidebar's order: Site's threads, then Tuna's (one on workbox).
const ORDER = ['local/site-lead', 'local/a', 'local/b', 'local/c', 'local/tuna-lead', 'workbox/d']

describe('holding', () => {
  it('adds the thread shown with the first ⌘-click, then adds and drops', () => {
    let { hold, landed } = holdClick({ held: [] }, 'local/b', { shown: 'local/a', order: ORDER })
    expect(hold.held).toEqual(['local/a', 'local/b'])
    expect(landed).toBe('local/b')
    ;({ hold, landed } = holdClick(hold, 'workbox/d', { shown: 'local/a', order: ORDER }))
    expect(hold.held).toEqual(['local/a', 'local/b', 'workbox/d'])
    // Dropped: no landing.
    const dropped = holdClick(hold, 'local/b', { shown: 'local/a', order: ORDER })
    expect(dropped.hold.held).toEqual(['local/a', 'workbox/d'])
    expect(dropped.landed).toBeUndefined()
  })

  it('shows the one left when all but one are dropped', () => {
    const { hold } = holdClick({ held: [] }, 'local/b', { shown: 'local/a', order: ORDER })
    const left = holdClick(hold, 'local/a', { shown: 'local/a', order: ORDER })
    expect(left.hold.held).toEqual([])
    expect(left.show).toBe('local/b')
    // ⌘-click on the thread shown, holding nothing: nothing.
    expect(holdClick({ held: [] }, 'local/a', { shown: 'local/a', order: ORDER })).toEqual({ hold: { held: [] } })
  })

  it('holds a range in the sidebar’s order, across projects, the row clicked on top', () => {
    const down = holdClick({ held: [] }, 'local/tuna-lead', { shown: 'local/b', order: ORDER, range: true })
    expect(down.hold.held).toEqual(['local/b', 'local/c', 'local/tuna-lead'])
    expect(down.landed).toBe('local/tuna-lead')
    // Up from the last ⌘-clicked: that one last but one, the clicked one on top.
    const { hold } = holdClick({ held: [] }, 'workbox/d', { shown: 'local/site-lead', order: ORDER })
    const up = holdClick(hold, 'local/b', { shown: 'local/site-lead', order: ORDER, range: true })
    expect(up.hold.held).toEqual(['local/site-lead', 'workbox/d', 'local/tuna-lead', 'local/c', 'local/b'])
    // A thread listed twice (pinned, and under its project) counts once.
    expect(holdClick({ held: [] }, 'local/b', { shown: 'local/a', order: ['local/b', ...ORDER], range: true }).hold.held).toEqual(['local/a', 'local/site-lead', 'local/b'])
  })

  it('lets go, showing the top one where the thread shown wasn’t held', () => {
    expect(letGo({ held: ['local/a', 'local/b'] }, 'local/a')).toBeUndefined()
    expect(letGo({ held: ['local/a', 'local/b'] }, 'local/c')).toBe('local/b')
    expect(letGo({ held: [] }, 'local/c')).toBeUndefined()
  })

  it('reads a key back into its machine and thread', () => {
    expect(heldAt('ssh/box/t1')).toEqual({ machine: 'ssh/box', thread: 't1' })
  })
})

const machines = [
  { id: 'local', label: 'This computer', state: 'connected', machine: { id: 'local-daemon', hostname: 'mac' } },
  { id: 'workbox', label: 'workbox', state: 'connected', machine: { id: 'wb-daemon', hostname: 'workbox' } },
] as unknown as MachineEntry[]
const item = (machine: string, id: string): Bundled => ({ key: `${machine}/${id}`, machine, thread: testThread({ id, title: id }) })
const ITEMS = [item('local', 'a'), item('workbox', 'd'), item('local', 'b')]

/** A dispatch that records what it's asked, refusing `refuse`'s thread. */
const recording = (refuse?: string) => {
  const calls: { id: string; params: Record<string, unknown>; machine?: string | undefined }[] = []
  const dispatch = async (id: string, params: Record<string, unknown>, options: { machine?: string }) => {
    calls.push({ id, params, machine: options.machine })
    if (params.thread === refuse) throw new Error('the thread is busy')
    return null
  }
  return { calls, dispatch }
}

describe('acting on them', () => {
  it('archives each on its own machine, saying which failed', async () => {
    const { calls, dispatch } = recording('d')
    const { done, failed } = await archiveAll(dispatch, ITEMS)
    expect(calls.map((c) => `${c.machine}:${c.id}:${String(c.params.thread)}`)).toEqual(['local:thread.archive:a', 'workbox:thread.archive:d', 'local:thread.archive:b'])
    expect(done.map((d) => d.key)).toEqual(['local/a', 'local/b'])
    expect(failed.map((f) => [f.item.key, (f.error as Error).message])).toEqual([['workbox/d', 'the thread is busy']])
  })

  it('focuses them: the top one shown, the rest beside it as thread panes, in order', async () => {
    const { calls, dispatch } = recording()
    const shown: unknown[] = []
    const { done, failed } = await focusAll(dispatch, [item('local', 'b'), item('workbox', 'd'), item('local', 'a')], machines, (at) => shown.push(at))
    expect(shown).toEqual([{ machine: 'local', thread: 'b' }])
    expect(calls).toEqual([
      { id: 'pane.open', params: { thread: 'b', kind: 'thread', params: { thread: 'd', machine: 'wb-daemon' } }, machine: 'local' },
      { id: 'pane.open', params: { thread: 'b', kind: 'thread', params: { thread: 'a' } }, machine: 'local' },
    ])
    expect(done).toHaveLength(3)
    expect(failed).toEqual([])
  })

})
