// @vitest-environment happy-dom
// Things put by hand stay where they were let go: a move, a move of several, a resize and a nudge are drawn where they
// went from the frame the pointer lifts (or the key's pressed), while the canvas still has them where they were, through
// other changes to it, until it has them there too; one the daemon refused goes back.
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { Board, type BoardProps, type View } from '../src/board.tsx'
import { placeItems } from '../src/model.ts'
import { EMPTY, type Canvas, type Frame, type Pos } from '../src/shared.ts'

const frame = (id: string, x: number): Frame => ({
  id, letter: id.at(-1)!.toUpperCase(), label: id, url: `http://localhost/${id}`, viewport: { width: 1000, height: 1000 }, scheme: 'light', pos: { x, y: 0, w: 1000 },
})
// At the view's 10%, r1a is on the screen at 0–100 across and down, r1b at 200–300.
const canvas: Canvas = { ...EMPTY, title: 't', rounds: [{ id: 'r1', n: 1, kind: 'Directions', at: 0, cards: [], frames: [frame('r1a', 0), frame('r1b', 2000)] }] }
const START: View = { x: 0, y: 0, z: 0.1 }

let root: Root | undefined
let host: HTMLElement | undefined
/** Each place asked for, and how to settle it: the daemon's answer, as the pane's `canvas.place` gives it. */
let asked: { want: Map<string, Pos>; settle(ok: boolean): void }[] = []
let props: BoardProps
beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as never
  asked = []
})
afterEach(() => {
  act(() => root?.unmount())
  host?.remove()
  root = host = undefined
})

function mount(on = canvas) {
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
  props = {
    canvas: on, view: START, srcOf: () => undefined,
    onPlace: (want) => new Promise<boolean>((settle) => { asked.push({ want, settle }) }),
    onMark: () => undefined, onEditMark() {}, onUnmark() {},
    markdown: (text) => createElement('div', null, text),
  }
  act(() => root!.render(createElement(Board, props)))
}
/** The canvas as the daemon has it now. */
const change = (next: Canvas) => act(() => root!.render(createElement(Board, { ...props, canvas: next })))
const settle = async (n: number, ok: boolean) => { await act(async () => { asked[n]!.settle(ok) }) }

const board = () => document.querySelector<HTMLElement>('.sc')!
const item = (key: string) => document.querySelector<HTMLElement>(`[data-sc-item="${key}"]`)!
/** Where an item is drawn now: left, top and width in the world. */
const at = (key: string): [number, number, number] => { const s = item(key).style; return [parseFloat(s.left), parseFloat(s.top), parseFloat(s.width)] }
function fire(target: Element, type: string, x: number, y: number, init: PointerEventInit = {}) {
  act(() => { target.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: 1, pointerType: 'mouse', isPrimary: true, button: 0, clientX: x, clientY: y, ...init })) })
}
function drag(on: Element, from: [number, number], to: [number, number], init: PointerEventInit = {}) {
  fire(on, 'pointerdown', ...from, init)
  fire(board(), 'pointermove', ...to)
  // Drawn where the pointer has it, mid-drag.
  fire(board(), 'pointerup', ...to)
}

it('draws a frame where it was let go from the frame after, through other changes, until the canvas has it there', async () => {
  mount()
  drag(item('f:r1a'), [50, 50], [80, 60])
  expect(asked.map((a) => a.want)).toEqual([new Map([['f:r1a', { x: 300, y: 100, w: 1000 }]])])
  expect(at('f:r1a')).toEqual([300, 100, 1000])
  // Something else changes (a note, a new frame) before the place does: still where it was put.
  change({ ...canvas, title: 'renamed' })
  expect(at('f:r1a')).toEqual([300, 100, 1000])
  const placed = placeItems({ ...canvas, title: 'renamed' }, asked[0]!.want)
  change(placed)
  await settle(0, true)
  expect(at('f:r1a')).toEqual([300, 100, 1000])
  // Moved since by someone else (the agent): drawn where the canvas has it.
  change(placeItems(placed, new Map([['f:r1a', { x: 5000, y: 0, w: 1000 }]])))
  expect(at('f:r1a')).toEqual([5000, 0, 1000])
})

it('puts a frame back where the canvas has it when the place is refused', async () => {
  mount()
  drag(item('f:r1a'), [50, 50], [80, 60])
  expect(at('f:r1a')).toEqual([300, 100, 1000])
  await settle(0, false)
  expect(at('f:r1a')).toEqual([0, 0, 1000])
})

it('keeps several moved together, a resize and a nudge where they went', async () => {
  mount()
  fire(item('f:r1a'), 'pointerdown', 50, 50)
  fire(board(), 'pointerup', 50, 50)
  drag(item('f:r1b'), [250, 50], [250, 50], { shiftKey: true })
  drag(item('f:r1b'), [250, 50], [260, 70])
  expect(asked.at(-1)!.want).toEqual(new Map([['f:r1a', { x: 100, y: 200, w: 1000 }], ['f:r1b', { x: 2100, y: 200, w: 1000 }]]))
  expect([at('f:r1a'), at('f:r1b')]).toEqual([[100, 200, 1000], [2100, 200, 1000]])

  // Nudged with an arrow key, from where it was let go (the canvas hasn't caught up).
  act(() => { board().dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', shiftKey: true, bubbles: true })) })
  expect(asked.at(-1)!.want).toEqual(new Map([['f:r1a', { x: 110, y: 200, w: 1000 }], ['f:r1b', { x: 2110, y: 200, w: 1000 }]]))
  expect([at('f:r1a'), at('f:r1b')]).toEqual([[110, 200, 1000], [2110, 200, 1000]])
  // The first place's answer arriving doesn't take them back to it.
  change(placeItems(canvas, asked[0]!.want))
  await settle(0, true)
  expect([at('f:r1a'), at('f:r1b')]).toEqual([[110, 200, 1000], [2110, 200, 1000]])

  // One alone, resized by its handle.
  fire(board(), 'pointerdown', 600, 600)
  fire(board(), 'pointerup', 600, 600)
  fire(item('f:r1a'), 'pointerdown', 20, 30)
  fire(board(), 'pointerup', 20, 30)
  const handle = document.querySelector<HTMLElement>('[data-sc-resize="f:r1a"]')!
  drag(handle, [110, 120], [160, 120])
  expect(asked.at(-1)!.want).toEqual(new Map([['f:r1a', { x: 110, y: 200, w: 1500 }]]))
  expect(at('f:r1a')).toEqual([110, 200, 1500])
})

it("moves an image alone: its prompt, laid out in its row, stays where it's drawn while it moves and once it's let go", async () => {
  const vp = { width: 1280, height: 800 }
  // A prompt kept from before prompts were things: in its round's row, its image beside it, neither put by hand.
  const rowed: Canvas = { ...EMPTY, title: 't', rounds: [{
    id: 'r1', n: 1, kind: 'Prompt', at: 0, cards: [],
    prompt: { id: 'r1-p', text: 'calmer', inputs: [], n: 1, size: vp, quality: 'low', made: 1 },
    frames: [{ id: 'r1a', letter: 'A', label: '', url: 'http://localhost/r1a', kind: 'image', viewport: vp, scheme: 'light', prompt: 'calmer' }],
  }] }
  mount(rowed)
  const prompt = at('p:r1-p')
  const [x, y, w] = at('f:r1a')
  fire(item('f:r1a'), 'pointerdown', x / 10 + 50, y / 10 + 50)
  fire(board(), 'pointermove', x / 10 + 50, y / 10 + 250)
  expect(at('f:r1a')).toEqual([x, y + 2000, w])
  expect(at('p:r1-p')).toEqual(prompt)
  fire(board(), 'pointerup', x / 10 + 50, y / 10 + 250)
  expect(asked[0]!.want).toEqual(new Map([['f:r1a', { x, y: y + 2000, w }]]))
  // The daemon has it there: it stays, and the prompt where it was.
  change(placeItems(rowed, asked[0]!.want))
  await settle(0, true)
  change({ ...placeItems(rowed, asked[0]!.want), title: 'renamed' })
  expect(at('f:r1a')).toEqual([x, y + 2000, w])
  expect(at('p:r1-p')).toEqual(prompt)
})
