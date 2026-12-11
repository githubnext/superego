// The relay's watch of another machine's threads for the daemon itself (`watchThreads`), against a made-up link: a
// watch that fails to open while the link stays up is said and tried again, waiting longer each time; one asked for
// again while it was opening looks again once that settles; the link going and coming starts the tries over.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { MachineEntry, ThreadInfo } from '@superegotools/protocol'
import { createRelay, type MachineReach } from '../src/relay.ts'

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

/** A link to "box" whose `threads.watch` answers as `answer` says, its state set by `state`. */
function box(answer: () => Promise<unknown>) {
  let state: MachineEntry['state'] = 'connected'
  const listeners = new Set<(machine: string, method: string, params: unknown) => void>()
  const calls: string[] = []
  const reach = {
    list: () => [{ id: 'box', label: 'box', state }],
    call: async (_machine: string, method: string) => {
      calls.push(method)
      return method === 'threads.watch' ? answer() : null
    },
    offers: () => true,
    onEvent: (listener: (machine: string, method: string, params: unknown) => void) => { listeners.add(listener); return () => listeners.delete(listener) },
    close: async () => {},
  } as unknown as MachineReach
  const relay = createRelay(reach, () => ({ id: 'local', label: 'mac', state: 'connected' }), { consentOf: () => undefined })
  const set = (next: MachineEntry['state']) => {
    state = next
    for (const listener of listeners) listener('box', '$connection', { id: 'box', state: next })
  }
  return { relay, calls, set, watches: () => calls.filter((c) => c === 'threads.watch').length }
}

const settle = () => vi.advanceTimersByTimeAsync(0)

it('says a watch that fails to open and tries it again while the link stays up, waiting longer each time', async () => {
  let fail = true
  const { relay, watches } = box(async () => {
    if (fail) throw new Error('no threads.watch here')
    return { sub: 's1', value: [{ id: '7' } as ThreadInfo] }
  })
  const told: (string[] | null)[] = []
  const failed: string[] = []
  const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
  relay.watchThreads('box', (threads) => told.push(threads && threads.map((t) => t.id)), { failed: (error) => failed.push((error as Error).message), retry: [100, 1000] })
  await settle()
  expect(watches()).toBe(1)
  expect(told).toEqual([null])
  expect(failed).toEqual(['no threads.watch here'])
  // The first wait, then the longer one, repeated.
  await vi.advanceTimersByTimeAsync(99)
  expect(watches()).toBe(1)
  await vi.advanceTimersByTimeAsync(1)
  expect(watches()).toBe(2)
  await vi.advanceTimersByTimeAsync(999)
  expect(watches()).toBe(2)
  await vi.advanceTimersByTimeAsync(1)
  expect(watches()).toBe(3)
  expect(failed).toHaveLength(3)
  // Opened at last: its threads, and no more tries.
  fail = false
  await vi.advanceTimersByTimeAsync(1000)
  expect(watches()).toBe(4)
  expect(told).toEqual([null, ['7']])
  await vi.advanceTimersByTimeAsync(10_000)
  expect(watches()).toBe(4)
  errors.mockRestore()
})

it("looks again once a watch that was opening settles, and starts the tries over as its link comes back", async () => {
  let fail!: (error: Error) => void
  let answers: Promise<unknown>[] = [new Promise((_, reject) => { fail = reject })]
  const { relay, set, watches } = box(() => answers.shift() ?? Promise.reject(new Error('refused')))
  const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
  const told: (string[] | null)[] = []
  const stop = relay.watchThreads('box', (threads) => told.push(threads && threads.map((t) => t.id)), { retry: [60_000] })
  await settle()
  expect(watches()).toBe(1)
  // The link drops while the watch opens, which fails with it: seen once that settles, so its coming back opens a
  // watch at once rather than after the wait.
  set('disconnected')
  await settle()
  fail(new Error('link closed'))
  await settle()
  answers = [Promise.resolve({ sub: 's1', value: [{ id: '1' } as ThreadInfo] })]
  set('connected')
  await settle()
  expect(watches()).toBe(2)
  expect(told).toEqual([null, ['1']])

  // Refused while up: a minute's wait; the link going and coming back tries at once.
  set('disconnected')
  await settle()
  expect(told.at(-1)).toBeNull()
  set('connected')
  await settle()
  expect(watches()).toBe(3)
  set('disconnected')
  await settle()
  set('connected')
  await settle()
  expect(watches()).toBe(4)
  // Stopped: no try after.
  stop()
  await vi.advanceTimersByTimeAsync(120_000)
  expect(watches()).toBe(4)
  errors.mockRestore()
})
