// @vitest-environment happy-dom
// Threads shown lately keep their transcripts watched (client.ts): the last eight, the oldest let go as another comes,
// and those of a machine that disconnects or that leave its list; threads pointed at are watched ahead, two at most.
import { act, createElement as h } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { ThreadInfo } from '@superegotools/protocol'
import type { SuperegoBridge, SuperegoEvent } from '../src/shared/bridge.ts'
import { keepThreadWarm, resetClient, preloadThread, RECENT_THREADS, sharedWatch, useHoverPreload, warmThreads } from '../src/renderer/client.ts'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

type Call = { machine: string; method: string; params: any }
let calls: Call[]
let listeners: Set<(event: SuperegoEvent) => void>
let next: number
/** What `threads.watch` answers, by machine. */
let lists: Record<string, ThreadInfo[]>

beforeEach(() => {
  vi.useFakeTimers()
  calls = []
  listeners = new Set()
  next = 0
  lists = {}
  const bridge: Partial<SuperegoBridge> = {
    async call(machine, method, params) {
      calls.push({ machine, method, params })
      if (method === 'unwatch') return null
      if (method === 'threads.watch') return { sub: `s${++next}`, value: lists[machine] ?? [] }
      return { sub: `s${++next}`, value: { entries: [], docs: {} } }
    },
    onEvent(listener) { listeners.add(listener); return () => { listeners.delete(listener) } },
  }
  window.superego = bridge as SuperegoBridge
})
afterEach(async () => { resetClient(); await vi.advanceTimersByTimeAsync(2000); vi.useRealTimers() })

const emit = (machine: string, method: string, params: unknown) => { for (const listener of [...listeners]) listener({ machine, method, params }) }
const thread = (id: string) => ({ id }) as ThreadInfo
/** The threads whose transcripts were watched, in order; how many watches were let go. */
const watchedThreads = () => calls.filter((c) => c.method === 'thread.watch').map((c) => c.params.thread)
const unwatches = () => calls.filter((c) => c.method === 'unwatch').length
const settle = () => vi.advanceTimersByTimeAsync(0)

it('keeps the last eight shown watched, letting the oldest go', async () => {
  for (let i = 1; i <= RECENT_THREADS; i++) keepThreadWarm('m', thread(`t${i}`))
  await settle()
  expect(watchedThreads()).toHaveLength(8)
  // Shown again: the latest, not watched again.
  keepThreadWarm('m', thread('t1'))
  keepThreadWarm('m', thread('t9'))
  await vi.advanceTimersByTimeAsync(2000)
  expect(warmThreads()).toEqual(['t3', 't4', 't5', 't6', 't7', 't8', 't1', 't9'].map((t) => `m\u0000${t}`))
  expect(watchedThreads()).toHaveLength(9)
  // t2, the oldest, is let go; the rest stay well past the moment a watch nobody uses is let go after.
  expect(unwatches()).toBe(1)
})

it("serves a kept thread's transcript at once when it's shown again", async () => {
  keepThreadWarm('m', thread('t1'))
  await settle()
  await vi.advanceTimersByTimeAsync(10_000)
  const watch = sharedWatch('m', 'thread.watch', { thread: 't1' }, (v) => v, ['watch.ops'])
  expect(watch.value).toEqual({ entries: [], docs: {} })
  expect(watchedThreads()).toEqual(['t1'])
})

it("lets go a disconnected machine's threads, and those that leave their machine's list", async () => {
  lists = { m: [thread('t1'), thread('t2')] }
  const list = sharedWatch<ThreadInfo[]>('m', 'threads.watch', {}, (_v, _m, p: { value: ThreadInfo[] }) => p.value, ['threads.changed'])
  list.subscribe(() => {})
  list.want({}, true)
  keepThreadWarm('m', thread('t1'))
  keepThreadWarm('m', thread('t2'))
  keepThreadWarm('n', thread('t3'))
  // Archived: never kept.
  keepThreadWarm('m', { ...thread('t4'), archived: true })
  await settle()
  expect(warmThreads()).toEqual(['m\u0000t1', 'm\u0000t2', 'n\u0000t3'])
  // t1 archived: it leaves the list.
  emit('m', 'threads.changed', { sub: 's1', value: [thread('t2')] })
  await settle()
  expect(warmThreads()).toEqual(['m\u0000t2', 'n\u0000t3'])
  emit('', '$machines', [{ id: 'm', state: 'connected' }, { id: 'n', state: 'offline' }])
  expect(warmThreads()).toEqual(['m\u0000t2'])
})

it('watches two threads pointed at ahead at most, letting the first go for a third', async () => {
  const releases = ['a', 'b', 'c'].map((t) => preloadThread('m', t))
  await settle()
  expect(watchedThreads()).toEqual(['a', 'b', 'c'])
  await vi.advanceTimersByTimeAsync(2000)
  expect(unwatches()).toBe(1)
  for (const release of releases) release()
  await vi.advanceTimersByTimeAsync(2000)
  expect(unwatches()).toBe(3)
})

it('preloads as the pointer rests, and lets go a while after it leaves', async () => {
  let hover!: ReturnType<typeof useHoverPreload>
  const started: string[] = []
  const released: string[] = []
  function Row() {
    hover = useHoverPreload(() => { started.push('t'); return () => released.push('t') })
    return null
  }
  const root = createRoot(document.createElement('div'))
  await act(() => root.render(h(Row)))
  // Passing over: nothing.
  hover.onPointerEnter()
  await vi.advanceTimersByTimeAsync(50)
  hover.onPointerLeave()
  await vi.advanceTimersByTimeAsync(500)
  expect(started).toEqual([])
  hover.onPointerEnter()
  await vi.advanceTimersByTimeAsync(100)
  expect(started).toEqual(['t'])
  hover.onPointerLeave()
  await vi.advanceTimersByTimeAsync(4000)
  // Back before it's let go: kept, not preloaded again.
  hover.onPointerEnter()
  await vi.advanceTimersByTimeAsync(2000)
  hover.onPointerLeave()
  expect(released).toEqual([])
  await vi.advanceTimersByTimeAsync(5000)
  expect(released).toEqual(['t'])
  expect(started).toEqual(['t'])
  // Gone while held: let go at once.
  hover.onPointerEnter()
  await vi.advanceTimersByTimeAsync(100)
  await act(() => root.unmount())
  expect(released).toEqual(['t', 't'])
})

it('renews a held preload on a reconnect without a render, not on offer refresh', async () => {
  const release = preloadThread('m', 'held')
  await settle()
  const state = (state: string) => emit('', '$machines', [{ id: 'm', state }])
  state('connected')
  state('connecting')
  state('connected')
  state('connected')
  await settle()
  expect(watchedThreads()).toEqual(['held', 'held'])
  release()
})
