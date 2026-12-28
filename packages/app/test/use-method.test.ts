// @vitest-environment happy-dom
// useMethod: a method's answer for a component, called again as what it asks changes, with answers to stale calls
// dropped; kept for the window (stale while revalidating), shared by those asking at once, and throttled as it refreshes.
import { act, createElement as h, Fragment } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { MethodCache, methodCache, preloadMethod, stableStringify, useMethod, type MethodState } from '../src/renderer/client.ts'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

/** A bridge whose calls wait until the test answers them. */
function bridge() {
  const calls: { method: string; params: unknown; resolve(v: unknown): void; reject(e: Error): void }[] = []
  window.superego = { call: (_machine: string, method: string, params: unknown) => new Promise((resolve, reject) => { calls.push({ method, params, resolve, reject }) }) } as never
  return calls
}

let seen: MethodState<string>
const renders: MethodState<string>[] = []
function Probe(props: { id: string; enabled?: boolean; refresh?: unknown; throttleMs?: number }) {
  seen = useMethod<string>('m', 'notes.read', { id: props.id }, { enabled: props.enabled ?? true, refresh: props.refresh, ...(props.throttleMs !== undefined ? { throttleMs: props.throttleMs } : {}) })
  renders.push(seen)
  return null
}

const root = () => { const r = createRoot(document.createElement('div')); return { render: (props: Parameters<typeof Probe>[0]) => act(() => r.render(h(Probe, props))), unmount: () => act(() => r.unmount()) } }
let mounted: ReturnType<typeof root> | undefined
beforeEach(() => { methodCache.clear(); renders.length = 0; vi.spyOn(console, 'error').mockImplementation(() => {}) })
afterEach(async () => { await mounted?.unmount(); mounted = undefined; vi.useRealTimers(); vi.restoreAllMocks() })

it('calls, keeps the answer, and drops one to a call made before the latest', async () => {
  const calls = bridge()
  mounted = root()
  await mounted.render({ id: 'a' })
  expect(calls.map((c) => c.params)).toEqual([{ id: 'a' }])
  expect(seen).toMatchObject({ data: undefined, loading: true })
  await mounted.render({ id: 'b' })
  expect(calls.map((c) => c.params)).toEqual([{ id: 'a' }, { id: 'b' }])
  // b answers first; a's late answer is stale.
  await act(async () => { calls[1]!.resolve('B') })
  await act(async () => { calls[0]!.resolve('A') })
  expect(seen).toMatchObject({ data: 'B', error: undefined, loading: false })
})

it('says why a call failed and keeps the last answer; refetch and refresh call again', async () => {
  const calls = bridge()
  mounted = root()
  await mounted.render({ id: 'a', refresh: 1, throttleMs: 0 })
  await act(async () => { calls[0]!.resolve('first') })
  await act(async () => { seen.refetch() })
  expect(calls).toHaveLength(2)
  await act(async () => { calls[1]!.reject(new Error('gone')) })
  expect(seen).toMatchObject({ data: 'first', loading: false })
  expect(seen.error?.message).toBe('gone')
  await mounted.render({ id: 'a', refresh: 2, throttleMs: 0 })
  expect(calls).toHaveLength(3)
  await act(async () => { calls[2]!.resolve('second') })
  expect(seen).toMatchObject({ data: 'second', error: undefined })
})

it('calls nothing while not enabled, then calls once it is', async () => {
  const calls = bridge()
  mounted = root()
  await mounted.render({ id: 'a', enabled: false })
  expect(calls).toHaveLength(0)
  expect(seen.loading).toBe(false)
  await mounted.render({ id: 'a', enabled: true })
  expect(calls).toHaveLength(1)
})

it('drops an answer that comes after unmounting', async () => {
  const calls = bridge()
  mounted = root()
  await mounted.render({ id: 'a' })
  const before = seen
  await mounted.unmount()
  mounted = undefined
  await act(async () => { calls[0]!.resolve('late') })
  expect(seen).toBe(before)
})

it('shows the kept answer at once as it mounts again, and asks again behind it', async () => {
  const calls = bridge()
  mounted = root()
  await mounted.render({ id: 'a', throttleMs: 0 })
  await act(async () => { calls[0]!.resolve('A') })
  await mounted.unmount()
  renders.length = 0
  mounted = root()
  await mounted.render({ id: 'a', throttleMs: 0 })
  // Its very first render has it: no "Loading…".
  expect(renders[0]).toMatchObject({ data: 'A' })
  expect(calls).toHaveLength(2)
  expect(seen).toMatchObject({ data: 'A', loading: true })
  await act(async () => { calls[1]!.resolve('A2') })
  expect(seen).toMatchObject({ data: 'A2', loading: false })
})

it("doesn't ask again for an answer under a second old", async () => {
  const calls = bridge()
  mounted = root()
  await mounted.render({ id: 'a' })
  await act(async () => { calls[0]!.resolve('A') })
  await mounted.unmount()
  mounted = root()
  await mounted.render({ id: 'a' })
  expect(calls).toHaveLength(1)
  expect(seen.data).toBe('A')
})

it('shares one call between those asking the same thing at once, params in any order', async () => {
  const calls = bridge()
  const seenBoth: MethodState<string>[] = []
  function Two() {
    seenBoth[0] = useMethod<string>('m', 'notes.read', { id: 'a', page: 1 })
    seenBoth[1] = useMethod<string>('m', 'notes.read', { page: 1, id: 'a' })
    return null
  }
  const r = createRoot(document.createElement('div'))
  await act(() => r.render(h(Fragment, null, h(Two))))
  expect(calls).toHaveLength(1)
  await act(async () => { calls[0]!.resolve('one') })
  expect(seenBoth.map((s) => s.data)).toEqual(['one', 'one'])
  await act(() => r.unmount())
})

it('mounts onto a preload: its call, not another, and its answer', async () => {
  const calls = bridge()
  const preloaded = preloadMethod('m', 'notes.read', { id: 'a' })
  expect(calls).toHaveLength(1)
  mounted = root()
  await mounted.render({ id: 'a' })
  expect(calls).toHaveLength(1)
  expect(seen.loading).toBe(true)
  await act(async () => { calls[0]!.resolve('early'); await preloaded })
  expect(seen).toMatchObject({ data: 'early', loading: false })
  // Preloading what was just answered asks nothing.
  await preloadMethod('m', 'notes.read', { id: 'a' })
  expect(calls).toHaveLength(1)
})

it('takes up a preload as it switches to it, though what it refreshes for changed with it', async () => {
  vi.useFakeTimers()
  const calls = bridge()
  mounted = root()
  await mounted.render({ id: 'a', refresh: 1 })
  await act(async () => { calls[0]!.resolve('A') })
  const preloaded = preloadMethod('m', 'notes.read', { id: 'b' })
  await mounted.render({ id: 'b', refresh: 2 })
  await act(async () => { calls[1]!.resolve('early'); await preloaded })
  expect(seen).toMatchObject({ data: 'early', loading: false })
  await act(async () => { await vi.advanceTimersByTimeAsync(2_000) })
  expect(calls).toHaveLength(2)
})

it('calls for refresh at most once a throttle, and after the last change', async () => {
  vi.useFakeTimers()
  const calls = bridge()
  mounted = root()
  await mounted.render({ id: 'a', refresh: 1 })
  await act(async () => { calls[0]!.resolve('1') })
  for (const tick of [2, 3, 4]) await mounted.render({ id: 'a', refresh: tick })
  expect(calls).toHaveLength(1)
  await act(async () => { await vi.advanceTimersByTimeAsync(999) })
  expect(calls).toHaveLength(1)
  await act(async () => { await vi.advanceTimersByTimeAsync(1) })
  expect(calls).toHaveLength(2)
  await act(async () => { calls[1]!.resolve('4') })
  expect(seen.data).toBe('4')
  // A second on, a change calls at once; refetch never waits.
  await act(async () => { await vi.advanceTimersByTimeAsync(1000) })
  await mounted.render({ id: 'a', refresh: 5 })
  expect(calls).toHaveLength(3)
  await act(async () => { seen.refetch() })
  expect(calls).toHaveLength(4)
})

it('keeps the stale answer when asking again fails, says why, and logs it', async () => {
  const calls = bridge()
  mounted = root()
  await mounted.render({ id: 'a', throttleMs: 0 })
  await act(async () => { calls[0]!.resolve('kept') })
  await mounted.unmount()
  mounted = root()
  await mounted.render({ id: 'a', throttleMs: 0 })
  await act(async () => { calls[1]!.reject(new Error('daemon away')) })
  expect(seen).toMatchObject({ data: 'kept', loading: false })
  expect(seen.error?.message).toBe('daemon away')
  expect(console.error).toHaveBeenCalledWith('notes.read failed', expect.any(Error))
})

it('keeps the most recently asked answers, never one shown or being asked', () => {
  window.superego = { call: () => new Promise(() => {}) } as never
  const cache = new MethodCache(2)
  const a = cache.get('m', 'x', { n: 1 })
  const off = a.subscribe(() => {})
  cache.get('m', 'x', { n: 2 })
  cache.get('m', 'x', { n: 3 }).ask()
  cache.get('m', 'x', { n: 4 })
  // a is shown and 3 is being asked: 2, the oldest of the rest, went.
  expect([1, 2, 3, 4].map((n) => cache.has('m', 'x', { n }))).toEqual([true, false, true, true])
  off()
  cache.get('m', 'x', { n: 5 })
  // Over the size, the oldest not in use go first: 1, then 4.
  expect([1, 3, 4, 5].map((n) => cache.has('m', 'x', { n }))).toEqual([false, true, false, true])
  // The same answer, by machine, method and params.
  expect(cache.get('m', 'x', { n: 5 })).toBe(cache.get('m', 'x', { n: 5 }))
  expect(cache.get('other', 'x', { n: 5 })).not.toBe(cache.get('m', 'x', { n: 5 }))
})

it('stringifies with keys in order, at every depth', () => {
  expect(stableStringify({ b: 1, a: { d: [{ z: 1, y: 2 }], c: 2 } })).toBe('{"a":{"c":2,"d":[{"y":2,"z":1}]},"b":1}')
})
