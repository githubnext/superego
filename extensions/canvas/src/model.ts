// The free canvas's model: where every frame, card and brief note is (put by hand, else in its round's row), the curves
// of what was made from what, and the pure edits the board makes (move, resize, add a prompt's round). No React, no
// Superego: the Canvas pane, the lab and the daemon share it.
import {
  ADDED_KIND, CANVAS_V, IMAGE_SIZES, nextRound, PASTED_LABEL, promptId, type Canvas, type Card, type Frame, type Mark, type Pos, type PromptNode, type Quality, type Round, type Viewport,
} from './shared.ts'

export type Rect = { x: number; y: number; w: number; h: number }

export type Item =
  | { key: string; kind: 'frame'; id: string; round: Round; rect: Rect; frame: Frame }
  | { key: string; kind: 'card'; id: string; round: Round; rect: Rect; card: Card }
  | { key: string; kind: 'ask'; id: string; round: Round; rect: Rect; ask: string }
  | { key: string; kind: 'prompt'; id: string; round: Round; rect: Rect; prompt: PromptNode }

export type Head = { round: Round; x: number; y: number }
/** A line of what was made from what: the frames its group joins, its path, and a junction's dot. */
export type Edge = { ids: string[]; d: string; dot?: [number, number] }

export type Arranged = { items: Item[]; byKey: Map<string, Item>; heads: Head[]; edges: Edge[]; bounds: Rect }

/** Measured heights of cards and brief notes, by item key. */
export type Heights = Record<string, number>

/**
 * World units are a page's CSS pixels: a frame is as wide as its page's viewport (an image as its pixels), so at 100%
 * a page is drawn at its own size. The board's own things (rounds' heads, the brief's sticky, the agent's notes) are
 * drawn BOARD_SCALE times larger than their CSS size, so they still read zoomed out to see whole pages.
 */
export const BOARD_SCALE = 2.5
/** The agent's cards are notes on the board: this wide, and no taller than NOTE_H (in CSS px; the rest read in the drawer). */
export const NOTE_W = 380
export const NOTE_H = 400
/** In world units. */
export const CARD_W = NOTE_W * BOARD_SCALE
export const STICKY_W = 230 * BOARD_SCALE
export const CARD_H = 140 * BOARD_SCALE
/** A prompt on the board: this wide (CSS px), as tall as it's drawn (about PROMPT_H before it's measured). */
export const PROMPT_CSS_W = 300
export const PROMPT_W = PROMPT_CSS_W * BOARD_SCALE
export const PROMPT_H = 210 * BOARD_SCALE
const GAP = 160
const HEAD_H = 44 * BOARD_SCALE
const ROW_GAP = 320
const CARD_GAP = 16 * BOARD_SCALE
/** Room above a frame for its label. */
const LABEL = 60
/** Between a prompt's images, and between them and what they're made from. */
const IMAGE_GAP = 80
const BESIDE = 320

/** A frame's width on the board, unless put by hand: its page's (or image's) own. */
export const frameWidth = (frame: Frame) => frame.viewport.width

export const keyOf = {
  frame: (id: string) => `f:${id}`,
  card: (id: string) => `c:${id}`,
  ask: (round: string) => `a:${round}`,
  prompt: (id: string) => `p:${id}`,
}

export const frameHeight = (vp: Viewport, w: number) => Math.round(w * vp.height / Math.max(vp.width, 1))

const rectOf = (pos: Pos, h: number): Rect => ({ x: pos.x, y: pos.y, w: pos.w, h })

/** What 1 world unit was, in today's, before CANVAS_V 2: a 1280-wide page was drawn 400 wide. */
const V1_UNIT = 1280 / 400

/** A canvas kept in an older shape, in today's: what was put by hand moved and sized to today's units. */
export function migrate(canvas: Canvas): Canvas {
  const v = canvas.v ?? 1
  if (v >= CANVAS_V) return canvas
  let next = { ...canvas, v: CANVAS_V }
  if (v < 2) {
    const scale = (p: Pos): Pos => ({ x: Math.round(p.x * V1_UNIT), y: Math.round(p.y * V1_UNIT), w: Math.round(p.w * V1_UNIT) })
    next = {
      ...next,
      rounds: next.rounds.map((r) => ({
        ...r,
        ...(r.askPos ? { askPos: scale(r.askPos) } : {}),
        cards: r.cards.map((c) => c.pos ? { ...c, pos: scale(c.pos) } : c),
        frames: r.frames.map((f) => f.pos ? { ...f, pos: scale(f.pos) } : f),
      })),
    }
  }
  if (v < 3) {
    // A mark was on a frame, named `frame`.
    next = { ...next, marks: next.marks.map((m) => {
      const { frame, ...rest } = m as Mark & { frame?: string }
      return frame === undefined ? m : { ...rest, on: frame }
    }) }
  }
  if (v < 4) next = { ...withPrompts(next), v: CANVAS_V }
  return next
}

/** The most images a run makes: its count, or its variants. */
export const MAX_RUN = 4

/** A legacy round of a prompt's images: made from a prompt, before a prompt was a thing on the canvas of its own. */
const legacyPrompt = (r: Round) => r.kind === 'Prompt' && !r.prompt && r.frames.length > 0 && r.frames.every((f) => f.kind === 'image' && !f.added)

/**
 * Before CANVAS_V 4, a prompt was only its images. Each such round gets its prompt, as near as its images tell it: their
 * prompt if they share one (else each image's own, as variants: the words they were fanned out from weren't kept), what
 * they were made from (those still on the canvas), how many, the shape nearest theirs, the model; the quality wasn't
 * kept, so the cheapest. Nothing moves: the prompt goes left of its images where that's clear, else above them.
 */
function withPrompts(canvas: Canvas): Canvas {
  if (!canvas.rounds.some(legacyPrompt)) return canvas
  const a = arrange(canvas)
  const taken = a.items.map((i) => i.rect)
  const ids = new Set(canvas.rounds.flatMap((r) => r.frames.map((f) => f.id)))
  return {
    ...canvas,
    rounds: canvas.rounds.map((r) => {
      if (!legacyPrompt(r)) return r
      const frames = r.frames
      const said = [...new Set(frames.map((f) => f.prompt ?? ''))]
      // Variants, as many as a run makes at most: the first images'.
      const variants = said.length > 1 ? frames.slice(0, MAX_RUN).map((f) => ({ ...(f.label ? { label: f.label } : {}), prompt: f.prompt ?? '' })) : undefined
      const vp = frames[0]!.viewport
      const size = IMAGE_SIZES.reduce((best, s) => Math.abs(Math.log(s.width / s.height) - Math.log(vp.width / vp.height)) < Math.abs(Math.log(best.width / best.height) - Math.log(vp.width / vp.height)) ? s : best, IMAGE_SIZES[0])
      const prompt: PromptNode = {
        id: promptId(r.id),
        text: said.length === 1 ? said[0]! : '',
        inputs: (frames[0]!.inputs ?? r.from ?? []).filter((id) => ids.has(id)),
        n: Math.min(MAX_RUN, frames.length),
        size: { width: size.width, height: size.height },
        quality: 'low',
        ...(frames[0]!.model ? { model: frames[0]!.model } : {}),
        ...(variants ? { variants } : {}),
        made: Math.max(...frames.map((f) => letterIndex(f.letter))) + 1,
      }
      // Put by hand (as every prompt's images were): the prompt beside them. Else in their row.
      const mine = frames.flatMap((f) => f.pos ? [a.byKey.get(keyOf.frame(f.id))!.rect] : [])
      if (mine.length === frames.length) {
        const b = boundsOf(mine)
        const left = { x: b.x - BESIDE - PROMPT_W, y: b.y, w: PROMPT_W, h: PROMPT_H }
        const above = { x: b.x, y: b.y - LABEL - 80 - PROMPT_H, w: PROMPT_W, h: PROMPT_H }
        const free = (r: Rect) => !taken.some((t) => intersects(t, { x: r.x - 40, y: r.y - LABEL, w: r.w + 80, h: r.h + LABEL + 40 }))
        const at = free(left) || !free(above) ? left : above
        taken.push(at)
        prompt.pos = { x: Math.round(at.x), y: Math.round(at.y), w: PROMPT_W }
      }
      return { ...r, prompt }
    }),
  }
}

/**
 * Where everything is. Rounds with something not put by hand get a row, top to bottom, each below the rows before it
 * and below every round before it that is all put by hand (a prompt's images, say), so a row never lands on them.
 */
export function arrange(canvas: Canvas, heights: Heights = {}): Arranged {
  const items: Item[] = []
  const heads: Head[] = []
  let y = 0
  /** The bottom of the rounds so far that are all put by hand, and room below it: where the next row may start. */
  let floor = -Infinity
  for (const round of canvas.rounds) {
    const loose = (round.ask !== undefined && !round.askPos) || round.cards.some((c) => !c.pos) || round.frames.some((f) => !f.pos) || Boolean(round.prompt && !round.prompt.pos)
    if (loose) y = Math.max(y, floor)
    const top = y
    const first = items.length
    let x = 0
    let rowH = 0
    if (loose) { heads.push({ round, x: 0, y }); y += HEAD_H }
    if (round.ask !== undefined) {
      const key = keyOf.ask(round.id)
      const h = heights[key] ?? CARD_H
      const rect = round.askPos ? rectOf(round.askPos, h) : { x, y, w: STICKY_W, h }
      if (!round.askPos) { x += STICKY_W + GAP; rowH = Math.max(rowH, h) }
      items.push({ key, kind: 'ask', id: round.id, round, rect, ask: round.ask })
    }
    const cardW = CARD_W
    let cy = y
    let column = false
    for (const card of round.cards) {
      const key = keyOf.card(card.id)
      const h = heights[key] ?? CARD_H
      let rect: Rect
      // A note is as wide as notes are, wherever it was put.
      if (card.pos) rect = rectOf({ ...card.pos, w: CARD_W }, h)
      else { rect = { x, y: cy, w: cardW, h }; cy += h + CARD_GAP; column = true }
      items.push({ key, kind: 'card', id: card.id, round, rect, card })
    }
    if (column) { x += cardW + GAP; rowH = Math.max(rowH, cy - CARD_GAP - y) }
    if (round.prompt) {
      const key = keyOf.prompt(round.prompt.id)
      const h = heights[key] ?? PROMPT_H
      // As wide as prompts are, wherever it was put.
      const rect = round.prompt.pos ? rectOf({ ...round.prompt.pos, w: PROMPT_W }, h) : { x, y: y + LABEL, w: PROMPT_W, h }
      if (!round.prompt.pos) { x += PROMPT_W + GAP; rowH = Math.max(rowH, h + LABEL) }
      items.push({ key, kind: 'prompt', id: round.prompt.id, round, rect, prompt: round.prompt })
    }
    for (const frame of round.frames) {
      const key = keyOf.frame(frame.id)
      let rect: Rect
      if (frame.pos) rect = rectOf(frame.pos, frameHeight(frame.viewport, frame.pos.w))
      else {
        const w = frameWidth(frame)
        rect = { x, y: y + LABEL, w, h: frameHeight(frame.viewport, w) }
        x += w + GAP
        rowH = Math.max(rowH, rect.h + LABEL)
      }
      items.push({ key, kind: 'frame', id: frame.id, round, rect, frame })
    }
    if (loose) y += rowH + ROW_GAP
    else {
      y = top
      for (const i of items.slice(first)) floor = Math.max(floor, i.rect.y + i.rect.h + ROW_GAP)
    }
  }
  const byKey = new Map(items.map((i) => [i.key, i]))
  const rectOfId = (id: string) => (byKey.get(keyOf.frame(id)) ?? byKey.get(keyOf.prompt(id)))?.rect
  return { items, byKey, heads, edges: edgesOf(canvas, rectOfId), bounds: boundsOf(items.map((i) => i.rect)) }
}

export function boundsOf(rects: Rect[]): Rect {
  if (!rects.length) return { x: 0, y: 0, w: 0, h: 0 }
  const x = Math.min(...rects.map((r) => r.x))
  const y = Math.min(...rects.map((r) => r.y))
  return { x, y, w: Math.max(...rects.map((r) => r.x + r.w)) - x, h: Math.max(...rects.map((r) => r.y + r.h)) - y }
}

export const intersects = (a: Rect, b: Rect) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h

/**
 * The lines of what was made from what, a group per round: a prompt from its references and its images from it, an
 * image from its inputs, a round's frames from what it builds on (the frames it names, else the round before's chosen
 * frames). `rectOf` finds frames and prompts by id. Each group's lines run the way its results
 * lie from its sources (right, left, down or up): one trunk across the space between them, joined to a group of several
 * by a bracket with a junction's dot, its elbows into each. A frame alone is joined at its face. Of the ways to draw a
 * group, the first that crosses no frame (else the one crossing fewest). `gap`: room left above a frame for its label
 * (world units).
 */
export function edgesOf(canvas: Canvas, rectOf: (id: string) => Rect | undefined, gap = 26): Edge[] {
  const edges: Edge[] = []
  const walls = canvas.rounds.flatMap((r) => [...r.frames.flatMap((f) => rectOf(f.id) ?? []), ...(r.prompt ? [rectOf(r.prompt.id) ?? []].flat() : [])])
  canvas.rounds.forEach((round, i) => {
    const p = round.prompt
    if (p) {
      // Its references into it, and it into each image its runs made (whatever each was made from then).
      if (p.inputs.length) edges.push(...bundle(p.inputs, [p.id], rectOf, gap, walls))
      const made = round.frames.filter((f) => f.kind === 'image' && !f.added).map((f) => f.id)
      if (made.length) edges.push(...bundle([p.id], made, rectOf, gap, walls))
      return
    }
    const before = canvas.rounds[i - 1]
    const chosen = before?.frames.filter((f) => f.pick === 'chosen').map((f) => f.id) ?? []
    const from = round.from?.length ? round.from : chosen
    // Results that share their sources are drawn as one group.
    const groups = new Map<string, string[]>()
    for (const frame of round.frames) {
      const sources = frame.inputs ?? (frame.kind === 'image' ? [] : from)
      if (!sources.length) continue
      const k = sources.join(',')
      groups.set(k, [...(groups.get(k) ?? []), frame.id])
    }
    for (const [k, targets] of groups) edges.push(...bundle(k.split(','), targets, rectOf, gap, walls))
  })
  return edges
}

type Pt = [number, number]
type Dir = 'right' | 'left' | 'down' | 'up'
/** How a group is joined: at its faces toward the other (a bracket there when it's several), or by a bracket on a side. */
type Mode = 'facing' | 'side-' | 'side+'
type Way = { dir: Dir; mode: Mode }

/** How far a bracket's bus stands off its frames (less across a narrow gap), and the most an elbow is rounded. */
const BUS = 90
const ROUND = 36
/** A tall frame is joined at its side this far down at most, near its top rather than its middle. */
const SIDE_Y = 300

function bundle(sources: string[], targets: string[], rectOf: (id: string) => Rect | undefined, gap: number, walls: Rect[]): Edge[] {
  const ss = sources.flatMap((id) => { const r = rectOf(id); return r ? [[id, r] as const] : [] })
  const ts = targets.flatMap((id) => { const r = rectOf(id); return r ? [[id, r] as const] : [] })
  if (!ss.length || !ts.length) return []
  const ids = [...ss.map((p) => p[0]), ...ts.map((p) => p[0])]
  const src = ss.map((p) => p[1])
  const dst = ts.map((p) => p[1])
  // The way is chosen with a label's room as it is at 100% at most, so zooming out doesn't change it.
  const fit = Math.min(gap, LABEL)
  return draw(src, dst, pickWay(src, dst, fit, walls), gap, fit).map(({ d, dot }) => dot ? { ids, d, dot } : { ids, d })
}

/** A frame with the room for its label above it. */
const labelled = (r: Rect, gap: number): Rect => ({ x: r.x, y: r.y - gap, w: r.w, h: r.h + gap })

function pickWay(src: Rect[], dst: Rect[], gap: number, walls: Rect[]): Way {
  const sb = boundsOf(src.map((r) => labelled(r, gap)))
  const tb = boundsOf(dst.map((r) => labelled(r, gap)))
  const clear: [Dir, number][] = [
    ['right', tb.x - (sb.x + sb.w)], ['left', sb.x - (tb.x + tb.w)],
    ['down', tb.y - (sb.y + sb.h)], ['up', sb.y - (tb.y + tb.h)],
  ]
  const dirs = clear.sort((a, b) => b[1] - a[1]).slice(0, 2).map((c) => c[0])
  const blocks = walls.map((r) => labelled(r, gap))
  let best: { way: Way; hits: number } | undefined
  for (const dir of dirs) {
    for (const mode of ['facing', 'side-', 'side+'] as const) {
      const way = { dir, mode }
      const hits = draw(src, dst, way, gap).reduce((n, p) => n + (p.pts ? crossings(p.pts, blocks) : 0), 0)
      if (!best || hits < best.hits) best = { way, hits }
      if (!hits) return way
    }
  }
  return best!.way
}

/** A group's end of the trunk: where it joins (`j`), the lead into it for a frame alone joined on its side, its elbows. */
type End = { j: Pt; lead?: Pt; legs: Pt[][]; dot: boolean; face: number }

/**
 * The lines for a way, in its flow's own terms: `a` along the flow (x for right and left, y for down and up), `c`
 * across it; `s` is +1 when the flow runs to greater `a`.
 */
function draw(src: Rect[], dst: Rect[], way: Way, gap: number, fit = gap): { d: string; dot?: Pt; pts?: Pt[] }[] {
  const along = way.dir === 'right' || way.dir === 'left'
  const s = way.dir === 'right' || way.dir === 'down' ? 1 : -1
  const pt = (a: number, c: number): Pt => along ? [a, c] : [c, a]
  const box = (r: Rect) => {
    const l = labelled(r, gap)
    return along
      ? { aLo: l.x, aHi: l.x + l.w, cLo: l.y, cHi: l.y + l.h, aMid: r.x + r.w / 2, cFace: r.y + Math.min(r.h / 2, SIDE_Y) }
      : { aLo: l.y, aHi: l.y + l.h, cLo: l.x, cHi: l.x + l.w, aMid: r.y + Math.min(r.h / 2, SIDE_Y), cFace: r.x + r.w / 2 }
  }
  const sbox = src.map(box)
  const tbox = dst.map(box)
  const sFace = s > 0 ? Math.max(...sbox.map((b) => b.aHi)) : Math.min(...sbox.map((b) => b.aLo))
  const tFace = s > 0 ? Math.min(...tbox.map((b) => b.aLo)) : Math.max(...tbox.map((b) => b.aHi))
  const room = (tFace - sFace) * s
  const bus = room > 0 ? Math.min(BUS, room / 4) : BUS
  const centre = (bs: typeof sbox) => (Math.min(...bs.map((b) => b.cLo)) + Math.max(...bs.map((b) => b.cHi))) / 2

  const end = (bs: typeof sbox, toward: number, other: typeof sbox): End => {
    const faceOf = (b: (typeof bs)[number]) => toward > 0 ? b.aHi : b.aLo
    const face = toward > 0 ? Math.max(...bs.map(faceOf)) : Math.min(...bs.map(faceOf))
    const sorted = [...bs].sort((p, q) => p.cLo - q.cLo)
    // Frames in a line across the flow each see the other group: a bracket at their faces. (Told with a label's room
    // at 100% at most, as the way is chosen.)
    const inLine = sorted.every((b, i) => i === 0 || b.cLo + (along ? gap - fit : 0) >= sorted[i - 1]!.cHi)
    if (way.mode === 'facing' && bs.length === 1) return { j: pt(faceOf(bs[0]!), bs[0]!.cFace), legs: [], dot: false, face }
    if (way.mode === 'facing' && inLine) {
      const at = face + toward * bus
      const cs = bs.map((b) => b.cFace)
      const j = pt(at, (Math.min(...cs) + Math.max(...cs)) / 2)
      return { j, legs: bs.map((b) => [j, pt(at, b.cFace), pt(faceOf(b), b.cFace)]), dot: true, face }
    }
    // A bracket on a side: above them across a flow to the side (where their labels are), else the side facing the other group.
    const side = way.mode === 'side-' ? -1 : way.mode === 'side+' ? 1 : along ? -1 : centre(other) >= centre(bs) ? 1 : -1
    const stub = (b: (typeof bs)[number]) => side < 0 ? b.cLo : b.cHi
    const at = side < 0 ? Math.min(...bs.map(stub)) - BUS : Math.max(...bs.map(stub)) + BUS
    // Joined at the frame nearest the other group, the trunk running on from there.
    const near = bs.reduce((m, b) => b.aMid * toward > m.aMid * toward ? b : m)
    const j = pt(near.aMid, at)
    if (bs.length === 1) return { j, lead: pt(near.aMid, stub(near)), legs: [], dot: false, face }
    return { j, legs: bs.map((b) => [j, pt(b.aMid, at), pt(b.aMid, stub(b))]), dot: true, face }
  }

  const from = end(sbox, s, tbox)
  const to = end(tbox, -s, sbox)
  const A = (p: Pt) => along ? p[0] : p[1]
  const C = (p: Pt) => along ? p[1] : p[0]
  // The trunk runs straight to the gap between the groups, crosses it in an S, and runs straight on into the other.
  let lo = s > 0 ? Math.max(A(from.j), from.face) : Math.min(A(from.j), from.face)
  let hi = s > 0 ? Math.min(A(to.j), to.face) : Math.max(A(to.j), to.face)
  if ((hi - lo) * s < 1) { lo = A(from.j); hi = A(to.j) }
  const pen = new Pen()
  pen.poly([...(from.lead ? [from.lead] : []), from.j, pt(lo, C(from.j))])
  const k = (Math.abs(hi - lo) / 2 || 60) * s
  if (Math.abs(C(from.j) - C(to.j)) < 0.5) pen.line(pt(hi, C(to.j)))
  else pen.curve(pt(lo + k, C(from.j)), pt(hi - k, C(to.j)), pt(hi, C(to.j)))
  pen.poly([pt(hi, C(to.j)), to.j, ...(to.lead ? [to.lead] : [])])

  const out: { d: string; dot?: Pt; pts?: Pt[] }[] = [{ d: pen.d, pts: pen.pts }]
  for (const e of [from, to]) {
    if (e.dot) out.push({ d: `M${num(e.j[0])},${num(e.j[1])}`, dot: e.j })
    for (const leg of e.legs) { const p = new Pen(); p.poly(leg); out.push({ d: p.d, pts: p.pts }) }
  }
  return out
}

const num = (v: number) => Math.round(v * 10) / 10
const far = (p: Pt, q: Pt) => Math.hypot(q[0] - p[0], q[1] - p[1])

/** A path's SVG, and points along it for telling what it crosses. */
class Pen {
  d = ''
  pts: Pt[] = []
  private go(cmd: string, ...ps: Pt[]) {
    this.d += cmd + ps.map((p) => `${num(p[0])},${num(p[1])}`).join(' ')
  }
  /** Through points at right angles, its corners rounded; starts the path if it hasn't. */
  poly(points: Pt[]) {
    const ps = points.filter((p, i) => i === 0 || far(points[i - 1]!, p) >= 0.5)
    if (!ps.length) return
    if (!this.pts.length) { this.go('M', ps[0]!); this.pts.push(ps[0]!) }
    for (let i = 1; i < ps.length; i++) {
      const [p, q, n] = [ps[i - 1]!, ps[i]!, ps[i + 1]]
      const turns = n && Math.abs((q[0] - p[0]) * (n[1] - q[1]) - (q[1] - p[1]) * (n[0] - q[0])) > 0.5
      if (!turns) { this.line(q); continue }
      const r = Math.min(ROUND, far(p, q) / (i > 1 ? 2 : 1), far(q, n!) / (i + 1 < ps.length - 1 ? 2 : 1))
      const toward = (a: Pt, b: Pt, t: number): Pt => { const l = far(a, b); return [a[0] + (b[0] - a[0]) * t / l, a[1] + (b[1] - a[1]) * t / l] }
      this.line(toward(q, p, r))
      const e = toward(q, n!, r)
      this.go('Q', q, e)
      this.sample((t) => bez([this.pts.at(-1)!, q, e], t))
    }
  }
  line(p: Pt) { this.go('L', p); this.pts.push(p) }
  curve(c1: Pt, c2: Pt, p: Pt) {
    const from = this.pts.at(-1)!
    this.go('C', c1, c2, p)
    this.sample((t) => bez([from, c1, c2, p], t), 16)
  }
  private sample(at: (t: number) => Pt, n = 6) { for (let i = 1; i <= n; i++) this.pts.push(at(i / n)) }
}

/** A point along a Bézier curve, by de Casteljau. */
function bez(ps: Pt[], t: number): Pt {
  let cur = ps
  while (cur.length > 1) cur = cur.slice(1).map((p, i) => [cur[i]![0] + (p[0] - cur[i]![0]) * t, cur[i]![1] + (p[1] - cur[i]![1]) * t])
  return cur[0]!
}

/** How many of `rects` a line through `pts` passes into (grazing an edge doesn't count). */
function crossings(pts: Pt[], rects: Rect[]) {
  return rects.filter((r) => pts.some((p, i) => i > 0 && cuts(pts[i - 1]!, p, r))).length
}

function cuts(p: Pt, q: Pt, r: Rect) {
  const [x0, x1, y0, y1] = [r.x + 1, r.x + r.w - 1, r.y + 1, r.y + r.h - 1]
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

// ── Edits ──────────────────────────────────────────────────────────────────────────────────────────────────────────

/** Put items where they are now plus a shift (world units); each gets a pos, so it leaves its row. */
export function moveItems(canvas: Canvas, a: Arranged, keys: string[], dx: number, dy: number): Canvas {
  const want = new Map<string, Pos>()
  for (const key of keys) {
    const item = a.byKey.get(key)
    if (item) want.set(key, { x: Math.round(item.rect.x + dx), y: Math.round(item.rect.y + dy), w: Math.round(item.rect.w) })
  }
  return placeItems(canvas, want)
}

/** Set items' positions, by key. */
export function placeItems(canvas: Canvas, want: Map<string, Pos>): Canvas {
  if (!want.size) return canvas
  return {
    ...canvas,
    rounds: canvas.rounds.map((r) => {
      const ask = want.get(keyOf.ask(r.id))
      const prompt = r.prompt && want.get(keyOf.prompt(r.prompt.id))
      return {
        ...r,
        ...(ask ? { askPos: ask } : {}),
        ...(r.prompt && prompt ? { prompt: { ...r.prompt, pos: prompt } } : {}),
        cards: r.cards.map((c) => { const p = want.get(keyOf.card(c.id)); return p ? { ...c, pos: p } : c }),
        frames: r.frames.map((f) => { const p = want.get(keyOf.frame(f.id)); return p ? { ...f, pos: p } : f }),
      }
    }),
  }
}

/** Where each item on the canvas was put by hand (by key): undefined for one the round's row places. */
export function placedAt(canvas: Canvas): Map<string, Pos | undefined> {
  const at = new Map<string, Pos | undefined>()
  for (const r of canvas.rounds) {
    at.set(keyOf.ask(r.id), r.askPos)
    if (r.prompt) at.set(keyOf.prompt(r.prompt.id), r.prompt.pos)
    for (const c of r.cards) at.set(keyOf.card(c.id), c.pos)
    for (const f of r.frames) at.set(keyOf.frame(f.id), f.pos)
  }
  return at
}

/** Fix every item where it is now, so a later change to the rows can't move it. */
export function pinAll(canvas: Canvas, a: Arranged): Canvas {
  return placeItems(canvas, new Map(a.items.map((i) => [i.key, { x: Math.round(i.rect.x), y: Math.round(i.rect.y), w: Math.round(i.rect.w) }])))
}

/**
 * Take frames and prompts off the canvas (by id): a frame with its marks, and out of the references of prompts that had
 * it; a prompt alone, the images it made staying (each says what it was made from). Rounds left empty go too.
 */
export function removeItems(canvas: Canvas, ids: string[]): Canvas {
  const gone = new Set(ids)
  return {
    ...canvas,
    rounds: canvas.rounds
      .map((r) => {
        const { prompt, ...rest } = r
        const kept = prompt && !gone.has(prompt.id) ? { prompt: { ...prompt, inputs: prompt.inputs.filter((f) => !gone.has(f)) } } : {}
        return { ...rest, ...kept, frames: r.frames.filter((f) => !gone.has(f.id)), ...(r.from ? { from: r.from.filter((f) => !gone.has(f)) } : {}) }
      })
      .filter((r) => r.n === 0 || r.frames.length || r.cards.length || r.prompt),
    marks: canvas.marks.filter((m) => !gone.has(m.on)),
  }
}

const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'
/** A frame's letter by its place in its round: A–Z, then AA, AB… (a prompt run again makes more than 26). */
export const letterAt = (k: number): string => k < LETTERS.length ? LETTERS[k]! : letterAt(Math.floor(k / LETTERS.length) - 1) + LETTERS[k % LETTERS.length]!
const letterIndex = (letter: string) => [...letter.toUpperCase()].reduce((n, c) => n * LETTERS.length + LETTERS.indexOf(c) + 1, 0) - 1

/** What a prompt's settings may be changed to. */
export type PromptChange = { text?: string; inputs?: string[]; n?: number; size?: Viewport; quality?: Quality }

export type PromptSpec = {
  text: string
  /** Exact prompts, an image each, instead of fanning `text` out. */
  variants?: { label?: string; prompt: string }[]
  inputs: string[]
  n: number
  size: Viewport
  quality: Quality
  /** Where it goes without references: about here (moved down past what's there). */
  centre: { x: number; y: number }
}

/** A prompt as a round of its own, nothing made yet: right of its references (past what's in the way), else about `centre`. */
export function addPromptNode(canvas: Canvas, spec: PromptSpec): { canvas: Canvas; round: Round } {
  const a = arrange(canvas)
  const n = nextRound(canvas)
  const id = `r${n}`
  const count = spec.variants?.length ?? spec.n
  const at = spotFor(a, spec.inputs, count, spec.size, spec.centre, PROMPT_W + BESIDE)
  const prompt: PromptNode = {
    id: promptId(id), text: spec.text.trim(), inputs: [...new Set(spec.inputs)], n: spec.n, size: spec.size, quality: spec.quality,
    ...(spec.variants?.length ? { variants: spec.variants.map((v) => ({ ...(v.label?.trim() ? { label: v.label.trim() } : {}), prompt: v.prompt.trim() })) } : {}),
    pos: { x: Math.round(at.x), y: Math.round(at.y), w: PROMPT_W },
  }
  const round: Round = { id, n, kind: 'Prompt', at: Date.now(), cards: [], frames: [], prompt, ...(spec.inputs.length ? { from: spec.inputs } : {}) }
  return { canvas: { ...canvas, last: n, rounds: [...canvas.rounds, round] }, round }
}

/** A prompt's settings changed: new words, or a new count, drop its variants (they no longer say it). */
export function editPrompt(canvas: Canvas, id: string, change: PromptChange): Canvas {
  return {
    ...canvas,
    rounds: canvas.rounds.map((r) => {
      if (r.prompt?.id !== id) return r
      const { variants, ...p } = r.prompt
      const text = change.text?.trim()
      const said = text !== undefined && text !== p.text
      const counted = change.n !== undefined && change.n !== (variants?.length ?? p.n)
      const next: PromptNode = {
        ...p,
        ...(said ? { text } : {}),
        ...(change.n !== undefined ? { n: change.n } : {}),
        ...(change.inputs ? { inputs: [...new Set(change.inputs)] } : {}),
        ...(change.size ? { size: change.size } : {}),
        ...(change.quality ? { quality: change.quality } : {}),
        ...(variants && !said && !counted ? { variants } : {}),
      }
      return { ...r, prompt: next }
    }),
  }
}

/**
 * A run of a prompt: its images waiting to be made (`capturing`), each with what it's made from as the prompt says now,
 * after those its runs made before (below them; right of the prompt for its first). The prompt's running from now.
 */
export function addRun(canvas: Canvas, id: string, model: string): { canvas: Canvas; round: Round; frames: Frame[] } {
  const round = canvas.rounds.find((r) => r.prompt?.id === id)
  const p = round?.prompt
  if (!round || !p) throw new Error(`No prompt ${id} on the canvas.`)
  if (!p.text && !p.variants?.length) throw new Error(`${id} says nothing to make yet: write what to make first.`)
  const a = arrange(canvas)
  const variants: { label?: string; prompt: string }[] = p.variants?.length ? p.variants : Array.from({ length: p.n }, () => ({ prompt: p.text }))
  const w = p.size.width
  const total = { w: variants.length * w + (variants.length - 1) * IMAGE_GAP, h: frameHeight(p.size, w) }
  const node = a.byKey.get(keyOf.prompt(id))!.rect
  const before = round.frames.flatMap((f) => a.byKey.get(keyOf.frame(f.id))?.rect ?? [])
  const b = before.length ? boundsOf(before) : undefined
  const at = b ? clearOf(a, { x: b.x, y: b.y + b.h + LABEL + GAP }, total, 'down') : clearOf(a, { x: node.x + node.w + BESIDE, y: node.y }, total, 'right')
  const first = p.made ?? round.frames.length
  const frames = variants.map((v, k): Frame => {
    const letter = letterAt(first + k)
    return {
      id: `${round.id}${letter.toLowerCase()}`, letter, label: v.label ?? '', url: '', kind: 'image',
      viewport: p.size, scheme: 'light', prompt: v.prompt, inputs: p.inputs, model, capturing: true,
      pos: { x: Math.round(at.x + k * (w + IMAGE_GAP)), y: Math.round(at.y), w },
    }
  })
  const { error: _, ...rest } = p
  const next: Round = { ...round, frames: [...round.frames, ...frames], prompt: { ...rest, model, made: first + frames.length, running: true } }
  return { canvas: { ...canvas, rounds: canvas.rounds.map((r) => r.id === round.id ? next : r) }, round: next, frames }
}

/** A copy of a prompt, none of its images: a round of its own, under it (past what's there). */
export function duplicatePrompt(canvas: Canvas, id: string): { canvas: Canvas; round: Round } {
  const found = canvas.rounds.find((r) => r.prompt?.id === id)?.prompt
  if (!found) throw new Error(`No prompt ${id} on the canvas.`)
  const a = arrange(canvas)
  const r = a.byKey.get(keyOf.prompt(id))!.rect
  const at = clearOf(a, { x: r.x, y: r.y + r.h + GAP }, { w: PROMPT_W, h: PROMPT_H }, 'down')
  const n = nextRound(canvas)
  const { running: _r, error: _e, made: _m, model: _model, pos: _p, ...settings } = found
  const prompt: PromptNode = { ...settings, inputs: [...found.inputs], id: promptId(`r${n}`), pos: { x: Math.round(at.x), y: Math.round(at.y), w: PROMPT_W } }
  const round: Round = { id: `r${n}`, n, kind: 'Prompt', at: Date.now(), cards: [], frames: [], prompt, ...(found.inputs.length ? { from: found.inputs } : {}) }
  return { canvas: { ...canvas, last: n, rounds: [...canvas.rounds, round] }, round }
}

/** Where new things go when no place is asked for: under everything there is. */
export const underAll = (a: Arranged) => a.items.length ? { x: a.bounds.x + 400, y: a.bounds.y + a.bounds.h + 320 } : { x: 0, y: 0 }

/**
 * Where a prompt's images go: right of its inputs (moved right past anything in the way), else at `fallback` (moved
 * down). `lead`: room before them, for the prompt itself.
 */
export function spotFor(a: Arranged, inputs: string[], n: number, size: Viewport, fallback: { x: number; y: number }, lead = 0) {
  const w = size.width
  const h = frameHeight(size, w)
  const total = { w: lead + n * w + (n - 1) * IMAGE_GAP, h: lead ? Math.max(h, PROMPT_H) : h }
  const from = inputs.map((id) => a.byKey.get(keyOf.frame(id))?.rect).filter((r): r is Rect => Boolean(r))
  if (!from.length) return clearOf(a, { x: fallback.x - total.w / 2, y: fallback.y - total.h / 2 }, total, 'down')
  const b = boundsOf(from)
  return clearOf(a, { x: b.x + b.w + BESIDE, y: b.y }, total, 'right')
}

/** A box `total` big at `at` (its top left), moved right or down past whatever's there, with room for labels. */
function clearOf(a: Arranged, at: { x: number; y: number }, total: { w: number; h: number }, way: 'right' | 'down') {
  let { x, y } = at
  for (let tries = 0; tries < 40; tries++) {
    const box = { x: x - 60, y: y - LABEL - 40, w: total.w + 120, h: total.h + LABEL + 100 }
    const hit = a.items.filter((i) => intersects(i.rect, box))
    if (!hit.length) break
    if (way === 'right') x = Math.max(...hit.map((i) => i.rect.x + i.rect.w)) + GAP
    else y = Math.max(...hit.map((i) => i.rect.y + i.rect.h)) + LABEL + GAP
  }
  return { x, y }
}

/** The widest an added image is drawn at first (world units): a big photo as wide as a generated landscape. */
export const ADDED_W = 1536

/** An image the user added: its label and its size in pixels. */
export type AddedImage = { label: string; viewport: Viewport }

/**
 * Where added images go: `at`, a point dropped on (the first centred on it, the rest in a row to its right, each
 * centred on its line); `centre`, the middle of the view (the row centred there, moved down past what's there);
 * `round`, appended to one added before (in a row right of its frames). Without any, under everything there is.
 */
export type AddedPlace = { at: { x: number; y: number } } | { centre: { x: number; y: number } } | { round: string } | Record<string, never>

/** Images the user dropped or pasted: a round of their own (or more of one), each put where `place` says, waiting for its file (`capturing`). */
export function addImages(canvas: Canvas, images: AddedImage[], place: AddedPlace): { canvas: Canvas; round: Round; frames: Frame[] } {
  const a = arrange(canvas)
  const sizes = images.map((i) => { const w = Math.min(i.viewport.width, ADDED_W); return { w, h: frameHeight(i.viewport, w) } })
  const total = { w: sizes.reduce((s, z) => s + z.w, 0) + (sizes.length - 1) * IMAGE_GAP, h: Math.max(...sizes.map((z) => z.h)) }
  let round: Round
  let left: number
  let middle: number
  if ('round' in place) {
    const found = canvas.rounds.find((r) => r.id === place.round)
    if (!found?.frames.some((f) => f.added)) throw new Error(`No round ${place.round} of added images to add to.`)
    round = found
    const b = boundsOf(found.frames.flatMap((f) => a.byKey.get(keyOf.frame(f.id))?.rect ?? []))
    left = b.x + b.w + IMAGE_GAP
    middle = b.y + b.h / 2
  } else {
    const n = nextRound(canvas)
    round = { id: `r${n}`, n, kind: ADDED_KIND, at: Date.now(), cards: [], frames: [] }
    if ('at' in place) {
      left = place.at.x - sizes[0]!.w / 2
      middle = place.at.y
    } else {
      const centre = 'centre' in place ? place.centre : underAll(a)
      const spot = clearOf(a, { x: centre.x - total.w / 2, y: centre.y - total.h / 2 }, total, 'down')
      left = spot.x
      middle = spot.y + total.h / 2
    }
  }
  if (round.frames.length + images.length > LETTERS.length) throw new Error(`A round holds ${LETTERS.length} frames at most: add fewer images at once.`)
  let x = left
  const frames = images.map((image, k): Frame => {
    const letter = LETTERS[round.frames.length + k]!
    const { w, h } = sizes[k]!
    const pos = { x: Math.round(x), y: Math.round(middle - h / 2), w }
    x += w + IMAGE_GAP
    return { id: `${round.id}${letter.toLowerCase()}`, letter, label: image.label, url: '', kind: 'image', added: true, viewport: image.viewport, scheme: 'light', pos, capturing: true }
  })
  const next = { ...round, frames: [...round.frames, ...frames] }
  const rounds = round.frames.length ? canvas.rounds.map((r) => r.id === round.id ? next : r) : [...canvas.rounds, next]
  return { canvas: { ...canvas, last: Math.max(canvas.last ?? 0, next.n), rounds }, round: next, frames }
}

/** A frame's name for its label: its label, else its prompt, else its address, without the scheme. */
export function frameTitle(frame: Frame) {
  if (frame.label) return frame.label
  if (frame.prompt) return frame.prompt
  if (frame.added) return PASTED_LABEL
  return frame.url.replace(/^https?:\/\//, '').replace(/\/$/, '')
}
