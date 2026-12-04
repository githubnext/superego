// Where things go on the canvas: rows for what wasn't put by hand, positions kept for what was, a prompt's images beside
// what they're made from and past anything in their way, and the lines between: one curve, or a trunk into a junction
// with an elbow down into each.
import { expect, it } from 'vitest'
import { addPrompt, arrange, edgesOf, keyOf, migrate, placeItems, removeFrames, spotFor } from '../src/model.ts'
import { CANVAS_V, EMPTY, type Canvas, type Frame } from '../src/shared.ts'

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

it("puts a prompt's images right of what they're made from, past what's in the way, and joins them with a junction", () => {
  const a = arrange(canvas)
  const at = spotFor(a, ['r1a'], 2, { width: 1024, height: 1024 }, { x: 0, y: 0 })
  // Right of r1a would land on r1b: past it.
  expect(at.x).toBe(a.byKey.get('f:r1b')!.rect.x + 1280 + 160)
  const { canvas: next, round } = addPrompt(canvas, { prompt: 'Sketch', inputs: ['r1a'], n: 2, size: { width: 1024, height: 1024 }, model: 'm', at })
  expect(round).toMatchObject({ id: 'r2', kind: 'Prompt', from: ['r1a'], frames: [{ id: 'r2a', capturing: true, pos: { w: 1024 } }, { id: 'r2b' }] })
  const b = arrange(next)
  const edges = edgesOf(next, (id) => b.byKey.get(keyOf.frame(id))?.rect)
  // A trunk from r1a, the junction's dot, and an elbow into each image.
  expect(edges).toHaveLength(4)
  expect(edges.filter((e) => e.dot)).toHaveLength(1)
  expect(edges.every((e) => e.ids.join() === 'r1a,r2a,r2b')).toBe(true)

  const gone = removeFrames(next, ['r2a', 'r2b'])
  expect(gone.rounds.map((r) => r.id)).toEqual(['r1'])
})
