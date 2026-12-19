// The free canvas's model: where every frame, card and brief note is (put by hand, else in its round's row) and the
// pure edits the board makes (move, resize, add a prompt's round); edge routing lives in edges.ts. No React, no
// Superego: the Canvas pane, the lab and the daemon share it.
import {
  ADDED_KIND, CANVAS_V, DEFAULT_VIEWPORT, IMAGE_SIZES, nextRound, PASTED_LABEL, promptId, qualify, type Canvas, type Card, type Frame, type FrameState, type Mark, type Pos, type PromptNode, type PromptState, type Quality, type Round, type RunMode, type Scheme, type Viewport,
} from './shared.ts'

export type Rect = { x: number; y: number; w: number; h: number }

export type Item =
  | { key: string; kind: 'frame'; id: string; round: Round; rect: Rect; frame: Frame }
  | { key: string; kind: 'card'; id: string; round: Round; rect: Rect; card: Card }
  | { key: string; kind: 'ask'; id: string; round: Round; rect: Rect; ask: string }
  | { key: string; kind: 'prompt'; id: string; round: Round; rect: Rect; prompt: PromptNode }

/** A round's head, its size as drawn (its words' width guessed), and the bottom of its row. */
export type Head = { round: Round; x: number; y: number; w: number; h: number; bottom: number }

export type Arranged = { items: Item[]; byKey: Map<string, Item>; heads: Head[]; bounds: Rect }

/** Measured heights of cards and brief notes, by item key. */
export type Heights = Record<string, number>

/**
 * World units are a page's CSS pixels: a default page (1280×800) is drawn at its own size at 100%, and every frame in a
 * row as tall as it (ROW_H); one put by hand as wide as it was made. The board's own things (rounds' heads, the brief's sticky, the agent's notes) are
 * drawn BOARD_SCALE times larger than their CSS size, so they still read zoomed out to see whole pages.
 */
export const BOARD_SCALE = 2.5
/** The agent's cards are notes on the board: this wide, and no taller than NOTE_H (in CSS px; the rest read in the drawer). */
export const NOTE_W = 380
export const NOTE_H = 400
/** In world units. */
export const CARD_W = NOTE_W * BOARD_SCALE
export const STICKY_W = 230 * BOARD_SCALE
/** A prompt on the board: this wide (CSS px), as tall as it's drawn (at most promptHeight before it's measured). */
export const PROMPT_CSS_W = 300
export const PROMPT_W = PROMPT_CSS_W * BOARD_SCALE
export const GAP = 160
const HEAD_H = 44 * BOARD_SCALE
const ROW_GAP = 320
const CARD_GAP = 16 * BOARD_SCALE
/** Room above a frame for its label. */
export const LABEL = 60
/** Between a prompt's images, and between them and what they're made from. */
const IMAGE_GAP = 80
const BESIDE = 320

export const keyOf = {
  frame: (id: string) => `f:${id}`,
  card: (id: string) => `c:${id}`,
  ask: (round: string) => `a:${round}`,
  prompt: (id: string) => `p:${id}`,
  /** A round's row (its rowPos). */
  row: (round: string) => `r:${round}`,
}

export const frameHeight = (vp: Viewport, w: number) => Math.round(w * vp.height / Math.max(vp.width, 1))

const rectOf = (pos: Pos, h: number): Rect => ({ x: pos.x, y: pos.y, w: pos.w, h })

/** What 1 world unit was, in today's, before CANVAS_V 2: a 1280-wide page was drawn 400 wide. */
const V1_UNIT = 1280 / 400

/** A canvas kept in an older shape, in today's: what was put by hand moved and sized to today's units. */
export function migrate(canvas: Canvas): Canvas {
  const v = canvas.v ?? 1
  if (v >= CANVAS_V) return canvas
  let next: Canvas = { ...canvas, v: CANVAS_V }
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
  if (v < 4) next = withPrompts(next)
  if (v < 5) {
    // A model was its id alone (`gpt-image-2`, `gemini-3-pro-image`): now `provider/model`.
    const of = <T extends { model?: string }>(x: T): T => x.model ? { ...x, model: qualify(x.model) } : x
    next = { ...next, rounds: next.rounds.map((r) => ({ ...r, frames: r.frames.map(of), ...(r.prompt ? { prompt: of(r.prompt) } : {}) })) }
  }
  if (v < 6) next = withStates(next)
  return next
}

/** A frame and a prompt as kept before CANVAS_V 6: their status in flags. */
type FlaggedFrame = Frame & { capturing?: boolean }
type FlaggedPrompt = PromptNode & { running?: boolean; error?: string }

/**
 * Before CANVAS_V 6, a frame's status was flags, `capturing` and `error`, and a prompt's `running` and `error`, which
 * could disagree. Now one `state`: being made wins (as it was drawn: an error under it was the run before's, cleared as
 * it settled), else failed, else none (ready; idle). A frame's picture (`snapshot`, `captured`) stays as it was, and a
 * failed frame's `error` too (now derived from its state).
 */
function withStates(canvas: Canvas): Canvas {
  const frame = ({ capturing, error, ...f }: FlaggedFrame): Frame =>
    capturing ? { ...f, state: { kind: 'capturing' } } : error ? { ...f, state: { kind: 'failed', error }, error } : f
  const prompt = ({ running, error, ...p }: FlaggedPrompt): PromptNode =>
    running ? { ...p, state: { kind: 'running' } } : error ? { ...p, state: { kind: 'failed', error } } : p
  return { ...canvas, rounds: canvas.rounds.map((r) => ({ ...r, frames: r.frames.map(frame), ...(r.prompt ? { prompt: prompt(r.prompt) } : {}) })) }
}

// ── Statuses ───────────────────────────────────────────────────────────────────────────────────────────────────────

/** A frame's status: as kept, else ready. */
export const frameState = (f: Pick<Frame, 'state'>): FrameState => f.state ?? { kind: 'ready' }
/** A prompt's status: as kept, else idle. */
export const promptState = (p: Pick<PromptNode, 'state'>): PromptState => p.state ?? { kind: 'idle' }
/** Why a frame or a prompt failed, if it did. */
export const failure = (x: { state?: { kind: string; error?: string } }): string | undefined => x.state?.kind === 'failed' ? x.state.error : undefined
export const isCapturing = (f: Pick<Frame, 'state'>) => f.state?.kind === 'capturing'
export const isRunning = (p: Pick<PromptNode, 'state'>) => p.state?.kind === 'running'

/**
 * Every change of a frame's status: being captured (made, added); ready, with its new picture; failed. Its last picture
 * stays through capturing again and failing to (the pane draws it, the agent and Gunk have it), until a new one replaces it.
 */
export const frameTo = {
  capturing: ({ state: _, error: __, ...f }: Frame): Frame => ({ ...f, state: { kind: 'capturing' } }),
  ready: ({ state: _, error: __, ...f }: Frame, picture: { snapshot: string; captured: number; viewport?: Viewport }): Frame => ({ ...f, ...picture }),
  failed: ({ state: _, ...f }: Frame, error: string): Frame => ({ ...f, state: { kind: 'failed', error }, error }),
}

/** Every change of a prompt's status: running (its last run's error gone), idle, failed. */
export const promptTo = {
  running: ({ state: _, ...p }: PromptNode): PromptNode => ({ ...p, state: { kind: 'running' } }),
  idle: ({ state: _, ...p }: PromptNode): PromptNode => p,
  failed: ({ state: _, ...p }: PromptNode, error: string): PromptNode => ({ ...p, state: { kind: 'failed', error } }),
}

/** The most images a run makes: its count, or its variants. */
const MAX_RUN = 4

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
      const skew = (s: Viewport) => Math.abs(Math.log(s.width / s.height) - Math.log(vp.width / vp.height))
      const size = IMAGE_SIZES.reduce((best, s) => skew(s) < skew(best) ? s : best, IMAGE_SIZES[0])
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
        const h = promptHeight(prompt)
        const left = { x: b.x - BESIDE - PROMPT_W, y: b.y, w: PROMPT_W, h }
        const above = { x: b.x, y: b.y - LABEL - 80 - h, w: PROMPT_W, h }
        const free = (r: Rect) => !taken.some((t) => intersects(t, { x: r.x - 40, y: r.y - LABEL, w: r.w + 80, h: r.h + LABEL + 40 }))
        const at = free(left) || !free(above) ? left : above
        taken.push(at)
        prompt.pos = { x: Math.round(at.x), y: Math.round(at.y), w: PROMPT_W }
      }
      return { ...r, prompt }
    }),
  }
}

/** Every row's frames are drawn this tall (a default page's height), each from half to 1¼ its own size. */
const ROW_H = 800

/** The size a frame is drawn at in its round's row: ROW_H tall, from half to 1¼ its own size. */
export function rowSize(vp: Viewport) {
  const s = Math.min(1.25, Math.max(0.5, ROW_H / Math.max(vp.height, 1)))
  return { w: Math.round(vp.width * s), h: Math.round(vp.height * s) }
}

/**
 * How tall a note (or the brief's sticky) is drawn at most, from its words (world units): what a row keeps for it, so
 * rows lie the same where the words are measured (the board) as where they aren't (the daemon, placing images).
 */
export function noteHeight(text: string, sticky = false) {
  // CSS px: a line of words this many characters at most, this tall; the padding and the note's "✦ Agent" over them.
  const [chars, line, pad] = sticky ? [24, 21, 28] : [44, 20, 48]
  const lines = text.split('\n').reduce((n, p) => n + Math.max(1, Math.ceil(p.length / chars)), 0)
  const h = pad + lines * line + (sticky ? 0 : text.split('\n').length * 6)
  return Math.round((sticky ? h : Math.min(NOTE_H, h)) * BOARD_SCALE)
}

/**
 * How tall a prompt is drawn at most (world units): its words' field, its references (four chips a line), its settings
 * and Run, and under them why its last run failed, else a line or two of why it can't run here.
 */
export function promptHeight(p: Pick<PromptNode, 'inputs' | 'state'>) {
  const refs = Math.max(0, Math.ceil(p.inputs.length / 4) - 1) * 32
  const error = failure(p)
  const said = error ? 8 + error.split('\n').reduce((n, l) => n + Math.max(1, Math.ceil(l.length / 44)), 0) * 16 : 40
  return Math.round((210 + refs + said) * BOARD_SCALE)
}

/** A round's head as drawn (15px type at BOARD_SCALE), its words' width guessed. */
const headSize = (round: Round) => ({
  w: Math.round(((round.n ? `Round ${round.n}` : 'Brief').length + round.kind.length + 2) * 8.6 * BOARD_SCALE),
  h: 22 * BOARD_SCALE,
})

/** A frame with the room for its label above it. */
export const labelled = (r: Rect, gap: number): Rect => ({ x: r.x, y: r.y - gap, w: r.w, h: r.h + gap })

/** Whether two things are less than a gutter (GAP) apart. */
const crowds = (a: Rect, b: Rect) => a.x < b.x + b.w + GAP && b.x < a.x + a.w + GAP && a.y < b.y + b.h + GAP && b.y < a.y + a.h + GAP

/**
 * Where everything is, by a few rules. What was put by hand stays where it was put. Every other round gets a row, top
 * to bottom: its head over the brief's sticky, its notes in a column and its frames (from the same x in every row), all
 * from one top line, a gutter (GAP) apart; frames ROW_H tall (from half to 1¼ their size). A row starts below the rows
 * before it and below every round before it that is all put by hand (a prompt's images, say); along it, each thing
 * moves right past anything put by hand it would crowd, so nothing lands on what was put there. A note takes the room
 * its words take at most (noteHeight), measured or not, so the daemon places things where the board draws them. A
 * round all put by hand whose row was kept (rowPos) keeps its head there, and the rows below below the row's room.
 */
export function arrange(canvas: Canvas, heights: Heights = {}): Arranged {
  /** A note's or a prompt's height as drawn (measured, else the most it takes), and what its row keeps for it (the larger). */
  const height = (key: string, most: number) => heights[key] ?? most
  const keep = (key: string, most: number) => Math.max(height(key, most), most)
  const rects = new Map<string, Rect>()
  /** What was put by hand, as it takes room: what rows go around. */
  const walls: Rect[] = []
  const fix = (key: string, rect: Rect, room = rect) => { rects.set(key, rect); walls.push(room) }
  /** A note or a prompt put by hand: drawn as tall as it is, taking the room its row would keep for it. */
  const fixNote = (key: string, pos: Pos, most: number) => fix(key, rectOf(pos, height(key, most)), rectOf(pos, keep(key, most)))
  for (const round of canvas.rounds) {
    if (round.ask !== undefined && round.askPos) fixNote(keyOf.ask(round.id), round.askPos, noteHeight(round.ask, true))
    // A note is as wide as notes are, and a prompt as prompts are, wherever it was put.
    for (const c of round.cards) if (c.pos) fixNote(keyOf.card(c.id), { ...c.pos, w: CARD_W }, noteHeight(c.text))
    const p = round.prompt
    if (p?.pos) fixNote(keyOf.prompt(p.id), { ...p.pos, w: PROMPT_W }, promptHeight(p))
    for (const f of round.frames) {
      if (!f.pos) continue
      const r = rectOf(f.pos, frameHeight(f.viewport, f.pos.w))
      fix(keyOf.frame(f.id), r, labelled(r, LABEL))
    }
  }
  /** The first x from `x` on where a box crowds nothing put by hand. */
  const free = (x: number, y: number, w: number, h: number) => {
    for (let tries = 0; tries < 100; tries++) {
      const hits = walls.filter((r) => crowds(r, { x, y, w, h }))
      if (!hits.length) break
      x = Math.max(...hits.map((r) => r.x + r.w)) + GAP
    }
    return x
  }

  const heads: Head[] = []
  let y = 0
  /** The bottom of the rounds so far that are all put by hand, and room below it: where the next row may start. */
  let floor = -Infinity
  for (const round of canvas.rounds) {
    const ask = round.ask !== undefined && !round.askPos
    const cards = round.cards.filter((c) => !c.pos)
    const frames = round.frames.filter((f) => !f.pos)
    const prompt = round.prompt && !round.prompt.pos ? round.prompt : undefined
    if (!ask && !cards.length && !frames.length && !prompt) {
      // Its row kept where it was: its head there, and the rows below below its room (not what was moved out of it).
      if (round.rowPos) {
        const { x, y: at, h = 0 } = round.rowPos
        heads.push({ round, x, y: at, ...headSize(round), bottom: at + h })
        floor = Math.max(floor, at + h + ROW_GAP)
        continue
      }
      const keys = [
        ...(round.ask !== undefined ? [keyOf.ask(round.id)] : []), ...(round.prompt ? [keyOf.prompt(round.prompt.id)] : []),
        ...round.cards.map((c) => keyOf.card(c.id)), ...round.frames.map((f) => keyOf.frame(f.id)),
      ]
      for (const k of keys) { const r = rects.get(k)!; floor = Math.max(floor, r.y + r.h + ROW_GAP) }
      continue
    }
    y = Math.max(y, floor)
    // One top line for everything in the row, under its head and the frames' labels.
    const top = y + HEAD_H + LABEL
    let x = 0
    let bottom = top
    /** Room along the row, `w` wide and `room` tall from the top line: where it starts. */
    const take = (w: number, room: number) => {
      const at = x = free(x, top - LABEL, w, room + LABEL)
      bottom = Math.max(bottom, top + room)
      x += w + GAP
      return at
    }
    if (ask) {
      const k = keyOf.ask(round.id)
      const most = noteHeight(round.ask!, true)
      rects.set(k, { x: take(STICKY_W, keep(k, most)), y: top, w: STICKY_W, h: height(k, most) })
    }
    // The notes one under the other, and the prompt under them: in the notes' column.
    const column = [
      ...cards.map((c) => ({ key: keyOf.card(c.id), w: CARD_W, most: noteHeight(c.text) })),
      ...(prompt ? [{ key: keyOf.prompt(prompt.id), w: PROMPT_W, most: promptHeight(prompt) }] : []),
    ]
    if (column.length) {
      const at = take(CARD_W, column.reduce((s, c) => s + keep(c.key, c.most) + CARD_GAP, -CARD_GAP))
      let cy = top
      for (const c of column) {
        const h = height(c.key, c.most)
        rects.set(c.key, { x: at, y: cy, w: c.w, h })
        cy += h + CARD_GAP
      }
    }
    // Frames start in one column in every row, right of the notes' (empty or not).
    x = Math.max(x, CARD_W + GAP)
    for (const f of frames) {
      const { w, h } = rowSize(f.viewport)
      rects.set(keyOf.frame(f.id), { x: take(w, h), y: top, w, h })
    }
    // The head over the notes' column (clear of the frames' labels), moved right past anything put by hand there.
    const size = headSize(round)
    heads.push({ round, x: free(0, y, size.w, size.h), y, ...size, bottom })
    y = bottom + ROW_GAP
  }

  const items: Item[] = []
  for (const round of canvas.rounds) {
    if (round.ask !== undefined) items.push({ key: keyOf.ask(round.id), kind: 'ask', id: round.id, round, rect: rects.get(keyOf.ask(round.id))!, ask: round.ask })
    for (const card of round.cards) items.push({ key: keyOf.card(card.id), kind: 'card', id: card.id, round, rect: rects.get(keyOf.card(card.id))!, card })
    if (round.prompt) items.push({ key: keyOf.prompt(round.prompt.id), kind: 'prompt', id: round.prompt.id, round, rect: rects.get(keyOf.prompt(round.prompt.id))!, prompt: round.prompt })
    for (const frame of round.frames) items.push({ key: keyOf.frame(frame.id), kind: 'frame', id: frame.id, round, rect: rects.get(keyOf.frame(frame.id))!, frame })
  }
  return { items, byKey: new Map(items.map((i) => [i.key, i])), heads, bounds: boundsOf(items.map((i) => i.rect)) }
}

export function boundsOf(rects: Rect[]): Rect {
  if (!rects.length) return { x: 0, y: 0, w: 0, h: 0 }
  const x = Math.min(...rects.map((r) => r.x))
  const y = Math.min(...rects.map((r) => r.y))
  return { x, y, w: Math.max(...rects.map((r) => r.x + r.w)) - x, h: Math.max(...rects.map((r) => r.y + r.h)) - y }
}

export const intersects = (a: Rect, b: Rect) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h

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
      const row = want.get(keyOf.row(r.id))
      const prompt = r.prompt && want.get(keyOf.prompt(r.prompt.id))
      return {
        ...r,
        ...(ask ? { askPos: ask } : {}),
        ...(row ? { rowPos: row } : {}),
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
    at.set(keyOf.row(r.id), r.rowPos)
    if (r.prompt) at.set(keyOf.prompt(r.prompt.id), r.prompt.pos)
    for (const c of r.cards) at.set(keyOf.card(c.id), c.pos)
    for (const f of r.frames) at.set(keyOf.frame(f.id), f.pos)
  }
  return at
}

/**
 * What moving or resizing things by hand places (`want`, by key), so nothing else moves: the rest of each row they
 * leave fixed where it's drawn now, and its row kept (its head, and its room, so the rows below keep their place
 * wherever what left it goes); and so for any other row they'd move along, or whose head they'd move. `heights`: as
 * the board measures them.
 */
export function placeByHand(canvas: Canvas, heights: Heights, want: Map<string, Pos>): Map<string, Pos> {
  const a = arrange(canvas, heights)
  const at = placedAt(canvas)
  const out = new Map(want)
  const pinned = new Set<string>()
  const pin = (round: string) => {
    if (pinned.has(round)) return
    pinned.add(round)
    const head = a.heads.find((h) => h.round.id === round)
    // (One all put by hand already has nothing that could move.)
    if (!head) return
    for (const i of a.items) if (i.round.id === round && !out.has(i.key) && !at.get(i.key)) out.set(i.key, { x: i.rect.x, y: i.rect.y, w: i.rect.w })
    out.set(keyOf.row(round), { x: head.x, y: head.y, w: head.w, h: head.bottom - head.y })
  }
  for (const k of want.keys()) { const r = a.byKey.get(k)?.round.id; if (r) pin(r) }
  const away = (p: { x: number; y: number }, q: { x: number; y: number }) => Math.abs(p.x - q.x) > 0.5 || Math.abs(p.y - q.y) > 0.5
  // Each row pinned keeps the rows below where they are; one what was moved lands on would still move along: pinned too.
  for (let tries = 0; tries <= canvas.rounds.length; tries++) {
    const b = arrange(placeItems(canvas, out), heights)
    const moved = new Set<string>()
    for (const i of a.items) {
      const r = b.byKey.get(i.key)?.rect
      if (!want.has(i.key) && r && (away(r, i.rect) || Math.abs(r.w - i.rect.w) > 0.5)) moved.add(i.round.id)
    }
    for (const h of a.heads) { const now = b.heads.find((x) => x.round.id === h.round.id); if (!now || away(now, h)) moved.add(h.round.id) }
    const more = [...moved].filter((r) => !pinned.has(r))
    if (!more.length) break
    more.forEach(pin)
  }
  return out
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
export type PromptChange = { text?: string; inputs?: string[]; n?: number; size?: Viewport; quality?: Quality; model?: string; mode?: RunMode }

export type PromptSpec = {
  text: string
  /** Exact prompts, an image each, instead of fanning `text` out. */
  variants?: { label?: string; prompt: string }[]
  inputs: string[]
  n: number
  size: Viewport
  quality: Quality
  /** The image model it makes images with; without one, its first run takes the default. */
  model?: string
  /** Several images: fanned out (variants, without one) or as written (alternatives). */
  mode?: RunMode
  /** Where it goes without references: about here (moved down past what's there). */
  centre: { x: number; y: number }
}

/** A prompt as a round of its own, nothing made yet: right of its references (past what's in the way), else about `centre`. */
export function addPromptNode(canvas: Canvas, spec: PromptSpec): { canvas: Canvas; round: Round } {
  const n = nextRound(canvas)
  const at = spotFor(arrange(canvas), spec.inputs, spec.variants?.length ?? spec.n, spec.size, spec.centre, PROMPT_W + BESIDE)
  return withPromptRound(canvas, n, {
    id: promptId(`r${n}`), text: spec.text.trim(), inputs: [...new Set(spec.inputs)], n: spec.n, size: spec.size, quality: spec.quality,
    ...(spec.model ? { model: spec.model } : {}),
    ...(spec.mode === 'alternatives' && !spec.variants?.length ? { mode: spec.mode } : {}),
    ...(spec.variants?.length ? { variants: spec.variants.map((v) => ({ ...(v.label?.trim() ? { label: v.label.trim() } : {}), prompt: v.prompt.trim() })) } : {}),
    pos: { x: Math.round(at.x), y: Math.round(at.y), w: PROMPT_W },
  })
}

/** A round `n` of its own for a prompt, after the others: built on what the prompt is made from. */
function withPromptRound(canvas: Canvas, n: number, prompt: PromptNode): { canvas: Canvas; round: Round } {
  const round: Round = { id: `r${n}`, n, kind: 'Prompt', at: Date.now(), cards: [], frames: [], prompt, ...(prompt.inputs.length ? { from: prompt.inputs } : {}) }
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
      const { mode: _, ...rest } = p
      const mode = change.mode ?? p.mode
      const next: PromptNode = {
        ...rest,
        ...(mode === 'alternatives' ? { mode } : {}),
        ...(said ? { text } : {}),
        ...(change.n !== undefined ? { n: change.n } : {}),
        ...(change.inputs ? { inputs: [...new Set(change.inputs)] } : {}),
        ...(change.size ? { size: change.size } : {}),
        ...(change.quality ? { quality: change.quality } : {}),
        ...(change.model ? { model: change.model } : {}),
        ...(variants && !said && !counted && mode !== 'alternatives' ? { variants } : {}),
      }
      return { ...r, prompt: next }
    }),
  }
}

/**
 * A run of a prompt: its images waiting to be made (capturing), each with what it's made from as the prompt says now,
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
  // Alternatives are told apart by their place in the run, not by a direction's title.
  const alternatives = !p.variants?.length && p.mode === 'alternatives' && variants.length > 1
  const frames = variants.map((v, k): Frame => {
    const letter = letterAt(first + k)
    return {
      id: `${round.id}${letter.toLowerCase()}`, letter, label: alternatives ? `${k + 1}/${variants.length}` : v.label ?? '', url: '', kind: 'image',
      viewport: p.size, scheme: 'light', prompt: v.prompt, inputs: p.inputs, model, state: { kind: 'capturing' },
      pos: { x: Math.round(at.x + k * (w + IMAGE_GAP)), y: Math.round(at.y), w },
    }
  })
  const next: Round = { ...round, frames: [...round.frames, ...frames], prompt: promptTo.running({ ...p, model, made: first + frames.length }) }
  return { canvas: { ...canvas, rounds: canvas.rounds.map((r) => r.id === round.id ? next : r) }, round: next, frames }
}

/** A copy of a prompt, none of its images: a round of its own, under it (past what's there). */
export function duplicatePrompt(canvas: Canvas, id: string): { canvas: Canvas; round: Round } {
  const found = canvas.rounds.find((r) => r.prompt?.id === id)?.prompt
  if (!found) throw new Error(`No prompt ${id} on the canvas.`)
  const a = arrange(canvas)
  const r = a.byKey.get(keyOf.prompt(id))!.rect
  const at = clearOf(a, { x: r.x, y: r.y + r.h + GAP }, { w: PROMPT_W, h: promptHeight(found) }, 'down')
  const n = nextRound(canvas)
  const { state: _s, made: _m, pos: _p, ...settings } = found
  return withPromptRound(canvas, n, { ...settings, inputs: [...found.inputs], id: promptId(`r${n}`), pos: { x: Math.round(at.x), y: Math.round(at.y), w: PROMPT_W } })
}

/** Where new things go when no place is asked for: under everything there is. */
export const underAll = (a: Arranged) => a.items.length ? { x: a.bounds.x + 400, y: a.bounds.y + a.bounds.h + 320 } : { x: 0, y: 0 }

/** Going under a prompt's inputs rather than beside them costs as much as this far further along. */
const UNDER = 600

/**
 * Where a prompt's images go: as near their inputs as there's room, beside them (centred on their middle, else further
 * down that column or right along that line) or under them (else further right), whichever moves least; with no
 * inputs, at `fallback` (moved down past what's there). `lead`: room before them, for the prompt itself.
 */
export function spotFor(a: Arranged, inputs: string[], n: number, size: Viewport, fallback: { x: number; y: number }, lead = 0) {
  const w = size.width
  const h = lead ? Math.max(frameHeight(size, w), promptHeight({ inputs })) : frameHeight(size, w)
  const total = { w: lead + n * w + (n - 1) * IMAGE_GAP, h }
  const from = inputs.map((id) => a.byKey.get(keyOf.frame(id))?.rect).filter((r): r is Rect => Boolean(r))
  if (!from.length) return clearOf(a, { x: fallback.x - total.w / 2, y: fallback.y - total.h / 2 }, total, 'down')
  const b = boundsOf(from)
  const beside = { x: b.x + b.w + BESIDE, y: Math.round(b.y + b.h / 2 - h / 2) }
  const under = { x: b.x, y: b.y + b.h + BESIDE + LABEL }
  const spots = [
    { at: clearOf(a, beside, total, 'down'), from: beside, extra: 0 },
    { at: clearOf(a, beside, total, 'right'), from: beside, extra: 0 },
    { at: clearOf(a, under, total, 'right'), from: under, extra: UNDER },
  ]
  const cost = (s: (typeof spots)[number]) => s.at.x - s.from.x + s.at.y - s.from.y + s.extra
  return spots.reduce((best, s) => cost(s) < cost(best) ? s : best).at
}

/** A box `total` big at `at` (its top left, its label above it), moved right or down until it crowds nothing there. */
function clearOf(a: Arranged, at: { x: number; y: number }, total: { w: number; h: number }, way: 'right' | 'down') {
  const things = [...a.items.map((i) => i.kind === 'frame' ? labelled(i.rect, LABEL) : i.rect), ...a.heads]
  let { x, y } = at
  for (let tries = 0; tries < 40; tries++) {
    const hit = things.filter((r) => crowds(r, { x, y: y - LABEL, w: total.w, h: total.h + LABEL }))
    if (!hit.length) break
    if (way === 'right') x = Math.max(...hit.map((r) => r.x + r.w)) + GAP
    else y = Math.max(...hit.map((r) => r.y + r.h)) + GAP + LABEL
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

/** Images the user dropped or pasted: a round of their own (or more of one), each put where `place` says, waiting for its file (capturing). */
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
    return { id: `${round.id}${letter.toLowerCase()}`, letter, label: image.label, url: '', kind: 'image', added: true, viewport: image.viewport, scheme: 'light', pos, state: { kind: 'capturing' } }
  })
  const next = { ...round, frames: [...round.frames, ...frames] }
  const rounds = round.frames.length ? canvas.rounds.map((r) => r.id === round.id ? next : r) : [...canvas.rounds, next]
  return { canvas: { ...canvas, last: Math.max(canvas.last ?? 0, next.n), rounds }, round: next, frames }
}

type PageSpec = { url: string; label?: string; width?: number; height?: number; scheme?: Scheme }
/** What the agent adds (canvas_add): a title, the brief, a round, a card, frames of pages, and which frames go on. */
export type AddSpec = {
  title?: string
  brief?: { ask: string; read?: string }
  round?: { kind: string; card?: string; from?: string[] }
  card?: string
  frames?: PageSpec[]
  pick?: { frame: string; as: 'chosen' | 'dropped' | 'none' }[]
}

/** The brief (round 0) set: its ask, and the agent's read as its card; where it was, kept. */
function setBrief(rounds: Round[], { ask, read }: { ask: string; read?: string }): Round[] {
  const old = rounds.find((r) => r.n === 0)
  const brief: Round = {
    id: 'brief', n: 0, kind: 'The ask', at: old?.at ?? Date.now(), ask,
    cards: read ? [{ id: 'brief-1', text: read }] : old?.cards ?? [], frames: old?.frames ?? [],
    ...(old?.askPos ? { askPos: old.askPos } : {}),
    ...(old?.rowPos ? { rowPos: old.rowPos } : {}),
  }
  return [brief, ...rounds.filter((r) => r.n !== 0)]
}

/** Frames of pages after a round's own, each waiting to be captured (capturing). */
function pageFrames(round: Round, pages: PageSpec[]): Frame[] {
  return pages.map((f, k): Frame => {
    const letter = LETTERS[(round.frames.length + k) % LETTERS.length]!
    return {
      id: `${round.id === 'brief' ? 'b' : round.id}${letter.toLowerCase()}`, letter, label: f.label ?? '', url: f.url,
      viewport: { width: f.width ?? DEFAULT_VIEWPORT.width, height: f.height ?? DEFAULT_VIEWPORT.height },
      scheme: f.scheme ?? 'light', state: { kind: 'capturing' },
    }
  })
}

/** Frames picked (chosen, dropped) or unpicked (none). */
function pickFrames(rounds: Round[], picks: Map<string, 'chosen' | 'dropped' | 'none'>): Round[] {
  return rounds.map((r) => ({
    ...r,
    frames: r.frames.map((f) => {
      const as = picks.get(f.id)
      if (!as) return f
      const { pick: _, ...rest } = f
      return as === 'none' ? rest : { ...rest, pick: as }
    }),
  }))
}

/**
 * What the agent asks added, in order: the title, the brief, a new round, a card and frames on the latest round, picks.
 * The canvas then, the frames made (to capture), and what was done, in words.
 */
export function addPages(canvas: Canvas, spec: AddSpec): { canvas: Canvas; frames: Frame[]; done: string[] } {
  const done: string[] = []
  const next = { ...canvas, rounds: [...canvas.rounds] }
  const ids = new Set(next.rounds.flatMap((r) => r.frames.map((f) => f.id)))
  for (const f of spec.round?.from ?? []) if (!ids.has(f)) throw new Error(`No frame ${f} to build on (frames: ${[...ids].join(', ') || 'none'}).`)
  for (const p of spec.pick ?? []) if (!ids.has(p.frame)) throw new Error(`No frame ${p.frame} to pick.`)
  if (spec.title) { next.title = spec.title; done.push(`titled it “${spec.title}”`) }
  if (spec.brief) {
    const had = next.rounds.some((r) => r.n === 0)
    next.rounds = setBrief(next.rounds, spec.brief)
    done.push(had ? 'changed the brief' : 'added the brief')
  }
  if (spec.round) {
    const n = nextRound(next)
    next.last = n
    next.rounds.push({
      id: `r${n}`, n, kind: spec.round.kind, at: Date.now(), cards: [], frames: [],
      ...(spec.round.from?.length ? { from: spec.round.from } : {}),
    })
    done.push(`added round ${n} (${spec.round.kind})`)
  }
  const card = spec.round?.card ?? spec.card
  const i = next.rounds.length - 1
  const target = next.rounds[i]
  if ((card || spec.frames?.length) && !target) throw new Error('Start with a brief or a round.')
  const where = (r: Round) => r.n ? `round ${r.n}` : 'the brief'
  if (target && card) {
    next.rounds[i] = { ...target, cards: [...target.cards, { id: `${target.id}-${target.cards.length + 1}`, text: card }] }
    done.push(`added a card to ${where(target)}`)
  }
  let frames: Frame[] = []
  if (target && spec.frames?.length) {
    const round = next.rounds[i]!
    frames = pageFrames(round, spec.frames)
    next.rounds[i] = { ...round, frames: [...round.frames, ...frames] }
    done.push(`added ${frames.length} frame${frames.length === 1 ? '' : 's'} to ${where(round)}: ${frames.map((f) => f.id).join(', ')}`)
  }
  if (spec.pick?.length) {
    next.rounds = pickFrames(next.rounds, new Map(spec.pick.map((p) => [p.frame, p.as])))
    done.push(spec.pick.map((p) => `${p.frame} ${p.as === 'none' ? 'unpicked' : p.as}`).join(', '))
  }
  return { canvas: next, frames, done }
}

/** A frame's name for its label: its label, else its prompt, else its address, without the scheme. */
export function frameTitle(frame: Frame) {
  if (frame.label) return frame.label
  if (frame.prompt) return frame.prompt
  if (frame.added) return PASTED_LABEL
  return frame.url.replace(/^https?:\/\//, '').replace(/\/$/, '')
}
