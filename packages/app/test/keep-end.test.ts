// A transcript kept at its end (keep-end.ts): opened, it lands there at once, however its height settles as it draws;
// once landed, a lot arriving is glided to, and growth followed on to the end; scrolled up, however little and whatever
// it was doing, it stays where it was put until it's scrolled back to its end.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { endKeeper, LAND_MAX_MS, LAND_MS } from '../src/renderer/keep-end.ts'

const FRAME = 16
beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('requestAnimationFrame', (step: (now: number) => void) => setTimeout(() => step(performance.now()), FRAME))
  vi.stubGlobal('cancelAnimationFrame', clearTimeout)
})
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })

/** A scroller 600 high, laid out as a browser does: never scrolled past its end, brought up to it as it shrinks. */
function scroller() {
  let top = 0
  const el = {
    scrollHeight: 600,
    clientHeight: 600,
    style: { overflowAnchor: '' },
    get scrollTop() { return top = Math.min(top, el.scrollHeight - el.clientHeight) },
    set scrollTop(to: number) { top = Math.max(0, Math.min(to, el.scrollHeight - el.clientHeight)) },
  }
  return el
}
const fromEnd = (el: ReturnType<typeof scroller>) => el.scrollHeight - el.scrollTop - el.clientHeight

function keeping({ motion = true } = {}) {
  const el = scroller()
  const keep = endKeeper(el, { motion: () => motion })
  const grow = (to: number) => { el.scrollHeight = to; keep.resized() }
  /** The user scrolls, by `px`: heard as the browser says so. */
  const scroll = (px: number) => { el.scrollTop += px; keep.scrolled() }
  /** The next `n` frames: a scroll the last one made is heard, then what's to move moves. */
  const frames = (n = 1) => { for (let i = 0; i < n; i++) { keep.scrolled(); vi.advanceTimersByTime(FRAME) } }
  return { el, keep, grow, scroll, frames }
}

/** Opened at 3000 high, and landed. */
function landed(options?: { motion?: boolean }) {
  const k = keeping(options)
  k.keep.drawn()
  k.grow(3_000)
  vi.advanceTimersByTime(LAND_MS)
  return k
}

it('opens a long thread at its end at once, as its entries draw and their heights settle', () => {
  const { el, keep, grow } = keeping()
  // Loading…, then its entries all at once: there, not glided to from the top.
  grow(620)
  keep.drawn()
  grow(9_000)
  expect(fromEnd(el)).toBe(0)
  // Its pictures loading and previews settling, larger and smaller, after the first paint: still at its end.
  vi.advanceTimersByTime(LAND_MS - 100)
  grow(9_400)
  expect(fromEnd(el)).toBe(0)
  vi.advanceTimersByTime(LAND_MS - 100)
  grow(9_250)
  expect(fromEnd(el)).toBe(0)
  expect(keep.landed).toBe(false)
  vi.advanceTimersByTime(LAND_MS)
  expect(keep.landed).toBe(true)
  expect(keep.pinned).toBe(true)
})

it('lands even while a run streams in as it opens', () => {
  const { keep, grow } = keeping()
  keep.drawn()
  for (let t = 0; t < LAND_MAX_MS; t += 100) { grow(2_000 + t); vi.advanceTimersByTime(100) }
  expect(keep.landed).toBe(true)
})

it('once landed, glides to a card arriving, on to the end as more comes', () => {
  const { el, keep, grow, frames } = landed()
  // A little at once: jumped.
  grow(3_020)
  expect(fromEnd(el)).toBe(0)
  // A card: glided to.
  grow(3_420)
  expect(fromEnd(el)).toBe(400)
  frames()
  expect(fromEnd(el)).toBeGreaterThan(200)
  expect(fromEnd(el)).toBeLessThan(400)
  // More comes while gliding: the glide goes on to the new end.
  const at = el.scrollTop
  grow(3_440)
  expect(el.scrollTop).toBe(at)
  frames(60)
  expect(fromEnd(el)).toBe(0)
  expect(keep.pinned).toBe(true)
  grow(3_450)
  expect(fromEnd(el)).toBe(0)
})

it.each([1, 3, 30, 300])('streaming, scrolled up %i px: stays there as more comes', (px) => {
  const { el, keep, grow, scroll, frames } = landed()
  for (let height = 3_020; height <= 3_200; height += 20) { grow(height); frames() }
  expect(keep.pinned).toBe(true)
  scroll(-px)
  expect(keep.pinned).toBe(false)
  const at = el.scrollTop
  for (let height = 3_220; height <= 4_000; height += 20) { grow(height); frames() }
  expect(el.scrollTop).toBe(at)
})

it.each([1, 3, 30, 300])('gliding while it streams, scrolled up %i px: the glide ends there', (px) => {
  const { el, keep, grow, scroll, frames } = landed()
  grow(3_900)
  frames(3)
  scroll(-px)
  expect(keep.pinned).toBe(false)
  const at = el.scrollTop
  for (let height = 3_920; height <= 4_600; height += 20) { grow(height); frames() }
  expect(el.scrollTop).toBe(at)
})

it('scrolled up between frames, not said yet: neither the next step nor growth takes it back down', () => {
  for (const next of ['step', 'growth'] as const) {
    const { el, keep, grow, frames } = landed()
    grow(3_900)
    frames(3)
    el.scrollTop -= 5
    const at = el.scrollTop
    if (next === 'step') vi.advanceTimersByTime(FRAME)
    else grow(3_910)
    expect(el.scrollTop).toBe(at)
    expect(keep.pinned).toBe(false)
  }
})

const ORDERS = [['scrolled', 'resized'], ['resized', 'scrolled']] as const

it('follows again only once scrolled back to its end, whichever is heard first', () => {
  for (const order of ORDERS) {
    const { el, keep, grow, scroll } = landed()
    scroll(-60)
    scroll(40)
    expect(keep.pinned).toBe(false)
    grow(3_020)
    expect(fromEnd(el)).toBe(40)
    // To its end, moved on by as much as came in under it.
    el.scrollHeight = 3_050
    el.scrollTop += 70
    for (const heard of order) keep[heard]()
    expect(keep.pinned).toBe(true)
    grow(3_080)
    expect(fromEnd(el)).toBe(0)
  }
})

// Heard alike, so taken alike: moved down to where its end was, short of where it is.
it.each([299, 300, 301])('scrolled up 300 px, kept in place by the browser as a picture above grows %i: not back at its end', (px) => {
  for (const below of [0, 37]) for (const order of ORDERS) {
    const { el, keep, grow, scroll } = landed()
    scroll(-300)
    el.scrollHeight += px + below
    el.scrollTop += px
    for (const heard of order) keep[heard]()
    expect(keep.pinned).toBe(false)
    expect(fromEnd(el)).toBe(300 + below)
    const at = el.scrollTop
    grow(el.scrollHeight + 20)
    expect(el.scrollTop).toBe(at)
    // Scrolled on to its end from there: followed.
    scroll(fromEnd(el))
    expect(keep.pinned).toBe(true)
  }
})

it('scrolled to where its end was, more in under it since: followed once scrolled on to its end', () => {
  for (const order of ORDERS) {
    const { el, keep, grow, scroll } = landed()
    scroll(-300)
    el.scrollTop += 300
    el.scrollHeight += 37
    for (const heard of order) keep[heard]()
    expect(keep.pinned).toBe(false)
    expect(fromEnd(el)).toBe(37)
    // The scroll goes on, more still coming in: short of its end, then there.
    scroll(20)
    grow(3_057)
    expect(keep.pinned).toBe(false)
    scroll(50)
    expect(keep.pinned).toBe(true)
    grow(3_077)
    expect(fromEnd(el)).toBe(0)
  }
})

it("leaves its place to the browser's anchoring only while it isn't followed", () => {
  const { el, keep, grow, scroll } = landed()
  const anchored = () => el.style.overflowAnchor === 'auto'
  expect(anchored()).toBe(false)
  scroll(-60)
  expect(anchored()).toBe(true)
  scroll(60)
  expect(anchored()).toBe(false)
  keep.release()
  expect(anchored()).toBe(true)
  keep.rejoin()
  expect(anchored()).toBe(false)
  scroll(-60)
  keep.toEnd()
  expect(anchored()).toBe(false)
  grow(3_020)
  expect(anchored()).toBe(false)
})

it('scrolled up a little, moved down by the browser with what grew above: not back at its end', () => {
  for (const heard of ['scrolled', 'resized'] as const) {
    const { el, keep, scroll } = landed()
    scroll(-60)
    el.scrollHeight += 300
    el.scrollTop += 300
    keep[heard]()
    keep.scrolled()
    expect(keep.pinned).toBe(false)
    expect(fromEnd(el)).toBe(60)
  }
})

it("shrinking isn't scrolling up, nor back to its end", () => {
  const { el, keep, grow, scroll } = landed()
  grow(2_800)
  keep.scrolled()
  expect(keep.pinned).toBe(true)
  // Taken for shrinking even as it's heard once it has grown back.
  grow(2_830)
  keep.scrolled()
  expect(fromEnd(el)).toBe(0)
  expect(keep.pinned).toBe(true)
  scroll(-10)
  grow(2_810)
  keep.scrolled()
  expect(fromEnd(el)).toBe(0)
  expect(keep.pinned).toBe(false)
})

it('its viewport grown, brought up to its new end: still followed, its scroll heard before the resize or after', () => {
  for (const order of ORDERS) {
    const { el, keep, grow } = landed()
    el.clientHeight += 200
    for (const heard of order) {
      keep[heard]()
      expect(fromEnd(el)).toBe(0)
      expect(keep.pinned).toBe(true)
    }
    grow(3_020)
    expect(fromEnd(el)).toBe(0)
  }
})

it('its viewport grown and more in under it since, before either is heard: still followed', () => {
  for (const heard of ['scrolled', 'resized'] as const) {
    const { el, keep } = landed()
    el.clientHeight += 200
    // Laid out between frames: brought up to its end then, not down to where that is by the time it's heard.
    expect(el.scrollTop).toBe(2_200)
    el.scrollHeight += 100
    keep[heard]()
    expect(keep.pinned).toBe(true)
  }
})

it('its viewport shrunk (the keyboard up), and grown back: still at its end', () => {
  const { el, keep } = landed()
  for (const px of [-300, 300]) {
    el.clientHeight += px
    keep.resized()
    keep.scrolled()
    vi.advanceTimersByTime(1_000)
    expect(fromEnd(el)).toBe(0)
    expect(keep.pinned).toBe(true)
  }
})

it('its viewport grown as it was scrolled up: still where it was put, whichever is heard first', () => {
  for (const heard of ['scrolled', 'resized'] as const) {
    const { el, keep, grow } = landed()
    el.scrollTop -= 230
    el.clientHeight += 200
    keep[heard]()
    expect(keep.pinned).toBe(false)
    grow(3_020)
    expect(fromEnd(el)).toBe(50)
  }
})

it('less than a pixel up is rounding, but a slow scroll up of as little adds up', () => {
  const { el, keep, scroll } = landed()
  scroll(-0.5)
  expect(keep.pinned).toBe(true)
  scroll(-0.5)
  expect(keep.pinned).toBe(false)
  expect(fromEnd(el)).toBe(1)
})

it('pulled past its end (touch), it springs back still followed', () => {
  const { el, keep } = landed()
  const past = vi.spyOn(el, 'scrollTop', 'get')
  for (const top of [2_430, 2_410, 2_400]) { past.mockReturnValue(top); keep.scrolled() }
  expect(keep.pinned).toBe(true)
})

it('released for history opened, it is followed again if closing that left it at its end', () => {
  const { el, keep, grow, scroll } = landed()
  keep.release()
  grow(4_000)
  expect(fromEnd(el)).toBe(1_000)
  grow(3_000)
  expect(keep.pinned).toBe(false)
  keep.rejoin()
  expect(keep.pinned).toBe(true)
  scroll(-10)
  keep.rejoin()
  expect(keep.pinned).toBe(false)
})

it('scrolled up as it opens, stays there; Jump to bottom glides back and follows again', () => {
  const { el, keep, grow, scroll, frames } = keeping()
  keep.drawn()
  grow(5_000)
  scroll(-4_300)
  grow(5_200)
  expect(el.scrollTop).toBe(100)
  vi.advanceTimersByTime(LAND_MS)
  keep.toEnd()
  expect(keep.pinned).toBe(true)
  // Its first steps down are far from the end: still followed.
  frames()
  expect(fromEnd(el)).toBeGreaterThan(1_000)
  expect(keep.pinned).toBe(true)
  frames(80)
  expect(fromEnd(el)).toBe(0)
  grow(5_210)
  expect(fromEnd(el)).toBe(0)
})

it('released or stopped, a glide goes no further', () => {
  for (const end of ['release', 'stop'] as const) {
    const { el, keep, grow, frames } = landed()
    grow(3_900)
    frames(3)
    keep[end]()
    const at = el.scrollTop
    frames(20)
    expect(el.scrollTop).toBe(at)
  }
})

it('with motion reduced, jumps rather than glides', () => {
  const { el, keep, grow } = landed({ motion: false })
  grow(4_000)
  expect(fromEnd(el)).toBe(0)
  keep.release()
  grow(5_000)
  keep.toEnd()
  expect(fromEnd(el)).toBe(0)
})
