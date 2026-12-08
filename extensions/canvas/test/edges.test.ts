// The lines of what was made from what, in each way results can lie from their sources: beside them (where a prompt's
// images go), below (a round's row under the one before), dragged left or above. Wherever they lie, no line passes
// through a frame or its label, a bracket joins a group of several at a dot, and the trunk crosses the gap between the
// groups once, without doubling back.
import { expect, it } from 'vitest'
import { arrange, edgesOf, keyOf, placeItems, spotFor, type Edge, type Rect } from '../src/model.ts'
import { EMPTY, type Canvas, type Frame } from '../src/shared.ts'

type Pt = [number, number]
const GAP = 26

const page = (id: string, pick?: 'chosen'): Frame => ({
  id, letter: id.at(-1)!.toUpperCase(), label: id, url: `http://localhost/${id}`, viewport: { width: 1280, height: 800 }, scheme: 'light', ...(pick ? { pick } : {}),
})
const two: Canvas = { ...EMPTY, title: 't', rounds: [{ id: 'r1', n: 1, kind: 'Directions', at: 0, cards: [], frames: [page('r1a'), page('r1b')] }] }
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

function lines(canvas: Canvas) {
  const a = arrange(canvas)
  const rect = (id: string) => a.byKey.get(keyOf.frame(id))!.rect
  const edges = edgesOf(canvas, (id) => a.byKey.get(keyOf.frame(id))?.rect, GAP)
  return { rect, edges, paths: edges.filter((e) => !e.dot).map((e) => points(e)), dots: edges.flatMap((e) => e.dot ? [e.dot] : []) }
}

/** Points along a path (M, L, Q and C, as edges are drawn), curves sampled finely. */
function points(e: Edge): Pt[] {
  const out: Pt[] = []
  for (const [, cmd, args] of e.d.matchAll(/([MLQC])([^MLQC]*)/g)) {
    const ps = args!.trim().split(/\s+/).map((p) => p.split(',').map(Number) as Pt)
    if (cmd === 'M' || cmd === 'L') { out.push(ps[0]!); continue }
    const from = out.at(-1)!
    for (let i = 1; i <= 24; i++) out.push(bez([from, ...ps], i / 24))
  }
  return out
}

function bez(ps: Pt[], t: number): Pt {
  let cur = ps
  while (cur.length > 1) cur = cur.slice(1).map((p, i) => [cur[i]![0] + (p[0] - cur[i]![0]) * t, cur[i]![1] + (p[1] - cur[i]![1]) * t])
  return cur[0]!
}

/** Whether a path passes inside a frame or the room above it for its label (along its edge doesn't count). */
function enters(path: Pt[], r: Rect) {
  const [x0, x1, y0, y1] = [r.x + 1, r.x + r.w - 1, r.y - GAP + 1, r.y + r.h - 1]
  return path.some((p, i) => {
    if (i === 0) return false
    const q = path[i - 1]!
    // Finely enough along each step to catch a corner cut.
    for (let k = 0; k <= 20; k++) {
      const x = q[0] + (p[0] - q[0]) * k / 20, y = q[1] + (p[1] - q[1]) * k / 20
      if (x > x0 && x < x1 && y > y0 && y < y1) return true
    }
    return false
  })
}

function clearOfAll(paths: Pt[][], rects: Rect[]) {
  for (const path of paths) for (const r of rects) expect(enters(path, r), `a line through ${JSON.stringify(r)}`).toBe(false)
}

const monotone = (vs: number[], sign: number) => vs.every((v, i) => i === 0 || (v - vs[i - 1]!) * sign >= -0.01)
const near = (p: Pt, q: Pt) => Math.hypot(p[0] - q[0], p[1] - q[1]) < 0.5

/** The trunk: the line that is no bracket's leg, the one joining the source side to the target side. */
const trunkOf = (paths: Pt[][], from: (p: Pt) => boolean) => paths.find((p) => from(p[0]!))!

it('joins two sources to two images beside them with a bracket over each group and one line between', () => {
  const { rect, paths, dots, edges } = lines(prompt(two, ['r1a', 'r1b'], 2))
  const [r1a, r1b, r2a, r2b] = ['r1a', 'r1b', 'r2a', 'r2b'].map(rect)
  // The images beside the sources, tops in line with them.
  expect(r2a!.x).toBe(r1b!.x + r1b!.w + 320)
  expect(r2a!.y).toBe(r1a!.y)
  expect(edges.every((e) => e.ids.join() === 'r1a,r1b,r2a,r2b')).toBe(true)
  clearOfAll(paths, [r1a!, r1b!, r2a!, r2b!])
  // A dot for each group's bracket, above its frames' labels; none over a frame.
  expect(dots).toHaveLength(2)
  for (const [x, y] of dots) expect(y).toBeLessThan(r1a!.y - GAP)
  // Above them all, and no higher than the brackets: nothing loops up over a junction and back.
  const top = Math.min(...dots.map((d) => d[1]))
  for (const p of paths.flat()) {
    expect(p[1]).toBeGreaterThanOrEqual(top - 0.5)
    expect(p[0]).toBeGreaterThanOrEqual(r1a!.x)
    expect(p[0]).toBeLessThanOrEqual(r2b!.x + r2b!.w)
  }
  // Each frame reached at its top's middle, above its label.
  for (const r of [r1a!, r1b!, r2a!, r2b!]) {
    expect(paths.some((p) => [p[0]!, p.at(-1)!].some((e) => near(e, [r.x + r.w / 2, r.y - GAP])))).toBe(true)
  }
  // The trunk, from the sources' dot to the images', runs right only.
  const trunk = trunkOf(paths, (p) => dots.some((d) => near(d, p)) && p[0] < r2a!.x)
  expect(monotone(trunk.map((p) => p[0]), 1)).toBe(true)
})

it('crosses the gap in an S when the images were dragged up, still clear of every frame', () => {
  const { rect, paths, dots } = lines(drag(prompt(two, ['r1a', 'r1b'], 2), ['r2a', 'r2b'], 0, -500))
  const rs = ['r1a', 'r1b', 'r2a', 'r2b'].map(rect)
  clearOfAll(paths, rs)
  const [from, to] = [...dots].sort((p, q) => p[0] - q[0])
  const trunk = trunkOf(paths, (p) => near(p, from!))
  expect(near(trunk.at(-1)!, to!)).toBe(true)
  expect(monotone(trunk.map((p) => p[0]), 1)).toBe(true)
  // The S keeps to the gap between them: it turns only past the sources and before the images.
  const turning = trunk.filter((p) => p[1] < from![1] - 0.5 && p[1] > to![1] + 0.5)
  for (const [x] of turning) {
    expect(x).toBeGreaterThanOrEqual(rs[1]!.x + rs[1]!.w)
    expect(x).toBeLessThanOrEqual(rs[2]!.x)
  }
})

it('joins one source to one image beside it side to side', () => {
  const one: Canvas = { ...two, rounds: [{ ...two.rounds[0]!, frames: [page('r1a')] }] }
  const { rect, paths, dots } = lines(prompt(one, ['r1a'], 1))
  const [r1a, r2a] = ['r1a', 'r2a'].map(rect)
  expect(dots).toEqual([])
  expect(paths).toHaveLength(1)
  const [path] = paths
  // Out of r1a's right side, into r2a's left, never back.
  expect(path![0]).toEqual([r1a!.x + r1a!.w, r1a!.y + 300])
  expect(path!.at(-1)).toEqual([r2a!.x, r2a!.y + 300])
  expect(monotone(path!.map((p) => p[0]), 1)).toBe(true)
  clearOfAll(paths, [r1a!, r2a!])
})

it('goes over a frame between a source and its images rather than through it', () => {
  const { rect, paths, dots } = lines(prompt(two, ['r1a'], 2))
  const rs = ['r1a', 'r1b', 'r2a', 'r2b'].map(rect)
  // Right of r1a was r1b: the images went past it.
  expect(rs[2]!.x).toBeGreaterThan(rs[1]!.x + rs[1]!.w)
  clearOfAll(paths, rs)
  expect(dots).toHaveLength(1)
})

it('runs down from the rounds above into the row below, and out of a frame alone into the one it made', () => {
  const canvas: Canvas = { ...EMPTY, title: 't', rounds: [
    { id: 'r1', n: 1, kind: 'Directions', at: 0, cards: [], frames: [page('r1a', 'chosen'), page('r1b'), page('r1c', 'chosen')] },
    { id: 'r2', n: 2, kind: 'Merge', at: 0, cards: [], frames: [page('r2a'), page('r2b'), page('r2c')] },
    { id: 'r3', n: 3, kind: 'Refine', at: 0, cards: [], from: ['r2b'], frames: [page('r3a')] },
  ] }
  const { rect, paths, dots, edges } = lines(canvas)
  const ids = ['r1a', 'r1b', 'r1c', 'r2a', 'r2b', 'r2c', 'r3a']
  const rs = Object.fromEntries(ids.map((id) => [id, rect(id)]))
  clearOfAll(paths, Object.values(rs))
  // A bracket under the chosen two, one over the row they made, the trunk straight down between their dots.
  expect(dots).toHaveLength(2)
  const [under, over] = [...dots].sort((p, q) => p[1] - q[1])
  expect(under![1]).toBeGreaterThan(rs.r1a!.y + rs.r1a!.h)
  expect(over![1]).toBeLessThan(rs.r2a!.y - GAP)
  for (const id of ['r1a', 'r1c']) expect(paths.some((p) => near(p.at(-1)!, [rs[id]!.x + rs[id]!.w / 2, rs[id]!.y + rs[id]!.h]))).toBe(true)
  for (const id of ['r2a', 'r2b', 'r2c']) expect(paths.some((p) => near(p.at(-1)!, [rs[id]!.x + rs[id]!.w / 2, rs[id]!.y - GAP]))).toBe(true)
  // r2b into r3a: one line, out of its bottom into r3a's top (over its label), downward all the way.
  const solo = edges.filter((e) => e.ids.join() === 'r2b,r3a').map(points)
  expect(solo).toHaveLength(1)
  const [line] = solo
  expect(line![0]).toEqual([rs.r2b!.x + rs.r2b!.w / 2, rs.r2b!.y + rs.r2b!.h])
  expect(line!.at(-1)).toEqual([rs.r3a!.x + rs.r3a!.w / 2, rs.r3a!.y - GAP])
  expect(monotone(line!.map((p) => p[1]), 1)).toBe(true)
})

it('mirrors itself when the images are dragged left of their sources', () => {
  const { rect, paths, dots } = lines(drag(prompt(two, ['r1a', 'r1b'], 2), ['r2a', 'r2b'], -6000, 300))
  const rs = ['r1a', 'r1b', 'r2a', 'r2b'].map(rect)
  clearOfAll(paths, rs)
  const [to, from] = [...dots].sort((p, q) => p[0] - q[0])
  const trunk = trunkOf(paths, (p) => near(p, from!))
  expect(near(trunk.at(-1)!, to!)).toBe(true)
  expect(monotone(trunk.map((p) => p[0]), -1)).toBe(true)
  // Each group joined at its frame nearest the other.
  expect(from![0]).toBe(rs[0]!.x + rs[0]!.w / 2)
  expect(to![0]).toBe(rs[3]!.x + rs[3]!.w / 2)
})

it('runs up out of the sources into the bottoms of images dragged above them', () => {
  const { rect, paths, dots } = lines(drag(prompt(two, ['r1a', 'r1b'], 2), ['r2a', 'r2b'], -2600, -2000))
  const rs = ['r1a', 'r1b', 'r2a', 'r2b'].map(rect)
  clearOfAll(paths, rs)
  const [over, under] = [...dots].sort((p, q) => p[1] - q[1])
  expect(over![1]).toBeGreaterThan(rs[2]!.y + rs[2]!.h)
  expect(under![1]).toBeLessThan(rs[0]!.y - GAP)
  for (const r of rs.slice(2)) expect(paths.some((p) => near(p.at(-1)!, [r.x + r.w / 2, r.y + r.h]))).toBe(true)
  const trunk = trunkOf(paths, (p) => near(p, under!))
  expect(monotone(trunk.map((p) => p[1]), -1)).toBe(true)
})

it('brackets sources stacked in a column at their right sides, into the image beside them', () => {
  const stacked = drag(two, ['r1b'], -1440, 1000)
  const { rect, paths, dots } = lines(prompt(stacked, ['r1a', 'r1b'], 1))
  const rs = ['r1a', 'r1b', 'r2a'].map(rect)
  clearOfAll(paths, rs)
  expect(dots).toHaveLength(1)
  for (const r of rs.slice(0, 2)) expect(paths.some((p) => near(p.at(-1)!, [r.x + r.w, r.y + 300]))).toBe(true)
  const trunk = trunkOf(paths, (p) => near(p, dots[0]!))
  expect(trunk.at(-1)).toEqual([rs[2]!.x, rs[2]!.y + 300])
  expect(monotone(trunk.map((p) => p[0]), 1)).toBe(true)
})

it('draws the same way however far out the board is zoomed', () => {
  // Labels are drawn the same size on the screen, so zoomed out their room is more of the world: a stacked pair's
  // labels would overlap the frame above.
  const canvas = prompt(drag(two, ['r1b'], -1440, 1000), ['r1a', 'r1b'], 1)
  const a = arrange(canvas)
  const rectOf = (id: string) => a.byKey.get(keyOf.frame(id))?.rect
  const shape = (gap: number) => edgesOf(canvas, rectOf, gap).map((e) => e.d.replace(/[\d.-]+/g, '#'))
  expect(shape(400)).toEqual(shape(26))
})
