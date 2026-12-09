// The lines of what was made from what, wherever the results lie from their sources: beside them (where a prompt's
// images go), in the row below, rows further down, dragged left or above. Each leaves its source by the side facing what
// it made and arrives by the side facing back, runs down the middles of the gutters (never through a frame, its label, a
// note or a head), and a group's lines are one path, running together until they part. A prompt on the board is joined
// the same way: from its references, and into its images.
import { expect, it } from 'vitest'
import { addPromptNode, addRun, arrange, edgesOf, keyOf, placeItems, spotFor, type Edge, type Kept, type Rect } from '../src/model.ts'
import { EMPTY, type Canvas, type Frame } from '../src/shared.ts'
import { boxes, enters, points } from './fuzz.ts'

type Pt = [number, number]
const GAP = 26

const page = (id: string, pick?: 'chosen'): Frame => ({
  id, letter: id.at(-1)!.toUpperCase(), label: id, url: `http://localhost/${id}`, viewport: { width: 1280, height: 800 }, scheme: 'light', ...(pick ? { pick } : {}),
})
const round = (n: number, frames: Frame[], extra: Partial<Canvas['rounds'][number]> = {}) => ({ id: `r${n}`, n, kind: 'Directions', at: 0, cards: [], frames, ...extra })
const two: Canvas = { ...EMPTY, title: 't', rounds: [round(1, [page('r1a'), page('r1b')])] }
const square = { width: 1024, height: 1024 }

/** Images made from `inputs` (frame to frame, no prompt between), put where the canvas puts a prompt's images. */
function prompt(canvas: Canvas, inputs: string[], n: number): Canvas {
  const at = spotFor(arrange(canvas), inputs, n, square, { x: 0, y: 0 })
  const id = `r${canvas.rounds.length + 1}`
  const frames = Array.from({ length: n }, (_, k): Frame => ({
    id: `${id}${'abcd'[k]}`, letter: 'ABCD'[k]!, label: '', url: '', kind: 'image', viewport: square, scheme: 'light',
    prompt: 'Generate a simple drawing', inputs, pos: { x: at.x + k * (square.width + 80), y: at.y, w: square.width },
  }))
  return { ...canvas, rounds: [...canvas.rounds, { id, n: canvas.rounds.length + 1, kind: 'Images', at: 0, cards: [], frames, from: inputs }] }
}

/** Frames moved by hand. */
function drag(canvas: Canvas, ids: string[], dx: number, dy: number) {
  const a = arrange(canvas)
  return placeItems(canvas, new Map(ids.map((id) => {
    const r = a.byKey.get(keyOf.frame(id))!.rect
    return [keyOf.frame(id), { x: r.x + dx, y: r.y + dy, w: r.w }]
  })))
}

/**
 * The canvas's lines as the board draws them, clear of its notes and heads; each group's lines, and the boxes they keep
 * out of. `keep`: the routes drawn last, and whether something's being moved now.
 */
function lines(canvas: Canvas, gap = GAP, keep?: { routes: Kept; moving: boolean }) {
  const a = arrange(canvas)
  const rect = (id: string) => (a.byKey.get(keyOf.frame(id)) ?? a.byKey.get(keyOf.prompt(id)))!.rect
  const all = boxes(a)
  const edges = edgesOf(canvas, (id) => (a.byKey.get(keyOf.frame(id)) ?? a.byKey.get(keyOf.prompt(id)))?.rect, gap, all.filter((b) => !/^[fp]:/.test(b.key)).map((b) => b.rect), keep)
  return { a, rect, edges, paths: edges.flatMap((e) => points(e.d)), all: all.map((b) => b.rect) }
}

/** Not one line through a frame (or its label), a note, the brief or a head. */
function clearOfAll(paths: Pt[][], rects: Rect[]) {
  for (const path of paths) for (const r of rects) expect(enters(path, r), `a line through ${JSON.stringify(r)}`).toBe(false)
}

const near = (p: Pt, q: Pt) => Math.hypot(p[0] - q[0], p[1] - q[1]) < 0.5
const monotone = (vs: number[], sign: number) => vs.every((v, i) => i === 0 || (v - vs[i - 1]!) * sign >= -0.01)
const sides = (r: Rect) => ({ right: [r.x + r.w, r.y + r.h / 2] as Pt, left: [r.x, r.y + r.h / 2] as Pt, bottom: [r.x + r.w / 2, r.y + r.h] as Pt, top: [r.x + r.w / 2, r.y - GAP] as Pt })
/** The group's lines between two frames: one from a side of each. */
const between = (paths: Pt[][], from: Pt, to: Pt) => paths.filter((p) => near(p[0]!, from) && near(p.at(-1)!, to))

it('joins one source to one image beside it with a straight line, side to side', () => {
  const one: Canvas = { ...two, rounds: [round(1, [page('r1a')])] }
  const { rect, paths, edges } = lines(prompt(one, ['r1a'], 1))
  const [r1a, r2a] = ['r1a', 'r2a'].map(rect)
  // Beside it, their middles in line.
  expect(r2a!.x).toBe(r1a!.x + r1a!.w + 320)
  expect(r2a!.y + r2a!.h / 2).toBe(r1a!.y + r1a!.h / 2)
  expect(edges).toEqual([{ ids: ['r1a', 'r2a'], d: expect.any(String) }])
  expect(paths).toEqual([[sides(r1a!).right, sides(r2a!).left]])
})

it("puts a prompt's images under a source with a frame beside it, and fans out to them from its bottom", () => {
  const { rect, paths, all } = lines(prompt(two, ['r1a'], 2))
  const [r1a, r2a, r2b] = ['r1a', 'r2a', 'r2b'].map(rect)
  expect(r2a!.x).toBe(r1a!.x)
  expect(r2a!.y).toBeGreaterThan(r1a!.y + r1a!.h + 320)
  clearOfAll(paths, all)
  for (const r of [r2a!, r2b!]) {
    const [line] = between(paths, sides(r1a!).bottom, sides(r).top)
    expect(line, 'a line from r1a down into each').toBeDefined()
    expect(monotone(line!.map((p) => p[1]), 1)).toBe(true)
  }
})

it('runs down from the chosen frames into the row they made, as one path that parts, and into a row further down past the one between', () => {
  const canvas: Canvas = { ...EMPTY, title: 't', rounds: [
    round(1, [page('r1a', 'chosen'), page('r1b'), page('r1c', 'chosen')]),
    round(2, [page('r2a'), page('r2b'), page('r2c')]),
    round(3, [page('r3a'), page('r3b')], { from: ['r1b'] }),
  ] }
  const { rect, paths, edges, all } = lines(canvas)
  clearOfAll(paths, all)
  expect(edges.map((e) => e.ids)).toEqual([['r1a', 'r1c', 'r2a', 'r2b', 'r2c'], ['r1b', 'r3a', 'r3b']])
  // From each chosen frame's bottom into each frame of the row below, over its label: going down all the way.
  for (const s of ['r1a', 'r1c']) {
    for (const t of ['r2a', 'r2b', 'r2c']) {
      const [line] = between(paths, sides(rect(s)).bottom, sides(rect(t)).top)
      expect(line, `${s} → ${t}`).toBeDefined()
      expect(monotone(line!.map((p) => p[1]), 1)).toBe(true)
    }
  }
  // r1b's lines reach round 3 past round 2's frames.
  for (const t of ['r3a', 'r3b']) expect(between(paths, sides(rect('r1b')).bottom, sides(rect(t)).top)).toHaveLength(1)
})

it('runs left out of the sources into images dragged left of them, and up into images dragged above', () => {
  const made = prompt({ ...two, rounds: [round(1, [page('r1a')])] }, ['r1a'], 2)
  const left = lines(drag(made, ['r2a', 'r2b'], -6000, 0))
  clearOfAll(left.paths, left.all)
  for (const t of ['r2a', 'r2b']) {
    const r = left.rect(t)
    expect(left.paths.some((p) => near(p[0]!, sides(left.rect('r1a')).left) && [sides(r).right, sides(r).top, sides(r).bottom].some((s) => near(p.at(-1)!, s)))).toBe(true)
  }
  const up = lines(drag(made, ['r2a', 'r2b'], -1500, -3000))
  clearOfAll(up.paths, up.all)
  for (const t of ['r2a', 'r2b']) expect(up.paths.some((p) => near(p[0]!, sides(up.rect('r1a')).top) && near(p.at(-1)!, sides(up.rect(t)).bottom))).toBe(true)
})

it('goes around a note dropped between a source and its image, not through it', () => {
  const canvas: Canvas = { ...EMPTY, title: 't', rounds: [round(1, [page('r1a')], { cards: [{ id: 'r1-1', text: 'In the way' }] })] }
  const made = prompt(canvas, ['r1a'], 1)
  const r1a = arrange(made).byKey.get('f:r1a')!.rect
  const moved = placeItems(made, new Map([
    [keyOf.frame('r2a'), { x: r1a.x + r1a.w + 1600, y: r1a.y, w: 1024 }],
    [keyOf.card('r1-1'), { x: r1a.x + r1a.w + 300, y: r1a.y + 100, w: 950 }],
  ]))
  const { paths, all, rect } = lines(moved)
  expect(rect('r1a')).toEqual(r1a)
  expect(paths).toHaveLength(1)
  clearOfAll(paths, all)
  expect(near(paths[0]![0]!, sides(r1a).right) && near(paths[0]!.at(-1)!, sides(rect('r2a')).left)).toBe(true)
})

it('draws several sources to several results as one tree: a line from each to each, along it', () => {
  const canvas = prompt({ ...two, rounds: [round(1, [page('r1a'), page('r1b')])] }, ['r1a', 'r1b'], 3)
  const { edges, paths, all, rect } = lines(canvas)
  clearOfAll(paths, all)
  expect(edges).toHaveLength(1)
  expect(edges[0]!.ids).toEqual(['r1a', 'r1b', 'r2a', 'r2b', 'r2c'])
  // Six lines (two sources by three results), each from a source's side to a result's.
  expect(paths).toHaveLength(6)
  const ends = (id: string) => Object.values(sides(rect(id)))
  for (const p of paths) {
    expect(['r1a', 'r1b'].some((id) => ends(id).some((e) => near(e, p[0]!)))).toBe(true)
    expect(['r2a', 'r2b', 'r2c'].some((id) => ends(id).some((e) => near(e, p.at(-1)!)))).toBe(true)
  }
})

it('draws the same way however far out the board is zoomed, only reaching higher over a label (short of the turn before)', () => {
  const canvas: Canvas = { ...EMPTY, title: 't', rounds: [round(1, [page('r1a', 'chosen'), page('r1b')]), round(2, [page('r2a'), page('r2b')])] }
  const shape = (gap: number) => lines(canvas, gap).edges.map((e: Edge) => e.d.replace(/[\d.-]+/g, '#'))
  expect(shape(400)).toEqual(shape(26))
  const ends = (gap: number) => lines(canvas, gap).paths.map((p) => p.at(-1)![1])
  const r2a = arrange(canvas).byKey.get('f:r2a')!.rect
  expect(ends(26).every((y) => y === r2a.y - 26)).toBe(true)
  expect(ends(400).every((y) => y >= r2a.y - 400 && y < r2a.y - 60)).toBe(true)
})

it('joins references into a prompt by its side, and the prompt into its images, by its own top (no label over it)', () => {
  const node = addPromptNode(two, { text: 'Ink', inputs: ['r1a', 'r1b'], n: 2, size: square, quality: 'low', centre: { x: 0, y: 0 } })
  const ran = addRun(node.canvas, 'r2-p', 'm').canvas
  const { edges, paths, all, rect } = lines(ran)
  clearOfAll(paths, all)
  expect(edges.map((e) => e.ids)).toEqual([['r1a', 'r1b', 'r2-p'], ['r2-p', 'r2a', 'r2b']])
  // Two into the prompt, two out of it: each end at a side of what it joins, the prompt's top at its edge.
  expect(paths).toHaveLength(4)
  const p = rect('r2-p')
  const promptSides: Pt[] = [[p.x + p.w, p.y + p.h / 2], [p.x, p.y + p.h / 2], [p.x + p.w / 2, p.y + p.h], [p.x + p.w / 2, p.y]]
  for (const line of paths) expect(promptSides.some((s) => near(s, line[0]!) || near(s, line.at(-1)!))).toBe(true)

  // Dragged above its references: up out of them into its bottom.
  const r1a = rect('r1a')
  const up = lines(placeItems(ran, new Map([[keyOf.prompt('r2-p'), { x: r1a.x, y: r1a.y - 2000, w: p.w }]])))
  clearOfAll(up.paths, up.all)
  const q = up.rect('r2-p')
  expect(up.paths.some((l) => near(l[0]!, sides(r1a).top) && near(l.at(-1)!, [q.x + q.w / 2, q.y + q.h]))).toBe(true)
})

/** r1a's image r2a far right of it, and r1b (not joined to either) put between them, or `dy` below that. */
function between3(dy = 0): Canvas {
  const canvas: Canvas = { ...EMPTY, title: 't', rounds: [round(1, [page('r1a'), page('r1b')]), round(2, [page('r2a')], { from: ['r1a'] })] }
  return placeItems(canvas, new Map([
    [keyOf.frame('r1a'), { x: 0, y: 0, w: 1280 }], [keyOf.frame('r1b'), { x: 2000, y: dy, w: 1280 }], [keyOf.frame('r2a'), { x: 4000, y: 0, w: 1280 }],
  ]))
}

it('keeps a line as it was while something else is dragged, and takes the shorter way opened once it is let go', () => {
  const routes: Kept = new Map()
  const around = lines(between3(), GAP, { routes, moving: false })
  clearOfAll(around.paths, around.all)
  // Around r1b, not straight across.
  expect(around.paths[0]!.length).toBeGreaterThan(2)
  // r1b dragged up out of the way (away from the line, under it), a step at a time: the line stays as it was.
  expect(around.paths[0]!.every((p) => p[1] >= 400)).toBe(true)
  for (const dy of [-300, -1500, -3000]) expect(lines(between3(dy), GAP, { routes, moving: true }).edges).toEqual(around.edges)
  // Let go: straight across, side to side.
  const let_go = lines(between3(-3000), GAP, { routes, moving: false })
  expect(let_go.paths).toEqual([[sides(let_go.rect('r1a')).right, sides(let_go.rect('r2a')).left]])
  // And kept so: drawn again, the same.
  expect(lines(between3(-3000), GAP, { routes, moving: false }).edges).toEqual(let_go.edges)
})

it('moves a line kept while dragging only once what is dragged is in its way', () => {
  const routes: Kept = new Map()
  const straight = lines(between3(3000), GAP, { routes, moving: false })
  expect(straight.paths[0]).toHaveLength(2)
  // r1b dragged up towards the line: kept while clear of it, around it once it's in the way.
  expect(lines(between3(1500), GAP, { routes, moving: true }).edges).toEqual(straight.edges)
  const pushed = lines(between3(0), GAP, { routes, moving: true })
  expect(pushed.edges).not.toEqual(straight.edges)
  clearOfAll(pushed.paths, pushed.all)
})
