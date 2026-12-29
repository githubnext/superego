// @vitest-environment happy-dom
// The Canvas pane's view of a canvas the agent filled: loaded mid-thread (`load_extension`), with the pane open before
// it, the brief, the round's card and its frames are drawn fitted into the board; a kept view that shows none of them
// is fitted again, one that shows some is kept; a picture that can't be read says so on its frame. And the stylesheet
// whole: a rule the browser can't read (the board's own was, once) leaves the board with no height, and nothing in view.
import { readFileSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { png } from '@superegotools/daemon/image-fixtures'
import { callTool, mountUi, say, testDaemon, type TestDaemon, type TestWindow, type Turn } from '@superegotools/sdk/testing'
import { canvasExtension } from '../src/daemon.ts'
import { CANVAS, type Canvas } from '../src/shared.ts'
import ui from '../src/ui.tsx'

const PNG = Buffer.from(png(64, 48)).toString('base64')
const base = 'http://127.0.0.1:8765'
/** The board's size: happy-dom lays nothing out, so the board's box is given one. */
const BOARD = { w: 1200, h: 800 }

/** The board's width now: narrowed to see a note read over the board rather than beside it. */
let boardW = BOARD.w
let daemon: TestDaemon | undefined
let window: TestWindow | undefined
const sized: (readonly [string, PropertyDescriptor | undefined])[] = []
beforeEach(() => {
  // No image provider from this machine's environment.
  for (const name of ['OPENAI_API_KEY', 'GEMINI_API_KEY', 'OPENROUTER_API_KEY', 'REPLICATE_API_TOKEN']) vi.stubEnv(name, '')
  for (const [prop, size] of [['clientWidth', BOARD.w], ['clientHeight', BOARD.h]] as const) {
    sized.push([prop, Object.getOwnPropertyDescriptor(HTMLElement.prototype, prop)])
    const was = Object.getOwnPropertyDescriptor(HTMLElement.prototype, prop)
    Object.defineProperty(HTMLElement.prototype, prop, {
      configurable: true,
      get(this: HTMLElement) { return this.classList.contains('sc') ? (prop === 'clientWidth' ? boardW : size) : was?.get?.call(this) ?? 0 },
    })
  }
})
afterEach(async () => {
  vi.unstubAllEnvs()
  for (const [prop, was] of sized.splice(0)) if (was) Object.defineProperty(HTMLElement.prototype, prop, was)
  await window?.unmount()
  await daemon?.close()
  window = daemon = undefined
  localStorage.clear()
  boardW = BOARD.w
})

const ROUND = callTool('canvas_add', {
  title: 'superego-heroes',
  brief: { ask: 'Hero copy directions: direct, slightly absurd.', read: '**My read:** drop the generic SaaS headlines.' },
  round: { kind: 'Hero copy directions', card: '**Round 1: five directions**\n\n**Questions**\n\n- Which voice is yours?' },
  frames: ['seventeen', 'normal', 'zoom', 'letter', 'six'].map((v, i) => ({ url: `${base}/${i + 1}-${v}.html`, label: v, width: 1280, height: 960 })),
})

/** A daemon whose threads load Canvas once asked (`onRequest`), as the app's do, else from their start. */
async function filled(model: Turn[], onRequest = false) {
  daemon = await testDaemon({
    onRequest,
    extensions: [canvasExtension()],
    pages: { capture: (_thread, { url, width, height }) => ({ data: PNG, mimeType: 'image/png', width, height, url }) },
    model,
  })
  const thread = await daemon.thread()
  return { daemon, thread }
}

/** Each card's and frame's box on the board's screen, from the world's transform and its place in the world. */
function drawn() {
  const world = document.querySelector<HTMLElement>('.sc__world')!.style.transform
  const [, x, y, z] = /translate\((-?[\d.]+)px, (-?[\d.]+)px\) scale\(([\d.]+)\)/.exec(world)!.map(Number) as [number, number, number, number]
  return [...document.querySelectorAll<HTMLElement>('[data-sc-item]')].map((el) => {
    const s = el.style
    const left = parseFloat(s.left) * z + x, top = parseFloat(s.top) * z + y
    // The board's own things are drawn scaled (their transform's scale), frames at their width.
    const scale = Number(/scale\(([\d.]+)\)/.exec(s.transform)?.[1] ?? 1)
    const right = left + parseFloat(s.width) * scale * z
    return { key: el.dataset.scItem!, z, inView: left >= 0 && top >= 0 && right <= BOARD.w && top < BOARD.h }
  })
}
const allInView = () => drawn().every((i) => i.inView)

it('draws the round the agent put on it after loading Canvas mid-thread, fitted into a pane open before', async () => {
  const { daemon, thread } = await filled([callTool('load_extension', { name: 'canvas' }), ROUND, say('Five directions.')], true)
  // Not loaded yet: the pane, opened by hand, draws the empty canvas.
  await daemon.dispatch('pane.open', { thread: thread.id, kind: 'canvas' })
  window = await mountUi({ window: true, extensions: [ui], machines: [daemon], select: { thread: thread.id } })
  const page = window.window!
  await window.until(() => page.text().includes('Describe what to make below'), 'the empty canvas')

  await daemon.send(thread, 'Try five hero directions on the canvas.')
  type Entry = { kind: string; model?: { sections?: Record<string, string> }[] }
  const entries: Entry[] = JSON.parse(await daemon.transcript(thread.id))
  const [first, ...changes] = entries.filter((e) => e.kind === 'pi.system').map((e) => e.model?.[0]?.sections)
  expect(first?.extensions_to_load).toContain('A canvas beside the thread')
  expect(first?.canvas).toBeUndefined()
  expect(changes.find((s) => s?.canvas)?.canvas).toContain('[r11a](canvas:r11a)')
  const calls = await daemon.toolCalls(thread)
  expect(calls.map((c) => [c.name, c.result?.isError])).toEqual([['load_extension', false], ['canvas_add', false]])
  await window.until(() => document.querySelectorAll('.sc-frame img').length === 5, 'the five pictures')
  for (const words of ['superego-heroes', 'Brief', 'Hero copy directions: direct, slightly absurd.', 'Round 1', 'Which voice is yours?']) {
    expect(page.text()).toContain(words)
  }
  expect(drawn().map((i) => i.key)).toEqual(['a:brief', 'c:brief-1', 'c:r1-1', 'f:r1a', 'f:r1b', 'f:r1c', 'f:r1d', 'f:r1e'])
  await window.until(allInView, 'everything in view')
})

it('follows frame links into a closed canvas and refits on every click without changing the canvas', async () => {
  const { daemon, thread } = await filled([ROUND, say('Compare [the last](canvas:r1e) with [r1a](canvas:r1a), not [gone](canvas:r9a) or r1b.')])
  await daemon.send(thread, 'Compare them.')
  const canvas = await daemon.watch<Canvas>(CANVAS, { scope: thread.id })
  await canvas.until((c) => c.rounds[1]?.frames.every((f) => f.snapshot) ?? false)
  const pane = (await daemon.info(thread)).panes!.find((p) => p.kind === 'canvas')!
  await daemon.dispatch('pane.close', { thread: thread.id, pane: pane.id })
  window = await mountUi({ window: true, extensions: [ui], machines: [daemon], select: { thread: thread.id } })
  const before = canvas.value
  const link = (id: string) => document.querySelector<HTMLAnchorElement>(`a[href="canvas:${id}"]`)
  await window.until(() => !!link('r1e'), 'the links')
  expect(link('r1e')!.textContent).toBe('the last')
  expect(link('r1b')).toBeNull()
  expect(document.querySelector('.sc')).toBeNull()
  const preview = () => document.querySelector('.superego-hover-card img[alt="r1e"]')
  expect(preview()).toBeNull()
  link('r1e')!.focus()
  await window.until(() => !!preview(), 'keyboard preview')
  link('r1e')!.blur()
  const showing = (id: string) => !!document.querySelector('.sc__world') && drawn().filter((i) => i.inView && i.key.startsWith('f:')).map((i) => i.key).join() === `f:${id}`
  link('r1e')!.click()
  await window.until(() => showing('r1e'), 'last frame')
  link('r1a')!.click()
  await window.until(() => showing('r1a'), 'first frame')
  document.querySelector<HTMLButtonElement>('.sc__pct')!.click()
  await window.until(allInView, 'overview')
  link('r1a')!.click()
  await window.until(() => showing('r1a'), 'same link again')
  link('r9a')!.click()
  await window.until(() => window!.window!.text().includes('No frame r9a'), 'missing frame')
  expect(showing('r1a')).toBe(true)
  await daemon.dispatch('pane.open', { thread: thread.id, kind: 'canvas', params: {} })
  expect(canvas.value).toEqual(before)
  expect((await daemon.info(thread)).panes!.filter((p) => p.kind === 'canvas')).toHaveLength(1)
})

it('fits a canvas opened on a kept view that shows none of it, and keeps one that shows some', async () => {
  const { daemon, thread } = await filled([ROUND, say('Five directions.')])
  await daemon.send(thread, 'Try five hero directions.')
  const canvas = await daemon.watch<Canvas>(CANVAS, { scope: thread.id })
  await canvas.until((c) => c.rounds[1]?.frames.every((f) => f.snapshot) ?? false)

  /** The pane opened again on a kept view (the window's storage is its own from its mount on). */
  const open = async (view: { x: number; y: number; z: number }, key = `superego.canvas.view.v4.local.${thread.id}`) => {
    const pane = (await daemon.info(thread)).panes!.find((p) => p.kind === 'canvas')!
    await daemon.dispatch('pane.close', { thread: thread.id, pane: pane.id })
    await window?.unmount()
    window = await mountUi({ window: true, extensions: [ui], machines: [daemon], select: { thread: thread.id } })
    localStorage.setItem(key, JSON.stringify(view))
    await daemon.dispatch('pane.open', { thread: thread.id, kind: 'canvas' })
    await window.until(() => document.querySelectorAll('.sc-frame img').length === 5, 'the pictures')
  }

  // Kept from a fit into a board with no height: everything above it, at the least zoom. Kept as views were before
  // they were kept by machine (`canvas.view.v4.<thread>`): read, and once fitted, kept by machine, the old key gone.
  await open({ z: 0.02, x: 589, y: -51 }, `superego.canvas.view.v4.${thread.id}`)
  await window!.until(allInView, 'fitted into view')
  expect(drawn()[0]!.z).toBeGreaterThan(0.05)
  await window!.until(() => localStorage.getItem(`superego.canvas.view.v4.${thread.id}`) === null, 'the old key dropped')
  expect(JSON.parse(localStorage.getItem(`superego.canvas.view.v4.local.${thread.id}`)!).z).toBeGreaterThan(0.05)

  // A view of the user's that shows some of it stays as they left it.
  await open({ z: 1, x: -300, y: 0 })
  expect(document.querySelector<HTMLElement>('.sc__world')!.style.transform).toBe('translate(-300px, 0px) scale(1)')
})

it('says on a frame that its picture could not be read', async () => {
  const { daemon, thread } = await filled([ROUND, say('Five directions.')])
  await daemon.send(thread, 'Try five hero directions.')
  const canvas = await daemon.watch<Canvas>(CANVAS, { scope: thread.id })
  const done = await canvas.until((c) => c.rounds[1]?.frames.every((f) => f.snapshot) ?? false)
  await rm(join(daemon.dataDir, 'extensions', 'canvas', 'snapshots', thread.id, done.rounds[1]!.frames[2]!.snapshot!))

  window = await mountUi({ window: true, extensions: [ui], machines: [daemon], select: { thread: thread.id } })
  await window.until(() => document.querySelectorAll('.sc-frame img').length === 4, 'the pictures there are')
  await window.until(() => Boolean(document.querySelector('[data-sc-item="f:r1c"] [role="alert"]')), 'r1c saying why')
  expect(document.querySelector('[data-sc-item="f:r1c"]')!.textContent).toBe("Couldn't load its picture: r1c's picture is gone: capture, make or add it again.")
})

it('says Images need a key and a model, without one; takes the tools\' keys back on the board; keeps lines as wide on the screen at any zoom', async () => {
  const { daemon, thread } = await filled([ROUND, say('Five directions.')])
  await daemon.send(thread, 'Try five hero directions.')
  window = await mountUi({ window: true, extensions: [ui], machines: [daemon], select: { thread: thread.id } })
  await window.until(() => document.querySelectorAll('.sc-frame img').length === 5, 'the pictures')
  const send = () => document.querySelector<HTMLButtonElement>('.sc-gen .composer__send')!
  ;[...document.querySelectorAll<HTMLButtonElement>('.sc-gen__modes button')].find((b) => b.textContent === 'Images')!.click()
  await window.until(() => Boolean(document.querySelector('.sc-gen__note')), 'why not')
  expect(document.querySelector('.sc-gen__note')!.textContent).toBe('No image models are set up: add an OpenAI, Google or OpenRouter key in Settings → Models & Providers, then pick models in Settings → Models & Providers → Image models.')
  await window.type('.sc-prompt textarea', 'A cat')
  expect(send().disabled).toBe(true)
  // Pages need no key.
  ;[...document.querySelectorAll<HTMLButtonElement>('.sc-gen__modes button')].find((b) => b.textContent === 'Pages')!.click()
  await window.until(() => !document.querySelector('.sc-gen__note') && !send().disabled, 'pages')

  // Escape leaves the prompt for the board, where the tools' keys work: each button shows its key.
  const tools = () => [...document.querySelectorAll<HTMLButtonElement>('.sc__tools button')]
  expect(tools().map((b) => b.querySelector('.sc__key')!.textContent)).toEqual(['V', 'H', 'C', 'O', 'P'])
  const field = document.querySelector<HTMLTextAreaElement>('.sc-prompt textarea')!
  field.focus()
  field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
  await window.until(() => document.activeElement === document.querySelector('.sc'), 'the board focused')
  document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'p', bubbles: true }))
  await window.until(() => tools().find((b) => b.getAttribute('aria-pressed') === 'true')?.getAttribute('aria-label') === 'Pen', 'the pen')
  document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'o', bubbles: true }))
  await window.until(() => tools().find((b) => b.getAttribute('aria-pressed') === 'true')?.getAttribute('aria-label') === 'Circle', 'the circle')

  // Only .sc__edges and .sc__ink carry --sc-z (never .sc__world), so zooming updates line widths without a style cascade across frames and notes.
  const world = document.querySelector<HTMLElement>('.sc__world')!
  expect(world.style.getPropertyValue('--sc-z')).toBe('')
  expect(Number(document.querySelector<SVGSVGElement>('.sc__edges')!.style.getPropertyValue('--sc-z'))).toBe(drawn()[0]!.z)
  expect(Number(document.querySelector<SVGSVGElement>('.sc__ink')!.style.getPropertyValue('--sc-z'))).toBe(drawn()[0]!.z)
})

it('draws the agent\'s cards as notes, read in full in a drawer beside the board, or over it when narrow', async () => {
  const long = ['**My read:** the merge keeps A\'s first line.', '', '| Frame | Headline | Subline | Length | Tone | Call to action |', '| --- | --- | --- | --- | --- | --- |',
    '| r1a | Seventeen terminals | Run agents side by side | 31 words | deadpan | Download |', '', ...Array.from({ length: 30 }, (_, i) => `Detail ${i + 1}.\n`), '',
    '**Questions**', '', '- A or B?', '- Too cute?'].join('\n')
  const { daemon, thread } = await filled([callTool('canvas_add', { brief: { ask: 'Heroes' }, round: { kind: 'Merge', card: long }, frames: [{ url: `${base}/1.html`, label: 'One' }] }), say('There.')])
  await daemon.send(thread, 'Go.')
  window = await mountUi({ window: true, extensions: [ui], machines: [daemon], select: { thread: thread.id } })
  await window.until(() => document.querySelectorAll('.sc-frame img').length === 1, 'the picture')
  const note = document.querySelector<HTMLElement>('[data-sc-item="c:r1-1"]')!
  expect(note.classList.contains('sc-note')).toBe(true)
  // Not text to select on the board: a drag there moves it or pans.
  expect(note.closest('.superego-selectable')).toBeNull()
  // happy-dom lays nothing out: the note's facts are read from its Markdown.
  const { noteFacts } = await import('../src/board-pieces.tsx')
  expect(noteFacts(long)).toEqual({ table: true, questions: 2 })

  // Pressed and let go: read in the drawer, whole and selectable; Escape closes it.
  note.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, clientX: 5, clientY: 5 }))
  await window.until(() => Boolean(document.querySelector('.sc-sel')), 'pressed')
  note.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0, clientX: 5, clientY: 5 }))
  await window.until(() => Boolean(document.querySelector('.sc-reader.is-drawer')), 'the drawer')
  const reader = document.querySelector<HTMLElement>('.sc-reader')!
  expect(reader.querySelector('.sc-reader__bar')!.textContent).toContain('Round 1')
  expect(reader.querySelector('.superego-selectable')!.textContent).toContain('Detail 30.')
  expect(reader.querySelector('table')).toBeTruthy()
  expect([...reader.querySelectorAll('.sc-reader__frames .sc-chip')].map((c) => c.textContent)).toEqual(['r1a'])
  expect(note.classList.contains('is-open')).toBe(true)

  // Words picked in it: Comment, and what's said becomes a pin on the note, listed under it.
  const words = [...reader.querySelectorAll('.sc-reader__text p')].find((p) => p.textContent === 'Detail 7.')!
  const range = document.createRange()
  range.selectNodeContents(words)
  getSelection()!.removeAllRanges()
  getSelection()!.addRange(range)
  reader.querySelector('.sc-reader__text')!.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }))
  await window.until(() => Boolean(reader.querySelector('.sc-reader__comment')), 'Comment')
  ;(reader.querySelector('.sc-reader__comment') as HTMLButtonElement).click()
  await window.until(() => Boolean(reader.querySelector('.sc-reader__write textarea')), 'the field')
  await window.type('.sc-reader__write textarea', 'Cut this one.')
  reader.querySelector('.sc-reader__write textarea')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
  const canvas = await daemon.watch<Canvas>(CANVAS, { scope: thread.id })
  await canvas.until((c) => c.marks.length === 1)
  expect(canvas.value!.marks[0]).toMatchObject({ on: 'r1-1', quote: 'Detail 7.', text: 'Cut this one.', shape: { kind: 'note', x: 1 }, status: 'pending' })
  await window.until(() => reader.querySelector('.sc-reader__marks')?.textContent?.includes('Cut this one.') ?? false, 'listed under the note')
  await window.until(() => Boolean(document.querySelector('.sc-pin.is-pending')), 'its pin on the board')

  reader.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
  await window.until(() => !document.querySelector('.sc-reader'), 'closed')

  // Narrow, the note is read over the board, with a way back.
  boardW = 640
  await window.unmount()
  window = await mountUi({ window: true, extensions: [ui], machines: [daemon], select: { thread: thread.id } })
  await window.until(() => document.querySelectorAll('.sc-frame img').length === 1, 'the picture again')
  const again = document.querySelector<HTMLElement>('[data-sc-item="c:r1-1"]')!
  again.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, clientX: 5, clientY: 5 }))
  await window.until(() => Boolean(document.querySelector('.sc-sel')), 'pressed again')
  ;(document.querySelector('.sc') as HTMLElement).dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0, clientX: 5, clientY: 5 }))
  await window.until(() => Boolean(document.querySelector('.sc-reader')), 'read again')
  await window.until(() => Boolean(document.querySelector('.sc-reader.is-sheet')), 'over the board')
  ;[...document.querySelectorAll<HTMLButtonElement>('.sc-reader button')].find((b) => b.textContent === '← Board')!.click()
  await window.until(() => !document.querySelector('.sc-reader'), 'back to the board')
})

it('has a stylesheet the browser reads whole', () => {
  const css = readFileSync(join(import.meta.dirname, '../src/styles.css'), 'utf8')
  // A rule per block at the top: one the browser can't read is dropped, and the counts differ.
  let depth = 0, blocks = 0
  for (const c of css.replace(/\/\*[\s\S]*?\*\//g, '')) {
    if (c === '{' && depth++ === 0) blocks++
    if (c === '}') depth--
  }
  const sheet = new CSSStyleSheet()
  sheet.replaceSync(css)
  expect(sheet.cssRules.length).toBe(blocks)
  const board = [...sheet.cssRules].find((r): r is CSSStyleRule => (r as CSSStyleRule).selectorText === '.sc')
  expect(board?.style.height).toBe('100%')
})
