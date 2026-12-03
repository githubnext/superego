// The free canvas's model: where every frame, card and brief note is (put by hand, else in its round's row), the curves
// of what was made from what, and the pure edits the board makes (move, resize, add a prompt's round). No React, no
// Superego: the Studio pane, the lab and the daemon share it.
import type { Canvas, Card, Frame, Pos, Round, Viewport } from './shared.ts'

export type Rect = { x: number; y: number; w: number; h: number }

export type Item =
  | { key: string; kind: 'frame'; id: string; round: Round; rect: Rect; frame: Frame }
  | { key: string; kind: 'card'; id: string; round: Round; rect: Rect; card: Card }
  | { key: string; kind: 'ask'; id: string; round: Round; rect: Rect; ask: string }

export type Head = { round: Round; x: number; y: number }
/** A line of what was made from what: the frames its group joins, its path, and a junction's dot. */
export type Edge = { ids: string[]; d: string; dot?: [number, number] }

export type Arranged = { items: Item[]; byKey: Map<string, Item>; heads: Head[]; edges: Edge[]; bounds: Rect }

/** Measured heights of cards and brief notes, by item key. */
export type Heights = Record<string, number>

export const FRAME_W = 400
export const IMAGE_W = 360
export const CARD_W = 300
export const BRIEF_W = 420
export const STICKY_W = 230
export const CARD_H = 140
const GAP = 56
const HEAD_H = 44
const ROW_GAP = 120
const CARD_GAP = 16

export const keyOf = {
  frame: (id: string) => `f:${id}`,
  card: (id: string) => `c:${id}`,
  ask: (round: string) => `a:${round}`,
}

export const frameHeight = (vp: Viewport, w: number) => Math.round(w * vp.height / Math.max(vp.width, 1))

const rectOf = (pos: Pos, h: number): Rect => ({ x: pos.x, y: pos.y, w: pos.w, h })

/** Where everything is. Rounds with something not put by hand get a row, top to bottom, below what's placed. */
export function arrange(canvas: Canvas, heights: Heights = {}): Arranged {
  const items: Item[] = []
  const heads: Head[] = []
  let y = 0
  for (const round of canvas.rounds) {
    const loose = (round.ask !== undefined && !round.askPos) || round.cards.some((c) => !c.pos) || round.frames.some((f) => !f.pos)
    const top = y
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
    const cardW = round.n === 0 ? BRIEF_W : CARD_W
    let cy = y
    let column = false
    for (const card of round.cards) {
      const key = keyOf.card(card.id)
      const h = heights[key] ?? CARD_H
      let rect: Rect
      if (card.pos) rect = rectOf(card.pos, h)
      else { rect = { x, y: cy, w: cardW, h }; cy += h + CARD_GAP; column = true }
      items.push({ key, kind: 'card', id: card.id, round, rect, card })
    }
    if (column) { x += cardW + GAP; rowH = Math.max(rowH, cy - CARD_GAP - y) }
    for (const frame of round.frames) {
      const key = keyOf.frame(frame.id)
      let rect: Rect
      if (frame.pos) rect = rectOf(frame.pos, frameHeight(frame.viewport, frame.pos.w))
      else {
        const w = frame.kind === 'image' ? IMAGE_W : FRAME_W
        rect = { x, y: y + 22, w, h: frameHeight(frame.viewport, w) }
        x += w + GAP
        rowH = Math.max(rowH, rect.h + 22)
      }
      items.push({ key, kind: 'frame', id: frame.id, round, rect, frame })
    }
    if (loose) y += rowH + ROW_GAP
    else y = top
  }
  const byKey = new Map(items.map((i) => [i.key, i]))
  return { items, byKey, heads, edges: edgesOf(canvas, (id) => byKey.get(keyOf.frame(id))?.rect), bounds: boundsOf(items.map((i) => i.rect)) }
}

export function boundsOf(rects: Rect[]): Rect {
  if (!rects.length) return { x: 0, y: 0, w: 0, h: 0 }
  const x = Math.min(...rects.map((r) => r.x))
  const y = Math.min(...rects.map((r) => r.y))
  return { x, y, w: Math.max(...rects.map((r) => r.x + r.w)) - x, h: Math.max(...rects.map((r) => r.y + r.h)) - y }
}

export const intersects = (a: Rect, b: Rect) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h

/**
 * The lines of what was made from what, a group per round: an image from its inputs, a round's frames from what it
 * builds on (the frames it names, else the round before's chosen frames). One source and one result: a curve. More
 * results: a trunk from each source into a junction above them, then an elbow down into each. `gap`: room left above a
 * result for its label (world units).
 */
export function edgesOf(canvas: Canvas, rectOf: (id: string) => Rect | undefined, gap = 26): Edge[] {
  const edges: Edge[] = []
  canvas.rounds.forEach((round, i) => {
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
    for (const [k, targets] of groups) edges.push(...bundle(k.split(','), targets, rectOf, gap))
  })
  return edges
}

function bundle(sources: string[], targets: string[], rectOf: (id: string) => Rect | undefined, gap: number): Edge[] {
  const ss = sources.map((id) => [id, rectOf(id)] as const).filter((p): p is readonly [string, Rect] => Boolean(p[1]))
  const ts = targets.map((id) => [id, rectOf(id)] as const).filter((p): p is readonly [string, Rect] => Boolean(p[1]))
  if (!ss.length || !ts.length) return []
  const ids = [...ss.map((p) => p[0]), ...ts.map((p) => p[0])]
  const tb = boundsOf(ts.map((p) => p[1]))
  const top = tb.y - gap
  // A junction above the results when there are several, else straight into the one.
  const solo = ts.length === 1 ? ts[0]![1] : undefined
  const jx = solo ? solo.x + solo.w / 2 : tb.x + tb.w / 2
  const jy = solo ? solo.y - gap : top - 36
  const out: Edge[] = []
  for (const [id, r] of ss) {
    let x1: number, y1: number, c1x: number, c1y: number
    if (r.y + r.h <= jy - 20) {
      // Above: out of its bottom.
      x1 = r.x + r.w / 2; y1 = r.y + r.h
      const b = Math.max(30, (jy - y1) * 0.5)
      c1x = x1; c1y = y1 + b
    } else {
      // Beside: out of the side that faces the junction.
      const right = jx >= r.x + r.w / 2
      x1 = right ? r.x + r.w : r.x; y1 = r.y + Math.min(r.h / 2, 120)
      c1x = x1 + (right ? 1 : -1) * Math.max(40, Math.abs(jx - x1) * 0.5); c1y = y1
    }
    const b2 = Math.max(30, Math.abs(jy - y1) * 0.5)
    out.push({ ids, d: `M${x1},${y1} C${c1x},${c1y} ${jx},${jy - b2} ${jx},${jy}` })
  }
  if (!solo) {
    out.push({ ids, d: `M${jx},${jy}`, dot: [jx, jy] })
    for (const [, r] of ts) {
      const tx = r.x + r.w / 2
      const dx = tx - jx
      const rad = Math.min(14, Math.abs(dx), (top - jy) / 1)
      const d = Math.abs(dx) < 1 ? `M${jx},${jy} V${top}`
        : `M${jx},${jy} H${tx - Math.sign(dx) * rad} Q${tx},${jy} ${tx},${jy + rad} V${top}`
      out.push({ ids, d })
    }
  }
  return out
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
      return {
        ...r,
        ...(ask ? { askPos: ask } : {}),
        cards: r.cards.map((c) => { const p = want.get(keyOf.card(c.id)); return p ? { ...c, pos: p } : c }),
        frames: r.frames.map((f) => { const p = want.get(keyOf.frame(f.id)); return p ? { ...f, pos: p } : f }),
      }
    }),
  }
}

/** Fix every item where it is now, so a later change to the rows can't move it. */
export function pinAll(canvas: Canvas, a: Arranged): Canvas {
  return placeItems(canvas, new Map(a.items.map((i) => [i.key, { x: Math.round(i.rect.x), y: Math.round(i.rect.y), w: Math.round(i.rect.w) }])))
}

/** Take frames off the canvas, with their marks; rounds left empty go too. */
export function removeFrames(canvas: Canvas, ids: string[]): Canvas {
  const gone = new Set(ids)
  return {
    ...canvas,
    rounds: canvas.rounds
      .map((r) => ({ ...r, frames: r.frames.filter((f) => !gone.has(f.id)), ...(r.from ? { from: r.from.filter((f) => !gone.has(f)) } : {}) }))
      .filter((r) => r.n === 0 || r.frames.length || r.cards.length),
    marks: canvas.marks.filter((m) => !gone.has(m.frame)),
  }
}

const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'

export type PromptSpec = {
  prompt: string
  /** The frames it's made from (ids). */
  inputs: string[]
  n: number
  size: Viewport
  model: string
  /** Where the first image goes; the rest follow to the right. */
  at: { x: number; y: number }
}

/** A prompt as a round of its own: its images waiting to be made (`capturing`), put where `at` says. */
export function addPrompt(canvas: Canvas, spec: PromptSpec): { canvas: Canvas; round: Round } {
  const n = canvas.rounds.reduce((m, r) => Math.max(m, r.n), 0) + 1
  const id = `r${n}`
  const w = IMAGE_W
  const frames: Frame[] = Array.from({ length: spec.n }, (_, k) => ({
    id: `${id}${LETTERS[k]!.toLowerCase()}`, letter: LETTERS[k]!, label: '', url: '', kind: 'image',
    viewport: spec.size, scheme: 'light', prompt: spec.prompt, inputs: spec.inputs, model: spec.model, capturing: true,
    pos: { x: Math.round(spec.at.x + k * (w + 32)), y: Math.round(spec.at.y), w },
  }))
  const round: Round = {
    id, n, kind: 'Prompt', at: Date.now(), cards: [], frames, ...(spec.inputs.length ? { from: spec.inputs } : {}),
  }
  return { canvas: { ...canvas, rounds: [...canvas.rounds, round] }, round }
}

/** Where a prompt's images go: right of its inputs (moved right past anything in the way), else at `fallback` (moved down). */
export function spotFor(a: Arranged, inputs: string[], n: number, size: Viewport, fallback: { x: number; y: number }) {
  const w = IMAGE_W
  const h = frameHeight(size, w)
  const total = { w: n * w + (n - 1) * 32, h }
  const from = inputs.map((id) => a.byKey.get(keyOf.frame(id))?.rect).filter((r): r is Rect => Boolean(r))
  let x: number
  let y: number
  if (from.length) {
    const b = boundsOf(from)
    x = b.x + b.w + 120
    y = b.y
  } else {
    x = fallback.x - total.w / 2
    y = fallback.y - total.h / 2
  }
  for (let tries = 0; tries < 40; tries++) {
    const box = { x: x - 24, y: y - 40, w: total.w + 48, h: total.h + 64 }
    const hit = a.items.filter((i) => intersects(i.rect, box))
    if (!hit.length) break
    if (from.length) x = Math.max(...hit.map((i) => i.rect.x + i.rect.w)) + 56
    else y = Math.max(...hit.map((i) => i.rect.y + i.rect.h)) + 64
  }
  return { x, y }
}

/** A frame's name for its label: its label, else its prompt, else its address, without the scheme. */
export function frameTitle(frame: Frame) {
  if (frame.label) return frame.label
  if (frame.prompt) return frame.prompt
  return frame.url.replace(/^https?:\/\//, '').replace(/\/$/, '')
}
