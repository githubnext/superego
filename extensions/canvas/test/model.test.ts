// Where things go on the canvas: rows for what wasn't put by hand, positions kept for what was, a prompt and its images
// beside what they're made from (else under it) and past anything in their way, and the lines between: a group's as
// one path.
import { expect, it } from 'vitest'
import { edgesOf } from '../src/edges.ts'
import {
  addImages, addPages, addPromptNode, addRun, arrange, duplicatePrompt, editPrompt, intersects, keyOf, failure, frameState, frameTo, letterAt, migrate, promptState, promptTo, noteHeight, placeByHand, placeItems, promptHeight, PROMPT_W, removeItems, rowSize, spotFor,
  type Rect,
} from '../src/model.ts'
import { CANVAS_V, EMPTY, type Canvas, type Frame, type Pos } from '../src/shared.ts'

const square = { width: 1024, height: 1024 }
/** A prompt put on a canvas and run once, its images as yet unmade. */
const prompted = (on: Canvas, inputs: string[], n: number, text = 'Sketch') => {
  const node = addPromptNode(on, { text, inputs, n, size: square, quality: 'low', centre: { x: 400, y: 300 } })
  return addRun(node.canvas, node.round.prompt!.id, 'm')
}

/** The lines of a canvas, as laid out. */
const edges = (c: Canvas) => {
  const a = arrange(c)
  return edgesOf(c, (id) => (a.byKey.get(keyOf.frame(id)) ?? a.byKey.get(keyOf.prompt(id)))?.rect)
}

const page = (id: string): Frame => ({ id, letter: id.at(-1)!.toUpperCase(), label: id, url: `http://localhost/${id}`, viewport: { width: 1280, height: 800 }, scheme: 'light' })
const canvas: Canvas = {
  ...EMPTY, title: 't',
  rounds: [{ id: 'r1', n: 1, kind: 'Directions', at: 0, cards: [{ id: 'r1-1', text: 'Read' }], frames: [page('r1a'), page('r1b')] }],
}

it('lays out a round in a row, and keeps what was put by hand', () => {
  const a = arrange(canvas)
  const [card, r1a, r1b] = a.items
  // A note is drawn 2.5× its 380 CSS px; a frame as wide as its page, so 100% shows the page at its size.
  expect(card).toMatchObject({ kind: 'card', rect: { x: 0, w: 950 } })
  expect(r1a!.rect).toEqual({ x: 1110, y: 170, w: 1280, h: 800 })
  expect(r1b!.rect.x).toBe(r1a!.rect.x + 1280 + 160)
  expect(a.heads.map((h) => h.round.id)).toEqual(['r1'])

  const moved = arrange(placeItems(canvas, new Map([[keyOf.frame('r1b'), { x: 2000, y: 10, w: 200 }], [keyOf.card('r1-1'), { x: 5, y: 6, w: 300 }]])))
  expect(moved.byKey.get('f:r1b')!.rect).toEqual({ x: 2000, y: 10, w: 200, h: 125 })
  // A note keeps where it was put, at a note's width.
  expect(moved.byKey.get('c:r1-1')!.rect).toMatchObject({ x: 5, y: 6, w: 950 })
})

it("puts a row below the rounds before it that were all put by hand, not on top of them", () => {
  // A prompt's images (all placed), then a round of pages from canvas_add (in a row).
  const prompt = prompted(EMPTY, [], 2, 'Icons').canvas
  const next: Canvas = { ...prompt, rounds: [...prompt.rounds, { id: 'r2', n: 2, kind: 'Directions', at: 0, cards: [{ id: 'r2-1', text: 'Read' }], frames: [page('r2a')] }] }
  const a = arrange(next)
  const images = a.items.filter((i) => i.round.id === 'r1').map((i) => i.rect)
  const row = a.items.filter((i) => i.round.id === 'r2')
  for (const item of row) for (const r of images) expect(intersects(item.rect, r)).toBe(false)
  const head = a.heads.find((h) => h.round.id === 'r2')!
  expect(head.y).toBeGreaterThanOrEqual(Math.max(...images.map((r) => r.y + r.h)))
  // A row before the prompt keeps its place.
  const first: Canvas = { ...next, rounds: [next.rounds[1]!, next.rounds[0]!] }
  expect(arrange(first).heads[0]!.y).toBe(0)
})

it('draws a row\'s frames as tall as a default page (from half to 1¼ their size), from one top line with its notes', () => {
  const vp = (id: string, width: number, height: number): Frame => ({ ...page(id), viewport: { width, height } })
  const mixed: Canvas = { ...canvas, rounds: [{ ...canvas.rounds[0]!, frames: [vp('r1a', 390, 844), vp('r1b', 1920, 1080), vp('r1c', 2400, 600), vp('r1d', 600, 1800)] }] }
  expect(rowSize({ width: 1280, height: 800 })).toEqual({ w: 1280, h: 800 })
  expect(rowSize({ width: 390, height: 844 })).toEqual({ w: 370, h: 800 })
  expect(rowSize({ width: 2400, height: 600 })).toEqual({ w: 3000, h: 750 })
  expect(rowSize({ width: 600, height: 1800 })).toEqual({ w: 300, h: 900 })
  const a = arrange(mixed)
  const [note, ...frames] = a.items.map((i) => i.rect)
  for (const r of frames) expect(r.y).toBe(note!.y)
  expect(frames.map((r) => r.h)).toEqual([800, 800, 750, 900])
  // A gutter apart.
  frames.forEach((r, i) => i && expect(r.x).toBe(frames[i - 1]!.x + frames[i - 1]!.w + 160))
})

it('moves a row along past what was put by hand in its way, and nothing else', () => {
  const three: Canvas = { ...canvas, rounds: [...canvas.rounds, { id: 'r2', n: 2, kind: 'More', at: 0, cards: [], frames: [page('r2a'), page('r2b'), page('r2c')] }] }
  const a = arrange(three)
  const r2b = a.byKey.get('f:r2b')!.rect
  // r1a dropped where r2b was.
  const b = arrange(placeItems(three, new Map([[keyOf.frame('r1a'), { x: r2b.x + 100, y: r2b.y + 50, w: 1280 }]])))
  const dropped = b.byKey.get('f:r1a')!.rect
  expect(b.byKey.get('f:r2a')!.rect).toEqual(a.byKey.get('f:r2a')!.rect)
  for (const id of ['r2b', 'r2c']) {
    const r = b.byKey.get(keyOf.frame(id))!.rect
    expect(r.y).toBe(r2b.y)
    expect(r.x).toBeGreaterThanOrEqual(dropped.x + dropped.w + 160)
  }
  // The round it came from closes up; the rows keep their lines.
  expect(b.byKey.get('f:r1b')!.rect.x).toBe(a.byKey.get('f:r1a')!.rect.x)
  expect(b.heads.map((h) => h.y)).toEqual(a.heads.map((h) => h.y))
})

it('moves only what was moved by hand: the rest of its row, the rows below and their heads stay where they are drawn', () => {
  const long = 'A note of some length, '.repeat(20)
  const img = (id: string): Frame => ({ ...page(id), kind: 'image', viewport: square, prompt: 'Sketch', inputs: ['r1a'] })
  const prompt = { id: 'r2-p', text: 'Sketch', inputs: ['r1a'], n: 1, size: square, quality: 'low' as const, made: 1 }
  const start: Canvas = { ...canvas, rounds: [
    { ...canvas.rounds[0]!, cards: [{ id: 'r1-1', text: long }], frames: [page('r1a'), page('r1b'), page('r1c')] },
    { id: 'r2', n: 2, kind: 'Prompt', at: 0, cards: [], frames: [img('r2a')], prompt },
    { id: 'r3', n: 3, kind: 'More', at: 0, cards: [{ id: 'r3-1', text: 'Read' }], frames: [page('r3a'), page('r3b')] },
  ] }
  // Measured shorter than they're kept: the note and the prompt.
  const heights = { 'c:r1-1': noteHeight(long) - 300, 'p:r2-p': 300 }
  const a = arrange(start, heights)
  const drawn = (x: typeof a) => [...x.items.map((i) => [i.key, i.rect]), ...x.heads.map((h) => [`h:${h.round.id}`, [h.x, h.y]])]
  const rect = (key: string) => a.byKey.get(key)!.rect
  const moves: [string, (r: Rect) => Pos][] = [
    // Out of its row onto the next row's prompt, into the row below that, and far away.
    ['f:r1b', () => ({ x: rect('p:r2-p').x + 50, y: rect('p:r2-p').y + 40, w: 1280 })],
    ['f:r1b', () => ({ x: rect('f:r3a').x + 300, y: rect('f:r3a').y - 200, w: 1280 })],
    ['f:r1a', (r) => ({ x: r.x + 90000, y: r.y + 4000, w: r.w })],
    // The row's tallest (its note), away: the row would be shorter.
    ['c:r1-1', (r) => ({ x: r.x - 3000, y: r.y, w: r.w })],
    // A nudge down, and a resize.
    ['f:r1c', (r) => ({ x: r.x, y: r.y + 1, w: r.w })],
    ['f:r3a', (r) => ({ x: r.x, y: r.y, w: r.w * 2 })],
    ['f:r2a', (r) => ({ x: r.x + 200, y: r.y + 900, w: r.w })],
  ]
  for (const [key, to] of moves) {
    const want = placeByHand(start, heights, new Map([[key, to(rect(key))]]))
    const b = arrange(placeItems(start, want), heights)
    expect(b.byKey.get(key)!.rect).toMatchObject(to(rect(key)))
    expect(drawn(b).filter(([k]) => k !== key), `${key} moved`).toEqual(drawn(a).filter(([k]) => k !== key))
  }
})

it('keeps what is there where it is as frames and rounds are added, and whether or not the notes are measured', () => {
  const long = 'A note of some length, '.repeat(20)
  const start: Canvas = { ...canvas, rounds: [{ ...canvas.rounds[0]!, cards: [{ id: 'r1-1', text: long }] }] }
  const a = arrange(start)
  const more: Canvas = { ...start, rounds: [{ ...start.rounds[0]!, frames: [...start.rounds[0]!.frames, page('r1c')] }, { id: 'r2', n: 2, kind: 'Next', at: 0, cards: [], frames: [page('r2a')] }] }
  const b = arrange(more)
  for (const i of a.items) expect(b.byKey.get(i.key)!.rect).toEqual(i.rect)
  // Measured (no taller than a note is kept), the rows lie as where they aren't (the daemon's).
  const measured = arrange(more, { 'c:r1-1': noteHeight(long) - 300 })
  for (const i of b.items) if (i.kind === 'frame') expect(measured.byKey.get(i.key)!.rect).toEqual(i.rect)
})

it('brings a canvas kept in world units of old (a 1280 page drawn 400 wide) to a page\'s pixels', () => {
  const old = { ...placeItems(canvas, new Map([[keyOf.frame('r1b'), { x: 100, y: 10, w: 400 }]])), v: undefined }
  const now = migrate(old)
  expect(now.v).toBe(CANVAS_V)
  expect(now.rounds[0]!.frames[1]!.pos).toEqual({ x: 320, y: 32, w: 1280 })
  // A mark was on a frame, as `frame`: it's `on` it.
  const marked = migrate({ ...old, marks: [{ id: 'm1', frame: 'r1a', shape: { kind: 'note', x: 0, y: 0 }, status: 'pending', at: 0 } as never] })
  expect(marked.marks[0]).toEqual({ id: 'm1', on: 'r1a', shape: { kind: 'note', x: 0, y: 0 }, status: 'pending', at: 0 })
  expect(migrate(now)).toBe(now)
})

it("puts a prompt and its images beside its references, else under them; joined references → prompt → images", () => {
  const alone: Canvas = { ...canvas, rounds: [{ ...canvas.rounds[0]!, frames: [page('r1a')] }] }
  const r1a = arrange(alone).byKey.get('f:r1a')!.rect
  // Beside it, a gap away, the prompt and its images centred on its middle.
  const lead = PROMPT_W + 320
  expect(spotFor(arrange(alone), ['r1a'], 2, square, { x: 0, y: 0 }, lead)).toEqual({ x: r1a.x + r1a.w + 320, y: r1a.y + r1a.h / 2 - 512 })
  const beside = prompted(alone, ['r1a'], 2)
  expect(beside.frames.map((f) => f.pos!.y)).toEqual([beside.round.prompt!.pos!.y, beside.round.prompt!.pos!.y])
  // r1b is beside r1a: under it.
  const a = arrange(canvas)
  const at = spotFor(a, ['r1a'], 2, square, { x: 0, y: 0 }, lead)
  expect(at).toEqual({ x: r1a.x, y: r1a.y + r1a.h + 320 + 60 })
  const { canvas: next, round, frames } = prompted(canvas, ['r1a'], 2)
  expect(round.prompt).toMatchObject({ id: 'r2-p', text: 'Sketch', inputs: ['r1a'], n: 2, quality: 'low', model: 'm', made: 2, state: { kind: 'running' }, pos: { x: at.x, w: PROMPT_W } })
  expect(frames).toMatchObject([{ id: 'r2a', prompt: 'Sketch', inputs: ['r1a'], state: { kind: 'capturing' }, pos: { w: 1024 } }, { id: 'r2b' }])
  const b = arrange(next)
  const node = b.byKey.get('p:r2-p')!
  expect(node).toMatchObject({ kind: 'prompt', rect: { x: at.x, w: PROMPT_W } })
  // Nothing it's put on.
  for (const i of b.items) if (i !== node) expect(intersects(i.rect, node.rect)).toBe(false)
  expect(b.byKey.get('f:r2a')!.rect.x).toBeGreaterThan(node.rect.x + node.rect.w)
  // A line from r1a into the prompt; from the prompt, one path: a line into each image.
  expect(edges(next)).toEqual([
    { ids: ['r1a', 'r2-p'], d: expect.stringMatching(/^M[^M]+$/) },
    { ids: ['r2-p', 'r2a', 'r2b'], d: expect.stringMatching(/^M[^M]+M[^M]+$/) },
  ])
})

it('puts a prompt not put by hand in its round\'s row: in the notes\' column, its images in the frames\', a line into each', () => {
  const img = (id: string): Frame => ({ ...page(id), kind: 'image', viewport: square, prompt: 'Sketch', inputs: ['r1a'] })
  const prompt = { id: 'r2-p', text: 'Sketch', inputs: ['r1a'], n: 2, size: square, quality: 'low' as const, made: 2 }
  const rowed: Canvas = { ...canvas, rounds: [...canvas.rounds, { id: 'r2', n: 2, kind: 'Prompt', at: 0, cards: [], frames: [img('r2a'), img('r2b')], prompt }] }
  const a = arrange(rowed)
  const [node, r2a, r2b] = ['p:r2-p', 'f:r2a', 'f:r2b'].map((k) => a.byKey.get(k)!.rect)
  const r1a = a.byKey.get('f:r1a')!.rect
  expect(node).toMatchObject({ x: 0, w: PROMPT_W, h: promptHeight(prompt) })
  // One top line; the images from the same x as the row above's frames.
  expect([node!.y, r2b!.y]).toEqual([r2a!.y, r2a!.y])
  expect(r2a!.x).toBe(r1a.x)
  // Measured shorter, the row keeps its room: nothing moves.
  const measured = arrange(rowed, { 'p:r2-p': 300 })
  for (const k of ['f:r2a', 'f:r2b']) expect(measured.byKey.get(k)!.rect).toEqual(a.byKey.get(k)!.rect)
  expect(edges(rowed).map((e) => e.ids)).toEqual([['r1a', 'r2-p'], ['r2-p', 'r2a', 'r2b']])
})

it('runs a prompt again after what it made, from its settings as they are then; drops variants as its words or count change', () => {
  const first = prompted(canvas, ['r1a'], 2)
  const ran = { ...first.canvas, rounds: first.canvas.rounds.map((r) => r.prompt ? { ...r, prompt: promptTo.idle(r.prompt) } : r) }
  // New references and words: for the next run; what was made keeps what it was made from.
  const changed = editPrompt(ran, 'r2-p', { text: 'Ink', inputs: ['r1b'], n: 1, quality: 'high' })
  const again = addRun(changed, 'r2-p', 'm2')
  expect(again.frames).toMatchObject([{ id: 'r2c', letter: 'C', prompt: 'Ink', inputs: ['r1b'], model: 'm2' }])
  const round = again.round
  expect(round.frames.map((f) => [f.id, f.prompt, f.inputs])).toEqual([['r2a', 'Sketch', ['r1a']], ['r2b', 'Sketch', ['r1a']], ['r2c', 'Ink', ['r1b']]])
  expect(round.prompt).toMatchObject({ text: 'Ink', inputs: ['r1b'], n: 1, quality: 'high', model: 'm2', made: 3 })
  // Below the run before, nothing on it.
  const a = arrange(again.canvas)
  const earlier = ['r2a', 'r2b'].map((id) => a.byKey.get(keyOf.frame(id))!.rect)
  const later = a.byKey.get('f:r2c')!.rect
  expect(later.y).toBeGreaterThan(Math.max(...earlier.map((r) => r.y + r.h)))
  for (const i of a.items) if (i.key !== 'f:r2c') expect(intersects(i.rect, later)).toBe(false)
  // The lines now: r1b into the prompt, the prompt into all three.
  const lines = edges(again.canvas)
  expect(lines.some((e) => e.ids.join() === 'r1b,r2-p')).toBe(true)
  expect(lines.some((e) => e.ids.join() === 'r1a,r2-p')).toBe(false)
  expect(lines.some((e) => e.ids.join() === 'r2-p,r2a,r2b,r2c')).toBe(true)

  // Exact variants run as they are; a new count or new words drop them, and the same words keep them.
  const variants = addPromptNode(canvas, { text: 'Icons', variants: [{ label: 'Flat', prompt: 'Flat icon' }, { prompt: 'Glass icon' }], inputs: [], n: 1, size: square, quality: 'low', centre: { x: 0, y: 0 } })
  const id = variants.round.prompt!.id
  expect(addRun(variants.canvas, id, 'm').frames.map((f) => [f.label, f.prompt])).toEqual([['Flat', 'Flat icon'], ['', 'Glass icon']])
  expect(editPrompt(variants.canvas, id, { text: 'Icons ' }).rounds.at(-1)!.prompt!.variants).toHaveLength(2)
  expect(editPrompt(variants.canvas, id, { text: 'Logos' }).rounds.at(-1)!.prompt!.variants).toBeUndefined()
  const counted = editPrompt(variants.canvas, id, { n: 3 }).rounds.at(-1)!.prompt!
  expect([counted.n, counted.variants]).toEqual([3, undefined])
  expect(() => addRun(editPrompt(variants.canvas, id, { text: '', n: 3 }), id, 'm')).toThrow(/says nothing to make/)

  // Alternatives: the words as written, each image labelled by its place in the run; picking them drops exact variants,
  // and picking variants again takes the mode off.
  const alt = editPrompt(variants.canvas, id, { mode: 'alternatives', text: 'Icons', n: 3 })
  expect(alt.rounds.at(-1)!.prompt).toMatchObject({ mode: 'alternatives', n: 3 })
  expect(alt.rounds.at(-1)!.prompt!.variants).toBeUndefined()
  expect(addRun(alt, id, 'm').frames.map((f) => [f.label, f.prompt])).toEqual([['1/3', 'Icons'], ['2/3', 'Icons'], ['3/3', 'Icons']])
  expect(editPrompt(alt, id, { mode: 'variants' }).rounds.at(-1)!.prompt!.mode).toBeUndefined()
  expect(editPrompt(variants.canvas, id, { mode: 'variants' }).rounds.at(-1)!.prompt!.variants).toHaveLength(2)
  expect(duplicatePrompt(alt, id).round.prompt).toMatchObject({ mode: 'alternatives', n: 3 })

  // Past Z, two letters.
  expect([0, 25, 26, 27, 52].map(letterAt)).toEqual(['A', 'Z', 'AA', 'AB', 'BA'])
})

it("keeps a prompt whose images are all gone, and its images when it's gone; prunes references taken off; copies it without images", () => {
  const { canvas: next } = prompted(canvas, ['r1a', 'r1b'], 2)
  // Its images gone: the prompt stays, to run again; a reference gone: out of its references, still in what was made from it.
  const bare = removeItems(next, ['r2a', 'r2b', 'r1b'])
  expect(bare.rounds.map((r) => r.id)).toEqual(['r1', 'r2'])
  expect(bare.rounds[1]!.prompt).toMatchObject({ id: 'r2-p', inputs: ['r1a'], made: 2 })
  expect(addRun(bare, 'r2-p', 'm').frames.map((f) => f.id)).toEqual(['r2c', 'r2d'])
  expect(removeItems(next, ['r1b']).rounds[1]!.frames[0]!.inputs).toEqual(['r1a', 'r1b'])
  // The prompt gone: its images stay, and say what they were made from; no line into them now.
  const orphans = removeItems(next, ['r2-p'])
  expect(orphans.rounds[1]!.prompt).toBeUndefined()
  expect(orphans.rounds[1]!.frames.map((f) => [f.id, f.prompt, f.inputs])).toEqual([['r2a', 'Sketch', ['r1a', 'r1b']], ['r2b', 'Sketch', ['r1a', 'r1b']]])
  // Both: the round goes.
  expect(removeItems(next, ['r2-p', 'r2a', 'r2b']).rounds.map((r) => r.id)).toEqual(['r1'])

  const copy = duplicatePrompt(next, 'r2-p')
  expect(copy.round).toMatchObject({ id: 'r3', kind: 'Prompt', frames: [], prompt: { id: 'r3-p', text: 'Sketch', inputs: ['r1a', 'r1b'], n: 2 } })
  expect(copy.round.prompt!.state?.kind).not.toBe('running')
  expect(copy.round.prompt!.made).toBeUndefined()
  const a = arrange(copy.canvas)
  const r = a.byKey.get('p:r3-p')!.rect
  for (const i of a.items) if (i.key !== 'p:r3-p') expect(intersects(i.rect, r)).toBe(false)
})

it("gives a prompt's images kept before prompts were things their prompt, nothing moved", () => {
  const img = (id: string, x: number, more: Partial<Frame> = {}): Frame => ({
    id, letter: id.at(-1)!.toUpperCase(), label: '', url: '', kind: 'image', viewport: { width: 1536, height: 1024 }, scheme: 'light',
    prompt: 'Sketch', inputs: ['r1a', 'r9z'], model: 'gpt-image-1', pos: { x, y: 2000, w: 1536 }, snapshot: `${id}.png`, ...more,
  })
  const old: Canvas = {
    ...canvas, v: 3,
    rounds: [
      ...canvas.rounds,
      { id: 'r2', n: 2, kind: 'Prompt', at: 0, cards: [], from: ['r1a'], frames: [img('r2a', 4000), img('r2c', 5700)] },
      // Fanned out: each its own prompt, the words they came from not kept.
      { id: 'r3', n: 3, kind: 'Prompt', at: 0, cards: [], frames: [img('r3a', 4000, { label: 'Warm', prompt: 'Warm ink', inputs: [], pos: { x: 4000, y: 5000, w: 1536 } }), img('r3b', 5700, { label: 'Cold', prompt: 'Cold ink', inputs: [], pos: { x: 5700, y: 5000, w: 1536 } })] },
      { id: 'r4', n: 4, kind: 'Added images', at: 0, cards: [], frames: [img('r4a', 9000, { added: true })] },
    ],
  }
  const now = migrate(old)
  expect(now.v).toBe(CANVAS_V)
  const [, sketch, fanned, added] = now.rounds
  expect(sketch!.prompt).toEqual({
    id: 'r2-p', text: 'Sketch', inputs: ['r1a'], n: 2, size: { width: 1536, height: 1024 }, quality: 'low', model: 'openai/gpt-image-1', made: 3,
    pos: { x: 4000 - 320 - PROMPT_W, y: 2000, w: PROMPT_W },
  })
  expect(fanned!.prompt).toMatchObject({ id: 'r3-p', text: '', inputs: [], n: 2, variants: [{ label: 'Warm', prompt: 'Warm ink' }, { label: 'Cold', prompt: 'Cold ink' }] })
  expect(added!.prompt).toBeUndefined()
  // Every frame where it was, its model named with its provider.
  expect(now.rounds.flatMap((r) => r.frames)).toEqual(old.rounds.flatMap((r) => r.frames).map((f) => f.model ? { ...f, model: `openai/${f.model}` } : f))
  expect(edges(now).some((e) => e.ids.join() === 'r2-p,r2a,r2c')).toBe(true)
  // A run of the old one goes on after its letters; the fanned-out one runs its variants.
  expect(addRun(now, 'r2-p', 'm').frames.map((f) => f.id)).toEqual(['r2d', 'r2e'])
  expect(addRun(now, 'r3-p', 'm').frames.map((f) => f.prompt)).toEqual(['Warm ink', 'Cold ink'])
  expect(migrate(now)).toBe(now)

  // More than a run makes: the first four, as many as it makes.
  const six: Canvas = { ...canvas, v: 3, rounds: [{ id: 'r2', n: 2, kind: 'Prompt', at: 0, cards: [], frames: 'abcdef'.split('').map((l, i) => img(`r2${l}`, i * 2000, { prompt: `Way ${i + 1}`, inputs: [] })) }] }
  const capped = migrate(six).rounds[0]!.prompt!
  expect([capped.n, capped.variants!.map((v) => v.prompt), capped.made]).toEqual([4, ['Way 1', 'Way 2', 'Way 3', 'Way 4'], 6])
  expect(addRun(migrate(six), 'r2-p', 'm').frames.map((f) => f.id)).toEqual(['r2g', 'r2h', 'r2i', 'r2j'])
})

it("names a prompt's and an image's model with its provider, as models were named before: Gemini's Google's, the rest OpenAI's", () => {
  const img = (id: string, model?: string): Frame => ({ id, letter: 'A', label: '', url: '', kind: 'image', viewport: { width: 1024, height: 1024 }, scheme: 'light', prompt: 'Cat', inputs: [], ...(model ? { model } : {}) })
  const prompt = (id: string, model?: string) => ({ id, text: 'Cat', inputs: [], n: 1, size: { width: 1024, height: 1024 }, quality: 'low' as const, ...(model ? { model } : {}) })
  const old: Canvas = {
    ...canvas, v: 4,
    rounds: [
      ...canvas.rounds,
      { id: 'r2', n: 2, kind: 'Prompt', at: 0, cards: [], frames: [img('r2a', 'gpt-image-2'), img('r2b', 'gemini-nano-banana-3')], prompt: prompt('r2-p', 'models/gemini-3-pro-image') },
      { id: 'r3', n: 3, kind: 'Prompt', at: 0, cards: [], frames: [img('r3a')], prompt: prompt('r3-p') },
    ],
  }
  const now = migrate(old)
  expect(now.v).toBe(CANVAS_V)
  expect(now.rounds[1]!.prompt!.model).toBe('google/gemini-3-pro-image')
  expect(now.rounds[1]!.frames.map((f) => f.model)).toEqual(['openai/gpt-image-2', 'google/gemini-nano-banana-3'])
  // Without one, it takes the default as it runs, as before.
  expect(now.rounds[2]!.prompt!.model).toBeUndefined()
  expect(now.rounds[2]!.frames[0]!.model).toBeUndefined()
  expect(migrate(now)).toBe(now)
})

it("brings statuses kept as flags (CANVAS_V 5) to one state each, keeping every frame's picture", () => {
  // As Canvas 1.4 kept them: flags that could disagree.
  const pic = (id: string, more: object) => ({ ...page(id), snapshot: `${id}-1.png`, captured: 7, ...more }) as Frame
  const prompt = (id: string, more: object) => ({ id, text: 'Cat', inputs: [], n: 1, size: square, quality: 'low' as const, ...more })
  const old = {
    ...canvas, v: 5,
    rounds: [
      { id: 'r1', n: 1, kind: 'Directions', at: 0, cards: [], frames: [
        pic('r1a', {}), pic('r1b', { error: 'No.' }), pic('r1c', { capturing: true }), pic('r1d', { capturing: true, error: 'Before.' }),
        { ...page('r1e'), capturing: false, error: 'Never.' },
      ] },
      { id: 'r2', n: 2, kind: 'Prompt', at: 0, cards: [], frames: [], prompt: prompt('r2-p', { running: true, error: 'Before.' }) },
      { id: 'r3', n: 3, kind: 'Prompt', at: 0, cards: [], frames: [], prompt: prompt('r3-p', { running: false, error: 'No key.' }) },
      { id: 'r4', n: 4, kind: 'Prompt', at: 0, cards: [], frames: [], prompt: prompt('r4-p', { running: false }) },
    ],
  } as Canvas
  const now = migrate(old)
  expect(now.v).toBe(CANVAS_V)
  expect(now.rounds[0]!.frames).toEqual([
    pic('r1a', {}),
    pic('r1b', { state: { kind: 'failed', error: 'No.' }, error: 'No.' }),
    pic('r1c', { state: { kind: 'capturing' } }),
    // Being captured again wins, as it was drawn: the error under it was the time before's.
    pic('r1d', { state: { kind: 'capturing' } }),
    { ...page('r1e'), state: { kind: 'failed', error: 'Never.' }, error: 'Never.' },
  ])
  expect(now.rounds.slice(1).map((r) => r.prompt)).toEqual([
    prompt('r2-p', { state: { kind: 'running' } }), prompt('r3-p', { state: { kind: 'failed', error: 'No key.' } }), prompt('r4-p', {}),
  ])
  expect(now.rounds.map((r) => frameState(r.frames[0] ?? page('x')).kind)).toEqual(['ready', 'ready', 'ready', 'ready'])
  expect(migrate(now)).toBe(now)
})

it("changes a status only by its transitions: a frame's picture kept through capturing again and failing to, until a new one", () => {
  const f: Frame = { ...page('r1a'), snapshot: 'r1a-1.png', captured: 1 }
  const capturing = frameTo.capturing(f)
  expect([frameState(capturing), capturing.snapshot]).toEqual([{ kind: 'capturing' }, 'r1a-1.png'])
  const failed = frameTo.failed(capturing, 'No.')
  expect(failed).toEqual({ ...f, state: { kind: 'failed', error: 'No.' }, error: 'No.' })
  expect(failure(failed)).toBe('No.')
  const again = frameTo.capturing(failed)
  expect([again.state, again.error, again.snapshot]).toEqual([{ kind: 'capturing' }, undefined, 'r1a-1.png'])
  expect(frameTo.ready(again, { snapshot: 'r1a-2.png', captured: 2 })).toEqual({ ...page('r1a'), snapshot: 'r1a-2.png', captured: 2 })

  const p = addPromptNode(canvas, { text: 'x', inputs: [], n: 1, size: square, quality: 'low', centre: { x: 0, y: 0 } }).round.prompt!
  expect(promptState(p)).toEqual({ kind: 'idle' })
  const broke = promptTo.failed(promptTo.running(p), 'No key.')
  expect([promptState(broke), failure(broke)]).toEqual([{ kind: 'failed', error: 'No key.' }, 'No key.'])
  expect(promptTo.running(broke).state).toEqual({ kind: 'running' })
  expect(promptTo.idle(promptTo.running(broke))).toEqual(p)
  // A failed prompt says why under it, its room as its words take.
  expect(promptHeight(promptTo.failed(p, 'No key. '.repeat(20)))).toBeGreaterThan(promptHeight(p))
})

it('numbers a new round past every round there was, taken off or not', () => {
  const { canvas: one } = prompted(canvas, [], 1)
  const gone = removeItems(one, ['r2-p', 'r2a'])
  expect(gone.rounds.map((r) => r.id)).toEqual(['r1'])
  const again = addPromptNode(gone, { text: 'x', inputs: [], n: 1, size: square, quality: 'low', centre: { x: 0, y: 0 } })
  expect([again.round.id, again.canvas.last]).toEqual(['r3', 3])
  const copy = duplicatePrompt(again.canvas, 'r3-p')
  expect(copy.round.id).toBe('r4')
  expect(addImages(removeItems(copy.canvas, ['r4-p', 'r3-p']), [{ label: 'i', viewport: square }], {}).round.id).toBe('r5')
})

it("puts added images where they were dropped, in the view's middle past what's there, or after the ones added before", () => {
  const photo = { label: 'photo', viewport: { width: 4000, height: 3000 } }
  const icon = { label: 'icon', viewport: { width: 200, height: 100 } }
  // Dropped: the first centred on the point, the next to its right on the same line; a big photo drawn 1536 wide.
  const dropped = addImages(canvas, [photo, icon], { at: { x: 5000, y: 6000 } })
  expect(dropped.round).toMatchObject({ id: 'r2', n: 2, kind: 'Added images' })
  const [a, b] = dropped.frames
  expect(a).toMatchObject({ id: 'r2a', letter: 'A', label: 'photo', kind: 'image', added: true, url: '', viewport: photo.viewport, state: { kind: 'capturing' }, pos: { x: 5000 - 768, y: 6000 - 576, w: 1536 } })
  expect(b).toMatchObject({ id: 'r2b', pos: { x: 5000 + 768 + 80, y: 6000 - 50, w: 200 } })
  // Added images are drawn from nothing: no lines into them.
  expect(edges(dropped.canvas)).toEqual([])

  // More after them, in the same round, right of what it has.
  const more = addImages(dropped.canvas, [icon], { round: 'r2' })
  expect(more.frames[0]).toMatchObject({ id: 'r2c', letter: 'C', pos: { x: 5000 + 768 + 80 + 200 + 80, w: 200 } })
  expect(more.canvas.rounds.map((r) => r.id)).toEqual(['r1', 'r2'])
  expect(more.canvas.rounds[1]!.frames.map((f) => f.id)).toEqual(['r2a', 'r2b', 'r2c'])
  expect(() => addImages(canvas, [icon], { round: 'r1' })).toThrow(/No round r1 of added images/)

  // Pasted in the middle of a view over the first round: moved down, clear of it.
  const pasted = addImages(canvas, [icon], { centre: { x: 1500, y: 500 } })
  const r1 = arrange(canvas).bounds
  expect(pasted.frames[0]!.pos!.x).toBe(1400)
  expect(pasted.frames[0]!.pos!.y).toBeGreaterThan(r1.y + r1.h)
  // In an empty spot, centred there.
  expect(addImages(canvas, [icon], { centre: { x: -5000, y: -5000 } }).frames[0]!.pos).toEqual({ x: -5100, y: -5050, w: 200 })
})

it("adds what the agent asks in order, saying what it did: title, brief, round, card, pages, picks", () => {
  expect(() => addPages(EMPTY, { card: 'Hi' })).toThrow('Start with a brief or a round.')
  const first = addPages(EMPTY, { title: 'deck', brief: { ask: 'Make it dense', read: 'My read' }, frames: [{ url: 'http://x/a' }] })
  expect(first.done).toEqual(['titled it “deck”', 'added the brief', 'added 1 frame to the brief: ba'])
  expect(first.frames[0]).toMatchObject({ id: 'ba', letter: 'A', label: '', viewport: { width: 1280, height: 800 }, scheme: 'light', state: { kind: 'capturing' } })
  expect(first.canvas.rounds[0]).toMatchObject({ id: 'brief', n: 0, ask: 'Make it dense', cards: [{ id: 'brief-1', text: 'My read' }] })

  const placed = { ...first.canvas, rounds: [{ ...first.canvas.rounds[0]!, askPos: { x: 1, y: 2, w: 3 } }] }
  const next = addPages(placed, {
    brief: { ask: 'Denser' }, round: { kind: 'Directions', card: 'Card', from: ['ba'] },
    frames: [{ url: 'http://x/b', label: 'B', width: 400, height: 300, scheme: 'dark' }, { url: 'http://x/c' }], pick: [{ frame: 'ba', as: 'chosen' }],
  })
  expect(next.done).toEqual(['changed the brief', 'added round 1 (Directions)', 'added a card to round 1', 'added 2 frames to round 1: r1a, r1b', 'ba chosen'])
  // The brief keeps its card, frames and place.
  expect(next.canvas.rounds[0]).toMatchObject({ ask: 'Denser', askPos: { x: 1, y: 2, w: 3 }, cards: [{ id: 'brief-1' }], frames: [{ id: 'ba', pick: 'chosen' }] })
  expect(next.canvas.rounds[1]).toMatchObject({ id: 'r1', n: 1, from: ['ba'], cards: [{ id: 'r1-1', text: 'Card' }], frames: [{ id: 'r1a', scheme: 'dark', viewport: { width: 400, height: 300 } }, { id: 'r1b' }] })
  expect(next.canvas.last).toBe(1)
  const unpicked = addPages(next.canvas, { pick: [{ frame: 'ba', as: 'none' }] })
  expect(unpicked.done).toEqual(['ba unpicked'])
  expect(unpicked.canvas.rounds[0]!.frames[0]!.pick).toBeUndefined()
  expect(() => addPages(next.canvas, { pick: [{ frame: 'zz', as: 'none' }] })).toThrow('No frame zz to pick.')
})
