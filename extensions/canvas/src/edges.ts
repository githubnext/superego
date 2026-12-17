// Edge routing for the free canvas: the lines of what was made from what, along the middles of the gutters between
// things, turning as little as they can, corners rounded. Kept apart from model.ts (layout and edits); no React.
import { boundsOf, GAP, LABEL, labelled, type Rect } from './model.ts'
import type { Canvas } from './shared.ts'

/** The lines of what was made from what, for a group of results that share their sources: the frames it joins, its path. */
export type Edge = { ids: string[]; d: string }
type Pt = [number, number]
/** Lines keep at least this clear of things (world units), down the middle of the gutters between them. */
const MARGIN = 48
/** What a turn costs, in line; and running along or across another group's line. */
const TURN = 400
const APART = 600
/** A group's lines run together: along a stretch one of them has taken, a line costs this share of its length. */
const SHARE = 0.25
/** Corners are rounded up to this (world units): a group's alike, less where a leg is short or a wall near (radius). */
const RADIUS = 200
/** Leaving or reaching a frame by a side not facing the other end costs this (twice, by its back). */
const SIDE = 600
/** Along a gap narrower than this, a line costs as much more as the gap is narrower. */
const NARROW = 2 * GAP
/** Right, left, down, up: `d ^ 1` is the way back. */
const DIRS: Pt[] = [[1, 0], [-1, 0], [0, 1], [0, -1]]

/** A route kept is taken again (on a drop, or when nothing moves) only for one cheaper by this share at least, and TURN more. */
const SHORTER = 0.15
/** A step along the lanes a group's line ran before it was moved costs this share of its length: it keeps its way where it can. */
const KEPT = 0.4
/** An end keeps the side it faced until another's gap is this much wider. */
const STICK = GAP

/** A line's end: a frame (its label's room above it) or a prompt (none). */
type End = { r: Rect; room: number }

/** A group's line between its `from`-th source and its `to`-th result: its corners, from side to side. */
export type Line = { pts: Pt[]; from: number; to: number }
/**
 * A group's lines as routed, before they're drawn (the label's room, the rounded corners): its ends' boxes then (its
 * sources', then its results'), the side each faced, the lines; and the lines as last drawn, set apart from others'
 * (nudge): drawn so again while something else is dragged, never routed from.
 */
export type Route = { ends: Rect[]; faces: number[]; lines: Line[]; drawn?: Line[]; d?: string }
/** Routes kept from one drawing to the next, by group (its sources and results): the board keeps them while it's open. */
export type Kept = Map<string, Route>
/**
 * What to keep the lines from: the routes drawn last (edgesOf leaves the ones it draws now there), and whether something
 * is being moved or resized now. While it is, a group is routed again only where one of its ends moved or its route
 * now runs through something; else (a drop, nothing moving) also where a much shorter way has opened.
 */
export type Keep = { routes: Kept; moving: boolean }
/** An end with its label's room: what a line keeps out of, and leaves from. */
const boxOf = (e: End) => labelled(e.r, e.room)

/**
 * The lines of what was made from what: a prompt from its references and its images from it, an image from its inputs,
 * a round's frames from what it builds on (the frames it names, else the round before's chosen frames). `rectOf` finds
 * frames and prompts by id. Each runs from a side of its source to a side of what was made, along the middles of the
 * gutters between things (never through a frame, its label, a prompt, a note or a head), turning as little as it can,
 * its corners rounded. A group's lines (results that share their sources) share their way as far as they go together,
 * drawn as one path; other groups' keep apart and cross as little as they can. `others`: the notes, stickies and heads to
 * keep clear of. All in world units, whatever the zoom: a line into a frame's top runs to its edge, and the board draws
 * the frame's label over it.
 */
export function edgesOf(canvas: Canvas, rectOf: (id: string) => Rect | undefined, others: Rect[] = [], keep?: Keep): Edge[] {
  const prompts = new Set(canvas.rounds.flatMap((r) => r.prompt ? [r.prompt.id] : []))
  const end = (id: string): End => ({ r: rectOf(id)!, room: prompts.has(id) ? 0 : LABEL })
  const groups: Group[] = []
  const group = (from: string[], to: string[]) => {
    const made = to.filter((id) => rectOf(id))
    const sources = from.filter((id) => rectOf(id) && !made.includes(id))
    if (sources.length && made.length) groups.push({ key: `${sources.join(',')}>${made.join(',')}`, ids: [...sources, ...made], sources: sources.map(end), targets: made.map(end) })
  }
  canvas.rounds.forEach((round, i) => {
    const p = round.prompt
    if (p) {
      // Its references into it, and it into each image its runs made (whatever each was made from then).
      group(p.inputs, [p.id])
      group([p.id], round.frames.filter((f) => f.kind === 'image' && !f.added).map((f) => f.id))
      return
    }
    const chosen = canvas.rounds[i - 1]?.frames.filter((f) => f.pick === 'chosen').map((f) => f.id) ?? []
    const from = round.from?.length ? round.from : chosen
    const byKey = new Map<string, string[]>()
    for (const frame of round.frames) {
      const sources = frame.inputs ?? (frame.kind === 'image' ? [] : from)
      if (sources.length) byKey.set(sources.join(','), [...(byKey.get(sources.join(',')) ?? []), frame.id])
    }
    for (const [k, targets] of byKey) group(k.split(','), targets)
  })
  if (!groups.length) { keep?.routes.clear(); return [] }
  const ends = canvas.rounds.flatMap((r) => [...r.frames.map((f) => f.id), ...(r.prompt ? [r.prompt.id] : [])]).flatMap((id) => rectOf(id) ? [end(id)] : [])
  const walls = [...ends.map(boxOf), ...others]
  const keptOut: (Route | undefined)[] = groups.map((g) => {
    const was = keep?.routes.get(g.key)
    const gEnds = [...g.sources, ...g.targets].map(boxOf)
    return was && was.ends.length === gEnds.length && was.ends.every((r, i) => sameRect(r, gEnds[i]!)) && was.lines.every((l) => clear(l.pts, walls)) ? was : undefined
  })
  // While dragging/resizing, if every group is kept and its drawn path is still clear, nothing needs routing or redrawing.
  if (keep?.moving && keptOut.every((r) => r?.d && r.drawn?.every((l) => clear(l.pts, walls)))) {
    return groups.map((g, k) => ({ ids: g.ids, d: keptOut[k]!.d! }))
  }
  const routes = route(new Grid(walls, ends.map((e) => e.r)), groups, keptOut, keep)
  // While something's dragged, a route kept is drawn as it was (where that still runs through nothing): the others are set apart from it.
  const pinned = groups.map((g, k) => keep?.moving && routes[k] === keep.routes.get(g.key) && routes[k]!.drawn?.every((l) => clear(l.pts, walls)) ? routes[k]!.drawn : undefined)
  const lines = nudge(routes, groups, walls, pinned)
  const out = groups.map((g, k) => {
    const d = pinned[k] && routes[k]!.d ? routes[k]!.d! : draw(lines[k]!, g, walls)
    return { ids: g.ids, d }
  })
  if (keep) {
    keep.routes.clear()
    groups.forEach((g, k) => keep.routes.set(g.key, { ...routes[k]!, drawn: lines[k]!, d: out[k]!.d }))
  }
  return out
}

/** Results that share their sources, joined by one path; `key` names it from one drawing to the next. */
type Group = { key: string; ids: string[]; sources: End[]; targets: End[] }

/**
 * Each group's route. One kept from before (`keep`) is kept as it is, point for point, while its ends are where they
 * were and it runs through nothing; on a drop, or with nothing moving, unless a much shorter way has opened for it
 * (SHORTER). The rest are routed again, one after another, each keeping to the way it ran before where it can (KEPT),
 * and to the sides its ends faced (STICK): a line being dragged doesn't jump between ways about as good.
 */
function route(grid: Grid, groups: Group[], keptOut: (Route | undefined)[], keep?: Keep): Route[] {
  const out = keptOut
  // What's kept is where it is: the others go around it as they would have.
  out.forEach((r, k) => { if (r) grid.mark(r.lines, k) })
  const fresh = (g: Group, k: number, was?: Route): Route => {
    const { lines, faces } = grid.lines(g.sources, g.targets, k, was, keep?.moving)
    return { ends: [...g.sources, ...g.targets].map(boxOf), faces, lines }
  }
  groups.forEach((g, k) => { if (!out[k]) out[k] = fresh(g, k, keep?.routes.get(g.key)) })
  const routes = out as Route[]
  if (!keep || keep.moving) return routes
  // Let go: each kept, against a way found fresh around all the others.
  groups.forEach((g, k) => {
    if (routes[k] !== keep.routes.get(g.key)) return
    grid.unmark()
    routes.forEach((r, j) => { if (j !== k) grid.mark(r.lines, j) })
    const now = fresh(g, k)
    const [a, b] = [price(routes[k]!.lines), price(now.lines)]
    if (now.lines.length === routes[k]!.lines.length && b < a - Math.max(TURN, SHORTER * a)) routes[k] = now
  })
  return routes
}

/** What a route costs, roughly as the search prices it: its length, and TURN a corner. */
const price = (lines: Line[]) => lines.reduce((s, { pts }) => s + pts.reduce((t, p, i) => t + (i ? far(pts[i - 1]!, p) : 0), 0) + TURN * Math.max(0, pts.length - 2), 0)

/**
 * Whether a route kept still runs clear of every wall: its middle well clear (half a MARGIN), its ends' stubs through
 * nothing but what they leave from (and what that was put on by hand).
 */
function clear(pts: Pt[], walls: Rect[]) {
  const pad = MARGIN / 2
  const n = pts.length - 1
  if (n <= 0) return true
  let minX = pts[0]![0], maxX = minX, minY = pts[0]![1], maxY = minY
  for (let i = 1; i <= n; i++) {
    const [x, y] = pts[i]!
    if (x < minX) minX = x; else if (x > maxX) maxX = x
    if (y < minY) minY = y; else if (y > maxY) maxY = y
  }
  const on = (p: Pt, w: Rect) => p[0] >= w.x && p[0] <= w.x + w.w && p[1] >= w.y && p[1] <= w.y + w.h
  for (const w of walls) {
    if (w.x + w.w + pad < minX || w.x - pad > maxX || w.y + w.h + pad < minY || w.y - pad > maxY) continue
    for (let i = 0; i < n; i++) {
      const [p, q] = [pts[i]!, pts[i + 1]!]
      if (i === 0 || i === n - 1) {
        if (!(i === 0 && on(p, w)) && !(i === n - 1 && on(q, w)) && cuts(p, q, w)) return false
      } else if (cuts(p, q, w, pad)) return false
    }
  }
  return true
}

/** Lines of different groups along one lane are set this far apart where the gutter has room (world units). */
const SPREAD = 80
/** A line's end keeps to the middle of its side: this share of the side clear at each corner. */
const PORT_INSET = 0.2

/**
 * A group's stretch along one lane, across axis `ax` (0: running up and down, at x = c; 1: across, at y = c): its
 * lines' segments there (by line and index; `way`, the line whose last it is where it's on its own, else -1), where
 * they turn off it and which way (-1 towards less, +1 more), and how far it may be moved (its ends' sides, short of
 * the legs it turns into).
 */
type Piece = { g: number; way: number; c: number; lo: number; hi: number; segs: { l: number; i: number }[]; turns: { at: number; dir: number }[]; min: number; max: number }

/**
 * Each group's lines as drawn: where different groups' run along one lane (down a gutter, or out of one side of a
 * frame, where they'd meet at its middle), set side by side across it, in the order that crosses least by where each
 * turns off, evenly and centred on the lane, SPREAD apart or as far as the gutter has room for (each line's end still
 * on the middle of its side). Up and down first, then across. Routes are kept from one drawing to the next as they were
 * before this, so this is done again each time, from the same lanes: it doesn't drift.
 */
function nudge(routes: Route[], groups: Group[], walls: Rect[], pinned: (Line[] | undefined)[] = []): Line[][] {
  const out = routes.map((r, k) => (pinned[k] ?? r.lines).map((l) => ({ ...l, pts: l.pts.map(([x, y]): Pt => [x, y]) })))
  spread(out, groups, walls, pinned, 0)
  spread(out, groups, walls, pinned, 1)
  return out
}

/** One pass of nudge: the stretches across axis `ax`, those of groups `pinned` where they are. */
function spread(lines: Line[][], groups: Group[], walls: Rect[], pinned: (Line[] | undefined)[], ax: 0 | 1) {
  const al = (ax ^ 1) as 0 | 1
  // Each group's stretches: its segments on one lane that overlap or meet, moved as one; but where lines from several
  // sources come into their one result at one point, each one's last stretch on its own (they reach it side by side,
  // not meeting at its middle).
  const pieces: Piece[] = []
  lines.forEach((ls, g) => {
    // (Into one result from several sources, each found its own way; into several, the lines are one tree, parting where it does.)
    const one = groups[g]!.targets.length === 1
    const meet = (at: Pt) => ls.filter((l) => far(l.pts.at(-1)!, at) < 0.5).length > 1
    const segs = ls.flatMap(({ pts }, l) => pts.slice(1).flatMap((q, i) => {
      const p = pts[i]!
      const way = one && i === pts.length - 2 && meet(q) ? l : -1
      return Math.abs(p[ax] - q[ax]) < 0.5 && Math.abs(p[al] - q[al]) >= 0.5 ? [{ l, i, way, c: p[ax], lo: Math.min(p[al], q[al]), hi: Math.max(p[al], q[al]) }] : []
    })).sort((a, b) => a.c - b.c || a.way - b.way || a.lo - b.lo)
    let cur: Piece | undefined
    for (const s of segs) {
      if (cur && Math.abs(s.c - cur.c) < 0.5 && s.way === cur.way && s.lo <= cur.hi + 0.5) { cur.hi = Math.max(cur.hi, s.hi); cur.segs.push(s) }
      else pieces.push(cur = { g, way: s.way, c: s.c, lo: s.lo, hi: s.hi, segs: [s], turns: [], min: -Infinity, max: Infinity })
    }
  })
  for (const p of pieces) {
    for (const { l, i } of p.segs) {
      const { pts, from, to } = lines[p.g]![l]!
      for (const [k, n] of [[i, i - 1], [i + 1, i + 2]] as const) {
        const next = pts[n]
        if (next) {
          // Turning off: at most halfway along the leg it turns into (the stretch at its other end may move too).
          const dir = Math.sign(next[ax] - p.c)
          const at = pts[k]![al]
          // (Once, where several of its lines turn off together.)
          if (!p.turns.some((t) => t.dir === dir && Math.abs(t.at - at) < 0.5)) p.turns.push({ at, dir })
          if (dir > 0) p.max = Math.min(p.max, p.c + (next[ax] - p.c) / 2 - 4)
          else p.min = Math.max(p.min, p.c + (next[ax] - p.c) / 2 + 4)
        } else {
          // An end: along the middle of its side.
          const e = k === 0 ? groups[p.g]!.sources[from]! : groups[p.g]!.targets[to]!
          const [lo, len] = ax === 0 ? [e.r.x, e.r.w] : [e.r.y, e.r.h]
          p.min = Math.max(p.min, lo + PORT_INSET * len)
          p.max = Math.min(p.max, lo + (1 - PORT_INSET) * len)
        }
      }
    }
    // (Where it is, at least.)
    p.min = Math.min(p.min, p.c)
    p.max = Math.max(p.max, p.c)
  }
  // Channels: stretches on one lane that overlap, one after another (different groups', or a group's ways into a result).
  pieces.sort((a, b) => a.c - b.c || a.lo - b.lo || a.g - b.g)
  for (let i = 0; i < pieces.length;) {
    let j = i + 1
    let hi = pieces[i]!.hi
    while (j < pieces.length && Math.abs(pieces[j]!.c - pieces[i]!.c) < 0.5 && pieces[j]!.lo < hi - 0.5) hi = Math.max(hi, pieces[j++]!.hi)
    const ch = pieces.slice(i, j)
    i = j
    if (ch.length < 2 || ch.every((p) => pinned[p.g])) continue
    const at = ch.some((p) => pinned[p.g]) ? around(ch.filter((p) => !pinned[p.g]), ch.filter((p) => pinned[p.g]), walls, ax) : place(order(ch), walls, ax)
    if (!at) continue
    at.forEach(([p, v]) => { for (const { l, i } of p.segs) { const pts = lines[p.g]![l]!.pts; pts[i]![ax] = v; pts[i + 1]![ax] = v } })
  }
}

/**
 * A channel's stretches in the order (from less to more) whose turns cross the fewest of the others: a stretch turning
 * off towards another, where that one runs on past, crosses it. Of orders as good, the first by group.
 */
function order(ch: Piece[]): Piece[] {
  /** Whether a turn off at `at` reaches `q` coming from its side `side` (-1 from less): through its middle, or head on into its own turn towards it. */
  const hits = (q: Piece, at: number, side: number) =>
    (at > q.lo + 0.5 && at < q.hi - 0.5) || q.turns.some((t) => Math.abs(t.at - at) < 0.5 && t.dir === side)
  const cross = (a: Piece, b: Piece) =>
    a.turns.filter((t) => t.dir > 0 && hits(b, t.at, -1)).length + b.turns.filter((t) => t.dir < 0 && hits(a, t.at, 1)).length
  const start = [...ch].sort((a, b) => a.g - b.g || a.lo - b.lo)
  const n = start.length
  const costs = start.map((a) => start.map((b) => cross(a, b)))
  const cost = (ix: number[]) => { let c = 0; for (let x = 0; x < n; x++) for (let y = x + 1; y < n; y++) c += costs[ix[x]!]![ix[y]!]!; return c }
  let best = start.map((_, k) => k)
  let low = cost(best)
  if (n <= 6) {
    // Every order (in order, so the first of the best is kept).
    const go = (ix: number[], rest: number[]) => {
      if (!rest.length) { const c = cost(ix); if (c < low) { low = c; best = ix } return }
      for (const k of rest) go([...ix, k], rest.filter((x) => x !== k))
    }
    go([], best)
  } else {
    // Many: swapping neighbours while that crosses less.
    for (let better = true; better;) {
      better = false
      for (let k = 0; k + 1 < n; k++) {
        const [a, b] = [best[k]!, best[k + 1]!]
        if (costs[b]![a]! < costs[a]![b]!) { best = [...best]; best[k] = b; best[k + 1] = a; better = true }
      }
    }
  }
  return best.map((k) => start[k]!)
}

/**
 * Where a channel's stretches go, in order: SPREAD apart (less where the gutter is narrower, as far from its walls as
 * from each other), centred on their lane where each may go. None where they can't be set even a few units apart.
 */
function place(ch: Piece[], walls: Rect[], ax: 0 | 1): [Piece, number][] | undefined {
  const c = ch[0]!.c
  const [L, R] = gutter(ch, walls, ax)
  const n = ch.length
  for (let s = Math.min(SPREAD, (R - L) / (n + 1)); s >= 8; s /= 2) {
    const [b0, b1] = [ch.map((p) => Math.max(p.min, L + s)), ch.map((p) => Math.min(p.max, R - s))]
    const x = ch.map((_, k) => c + (k - (n - 1) / 2) * s)
    // Into bounds, and apart, until both hold.
    for (let round = 0; round < 50; round++) {
      for (let k = 0; k < n; k++) x[k] = Math.min(b1[k]!, Math.max(b0[k]!, x[k]!))
      let moved = false
      for (let k = 0; k + 1 < n; k++) {
        if (x[k + 1]! - x[k]! >= s - 0.01) continue
        const mid = (x[k]! + x[k + 1]!) / 2
        x[k] = mid - s / 2
        x[k + 1] = mid + s / 2
        moved = true
      }
      if (!moved) break
    }
    const fits = x.every((v, k) => v >= b0[k]! - 0.5 && v <= b1[k]! + 0.5 && (k === 0 || v - x[k - 1]! >= s - 0.5))
    if (fits) return ch.map((p, k) => [p, Math.round(x[k]! * 10) / 10])
  }
  return undefined
}

/** A channel's gutter: the nearest walls either side along it (not what its ends are on). */
function gutter(ch: Piece[], walls: Rect[], ax: 0 | 1): [number, number] {
  const c = ch[0]!.c
  const lo = Math.min(...ch.map((p) => p.lo))
  const hi = Math.max(...ch.map((p) => p.hi))
  let [L, R] = [-Infinity, Infinity]
  for (const w of walls) {
    const [w0, w1, a0, a1] = ax === 0 ? [w.x, w.x + w.w, w.y, w.y + w.h] : [w.y, w.y + w.h, w.x, w.x + w.w]
    if (a1 <= lo + 0.5 || a0 >= hi - 0.5) continue
    if (w1 <= c + 0.5) L = Math.max(L, w1)
    else if (w0 >= c - 0.5) R = Math.min(R, w0)
  }
  return [L, R]
}

/**
 * Where a channel's stretches go while something's dragged, around those pinned where they were drawn: each the
 * nearest its lane that's apart from the rest (as place spaces them), where it may go. None where one has no such place.
 */
function around(free: Piece[], fixed: Piece[], walls: Rect[], ax: 0 | 1): [Piece, number][] | undefined {
  const c = free[0]!.c
  const [L, R] = gutter([...free, ...fixed], walls, ax)
  const s = Math.min(SPREAD, (R - L) / (free.length + fixed.length + 1))
  if (s < 8) return undefined
  const taken = fixed.map((p) => p.c)
  const out: [Piece, number][] = []
  for (const p of [...free].sort((a, b) => a.g - b.g || a.lo - b.lo)) {
    let at: number | undefined
    for (let j = 0; j <= 2 * (free.length + fixed.length) && at === undefined; j++) {
      const v = c + (j % 2 ? 1 : -1) * Math.ceil(j / 2) * s
      if (v >= Math.max(p.min, L + s) - 0.5 && v <= Math.min(p.max, R - s) + 0.5 && taken.every((t) => Math.abs(t - v) >= s - 0.5)) at = v
    }
    if (at === undefined) return undefined
    taken.push(at)
    out.push([p, Math.round(at * 10) / 10])
  }
  return out
}

/**
 * A group's lines as drawn: every corner rounded alike (where its lines run together, their curves are one), and a line
 * into a frame's top on through its label's room to the frame (the board draws the label over it, at any zoom).
 */
function draw(lines: Line[], g: Group, walls: Rect[]) {
  const r = radius(lines.map((l) => l.pts), walls)
  return lines.map(({ pts: routed, from, to }) => {
    const pts = [...routed]
    for (const [i, e] of [[0, g.sources[from]!], [pts.length - 1, g.targets[to]!]] as const) {
      if (e.room && Math.abs(pts[i]![1] - (e.r.y - e.room)) < 0.5) pts[i] = [pts[i]![0], e.r.y]
    }
    return smooth(pts, r)
  }).join('')
}

/**
 * How round a group's corners are: RADIUS, less where a leg is shorter (half a leg between two corners, so the curves
 * at its ends don't meet; all of an end's), and less again as far as it takes for every curve to clear the walls (but
 * those its lines leave from and reach). One for all its corners: never a corner tighter on one side than the other,
 * never one rounder than the rest.
 */
function radius(lines: Pt[][], walls: Rect[]) {
  let most = RADIUS
  for (const ps of lines) {
    for (let i = 1; i < ps.length; i++) {
      const corners = (i > 1 ? 1 : 0) + (i < ps.length - 1 ? 1 : 0)
      if (corners) most = Math.min(most, far(ps[i - 1]!, ps[i]!) / corners)
    }
  }
  const on = (p: Pt, w: Rect) => p[0] >= w.x && p[0] <= w.x + w.w && p[1] >= w.y && p[1] <= w.y + w.h
  const near = lines.map((ps) => walls.filter((w) => !on(ps[0]!, w) && !on(ps.at(-1)!, w)))
  const fits = (r: number) => lines.every((ps, k) => {
    for (let i = 1; i < ps.length - 1; i++) {
      const curve = corner(ps[i - 1]!, ps[i]!, ps[i + 1]!, r)
      const pts = Array.from({ length: 9 }, (_, t) => bez(curve, t / 8))
      if (near[k]!.some((w) => pts.some((p, t) => t > 0 && cuts(pts[t - 1]!, p, w)))) return false
    }
    return true
  })
  if (fits(most)) return most
  // The roundest that clears them all, to a unit (a smaller curve stays inside a bigger one's).
  let [lo, hi] = [0, most]
  while (hi - lo > 1) {
    const mid = (lo + hi) / 2
    if (fits(mid)) lo = mid
    else hi = mid
  }
  return lo
}

/**
 * The side of an end facing others (right, left, bottom or top: an index into DIRS): the way they lie from it, across
 * the widest gap between it and them; the side it faced before (`was`) while that's within STICK of the widest.
 */
function facing(e: End, others: End[], was?: number): number {
  const s = boxOf(e)
  const t = boundsOf(others.map(boxOf))
  const gaps = [t.x - (s.x + s.w), s.x - (t.x + t.w), t.y - (s.y + s.h), s.y - (t.y + t.h)]
  const widest = Math.max(...gaps)
  return was !== undefined && gaps[was]! + STICK >= widest ? was : gaps.indexOf(widest)
}

/** Where along a side lines may leave or arrive: its middle, and a quarter in from each corner. */
const ALONG = [0.25, 0.5, 0.75]
/** Leaving or arriving off a side's middle costs this much per unit off it; while dragged, anywhere but where its lines did before, this much more. */
const OFF = 0.5
const STAY = 600
/**
 * An end's ways in and out: right, left, bottom and top (over a frame's label), each at its middle; and on a side not
 * facing the way the other ends lie (`face`), also a quarter in from its corner nearer them (`toward`), so a line
 * that must go around leaves from where it turns (and how far that is off the middle).
 */
const portsOf = ({ r, room }: End, face?: number, toward?: Pt, was: Pt[] = []) => [0, 1, 2, 3].flatMap((dir) => {
  const flat = dir < 2
  const at = (f: number): Pt => flat ? [dir === 0 ? r.x + r.w : r.x, r.y + f * r.h] : [r.x + f * r.w, dir === 2 ? r.y + r.h : r.y - room]
  const quarter = (f: number) => ({ at: at(f), dir, off: Math.abs(f - 0.5) * (flat ? r.h : r.w) })
  const ports = [{ at: at(0.5), dir, off: 0 }]
  if (toward && dir !== face) ports.push(quarter((flat ? toward[1] < r.y + r.h / 2 : toward[0] < r.x + r.w / 2) ? ALONG[0]! : ALONG[2]!))
  // (And one it left by before.)
  for (const f of [ALONG[0]!, ALONG[2]!]) if (!ports.some((p) => far(p.at, at(f)) < 0.5) && was.some((p) => far(p, at(f)) < 0.5)) ports.push(quarter(f))
  return ports
})

/**
 * Lanes to route lines along: across and down the middle of each gap between things' edges (and through frames'
 * middles and quarters, where lines leave them), each crossing a node. A node within MARGIN of a thing is blocked, and so is a step
 * between two nodes that passes within it. Lines are found by Dijkstra over (node, heading), a turn costing TURN.
 */
/** Reusable Grid scratch buffers (synchronous single-threaded routing): avoids multi-MB allocation per pointermove. */
let scratchDist = new Float64Array(0)
let scratchPrev = new Int32Array(0)
let scratchBlocked = new Uint8Array(0)
let scratchStepX = new Uint8Array(0)
let scratchStepY = new Uint8Array(0)
let scratchOwnX = new Int32Array(0)
let scratchOwnY = new Int32Array(0)
let scratchWasX = new Uint8Array(0)
let scratchWasY = new Uint8Array(0)

function borrowGridBuffers(cells: number) {
  if (scratchBlocked.length < cells) {
    const cap = Math.max(cells, scratchBlocked.length * 2)
    scratchBlocked = new Uint8Array(cap)
    scratchStepX = new Uint8Array(cap)
    scratchStepY = new Uint8Array(cap)
    scratchOwnX = new Int32Array(cap)
    scratchOwnY = new Int32Array(cap)
    scratchWasX = new Uint8Array(cap)
    scratchWasY = new Uint8Array(cap)
  }
  const states = cells * 4 + 1
  if (scratchDist.length < states) {
    const cap = Math.max(states, scratchDist.length * 2)
    scratchDist = new Float64Array(cap).fill(Infinity)
    scratchPrev = new Int32Array(cap).fill(-1)
  }
  scratchBlocked.fill(0, 0, cells)
  scratchStepX.fill(0, 0, cells)
  scratchStepY.fill(0, 0, cells)
  scratchOwnX.fill(-1, 0, cells)
  scratchOwnY.fill(-1, 0, cells)
  scratchWasX.fill(0, 0, cells)
  scratchWasY.fill(0, 0, cells)
  return {
    blocked: scratchBlocked, stepX: scratchStepX, stepY: scratchStepY,
    ownX: scratchOwnX, ownY: scratchOwnY, wasX: scratchWasX, wasY: scratchWasY,
    dist: scratchDist, prev: scratchPrev,
  }
}

/** First index in sorted `vs` with `vs[i] >= v`. */
function lowerBound(vs: number[], v: number) {
  let lo = 0, hi = vs.length
  while (lo < hi) { const m = (lo + hi) >> 1; if (vs[m]! < v) lo = m + 1; else hi = m }
  return lo
}

class Grid {
  xs: number[]
  ys: number[]
  /** How dear a step along each lane is, per unit (along a narrow gap, dearer). */
  wx: Float64Array
  wy: Float64Array
  nx: number
  cells: number
  blocked: Uint8Array
  /** Steps right from a node (to the next x) and down from it (to the next y): blocked, and which group's line takes them (-1 none, -2 several). */
  stepX: Uint8Array
  stepY: Uint8Array
  ownX: Int32Array
  ownY: Int32Array
  /** Steps along the way the group being routed ran before (1), which it keeps to where it can. */
  wasX: Uint8Array
  wasY: Uint8Array
  /** Dijkstra's costs and ways back, by state (node × heading, and one past for arriving). */
  dist: Float64Array
  prev: Int32Array

  walls: Rect[]

  /** `walls`: what lines keep out of; `ends`: what they leave and reach, lanes through each one's middle and quarters (ALONG). */
  constructor(walls: Rect[], ends: Rect[]) {
    this.walls = walls
    /** Lanes down the middle of each gap (and through frames' middles and quarters), and how dear each is along. */
    const lanes = (edges: number[], through: number[]): [number[], Float64Array] => {
      const e = [...new Set(edges.map((v) => Math.round(v)))].sort((a, b) => a - b)
      const at = new Map<number, number>([[e[0]! - 4 * MARGIN, 1], [e.at(-1)! + 4 * MARGIN, 1], ...through.map((v) => [v, 1] as [number, number])])
      for (let i = 1; i < e.length; i++) {
        const [lo, hi] = [e[i - 1]!, e[i]!]
        const mid = (lo + hi) / 2
        // A narrow gap (a gutter between a row's frames) is dearer than a wide one (between rows).
        at.set(mid, Math.max(1, NARROW / (hi - lo)))
      }
      const vs = [...at.keys()].sort((a, b) => a - b)
      return [vs, Float64Array.from(vs, (v) => at.get(v)!)]
    }
    ;[this.xs, this.wx] = lanes(walls.flatMap((r) => [r.x, r.x + r.w]), ends.flatMap((r) => ALONG.map((f) => r.x + f * r.w)))
    ;[this.ys, this.wy] = lanes(walls.flatMap((r) => [r.y, r.y + r.h]), ends.flatMap((r) => ALONG.map((f) => r.y + f * r.h)))
    const [nx, ny] = [this.xs.length, this.ys.length]
    const cells = nx * ny
    this.nx = nx
    this.cells = cells
    const buf = borrowGridBuffers(cells)
    this.blocked = buf.blocked
    this.stepX = buf.stepX
    this.stepY = buf.stepY
    this.ownX = buf.ownX
    this.ownY = buf.ownY
    this.wasX = buf.wasX
    this.wasY = buf.wasY
    this.dist = buf.dist
    this.prev = buf.prev
    /** The first index whose lane is past `v`. */
    const after = (vs: number[], v: number) => { let lo = 0, hi = vs.length; while (lo < hi) { const m = (lo + hi) >> 1; if (vs[m]! > v) hi = m; else lo = m + 1 } return lo }
    const before = (vs: number[], v: number) => { let lo = 0, hi = vs.length; while (lo < hi) { const m = (lo + hi) >> 1; if (vs[m]! < v) lo = m + 1; else hi = m } return lo - 1 }
    for (const w of walls) {
      const [x0, x1, y0, y1] = [w.x - MARGIN, w.x + w.w + MARGIN, w.y - MARGIN, w.y + w.h + MARGIN]
      const [i0, i1, j0, j1] = [after(this.xs, x0), before(this.xs, x1), after(this.ys, y0), before(this.ys, y1)]
      const sx0 = Math.max(0, i0 - 1), sx1 = Math.min(nx - 2, i1)
      const sy0 = Math.max(0, j0 - 1), sy1 = Math.min(ny - 2, j1)
      for (let j = j0; j <= j1; j++) {
        const row = j * nx
        if (i0 <= i1) this.blocked.fill(1, row + i0, row + i1 + 1)
        if (sx0 <= sx1) this.stepX.fill(1, row + sx0, row + sx1 + 1)
      }
      if (i0 <= i1) for (let j = sy0; j <= sy1; j++) this.stepY.fill(1, j * nx + i0, j * nx + i1 + 1)
    }
  }

  at(n: number): Pt { return [this.xs[n % this.nx]!, this.ys[Math.floor(n / this.nx)]!] }

  /**
   * The steps along lines routed before (as lanes are now: a stretch off every lane, where things have moved since,
   * takes none), each as `f` has it.
   */
  private along(lines: Line[], f: (a: number, b: number) => void) {
    const { xs, ys, nx } = this
    const lane = (vs: number[], v: number) => {
      let i = lowerBound(vs, v - 0.5)
      if (i < vs.length && vs[i]! === v - 0.5) i++
      return i < vs.length && Math.abs(vs[i]! - v) < 0.5 ? i : -1
    }
    for (const { pts } of lines) {
      for (let k = 1; k < pts.length; k++) {
        const [p, q] = [pts[k - 1]!, pts[k]!]
        const flat = Math.abs(p[1] - q[1]) < 0.5
        const j = flat ? lane(ys, p[1]) : lane(xs, p[0])
        if (j < 0) continue
        const [lo, hi] = flat ? [Math.min(p[0], q[0]), Math.max(p[0], q[0])] : [Math.min(p[1], q[1]), Math.max(p[1], q[1])]
        const vs = flat ? xs : ys
        let last = -1
        for (let i = lowerBound(vs, lo - 0.5); i < vs.length && vs[i]! <= hi + 0.5; i++) {
          const n = flat ? i + j * nx : j + i * nx
          if (last >= 0) f(last, n)
          last = n
        }
      }
    }
  }

  /** Group `g`'s lines, routed before, as taken by it. */
  mark(lines: Line[], g: number) { this.along(lines, (a, b) => this.take(a, b, g)) }

  /** No lines taken. */
  unmark() { this.ownX.fill(-1, 0, this.cells); this.ownY.fill(-1, 0, this.cells) }

  /** The box around some nodes. */
  private around(ns: number[]): Rect { return boundsOf(ns.map((n) => { const [x, y] = this.at(n); return { x, y, w: 0, h: 0 } })) }

  /** From an end's side out to the first free node along its lane, past nothing else: the node, and how far. */
  private leave(e: End, port: { at: Pt; dir: number }) {
    const [dx, dy] = DIRS[port.dir]!
    const along = dx !== 0
    const lane = along ? this.ys : this.xs
    const j = lane.indexOf(along ? port.at[1] : port.at[0])
    if (j < 0) return undefined
    const vs = along ? this.xs : this.ys
    const v = along ? port.at[0] : port.at[1]
    const s = along ? dx : dy
    // Past nothing but itself, and what it was put on by hand (a side inside another thing can only leave through it).
    const own = boxOf(e)
    const under = this.walls.filter((w) => sameRect(w, own) || inside(port.at, w))
    for (let i = s > 0 ? vs.findIndex((x) => x > v) : vs.findLastIndex((x) => x < v), k = 0; i >= 0 && i < vs.length && k < 64; i += s, k++) {
      const n = along ? i + j * this.nx : j + i * this.nx
      if (this.blocked[n]) continue
      const p = this.at(n)
      return this.walls.some((w) => !under.includes(w) && cuts(port.at, p, w)) ? undefined : { n, len: Math.abs(vs[i]! - v) }
    }
    return undefined
  }

  /**
   * A group's lines, each end by its side facing the other group where it can (the side it faced before, `was`, while
   * that's about as good), and the sides faced. Between two ends, the way with a corner or two from side to side where
   * nothing's in it (simple); else the cheapest (along the way it ran before cheaper, and along the group's own lines
   * cheaper still, so they run together until they part). From one source, or to one result: a line from each source to
   * each result. Several to several: one tree, the first source to the first result and then each other end into it,
   * drawn as the way along the tree from each source to each result, so where lines part or meet each turns off the
   * other in its own curve. None where there's no way. While what it joins is being dragged (`moving`), each end keeps
   * to the points its lines left or reached it by before (STAY).
   */
  lines(sources: End[], targets: End[], g: number, was?: Route, moving = false): { lines: Line[]; faces: number[] } {
    this.wasX.fill(0, 0, this.cells)
    this.wasY.fill(0, 0, this.cells)
    if (was) this.along(was.lines, (a, b) => { (Math.abs(a - b) === 1 ? this.wasX : this.wasY)[Math.min(a, b)] = 1 })
    /** The tree: its nodes (a grid node, or -1 - k for the k-th end) and where each is. */
    const next = new Map<number, Set<number>>()
    const where = new Map<number, Pt>()
    const link = (a: number, b: number) => {
      for (const [p, q] of [[a, b], [b, a]] as const) next.set(p, (next.get(p) ?? new Set()).add(q))
      if (a >= 0 && b >= 0) this.take(a, b, g)
    }
    const ends = [...sources, ...targets]
    const faces = ends.map((r, k) => facing(r, k < sources.length ? targets : sources, was?.faces[k]))
    /**
     * Each end's ways out (out of a source, out of a result back towards its sources): from each side it can leave by,
     * the node it reaches and what that costs, the side facing the other ends cheapest.
     */
    const centre = (es: End[]): Pt => { const b = boundsOf(es.map(boxOf)); return [b.x + b.w / 2, b.y + b.h / 2] }
    /** Where end `k`'s lines left or reached it before, as it is now (moved with it). */
    const before = ends.map((e, k) => {
      const [then, now] = [was?.ends[k], boxOf(e)]
      if (!then || !moving) return []
      return was!.lines.flatMap((l) => k < sources.length ? (l.from === k ? [l.pts[0]!] : []) : (l.to === k - sources.length ? [l.pts.at(-1)!] : [])).map(([x, y]): Pt => [x - then.x + now.x, y - then.y + now.y])
    })
    const exits = ends.map((r, k) => portsOf(r, faces[k], centre(k < sources.length ? targets : sources), before[k]).flatMap((port) => {
      const o = this.leave(r, port)
      const side = port.dir === faces[k] ? 0 : port.dir === (faces[k]! ^ 1) ? 2 * SIDE : SIDE
      // (Where it left before, cheaper than elsewhere: it keeps to it while about as good.)
      const moved = before[k]!.length && !before[k]!.some((p) => far(port.at, p) < 0.5) ? STAY : 0
      return o ? [{ n: o.n, d: port.dir, c: o.len + side + OFF * port.off + moved, port }] : []
    }))
    /** Which way out of end `k` a line through `nodes` (from it) takes. */
    const join = (k: number, nodes: number[], d: number) => {
      const e = exits[k]!.find((x) => x.n === nodes[0] && x.d === d)!
      where.set(-1 - k, e.port.at)
      link(-1 - k, nodes[0]!)
      for (let i = 1; i < nodes.length; i++) link(nodes[i - 1]!, nodes[i]!)
    }
    /** The line from one end to another: its nodes, and the sides it leaves and arrives by. */
    const line = (from: number, to: number) => {
      const out = exits[from]!.find((e) => e.d === faces[from])
      const into = exits[to]!.find((e) => e.d === faces[to])
      const easy = out && into && this.simple(out, into, g)
      if (easy) return { nodes: easy, start: out, end: into }
      const found = this.search(exits[from]!, (n, d) => {
        let best: number | undefined
        for (const e of exits[to]!) if (e.n === n && d !== e.d) best = Math.min(best ?? Infinity, e.c + (d === (e.d ^ 1) ? 0 : TURN))
        return best
      }, g, this.around(exits[to]!.map((e) => e.n)))
      if (!found) return undefined
      const arrive = (e: { d: number; c: number }) => e.c + (found.end === (e.d ^ 1) ? 0 : TURN)
      const end = exits[to]!.filter((e) => e.n === found.nodes.at(-1) && e.d !== found.end).sort((p, q) => arrive(p) - arrive(q))[0]!
      return { nodes: found.nodes, start: exits[from]!.find((e) => e.n === found.nodes[0] && e.d === found.start)!, end }
    }
    const S = sources.length
    // One source or one result: a line from each source to each result, each its own way (sharing the group's where it can).
    if (S === 1 || targets.length === 1) {
      const lines = sources.flatMap((_, i) => targets.flatMap((_, j) => {
        const found = line(i, S + j)
        if (!found) return []
        for (let k = 1; k < found.nodes.length; k++) this.take(found.nodes[k - 1]!, found.nodes[k]!, g)
        return [{ pts: simplify([found.start.port.at, ...found.nodes.map((n) => this.at(n)), found.end.port.at]), from: i, to: j }]
      }))
      return { lines, faces }
    }
    // Several to several: the first source's line to the first result, then each other end's into the tree.
    const s0 = exits.findIndex((e, k) => e.length && k < S)
    const t0 = exits.findIndex((e, k) => e.length && k >= S)
    const first = s0 >= 0 && t0 >= 0 ? line(s0, t0) : undefined
    if (!first) return { lines: [], faces }
    join(s0, first.nodes, first.start.d)
    join(t0, [...first.nodes].reverse(), first.end.d)
    exits.forEach((e, k) => {
      if (!e.length || k === s0 || k === t0) return
      const tree = new Set([...next.keys()].filter((n) => n >= 0))
      const found = this.search(e, (n) => tree.has(n) ? 0 : undefined, g, this.around([...tree]))
      if (found) join(k, found.nodes, found.start)
    })
    for (const n of next.keys()) if (n >= 0) where.set(n, this.at(n))
    /** The way along the tree between two ends. */
    const along = (a: number, b: number) => {
      const back = new Map<number, number>([[a, a]])
      const queue = [a]
      while (queue.length) {
        const n = queue.shift()!
        if (n === b) break
        for (const m of next.get(n) ?? []) if (!back.has(m)) { back.set(m, n); queue.push(m) }
      }
      if (!back.has(b)) return undefined
      const out = [b]
      while (out.at(-1) !== a) out.push(back.get(out.at(-1)!)!)
      return out.reverse().map((n) => where.get(n)!)
    }
    const lines = sources.flatMap((_, i) => targets.flatMap((_, j) => {
      const pts = along(-1 - i, -1 - S - j)
      return pts ? [{ pts: simplify(pts), from: i, to: j }] : []
    }))
    return { lines, faces }
  }

  /**
   * The simplest way from one end's way out to another's way in, as a whiteboard draws an elbow: straight across where
   * they're in line, else one corner (sides at right angles) or two (facing sides, turning down a lane between them:
   * the cheapest as the search prices it, along the group's own line or the way it ran before, else the nearest the
   * middle). Its nodes, or none where each such way passes something.
   */
  private simple(out: { n: number; d: number }, into: { n: number; d: number }, g: number): number[] | undefined {
    const { nx, xs, ys } = this
    const [ia, ja, ib, jb] = [out.n % nx, Math.floor(out.n / nx), into.n % nx, Math.floor(into.n / nx)]
    /** Ahead along heading `d`: from a to b (or there already). */
    const ahead = (d: number, a: number, b: number) => (d === 0 || d === 2 ? b - a : a - b) >= 0
    const d = out.d
    const inward = into.d ^ 1
    const flat = d < 2
    /** The way through these corners (grid indices): its nodes and what its steps cost; none where one's blocked. */
    const walk = (corners: [number, number][]) => {
      const nodes = [corners[0]![0] + corners[0]![1] * nx]
      let cost = 0
      for (let k = 1; k < corners.length; k++) {
        let [i, j] = corners[k - 1]!
        const [ti, tj] = corners[k]!
        while (i !== ti || j !== tj) {
          const n = i + j * nx
          const along = i !== ti
          if (along) i += Math.sign(ti - i)
          else j += Math.sign(tj - j)
          const m = i + j * nx
          if (this.blocked[m] || this.cost(n, m, g) === undefined) return undefined
          cost += this.cost(n, m, g)!
          nodes.push(m)
        }
      }
      return { nodes, cost }
    }
    if (d === inward) {
      // Facing sides: straight across where in line, else turning down a lane between them.
      if (flat ? !ahead(d, ia, ib) : !ahead(d, ja, jb)) return undefined
      if (flat ? ja === jb : ia === ib) return walk([[ia, ja], [ib, jb]])?.nodes
      const [lo, hi] = flat ? [Math.min(ia, ib), Math.max(ia, ib)] : [Math.min(ja, jb), Math.max(ja, jb)]
      const vs = flat ? xs : ys
      const mid = (vs[lo]! + vs[hi]!) / 2
      let best: { nodes: number[]; cost: number; off: number } | undefined
      for (let m = lo; m <= hi; m++) {
        const way = walk(flat ? [[ia, ja], [m, ja], [m, jb], [ib, jb]] : [[ia, ja], [ia, m], [ib, m], [ib, jb]])
        const off = Math.abs(vs[m]! - mid)
        if (way && (!best || way.cost < best.cost - 0.5 || (way.cost < best.cost + 0.5 && off < best.off))) best = { ...way, off }
      }
      return best?.nodes
    }
    if ((d < 2) === (inward < 2)) return undefined
    // At right angles: one corner, where both run on to it.
    if (flat ? !ahead(d, ia, ib) || !ahead(inward, ja, jb) : !ahead(d, ja, jb) || !ahead(inward, ia, ib)) return undefined
    return walk(flat ? [[ia, ja], [ib, ja], [ib, jb]] : [[ia, ja], [ia, jb], [ib, jb]])?.nodes
  }

  /**
   * What group `g`'s line pays for the step between neighbouring nodes: its length (dearer along a narrow gap; cheaper
   * along the group's own line, or the way it ran before), and APART along another group's. None where it's blocked.
   */
  private cost(n: number, m: number, g: number): number | undefined {
    const { nx } = this
    const flat = Math.abs(m - n) === 1
    const step = Math.min(n, m)
    if ((flat ? this.stepX : this.stepY)[step]) return undefined
    const own = (flat ? this.ownX : this.ownY)[step]!
    const kept = (flat ? this.wasX : this.wasY)[step]
    const len = flat ? Math.abs(this.xs[m % nx]! - this.xs[n % nx]!) * this.wy[Math.floor(n / nx)]! : Math.abs(this.ys[Math.floor(m / nx)]! - this.ys[Math.floor(n / nx)]!) * this.wx[n % nx]!
    return len * (own === g ? SHARE : kept ? KEPT : 1) + (own !== -1 && own !== g ? APART : 0)
  }

  /** Dijkstra from `starts` (node, heading, cost so far) to the first node and heading `finish` prices: the nodes on the way, and the headings it starts and ends with. */
  private search(starts: { n: number; d: number; c: number }[], finish: (n: number, d: number) => number | undefined, g: number, toward: Rect): { nodes: number[]; start: number; end: number } | undefined {
    const N = this.cells
    const S = N * 4
    const { dist, prev } = this
    const touched: number[] = [S]
    dist[S] = Infinity
    prev[S] = -1
    const cleanup = () => { for (const st of touched) { dist[st] = Infinity; prev[st] = -1 } }
    const heap = new Heap()
    // A*, led on by how far a node is from where it's going (not always less than what's left, where a line can run
    // along its group's: near enough the cheapest, and much sooner).
    const { xs, ys, nx: w } = this
    const ahead = (st: number) => {
      const n = st >> 2
      if (n >= N) return 0
      const [x, y] = [xs[n % w]!, ys[Math.floor(n / w)]!]
      return Math.max(0, toward.x - x, x - toward.x - toward.w) + Math.max(0, toward.y - y, y - toward.y - toward.h)
    }
    const relax = (st: number, c: number, from: number) => {
      if (c >= dist[st]!) return
      if (dist[st] === Infinity) touched.push(st)
      dist[st] = c
      prev[st] = from
      heap.push(c + ahead(st), st)
    }
    for (const s of starts) relax(s.n * 4 + s.d, s.c, -1)
    const { nx, blocked, stepX, stepY, ownX, ownY, wasX, wasY, wx, wy } = this
    while (heap.size) {
      const st = heap.pop()
      const c = dist[st]!
      if (heap.last > c + ahead(st) + 0.001) continue
      if (st === S) {
        const states: number[] = []
        for (let at = prev[S]!; at >= 0; at = prev[at]!) states.push(at)
        states.reverse()
        cleanup()
        return { nodes: states.map((x) => x >> 2), start: states[0]! & 3, end: states.at(-1)! & 3 }
      }
      const n = st >> 2
      const d = st & 3
      const done = finish(n, d)
      if (done !== undefined) relax(S, c + done, st)
      const i = n % nx
      const j = (n - i) / nx
      for (let d2 = 0; d2 < 4; d2++) {
        if (d2 === (d ^ 1)) continue
        const m = d2 === 0 ? (i + 1 < nx ? n + 1 : -1) : d2 === 1 ? (i > 0 ? n - 1 : -1) : d2 === 2 ? (n + nx < N ? n + nx : -1) : (j > 0 ? n - nx : -1)
        if (m < 0 || blocked[m]) continue
        const flat = d2 < 2
        const stepIdx = m < n ? m : n
        if ((flat ? stepX : stepY)[stepIdx]) continue
        const own = (flat ? ownX : ownY)[stepIdx]!
        const kept = (flat ? wasX : wasY)[stepIdx]
        const len = flat
          ? Math.abs(xs[d2 === 0 ? i + 1 : i - 1]! - xs[i]!) * wy[j]!
          : Math.abs(ys[d2 === 2 ? j + 1 : j - 1]! - ys[j]!) * wx[i]!
        let cost = c + len * (own === g ? SHARE : kept ? KEPT : 1) + (own !== -1 && own !== g ? APART : 0) + (d2 === d ? 0 : TURN)
        // Straight across another group's line.
        if (d2 === d) {
          const o0 = flat ? ownY[n]! : ownX[n]!
          const o1 = flat ? (j > 0 ? ownY[n - nx]! : -1) : (i > 0 ? ownX[n - 1]! : -1)
          if ((o0 !== -1 && o0 !== g) || (o1 !== -1 && o1 !== g)) cost += APART
        }
        relax(m * 4 + d2, cost, st)
      }
    }
    cleanup()
    return undefined
  }

  /** A step taken by group `g`'s line. */
  private take(a: number, b: number, g: number) {
    const own = Math.abs(a - b) === 1 ? this.ownX : this.ownY
    const step = Math.min(a, b)
    own[step] = own[step] === -1 || own[step] === g ? g : -2
  }
}

const inside = (p: Pt, r: Rect) => p[0] > r.x && p[0] < r.x + r.w && p[1] > r.y && p[1] < r.y + r.h
const sameRect = (a: Rect, b: Rect) => a.x === b.x && a.y === b.y && a.w === b.w && a.h === b.h

/** A binary heap of states by cost, ties first in first out. */
class Heap {
  private c: number[] = []
  private s: number[] = []
  private o: number[] = []
  private seq = 0
  get size() { return this.c.length }
  private less(a: number, b: number) { return this.c[a]! < this.c[b]! || (this.c[a] === this.c[b] && this.o[a]! < this.o[b]!) }
  private swap(a: number, b: number) {
    const { c, s, o } = this
    let t = c[a]!; c[a] = c[b]!; c[b] = t
    t = s[a]!; s[a] = s[b]!; s[b] = t
    t = o[a]!; o[a] = o[b]!; o[b] = t
  }
  push(cost: number, state: number) {
    this.c.push(cost); this.s.push(state); this.o.push(this.seq++)
    let i = this.c.length - 1
    while (i > 0) { const p = (i - 1) >> 1; if (!this.less(i, p)) break; this.swap(i, p); i = p }
  }
  /** The cheapest state (its cost is `last`). */
  last = 0
  pop(): number {
    const state = this.s[0]!
    this.last = this.c[0]!
    const end = this.c.length - 1
    this.swap(0, end)
    this.c.pop(); this.s.pop(); this.o.pop()
    for (let i = 0; ;) {
      const [l, r] = [2 * i + 1, 2 * i + 2]
      let m = i
      if (l < end && this.less(l, m)) m = l
      if (r < end && this.less(r, m)) m = r
      if (m === i) break
      this.swap(i, m); i = m
    }
    return state
  }
}

/** Points without the ones a line runs straight through. */
function simplify(ps: Pt[]): Pt[] {
  const out: Pt[] = []
  for (const p of ps) {
    if (out.length && far(out.at(-1)!, p) < 0.5) continue
    const [a, b] = [out.at(-2), out.at(-1)]
    if (a && b && Math.abs((b[0] - a[0]) * (p[1] - b[1]) - (b[1] - a[1]) * (p[0] - b[0])) < 0.5) out[out.length - 1] = p
    else out.push(p)
  }
  return out
}

const num = (v: number) => Math.round(v * 10) / 10
const far = (p: Pt, q: Pt) => Math.hypot(q[0] - p[0], q[1] - p[1])
const toward = (a: Pt, b: Pt, t: number): Pt => { const l = far(a, b) || 1; return [a[0] + (b[0] - a[0]) * t / l, a[1] + (b[1] - a[1]) * t / l] }
const fmt = (p: Pt) => `${num(p[0])},${num(p[1])}`
/** How round a corner's curve is (a quarter circle's control points). */
const ROUNDNESS = 0.55

/** The curve rounding the corner at q (from p, on to n) `r` wide: a quarter circle's, as wide on both legs. */
function corner(p: Pt, q: Pt, n: Pt, r: number): Pt[] {
  const [a, b] = [toward(q, p, r), toward(q, n, r)]
  return [a, toward(a, q, r * ROUNDNESS), toward(b, q, r * ROUNDNESS), b]
}

/** A line through right-angled points, as SVG: each corner a curve `r` wide. */
function smooth(ps: Pt[], r: number): string {
  let d = `M${fmt(ps[0]!)}`
  for (let i = 1; i < ps.length - 1; i++) {
    const [a, c1, c2, b] = corner(ps[i - 1]!, ps[i]!, ps[i + 1]!, r)
    // (From where the line is, unless that's where the curve starts.)
    if (i > 1 || far(a!, ps[0]!) >= 0.05) d += `L${fmt(a!)}`
    d += `C${fmt(c1!)} ${fmt(c2!)} ${fmt(b!)}`
  }
  return d + `L${fmt(ps.at(-1)!)}`
}

/** A point along a Bézier curve, by de Casteljau. */
function bez(ps: Pt[], t: number): Pt {
  let cur = ps
  while (cur.length > 1) cur = cur.slice(1).map((p, i) => [cur[i]![0] + (p[0] - cur[i]![0]) * t, cur[i]![1] + (p[1] - cur[i]![1]) * t])
  return cur[0]!
}

/** Whether the segment from p to q passes into r (expanded by `pad`; grazing an edge doesn't count). */
function cuts(p: Pt, q: Pt, r: Rect, pad = 0) {
  const [x0, x1, y0, y1] = [r.x - pad + 1, r.x + r.w + pad - 1, r.y - pad + 1, r.y + r.h + pad - 1]
  if (x0 >= x1 || y0 >= y1) return false
  const dx = q[0] - p[0], dy = q[1] - p[1]
  let t0 = 0, t1 = 1
  for (const [den, n] of [[-dx, p[0] - x0], [dx, x1 - p[0]], [-dy, p[1] - y0], [dy, y1 - p[1]]] as const) {
    if (den === 0) { if (n < 0) return false; continue }
    const t = n / den
    if (den < 0) t0 = Math.max(t0, t)
    else t1 = Math.min(t1, t)
    if (t0 > t1) return false
  }
  return true
}
