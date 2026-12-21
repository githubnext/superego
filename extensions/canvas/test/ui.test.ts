// @vitest-environment happy-dom
// The Canvas pane over a real daemon: the canvas the agent made drawn as pictures with labels, the notes pinned on them,
// Send taking a note to go with them and sending it all, and a prompt from the bar making an image from the selection.
import { afterEach, expect, it, vi } from 'vitest'
import { png } from '@superegotools/daemon/image-fixtures'
import { callTool, daemonMachine, mountUi, say, testDaemon, type TestDaemon, type TestWindow } from '@superegotools/sdk/testing'
import { canvasExtension, type GenerateRequest } from '../src/daemon.ts'
import { NO_GOOGLE } from '../src/images.ts'
import { isRunning } from '../src/model.ts'
import { CANVAS, KEY_SETTING, MODELS_SETTING, type Canvas } from '../src/shared.ts'
import ui from '../src/ui.tsx'

const PNG = Buffer.from(png(64, 40)).toString('base64')
const base = 'http://localhost:5173'

let daemon: TestDaemon | undefined
let window: TestWindow | undefined
afterEach(async () => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  await window?.unmount()
  await daemon?.close()
  window = daemon = undefined
})

it('draws the canvas, sends the notes with a note of the user\'s, asks for pages and makes an image from the selection', async () => {
  const asked: Omit<GenerateRequest, 'inputs' | 'auth'>[] = []
  daemon = await testDaemon({
    extensions: [canvasExtension({ generate: async ({ inputs: _, auth: __, ...rest }) => { asked.push(rest); return [Buffer.from(png(30, 30))] } })],
    pages: { capture: (_thread, { url, width, height }) => ({ data: PNG, mimeType: 'image/png', width, height, url }) },
    model: [
      callTool('canvas_add', {
        title: 'deck-proofs',
        brief: { ask: 'The proof cards are heavy.', read: '**My read:** scanning beats reading here.' },
        round: { kind: 'Directions', card: '**Questions**\n\n1. Is the picture the proof?' },
        frames: [{ url: `${base}/deck?v=r1a`, label: 'Dense rows' }, { url: `${base}/deck?v=r1b`, label: 'Picture first' }],
      }),
      say('Two directions.'),
      say('Got the notes.'),
      say('Seen the frame.'),
      say('Three more coming.'),
    ],
  })
  await daemon.dispatch('secrets.set', { key: KEY_SETTING, value: 'sk-test' })
  const thread = await daemon.thread('Lighter proof cards')
  const canvas = await daemon.watch<Canvas>(CANVAS, { scope: thread.id })
  await canvas.until((c) => c.rounds[1]?.frames.every((f) => f.snapshot) ?? false)
  await daemon.dispatch('canvas.mark', { thread: thread.id, on: 'r1a', shape: { kind: 'note', x: 0.84, y: 0.19 }, text: 'Should this say Mark done?' })
  await daemon.dispatch('canvas.mark', { thread: thread.id, on: 'r1b', shape: { kind: 'ellipse', x: 0.1, y: 0.1, w: 0.4, h: 0.3 }, text: 'This one' })

  window = await mountUi({ window: true, extensions: [ui], machines: [daemon], select: { thread: thread.id } })
  const page = window.window!
  await window.until(() => page.text().includes('Send 2 notes') && document.querySelectorAll('.sc-frame img').length === 2, 'the canvas')
  const text = page.text()
  for (const words of ['deck-proofs', 'Brief', 'The ask', 'The proof cards are heavy.', 'My read:', 'Round 1', 'Directions',
    'Is the picture the proof?', 'Dense rows', 'Picture first']) expect(text).toContain(words)
  // Frames are pictures with a label over them; each note a numbered pin, the circle drawn too.
  expect([...document.querySelectorAll('.sc-label__text')].map((l) => l.textContent)).toEqual(['Dense rows', 'Picture first'])
  expect([...document.querySelectorAll('.sc-pin__dot')].map((d) => d.textContent)).toEqual(['1', '2'])
  expect(page.find('.sc__ink ellipse')).toBeTruthy()

  // Send asks only for a note to go with them, if any, and Enter sends.
  await page.click('Send 2 notes')
  await window.until(() => Boolean(page.find('.canvas-sendbox textarea')), 'the note')
  await window.type('.canvas-sendbox textarea', 'Picture first is closer.')
  document.querySelector('.canvas-sendbox textarea')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
  await canvas.until((c) => c.marks.every((m) => m.status === 'sent'))
  await daemon.idle(thread)
  const said = await daemon.transcript(thread)
  expect(said).toContain('Picture first is closer.\\n\\n2 new marks on deck-proofs, round 1:')
  expect(said).toContain('2. Circled on “Picture first” (round 1), 10%–50% across and 10%–40% down: “This one”')
  expect(page.find('.canvas-sendbox')).toBeFalsy()
  await window.until(() => page.text().includes('No notes to send'), 'sent')
  expect(document.querySelector<HTMLButtonElement>('.sc-sendwrap > .sc-btn')!.disabled).toBe(true)

  // Select r1a: with no notes, Send sends it, Include selection on; off, there's nothing to send.
  const frame = document.querySelector<HTMLElement>('[data-sc-item="f:r1a"]')!
  frame.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, clientX: 5, clientY: 5 }))
  frame.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0, clientX: 5, clientY: 5 }))
  await window.until(() => Boolean(page.find('.sc-chip')), 'r1a as the prompt’s input')
  await page.click('Send 1 selected')
  await window.until(() => Boolean(page.find('.canvas-sendbox__pick')), 'Include selection')
  expect(page.find('.canvas-sendbox__pick')!.textContent).toBe('Include selection r1a')
  const include = () => document.querySelector<HTMLButtonElement>('.canvas-sendbox__pick [role="switch"]')!
  const sendIt = () => document.querySelector<HTMLButtonElement>('.canvas-sendbox .composer__send')!
  expect(include().getAttribute('aria-checked')).toBe('true')
  expect(sendIt().getAttribute('aria-label')).toBe('Send 1 frame')
  include().click()
  await window.until(() => sendIt().getAttribute('aria-label') === 'Nothing to send' && sendIt().disabled, 'nothing without it')
  include().click()
  await window.until(() => !sendIt().disabled, 'the frame back')
  await window.type('.canvas-sendbox textarea', 'Start from this one.')
  sendIt().click()
  await window.until(() => page.text().includes('Sent 1 frame to Lighter proof cards'), 'sent the frame')
  await daemon.until(async () => (await daemon!.transcript(thread)).includes('Seen the frame.'))
  const withFrame = await daemon.transcript(thread)
  expect(withFrame).toContain('Start from this one.\\n\\n1 selected frame on deck-proofs, round 1:\\n- r1a “Dense rows” (round 1)')
  expect(withFrame).toContain('<attachment name=\\"r1a.png\\" type=\\"image/png\\"')

  // "Generate more…" asks the agent for pages from the selection, by default.
  expect(page.find('.sc-gen')!.textContent).toContain('Generate more…')
  const field = () => document.querySelector<HTMLTextAreaElement>('.sc-prompt textarea')!
  expect(field().placeholder).toBe('What should the next round try, from it?')
  await window.type('.sc-prompt textarea', 'Denser rows')
  field().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
  await daemon.until(async () => (await daemon!.transcript(thread)).includes('Three more coming.'))
  expect(await daemon.transcript(thread)).toContain('Generate more on deck-proofs: “Denser rows”')

  // Switched to Images: the image is made from r1a, beside it, with a line back to it.
  ;[...document.querySelectorAll<HTMLButtonElement>('.sc-gen__modes button')].find((b) => b.textContent === 'Images')!.click()
  await window.until(() => field().placeholder === 'Describe a change to it…', 'images')
  await window.type('.sc-prompt textarea', 'As a pencil sketch')
  field().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
  await canvas.until((c) => Boolean(c.rounds.find((r) => r.kind === 'Prompt')?.frames[0]?.snapshot))
  expect(canvas.value!.rounds.at(-1)).toMatchObject({ from: ['r1a'], frames: [{ kind: 'image', prompt: 'As a pencil sketch', inputs: ['r1a'] }] })
  expect(asked).toEqual([expect.objectContaining({ prompt: 'As a pencil sketch', n: 1, quality: 'low' })])
  await window.until(() => document.querySelectorAll('.sc-frame img').length === 3, 'the image drawn')
  expect(page.find('.sc__edges path')).toBeTruthy()
})

it('adds pictures dropped and pasted on the board, drawn as frames; says which files won\'t do', async () => {
  vi.stubGlobal('createImageBitmap', async () => ({ width: 64, height: 40, close() {} }))
  daemon = await testDaemon({ extensions: [canvasExtension()], model: [say('Drop them in.')] })
  const thread = await daemon.thread('References')
  const canvas = await daemon.watch<Canvas>(CANVAS, { scope: thread.id })
  await daemon.dispatch('canvas.open', { thread: thread.id })
  window = await mountUi({ window: true, extensions: [ui], machines: [daemon], select: { thread: thread.id } })
  const page = window.window!
  await window.until(() => Boolean(page.find('.sc')), 'the board')
  const board = document.querySelector<HTMLElement>('.sc')!
  const bytes = new Uint8Array(png(64, 40))

  // Pasted with a file that isn't a picture: the picture goes on, the other is named.
  const paste = new Event('paste', { bubbles: true, cancelable: true })
  Object.defineProperty(paste, 'clipboardData', { value: { files: [new File([bytes], 'image.png', { type: 'image/png' }), new File(['hi'], 'notes.txt', { type: 'text/plain' })], items: [] } })
  board.dispatchEvent(paste)
  await canvas.until((c) => Boolean(c.rounds[0]?.frames[0]?.snapshot))
  expect(canvas.value!.rounds[0]).toMatchObject({ kind: 'Added images', frames: [{ id: 'r1a', label: 'Pasted image', added: true, viewport: { width: 64, height: 40 } }] })
  await window.until(() => page.text().includes("The pasted image isn't a PNG, JPEG, WebP or GIF."), 'what was left out')
  await window.until(() => document.querySelectorAll('.sc-frame img').length === 1, 'the picture drawn')
  expect(document.querySelector<HTMLImageElement>('.sc-frame img')!.alt).toBe('Pasted image')

  // Dropped: its name its label.
  const drop = new Event('drop', { bubbles: true, cancelable: true })
  Object.defineProperties(drop, { dataTransfer: { value: { types: ['Files'], files: [new File([bytes], 'mood.png', { type: 'image/png' })] } }, clientX: { value: 10 }, clientY: { value: 10 } })
  board.dispatchEvent(drop)
  await canvas.until((c) => Boolean(c.rounds[1]?.frames[0]?.snapshot))
  expect(canvas.value!.rounds[1]!.frames[0]).toMatchObject({ id: 'r2a', label: 'mood', added: true })
  await window.until(() => document.querySelectorAll('.sc-frame img').length === 2, 'both drawn')
})

it('right-clicking a frame copies its reference and image, captures it again, sends it and takes it off', async () => {
  let captures = 0
  daemon = await testDaemon({
    extensions: [canvasExtension()],
    pages: { capture: (_thread, { url, width, height }) => { captures++; return { data: PNG, mimeType: 'image/png', width, height, url } } },
    model: [
      callTool('canvas_add', { title: 'menus', round: { kind: 'Directions' }, frames: [{ url: `${base}/a`, label: 'Dense rows' }, { url: `${base}/b`, label: 'Airy' }] }),
      say('Two.'),
    ],
  })
  const thread = await daemon.thread('Menus')
  const canvas = await daemon.watch<Canvas>(CANVAS, { scope: thread.id })
  await canvas.until((c) => c.rounds[0]?.frames.length === 2 && c.rounds[0].frames.every((f) => f.snapshot))
  const copied: unknown[] = []
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
    writeText: async (text: string) => { copied.push(text) },
    write: async (items: { getType(type: string): Promise<Blob> }[]) => { copied.push(await items[0]!.getType('image/png')) },
  } })
  vi.stubGlobal('ClipboardItem', class { items: Record<string, Promise<Blob>>; constructor(items: Record<string, Promise<Blob>>) { this.items = items } getType(type: string) { return this.items[type] } })
  document.execCommand = () => false

  window = await mountUi({ window: true, extensions: [ui], machines: [daemon], select: { thread: thread.id } })
  const page = window.window!
  await window.until(() => document.querySelectorAll('.sc-frame img').length === 2, 'the canvas')
  const menu = async (frame: string, label: string) => {
    const el = document.querySelector(`[data-sc-item="f:${frame}"]`)!
    el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2, clientX: 20, clientY: 20 }))
    await window!.until(() => Boolean(document.querySelector('.sc-context-menu')), 'the menu')
    ;[...document.querySelectorAll<HTMLElement>('.sc-context-menu .superego-menu__item')].find((e) => e.textContent?.startsWith(label))!.click()
  }

  await menu('r1a', 'Copy reference')
  await window.until(() => page.text().includes('Copied r1a'), 'copied')
  expect(copied).toEqual(['r1a'])
  await menu('r1a', 'Copy image')
  await window.until(() => page.text().includes("Copied r1a's image"), 'the image copied')
  expect((copied[1] as Blob).type).toBe('image/png')

  const before = captures
  await menu('r1a', 'Recapture')
  await daemon.until(async () => captures > before)

  await menu('r1b', 'Send to thread')
  await window.until(() => Boolean(page.find('.canvas-sendbox__pick')), 'Send, with the frame')
  expect(page.find('.canvas-sendbox__pick')!.textContent).toBe('Include selection r1b')
  expect(document.querySelector('.canvas-sendbox__pick [role="switch"]')!.getAttribute('aria-checked')).toBe('true')

  await menu('r1b', 'Remove')
  await canvas.until((c) => c.rounds[0]!.frames.map((f) => f.id).join() === 'r1a')
})

// The desktop's save dialog (`app.saveFile`) is the app's, in its main process: the page's showSaveFilePicker hands back
// a file the window may not write, and another machine's picture arrives after the click has gone.
for (const machine of ['local', 'workbox']) {
  it(`saves a frame's image through the app's save dialog, whole, for a thread on ${machine === 'local' ? 'this computer' : 'another machine'}`, async () => {
    // A large picture: drawn from a small size of it, saved whole.
    const BIG = Buffer.from(png(3000, 2000)).toString('base64')
    daemon = await testDaemon({
      extensions: [canvasExtension()],
      pages: { capture: (_thread, { url, width, height }) => ({ data: BIG, mimeType: 'image/png', width, height, url }) },
      model: [callTool('canvas_add', { title: 'saves', round: { kind: 'Directions' }, frames: [{ url: `${base}/a`, label: 'Dense rows' }] }), say('One.')],
    })
    const thread = await daemon.thread('Saves')
    const canvas = await daemon.watch<Canvas>(CANVAS, { scope: thread.id })
    await canvas.until((c) => Boolean(c.rounds[0]?.frames[0]?.snapshot))
    // The dialog's answers, in turn: a place, cancelled, a disk that won't take it.
    const answers: (() => string | null)[] = [() => '/Users/me/r1a-dense-rows.png', () => null, () => { throw new Error('the disk is full') }]
    const saved: { name: string; data: string }[] = []
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    window = await mountUi({
      window: true, extensions: [ui], machines: [daemonMachine(daemon, machine)], select: { machine, thread: thread.id },
      desktop: { 'app.saveFile': (params: { name: string; data: string }) => { saved.push(params); return answers.shift()!() } },
    })
    const page = window.window!
    await window.until(() => document.querySelectorAll('.sc-frame img').length === 1, 'the canvas')
    const save = async () => {
      const el = document.querySelector('[data-sc-item="f:r1a"]')!
      el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2, clientX: 20, clientY: 20 }))
      await window!.until(() => Boolean(document.querySelector('.sc-context-menu')), 'the menu')
      ;[...document.querySelectorAll<HTMLElement>('.sc-context-menu .superego-menu__item')].find((e) => e.textContent?.startsWith('Save image'))!.click()
    }

    await save()
    await window.until(() => page.text().includes('Saved r1a-dense-rows.png'), 'saved')
    expect(saved).toEqual([{ name: 'r1a-dense-rows.png', data: BIG }])
    // Its bytes read from the thread's machine (the pane's pictures too, at a size), then saved on this computer's app.
    const reads = window.calls.filter((c) => c.method === 'canvas.snapshot')
    expect(new Set(reads.map((c) => c.machine))).toEqual(new Set([machine]))
    expect(reads.map((c) => c.params.size)).toContain(256)
    expect(reads.at(-1)!.params.size).toBeUndefined()
    expect(document.querySelector<HTMLImageElement>('.sc-frame img')!.src).toMatch(/^blob:/)
    expect(window.calls.find((c) => c.method === 'app.saveFile')!.machine).toBe('app')

    await save()
    await window.until(() => saved.length === 2, 'asked again')
    expect(page.text()).not.toContain("Couldn't save")

    await save()
    await window.until(() => page.text().includes("Couldn't save r1a's image: the disk is full"), 'the failure')
    expect(errors).toHaveBeenCalled()
  })
}

it("draws a prompt as a card joined from its references to its images: changed, run again, its references swapped, copied and taken off", async () => {
  const asked: { prompt: string; inputs: number }[] = []
  daemon = await testDaemon({
    extensions: [canvasExtension({ generate: async (req) => { asked.push({ prompt: req.prompt, inputs: req.inputs.length }); return [Buffer.from(png(30, 30))] } })],
    pages: { capture: (_thread, { url, width, height }) => ({ data: PNG, mimeType: 'image/png', width, height, url }) },
    model: [callTool('canvas_add', { title: 'prompts', round: { kind: 'Directions' }, frames: [{ url: `${base}/a`, label: 'A' }, { url: `${base}/b`, label: 'B' }] }), say('Two.')],
    loginEnv: async () => ({ env: {} }),
  })
  vi.stubEnv('GEMINI_API_KEY', '')
  await daemon.dispatch('secrets.set', { key: KEY_SETTING, value: 'sk-test' })
  const thread = await daemon.thread('Prompt cards')
  const canvas = await daemon.watch<Canvas>(CANVAS, { scope: thread.id })
  await canvas.until((c) => c.rounds[0]?.frames.every((f) => f.snapshot) ?? false)
  await daemon.dispatch('canvas.generate', { thread: thread.id, prompt: 'Sketch', from: ['r1a'] })
  const round = () => canvas.value!.rounds.find((r) => r.id === 'r2')!
  await canvas.until(() => Boolean(round()?.frames[0]?.snapshot) && !isRunning(round().prompt!))

  window = await mountUi({ window: true, extensions: [ui], machines: [daemon], select: { thread: thread.id } })
  const page = window.window!
  const node = () => document.querySelector<HTMLElement>('[data-sc-item="p:r2-p"]')!
  await window.until(() => Boolean(node()) && document.querySelectorAll('.sc-frame img').length === 3, 'the prompt and its image')
  const pills = (el: HTMLElement) => [...el.querySelectorAll('.sc-pnode__row .sc-pill')].map((b) => b.getAttribute('aria-label') + ': ' + b.textContent)
  // Its model comes with the models set up (canvas.images), asked apart from its pictures, either first.
  await window.until(() => pills(node()).some((p) => p.startsWith('Model: ')), 'its model')
  const field = () => node().querySelector<HTMLTextAreaElement>('textarea')!
  expect(field().value).toBe('Sketch')
  expect([...node().querySelectorAll('.sc-chip > span')].map((s) => s.textContent)).toEqual(['r1a'])
  // A line from r1a into it, and from it into its image.
  expect(document.querySelectorAll('.sc__edges path').length).toBeGreaterThanOrEqual(2)
  const button = (label: string) => [...node().querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === label)!
  // Its model and quality, OpenAI's.
  expect(pills(node())).toEqual(['How many: ×1', 'Shape: Square', 'Model: GPT Image 2.6 Sunburst', 'Quality: Draft'])

  // New words, and run again: more after its image, the first as it was.
  await window.type('[data-sc-item="p:r2-p"] textarea', 'Ink')
  button('Run again').click()
  await canvas.until(() => round().frames.length === 2 && Boolean(round().frames[1]!.snapshot) && !isRunning(round().prompt!))
  expect(round().frames.map((f) => [f.id, f.prompt, f.inputs])).toEqual([['r2a', 'Sketch', ['r1a']], ['r2b', 'Ink', ['r1a']]])
  expect(round().prompt!.text).toBe('Ink')

  // r1b selected: its references swapped for it; then taken out, none.
  const pick = (key: string) => {
    const el = document.querySelector<HTMLElement>(`[data-sc-item="${key}"]`)!
    el.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, clientX: 5, clientY: 5 }))
    el.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0, clientX: 5, clientY: 5 }))
  }
  pick('f:r1b')
  await window.until(() => Boolean(button('Use 1 selected image')), 'the swap')
  button('Use 1 selected image').click()
  await canvas.until(() => round().prompt!.inputs.join() === 'r1b')
  await window.until(() => Boolean(node().querySelector('[aria-label="Remove reference r1b"]')), 'r1b as its reference')
  node().querySelector<HTMLButtonElement>('[aria-label="Remove reference r1b"]')!.click()
  await canvas.until(() => round().prompt!.inputs.length === 0)
  // The images made keep what they were made from.
  expect(round().frames.every((f) => f.inputs!.join() === 'r1a')).toBe(true)

  // Duplicated: a prompt of its own, nothing made.
  button('Duplicate').click()
  await canvas.until((c) => Boolean(c.rounds.find((r) => r.id === 'r3')?.prompt))
  expect(canvas.value!.rounds.find((r) => r.id === 'r3')).toMatchObject({ frames: [], prompt: { id: 'r3-p', text: 'Ink', inputs: [] } })
  await window.until(() => Boolean(document.querySelector('[data-sc-item="p:r3-p"]')), 'the copy')

  // The copy made with Nano Banana, set up though there's no Google key here: picked from the model menu, searched.
  await daemon.call('settings.set', { key: MODELS_SETTING, value: ['openai/gpt-image-2.6-sunburst', 'google/gemini-3-pro-image', 'google/gemini-nano-banana-3'] })
  const copy = () => document.querySelector<HTMLElement>('[data-sc-item="p:r3-p"]')!
  // The pane asks again as they're changed: the models set up since.
  const menu = () => copy().querySelector<HTMLElement>('.canvas-model')!
  await window.until(() => Boolean(menu()), 'its model menu')
  menu().click()
  await window.until(() => Boolean(document.querySelector('.model-picker__popover input')), 'the menu open')
  const headings = () => [...document.querySelectorAll('.model-picker__heading')].map((h) => h.textContent)
  await window.until(() => headings().join() === 'OpenAI,Google', 'the models set up since, by provider')
  await window.type('.model-picker__popover input', 'banana-3')
  await window.until(() => document.querySelectorAll('.model-picker__item').length === 1, 'the one found')
  ;(document.querySelector('.model-picker__item') as HTMLElement).click()
  await canvas.until((c) => c.rounds.find((r) => r.id === 'r3')?.prompt?.model === 'google/gemini-nano-banana-3')
  // No quality to pick, and no Google key here, so it says how to add one and won't run.
  await window.until(() => pills(copy()).includes('Model: Nano Banana 3'), 'its model')
  expect(pills(copy())).toEqual(['How many: ×1', 'Shape: Square', 'Model: Nano Banana 3'])
  expect(copy().querySelector('.sc-noquality')!.textContent).toBe('No quality setting')
  await window.until(() => copy().textContent!.includes(NO_GOOGLE), "why it can't run")
  expect([...copy().querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === 'Run')!.disabled).toBe(true)
  // OpenAI's prompt runs all the same.
  expect(button('Run again').disabled).toBe(false)

  // Taken off with its right-click menu: its images stay.
  node().dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2, clientX: 20, clientY: 20 }))
  await window.until(() => Boolean(document.querySelector('.sc-context-menu')), 'the menu')
  const items = [...document.querySelectorAll<HTMLElement>('.sc-context-menu .superego-menu__item')].map((e) => e.textContent)
  expect(items).toEqual(expect.arrayContaining(['Run again', 'Duplicate', 'Copy prompt', 'Copy reference']))
  ;[...document.querySelectorAll<HTMLElement>('.sc-context-menu .superego-menu__item')].find((e) => e.textContent?.startsWith('Delete prompt'))!.click()
  await canvas.until(() => !round().prompt)
  expect(round().frames.map((f) => f.id)).toEqual(['r2a', 'r2b'])
  await window.until(() => !node(), 'the prompt gone')
  expect(page.text()).not.toContain("Couldn't")
  expect(asked).toEqual([{ prompt: 'Sketch', inputs: 1 }, { prompt: 'Ink', inputs: 1 }])
})

// A window newer than the machine's Canvas draws it in a shape the daemon doesn't keep it in: a prompt drawn beside its
// images is put there again from wherever they are at each change (it went with an image moved), and what's moved is
// placed apart from what's drawn. So it says to update the machine instead.
it("doesn't draw a canvas from a machine whose Canvas is older than its own", async () => {
  daemon = await testDaemon({
    extensions: [{ ...canvasExtension(), version: '1.1.0' }],
    pages: { capture: (_thread, { url, width, height }) => ({ data: PNG, mimeType: 'image/png', width, height, url }) },
    model: [callTool('canvas_add', { title: 'older', round: { kind: 'Directions' }, frames: [{ url: `${base}/a`, label: 'A' }] }), say('One.')],
  })
  const thread = await daemon.thread('An older Canvas')
  const canvas = await daemon.watch<Canvas>(CANVAS, { scope: thread.id })
  await canvas.until((c) => Boolean(c.rounds[0]?.frames[0]?.snapshot))
  window = await mountUi({ window: true, extensions: [ui], machines: [daemon], select: { thread: thread.id } })
  const page = window.window!
  await window.until(() => page.text().includes("Canvas is older than this window's: update or restart Superego there to open it."), 'the word')
  expect(document.querySelector('.sc')).toBeNull()
})

it('opens "Generate more…" on Images on a canvas of images, and remembers a switch per canvas', async () => {
  daemon = await testDaemon({ extensions: [canvasExtension({ generate: async () => [Buffer.from(png(30, 30))] })], model: [say('Here.'), say('There.')] })
  const birds = await daemon.thread('Birds')
  const fish = await daemon.thread('Fish')
  for (const thread of [birds, fish]) {
    await daemon.dispatch('canvas.addImages', { thread: thread.id, images: [{ data: PNG, name: 'one.png' }] })
    await daemon.dispatch('canvas.open', { thread: thread.id })
  }
  const modeNow = () => [...document.querySelectorAll('.sc-gen__modes button')].find((b) => b.getAttribute('aria-checked') === 'true')?.textContent
  const open = async (thread: { id: string }) => {
    window = await mountUi({ window: true, extensions: [ui], machines: [daemon!], select: { thread: thread.id } })
    await window.until(() => Boolean(document.querySelector('.sc-gen__modes')), 'the bar')
  }
  /** What's kept for a canvas's bar in the window, if anything. */
  const kept = (thread: string) => {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i)!
      if (key.endsWith(`canvas.generate-mode.local.${thread}`)) return JSON.parse(localStorage.getItem(key)!)
    }
    return undefined
  }

  await open(birds)
  expect(modeNow()).toBe('Images')
  expect(kept(birds.id)).toBeUndefined()
  ;[...document.querySelectorAll<HTMLButtonElement>('.sc-gen__modes button')].find((b) => b.textContent === 'Pages')!.click()
  await window!.until(() => modeNow() === 'Pages', 'switched to pages')
  // Kept for this canvas only; another canvas of images still opens on Images.
  expect(kept(birds.id)).toBe('pages')
  expect(kept(fish.id)).toBeUndefined()
  await window!.unmount()
  await open(fish)
  expect(modeNow()).toBe('Images')
  // One kept by thread alone, as before modes were kept by machine, is read.
  localStorage.setItem(`superego.canvas.generate-mode.${fish.id}`, JSON.stringify('pages'))
  const pane = (await daemon.info(fish)).panes!.find((p) => p.kind === 'canvas')!
  await daemon.dispatch('pane.close', { thread: fish.id, pane: pane.id })
  await window!.until(() => !document.querySelector('.sc-gen__modes'), 'the pane closed')
  await daemon.dispatch('pane.open', { thread: fish.id, kind: 'canvas' })
  await window!.until(() => modeNow() === 'Pages', 'the mode kept before')
})
