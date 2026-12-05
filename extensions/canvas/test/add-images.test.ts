// @vitest-environment happy-dom
// Pictures put on the board from outside: files dragged over it show a drop zone (words dragged don't), dropped they go
// where they landed in the world; pasted on the board they go in the middle of the view, but not pasted into a field.
// And the window's reading of them: the kinds and sizes that won't do said by name, the rest measured and in groups.
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { png } from '@superego/daemon/image-fixtures'
import { Board, type BoardProps, type View } from '../src/board.tsx'
import { batches, readImages, type ReadImage } from '../src/files.ts'
import { EMPTY, MAX_ADDED, MAX_ADDED_BYTES, type Canvas } from '../src/shared.ts'

const canvas: Canvas = {
  ...EMPTY, title: 't',
  rounds: [{ id: 'r1', n: 1, kind: 'Directions', at: 0, cards: [], frames: [{ id: 'r1a', letter: 'A', label: 'a', url: 'http://localhost/a', viewport: { width: 1000, height: 1000 }, scheme: 'light', pos: { x: 0, y: 0, w: 1000 } }] }],
}
// At 10%, moved 50 right and 20 down: a screen point (x, y) is the world's ((x - 50) × 10, (y - 20) × 10).
const START: View = { x: 50, y: 20, z: 0.1 }

let root: Root | undefined
let host: HTMLElement | undefined
let added: Parameters<NonNullable<BoardProps['onAddImages']>>[] = []
beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as never
  added = []
})
afterEach(() => {
  act(() => root?.unmount())
  host?.remove()
  root = host = undefined
  vi.unstubAllGlobals()
})

function mount() {
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
  act(() => root!.render(createElement(Board, {
    canvas, view: START, srcOf: () => undefined,
    onPlace() {}, onMark: () => undefined, onEditMark() {}, onUnmark() {}, markdown: (text) => text,
    onAddImages: (...args) => { added.push(args) },
  })))
}

const board = () => document.querySelector<HTMLElement>('.sc')!
const file = (name: string, type = 'image/png', bytes: Uint8Array = png(4, 3)) => new File([new Uint8Array(bytes)], name, { type })

/** A drag event carrying `types` (and `files`, once dropped), at a screen point. */
function dragEvent(type: string, { types = ['Files'], files = [] as File[], x = 0, y = 0 } = {}) {
  const e = new Event(type, { bubbles: true, cancelable: true }) as DragEvent
  Object.defineProperties(e, {
    dataTransfer: { value: { types, files, dropEffect: 'none' } },
    clientX: { value: x }, clientY: { value: y },
  })
  return e
}
function pasteEvent(files: File[]) {
  const e = new Event('paste', { bubbles: true, cancelable: true }) as ClipboardEvent
  Object.defineProperty(e, 'clipboardData', { value: { files, items: [] } })
  return e
}
const fire = (target: EventTarget, e: Event) => { act(() => { target.dispatchEvent(e) }); return e }
const zone = () => document.querySelector('.sc__drop')

it('shows a drop zone while files are over the board, and puts them where they were dropped', () => {
  mount()
  const frame = document.querySelector('[data-sc-item="f:r1a"]')!
  // Words or a link dragged from a page: not the board's.
  expect(fire(board(), dragEvent('dragenter', { types: ['text/plain'] })).defaultPrevented).toBe(false)
  expect(zone()).toBeNull()

  expect(fire(board(), dragEvent('dragenter')).defaultPrevented).toBe(true)
  // Passing over a frame: entered there before it's left the board, so the zone stays.
  fire(frame, dragEvent('dragenter'))
  fire(board(), dragEvent('dragleave'))
  expect(zone()?.textContent).toBe('Drop images to add them')
  expect(fire(frame, dragEvent('dragover')).defaultPrevented).toBe(true)
  fire(frame, dragEvent('dragleave'))
  expect(zone()).toBeNull()

  fire(board(), dragEvent('dragenter'))
  const files = [file('a.png'), file('b.jpg', 'image/jpeg')]
  expect(fire(frame, dragEvent('drop', { files, x: 150, y: 70 })).defaultPrevented).toBe(true)
  expect(zone()).toBeNull()
  expect(added).toEqual([[files, { at: { x: 1000, y: 500 } }, false]])
})

it('takes pictures pasted on the board, in the middle of the view; not those pasted into a field', () => {
  mount()
  // happy-dom lays nothing out: the board is 0×0 at 0, 0, its middle 40 above that for the prompt bar.
  const files = [file('image.png')]
  expect(fire(board(), pasteEvent(files)).defaultPrevented).toBe(true)
  expect(added).toEqual([[files, { centre: { x: -500, y: -600 } }, true]])

  // Words pasted: the board's paste isn't theirs.
  expect(fire(board(), pasteEvent([])).defaultPrevented).toBe(false)
  const field = document.querySelector<HTMLTextAreaElement>('.sc-prompt textarea') ?? board().appendChild(document.createElement('textarea'))
  expect(fire(field, pasteEvent(files)).defaultPrevented).toBe(false)
  expect(added).toHaveLength(1)
})

it("reads the pictures in the window: says which won't do, by name; measures the rest; groups them for the daemon", async () => {
  vi.stubGlobal('createImageBitmap', async (blob: Blob) => {
    if (blob.size < 10) throw new Error('unreadable')
    return { width: 4, height: 3, close() {} }
  })
  const huge = file('huge.png')
  Object.defineProperty(huge, 'size', { value: MAX_ADDED_BYTES + 1 })
  const { images, problems } = await readImages([
    file('ok.png'), file('logo.svg', 'image/svg+xml'), file('broken.png', 'image/png', new Uint8Array([1, 2])), huge,
  ])
  expect(problems).toEqual([
    '“logo.svg” isn\'t a PNG, JPEG, WebP or GIF.',
    '“broken.png” couldn\'t be read as an image.',
    '“huge.png” is 16 MB: images up to 16 MB go on the canvas.',
  ])
  expect(images).toEqual([{ data: Buffer.from(png(4, 3)).toString('base64'), mimeType: 'image/png', width: 4, height: 3, name: 'ok.png' }])

  // Pasted: no name; too many at once: those past the most said.
  const pasted = await readImages(Array.from({ length: MAX_ADDED + 2 }, () => file('image.png')), { pasted: true })
  expect(pasted.images).toHaveLength(MAX_ADDED)
  expect(pasted.images[0]!.name).toBeUndefined()
  expect(pasted.problems).toEqual([`Up to ${MAX_ADDED} images go on at once: 2 more weren't added.`])

  const image = (chars: number): ReadImage => ({ data: 'x'.repeat(chars), mimeType: 'image/png', width: 1, height: 1 })
  expect(batches([image(4), image(4), image(3), image(9), image(1)], 8).map((b) => b.map((i) => i.data.length))).toEqual([[4, 4], [3], [9], [1]])
})
