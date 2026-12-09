// @vitest-environment happy-dom
// "Generate more…" and a prompt's card, on the board: the bar makes pages or images as the user last switched it on
// this canvas, else as its frames suggest (images where the selection, or most of the canvas, is images); several
// images are variants (the prompt fanned out) or alternatives (as written), asked for from the bar and kept on a prompt;
// and each offers only what its image model takes: its shapes, its qualities, as many references as it takes.
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { Board, type BoardProps, type GenerateMode, type PromptAsk } from '../src/board.tsx'
import type { PromptChange } from '../src/model.ts'
import { EMPTY, type Canvas, type Frame, type ImageModelEntry, type PromptNode } from '../src/shared.ts'

/** The models set up: GPT Image 2; FLUX (landscape as 4:3, square, no portrait; low or high; up to 2 references); an edit model; one that picks its own shape. */
const entry = (id: string, label: string, caps: ImageModelEntry['caps']): ImageModelEntry => ({ id, label, caps, provider: id.startsWith('openai/') ? 'openai' : 'openrouter', ready: true, listed: true })
const MODELS = [
  entry('openai/gpt-image-2', 'GPT Image 2', { ratios: ['1:1', '3:2', '2:3'], qualities: ['low', 'medium', 'high'], references: { min: 0, max: 16 } }),
  entry('openrouter/black-forest-labs/flux-3-image', 'FLUX 3', { ratios: ['1:1', '4:3', '16:9'], qualities: ['low', 'high'], references: { min: 0, max: 2 } }),
  entry('openrouter/krea/k3-edit', 'K3 Edit', { ratios: [], qualities: [], references: { min: 1, max: 8 } }),
]

const page = (id: string, x: number): Frame => ({
  id, letter: id.at(-1)!.toUpperCase(), label: id, url: `http://localhost/${id}`, viewport: { width: 1000, height: 1000 }, scheme: 'light',
  pos: { x, y: 0, w: 1000 }, snapshot: `${id}.png`,
})
const image = (id: string, x: number): Frame => ({ ...page(id, x), label: '', url: '', kind: 'image', prompt: 'An owl', pos: { x, y: 3000, w: 1000 } })
const canvasOf = (frames: Frame[], prompt?: PromptNode): Canvas => ({
  ...EMPTY, title: 't',
  rounds: [{ id: 'r1', n: 1, kind: 'Mixed', at: 0, cards: [], frames, ...(prompt ? { prompt } : {}) }],
})

let root: Root | undefined
let host: HTMLElement | undefined
let asked: PromptAsk[] = []
let switched: GenerateMode[] = []
let edits: [string, PromptChange][] = []
beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as never
  asked = []
  switched = []
  edits = []
})
afterEach(() => {
  act(() => root?.unmount())
  host?.remove()
  root = host = undefined
})

function mount(canvas: Canvas, props: Partial<BoardProps> = {}) {
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
  act(() => root!.render(createElement(Board, {
    canvas, view: { x: 0, y: 0, z: 0.1 }, srcOf: () => undefined, onPlace: () => {}, onMark: () => undefined, onEditMark() {}, onUnmark() {},
    markdown: (text) => createElement('div', null, text),
    onAsk: () => {}, onPrompt: (ask) => { asked.push(ask) }, onMode: (m) => { switched.push(m) },
    onEditPrompt: (id, change) => { edits.push([id, change]) }, onRunPrompt: () => {}, imageModel: 'openai/gpt-image-2', imageModels: MODELS,
    ...props,
  })))
}

const bar = () => document.querySelector<HTMLElement>('.sc-gen')!
const modeNow = () => [...bar().querySelectorAll('.sc-gen__modes button')].find((b) => b.getAttribute('aria-checked') === 'true')!.textContent
const pills = (el: HTMLElement) => [...el.querySelectorAll('.sc-pill')].map((b) => `${b.getAttribute('aria-label')}: ${b.textContent}`)
/** A pill's menu opened, and one of its options picked. */
async function pick(el: HTMLElement, label: string, option: string) {
  await act(async () => { el.querySelector<HTMLButtonElement>(`.sc-pill[aria-label="${label}"]`)!.click() })
  const item = [...el.querySelectorAll<HTMLButtonElement>('.sc-menu button')].find((b) => b.textContent?.includes(option))
  expect(item, `${label}: ${option}`).toBeTruthy()
  await act(async () => { item!.click() })
}
async function select(key: string) {
  const el = document.querySelector<HTMLElement>(`[data-sc-item="${key}"]`)!
  await act(async () => {
    el.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, clientX: 5, clientY: 5 }))
    el.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0, clientX: 5, clientY: 5 }))
  })
}

it('opens on Images on a canvas of images, Pages on one of pages; the selection says, while the user has not switched', async () => {
  mount(canvasOf([image('r1a', 0), image('r1b', 2000), page('r1c', 4000)]))
  expect(modeNow()).toBe('Images')
  expect(pills(bar())).toEqual(['How many: ×1', 'Shape: Square', 'Model: GPT Image 2', 'Quality: Draft'])
  // A page selected: pages from it.
  await select('f:r1c')
  expect(modeNow()).toBe('Pages')
  await select('f:r1a')
  expect(modeNow()).toBe('Images')
  act(() => root!.unmount())
  host!.remove()

  mount(canvasOf([page('r1a', 0), page('r1b', 2000), image('r1c', 4000)]))
  expect(modeNow()).toBe('Pages')
  await select('f:r1c')
  expect(modeNow()).toBe('Images')
  expect(switched).toEqual([])
})

it('keeps to the mode the user switched to, and says so to be remembered', async () => {
  // Remembered as Pages for this canvas: Pages, images or not.
  mount(canvasOf([image('r1a', 0)]), { mode: 'pages' })
  expect(modeNow()).toBe('Pages')
  await act(async () => { [...bar().querySelectorAll<HTMLButtonElement>('.sc-gen__modes button')].find((b) => b.textContent === 'Images')!.click() })
  expect(modeNow()).toBe('Images')
  expect(switched).toEqual(['images'])
  // Switched by hand, the selection doesn't move it.
  act(() => root!.unmount())
  host!.remove()
  mount(canvasOf([image('r1a', 0), page('r1b', 2000)]))
  await act(async () => { [...bar().querySelectorAll<HTMLButtonElement>('.sc-gen__modes button')].find((b) => b.textContent === 'Images')!.click() })
  await select('f:r1b')
  expect(modeNow()).toBe('Images')
})

it('asks for several images as variants or alternatives from the bar', async () => {
  mount(canvasOf([image('r1a', 0)]))
  expect(pills(bar()).some((p) => p.startsWith('Several images'))).toBe(false)
  await pick(bar(), 'How many', '3 images')
  expect(pills(bar())).toContain('Several images: Variants')
  const type = async (words: string) => {
    const field = bar().querySelector<HTMLTextAreaElement>('textarea')!
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, words)
      field.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await act(async () => { field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })) })
  }
  await type('An owl')
  expect(asked.at(-1)!.options).toMatchObject({ n: 3, mode: 'variants' })
  await pick(bar(), 'Several images', 'Alternatives')
  await type('An owl')
  expect(asked.at(-1)).toMatchObject({ prompt: 'An owl', options: { n: 3, mode: 'alternatives' } })
  // One image: no mode to say.
  await pick(bar(), 'How many', '1 image')
  await type('An owl')
  expect(asked.at(-1)!.options.mode).toBeUndefined()
})

it("shows a prompt's mode beside its count when it makes several, and changes it", async () => {
  const prompt: PromptNode = { id: 'r1-p', text: 'An owl', inputs: [], n: 2, size: { width: 1024, height: 1024 }, quality: 'low', pos: { x: 0, y: 6000, w: 750 } }
  mount(canvasOf([image('r1a', 0)], prompt))
  const card = () => document.querySelector<HTMLElement>('[data-sc-item="p:r1-p"]')!
  expect(pills(card()).slice(0, 2)).toEqual(['How many: ×2', 'Several images: Variants'])
  await pick(card(), 'Several images', 'Alternatives')
  expect(edits).toEqual([['r1-p', { mode: 'alternatives' }]])
  act(() => root!.unmount())
  host!.remove()
  mount(canvasOf([image('r1a', 0)], { ...prompt, mode: 'alternatives' }))
  expect(pills(card())).toContain('Several images: Alternatives')
  act(() => root!.unmount())
  host!.remove()
  mount(canvasOf([image('r1a', 0)], { ...prompt, n: 1 }))
  expect(pills(card()).some((p) => p.startsWith('Several images'))).toBe(false)
})

it("offers only what the model takes; picking another, a shape and quality it has; refuses references it can't take", async () => {
  mount(canvasOf([image('r1a', 0), image('r1b', 2000)]))
  const options = async (label: string) => {
    await act(async () => { bar().querySelector<HTMLButtonElement>(`.sc-pill[aria-label="${label}"]`)!.click() })
    const all = [...bar().querySelectorAll('.sc-menu button span:not(.sc-menu__check)')].map((s) => s.textContent)
    await act(async () => { bar().querySelector<HTMLButtonElement>(`.sc-pill[aria-label="${label}"]`)!.click() })
    return all
  }
  expect(await options('Shape')).toEqual(['Square', 'Landscape', 'Portrait'])
  await pick(bar(), 'Shape', 'Portrait')
  await pick(bar(), 'Quality', 'Good')
  // FLUX: no portrait (square then), low or high (its best, for Good).
  await pick(bar(), 'Model', 'FLUX 3')
  expect(pills(bar())).toEqual(['How many: ×1', 'Shape: Square', 'Model: FLUX 3', 'Quality: Best'])
  expect(await options('Shape')).toEqual(['Square', 'Landscape'])
  expect(await options('Quality')).toEqual(['Draft', 'Best'])
  // An edit model with nothing selected: it says what it needs, and won't send; nor shape nor quality to pick.
  await pick(bar(), 'Model', 'K3 Edit')
  expect(pills(bar())).toEqual(['How many: ×1', 'Model: K3 Edit'])
  expect(bar().textContent).toContain('Its own shape')
  expect(bar().textContent).toContain('No quality setting')
  expect(bar().querySelector('.sc-gen__note')!.textContent).toBe('K3 Edit edits a picture: select one to make it from.')
  expect(bar().querySelector<HTMLButtonElement>('.sc-send')!.disabled).toBe(true)
})

it("says on a prompt's card what its model can't take, and won't run it", async () => {
  const prompt: PromptNode = {
    id: 'r1-p', text: 'An owl', inputs: ['r1a', 'r1b', 'r1c'], n: 1, size: { width: 1024, height: 1536 }, quality: 'medium', pos: { x: 0, y: 6000, w: 750 },
    model: 'openrouter/black-forest-labs/flux-3-image',
  }
  mount(canvasOf([image('r1a', 0), image('r1b', 2000), image('r1c', 4000)], prompt))
  const card = () => document.querySelector<HTMLElement>('[data-sc-item="p:r1-p"]')!
  expect(card().textContent).toContain('FLUX 3 takes at most 2 reference images: take 1 out.')
  expect([...card().querySelectorAll<HTMLButtonElement>('.sc-btn.is-primary')].map((b) => [b.textContent, b.disabled])).toEqual([['Run', true]])
  // Picked back to GPT Image 2: its shape and quality as they were (it has both).
  await pick(card(), 'Model', 'GPT Image 2')
  expect(edits).toEqual([['r1-p', { model: 'openai/gpt-image-2' }]])
  // Picked FLUX from GPT Image 2's portrait and medium: a shape and quality FLUX has.
  act(() => root!.unmount())
  host!.remove()
  mount(canvasOf([image('r1a', 0)], { ...prompt, inputs: ['r1a'], model: 'openai/gpt-image-2' }))
  await pick(card(), 'Model', 'FLUX 3')
  expect(edits.at(-1)).toEqual(['r1-p', { model: 'openrouter/black-forest-labs/flux-3-image', size: { width: 1024, height: 1024 }, quality: 'high' }])
})
