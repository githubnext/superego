// @vitest-environment happy-dom
// How big the board says each picture is drawn (sizes.ts): a frame away from the view is 0 (not read), but a prompt near
// the view shows its references on its chips, so those are read at least small wherever they are on the board.
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { Board } from '../src/board.tsx'
import { EMPTY, type Canvas, type Frame } from '../src/shared.ts'

const frame = (id: string, x: number): Frame => ({
  id, letter: id.at(-1)!.toUpperCase(), label: id, url: `http://localhost/${id}`, viewport: { width: 1000, height: 1000 }, scheme: 'light',
  pos: { x, y: 0, w: 1000 }, snapshot: `${id}.png`,
})

let root: Root | undefined
let host: HTMLElement | undefined
const room = { clientWidth: 1000, clientHeight: 800 }
const kept = Object.fromEntries(Object.keys(room).map((k) => [k, Object.getOwnPropertyDescriptor(HTMLElement.prototype, k)]))
beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as never
  for (const [k, v] of Object.entries(room)) Object.defineProperty(HTMLElement.prototype, k, { configurable: true, get: () => v })
})
afterEach(() => {
  act(() => root?.unmount())
  host?.remove()
  root = host = undefined
  for (const [k, d] of Object.entries(kept)) if (d) Object.defineProperty(HTMLElement.prototype, k, d)
})

it("reads a prompt's references at least small while the prompt is near the view, wherever they are", async () => {
  const canvas: Canvas = {
    ...EMPTY, title: 't', rounds: [
      { id: 'r1', n: 1, kind: 'Directions', at: 0, cards: [], frames: [frame('r1a', 0), frame('r1b', 90_000), frame('r1c', 95_000)] },
      {
        id: 'r2', n: 2, kind: 'Images', at: 1, cards: [], frames: [],
        prompt: { id: 'r2-p', text: 'Sketch', inputs: ['r1b'], n: 1, size: { width: 1024, height: 1024 }, quality: 'low', pos: { x: 2000, y: 0, w: 0 } },
      },
    ],
  }
  const told: Map<string, number>[] = []
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
  act(() => root!.render(createElement(Board, {
    canvas, view: { x: 0, y: 0, z: 0.1 }, srcOf: () => undefined, onSizes: (s: Map<string, number>) => { told.push(s) },
    onPlace: async () => true, onMark: () => undefined, onEditMark() {}, onUnmark() {},
    markdown: (text: string) => createElement('div', null, text),
  })))
  await act(async () => { await new Promise((r) => setTimeout(r, 200)) })
  const sizes = told.at(-1)!
  expect(sizes.get('r1a')).toBeGreaterThan(1)
  // Far off the board: r1c isn't read; r1b is, small, for the prompt's chip.
  expect(sizes.get('r1c')).toBe(0)
  expect(sizes.get('r1b')).toBe(1)
})
