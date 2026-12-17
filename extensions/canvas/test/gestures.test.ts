import { describe, expect, it } from 'vitest'
import { afterPinchGesture, anchorOf, detectDoubleTap, DOUBLE_TAP, frameAt, IDLE, normRect, smoothPath } from '../src/gestures.ts'
import type { Item } from '../src/model.ts'
import type { Frame, Round } from '../src/shared.ts'

const frame = (id: string, x: number, y: number, w = 100, h = 100): Item => {
  const f: Frame = { id, letter: 'A', label: id, url: '', viewport: { width: w, height: h }, scheme: 'light' }
  const round: Round = { id: 'r1', n: 1, kind: 'Directions', at: 0, cards: [], frames: [f] }
  return { kind: 'frame', key: `f:${id}`, id, round, frame: f, rect: { x, y, w, h } }
}

describe('afterPinchGesture', () => {
  const box = { left: 10, top: 20 }

  it('returns idle when no pointers remain', () => {
    expect(afterPinchGesture(new Map(), box)).toBe(IDLE)
  })

  it('transitions to pan when one pointer remains', () => {
    expect(afterPinchGesture(new Map([[2, { x: 100, y: 200 }]]), box)).toEqual({
      kind: 'pan', id: 2, sx: 100, sy: 200, lx: 100, ly: 200, moved: true,
    })
  })

  it('stays in pinch when two or more pointers remain', () => {
    expect(afterPinchGesture(new Map([[1, { x: 10, y: 20 }], [2, { x: 110, y: 20 }]]), box)).toEqual({
      kind: 'pinch', mx: 50, my: 0, dist: 100,
    })
  })
})

describe('detectDoubleTap', () => {
  it('detects a second tap on the same key within time and distance thresholds', () => {
    const first = detectDoubleTap(undefined, { key: 'f:r1a', at: 1000, x: 50, y: 50 })
    expect(first.twice).toBe(false)
    expect(first.next).toEqual({ key: 'f:r1a', at: 1000, x: 50, y: 50 })

    const second = detectDoubleTap(first.next, { key: 'f:r1a', at: 1000 + DOUBLE_TAP.ms, x: 50 + DOUBLE_TAP.px, y: 50 })
    expect(second).toEqual({ twice: true, next: undefined })
  })

  it('does not trigger across different keys, too late, or too far', () => {
    const prev = { key: 'f:r1a', at: 1000, x: 50, y: 50 }
    expect(detectDoubleTap(prev, { key: 'f:r1b', at: 1100, x: 50, y: 50 }).twice).toBe(false)
    expect(detectDoubleTap(prev, { key: 'f:r1a', at: 1000 + DOUBLE_TAP.ms + 1, x: 50, y: 50 }).twice).toBe(false)
    expect(detectDoubleTap(prev, { key: 'f:r1a', at: 1100, x: 50 + DOUBLE_TAP.px + 1, y: 50 }).twice).toBe(false)
  })
})

describe('gesture geometry helpers', () => {
  it('normalizes reversed marquee/ellipse coordinates', () => {
    expect(normRect({ x0: 100, y0: 80, x1: 20, y1: 10 })).toEqual({ x: 20, y: 10, w: 80, h: 70 })
  })

  it('finds the frame under a point or the nearest within reach', () => {
    const items = [frame('r1a', 0, 0), frame('r1b', 300, 0)]
    expect(frameAt(items, 1, 50, 50)?.id).toBe('r1a')
    expect(frameAt(items, 1, 250, 50)?.id).toBe('r1b')
    expect(frameAt(items, 1, 1000, 1000, 100)).toBeUndefined()
  })

  it('computes pin anchor for note, ellipse, and pen shapes', () => {
    const r = { x: 10, y: 20, w: 100, h: 200 }
    expect(anchorOf({ kind: 'note', x: 0.5, y: 0.25 }, r)).toEqual([60, 70])
    expect(anchorOf({ kind: 'pen', points: [[0, 0], [0.5, 1]] }, r)).toEqual([60, 220])
    const [ex, ey] = anchorOf({ kind: 'ellipse', x: 0, y: 0, w: 1, h: 1 }, r)
    expect(ex).toBeCloseTo(10 + (0.5 + 0.5 * Math.SQRT1_2) * 100, 6)
    expect(ey).toBeCloseTo(20 + (0.5 - 0.5 * Math.SQRT1_2) * 200, 6)
  })

  it('smooths pen paths and thins nearby points', () => {
    expect(smoothPath([])).toBe('')
    expect(smoothPath([[0, 0], [10, 10]])).toBe('M0,0 L10,10')
    expect(smoothPath([[0, 0], [0.5, 0.5], [10, 0], [20, 10]])).toBe('M0,0 Q10,0 15,5 L20,10')
  })
})
