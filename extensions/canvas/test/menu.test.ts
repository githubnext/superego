// @vitest-environment happy-dom
// An item's right-click menu: a page frame's, a generated image's (its prompt, no page's), a note's and the brief's;
// right-clicking selects what's clicked, unless it's one of the frames selected already, whose actions then take them
// all; a right-click starts no marquee or move.
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { Board, type BoardProps, type View } from '../src/board.tsx'
import { EMPTY, type Canvas, type Frame, type Pos } from '../src/shared.ts'

const page = (id: string, x: number): Frame => ({
  id, letter: id.at(-1)!.toUpperCase(), label: id, url: `http://localhost/${id}`, viewport: { width: 1000, height: 1000 }, scheme: 'light',
  pos: { x, y: 0, w: 1000 }, snapshot: `${id}.png`,
})
const image: Frame = {
  id: 'r2a', letter: 'A', label: '', url: '', kind: 'image', prompt: 'As a pencil sketch', inputs: ['r1a'], viewport: { width: 1000, height: 1000 },
  scheme: 'light', pos: { x: 0, y: 2000, w: 1000 }, snapshot: 'r2a.png',
}
const canvas: Canvas = {
  ...EMPTY, title: 't',
  rounds: [
    { id: 'r0', n: 0, kind: 'The ask', at: 0, ask: 'Make the cards lighter.', cards: [], frames: [] },
    { id: 'r1', n: 1, kind: 'Directions', at: 0, cards: [{ id: 'r1-1', text: '**One.**\n\nTwo.', pos: { x: 0, y: 4000, w: 950 } }], frames: [page('r1a', 0), page('r1b', 2000)] },
    { id: 'r2', n: 2, kind: 'Prompt', at: 0, from: ['r1a'], cards: [], frames: [image] },
  ],
}

let root: Root | undefined
let host: HTMLElement | undefined
let did: unknown[][] = []
let placed: Map<string, Pos>[] = []
beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as never
  did = []
  placed = []
})
afterEach(() => {
  act(() => root?.unmount())
  host?.remove()
  root = host = undefined
})

function mount(props: Partial<BoardProps> = {}) {
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
  const log = (name: string) => (...args: unknown[]) => { did.push([name, ...args]) }
  act(() => root!.render(createElement(Board, {
    canvas, view: { x: 0, y: 0, z: 0.1 } satisfies View, srcOf: () => undefined,
    onPlace: (p) => { placed.push(p) }, onMark: () => undefined, onEditMark() {}, onUnmark() {},
    markdown: (text) => createElement('div', null, text),
    onSend: log('send'), onRemove: log('remove'), onCopy: log('copy'), onCopyImage: (f) => did.push(['copyImage', f.id]),
    onSaveImage: (f) => did.push(['saveImage', f.id]), onRecapture: log('recapture'), onOpenUrl: log('open'),
    ...props,
  })))
}

const item = (key: string) => document.querySelector<HTMLElement>(`[data-sc-item="${key}"]`)!
const selected = () => document.querySelectorAll('.sc-sel').length
async function rightClick(key: string) {
  const el = item(key)
  await act(async () => {
    el.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, button: 2, pointerType: 'mouse', clientX: 40, clientY: 40 }))
    el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2, clientX: 40, clientY: 40 }))
  })
}
const entries = () => [...document.querySelectorAll('.sc-context-menu .superego-menu__item .superego-menu__text')].map((e) => e.textContent)
/** The menu's groups, a separator between them. */
const groups = () => [...document.querySelector('.sc-context-menu')!.children].map((e) => e.classList.contains('superego-menu__separator') ? '|' : e.querySelector('.superego-menu__text')?.textContent)
async function choose(label: string) {
  const entry = [...document.querySelectorAll<HTMLElement>('.sc-context-menu .superego-menu__item')].find((e) => e.textContent?.startsWith(label))
  expect(entry, label).toBeTruthy()
  await act(async () => { entry!.click() })
}

it('offers a page frame\'s actions, selects it, and does what\'s picked', async () => {
  mount()
  await rightClick('f:r1a')
  expect(groups()).toEqual([
    'Send to thread', 'Open in Browser', 'Recapture', 'Zoom to fit', '|',
    'Copy reference', 'Copy URL', 'Copy image', 'Save image…', '|', 'Remove',
  ])
  expect(selected()).toBe(1)
  expect(placed).toEqual([])
  expect(document.querySelector('.sc-marquee')).toBeNull()
  // Keys in the menu are its own, though React brings them to the board: ⌫ there removes nothing.
  act(() => { document.querySelector('.sc-context-menu')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Backspace', bubbles: true })) })
  expect(did).toEqual([])

  await choose('Copy reference')
  for (const [label, want] of [
    ['Recapture', ['recapture', 'r1a']], ['Send to thread', ['send', ['r1a']]], ['Open in Browser', ['open', 'http://localhost/r1a']],
    ['Copy URL', ['copy', 'http://localhost/r1a', 'Copied the URL']], ['Copy image', ['copyImage', 'r1a']], ['Save image…', ['saveImage', 'r1a']],
  ] as const) {
    await rightClick('f:r1a')
    await choose(label)
    expect(did.at(-1)).toEqual(want)
  }
  expect(did[0]).toEqual(['copy', 'r1a', 'Copied r1a'])
  await rightClick('f:r1a')
  await choose('Remove')
  expect(did.at(-1)).toEqual(['remove', ['r1a']])
  expect(selected()).toBe(0)
})

it('offers a generated image its prompt, and none of a page\'s', async () => {
  mount()
  await rightClick('f:r2a')
  expect(entries()).toEqual(['Send to thread', 'Zoom to fit', 'Copy reference', 'Copy prompt', 'Copy image', 'Save image…', 'Remove'])
  await choose('Copy prompt')
  expect(did).toEqual([['copy', 'As a pencil sketch', 'Copied the prompt']])
})

it('selects what\'s right-clicked, but keeps a selection it\'s in, its actions taking all of it', async () => {
  mount()
  await rightClick('f:r1b')
  expect(selected()).toBe(1)
  // r1a added to the selection by shift-click: a right-click on either keeps both.
  act(() => {
    item('f:r1a').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, shiftKey: true, pointerType: 'mouse', clientX: 5, clientY: 5 }))
    document.querySelector('.sc')!.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0, pointerType: 'mouse', clientX: 5, clientY: 5 }))
  })
  expect(selected()).toBe(2)
  await rightClick('f:r1b')
  expect(selected()).toBe(2)
  await choose('Copy reference')
  expect(did.at(-1)).toEqual(['copy', 'r1a, r1b', 'Copied r1a, r1b'])
  await rightClick('f:r1a')
  await choose('Send to thread')
  expect(did.at(-1)).toEqual(['send', ['r1a', 'r1b']])
  await rightClick('f:r1a')
  await choose('Remove')
  expect(did.at(-1)).toEqual(['remove', ['r1a', 'r1b']])

  // One not in it: it alone.
  await rightClick('f:r2a')
  expect(selected()).toBe(1)
})

it('offers a note its full read and its Markdown, and the brief its words', async () => {
  mount()
  await rightClick('c:r1-1')
  expect(entries()).toEqual(['Read full note', 'Copy markdown'])
  await choose('Copy markdown')
  expect(did.at(-1)).toEqual(['copy', '**One.**\n\nTwo.', 'Copied the note'])
  await rightClick('c:r1-1')
  await choose('Read full note')
  expect(document.querySelector('.sc-reader')).toBeTruthy()

  await rightClick('a:r0')
  expect(entries()).toEqual(['Copy text'])
  await choose('Copy text')
  expect(did.at(-1)).toEqual(['copy', 'Make the cards lighter.', 'Copied the brief'])
})

it('has no menu off the items, nor items the host doesn\'t do', async () => {
  mount({ onCopy: undefined })
  await rightClick('a:r0')
  expect(document.querySelector('.sc-context-menu')).toBeNull()
})
