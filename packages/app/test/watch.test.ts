// Shared watches (client.ts), against a fake `window.superego`: one subscription however many want it, let go after
// the last, watched again on reconnecting, after the daemon ends it, and after a failed call.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { SuperegoBridge, SuperegoEvent } from '../src/shared/bridge.ts'
import { keepSame, keepSameById, resetClient, sharedWatch } from '../src/renderer/client.ts'
import { machineProblems } from '../src/renderer/machine-problems.ts'

type Call = { method: string; params: any }
let calls: Call[]
let listeners: Set<(event: SuperegoEvent) => void>
let fail: number
let next: number

beforeEach(() => {
  vi.useFakeTimers()
  calls = []
  listeners = new Set()
  fail = 0
  next = 0
  const bridge: Partial<SuperegoBridge> = {
    async call(_machine, method, params) {
      calls.push({ method, params })
      if (method === 'unwatch') return null
      if (fail > 0) { fail--; throw new Error('nope') }
      return { sub: `s${++next}`, value: 0 }
    },
    onEvent(listener) { listeners.add(listener); return () => { listeners.delete(listener) } },
  }
  ;(globalThis as { window?: unknown }).window = { superego: bridge }
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks() })

const emit = (method: string, params: unknown) => { for (const listener of listeners) listener({ machine: 'm', method, params }) }
const watches = () => calls.filter((c) => c.method === 'value.watch').length
const unwatches = () => calls.filter((c) => c.method === 'unwatch').map((c) => c.params.sub)
const fold = (_value: number, _method: string, params: { value: number }) => params.value
let n = 0
/** A watch of a key no other test has. */
const fresh = () => {
  const key = `k${++n}`
  return { key, watch: () => sharedWatch<number>('m', 'value.watch', { key }, fold, ['value.changed']) }
}
const settle = () => vi.advanceTimersByTimeAsync(0)

it('holds one subscription however many use it, and lets go a moment after the last', async () => {
  const { watch } = fresh()
  const w = watch()
  expect(watch()).toBe(w)
  const a = {}, b = {}
  const offA = w.subscribe(() => {}), offB = w.subscribe(() => {})
  w.want(a, true)
  w.want(b, true)
  await settle()
  expect(watches()).toBe(1)
  expect(w.value).toBe(0)
  emit('value.changed', { sub: 's1', value: 5 })
  expect(w.value).toBe(5)
  offA()
  w.unwant(a)
  await vi.advanceTimersByTimeAsync(2000)
  expect(unwatches()).toEqual([])
  offB()
  w.unwant(b)
  await vi.advanceTimersByTimeAsync(2000)
  expect(unwatches()).toEqual(['s1'])
  // Gone: the next to want it gets a new one.
  expect(watch()).not.toBe(w)
})

it('runs while any of its users wants it, whatever order they say so in', async () => {
  const w = fresh().watch()
  w.subscribe(() => {})
  const gated = {}, plain = {}
  w.want(plain, true)
  w.want(gated, false)
  await settle()
  expect(watches()).toBe(1)
  w.want(plain, false)
  await settle()
  expect(unwatches()).toEqual(['s1'])
})

it('watches again when the machine is back', async () => {
  const w = fresh().watch()
  w.subscribe(() => {})
  const user = {}
  w.want(user, true)
  await settle()
  w.want(user, false)
  await settle()
  expect(unwatches()).toEqual(['s1'])
  w.want(user, true)
  await settle()
  expect(watches()).toBe(2)
})

it("folds in its own notifications heard before the snapshot's answer, after it, not another's", async () => {
  const w = fresh().watch()
  w.subscribe(() => {})
  w.want({}, true)
  // Heard while the call is on its way (the fake answers on the next turn).
  emit('value.changed', { sub: 's1', value: 7 })
  emit('value.changed', { sub: 'other', value: 8 })
  await settle()
  expect(w.value).toBe(7)
})

it("lets go of a subscription answered after it was stopped, and leaves its value alone", async () => {
  const w = fresh().watch()
  w.subscribe(() => {})
  const user = {}
  w.want(user, true)
  // Stopped before the answer comes.
  w.want(user, false)
  await settle()
  expect(unwatches()).toEqual(['s1'])
  expect(w.value).toBeUndefined()
  emit('value.changed', { sub: 's1', value: 4 })
  expect(w.value).toBeUndefined()
})

it('watches again when the daemon ends the watch (stopped)', async () => {
  const w = fresh().watch()
  w.subscribe(() => {})
  w.want({}, true)
  await settle()
  emit('watch.end', { sub: 's1', reason: 'stopped' })
  await settle()
  expect(watches()).toBe(2)
  // The old one's notifications no longer count.
  emit('value.changed', { sub: 's1', value: 9 })
  expect(w.value).toBe(0)
  emit('value.changed', { sub: 's2', value: 3 })
  expect(w.value).toBe(3)
})

it('tries again after a failed call, once something changes', async () => {
  fail = 1
  const w = fresh().watch()
  w.subscribe(() => {})
  const user = {}
  w.want(user, true)
  await settle()
  expect(w.value).toBeUndefined()
  w.want(user, false)
  w.want(user, true)
  await settle()
  expect(watches()).toBe(2)
  expect(w.value).toBe(0)
})

it('tries again on its own a while after a failed call, waiting longer each time', async () => {
  fail = 2
  const w = fresh().watch()
  w.subscribe(() => {})
  w.want({}, true)
  await settle()
  expect(watches()).toBe(1)
  await vi.advanceTimersByTimeAsync(1000)
  expect(watches()).toBe(2)
  expect(w.value).toBeUndefined()
  await vi.advanceTimersByTimeAsync(1000)
  expect(watches()).toBe(2)
  await vi.advanceTimersByTimeAsync(1000)
  expect(watches()).toBe(3)
  expect(w.state).toEqual({ value: 0 })
})

it("doesn't let a watch that ended before it was subscribed take its successor's place", async () => {
  const { watch } = fresh()
  const stale = watch()
  await vi.advanceTimersByTimeAsync(1500)
  const successor = watch()
  expect(successor).not.toBe(stale)
  successor.subscribe(() => {})
  const off = stale.subscribe(() => {})
  off()
  await vi.advanceTimersByTimeAsync(1500)
  expect(watch()).toBe(successor)
})

it('keeps why its last call failed, until an answer comes', async () => {
  const { watch } = fresh()
  const w = watch()
  const user = {}
  fail = 1
  const off = w.subscribe(() => {})
  w.want(user, true)
  await settle()
  expect(w.state).toEqual({ value: undefined, error: new Error('nope') })
  w.want(user, false)
  w.want(user, true)
  await settle()
  expect(w.state).toEqual({ value: 0 })
  off()
})

it('only marks a kept answer stale when the shared subscription stops, until even an identical answer arrives', async () => {
  const w = sharedWatch<number>('m', 'value.watch', { key: `k${++n}` }, fold, ['value.changed'], { keep: true })
  const a = {}, b = {}
  const off = w.subscribe(() => {})
  w.want(a, true)
  w.want(b, true)
  await settle()
  w.unwant(a)
  await settle()
  expect(w.state).toEqual({ value: 0 })
  expect(unwatches()).toEqual([])
  emit('$machines', [])
  emit('$machines', [{ id: 'm', state: 'connected' }])
  expect(watches()).toBe(2)
  expect(w.state).toEqual({ value: 0, kept: true })
  await settle()
  expect(w.state).toEqual({ value: 0 })
  off()
  w.unwant(b)
})

it('starts a kept watch from the last value its predecessor heard, until its own answer comes', async () => {
  const key = `k${++n}`
  const watch = () => sharedWatch<number>('m', 'value.watch', { key }, fold, ['value.changed'], { keep: true })
  const first = watch()
  const user = {}
  const off = first.subscribe(() => {})
  first.want(user, true)
  await settle()
  emit('value.changed', { sub: `s${next}`, value: 7 })
  expect(first.value).toBe(7)
  off()
  first.unwant(user)
  await vi.advanceTimersByTimeAsync(2000)
  // Ended; the next one shows 7 at once, then what it's told.
  const second = watch()
  expect(second).not.toBe(first)
  expect(second.state).toEqual({ value: 7, kept: true })
  second.subscribe(() => {})
  second.want(user, true)
  await settle()
  expect(second.state).toEqual({ value: 0 })
  // A watch that isn't kept starts from nothing; a window gone forgets them all.
  expect(sharedWatch<number>('m', 'value.watch', { key: `k${++n}` }, fold, ['value.changed']).value).toBeUndefined()
  second.unwant(user)
  resetClient()
})

it('forgets kept values as the window goes', async () => {
  const key = `k${++n}`
  const w = sharedWatch<number>('m', 'value.watch', { key }, fold, ['value.changed'], { keep: true })
  const user = {}
  const off = w.subscribe(() => {})
  w.want(user, true)
  await settle()
  off()
  resetClient()
  // Nor once the moment it'd have let go after its last subscriber is up.
  await vi.advanceTimersByTimeAsync(2000)
  expect(sharedWatch<number>('m', 'value.watch', { key }, fold, ['value.changed'], { keep: true }).value).toBeUndefined()
})

it('keeps the parts of a new value that are the same as the last one’s', () => {
  const last = { sections: [{ id: 'a', settings: [{ key: 'x' }] }, { id: 'b', settings: [{ key: 'y' }] }], values: { x: 1, y: 2 } }
  const same = keepSame(last, JSON.parse(JSON.stringify(last)))
  expect(same).toBe(last)
  const next = keepSame(last, { ...JSON.parse(JSON.stringify(last)), values: { x: 1, y: 3 } })
  expect(next).not.toBe(last)
  expect(next.sections).toBe(last.sections)
  expect(next.values).not.toBe(last.values)
  expect(next.values).toEqual({ x: 1, y: 3 })
  const changed = keepSame(last, { sections: [last.sections[0]!, { id: 'b', settings: [{ key: 'z' }] }], values: last.values })
  expect(changed.sections[0]).toBe(last.sections[0])
  expect(changed.sections[1]).not.toBe(last.sections[1])
  expect(keepSame([1, 2], [1, 2, 3])).toEqual([1, 2, 3])
  expect(keepSame({ a: 1, b: 2 }, { a: 1 })).toEqual({ a: 1 })
})

it('structurally shares ThreadInfo-like arrays by id even when items reorder', () => {
  const a = { id: 'a', title: 'Alpha', status: { state: 'idle' }, activeAt: 1 }
  const b = { id: 'b', title: 'Beta', status: { state: 'working' }, activeAt: 2 }
  const c = { id: 'c', title: 'Gamma', status: { state: 'idle' }, activeAt: 3 }
  const initial = [a, b, c]

  // Identical content in the same order returns the exact previous array reference.
  const identical = keepSameById(initial, JSON.parse(JSON.stringify(initial)))
  expect(identical).toBe(initial)

  // Reordering + updating one item preserves exact object references of unchanged items.
  const reordered = keepSameById(initial, [
    { id: 'b', title: 'Beta', status: { state: 'working' }, activeAt: 99 },
    { id: 'a', title: 'Alpha', status: { state: 'idle' }, activeAt: 1 },
    { id: 'c', title: 'Gamma', status: { state: 'idle' }, activeAt: 3 },
  ])
  expect(reordered).not.toBe(initial)
  expect(reordered[0]).not.toBe(b)
  expect(reordered[0]!.status).toBe(b.status)
  expect(reordered[1]).toBe(a)
  expect(reordered[2]).toBe(c)
})

it('ignores a late failure from the previous connection while demand stays true', async () => {
  let reject!: (error: Error) => void
  vi.spyOn(window.superego, 'call').mockImplementationOnce(() => new Promise((_, fail) => { reject = fail }))
  const w = fresh().watch()
  const user = {}
  const off = w.subscribe(() => {})
  w.want(user, true)
  emit('$machines', [{ id: 'm', state: 'disconnected' }])
  emit('$machines', [{ id: 'm', state: 'connected' }])
  await settle()
  reject(new Error('previous connection closed'))
  await settle()
  expect(w.state).toEqual({ value: 0 })
  w.unwant(user)
  off()
  await vi.advanceTimersByTimeAsync(1000)
})

/** Calls answered when the test says, in order: `answer(i, value)` answers the i-th watch call with sub `s<i+1>`. */
function heldCalls() {
  const held: { resolve: (result: unknown) => void; reject: (error: Error) => void }[] = []
  vi.spyOn(window.superego, 'call').mockImplementation(async (_machine, method, params) => {
    calls.push({ method, params })
    if (method === 'unwatch') return null
    return new Promise((resolve, reject) => { held.push({ resolve, reject }) })
  })
  return {
    answer: async (i: number, value: number) => { held[i]!.resolve({ sub: `s${i + 1}`, value }); await settle() },
    count: () => held.length,
  }
}
const offline = () => emit('$machines', [{ id: 'm', state: 'disconnected' }])
const online = () => emit('$machines', [{ id: 'm', state: 'connected' }])

it('shares one watch for the same params whatever order their keys are in', () => {
  const key = `k${++n}`
  const a = sharedWatch<number>('m', 'value.watch', { key, scope: 't' }, fold, ['value.changed'])
  expect(sharedWatch<number>('m', 'value.watch', { scope: 't', key }, fold, ['value.changed'])).toBe(a)
})

it('watches again when the daemon ends the watch before its answer came', async () => {
  const held = heldCalls()
  const w = fresh().watch()
  const off = w.subscribe(() => {})
  const user = {}
  w.want(user, true)
  await settle()
  emit('watch.end', { sub: 's1', reason: 'stopped' })
  await held.answer(0, 1)
  // The ended subscription's answer is caught up on by another, not watched.
  expect(watches()).toBe(2)
  emit('value.changed', { sub: 's1', value: 9 })
  expect(w.value).not.toBe(9)
  await held.answer(1, 2)
  expect(w.value).toBe(2)
  emit('value.changed', { sub: 's2', value: 3 })
  expect(w.value).toBe(3)
  w.unwant(user)
  off()
})

it('lets go of an answer that comes after the machine went away, and asks once when it is back', async () => {
  const held = heldCalls()
  const w = fresh().watch()
  const off = w.subscribe(() => {})
  const user = {}
  w.want(user, true)
  await settle()
  offline()
  await held.answer(0, 1)
  expect(unwatches()).toEqual(['s1'])
  expect(w.value).toBeUndefined()
  online()
  await held.answer(1, 2)
  expect(watches()).toBe(2)
  expect(w.value).toBe(2)
  w.unwant(user)
  off()
})

it('catches up after a dropped connection with one new subscription, a stale answer from before let go', async () => {
  const held = heldCalls()
  const w = fresh().watch()
  const off = w.subscribe(() => {})
  const user = {}
  w.want(user, true)
  await settle()
  // Dropped and back before the first answer: that answer is stale when it comes.
  offline()
  online()
  await settle()
  expect(watches()).toBe(2)
  await held.answer(1, 5)
  await held.answer(0, 1)
  expect(w.value).toBe(5)
  expect(unwatches()).toEqual(['s1'])
  emit('value.changed', { sub: 's1', value: 9 })
  expect(w.value).toBe(5)
  // Dropped mid-watch: the old subscription let go, one new one catching up on what changed meanwhile.
  offline()
  expect(unwatches()).toEqual(['s1', 's2'])
  expect(w.value).toBe(5)
  online()
  await settle()
  expect(watches()).toBe(3)
  await held.answer(2, 8)
  expect(w.value).toBe(8)
  emit('value.changed', { sub: 's2', value: 9 })
  expect(w.value).toBe(8)
  w.unwant(user)
  off()
})

it('holds one transcript watch for a preload and a mounted view, let go only after the last', async () => {
  const { preloadThread } = await import('../src/renderer/client.ts')
  const thread = `t${++n}`
  const release = preloadThread('m', thread)
  const w = sharedWatch('m', 'thread.watch', { thread }, (v) => v, ['watch.ops'])
  const user = {}
  const off = w.subscribe(() => {})
  w.want(user, true)
  await settle()
  expect(calls.filter((c) => c.method === 'thread.watch')).toHaveLength(1)
  release()
  await vi.advanceTimersByTimeAsync(2000)
  expect(unwatches()).toEqual([])
  w.unwant(user)
  off()
  await vi.advanceTimersByTimeAsync(2000)
  expect(unwatches()).toEqual(['s1'])
})

it("says a failed watch on its machine's row until it goes through, but not a dropped connection", async () => {
  const { key, watch } = fresh()
  const w = watch()
  const off = w.subscribe(() => {})
  const user = {}
  fail = 1
  w.want(user, true)
  await settle()
  expect(machineProblems('m')).toEqual([{ machine: 'm', what: `Watching value.watch {"key":"${key}"}`, message: 'nope' }])
  expect(console.error).toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(1000)
  expect(w.value).toBe(0)
  expect(machineProblems('m')).toEqual([])
  offline()
  vi.spyOn(window.superego, 'call').mockRejectedValueOnce(Object.assign(new Error('Not connected'), { kind: 'disconnected' }))
  online()
  await settle()
  expect(w.state.error?.message).toBe('Not connected')
  expect(machineProblems('m')).toEqual([])
  w.unwant(user)
  off()
})

it('takes its value from an answer of another shape (file.watch’s), folding its notifications in', async () => {
  vi.spyOn(window.superego, 'call').mockImplementation(async (_machine, method, params) => {
    calls.push({ method, params })
    return method === 'unwatch' ? null : { sub: 'f1', content: 'a', editor: true }
  })
  const w = sharedWatch<{ content: string; editor?: string }>('m', 'file.watch', { thread: 't', path: `p${++n}` },
    (value, _method, params) => ({ ...value, content: params.content }), ['file.changed'],
    { answer: (result: { sub: string; content: string; editor?: boolean }) => ({ content: result.content, ...(result.editor ? { editor: result.sub } : {}) }) })
  const user = {}
  const off = w.subscribe(() => {})
  w.want(user, true)
  await settle()
  expect(w.value).toEqual({ content: 'a', editor: 'f1' })
  emit('file.changed', { sub: 'f1', content: 'b' })
  expect(w.value).toEqual({ content: 'b', editor: 'f1' })
  w.unwant(user)
  off()
})
