// @vitest-environment happy-dom
// The Studio pane over a real daemon: the canvas the agent made drawn as pictures with labels, the notes pinned on them,
// Send previewing what the agent reads and sending it, and a prompt from the bar making an image from the selection.
import { afterEach, expect, it } from 'vitest'
import { png } from '@superego/daemon/image-fixtures'
import { callTool, mountUi, say, testDaemon, type TestDaemon, type TestWindow } from '@superego/sdk/testing'
import { studioExtension, type GenerateRequest } from '../src/daemon.ts'
import { CANVAS, KEY_SETTING, type Canvas } from '../src/shared.ts'
import ui from '../src/ui.tsx'

const PNG = Buffer.from(png(64, 40)).toString('base64')
const base = 'http://localhost:5173'

let daemon: TestDaemon | undefined
let window: TestWindow | undefined
afterEach(async () => {
  await window?.unmount()
  await daemon?.close()
  window = daemon = undefined
})

it('draws the canvas, sends the notes with a preview, and makes an image from the selection', async () => {
  const asked: Omit<GenerateRequest, 'inputs' | 'key'>[] = []
  daemon = await testDaemon({
    extensions: [studioExtension({ generate: async ({ inputs: _, key: __, ...rest }) => { asked.push(rest); return [Buffer.from(png(30, 30))] } })],
    pages: { capture: (_thread, { url, width, height }) => ({ data: PNG, mimeType: 'image/png', width, height, url }) },
    model: [
      callTool('studio_add', {
        title: 'deck-proofs',
        brief: { ask: 'The proof cards are heavy.', read: '**My read:** scanning beats reading here.' },
        round: { kind: 'Directions', card: '**Questions**\n\n1. Is the picture the proof?' },
        frames: [{ url: `${base}/deck?v=r1a`, label: 'Dense rows' }, { url: `${base}/deck?v=r1b`, label: 'Picture first' }],
      }),
      say('Two directions.'),
      say('Got the notes.'),
    ],
  })
  await daemon.dispatch('secrets.set', { key: KEY_SETTING, value: 'sk-test' })
  const thread = await daemon.thread('Lighter proof cards')
  const canvas = await daemon.watch<Canvas>(CANVAS, { scope: thread.id })
  await canvas.until((c) => c.rounds[1]?.frames.every((f) => f.snapshot) ?? false)
  await daemon.dispatch('studio.mark', { thread: thread.id, frame: 'r1a', shape: { kind: 'note', x: 0.84, y: 0.19 }, text: 'Should this say Mark done?' })
  await daemon.dispatch('studio.mark', { thread: thread.id, frame: 'r1b', shape: { kind: 'ellipse', x: 0.1, y: 0.1, w: 0.4, h: 0.3 }, text: 'This one' })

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

  await page.click('Send 2 notes')
  await window.until(() => page.text().includes('2 new marks on deck-proofs, round 1:'), 'the preview')
  expect(page.text()).toContain('2. Circled on “Picture first” (round 1), 10%–50% across and 10%–40% down: “This one”')
  ;[...document.querySelectorAll<HTMLButtonElement>('.studio-send button')].find((b) => b.textContent === 'Send')!.click()
  await canvas.until((c) => c.marks.every((m) => m.status === 'sent'))
  await daemon.idle(thread)
  expect(await daemon.transcript(thread)).toContain('2 new marks on deck-proofs, round 1:')
  await window.until(() => page.text().includes('No notes to send'), 'sent')

  // Select r1a, and prompt from it: the image is made from it, beside it, with a line back to it.
  const frame = document.querySelector<HTMLElement>('[data-sc-item="f:r1a"]')!
  frame.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, clientX: 5, clientY: 5 }))
  frame.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0, clientX: 5, clientY: 5 }))
  await window.until(() => Boolean(page.find('.sc-chip')), 'r1a as the prompt’s input')
  const field = document.querySelector<HTMLTextAreaElement>('.sc-prompt textarea')!
  expect(field.placeholder).toBe('Describe a change to it…')
  await window.type('.sc-prompt textarea', 'As a pencil sketch')
  field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
  await canvas.until((c) => Boolean(c.rounds.find((r) => r.kind === 'Prompt')?.frames[0]?.snapshot))
  expect(canvas.value!.rounds.at(-1)).toMatchObject({ from: ['r1a'], frames: [{ kind: 'image', prompt: 'As a pencil sketch', inputs: ['r1a'] }] })
  expect(asked).toEqual([expect.objectContaining({ prompt: 'As a pencil sketch', n: 1, quality: 'low' })])
  await window.until(() => document.querySelectorAll('.sc-frame img').length === 3, 'the image drawn')
  expect(page.find('.sc__edges path')).toBeTruthy()
})
