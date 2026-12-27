// @vitest-environment happy-dom
// The board under fingers: two pinch and pan it in any tool, dropping what one finger began (no stray mark, no move);
// one on the empty board pans where a mouse draws a marquee; a tap on a frame selects it without moving it and two
// focus it; a comment's pin waits for the finger to lift; a pointer the browser takes leaves nothing stuck; Safari's own
// pinch stays off the page; and words picked in the drawer by a finger (no mouseup) can be commented on.
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { Board, pinchView, type BoardProps, type View } from '../src/board.tsx'
import { EMPTY, type Canvas, type Frame, type Pos } from '../src/shared.ts'

const frame = (id: string, x: number): Frame => ({
  id, letter: id.at(-1)!.toUpperCase(), label: id, url: `http://localhost/${id}`, viewport: { width: 1000, height: 1000 }, scheme: 'light', pos: { x, y: 0, w: 1000 },
})
// At the view's 10%, r1a is on the screen at 0–100 across and down, r1b at 200–300; the board's box is at 0, 0.
const canvas: Canvas = {
  ...EMPTY, title: 't',
  rounds: [{ id: 'r1', n: 1, kind: 'Directions', at: 0, cards: [{ id: 'r1-1', text: 'One.\n\nTwo.', pos: { x: 0, y: 3000, w: 950 } }], frames: [frame('r1a', 0), frame('r1b', 2000)] }],
}
const START: View = { x: 0, y: 0, z: 0.1 }

let root: Root | undefined
let host: HTMLElement | undefined
let placed: Map<string, Pos>[] = []
let marked: unknown[] = []
beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as never
  placed = []
  marked = []
})
afterEach(() => {
  act(() => root?.unmount())
  host?.remove()
  root = host = undefined
})

function mount(props: Partial<BoardProps> = {}) {
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
  act(() => root!.render(createElement(Board, {
    canvas, view: START, srcOf: () => undefined, snap: false,
    onPlace: (p) => { placed.push(p) }, onMark: (...m) => { marked.push(m); return undefined }, onEditMark() {}, onUnmark() {},
    markdown: (text) => createElement('div', null, ...text.split('\n\n').map((p, i) => createElement('p', { key: i }, p))),
    ...props,
  })))
}

const board = () => document.querySelector<HTMLElement>('.sc')!
const item = (key: string) => document.querySelector<HTMLElement>(`[data-sc-item="${key}"]`)!
function fire(target: Element, type: string, id: number, x: number, y: number, pointerType = 'touch') {
  const e = new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: id, pointerType, isPrimary: id === 1, button: 0, clientX: x, clientY: y })
  act(() => { target.dispatchEvent(e) })
  return e
}
/** A finger (or mouse) pressed at `from` on `on`, moved through `path` (the board has it from then on), lifted at the end. */
function drag(on: Element, id: number, from: [number, number], path: [number, number][], pointerType = 'touch') {
  fire(on, 'pointerdown', id, ...from, pointerType)
  for (const p of path) fire(board(), 'pointermove', id, ...p, pointerType)
  const end = path.at(-1) ?? from
  fire(board(), 'pointerup', id, ...end, pointerType)
}
function view(): View {
  const t = document.querySelector<HTMLElement>('.sc__world')!.style.transform
  const [, x, y, z] = /translate\((-?[\d.]+)px, (-?[\d.]+)px\) scale\(([\d.]+)\)/.exec(t)!.map(Number) as [number, number, number, number]
  return { x, y, z }
}
const close = (v: View, want: View) => {
  expect(v.z).toBeCloseTo(want.z, 6)
  expect(v.x).toBeCloseTo(want.x, 6)
  expect(v.y).toBeCloseTo(want.y, 6)
}
const selected = () => document.querySelectorAll('.sc-sel').length
const pick = (label: string) => act(() => document.querySelector<HTMLButtonElement>(`.sc__tools [aria-label="${label}"]`)!.click())

it('zooms about the point between two fingers and moves with it, within the zoom there is', () => {
  // Fingers 200 apart around (200, 500), then 400 apart around (300, 500): twice the zoom, the world point under
  // the first midpoint now under the second.
  close(pinchView(START, { mx: 200, my: 500, dist: 200 }, { mx: 300, my: 500, dist: 400 }), { z: 0.2, x: -100, y: -500 })
  expect(pinchView({ x: 0, y: 0, z: 3 }, { mx: 0, my: 0, dist: 10 }, { mx: 0, my: 0, dist: 1000 }).z).toBe(4)
  expect(pinchView({ x: 0, y: 0, z: 0.05 }, { mx: 0, my: 0, dist: 1000 }, { mx: 0, my: 0, dist: 10 }).z).toBe(0.02)

  mount()
  fire(board(), 'pointerdown', 1, 100, 500)
  fire(board(), 'pointerdown', 2, 300, 500)
  fire(board(), 'pointermove', 2, 500, 500)
  close(view(), { z: 0.2, x: -100, y: -500 })
  expect(board().classList.contains('is-panning')).toBe(true)
  // Both moved down 40 and no further apart: panned only.
  fire(board(), 'pointermove', 1, 100, 540)
  fire(board(), 'pointermove', 2, 500, 540)
  close(view(), { z: 0.2, x: -100, y: -460 })
  // Spread far apart: no closer than 400%.
  fire(board(), 'pointermove', 2, 100000, 540)
  expect(view().z).toBe(4)

  // One finger lifted: the other pans on, from where it is, without a jump.
  const before = view()
  fire(board(), 'pointerup', 2, 100000, 540)
  close(view(), before)
  fire(board(), 'pointermove', 1, 150, 560)
  close(view(), { ...before, x: before.x + 50, y: before.y + 20 })
  fire(board(), 'pointerup', 1, 150, 560)
  expect(board().classList.contains('is-panning')).toBe(false)
  expect(placed).toEqual([])
  expect(document.querySelector('.sc-marquee')).toBeNull()
})

it('drops a stroke, a circle or a move when a second finger lands, and pinches instead', () => {
  mount()
  for (const tool of ['Pen', 'Circle']) {
    pick(tool)
    fire(item('f:r1a'), 'pointerdown', 1, 20, 20)
    fire(board(), 'pointermove', 1, 50, 50)
    fire(board(), 'pointermove', 1, 80, 70)
    expect(document.querySelector('.sc__ink .is-draft')).not.toBeNull()
    fire(board(), 'pointerdown', 2, 300, 300)
    expect(document.querySelector('.sc__ink .is-draft')).toBeNull()
    fire(board(), 'pointermove', 2, 400, 400)
    fire(board(), 'pointerup', 1, 80, 70)
    fire(board(), 'pointerup', 2, 400, 400)
  }
  expect(marked).toEqual([])

  pick('Select')
  act(() => { board().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })) })
  const at = item('f:r1a').style.left
  fire(item('f:r1a'), 'pointerdown', 1, 50, 50)
  fire(board(), 'pointermove', 1, 90, 90)
  expect(item('f:r1a').style.left).not.toBe(at)
  fire(board(), 'pointerdown', 2, 300, 300)
  fire(board(), 'pointerup', 1, 90, 90)
  fire(board(), 'pointerup', 2, 300, 300)
  expect(placed).toEqual([])
  expect(item('f:r1a').style.left).toBe(at)
})

it('pans the board under one finger where a mouse draws a marquee; a tap on it clears the selection', () => {
  mount()
  drag(board(), 1, [150, 150], [[170, 200], [200, 250]])
  close(view(), { z: 0.1, x: 50, y: 100 })
  expect(selected()).toBe(0)

  // The mouse, from the same place over r1a (now at 50–150): a marquee, r1a selected by it.
  fire(board(), 'pointerdown', 1, 160, 160, 'mouse')
  fire(board(), 'pointermove', 1, 120, 120, 'mouse')
  expect(document.querySelector('.sc-marquee')).not.toBeNull()
  fire(board(), 'pointerup', 1, 120, 120, 'mouse')
  close(view(), { z: 0.1, x: 50, y: 100 })
  expect(selected()).toBe(1)

  // A finger's pan keeps it; its tap lets it go.
  drag(board(), 1, [400, 400], [[420, 400]])
  expect(selected()).toBe(1)
  drag(board(), 1, [400, 400], [[403, 402]])
  expect(selected()).toBe(0)
})

it("selects a frame tapped by a finger without moving it for a wobble, and moves it for a drag", async () => {
  mount()
  drag(item('f:r1a'), 1, [50, 50], [[54, 53], [55, 54]])
  expect(selected()).toBe(1)
  expect(placed).toEqual([])
  drag(item('f:r1a'), 1, [50, 50], [[60, 50], [80, 50]])
  await act(async () => {})
  expect(placed).toEqual([new Map([['f:r1a', { x: 300, y: 0, w: 1000 }]])])

  // A mouse's slop is smaller: as far as that wobble moves it.
  placed = []
  drag(item('f:r1b'), 1, [250, 50], [[255, 53]], 'mouse')
  await act(async () => {})
  expect(placed).toEqual([new Map([['f:r1b', { x: 2050, y: 30, w: 1000 }]])])
})

it("lets go of a pointer the browser takes, or whose capture is lost, leaving nothing behind or stuck", () => {
  mount()
  fire(item('f:r1a'), 'pointerdown', 1, 50, 50)
  fire(board(), 'pointermove', 1, 90, 90)
  fire(board(), 'pointercancel', 1, 90, 90)
  pick('Pen')
  fire(item('f:r1a'), 'pointerdown', 2, 20, 20)
  fire(board(), 'pointermove', 2, 60, 60)
  fire(board(), 'lostpointercapture', 2, 60, 60)
  // A pinch the browser took one finger from carries on as a pan with the other.
  fire(board(), 'pointerdown', 3, 100, 500)
  fire(board(), 'pointerdown', 4, 300, 500)
  fire(board(), 'pointercancel', 4, 300, 500)
  fire(board(), 'pointermove', 3, 110, 500)
  close(view(), { z: 0.1, x: 10, y: 0 })
  fire(board(), 'pointerup', 3, 110, 500)
  expect(placed).toEqual([])
  expect(marked).toEqual([])
  expect(document.querySelector('.sc__ink .is-draft')).toBeNull()

  // Nothing's left down: the next finger pans alone rather than pinching with a ghost.
  pick('Select')
  drag(board(), 5, [400, 400], [[430, 400]])
  close(view(), { z: 0.1, x: 40, y: 0 })
})

it('focuses a frame tapped twice by a finger, and not once, nor by the dblclick a browser sends after it', () => {
  mount()
  drag(item('f:r1a'), 1, [50, 50], [])
  expect(document.querySelector('.sc-focus')).toBeNull()
  // Tapped on another, then this one: not twice on the same.
  drag(item('f:r1b'), 1, [250, 50], [])
  drag(item('f:r1a'), 1, [50, 50], [])
  expect(document.querySelector('.sc-focus')).toBeNull()
  drag(item('f:r1a'), 1, [52, 51], [])
  expect(document.querySelector('.sc-focus')).not.toBeNull()
  act(() => document.querySelector<HTMLButtonElement>('.sc-focus .sc-btn')!.click())
  expect(document.querySelector('.sc-focus')).toBeNull()
  act(() => { item('f:r1b').dispatchEvent(new MouseEvent('dblclick', { bubbles: true })) })
  expect(document.querySelector('.sc-focus')).toBeNull()

  // A mouse's double click focuses, as ever.
  drag(item('f:r1b'), 1, [250, 50], [], 'mouse')
  act(() => { item('f:r1b').dispatchEvent(new MouseEvent('dblclick', { bubbles: true })) })
  expect(document.querySelector('.sc-focus')).not.toBeNull()
})

it("puts a finger's pin where it's lifted, and pans instead when it's dragged", () => {
  mount()
  pick('Pin a note')
  drag(board(), 1, [400, 400], [[460, 400]])
  close(view(), { z: 0.1, x: 60, y: 0 })
  expect(document.querySelector('.sc-pin.is-draft')).toBeNull()
  drag(item('f:r1a'), 1, [110, 50], [[112, 52]])
  expect(document.querySelector('.sc-pin.is-draft')).not.toBeNull()
})

it("keeps Safari's own pinch off the page over the board", () => {
  mount()
  for (const type of ['gesturestart', 'gesturechange']) {
    const e = new Event(type, { bubbles: true, cancelable: true })
    item('f:r1a').dispatchEvent(e)
    expect(e.defaultPrevented).toBe(true)
  }
})

it('offers Comment on words a finger picks in the drawer, which settle with no mouseup, and writes as it is tapped', async () => {
  mount()
  drag(item('c:r1-1'), 1, [20, 310], [])
  const reader = document.querySelector<HTMLElement>('.sc-reader')!
  expect(reader).not.toBeNull()
  const words = [...reader.querySelectorAll('.sc-reader__text p')].find((p) => p.textContent === 'Two.')!
  const range = document.createRange()
  range.selectNodeContents(words)
  getSelection()!.removeAllRanges()
  getSelection()!.addRange(range)
  // Settled: read a moment after the last change.
  await act(async () => {
    document.dispatchEvent(new Event('selectionchange'))
    await new Promise((settled) => setTimeout(settled, 400))
  })
  expect(reader.querySelector('.sc-reader__comment')).not.toBeNull()
  // The tap's own pointerdown: the selection may be gone by its click.
  fire(reader.querySelector('.sc-reader__comment')!, 'pointerdown', 1, 0, 0)
  expect(reader.querySelector('.sc-reader__write textarea')).not.toBeNull()
})

it('gives the Pencil the stroke in Select, ignoring a palm before or during it; fingers then navigate', () => {
  mount()
  fire(item('f:r1a'), 'pointerdown', 1, 40, 40)
  fire(item('f:r1a'), 'pointerdown', 2, 20, 20, 'pen')
  fire(board(), 'pointerdown', 3, 80, 80)
  fire(board(), 'pointermove', 3, 100, 100)
  fire(board(), 'pointermove', 2, 60, 60, 'pen')
  fire(board(), 'pointerup', 2, 60, 60, 'pen')
  fire(board(), 'pointerup', 1, 40, 40)
  fire(board(), 'pointerup', 3, 100, 100)
  expect(marked).toEqual([['r1a', { kind: 'pen', points: [[0.2, 0.2], [0.6, 0.6]] }]])
  close(view(), START)
  drag(item('f:r1a'), 1, [20, 20], [[40, 40]])
  close(view(), { ...START, x: 20, y: 20 })
  expect(placed).toEqual([])
  pick('Circle')
  drag(item('f:r1a'), 1, [40, 40], [[50, 50]])
  expect(marked).toHaveLength(1)
  pick('Circle')
  drag(item('f:r1a'), 1, [40, 40], [[70, 70]])
  expect(marked).toHaveLength(2)
})

it('drops cancelled Pencil pins and ink, then accepts a pinch and a fresh Pencil stroke', () => {
  mount()
  for (const tool of ['Pin a note', 'Pen', 'Circle']) {
    pick(tool)
    fire(item('f:r1a'), 'pointerdown', 1, 20, 20, 'pen')
    fire(board(), 'pointercancel', 1, 20, 20, 'pen')
    expect(document.querySelector('.sc-pin.is-draft')).toBeNull()
  }
  expect(marked).toEqual([])
  fire(board(), 'pointerdown', 1, 0, 0)
  fire(board(), 'pointerdown', 2, 100, 0)
  fire(board(), 'pointermove', 2, 200, 0)
  fire(board(), 'pointerup', 1, 0, 0)
  fire(board(), 'pointerup', 2, 200, 0)
  close(view(), { ...START, z: 0.2 })
  drag(item('f:r1a'), 3, [20, 20], [[80, 80]], 'pen')
  expect(marked).toEqual([['r1a', { kind: 'ellipse', x: 0.1, y: 0.1, w: 0.3, h: 0.3 }]])
})

const click = (label: string) => act(() => board().querySelector<HTMLButtonElement>(`[aria-label="${label}"]`)!.click())
function press(key: string, metaKey = false) {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, metaKey })
  act(() => { board().dispatchEvent(event) })
  return event
}

it('drops selections on entering, stepping and leaving Review and consumes its Escape', () => {
  const onRemove = vi.fn(), escaped = vi.fn()
  mount({ onRemove })
  drag(item('f:r1a'), 1, [50, 50], [])
  click('Review stepper')
  expect(selected()).toBe(0)
  drag(item('f:r1a'), 1, [50, 50], [], 'mouse')
  expect(selected()).toBe(1)
  click('Next frame')
  press('ArrowRight')
  press('Enter')
  press('Delete')
  expect(placed).toEqual([])
  expect(board().querySelector('.sc-focus')).toBeNull()
  expect(onRemove).not.toHaveBeenCalled()
  press('a', true)
  expect(selected()).toBe(1)
  document.body.addEventListener('keydown', escaped, { once: true })
  expect(press('Escape').defaultPrevented).toBe(true)
  expect(escaped).not.toHaveBeenCalled()
  expect(board().querySelector('.sc__step')).toBeNull()
  expect(selected()).toBe(0)
  press('Escape')
  expect(escaped).toHaveBeenCalledOnce()
  press('a', true)
  expect(selected()).toBeGreaterThan(1)
  click('Review stepper')
  expect(selected()).toBe(0)
})

it('does not reopen a stroke saved after stepping away', async () => {
  mount({ onMark: async () => 'm', canvas: { ...canvas, marks: [{ id: 'm', on: 'r1a', status: 'pending', at: 0,
    shape: { kind: 'pen', points: [[0, 0], [1, 1]] } }] } })
  click('Review stepper')
  pick('Pen')
  drag(item('f:r1a'), 1, [20, 20], [[50, 50]])
  click('Next frame')
  await act(async () => {})
  expect(board().querySelector('[data-sc-mark].is-selected')).toBeNull()
})

it('does not delete a pending mark left behind by Review', () => {
  const onUnmark = vi.fn()
  mount({ onUnmark, canvas: { ...canvas, marks: [{ id: 'm', on: 'r1a', status: 'pending', at: 0,
    shape: { kind: 'ellipse', x: 0, y: 0, w: 1, h: 1 } }] } })
  click('Review stepper')
  drag(board().querySelector('[data-sc-mark]')!, 1, [50, 0], [], 'mouse')
  expect(board().querySelector('[data-sc-mark].is-selected')).not.toBeNull()
  click('Next frame')
  press('Backspace')
  expect(onUnmark).not.toHaveBeenCalled()
})

it('reviews in place on just this board, retaining the tool and returning to the overview', () => {
  mount()
  const step = () => board().querySelector('.sc__step b')?.textContent
  expect(step()).toBeUndefined()
  pick('Pen')
  click('Review stepper')
  expect(step()).toBe('1 of 2 · r1a')
  click('Previous frame')
  expect(step()).toBe('2 of 2 · r1b')
  drag(item('f:r1b'), 1, [210, 10], [[230, 30]])
  expect(marked).toEqual([['r1b', { kind: 'pen', points: [[0.1, 0.1], [0.3, 0.3]] }]])
  click('Next frame')
  expect(step()).toBe('1 of 2 · r1a')
  const second = document.createElement('div')
  const pane = createRoot(second)
  act(() => pane.render(createElement(Board, { canvas, view: START, srcOf: () => undefined, markdown: () => null,
    onPlace() {}, onMark() {}, onEditMark() {}, onUnmark() {} })))
  expect(second.querySelector('[aria-label="Review stepper"]')?.getAttribute('aria-pressed')).toBe('false')
  act(() => pane.unmount())
  click('Zoom in')
  expect(view().z).toBeGreaterThan(START.z)
  click('Review stepper')
  expect(step()).toBeUndefined()
  close(view(), START)
  expect(board().querySelector('[aria-label="Pen"]')?.getAttribute('aria-pressed')).toBe('true')
})

it('parks the touch tools by their grip, restoring the original edge if capture is lost', () => {
  mount()
  const grip = board().querySelector<HTMLElement>('.sc__grip')!
  grip.setPointerCapture = () => {}
  board().getBoundingClientRect = () => new DOMRect(100, 50, 600, 800)
  const edge = () => grip.parentElement!.dataset.edge
  expect(edge()).toBe('bottom')
  fire(grip, 'pointerdown', 1, 280, 800)
  fire(grip, 'pointermove', 1, 110, 450)
  expect(edge()).toBe('left')
  fire(grip, 'pointerup', 1, 110, 450)
  fire(grip, 'lostpointercapture', 1, 110, 450)
  expect(edge()).toBe('left')
  fire(grip, 'pointerdown', 2, 130, 350)
  fire(grip, 'pointermove', 2, 400, 60)
  expect(edge()).toBe('top')
  fire(grip, 'pointercancel', 2, 400, 60)
  expect(edge()).toBe('left')
  close(view(), START)
})

it('temporarily lays a parked side dock across a keyboard-shortened board', () => {
  const height = vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(320)
  try {
    mount()
    const grip = board().querySelector<HTMLElement>('.sc__grip')!
    grip.setPointerCapture = () => {}
    board().getBoundingClientRect = () => new DOMRect(0, 0, 800, 320)
    fire(grip, 'pointerdown', 1, 300, 270)
    fire(grip, 'pointermove', 1, 790, 150)
    fire(grip, 'pointerup', 1, 790, 150)
    expect(grip.parentElement!.dataset.edge).toBe('top')
    pick('Pen')
  } finally {
    height.mockRestore()
  }
})
