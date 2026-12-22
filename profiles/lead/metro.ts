// Metro's wires (the board's rails), worked out from where its nodes sit: pure, so a test checks the geometry, and
// board.tsx draws what it answers in one SVG under the rows. Drawn precisely:
// - every node's centre is on whole pixels (the board nudges each onto them before asking), so every coordinate is an
//   integer and every rail centred;
// - a node sits on its track's centre;
// - one branch shape and one merge shape, the same height for every lane: a branch leaves the Now node at an angle of
//   its own (never along main) and lands vertical on its track; a merge leaves its track vertical and enters its node
//   at an angle of its own. The lanes at a node share out 70°..20°, the inner track steepest, so they part at once;
// - a dashed or dotted wire is fitted between its two nodes' rings, so it starts and ends on a whole dash (or dot)
//   touching each, never a stub; where three or more merge into one node, they stop a dash short of its ring, so their
//   ends don't bunch in it; and two rings too close for a dash between them have no wire.
import type { Edge, EdgeKind, Mark, Row } from './graph.ts'

/**
 * Metro's numbers, in one place so they can be tuned (and a tuned set passed in: every function here takes one).
 * mainX: main's centre from the gutter's left edge. height/compact: the tallest a branch or merge is, from its node to
 * where it meets its track, and the least it shrinks to where rows are close. reach: how far the handle at a node
 * reaches, at the lane's angle; handle: the one at the track, straight along it. steep/shallow: the angles (degrees
 * from the horizontal) the lanes at a node share out, the inner track steepest; single: one lane's. dash: a dash's
 * length, period: a dash and its gap. firstTrack: track 1's centre right of main's; pitch: between tracks after it,
 * crowdedPitch from crowdedFrom tracks. gutterPad: from the outer track's centre to the rows' text. ring: how far each
 * mark knocks the rails out around its centre: as far as its glyph's ring, so a rail meets the ring itself with no halo.
 */
export type MetroParams = {
  mainX: number; height: number; compact: number; reach: number; handle: number
  steep: number; shallow: number; single: number; dash: number; period: number
  firstTrack: number; pitch: number; crowdedPitch: number; crowdedFrom: number; gutterPad: number
  ring: Record<Mark | 'now' | 'more', number>
}

export const METRO: MetroParams = {
  mainX: 18, height: 48, compact: 32, reach: 14, handle: 12, steep: 70, shallow: 20, single: 45, dash: 4, period: 8,
  firstTrack: 16, pitch: 16, crowdedPitch: 13, crowdedFrom: 5, gutterPad: 20,
  ring: {
    working: 5.5, asks: 5.5, stalled: 5.5, scheduled: 5.5, gate: 5.5, now: 5.5, failed: 5,
    planned: 3.5, queued: 3.5, more: 3.5, ready: 3, landed: 6, done: 6, decided: 6, dropped: 2, archived: 2, away: 2,
  },
}
/** Main's centre from the gutter's left edge. */
export const MAIN_X = METRO.mainX
export const RING = METRO.ring

/**
 * Where the rows go across: how many tracks the graph draws, each track's centre (`col`), the gutter every row's text
 * starts at (one column: history's, Now's, the lanes' and the plan's, clear of the outer track), and the last row on a
 * track before a merge (`beforeMerge`).
 */
export function layoutOf(rows: readonly Row[], edges: readonly Edge[], p: MetroParams = METRO) {
  const lastTrack = rows.findLast((r) => r.track > 0)
  const tracks = lastTrack?.track ?? 0
  const pitch = tracks >= p.crowdedFrom ? p.crowdedPitch : p.pitch
  const col = (track: number) => p.mainX + (track ? p.firstTrack + (track - 1) * pitch : 0)
  const merges = edges.some((e) => e.shape === 'merge')
  const beforeMerge = tracks > 1 && merges ? lastTrack : undefined
  return { tracks, col, gutter: col(tracks) + p.gutterPad, beforeMerge }
}

/** A node as placed: its centre, on whole pixels, and its ring. */
export type Placed = { x: number; y: number; r: number }
export type Wire = { kind: EdgeKind; d: string; dash?: string; offset?: number }

type Pt = [number, number]
type Seg = { to: Pt } | { c1: Pt; c2: Pt; to: Pt }

/** A path from `start` through `segs`: its `d`, and its length (a curve's measured along it). */
function path(start: Pt, segs: Seg[]) {
  let d = `M${start[0]} ${start[1]}`
  let length = 0
  let at = start
  for (const s of segs) {
    if ('c1' in s) {
      d += `C${s.c1[0]} ${s.c1[1]} ${s.c2[0]} ${s.c2[1]} ${s.to[0]} ${s.to[1]}`
      length += cubicLength(at, s.c1, s.c2, s.to)
    } else {
      d += s.to[0] === at[0] ? `V${s.to[1]}` : s.to[1] === at[1] ? `H${s.to[0]}` : `L${s.to[0]} ${s.to[1]}`
      length += Math.hypot(s.to[0] - at[0], s.to[1] - at[1])
    }
    at = s.to
  }
  return { d, length }
}

function cubicLength(a: Pt, b: Pt, c: Pt, d: Pt, steps = 64) {
  let length = 0
  let last = a
  for (let i = 1; i <= steps; i++) {
    const t = i / steps, u = 1 - t
    const p: Pt = [
      u * u * u * a[0] + 3 * u * u * t * b[0] + 3 * u * t * t * c[0] + t * t * t * d[0],
      u * u * u * a[1] + 3 * u * u * t * b[1] + 3 * u * t * t * c[1] + t * t * t * d[1],
    ]
    length += Math.hypot(p[0] - last[0], p[1] - last[1])
    last = p
  }
  return length
}

const round = (n: number) => Math.round(n * 1000) / 1000

/** The handle at a node for the `i`th of `of` lanes there: steep..shallow from the horizontal, the first steepest. */
function out(i: number, of: number, reach: number, p: MetroParams): Pt {
  const a = ((of === 1 ? p.single : p.steep - ((p.steep - p.shallow) * i) / (of - 1)) * Math.PI) / 180
  return [Math.round(reach * Math.cos(a)), Math.round(reach * Math.sin(a))]
}

/**
 * A dashed or dotted wire's dashes, fitted between the rings of the nodes it joins (`from` and `to` out from their
 * centres); none when there's no room for one dash.
 */
function fit(kind: EdgeKind, length: number, from: number, to: number, { dash: DASH, period }: MetroParams): Pick<Wire, 'dash' | 'offset'> | undefined {
  const span = length - from - to
  if (span < DASH) return undefined
  if (kind === 'soft') {
    const run = span - 2, n = Math.max(2, Math.round(run / 6) + 1)
    return { dash: `0 ${round(run / (n - 1))}`, offset: round(-(from + 1)) }
  }
  const n = Math.max(1, Math.round((span + DASH) / period)), gap = n > 1 ? (span - n * DASH) / (n - 1) : span
  return { dash: `${DASH} ${round(Math.max(0, gap))}`, offset: round(-from) }
}

/** Fit the fan between the nearest nodes, leaving a vertical run before the first mark. */
export function wiresOf(edges: readonly Edge[], at: ReadonlyMap<string, Placed>, p: MetroParams = METRO): Wire[] {
  const placed = edges.flatMap((e) => {
    const from = at.get(e.from), to = at.get(e.to)
    return from && to ? [{ ...e, a: from, b: to }] : []
  })
  const spans = placed.filter((e) => e.shape === 'branch' || e.shape === 'merge').map((e) => e.b.y - e.a.y)
  const room = Math.min(...spans)
  const H = Math.min(room, p.height, Math.max(p.compact, room - 10))
  const K = Math.round(p.handle * H / p.compact)
  const reach = Math.round(p.reach * H / p.compact)
  const branches = placed.filter((e) => e.shape === 'branch').sort((p, q) => p.b.x - q.b.x)
  const mergesInto = (to: string) => placed.filter((e) => e.shape === 'merge' && e.to === to).sort((p, q) => p.a.x - q.a.x)

  const wires: Wire[] = []
  for (const e of placed) {
    const { a, b } = e
    let shape: { d: string; length: number }
    let short = 0
    if (e.shape === 'branch') {
      const [dx, dy] = out(branches.indexOf(e), branches.length, reach, p)
      shape = path([a.x, a.y], [{ c1: [a.x + dx, a.y + dy], c2: [b.x, a.y + H - K], to: [b.x, a.y + H] }, { to: [b.x, b.y] }])
    } else if (e.shape === 'merge') {
      const into = mergesInto(e.to)
      if (into.length > 2) short = p.dash
      const [dx, dy] = out(into.indexOf(e), into.length, reach, p)
      shape = path([a.x, a.y], [{ to: [a.x, b.y - H] }, { c1: [a.x, b.y - H + K], c2: [b.x + dx, b.y - dy], to: [b.x, b.y] }])
    } else shape = path([a.x, a.y], [{ to: [b.x, b.y] }])
    if (e.kind === 'next' || e.kind === 'soft') {
      const dashes = fit(e.kind, shape.length, a.r, b.r + short, p)
      if (dashes) wires.push({ kind: e.kind, d: shape.d, ...dashes })
    } else wires.push({ kind: e.kind, d: shape.d })
  }
  return wires
}
