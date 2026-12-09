// @vitest-environment happy-dom
// A wheel gesture is whose it began on, to its end: a pan begun on the board carries on over a prompt's field slid under
// the pointer; a field being edited that can scroll that way scrolls itself, a field not being edited or with nowhere to
// go that way doesn't; a pinch is the board's zoom even over an edited field; a pane over the board (the drawer) is its own.
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { Board, type View } from '../src/board.tsx'
import { EMPTY, type Canvas } from '../src/shared.ts'
import { GESTURE_GAP, wheelOwner, type WheelGesture } from '../src/wheel.ts'

/** A field of 100 high holding 300, scrolled to `top`. */
function scrollable(el: Element, top = 0) {
  Object.defineProperties(el, {
    scrollHeight: { configurable: true, value: 300 }, clientHeight: { configurable: true, value: 100 },
    scrollWidth: { configurable: true, value: 200 }, clientWidth: { configurable: true, value: 200 },
    scrollTop: { configurable: true, writable: true, value: top }, scrollLeft: { configurable: true, value: 0 },
  })
}
const wheelOn = (target: Element, init: WheelEventInit = { deltaY: 10 }) => {
  const e = new WheelEvent('wheel', { bubbles: true, cancelable: true, ...init })
  // happy-dom's WheelEvent leaves its modifier keys out.
  Object.defineProperties(e, { target: { value: target }, ctrlKey: { value: Boolean(init.ctrlKey) } })
  return e
}

let board: HTMLElement
let field: HTMLTextAreaElement
let pane: HTMLElement
beforeEach(() => {
  board = document.body.appendChild(document.createElement('div'))
  board.innerHTML = '<section class="card"><textarea data-sc-scroll></textarea></section><aside data-sc-scroll><p>words</p><textarea></textarea></aside>'
  field = board.querySelector('section textarea')!
  pane = board.querySelector('aside')!
  scrollable(field)
})
afterEach(() => board.remove())

it('pans over a field not being edited, and over one being edited with nowhere to go that way', () => {
  expect(wheelOwner(wheelOn(field), board, undefined, 0)).toBe('board')
  field.focus()
  expect(wheelOwner(wheelOn(field, { deltaY: -10 }), board, undefined, 0)).toBe('board')
  expect(wheelOwner(wheelOn(field, { deltaX: 10 }), board, undefined, 0)).toBe('board')
})

it('scrolls a field being edited that can scroll that way', () => {
  field.focus()
  expect(wheelOwner(wheelOn(field), board, undefined, 0)).toBe(field)
  ;(field as { scrollTop: number }).scrollTop = 200
  expect(wheelOwner(wheelOn(field), board, undefined, 0)).toBe('board')
  expect(wheelOwner(wheelOn(field, { deltaY: -10 }), board, undefined, 0)).toBe(field)
})

it('keeps a gesture whose it began on until it rests', () => {
  field.focus()
  // A pan begun on the board carries on over the edited field slid under the pointer.
  let last: WheelGesture = { owner: wheelOwner(wheelOn(board), board, undefined, 0), at: 0 }
  expect(last.owner).toBe('board')
  for (const at of [16, 32, 48]) last = { owner: wheelOwner(wheelOn(field), board, last, at), at }
  expect(last.owner).toBe('board')
  // Rested, a new one on the field is the field's, and stays its own past its end and off it.
  last = { owner: wheelOwner(wheelOn(field), board, last, 48 + GESTURE_GAP), at: 48 + GESTURE_GAP }
  expect(last.owner).toBe(field)
  ;(field as { scrollTop: number }).scrollTop = 200
  expect(wheelOwner(wheelOn(board), board, last, last.at + 16)).toBe(field)
})

it('zooms the board on a pinch, even over an edited field or during its scroll', () => {
  field.focus()
  expect(wheelOwner(wheelOn(field, { deltaY: 10, ctrlKey: true }), board, undefined, 0)).toBe('board')
  expect(wheelOwner(wheelOn(field, { deltaY: 10, ctrlKey: true }), board, { owner: field, at: 0 }, 16)).toBe('board')
})

it('leaves a pane over the board its own, and a field in it the field\'s while edited', () => {
  const inPane = pane.querySelector('textarea')!
  expect(wheelOwner(wheelOn(pane.querySelector('p')!), board, undefined, 0)).toBe(pane)
  expect(wheelOwner(wheelOn(inPane), board, undefined, 0)).toBe(pane)
  scrollable(inPane)
  inPane.focus()
  expect(wheelOwner(wheelOn(inPane), board, undefined, 0)).toBe(inPane)
})

// On the board itself: a two-finger pan that starts beside a prompt and slides over its field (being edited, and
// holding more than it shows) keeps panning; begun on the field after resting, it's the field's scroll.
let root: Root | undefined
let host: HTMLElement | undefined
afterEach(() => {
  act(() => root?.unmount())
  host?.remove()
  root = host = undefined
})

it('pans the board over a prompt\'s field, and lets the field scroll a gesture begun on it', async () => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as never
  const canvas: Canvas = {
    ...EMPTY, title: 't',
    rounds: [{ id: 'r1', n: 1, kind: 'Prompt', at: 0, cards: [], frames: [], prompt: {
      id: 'r1-p', text: 'A long prompt', inputs: [], n: 1, size: { width: 1024, height: 1024 }, quality: 'low', pos: { x: 0, y: 0, w: 400 },
    } }],
  }
  const START: View = { x: 0, y: 0, z: 1 }
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
  act(() => root!.render(createElement(Board, {
    canvas, view: START, srcOf: () => undefined,
    onPlace: async () => true, onMark: () => undefined, onEditMark() {}, onUnmark() {}, onEditPrompt() {},
    markdown: (text: string) => createElement('div', null, text),
  })))
  const sc = document.querySelector<HTMLElement>('.sc')!
  const world = document.querySelector<HTMLElement>('.sc__world')!
  const text = document.querySelector<HTMLTextAreaElement>('.sc-pnode__text')!
  scrollable(text)
  act(() => text.focus())
  const send = (on: Element) => {
    const e = new WheelEvent('wheel', { bubbles: true, cancelable: true, clientX: 10, clientY: 10, deltaY: 10 })
    act(() => { on.dispatchEvent(e) })
    return e.defaultPrevented
  }
  const moved = () => world.style.transform

  const before = moved()
  expect(send(sc)).toBe(true)
  const panned = moved()
  expect(panned).not.toBe(before)
  // Slid under the pointer mid-pan: still the board's.
  expect(send(text)).toBe(true)
  expect(moved()).not.toBe(panned)

  // Rested, a gesture begun on the edited field is its own: the browser scrolls it, the board stays.
  await act(() => new Promise((done) => setTimeout(done, GESTURE_GAP + 50)))
  const still = moved()
  expect(send(text)).toBe(false)
  expect(moved()).toBe(still)
})
