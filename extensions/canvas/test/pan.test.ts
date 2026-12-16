// @vitest-environment happy-dom
// Panning and zooming the board moves its world and nothing else: the world is its own layer for good (the stylesheet
// says so), never made one as it moves and dropped as it rests, which drew every frame on it again from nothing, and
// they blinked out as the board was panned; and the frames' pictures are the same elements, with the same pictures, all along.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { Board, type View } from '../src/board.tsx'
import { EMPTY, type Canvas, type Frame } from '../src/shared.ts'

const frame = (id: string, x: number): Frame => ({
  id, letter: id.at(-1)!.toUpperCase(), label: id, url: `http://localhost/${id}`, viewport: { width: 1000, height: 1000 }, scheme: 'light',
  pos: { x, y: 0, w: 1000 }, snapshot: `${id}.png`,
})
const canvas: Canvas = { ...EMPTY, title: 't', rounds: [{ id: 'r1', n: 1, kind: 'Directions', at: 0, cards: [], frames: [frame('r1a', 0), frame('r1b', 2000)] }] }
const START: View = { x: 0, y: 0, z: 0.1 }

let root: Root | undefined
let host: HTMLElement | undefined
beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as never
})
afterEach(() => {
  act(() => root?.unmount())
  host?.remove()
  root = host = undefined
})

it('pans and zooms by the world\'s transform alone, its layer and pictures kept through moving and resting', async () => {
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
  act(() => root!.render(createElement(Board, {
    canvas, view: START, srcOf: (f: Frame) => `blob:pictures/${f.id}`,
    onPlace: async () => true, onMark: () => undefined, onEditMark() {}, onUnmark() {},
    markdown: (text: string) => createElement('div', null, text),
  })))
  const board = document.querySelector<HTMLElement>('.sc')!
  const world = document.querySelector<HTMLElement>('.sc__world')!
  const pictures = [...world.querySelectorAll('img')]
  expect(pictures.map((img) => img.getAttribute('src'))).toEqual(['blob:pictures/r1a', 'blob:pictures/r1b'])

  const edges = world.querySelector<SVGSVGElement>('.sc__edges')!
  const ink = world.querySelector<SVGSVGElement>('.sc__ink')!
  const changed: string[] = []
  const watch = new MutationObserver((records) => {
    for (const r of records) {
      // Pan mutates only the world's transform; zoom also updates --sc-z on .sc__edges and .sc__ink (never on frames, notes or prompts).
      if (r.type === 'attributes' && r.attributeName === 'style' && (r.target === world || r.target === edges || r.target === ink)) continue
      changed.push(r.type === 'attributes' ? `${(r.target as Element).className || (r.target as Element).tagName}[${r.attributeName}]` : `${(r.target as Element).className} children`)
    }
  })
  watch.observe(world, { attributes: true, childList: true, subtree: true })

  const wheel = (init: WheelEventInit) => act(() => { board.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, clientX: 100, clientY: 100, ...init })) })
  for (let i = 0; i < 5; i++) wheel({ deltaX: 12, deltaY: 8 })
  // Resting, past when it once stopped being a layer.
  await act(() => new Promise((done) => setTimeout(done, 300)))
  wheel({ deltaY: -40, ctrlKey: true })
  await act(() => new Promise((done) => setTimeout(done, 300)))
  watch.disconnect()

  expect(world.style.transform).not.toBe('translate(0px, 0px) scale(0.1)')
  expect(changed).toEqual([])
  expect(world.className).toBe('sc__world')
  expect(document.querySelector('.sc__world')).toBe(world)
  expect([...world.querySelectorAll('img')]).toEqual(pictures)
  expect(pictures.map((img) => img.getAttribute('src'))).toEqual(['blob:pictures/r1a', 'blob:pictures/r1b'])

  // Its own layer by its rule alone, whatever it's doing.
  const sheet = new CSSStyleSheet()
  sheet.replaceSync(readFileSync(join(import.meta.dirname, '../src/styles.css'), 'utf8'))
  const rules = [...sheet.cssRules].filter((r): r is CSSStyleRule => (r as CSSStyleRule).selectorText?.includes('.sc__world'))
  expect(rules.find((r) => r.selectorText === '.sc__world')?.style.getPropertyValue('will-change')).toBe('transform')
  expect(rules.filter((r) => r.style.getPropertyValue('will-change')).map((r) => r.selectorText)).toEqual(['.sc__world'])
})

// A line is where it is on the board, whatever the zoom: zoomed in or out, every line's points are the same (and a
// line into a frame's top runs to its edge, the label drawn over it, as tall on the screen at any zoom).
it('draws the lines at the same points on the board at any zoom', () => {
  const at = (f: Frame, x: number, y: number): Frame => ({ ...f, pos: { x, y, w: 1000 } })
  const lined: Canvas = {
    ...EMPTY, title: 't', rounds: [
      { id: 'r1', n: 1, kind: 'Directions', at: 0, cards: [], frames: [at({ ...frame('r1a', 0), pick: 'chosen' }, 0, 0), at(frame('r1b', 0), 1600, 0)] },
      { id: 'r2', n: 2, kind: 'Refine', at: 0, cards: [], frames: [at(frame('r2a', 0), -800, 1800), at(frame('r2b', 0), 2400, 1800)] },
    ],
  }
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
  act(() => root!.render(createElement(Board, {
    canvas: lined, view: START, srcOf: (f: Frame) => `blob:pictures/${f.id}`,
    onPlace: async () => true, onMark: () => undefined, onEditMark() {}, onUnmark() {},
    markdown: (text: string) => createElement('div', null, text),
  })))
  const board = document.querySelector<HTMLElement>('.sc')!
  const lines = () => [...document.querySelectorAll('.sc__edges path')].map((p) => p.getAttribute('d'))
  const zoom = () => document.querySelector<HTMLElement>('.sc__world')!.style.transform
  const drawn = lines()
  expect(drawn.length).toBeGreaterThan(0)
  // Into r2a's top and r2b's: at their edges.
  expect(drawn.join(' ')).toMatch(/L-300,1800$|L-300,1800[MC ]/)
  const zooms = [zoom()]
  for (const deltaY of [-100, -100, 50, 120]) {
    act(() => { board.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, clientX: 300, clientY: 200, deltaY, ctrlKey: true })) })
    zooms.push(zoom())
    expect(lines()).toEqual(drawn)
  }
  expect(new Set(zooms).size).toBe(zooms.length)
})
