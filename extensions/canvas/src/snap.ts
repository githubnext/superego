// Snapping things dragged or resized on the board: to what's near them (their edges and centres lined up with another's,
// as Figma's and tldraw's smart guides), else to the grid. Pure: the board gives the rects, the zoom, and whether to;
// what's near is within SNAP_PX on the screen, so it feels the same at every zoom.
import type { Rect } from './model.ts'

/** The grid's step, in world units: the model's gaps (40, 80, 160, 320) are all on it. */
export const GRID = 40
/** How near (screen px) an edge or centre comes to another's before it's lined up with it. */
export const SNAP_PX = 6

/** A guide drawn while a snap holds: a line at `at` along `axis` ('x': upright, at x = at), from `from` to `to` across. */
export type Guide = { axis: 'x' | 'y'; at: number; from: number; to: number }

export type SnapOptions = {
  /** The view's zoom: SNAP_PX is in screen px. */
  z: number
  /** Snap to the grid where nothing's near (its step), or not. */
  grid?: number | false
}

const xs = (r: Rect) => [r.x, r.x + r.w / 2, r.x + r.w]
const ys = (r: Rect) => [r.y, r.y + r.h / 2, r.y + r.h]
const EPS = 0.5

/** The nearest of `mine` to any of `theirs`, within `reach`: how far to move to it. */
function nearest(mine: number[], theirs: number[], reach: number): number | undefined {
  let best: number | undefined
  for (const m of mine) for (const t of theirs) {
    const d = t - m
    if (Math.abs(d) <= reach && (best === undefined || Math.abs(d) < Math.abs(best))) best = d
  }
  return best
}

/** The guides for `r` where it's lined up (along `axis`) with any of `others`: one per line, spanning all it lines up. */
export function guidesFor(r: Rect, others: Rect[], axis: 'x' | 'y'): Guide[] {
  const along = axis === 'x' ? xs : ys
  const span = (q: Rect): [number, number] => axis === 'x' ? [q.y, q.y + q.h] : [q.x, q.x + q.w]
  const lines = new Map<number, [number, number]>()
  for (const at of along(r)) {
    for (const o of others) {
      if (!along(o).some((p) => Math.abs(p - at) < EPS)) continue
      const [a0, a1] = span(r), [b0, b1] = span(o)
      const was = lines.get(at) ?? [a0, a1]
      lines.set(at, [Math.min(was[0], b0), Math.max(was[1], b1)])
    }
  }
  return [...lines].map(([at, [from, to]]) => ({ axis, at, from, to }))
}

/**
 * Where a box being moved snaps (`moving`: where the pointer has it now): on each axis, an edge or centre of it lined
 * up with the nearest edge or centre of `others` within SNAP_PX on the screen; else, given a grid, its top left on the
 * grid. The shift to add, and the guides for what it's lined up with.
 */
export function snapMove(moving: Rect, others: Rect[], { z, grid }: SnapOptions): { dx: number; dy: number; guides: Guide[] } {
  const reach = SNAP_PX / z
  const ax = nearest(xs(moving), others.flatMap(xs), reach)
  const ay = nearest(ys(moving), others.flatMap(ys), reach)
  const onGrid = (v: number) => grid ? Math.round(v / grid) * grid - v : 0
  const dx = ax ?? onGrid(moving.x)
  const dy = ay ?? onGrid(moving.y)
  const at = { ...moving, x: moving.x + dx, y: moving.y + dy }
  return { dx, dy, guides: [...(ax !== undefined ? guidesFor(at, others, 'x') : []), ...(ay !== undefined ? guidesFor(at, others, 'y') : [])] }
}

/**
 * Where a box resized from its bottom right corner snaps (`start` as it was, `w` the width the pointer has it at; its
 * height `ratio` times its width, or as it was): its right edge or, with a ratio, its bottom lined up with the nearest
 * edge or centre of `others` within SNAP_PX on the screen; else, given a grid, its right edge on the grid. No narrower
 * than `least`.
 */
export function snapResize(start: Rect, w: number, others: Rect[], { z, grid, ratio, least = 0 }: SnapOptions & { ratio?: number; least?: number }): { w: number; guides: Guide[] } {
  const reach = SNAP_PX / z
  const heightOf = (w: number) => ratio ? w * ratio : start.h
  const right = start.x + w
  const bx = nearest([right], others.flatMap(xs), reach)
  const by = ratio ? nearest([start.y + heightOf(w)], others.flatMap(ys), reach) : undefined
  let out = w
  let axis: 'x' | 'y' | undefined
  if (bx !== undefined && (by === undefined || Math.abs(bx) <= Math.abs(by))) { out = w + bx; axis = 'x' }
  else if (by !== undefined) { out = w + by / ratio!; axis = 'y' }
  else if (grid) out = Math.round(right / grid) * grid - start.x
  if (out < least) return { w: Math.max(least, w), guides: [] }
  if (!axis) return { w: out, guides: [] }
  const r = { ...start, w: out, h: heightOf(out) }
  // Only the edge that was pulled: the left and top stay where they were, lined up or not.
  const edge = axis === 'x' ? r.x + r.w : r.y + r.h
  return { w: out, guides: guidesFor(r, others, axis).filter((g) => Math.abs(g.at - edge) < EPS) }
}

/**
 * The dot grid drawn at zoom `z`: its step on the screen (px) and a coarser one five times it, the finer fading out as
 * its dots crowd together (fully there from 16px apart, gone at 8) and giving way to the next as it does.
 */
export function gridLevels(z: number, step = GRID): { fine: number; coarse: number; fade: number } {
  let fine = step * z
  while (fine < 8) fine *= 5
  return { fine, coarse: fine * 5, fade: Math.min(1, Math.max(0, (fine - 8) / 8)) }
}
