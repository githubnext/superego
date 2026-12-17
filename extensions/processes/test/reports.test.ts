import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ThreadInfo } from '@superegotools/protocol'
import { reporter, type ReportsHost } from '../src/reports.ts'

function thread(id: string, extra: Partial<ThreadInfo> = {}): ThreadInfo {
  return {
    id, title: id, cwd: '/tmp', archived: false, activeAt: 0, createdAt: 0,
    status: { state: 'idle' }, ...extra,
  } as ThreadInfo
}

describe('reporter', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('batches processes within quietMs and flushes in order, filtering by wanted()', async () => {
    const sent: Array<{ thread: string; processes: string[] }> = []
    const wanted = new Set(['p1', 'p3'])
    const rep = reporter({
      info: async (id) => thread(id),
      busy: () => false,
      wanted: (id) => wanted.has(id),
      send: async (t, processes) => { sent.push({ thread: t, processes }) },
      error: (msg, err) => { throw new Error(`${msg}: ${String(err)}`) },
    }, { quietMs: 50, maxMs: 200 })

    rep.report('t1', 'p1')
    await vi.advanceTimersByTimeAsync(30)
    rep.report('t1', 'p2')
    rep.report('t1', 'p3')
    await vi.advanceTimersByTimeAsync(49)
    expect(sent).toEqual([])
    await vi.advanceTimersByTimeAsync(1)
    expect(sent).toEqual([{ thread: 't1', processes: ['p1', 'p3'] }])
    rep.stop()
  })

  it('holds reports while a thread is busy and flushes when idle()', async () => {
    const sent: Array<{ thread: string; processes: string[] }> = []
    let isBusy = true
    const rep = reporter({
      info: async (id) => thread(id),
      busy: () => isBusy,
      wanted: () => true,
      send: async (t, processes) => { sent.push({ thread: t, processes }) },
      error: (msg, err) => { throw new Error(`${msg}: ${String(err)}`) },
    }, { quietMs: 20, maxMs: 100 })

    rep.report('t1', 'p1')
    await vi.advanceTimersByTimeAsync(20)
    expect(sent).toEqual([])

    // Another report while waiting for idle stays queued without re-arming a timer
    rep.report('t1', 'p2')
    await vi.advanceTimersByTimeAsync(100)
    expect(sent).toEqual([])

    isBusy = false
    rep.idle('t1')
    await vi.advanceTimersByTimeAsync(0)
    expect(sent).toEqual([{ thread: 't1', processes: ['p1', 'p2'] }])
    rep.stop()
  })

  it('re-flushes if idle() arrives while host.info() is still in flight', async () => {
    const sent: Array<{ thread: string; processes: string[] }> = []
    let resolveInfo!: (value: ThreadInfo) => void
    let calls = 0
    const rep = reporter({
      info: (id) => {
        calls++
        if (calls === 1) return new Promise<ThreadInfo>((r) => { resolveInfo = r })
        return Promise.resolve(thread(id))
      },
      busy: () => calls === 1,
      wanted: () => true,
      send: async (t, processes) => { sent.push({ thread: t, processes }) },
      error: (msg, err) => { throw new Error(`${msg}: ${String(err)}`) },
    }, { quietMs: 10, maxMs: 100 })

    rep.report('t1', 'p1')
    await vi.advanceTimersByTimeAsync(10)
    expect(calls).toBe(1)

    // Thread becomes idle while the first host.info() is still pending
    rep.idle('t1')
    resolveInfo(thread('t1'))
    await vi.advanceTimersByTimeAsync(0)
    expect(calls).toBe(2)
    expect(sent).toEqual([{ thread: 't1', processes: ['p1'] }])
    rep.stop()
  })

  it('follows continuedIn and merges into an existing target batch', async () => {
    const sent: Array<{ thread: string; processes: string[] }> = []
    const rep = reporter({
      info: async (id) => id === 't1' ? thread('t1', { continuedIn: 't2' }) : thread(id),
      busy: () => false,
      wanted: () => true,
      send: async (t, processes) => { sent.push({ thread: t, processes }) },
      error: (msg, err) => { throw new Error(`${msg}: ${String(err)}`) },
    }, { quietMs: 20, maxMs: 100 })

    rep.report('t1', 'p1')
    await vi.advanceTimersByTimeAsync(10)
    rep.report('t2', 'p2')
    await vi.advanceTimersByTimeAsync(10)
    expect(sent).toEqual([{ thread: 't2', processes: ['p2', 'p1'] }])
    rep.stop()
  })

  it('drops batches for archived or missing threads and cancels timers on stop()', async () => {
    const sent: Array<{ thread: string; processes: string[] }> = []
    const host: ReportsHost = {
      info: async (id) => id === 'archived' ? thread(id, { archived: true }) : id === 'missing' ? undefined : thread(id),
      busy: () => false,
      wanted: () => true,
      send: async (t, processes) => { sent.push({ thread: t, processes }) },
      error: (msg, err) => { throw new Error(`${msg}: ${String(err)}`) },
    }
    const rep = reporter(host, { quietMs: 20, maxMs: 100 })

    rep.report('archived', 'p1')
    rep.report('missing', 'p2')
    await vi.advanceTimersByTimeAsync(20)
    expect(sent).toEqual([])

    rep.report('t1', 'p3')
    rep.stop()
    await vi.advanceTimersByTimeAsync(50)
    expect(sent).toEqual([])
  })
})
