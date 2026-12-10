// A transcript kept at its end (keep-end.ts): opened, it lands there at once, however its height settles as it draws;
// once landed, a lot arriving is glided to, its own glide never taken for the user scrolling away, and growth followed
// on to the end; scrolled up, it stays where it was put.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { endKeeper, LAND_MAX_MS, LAND_MS } from '../src/renderer/keep-end.ts'

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

/** A scroller 600 high: its content's height set by `grow`; a smooth scrollTo recorded, to be stepped by `glideStep`. */
function scroller(height = 600) {
  const el = {
    scrollHeight: height,
    clientHeight: 600,
    top: 0,
    glidingTo: undefined as number | undefined,
    get scrollTop() { return el.top },
    set scrollTop(v: number) { el.top = Math.max(0, Math.min(v, el.scrollHeight - el.clientHeight)); el.glidingTo = undefined },
    scrollTo(options?: ScrollToOptions | number) {
      const { top = 0, behavior } = options as ScrollToOptions
      if (behavior === 'smooth') el.glidingTo = top
      else el.scrollTop = top
    },
  }
  return el
}
type Fake = ReturnType<typeof scroller>
const fromEnd = (el: Fake) => el.scrollHeight - el.top - el.clientHeight

function keeping(el: Fake, motion = true) {
  const keep = endKeeper(el as unknown as HTMLElement, { motion: () => motion })
  const grow = (to: number) => { el.scrollHeight = to; keep.resized() }
  /** A smooth scroll's next step: part of the way to where it's headed. */
  const glideStep = (part = 0.25) => {
    if (el.glidingTo === undefined) return
    const to = el.glidingTo
    el.top = Math.min(el.top + Math.max(1, (to - el.top) * part), to)
    if (el.top >= to) el.glidingTo = undefined
    keep.scrolled()
  }
  return { keep, grow, glideStep }
}

it('opens a long thread at its end at once, as its entries draw and their heights settle', () => {
  const el = scroller()
  const { keep, grow } = keeping(el)
  // Loading…, then its entries all at once: there, not glided to from the top.
  grow(620)
  keep.drawn()
  grow(9_000)
  expect(el.glidingTo).toBeUndefined()
  expect(fromEnd(el)).toBe(0)
  // Its pictures loading and previews settling, larger and smaller, after the first paint: still at its end.
  vi.advanceTimersByTime(LAND_MS - 100)
  grow(9_400)
  expect(fromEnd(el)).toBe(0)
  vi.advanceTimersByTime(LAND_MS - 100)
  grow(9_250)
  expect(fromEnd(el)).toBe(0)
  expect(el.glidingTo).toBeUndefined()
  expect(keep.landed).toBe(false)
  vi.advanceTimersByTime(LAND_MS)
  expect(keep.landed).toBe(true)
  expect(keep.pinned).toBe(true)
})

it('lands even while a run streams in as it opens', () => {
  const el = scroller()
  const { keep, grow } = keeping(el)
  keep.drawn()
  for (let t = 0; t < LAND_MAX_MS; t += 100) { grow(2_000 + t); vi.advanceTimersByTime(100) }
  expect(keep.landed).toBe(true)
})

it('once landed, glides to a card arriving, its own glide keeping it at the end as more comes', () => {
  const el = scroller()
  const { keep, grow, glideStep } = keeping(el)
  keep.drawn()
  grow(3_000)
  vi.advanceTimersByTime(LAND_MS)
  // A little at once: jumped.
  grow(3_020)
  expect(el.glidingTo).toBeUndefined()
  expect(fromEnd(el)).toBe(0)
  // A card: glided to. Its steps on the way are its own, not the user scrolling away.
  grow(3_420)
  expect(el.glidingTo).toBe(2_820)
  glideStep()
  expect(keep.pinned).toBe(true)
  // More comes while gliding: the glide goes on to the new end.
  grow(3_440)
  expect(el.glidingTo).toBe(2_840)
  for (let i = 0; i < 40; i++) glideStep()
  expect(fromEnd(el)).toBe(0)
  expect(keep.pinned).toBe(true)
})

it('lets the user take over a glide by scrolling back up, and stays where it was put as it grows', () => {
  const el = scroller()
  const { keep, grow, glideStep } = keeping(el)
  keep.drawn()
  grow(3_000)
  vi.advanceTimersByTime(LAND_MS)
  grow(3_500)
  glideStep()
  const at = el.top
  el.scrollTop = at - 300
  keep.scrolled()
  expect(keep.pinned).toBe(false)
  grow(4_000)
  expect(el.top).toBe(at - 300)
})

it('scrolled up as it opens, stays there; Jump to bottom glides back and follows again', () => {
  const el = scroller()
  const { keep, grow, glideStep } = keeping(el)
  keep.drawn()
  grow(5_000)
  el.scrollTop = 100
  keep.scrolled()
  grow(5_200)
  expect(el.top).toBe(100)
  vi.advanceTimersByTime(LAND_MS)
  keep.toEnd()
  expect(keep.pinned).toBe(true)
  // Its first steps down are far from the end: still followed.
  glideStep(0.1)
  expect(keep.pinned).toBe(true)
  for (let i = 0; i < 60; i++) glideStep()
  expect(fromEnd(el)).toBe(0)
  grow(5_210)
  expect(fromEnd(el)).toBe(0)
})

it('with motion reduced, jumps rather than glides', () => {
  const el = scroller()
  const { keep, grow } = keeping(el, false)
  keep.drawn()
  grow(3_000)
  vi.advanceTimersByTime(LAND_MS)
  grow(4_000)
  expect(el.glidingTo).toBeUndefined()
  expect(fromEnd(el)).toBe(0)
})
