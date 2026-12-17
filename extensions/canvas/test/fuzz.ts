// Random canvases, made the way the app makes them (the agent's rounds, prompts put on the board from references and
// run once or more, prompts kept from before they were things (in their round's row), pictures added, things dragged by
// hand), and the layout's score: overlaps, lines through things, crossings, ink, turns, alignment, how full the board
// is, and how much moved that shouldn't have. Seeded and deterministic. Shared by the fuzz test (its invariants over
// many seeds) and the contact sheet (contact-sheet.ts: before and after, by eye).
import type * as EdgesModule from '../src/edges.ts'
import type * as ModelModule from '../src/model.ts'
import type { AddedPlace, Arranged, Rect } from '../src/model.ts'
import { EMPTY, IMAGE_SIZES, type Canvas, type Frame, type PromptNode, type Round, type Viewport } from '../src/shared.ts'

/**
 * The model's surface the harness drives, in any version: prompts as things on the board (addPromptNode, addRun) where
 * it has them, else a prompt's images alone (addPrompt, before prompts were things).
 */
export type Model = Pick<typeof ModelModule, 'arrange' | 'spotFor' | 'addImages' | 'placeItems' | 'underAll'> & Pick<typeof EdgesModule, 'edgesOf'> & {
  keyOf: Omit<typeof ModelModule.keyOf, 'prompt'> & { prompt?: (id: string) => string }
  addPromptNode?: typeof ModelModule.addPromptNode
  addRun?: typeof ModelModule.addRun
  /** What a move by hand places (the rest of what would move fixed where it is), where the model has it. */
  placeByHand?: typeof ModelModule.placeByHand
  addPrompt?: (canvas: Canvas, spec: { prompt: string; inputs: string[]; n: number; size: Viewport; model: string; at: { x: number; y: number } }) => { canvas: Canvas }
}

/** mulberry32: a small seeded random. */
export function rng(seed: number) {
  let a = seed >>> 0
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  return {
    next,
    int: (lo: number, hi: number) => lo + Math.floor(next() * (hi - lo + 1)),
    pick: <T>(xs: readonly T[]): T => xs[Math.floor(next() * xs.length)]!,
    chance: (p: number) => next() < p,
  }
}

/** Pages' viewports and pictures' sizes, from a phone to a banner. */
const PAGES: Viewport[] = [
  { width: 1280, height: 800 }, { width: 1280, height: 800 }, { width: 1440, height: 900 }, { width: 390, height: 844 },
  { width: 1920, height: 1080 }, { width: 768, height: 1024 }, { width: 2400, height: 600 }, { width: 600, height: 1800 },
]
const PICTURES: Viewport[] = [
  { width: 1024, height: 1024 }, { width: 6000, height: 4000 }, { width: 800, height: 1200 }, { width: 3000, height: 600 }, { width: 240, height: 240 },
]
const WORDS = 'the layout reads calm when every row shares a baseline and lines run through gutters not pictures'.split(' ')
const KINDS = ['Directions', 'Merge A and B', 'Refine', 'In a lane', 'Variants', 'Polish']

const text = (r: ReturnType<typeof rng>, words: number) => Array.from({ length: words }, () => r.pick(WORDS)).join(' ')

/** What happens to a canvas, step by step: the same whatever the layout makes of it. */
export type Op =
  | { kind: 'brief'; ask: string; read?: string }
  | { kind: 'round'; name: string; cards: string[]; frames: Viewport[]; from?: string[]; pick?: string[] }
  | { kind: 'append'; frames: Viewport[]; card?: string }
  /** A prompt put on the board from `inputs`, run `runs` times. */
  | { kind: 'prompt'; inputs: string[]; n: number; size: Viewport; runs: number }
  /** A prompt kept from before prompts were things, its images made: in its round's row, nothing put by hand. */
  | { kind: 'rowPrompt'; inputs: string[]; n: number; size: Viewport }
  | { kind: 'added'; sizes: Viewport[]; near?: string; dx: number; dy: number }
  | { kind: 'move'; key: string; how: 'onto' | 'far' | 'nudge'; target?: string; dx: number; dy: number }

/** A seed's story: a brief maybe, then rounds, prompts, added pictures and moves by hand. */
export function story(seed: number): Op[] {
  const r = rng(seed)
  const ops: Op[] = []
  const frames: string[] = []
  const keys: string[] = []
  let n = 0
  let last: string[] = []
  if (r.chance(0.6)) {
    ops.push({ kind: 'brief', ask: text(r, r.int(4, 30)), ...(r.chance(0.5) ? { read: text(r, r.int(10, 120)) } : {}) })
    keys.push('a:brief')
    if (ops.at(-1)!.kind === 'brief' && (ops.at(-1) as { read?: string }).read) keys.push('c:brief-1')
  }
  // Three kinds of canvas: a bit of everything, the agent's rounds of pages, and pictures prompted from pictures.
  const flavour = seed % 3
  const steps = r.int(2, flavour === 2 ? 10 : 9)
  for (let s = 0; s < steps; s++) {
    const raw = r.next()
    const roll = flavour === 1 ? raw * 0.5 + (raw > 0.9 ? 0.4 : 0) : flavour === 2 ? (frames.length ? 0.5 + raw * 0.38 : 0.75) : raw
    if (roll < 0.4 || (!frames.length && flavour !== 2)) {
      n++
      const id = `r${n}`
      const count = r.int(1, 5)
      const vps = Array.from({ length: count }, () => r.pick(PAGES))
      const cards = Array.from({ length: r.int(0, 2) }, () => text(r, r.int(3, 160)))
      const from = frames.length && r.chance(0.35) ? [r.pick(frames)] : undefined
      const pick = !from && last.length && r.chance(0.7) ? last.filter(() => r.chance(0.5)) : undefined
      ops.push({ kind: 'round', name: r.pick(KINDS), cards, frames: vps, ...(from ? { from } : {}), ...(pick?.length ? { pick } : {}) })
      last = vps.map((_, k) => `${id}${'abcdefghijklmnopqrstuvwxyz'[k]}`)
      frames.push(...last)
      keys.push(...last.map((f) => `f:${f}`), ...cards.map((_, k) => `c:${id}-${k + 1}`))
    } else if (roll < 0.5 && last.length && last.length < 6) {
      const more = Array.from({ length: r.int(1, 2) }, () => r.pick(PAGES))
      const id = last[0]!.slice(0, -1)
      const made = more.map((_, k) => `${id}${'abcdefghijklmnopqrstuvwxyz'[last.length + k]}`)
      ops.push({ kind: 'append', frames: more })
      last = [...last, ...made]
      frames.push(...made)
      keys.push(...made.map((f) => `f:${f}`))
    } else if (roll < 0.72 && frames.length) {
      n++
      // Mostly from what was made last (a chain), else from anything (a fan out).
      const recent = frames.slice(-3)
      const inputs = [...new Set(Array.from({ length: r.int(1, 2) }, () => r.pick(r.chance(0.6) ? recent : frames)))]
      const count = r.int(1, 4)
      const size = r.pick(IMAGE_SIZES)
      // Mostly a prompt put on the board and run (once, again, or not yet); now and then one kept from before.
      const kept = r.chance(0.15)
      const runs = kept ? 1 : r.pick([0, 1, 1, 1, 2])
      ops.push(kept ? { kind: 'rowPrompt', inputs, n: count, size } : { kind: 'prompt', inputs, n: count, size, runs })
      const made = Array.from({ length: count * runs }, (_, k) => `r${n}${'abcdefgh'[k]}`)
      frames.push(...made)
      keys.push(`p:r${n}-p`, ...made.map((f) => `f:${f}`))
    } else if (roll < 0.82) {
      n++
      const count = r.int(1, 3)
      const near = r.chance(0.4) ? r.pick(keys) : undefined
      ops.push({ kind: 'added', sizes: Array.from({ length: count }, () => r.pick(PICTURES)), ...(near ? { near } : {}), dx: r.int(-800, 3000), dy: r.int(-800, 2000) })
      const made = Array.from({ length: count }, (_, k) => `r${n}${'abc'[k]}`)
      frames.push(...made)
      keys.push(...made.map((f) => `f:${f}`))
    } else {
      const key = r.pick(keys)
      const how = r.pick(['onto', 'far', 'nudge'] as const)
      ops.push({ kind: 'move', key, how, ...(how === 'onto' ? { target: r.pick(keys) } : {}), dx: r.int(-300, 300), dy: r.int(-300, 300) })
    }
  }
  return ops
}

/** A note's or the brief's height as the board measures it (world units), from its words. */
export function heightOf(words: string, sticky = false) {
  const lines = Math.ceil(words.length / (sticky ? 27 : 52))
  return Math.round((sticky ? 28 + lines * 20 : Math.min(400, 48 + lines * 19)) * 2.5)
}

export type Played = {
  canvas: Canvas
  heights: Record<string, number>
  /** Keys the user put where they are (dragged, dropped at a point): what they overlap is theirs. */
  byHand: Set<string>
  /** Per step that adds: how many items already there moved; per move: how many else moved (of other rounds, where moves don't fix what would). */
  moved: { op: Op['kind'] | 'drop'; n: number }[]
}

const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'
/** A prompt's height as the board measures it (world units): its card, without a line of why it can't run. */
const promptDrawn = (inputs: string[]) => Math.round((210 + Math.max(0, Math.ceil(inputs.length / 4) - 1) * 32) * 2.5)
/** Where an arranged item's id is: a frame's, else a prompt's (in a version with prompts). */
export const rectIn = (m: Model, a: Arranged) => (id: string) => (a.byKey.get(m.keyOf.frame(id)) ?? (m.keyOf.prompt ? a.byKey.get(m.keyOf.prompt(id)) : undefined))?.rect
const page = (id: string, letter: string, vp: Viewport): Frame => ({ id, letter, label: id, url: `http://localhost/${id}`, viewport: vp, scheme: 'light' })

/** The story played on a model: the canvas it ends with, and what moved on the way. */
export function play(m: Model, ops: Op[]): Played {
  let canvas: Canvas = { ...EMPTY, title: 'fuzz' }
  const heights: Record<string, number> = {}
  const byHand = new Set<string>()
  const moved: Played['moved'] = []
  const nextN = () => Math.max(canvas.last ?? 0, canvas.rounds.reduce((x, r) => Math.max(x, r.n), 0)) + 1
  for (const op of ops) {
    const before = m.arrange(canvas, heights)
    let skip: string | undefined
    if (op.kind === 'brief') {
      const brief: Round = { id: 'brief', n: 0, kind: 'The ask', at: 0, ask: op.ask, cards: op.read ? [{ id: 'brief-1', text: op.read }] : [], frames: [] }
      heights['a:brief'] = heightOf(op.ask, true)
      if (op.read) heights['c:brief-1'] = heightOf(op.read)
      canvas = { ...canvas, rounds: [brief, ...canvas.rounds] }
    } else if (op.kind === 'round') {
      const n = nextN()
      const id = `r${n}`
      const picks = new Set(op.pick ?? [])
      const rounds = canvas.rounds.map((r) => ({ ...r, frames: r.frames.map((f) => picks.has(f.id) ? { ...f, pick: 'chosen' as const } : f) }))
      const cards = op.cards.map((t, k) => { heights[`c:${id}-${k + 1}`] = heightOf(t); return { id: `${id}-${k + 1}`, text: t } })
      const frames = op.frames.map((vp, k) => page(`${id}${LETTERS[k]!.toLowerCase()}`, LETTERS[k]!, vp))
      canvas = { ...canvas, rounds: [...rounds, { id, n, kind: op.name, at: 0, cards, frames, ...(op.from ? { from: op.from } : {}) }] }
    } else if (op.kind === 'append') {
      const i = canvas.rounds.length - 1
      const round = canvas.rounds[i]!
      const frames = op.frames.map((vp, k) => { const at = round.frames.length + k; return page(`${round.id}${LETTERS[at]!.toLowerCase()}`, LETTERS[at]!, vp) })
      canvas = { ...canvas, rounds: canvas.rounds.map((r, j) => j === i ? { ...r, frames: [...r.frames, ...frames] } : r) }
    } else if (op.kind === 'prompt') {
      const inputs = op.inputs.filter((id) => before.byKey.has(m.keyOf.frame(id)))
      // Placed where the daemon places them: notes' words unmeasured.
      const blind = m.arrange(canvas)
      if (m.addPromptNode && m.addRun) {
        const node = m.addPromptNode(canvas, { text: 'Make it calmer', inputs, n: op.n, size: op.size, quality: 'low', centre: m.underAll(blind) })
        canvas = node.canvas
        heights[`p:${node.round.prompt!.id}`] = promptDrawn(inputs)
        for (let k = 0; k < op.runs; k++) canvas = m.addRun(canvas, node.round.prompt!.id, 'm').canvas
      } else if (op.runs) {
        // Before prompts were things: its images alone, as many as its runs made.
        const at = m.spotFor(blind, inputs, op.n * op.runs, op.size, m.underAll(blind))
        canvas = m.addPrompt!(canvas, { prompt: 'Make it calmer', inputs, n: op.n * op.runs, size: op.size, model: 'm', at }).canvas
      } else continue
    } else if (op.kind === 'rowPrompt') {
      const inputs = op.inputs.filter((id) => before.byKey.has(m.keyOf.frame(id)))
      const n = Math.max(nextN(), (canvas.last ?? 0) + 1)
      const id = `r${n}`
      const frames = Array.from({ length: op.n }, (_, k): Frame => ({
        id: `${id}${LETTERS[k]!.toLowerCase()}`, letter: LETTERS[k]!, label: '', url: '', kind: 'image', viewport: op.size, scheme: 'light', prompt: 'Make it calmer', inputs,
      }))
      const prompt: PromptNode = { id: `${id}-p`, text: 'Make it calmer', inputs, n: op.n, size: op.size, quality: 'low', made: op.n }
      heights[`p:${prompt.id}`] = promptDrawn(inputs)
      canvas = { ...canvas, last: n, rounds: [...canvas.rounds, { id, n, kind: 'Prompt', at: 0, cards: [], frames, prompt, ...(inputs.length ? { from: inputs } : {}) }] }
    } else if (op.kind === 'added') {
      const near = op.near ? before.byKey.get(op.near)?.rect : undefined
      const place: AddedPlace = near ? { at: { x: near.x + near.w / 2 + op.dx, y: near.y + near.h / 2 + op.dy } } : {}
      const made = m.addImages(canvas, op.sizes.map((vp, k) => ({ label: `pic ${k}`, viewport: vp })), place)
      canvas = made.canvas
      if (near) for (const f of made.frames) byHand.add(m.keyOf.frame(f.id))
    } else {
      const item = before.byKey.get(op.key)
      if (!item) continue
      const target = op.target ? before.byKey.get(op.target)?.rect : undefined
      const at = op.how === 'onto' && target ? { x: target.x + op.dx, y: target.y + op.dy }
        : op.how === 'far' ? { x: before.bounds.x + before.bounds.w + 2000 + op.dx * 3, y: before.bounds.y + op.dy * 4 }
        : { x: item.rect.x + op.dx, y: item.rect.y + op.dy }
      const want = new Map([[op.key, { x: Math.round(at.x), y: Math.round(at.y), w: Math.round(item.rect.w) }]])
      canvas = m.placeItems(canvas, m.placeByHand ? m.placeByHand(canvas, heights, want) : want)
      byHand.add(op.key)
      skip = op.key
    }
    const after = m.arrange(canvas, heights)
    const round = (key: string) => after.byKey.get(key)?.round.id
    let n = 0
    // (Where moves by hand fix what would move, nothing else may: its row and rounds' heads too.)
    const strict = op.kind === 'move' && Boolean(m.placeByHand)
    for (const i of before.items) {
      if (i.key === skip) continue
      if (op.kind === 'move' && !strict && round(i.key) === round(skip!)) continue
      const now = after.byKey.get(i.key)?.rect
      if (now && (Math.abs(now.x - i.rect.x) > 0.5 || Math.abs(now.y - i.rect.y) > 0.5 || Math.abs(now.w - i.rect.w) > 0.5)) n++
    }
    if (strict) {
      for (const h of before.heads) {
        const now = after.heads.find((x) => x.round.id === h.round.id)
        if (!now || Math.abs(now.x - h.x) > 0.5 || Math.abs(now.y - h.y) > 0.5) n++
      }
    }
    // A picture dropped at a point is put there by hand: what it pushes along is the user's doing (not an add's), but not a move's.
    moved.push({ op: op.kind === 'added' && op.near ? 'drop' : op.kind, n })
  }
  return { canvas, heights, byHand, moved }
}

// ── Scoring ─────────────────────────────────────────────────────────────────────────────────────────────────────────

type Pt = [number, number]
/** A frame's label's room above it at 100%, as the board draws it. */
export const LABEL_ROOM = 26
/** A round's head as drawn: 15px type at 2.5× (its words' width guessed). */
export const headRect = (h: Arranged['heads'][number]): Rect => ({
  x: h.x, y: h.y, w: Math.round(((h.round.n ? `Round ${h.round.n}` : 'Brief').length + h.round.kind.length + 2) * 8.6 * 2.5), h: 22 * 2.5,
})

/** Everything on the board as a box: a frame with its label's room, a prompt, a note, the brief, a head. */
export function boxes(a: Arranged): { key: string; rect: Rect }[] {
  return [
    ...a.items.map((i) => ({ key: i.key, rect: i.kind === 'frame' ? { ...i.rect, y: i.rect.y - LABEL_ROOM, h: i.rect.h + LABEL_ROOM } : i.rect })),
    ...a.heads.map((h) => ({ key: `h:${h.round.id}`, rect: headRect(h) })),
  ]
}

/** Points along a path's lines (M, L, Q and C; a line at each M), curves sampled finely. */
export function points(d: string): Pt[][] {
  const out: Pt[][] = []
  for (const [, cmd, args] of d.matchAll(/([MLQC])([^MLQC]*)/g)) {
    const ps = args!.trim().split(/\s+/).filter(Boolean).map((p) => p.split(',').map(Number) as Pt)
    if (cmd === 'M') { out.push([ps[0]!]); continue }
    const line = out.at(-1)!
    if (cmd === 'L') { line.push(ps[0]!); continue }
    const from = line.at(-1)!
    for (let i = 1; i <= 16; i++) line.push(bez([from, ...ps], i / 16))
  }
  return out
}

function bez(ps: Pt[], t: number): Pt {
  let cur = ps
  while (cur.length > 1) cur = cur.slice(1).map((p, i) => [cur[i]![0] + (p[0] - cur[i]![0]) * t, cur[i]![1] + (p[1] - cur[i]![1]) * t])
  return cur[0]!
}

const inside = (p: Pt, r: Rect, e: number) => p[0] > r.x + e && p[0] < r.x + r.w - e && p[1] > r.y + e && p[1] < r.y + r.h - e

/** Whether a path passes inside a box (along or touching its edge doesn't count). */
export function enters(path: Pt[], r: Rect) {
  for (let i = 1; i < path.length; i++) {
    const [p, q] = [path[i - 1]!, path[i]!]
    const steps = Math.max(1, Math.ceil(Math.hypot(q[0] - p[0], q[1] - p[1]) / 20))
    for (let k = 0; k <= steps; k++) if (inside([p[0] + (q[0] - p[0]) * k / steps, p[1] + (q[1] - p[1]) * k / steps], r, 2)) return true
  }
  return false
}

/**
 * What's wrong with a path's corners, as drawn: a curve tighter on one leg than the other or not a right angle (a kink),
 * a corner rounder or tighter than the rest of its group's, a line going back on itself between two (they ate each
 * other), a line crossing itself.
 */
export function cornerFaults(d: string): string[] {
  const out: string[] = []
  const radii: number[] = []
  const lines: Pt[][] = []
  let at: Pt = [0, 0]
  let along: Pt | undefined
  const len = (p: Pt, q: Pt) => Math.hypot(q[0] - p[0], q[1] - p[1])
  for (const [, cmd, args] of d.matchAll(/([MLC])([^MLC]*)/g)) {
    const ps = args!.trim().split(/\s+/).map((p) => p.split(',').map(Number) as Pt)
    if (cmd === 'M') { at = ps[0]!; along = undefined; lines.push([at]); continue }
    if (cmd === 'L') {
      const to = ps[0]!
      const way: Pt = [to[0] - at[0], to[1] - at[1]]
      if (along && len(at, to) > 0.2 && (Math.abs(way[0] * along[1] - way[1] * along[0]) > 0.5 * len(at, to) || way[0] * along[0] + way[1] * along[1] < 0)) out.push(`back on itself at ${to}`)
      if (len(at, to) > 0.2) along = way
      lines.at(-1)!.push(to)
      at = to
      continue
    }
    const [c1, c2, b] = ps as [Pt, Pt, Pt]
    const [rin, rout] = [len(at, c1) / 0.55, len(c2, b) / 0.55]
    const [u, v]: [Pt, Pt] = [[c1[0] - at[0], c1[1] - at[1]], [b[0] - c2[0], b[1] - c2[1]]]
    if (Math.abs(rin - rout) > 1) out.push(`kinked at ${at}: ${rin.toFixed(1)} in, ${rout.toFixed(1)} out`)
    if (Math.abs(u[0] * v[0] + u[1] * v[1]) > 0.05 * len([0, 0], u) * len([0, 0], v)) out.push(`not square at ${at}`)
    if (along && (along[0] * u[0] + along[1] * u[1] < 0)) out.push(`back on itself into ${at}`)
    radii.push((rin + rout) / 2)
    for (let i = 1; i <= 8; i++) lines.at(-1)!.push(bez([at, c1, c2, b], i / 8))
    along = v
    at = b
  }
  if (radii.length && Math.max(...radii) - Math.min(...radii) > 1) out.push(`corners of ${Math.min(...radii).toFixed(1)} to ${Math.max(...radii).toFixed(1)}`)
  for (const line of lines) {
    for (let i = 1; i < line.length; i++) {
      for (let j = i + 2; j < line.length; j++) {
        const [a, b, c, e] = [line[i - 1]!, line[i]!, line[j - 1]!, line[j]!]
        if (orient(a, b, c) * orient(a, b, e) < 0 && orient(c, e, a) * orient(c, e, b) < 0) out.push(`crosses itself at ${b}`)
      }
    }
  }
  return out
}

const orient = (a: Pt, b: Pt, c: Pt) => Math.sign((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]))
/** Where two paths properly cross (touching or running along each other doesn't count), to the nearest 40 units. */
function crossings(p: Pt[], q: Pt[], at: Set<string>) {
  for (let i = 1; i < p.length; i++) {
    for (let j = 1; j < q.length; j++) {
      const [a, b, c, d] = [p[i - 1]!, p[i]!, q[j - 1]!, q[j]!]
      if (Math.max(a[0], b[0]) < Math.min(c[0], d[0]) || Math.max(c[0], d[0]) < Math.min(a[0], b[0])) continue
      if (Math.max(a[1], b[1]) < Math.min(c[1], d[1]) || Math.max(c[1], d[1]) < Math.min(a[1], b[1])) continue
      const [o1, o2, o3, o4] = [orient(a, b, c), orient(a, b, d), orient(c, d, a), orient(c, d, b)]
      if (o1 * o2 < 0 && o3 * o4 < 0) at.add(`${Math.round(a[0] / 40)},${Math.round(a[1] / 40)}`)
    }
  }
}

/**
 * Stretches where lines of different groups (by their ids) run along each other, one on the other, for more than a few
 * units: straight segments on one line (within a unit), overlapping.
 */
export function along(paths: { ids: string[]; pts: Pt[] }[]) {
  const straight = paths.map((p) => p.pts.slice(1).flatMap((q, i) => {
    const a = p.pts[i]!
    return Math.abs(a[0] - q[0]) < 0.01 || Math.abs(a[1] - q[1]) < 0.01 ? [[a, q] as [Pt, Pt]] : []
  }))
  let n = 0
  for (let i = 0; i < paths.length; i++) {
    for (let j = i + 1; j < paths.length; j++) {
      if (paths[i]!.ids.join() === paths[j]!.ids.join()) continue
      for (const [a, b] of straight[i]!) {
        for (const [c, d] of straight[j]!) {
          // (Along x where it runs across, y where up and down; the other the line it's on.)
          const ax = Math.abs(a[0] - b[0]) < 0.01 ? 1 : 0
          if (ax !== (Math.abs(c[0] - d[0]) < 0.01 ? 1 : 0) || Math.abs(a[ax ^ 1]! - c[ax ^ 1]!) > 1) continue
          const lo = Math.max(Math.min(a[ax]!, b[ax]!), Math.min(c[ax]!, d[ax]!))
          const hi = Math.min(Math.max(a[ax]!, b[ax]!), Math.max(c[ax]!, d[ax]!))
          if (hi - lo > 4) n++
        }
      }
    }
  }
  return n
}

/** How far a path turns, in half turns. */
function turning(p: Pt[]) {
  let t = 0
  let last: number | undefined
  for (let i = 1; i < p.length; i++) {
    const dx = p[i]![0] - p[i - 1]![0], dy = p[i]![1] - p[i - 1]![1]
    if (Math.hypot(dx, dy) < 1) continue
    const a = Math.atan2(dy, dx)
    if (last !== undefined) { let d = Math.abs(a - last); if (d > Math.PI) d = 2 * Math.PI - d; t += d }
    last = a
  }
  return t / Math.PI
}

export type Score = {
  /** Pairs of things overlapping that the layout put there (not two the user put on each other). */
  overlaps: number
  /** Lines passing through a frame, a note, the brief or a head. */
  through: number
  /** Proper crossings between lines of what was made from what. */
  crossings: number
  /** Stretches where lines of different groups run along each other, one on the other (which goes where can't be told). */
  alongside: number
  /** Ink per link (world units), and turning per link (half turns). */
  ink: number
  turns: number
  /** Rows' tops and bottoms out of line (distinct edges beyond one per row line). */
  ragged: number
  /** The share of the board's bounds its things cover. */
  fill: number
  /** Items that moved when something was added, or (of other rounds) when one was moved by hand. */
  movedOnAdd: number
  movedOnMove: number
  links: number
}

/**
 * The lines a model draws, as the board has it draw them: at 100% (versions before lines were the same at any zoom took
 * the room left for a frame's label at the zoom third).
 */
function linesOf(m: Model, canvas: Canvas, rectOf: (id: string) => Rect | undefined, others: Rect[], keep?: EdgesModule.Keep): ReturnType<Model['edgesOf']> {
  const zoomed = m.edgesOf as unknown as (...args: unknown[]) => ReturnType<Model['edgesOf']>
  return /\bgap\b/.test(String(m.edgesOf)) ? zoomed(canvas, rectOf, LABEL_ROOM, others, keep) : m.edgesOf(canvas, rectOf, others, keep)
}

/** A played canvas laid out and scored. */
export function score(m: Model, played: Played): { a: Arranged; edges: ReturnType<Model['edgesOf']>; score: Score; bad: { overlaps: string[][]; through: string[] } } {
  const { canvas, heights, byHand } = played
  const a = m.arrange(canvas, heights)
  const placed = new Set(a.items.filter((i) => i.kind === 'frame' ? i.frame.pos : i.kind === 'card' ? i.card.pos : i.kind === 'prompt' ? i.prompt.pos : i.round.askPos).map((i) => i.key))
  // A row kept where it was: its head too (what's dropped on it, the user put there).
  for (const r of canvas.rounds) if (r.rowPos) placed.add(`h:${r.id}`)
  const bs = boxes(a)
  const overlaps: string[][] = []
  for (let i = 0; i < bs.length; i++) {
    for (let j = i + 1; j < bs.length; j++) {
      const [p, q] = [bs[i]!, bs[j]!]
      const theirs = (k: string) => byHand.has(k)
      if ((theirs(p.key) && (placed.has(q.key) || theirs(q.key))) || (theirs(q.key) && placed.has(p.key))) continue
      const [r, s] = [p.rect, q.rect]
      if (r.x < s.x + s.w - 1 && s.x < r.x + r.w - 1 && r.y < s.y + s.h - 1 && s.y < r.y + r.h - 1) overlaps.push([p.key, q.key])
    }
  }
  const others = bs.filter((b) => !/^[fp]:/.test(b.key)).map((b) => b.rect)
  const rectOf = rectIn(m, a)
  const edges = linesOf(m, canvas, rectOf, others)
  // (The version before drew junctions' dots as edges of their own.)
  const paths = edges.filter((e) => !('dot' in e && e.dot)).flatMap((e) => points(e.d).map((pts) => ({ ids: e.ids, pts })))
  const through: string[] = []
  // (Not counting what was put on or against the group's own frames, closer than a line keeps: a line can only leave through it.)
  const frameBox = (id: string) => bs.find((b) => b.key === m.keyOf.frame(id) || (m.keyOf.prompt && b.key === m.keyOf.prompt(id)))?.rect
  const near = 48
  for (const p of paths) {
    const own = p.ids.flatMap((id) => frameBox(id) ?? [])
    for (const b of bs) {
      if (own.some((r) => r.x - near < b.rect.x + b.rect.w && b.rect.x < r.x + r.w + near && r.y - near < b.rect.y + b.rect.h && b.rect.y < r.y + r.h + near)) continue
      if (enters(p.pts, b.rect)) through.push(`${p.ids.join(',')} → ${b.key}`)
    }
  }
  // Crossings between groups' lines (a group's own lines part and meet; they don't cross).
  // (Several lines of a group running together cross another's once.)
  const crossed = new Map<string, Set<string>>()
  for (let i = 0; i < paths.length; i++) {
    for (let j = i + 1; j < paths.length; j++) {
      const [p, q] = [paths[i]!.ids.join(), paths[j]!.ids.join()]
      if (p === q) continue
      const k = [p, q].sort().join('|')
      crossed.set(k, crossed.get(k) ?? new Set())
      crossings(paths[i]!.pts, paths[j]!.pts, crossed.get(k)!)
    }
  }
  const cross = [...crossed.values()].reduce((n, s) => n + s.size, 0)
  const alongside = along(paths)
  // Links: each frame made from another (its inputs, its round's sources); a prompt from each of its references, and
  // into each image it made (where the version has prompts on the board).
  let links = 0
  canvas.rounds.forEach((r, i) => {
    if (r.prompt && rectOf(r.prompt.id)) {
      links += r.prompt.inputs.filter((id) => rectOf(id)).length
      links += r.frames.filter((f) => f.kind === 'image' && !f.added && rectOf(f.id)).length
      return
    }
    const chosen = canvas.rounds[i - 1]?.frames.filter((f) => f.pick === 'chosen').map((f) => f.id) ?? []
    const from = r.from?.length ? r.from : chosen
    for (const f of r.frames) links += (f.inputs ?? (f.kind === 'image' ? [] : from)).filter((id) => id !== f.id && a.byKey.has(m.keyOf.frame(id))).length
  })
  // Rows: loose items by round, their tops and bottoms.
  let ragged = 0
  for (const r of canvas.rounds) {
    const loose = a.items.filter((i) => i.round === r && !placed.has(i.key))
    if (loose.length < 2) continue
    const lines = new Map<number, Rect[]>()
    for (const i of loose) {
      const line = [...lines.keys()].find((y) => i.rect.y < y + 50 && i.rect.y > y - 400) ?? i.rect.y
      lines.set(line, [...(lines.get(line) ?? []), i.rect])
    }
    for (const rs of lines.values()) {
      ragged += new Set(rs.map((x) => Math.round(x.y))).size - 1
      ragged += new Set(rs.map((x) => Math.round(x.y + x.h))).size - 1
    }
  }
  const area = a.items.reduce((s, i) => s + i.rect.w * i.rect.h, 0)
  // Ink as drawn: where lines run together, once (cells of 20 world units).
  const cells = new Set<string>()
  for (const p of paths) {
    for (let i = 1; i < p.pts.length; i++) {
      const [a, b] = [p.pts[i - 1]!, p.pts[i]!]
      const n = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / 10))
      for (let k = 0; k <= n; k++) cells.add(`${Math.round((a[0] + (b[0] - a[0]) * k / n) / 20)},${Math.round((a[1] + (b[1] - a[1]) * k / n) / 20)}`)
    }
  }
  const ink = cells.size * 20
  const turns = paths.reduce((s, p) => s + turning(p.pts), 0)
  return {
    a, edges, bad: { overlaps, through },
    score: {
      overlaps: overlaps.length, through: through.length, crossings: cross, alongside,
      ink: links ? ink / links : 0, turns: links ? turns / links : 0, ragged,
      fill: a.bounds.w * a.bounds.h ? area / (a.bounds.w * a.bounds.h) : 1,
      movedOnAdd: played.moved.filter((x) => x.op !== 'move' && x.op !== 'drop').reduce((s, x) => s + x.n, 0),
      movedOnMove: played.moved.filter((x) => x.op === 'move').reduce((s, x) => s + x.n, 0),
      links,
    },
  }
}

export type Stability = {
  /** Drag steps seen by lines not joined to what's dragged, and those where one moved though what's dragged isn't in its way. */
  othersSteps: number
  twitched: number
  /** Drag steps seen by what's dragged's own lines, those where one turned a different number of times, and of those, back to a shape it had a few steps before. */
  ownSteps: number
  flips: number
  flipsBack: number
}

/** How far a line is kept from what's dragged before it counts as in its way (world units: a line keeps MARGIN clear, a frame's label above it). */
const IN_THE_WAY = 60

/**
 * A frame of a played canvas (the middle one, of three or more) dragged a little at a time, `steps` times, its lines
 * drawn at each as the board draws them (what was drawn last kept, a drag under way after the first): how the lines
 * held still. None where there are fewer than three frames.
 */
export function stability(m: Model, played: Played, steps = 40, by: Pt = [12, 5]): Stability | undefined {
  const a = m.arrange(played.canvas, played.heights)
  const frames = a.items.filter((i) => i.kind === 'frame')
  if (frames.length < 3) return undefined
  const moving = frames[Math.floor(frames.length / 2)]!
  const others = boxes(a).filter((b) => !/^[fp]:/.test(b.key)).map((b) => b.rect)
  const base = rectIn(m, a)
  const routes: EdgesModule.Kept = new Map()
  const out: Stability = { othersSteps: 0, twitched: 0, ownSteps: 0, flips: 0, flipsBack: 0 }
  const corners = new Map<string, number[]>()
  let before: ReturnType<Model['edgesOf']> | undefined
  for (let k = 0; k <= steps; k++) {
    const at = { ...moving.rect, x: moving.rect.x + k * by[0], y: moving.rect.y + k * by[1] }
    const edges = linesOf(m, played.canvas, (id) => id === moving.id ? at : base(id), others, { routes, moving: k > 0 })
    // In the way: where it is now, its label's room and a line's clearance about it.
    const way = { x: at.x - IN_THE_WAY, y: at.y - LABEL_ROOM - IN_THE_WAY, w: at.w + 2 * IN_THE_WAY, h: at.h + LABEL_ROOM + 2 * IN_THE_WAY }
    for (const e of edges) {
      const key = e.ids.join()
      const c = (e.d.match(/C/g) ?? []).length
      const was = corners.get(key) ?? []
      const last = before?.find((b) => b.ids.join() === key)
      if (last) {
        if (e.ids.includes(moving.id)) {
          out.ownSteps++
          if (was.at(-1) !== c) { out.flips++; if (was.slice(-6, -1).includes(c)) out.flipsBack++ }
        } else {
          out.othersSteps++
          if (last.d !== e.d && !points(last.d).some((p) => enters(p, way))) out.twitched++
        }
      }
      corners.set(key, [...was, c])
    }
    before = edges
  }
  return out
}

/** Scores over many seeds: sums of the counts, means of the rest. */
export function summary(scores: Score[]) {
  const sum = (k: keyof Score) => scores.reduce((s, x) => s + x[k], 0)
  const mean = (k: keyof Score) => sum(k) / Math.max(scores.length, 1)
  return {
    cases: scores.length,
    overlaps: sum('overlaps'), through: sum('through'), crossings: sum('crossings'), alongside: sum('alongside'),
    'ink/link': Math.round(mean('ink')), 'turns/link': Math.round(mean('turns') * 100) / 100,
    ragged: sum('ragged'), fill: Math.round(mean('fill') * 1000) / 1000,
    'moved on add': sum('movedOnAdd'), 'moved on move': sum('movedOnMove'),
  }
}
