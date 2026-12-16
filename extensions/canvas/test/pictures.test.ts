// The pane's pictures (pictures.ts): each read at the size it's drawn and only near the view; the one shown kept until a
// sharper (zoomed in) or smaller (zoomed out) one is decoded, then the others let go of; away from the view, only a
// small one kept; a picture no bigger than asked for read once; what's no longer wanted by its turn not read at all.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { KEEP_AWAY, Pictures, READ_TIMEOUT, type Loaded } from '../src/pictures.ts'
import { WHOLE } from '../src/sizes.ts'

type Ask = { frame: string; size: number; answer(loaded?: Partial<Loaded>): void; fail(message: string): void }

function setup({ atOnce = 4, edges = {} as Record<string, number>, timeout = undefined as number | undefined } = {}) {
  const asks: Ask[] = []
  const live = new Set<string>()
  let made = 0
  let changes = 0
  const decoding: (() => void)[] = []
  let holdDecode = false
  const pictures = new Pictures({
    atOnce,
    ...(timeout ? { timeout } : {}),
    load: (frame, size) => new Promise<Loaded>((resolve, reject) => {
      asks.push({
        frame, size, fail: (m) => reject(new Error(m)),
        // Read at `size`, unless the picture's no bigger (`edges`): then whole.
        answer: (loaded) => {
          const whole = size === WHOLE || (edges[frame] ?? WHOLE) <= size
          resolve({ blob: new Blob([`${frame}@${size}`]), whole, edge: whole ? edges[frame] ?? 6000 : size, ...loaded })
        },
      })
    }),
    decode: () => new Promise((resolve) => holdDecode ? decoding.push(() => resolve(undefined)) : resolve(undefined)),
    changed: () => { changes++ },
    url: { create: (blob) => { const url = `blob:${++made}:${blob.size}`; live.add(url); return url }, revoke: (url) => { live.delete(url) } },
  })
  const want = (sizes: Record<string, number>) => pictures.want(new Map(Object.entries(sizes).map(([frame, size]) => [`${frame}.png`, { frame, size }])))
  const asked = () => asks.map((a) => `${a.frame}@${a.size === WHOLE ? 'whole' : a.size}`)
  const src = (frame: string) => pictures.src(`${frame}.png`)
  return {
    pictures, want, asked, src, live, holdDecode: (on: boolean) => { holdDecode = on }, decoding,
    changes: () => changes,
    async answer(frame: string, size: number, loaded?: Partial<Loaded>) {
      const before = src(frame)
      const i = asks.findIndex((a) => a.frame === frame && a.size === size)
      expect(i, `${frame}@${size} asked (asked: ${asked().join(', ')})`).toBeGreaterThanOrEqual(0)
      const [ask] = asks.splice(i, 1)
      ask!.answer(loaded)
      await flush()
      return before
    },
    async fail(frame: string, size: number, message: string) {
      const i = asks.findIndex((a) => a.frame === frame && a.size === size)
      asks.splice(i, 1)[0]!.fail(message)
      await flush()
    },
  }
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0))

describe('the pane’s pictures', () => {
  beforeEach(() => { vi.spyOn(console, 'error').mockImplementation(() => {}) })
  afterEach(() => { vi.restoreAllMocks() })

  it('reads only those near the view, each at the size it is drawn', async () => {
    const p = setup()
    p.want({ a: 256, b: 1024, c: 0 })
    expect(p.asked().sort()).toEqual(['a@256', 'b@1024'])
    expect(p.src('a')).toBeUndefined()
    await p.answer('a', 256)
    expect(p.src('a')).toMatch(/^blob:/)
    expect(p.src('c')).toBeUndefined()
  })

  it('keeps showing the one it has until a sharper one is decoded as it is zoomed in on, keeping one small fallback alongside a large copy', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout'], shouldAdvanceTime: true })
    try {
      const p = setup()
      p.want({ a: 256 })
      await p.answer('a', 256)
      const small = p.src('a')!
      p.want({ a: 1024 })
      expect(p.asked()).toEqual(['a@1024'])
      p.holdDecode(true)
      await p.answer('a', 1024)
      // Read, not decoded yet: still the small one.
      expect(p.src('a')).toBe(small)
      p.decoding.shift()!()
      await vi.waitFor(() => expect(p.src('a')).not.toBe(small))
      const med = p.src('a')!
      await vi.advanceTimersByTimeAsync(1500)
      // The <= KEEP_AWAY thumbnail is preserved alongside the 1024 copy.
      expect(p.live.has(small)).toBe(true)
      expect([...p.live].sort()).toEqual([small, med].sort())
      // Zooming further to 2048 lets the intermediate 1024 copy go, still holding at most 2 entries (small + 2048).
      p.holdDecode(false)
      p.want({ a: 2048 })
      await p.answer('a', 2048)
      const large = p.src('a')!
      await vi.advanceTimersByTimeAsync(1500)
      expect(p.live.has(med)).toBe(false)
      expect([...p.live].sort()).toEqual([small, large].sort())
    } finally { vi.useRealTimers() }
  })

  it('serves a little smaller from what it has, reads smaller when zoomed well out, and keeps a small fallback away from the view', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout'], shouldAdvanceTime: true })
    try {
      const p = setup()
      p.want({ a: 1024 })
      await p.answer('a', 1024)
      const big = p.src('a')!
      // Twice as big as needed serves.
      p.want({ a: 512 })
      expect(p.asked()).toEqual([])
      expect(p.src('a')).toBe(big)
      // Four times doesn't: a smaller one, the big one shown until it's here.
      p.want({ a: 256 })
      expect(p.asked()).toEqual(['a@256'])
      expect(p.src('a')).toBe(big)
      await p.answer('a', 256)
      const small = p.src('a')!
      expect(small).not.toBe(big)
      // Away from the view: the small one kept, nothing read.
      p.want({ a: 0 })
      expect(p.src('a')).toBe(small)
      expect(p.asked()).toEqual([])
      // Back, wanted big: shown small until the big one's here; away again, reverts to small (never undefined) and releases big.
      p.want({ a: 2048 })
      expect(p.src('a')).toBe(small)
      await p.answer('a', 2048)
      const large = p.src('a')!
      expect(large).not.toBe(small)
      p.want({ a: 0 })
      expect(p.src('a')).toBe(small)
      expect(p.asked()).toEqual([])
      await vi.advanceTimersByTimeAsync(1500)
      expect(p.live.has(large)).toBe(false)
      expect([...p.live]).toEqual([small])
      // Panning back immediately has the small thumbnail while upgrading.
      p.want({ a: 2048 })
      expect(p.src('a')).toBe(small)
      expect(p.asked()).toEqual(['a@2048'])
      expect(KEEP_AWAY).toBe(512)
    } finally { vi.useRealTimers() }
  })

  it('never blanks when first loaded past KEEP_AWAY and then panned away, downgrading at low priority', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout'], shouldAdvanceTime: true })
    try {
      const p = setup({ atOnce: 1 })
      p.want({ a: 2048 })
      await p.answer('a', 2048)
      const large = p.src('a')!
      // Pan away from a while b enters view: a keeps showing large (never undefined), and b loads before a's fallback.
      p.want({ a: 0, b: 1024 })
      expect(p.src('a')).toBe(large)
      expect(p.asked()).toEqual(['b@1024'])
      await p.answer('b', 1024)
      // Once in-view work finishes, a fetches KEEP_AWAY, swaps to it, and releases the 2048 copy.
      expect(p.asked()).toEqual([`a@${KEEP_AWAY}`])
      await p.answer('a', KEEP_AWAY)
      const thumb = p.src('a')!
      expect(thumb).not.toBe(large)
      await vi.advanceTimersByTimeAsync(1500)
      expect(p.live.has(large)).toBe(false)
      expect(p.live.has(thumb)).toBe(true)
    } finally { vi.useRealTimers() }
  })

  it('cancels a queued away fallback if the frame pans back into view before it starts', async () => {
    const p = setup({ atOnce: 1 })
    p.want({ a: 2048 })
    await p.answer('a', 2048)
    const large = p.src('a')!
    p.want({ a: 0, b: 1024 })
    expect(p.asked()).toEqual(['b@1024'])
    // a comes back into view before its low-priority fallback gets a slot.
    p.want({ a: 2048, b: 1024 })
    expect(p.src('a')).toBe(large)
    await p.answer('b', 1024)
    expect(p.asked()).toEqual([])
  })

  it('avoids swap thrashing on minor zoom-out when a small fallback is also held, but downgrades without IPC when zoomed far out', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout'], shouldAdvanceTime: true })
    try {
      const p = setup()
      p.want({ a: 512 })
      await p.answer('a', 512)
      const thumb = p.src('a')!
      p.want({ a: 1024 })
      await p.answer('a', 1024)
      const sharp = p.src('a')!
      const changesBefore = p.changes()
      // Minor zoom-out to 512: 1024 still serves 512, so keep showing 1024 with zero src swaps or re-fetches.
      p.want({ a: 512 })
      expect(p.src('a')).toBe(sharp)
      expect(p.changes()).toBe(changesBefore)
      expect(p.asked()).toEqual([])
      // Oscillate back to 1024: still 1024, zero IPC.
      p.want({ a: 1024 })
      expect(p.src('a')).toBe(sharp)
      expect(p.asked()).toEqual([])
      // Zoom far out to 256: 1024 is too big, so immediately switch to the held 512 thumb with zero IPC and release 1024.
      p.want({ a: 256 })
      expect(p.src('a')).toBe(thumb)
      expect(p.asked()).toEqual([])
      await vi.advanceTimersByTimeAsync(1500)
      expect(p.live.has(sharp)).toBe(false)
      expect([...p.live]).toEqual([thumb])
    } finally { vi.useRealTimers() }
  })

  it('reads a picture no bigger than asked for once, whole, and that serves every size after', async () => {
    const p = setup({ edges: { a: 200 } })
    p.want({ a: 256 })
    await p.answer('a', 256)
    for (const size of [512, 1024, 2048, WHOLE]) {
      p.want({ a: size })
      expect(p.asked()).toEqual([])
    }
    // A larger one, focused (whole): read whole once, then kept as it's zoomed out to its own size.
    const q = setup()
    q.want({ b: 2048 })
    await q.answer('b', 2048)
    q.want({ b: WHOLE })
    expect(q.asked()).toEqual(['b@whole'])
    await q.answer('b', WHOLE)
    q.want({ b: WHOLE })
    expect(q.asked()).toEqual([])
  })

  it('reads a few at once, the latest wanted first, and not those no longer wanted by their turn', async () => {
    const p = setup({ atOnce: 1 })
    p.want({ a: 256, b: 256, c: 256 })
    expect(p.asked()).toEqual(['c@256'])
    p.want({ a: 0, b: 512, c: 256 })
    await p.answer('c', 256)
    expect(p.asked()).toEqual(['b@512'])
    await p.answer('b', 512)
    expect(p.asked()).toEqual([])
    // Taken off the canvas: let go of.
    p.want({ c: 256 })
    expect(p.src('b')).toBeUndefined()
  })

  it('says why one could not be read, and tries again when asked to', async () => {
    const p = setup()
    p.want({ a: 256 })
    await p.fail('a', 256, 'the machine went away')
    expect(p.pictures.failed('a.png')).toBe('the machine went away')
    p.want({ a: 256 })
    expect(p.asked()).toEqual([])
    p.pictures.retry()
    expect(p.pictures.failed('a.png')).toBeUndefined()
    expect(p.asked()).toEqual(['a@256'])
    await p.answer('a', 256)
    expect(p.src('a')).toMatch(/^blob:/)
  })

  it('fails a read that never comes, freeing its place for the rest, and reads it again on retry', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout'], shouldAdvanceTime: true })
    try {
      const p = setup({ atOnce: 1 })
      p.want({ a: 256, b: 256 })
      expect(p.asked()).toEqual(['b@256'])
      // b never answers: held its one place, a would never be read.
      await vi.advanceTimersByTimeAsync(READ_TIMEOUT + 10)
      expect(p.pictures.failed('b.png')).toBe('reading it took over 15s')
      expect(p.asked()).toEqual(['b@256', 'a@256'])
      await p.answer('a', 256)
      expect(p.src('a')).toMatch(/^blob:/)
      // Its answer coming after all: nothing made of it.
      const live = p.live.size
      await p.answer('b', 256)
      expect(p.src('b')).toBeUndefined()
      expect(p.live.size).toBe(live)
      p.pictures.retry()
      expect(p.asked()).toEqual(['b@256'])
      await p.answer('b', 256)
      expect(p.src('b')).toMatch(/^blob:/)
    } finally { vi.useRealTimers() }
  })

  it('fails one that never decodes, letting go of what it read', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout'], shouldAdvanceTime: true })
    try {
      const p = setup({ atOnce: 1, timeout: 1000 })
      p.want({ a: 256, b: 256 })
      p.holdDecode(true)
      await p.answer('b', 256)
      expect(p.live.size).toBe(1)
      await vi.advanceTimersByTimeAsync(1010)
      expect(p.pictures.failed('b.png')).toBe('decoding it took over 1s')
      expect(p.live.size).toBe(0)
      expect(p.asked()).toEqual(['a@256'])
    } finally { vi.useRealTimers() }
  })

  it('opens again after close (React StrictMode remount), dropping reads from before', async () => {
    const p = setup()
    p.want({ a: 256 })
    expect(p.asked()).toEqual(['a@256'])
    p.pictures.close()
    p.pictures.open()
    p.want({ a: 256 })
    expect(p.asked()).toEqual(['a@256', 'a@256'])
    // The read started before close lands: ignored, nothing leaked.
    await p.answer('a', 256)
    expect(p.src('a')).toBeUndefined()
    expect(p.live.size).toBe(0)
    // The read started after open lands: drawn.
    await p.answer('a', 256)
    expect(p.src('a')).toMatch(/^blob:/)
    expect(p.live.size).toBe(1)
  })
})
