// @vitest-environment happy-dom
// The Studio pane's view of a canvas the agent filled: loaded mid-thread (`load_extension`), with the pane open before
// it, the brief, the round's card and its frames are drawn fitted into the board; a kept view that shows none of them
// is fitted again, one that shows some is kept; a picture that can't be read says so on its frame. And the stylesheet
// whole: a rule the browser can't read (the board's own was, once) leaves the board with no height, and nothing in view.
import { readFileSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { png } from '@superego/daemon/image-fixtures'
import { callTool, mountUi, say, testDaemon, type TestDaemon, type TestWindow, type Turn } from '@superego/sdk/testing'
import { studioExtension } from '../src/daemon.ts'
import { CANVAS, type Canvas } from '../src/shared.ts'
import ui from '../src/ui.tsx'

const PNG = Buffer.from(png(64, 48)).toString('base64')
const base = 'http://127.0.0.1:8765'
/** The board's size: happy-dom lays nothing out, so the board's box is given one. */
const BOARD = { w: 1200, h: 800 }

let daemon: TestDaemon | undefined
let window: TestWindow | undefined
const sized: (readonly [string, PropertyDescriptor | undefined])[] = []
beforeEach(() => {
  for (const [prop, size] of [['clientWidth', BOARD.w], ['clientHeight', BOARD.h]] as const) {
    sized.push([prop, Object.getOwnPropertyDescriptor(HTMLElement.prototype, prop)])
    const was = Object.getOwnPropertyDescriptor(HTMLElement.prototype, prop)
    Object.defineProperty(HTMLElement.prototype, prop, {
      configurable: true,
      get(this: HTMLElement) { return this.classList.contains('sc') ? size : was?.get?.call(this) ?? 0 },
    })
  }
})
afterEach(async () => {
  for (const [prop, was] of sized.splice(0)) if (was) Object.defineProperty(HTMLElement.prototype, prop, was)
  await window?.unmount()
  await daemon?.close()
  window = daemon = undefined
  localStorage.clear()
})

const ROUND = callTool('studio_add', {
  title: 'superego-heroes',
  brief: { ask: 'Hero copy directions: direct, slightly absurd.', read: '**My read:** drop the generic SaaS headlines.' },
  round: { kind: 'Hero copy directions', card: '**Round 1: five directions**\n\n**Questions**\n\n- Which voice is yours?' },
  frames: ['seventeen', 'normal', 'zoom', 'letter', 'six'].map((v, i) => ({ url: `${base}/${i + 1}-${v}.html`, label: v, width: 1280, height: 960 })),
})

/** A daemon whose threads load Studio once asked (`onRequest`), as the app's do, else from their start. */
async function filled(model: Turn[], onRequest = false) {
  daemon = await testDaemon({
    onRequest,
    extensions: [studioExtension()],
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
    const right = left + parseFloat(s.width) * z
    return { key: el.dataset.scItem!, z, inView: left >= 0 && top >= 0 && right <= BOARD.w && top < BOARD.h }
  })
}
const allInView = () => drawn().every((i) => i.inView)

it('draws the round the agent put on it after loading Studio mid-thread, fitted into a pane open before', async () => {
  const { daemon, thread } = await filled([callTool('load_extension', { name: 'studio' }), ROUND, say('Five directions.')], true)
  // Not loaded yet: the pane, opened by hand, draws the empty canvas.
  await daemon.dispatch('pane.open', { thread: thread.id, kind: 'studio' })
  window = await mountUi({ window: true, extensions: [ui], machines: [daemon], select: { thread: thread.id } })
  const page = window.window!
  await window.until(() => page.text().includes('Describe an image below to start'), 'the empty canvas')

  await daemon.send(thread, 'Try five hero directions on the Studio canvas.')
  const calls = await daemon.toolCalls(thread)
  expect(calls.map((c) => [c.name, c.result?.isError])).toEqual([['load_extension', false], ['studio_add', false]])
  await window.until(() => document.querySelectorAll('.sc-frame img').length === 5, 'the five pictures')
  for (const words of ['superego-heroes', 'Brief', 'Hero copy directions: direct, slightly absurd.', 'Round 1', 'Which voice is yours?']) {
    expect(page.text()).toContain(words)
  }
  expect(drawn().map((i) => i.key)).toEqual(['a:brief', 'c:brief-1', 'c:r1-1', 'f:r1a', 'f:r1b', 'f:r1c', 'f:r1d', 'f:r1e'])
  await window.until(allInView, 'everything in view')
})

it('fits a canvas opened on a kept view that shows none of it, and keeps one that shows some', async () => {
  const { daemon, thread } = await filled([ROUND, say('Five directions.')])
  await daemon.send(thread, 'Try five hero directions.')
  const canvas = await daemon.watch<Canvas>(CANVAS, { scope: thread.id })
  await canvas.until((c) => c.rounds[1]?.frames.every((f) => f.snapshot) ?? false)

  /** The pane opened again on a kept view (the window's storage is its own from its mount on). */
  const open = async (view: { x: number; y: number; z: number }) => {
    const pane = (await daemon.info(thread)).panes!.find((p) => p.kind === 'studio')!
    await daemon.dispatch('pane.close', { thread: thread.id, pane: pane.id })
    await window?.unmount()
    window = await mountUi({ window: true, extensions: [ui], machines: [daemon], select: { thread: thread.id } })
    localStorage.setItem(`superego.studio.view.v3.${thread.id}`, JSON.stringify(view))
    await daemon.dispatch('pane.open', { thread: thread.id, kind: 'studio' })
    await window.until(() => document.querySelectorAll('.sc-frame img').length === 5, 'the pictures')
  }

  // Kept from a fit into a board with no height: everything above it, at the least zoom.
  await open({ z: 0.04, x: 589, y: -51 })
  await window!.until(allInView, 'fitted into view')
  expect(drawn()[0]!.z).toBeGreaterThan(0.2)

  // A view of the user's that shows some of it stays as they left it.
  await open({ z: 1, x: -300, y: 0 })
  expect(document.querySelector<HTMLElement>('.sc__world')!.style.transform).toBe('translate(-300px, 0px) scale(1)')
})

it('says on a frame that its picture could not be read', async () => {
  const { daemon, thread } = await filled([ROUND, say('Five directions.')])
  await daemon.send(thread, 'Try five hero directions.')
  const canvas = await daemon.watch<Canvas>(CANVAS, { scope: thread.id })
  const done = await canvas.until((c) => c.rounds[1]?.frames.every((f) => f.snapshot) ?? false)
  await rm(join(daemon.dataDir, 'extensions', 'studio', 'snapshots', thread.id, done.rounds[1]!.frames[2]!.snapshot!))

  window = await mountUi({ window: true, extensions: [ui], machines: [daemon], select: { thread: thread.id } })
  await window.until(() => document.querySelectorAll('.sc-frame img').length === 4, 'the pictures there are')
  await window.until(() => Boolean(document.querySelector('[data-sc-item="f:r1c"] [role="alert"]')), 'r1c saying why')
  expect(document.querySelector('[data-sc-item="f:r1c"]')!.textContent).toBe("Couldn't load its picture: r1c's picture is gone: capture or make it again.")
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
