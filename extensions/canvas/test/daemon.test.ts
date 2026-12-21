// canvas against a real daemon: the words a send says on their own; then the agent building the canvas from pages an
// app captures (testDaemon's `pages`), the pane's marks sent to the thread with a picture and the payload and the agent
// answering them; images made from a prompt and from frames (a generator standing in for OpenAI's), by the pane and by
// the agent; and things moved and taken off the canvas.
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { gif, jpeg, png, webp } from '@superegotools/daemon/image-fixtures'
import type { Json } from '@superegotools/protocol'
import { callTool, callTools, say, testDaemon, type TestDaemon } from '@superegotools/sdk/testing'
import { checkAdded, canvasExtension, type GenerateRequest } from '../src/daemon.ts'
import { failure, isCapturing, isRunning } from '../src/model.ts'
import { INTERRUPTED } from '../src/work.ts'
import { describeCanvas } from '../src/describe.ts'
import { googleProvider, NO_GOOGLE, openaiProvider } from '../src/images.ts'
import { askText, CANVAS, CANVAS_V, EMPTY, describeMark, KEY_SETTING, MAX_ADDED_BYTES, MODEL_SETTING, MODELS_SETTING, outbox, payloadBlock, type Canvas, type ImageCatalog, type ImagesState, type Mark, type Payload } from '../src/shared.ts'

const b64 = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64')
const PNG = b64(png(64, 40))
const base = 'http://localhost:5173'

/** An access token as OpenAI's sign-in gives one: a JWT naming the ChatGPT account. */
const jwt = (account: string, salt = '') => ['e30', Buffer.from(JSON.stringify({ 'https://api.openai.com/auth': { chatgpt_account_id: account }, salt })).toString('base64'), 'sig'].join('.')
/** A Codex sign-in, as auth.json keeps it. */
const CODEX = { type: 'oauth', access: jwt('account-1'), refresh: 'refresh-1', expires: Date.now() + 3600_000, accountId: 'account-1' }

let daemon: TestDaemon | undefined

/** The last message the thread was sent: its words, its images (read back from the files it was sent with) and the canvas payload. */
async function lastSent(thread: string) {
  type Block = { type: string; text?: string; mimeType?: string }
  const entries = JSON.parse(await daemon!.transcript(thread)) as { kind?: string; model?: { role: string; content: Block[] }[] }[]
  const blocks = entries.filter((e) => e.kind === 'superego.message').at(-1)!.model![0]!.content
  const images = await Promise.all(blocks.flatMap((b, i) => {
    const tag = b.type === 'text' ? /^<attachment name="([^"]+)" type="[^"]*" path="([^"]+)"/.exec(b.text ?? '') : null
    const image = blocks[i + 1]
    return tag && image?.type === 'image' ? [readFile(tag[2]!).then((data) => ({ name: tag[1]!, mimeType: image.mimeType!, data: data.toString('base64') }))] : []
  }))
  const text = blocks.flatMap((b) => b.type === 'text' ? [b.text!] : []).join('\n')
  const payload = JSON.parse(/```json canvas-payload\n([\s\S]*?)\n```/.exec(text)![1]!) as Payload
  return { text, images, payload }
}

// No OpenRouter or Replicate key from the machine the tests run on: they'd be asked for real.
beforeEach(() => { vi.stubEnv('OPENROUTER_API_KEY', ''); vi.stubEnv('REPLICATE_API_TOKEN', '') })
afterEach(async () => { await daemon?.close(); daemon = undefined; vi.unstubAllGlobals(); vi.unstubAllEnvs() })

/** An app that takes stills: each asked recorded; an address on port 9 doesn't load, as the app would say. */
function stills() {
  const asked: { thread: string; url: string; width: number; height: number; scheme?: string; scale?: number }[] = []
  return {
    asked,
    pages: {
      capture(thread: string, { url, width, height, scheme, scale }: { url: string; width: number; height: number; scheme?: 'light' | 'dark'; scale?: number }) {
        asked.push({ thread, url, width, height, ...(scheme ? { scheme } : {}), ...(scale ? { scale } : {}) })
        if (url.includes(':9/')) throw new Error(`${url} didn't load: ERR_CONNECTION_REFUSED.`)
        return { data: PNG, mimeType: 'image/png' as const, width, height, url }
      },
    },
  }
}

/** A generator standing in for OpenAI's: each ask recorded, answering with `n` PNGs of 30×20 (or failing, if told to). */
function generator(fail?: string) {
  const asked: Omit<GenerateRequest, 'inputs'>[] = []
  const inputs: number[] = []
  const types: string[][] = []
  return {
    asked, inputs, types,
    generate: async (request: GenerateRequest) => {
      const { inputs: given, ...rest } = request
      asked.push(rest)
      inputs.push(given.length)
      types.push(given.map((i) => i.mimeType))
      if (fail) throw new Error(fail)
      return Array.from({ length: request.n }, () => Buffer.from(png(30, 20)))
    },
  }
}

const frame = (id: string, label: string) => ({ id, letter: id.at(-1)!.toUpperCase(), label, url: `${base}/deck?v=${id}`, viewport: { width: 1280, height: 800 }, scheme: 'light' as const })
const CANVAS_4: Canvas = {
  title: 'deck-proofs', seq: 3,
  rounds: [
    { id: 'brief', n: 0, kind: 'The ask', at: 0, ask: 'Cards are heavy.', cards: [], frames: [] },
    { id: 'r4', n: 4, kind: 'In a lane', at: 0, cards: [], frames: [frame('r4a', 'Proof rows, in the lane')] },
    { id: 'r5', n: 5, kind: 'Prompt', at: 0, cards: [], from: ['r4a'], frames: [{ ...frame('r5a', ''), url: '', kind: 'image', prompt: 'As a pencil sketch', inputs: ['r4a'], viewport: { width: 1024, height: 1024 } }] },
  ],
  marks: [],
}
const mark = (id: string, shape: Mark['shape'], text?: string, status: Mark['status'] = 'pending', on = 'r4a'): Mark => ({ id, on, shape, status, at: 0, ...(text ? { text } : {}) })

describe('what a send says', () => {
  it('places each mark on its frame, in words', () => {
    expect(describeMark(CANVAS_4, mark('m1', { kind: 'note', x: 0.84, y: 0.19 }, 'Should this say Mark done?')))
      .toBe('On “Proof rows, in the lane” (round 4), 84% across and 19% down: “Should this say Mark done?”')
    expect(describeMark(CANVAS_4, mark('m2', { kind: 'note', x: 1.3, y: 0.5 }, 'Love this.')))
      .toBe('Note near “Proof rows, in the lane” (round 4): “Love this.”')
    expect(describeMark(CANVAS_4, mark('m3', { kind: 'ellipse', x: 0.1, y: 0.2, w: 0.5, h: 0.3 }, 'This one')))
      .toBe('Circled on “Proof rows, in the lane” (round 4), 10%–60% across and 20%–50% down: “This one”')
    expect(describeMark(CANVAS_4, mark('m4', { kind: 'pen', points: [[0.2, 0.2], [0.4, 0.6]] })))
      .toBe('Drew on “Proof rows, in the lane” (round 4), around 30% across and 40% down')
    // On the agent's note: what it's about, in its words.
    const noted = { ...CANVAS_4, rounds: CANVAS_4.rounds.map((r) => r.id === 'r4' ? { ...r, cards: [{ id: 'r4-1', text: '**My read:** rows win.' }] } : r) }
    expect(describeMark(noted, mark('m6', { kind: 'note', x: 1, y: 0.2 }, 'Not sure.', 'pending', 'r4-1')))
      .toBe('On your note on round 4: “Not sure.”')
    expect(describeMark(noted, { ...mark('m7', { kind: 'note', x: 1, y: 0.2 }, 'Why?', 'pending', 'r4-1'), quote: 'rows win' }))
      .toBe('On your note on round 4, where it says “rows win”: “Why?”')
    // An image is named by its prompt.
    expect(describeMark(CANVAS_4, mark('m5', { kind: 'note', x: 0.5, y: 0.5 }, 'Darker', 'pending', 'r5a')))
      .toBe('On “As a pencil sketch” (round 5), 50% across and 50% down: “Darker”')
  })

  it('says the pending marks, the picture and how to answer, with where each frame came from', () => {
    const canvas = { ...CANVAS_4, marks: [
      mark('m1', { kind: 'note', x: 0.84, y: 0.19 }, 'Should this say Mark done?'),
      mark('m2', { kind: 'note', x: 0.5, y: 0.5 }, 'Darker', 'pending', 'r5a'),
      mark('m0', { kind: 'note', x: 0.5, y: 0.5 }, 'Old', 'sent'),
    ] }
    const box = outbox(canvas, { picture: true })!
    expect(box.marks).toEqual(['m1', 'm2'])
    expect(box.text).toBe([
      '2 new marks on deck-proofs, round 5:',
      '',
      '1. On “Proof rows, in the lane” (round 4), 84% across and 19% down: “Should this say Mark done?”',
      '2. On “As a pencil sketch” (round 5), 50% across and 50% down: “Darker”',
      '',
      "Where each marked frame came from (a page's URL and viewport, an image's prompt and inputs, or the name of an image the user added) is in the payload.",
      'Attached: marks-round-5.png: each marked frame with its marks drawn on.',
      'Answer in a new round (canvas_add for pages, canvas_generate for images), and resolve each mark with canvas_resolve.',
    ].join('\n'))
    expect(box.payload.marks[0]).toMatchObject({ on: { id: 'r4a', source: { url: `${base}/deck?v=r4a`, viewport: '1280x800', scheme: 'light' } } })
    expect(box.payload.marks[1]).toMatchObject({ on: { id: 'r5a', source: { image: { prompt: 'As a pencil sketch', inputs: ['r4a'], size: '1024x1024' } } } })
    expect(payloadBlock(box)).toContain('```json canvas-payload\n{\n  "canvas": "deck-proofs"')
    expect(outbox(canvas, { picture: false })!.text).not.toContain('Attached')
    expect(outbox(EMPTY, { picture: true })).toBeUndefined()
  })
  it('says the frames selected, alone or with the marks, and which pictures go with them', () => {
    const shot = (f: ReturnType<typeof frame>, snapshot: string) => ({ ...f, snapshot })
    const canvas: Canvas = {
      ...CANVAS_4,
      rounds: [
        ...CANVAS_4.rounds.slice(0, 1),
        { id: 'r4', n: 4, kind: 'In a lane', at: 0, cards: [], frames: [shot(frame('r4a', 'Proof rows, in the lane'), 'r4a-1.png'), shot(frame('r4b', 'Cards'), 'r4b-1.jpg'), frame('r4c', 'Still capturing')] },
        CANVAS_4.rounds[2]!,
      ],
    }

    // Only frames selected (one that isn't on the canvas left out): each its own picture, but one without a picture yet.
    const only = outbox(canvas, { picture: false, note: 'Which reads better?', selection: ['r4a', 'r4b', 'r4c', 'r9z'] })!
    expect(only.marks).toEqual([])
    expect(only.frames).toEqual(['r4a', 'r4b', 'r4c'])
    expect(only.pictures).toEqual([{ frame: 'r4a', snapshot: 'r4a-1.png', name: 'r4a.png' }, { frame: 'r4b', snapshot: 'r4b-1.jpg', name: 'r4b.jpg' }])
    expect(only.text).toBe([
      'Which reads better?',
      '',
      '3 selected frames on deck-proofs, round 5:',
      '- r4a “Proof rows, in the lane” (round 4)',
      '- r4b “Cards” (round 4)',
      '- r4c “Still capturing” (round 4)',
      '',
      "Where each selected frame came from (a page's URL and viewport, an image's prompt and inputs, or the name of an image the user added) is in the payload.",
      'Attached: r4a.png and r4b.jpg: each selected frame as it is.',
      'r4c has no picture yet.',
      "Name the selected frames by their ids where you build on them (canvas_add's round `from`, canvas_generate's `from`).",
    ].join('\n'))
    expect(only.payload).toMatchObject({ note: 'Which reads better?', marks: [], selection: [
      { id: 'r4a', name: 'Proof rows, in the lane', round: 4, source: { url: `${base}/deck?v=r4a`, viewport: '1280x800', scheme: 'light' } },
      { id: 'r4b', name: 'Cards', round: 4 },
      { id: 'r4c', name: 'Still capturing', round: 4 },
    ] })

    // With marks: a selected frame drawn in the marks' picture isn't sent again; one that isn't, is.
    const marked = { ...canvas, marks: [mark('m1', { kind: 'note', x: 0.5, y: 0.5 }, 'Tighter')] }
    const both = outbox(marked, { picture: true, selection: ['r4a', 'r4b'] })!
    expect(both.marks).toEqual(['m1'])
    expect(both.pictures.map((p) => p.name)).toEqual(['r4b.jpg'])
    expect(both.text).toBe([
      '1 new mark on deck-proofs, round 5:',
      '',
      '1. On “Proof rows, in the lane” (round 4), 50% across and 50% down: “Tighter”',
      '',
      'Selected with them, 2 frames:',
      '- r4a “Proof rows, in the lane” (round 4)',
      '- r4b “Cards” (round 4)',
      '',
      "Where each marked or selected frame came from (a page's URL and viewport, an image's prompt and inputs, or the name of an image the user added) is in the payload.",
      'Attached: marks-round-5.png: each marked frame with its marks drawn on.',
      'Attached: r4b.jpg: the selected frame as it is.',
      'r4a is in marks-round-5.png, with its marks.',
      'Answer in a new round (canvas_add for pages, canvas_generate for images), and resolve each mark with canvas_resolve.',
      "Name the selected frames by their ids where you build on them (canvas_add's round `from`, canvas_generate's `from`).",
    ].join('\n'))
    expect(both.payload.selection!.map((f) => f.id)).toEqual(['r4a', 'r4b'])
    // Without the marks' picture, every selected frame goes as its own.
    expect(outbox(marked, { picture: false, selection: ['r4a', 'r4b'] })!.pictures.map((p) => p.name)).toEqual(['r4a.png', 'r4b.jpg'])

    // Marks only: no selection said, none in the payload.
    const marksOnly = outbox(marked, { picture: true })!
    expect(marksOnly.frames).toEqual([])
    expect(marksOnly.text).not.toContain('Selected')
    expect(marksOnly.payload.selection).toBeUndefined()
    expect(outbox(canvas, { picture: true, selection: ['r9z'] })).toBeUndefined()
  })
})

describe('the canvas, in a daemon', () => {
  it('the agent adds a brief and a round, its frames captured at 2×; the pane marks one and sends it; the agent answers', async () => {
    const { asked, pages } = stills()
    daemon = await testDaemon({
      extensions: [canvasExtension({ generate: generator().generate })], pages,
      model: [
        callTool('canvas_add', {
          title: 'deck-proofs',
          brief: { ask: 'The cards are heavy. I want to see 20 at once.', read: '**My read:** scanning beats reading.' },
          round: { kind: 'Directions', card: '**My read:** the picture is what makes a proof believable.' },
          frames: [{ url: `${base}/deck?v=r1a`, label: 'Dense rows' }, { url: `${base}/deck?v=r1b`, label: 'Picture first', width: 800, height: 600, scheme: 'dark' }],
        }),
        say('Two directions on the canvas.'),
        callTools(
          { name: 'canvas_add', args: { round: { kind: 'Answering marks', card: '**Done:** smaller picture.' }, frames: [{ url: `${base}/deck?v=r2a`, label: 'Smaller picture' }], pick: [{ frame: 'r1b', as: 'chosen' }, { frame: 'r1a', as: 'dropped' }] } },
          { name: 'canvas_resolve', args: { mark: 'm1', note: 'Round 2 takes this on.' } },
          { name: 'canvas_resolve', args: { mark: 'm2', note: 'Kept.' } },
        ),
        callTool('canvas_read', {}),
        say('Round 2 is up.'),
      ],
    })
    const thread = await daemon.thread('Make the deck lighter')
    const canvas = await daemon.watch<Canvas>(CANVAS, { scope: thread.id })
    await canvas.until((c) => c.rounds.length === 2 && c.rounds[1]!.frames.every((f) => f.snapshot))
    const [brief, r1] = canvas.value!.rounds
    expect(canvas.value!.title).toBe('deck-proofs')
    expect(brief).toMatchObject({ id: 'brief', n: 0, ask: 'The cards are heavy. I want to see 20 at once.', cards: [{ text: '**My read:** scanning beats reading.' }] })
    expect(r1!.frames.map((f) => [f.id, f.letter, f.label, f.viewport, f.scheme, f.state])).toEqual([
      ['r1a', 'A', 'Dense rows', { width: 1280, height: 800 }, 'light', undefined],
      ['r1b', 'B', 'Picture first', { width: 800, height: 600 }, 'dark', undefined],
    ])
    expect((await daemon.toolCalls(thread))[0]!.result).toMatchObject({ isError: false, text: expect.stringContaining('Captured 2 of 2.') })
    expect(asked).toEqual([
      { thread: thread.id, url: `${base}/deck?v=r1a`, width: 1280, height: 800, scheme: 'light', scale: 2 },
      { thread: thread.id, url: `${base}/deck?v=r1b`, width: 800, height: 600, scheme: 'dark', scale: 2 },
    ])

    const shot = await daemon.call<{ data: string; mimeType: string }>('canvas.snapshot', { thread: thread.id, frame: 'r1a' })
    expect(shot.data).toBe(PNG)

    // The user circles a row and says why, pins a note, draws and takes the drawing back, and sends with a picture.
    const m1 = await daemon.dispatch<{ id: string }>('canvas.mark', { thread: thread.id, on: 'r1a', shape: { kind: 'note', x: 0.84, y: 0.19 }, text: 'Should this say Mark done?' })
    const m2 = await daemon.dispatch<{ id: string }>('canvas.mark', { thread: thread.id, on: 'r1a', shape: { kind: 'ellipse', x: 0.1, y: 0.2, w: 0.5, h: 0.3 } })
    const m3 = await daemon.dispatch<{ id: string }>('canvas.mark', { thread: thread.id, on: 'r1b', shape: { kind: 'pen', points: [[0.1, 0.1], [0.2, 0.3]] } })
    expect([m1.id, m2.id, m3.id]).toEqual(['m1', 'm2', 'm3'])
    // A note takes pins, about words of it; not circles.
    await expect(daemon.dispatch('canvas.mark', { thread: thread.id, on: 'r1-1', shape: { kind: 'ellipse', x: 0, y: 0, w: 1, h: 1 } })).rejects.toThrow(/takes pins/)
    await expect(daemon.dispatch('canvas.mark', { thread: thread.id, on: 'r9-1', shape: { kind: 'note', x: 1, y: 0 } })).rejects.toThrow(/No frame or note r9-1/)
    await daemon.dispatch('canvas.unmark', { thread: thread.id, mark: 'm3' })
    await daemon.dispatch('canvas.editMark', { thread: thread.id, mark: 'm2', text: 'This row is the one.' })

    // Sent with a note of the user's own, first.
    expect(await daemon.dispatch('canvas.send', { thread: thread.id, note: 'Mostly the rows.', attachments: [{ name: 'marks.png', mimeType: 'image/png', data: shot.data }] })).toEqual({ sent: 2, frames: 0 })
    await daemon.until(async () => (await daemon!.info(thread)).status.state !== 'working' && (await daemon!.toolCalls(thread)).length >= 5)
    await daemon.idle(thread)

    const transcript = await daemon.transcript(thread)
    expect(transcript).toContain('Mostly the rows.\\n\\n2 new marks on deck-proofs, round 1:')
    expect(transcript).toContain('2. Circled on “Dense rows” (round 1), 10%–60% across and 20%–50% down: “This row is the one.”')
    expect(transcript).toContain('canvas-payload')
    expect(transcript).toContain('marks-round-1.png')

    await canvas.until((c) => c.marks.every((m) => m.status === 'resolved') && c.rounds.length === 3)
    const after = canvas.value!
    expect(after.rounds[1]!.frames.map((f) => f.pick)).toEqual(['dropped', 'chosen'])
    expect(after.marks.map((m) => [m.id, m.status, m.sentIn, m.note])).toEqual([['m1', 'resolved', 1, 'Round 2 takes this on.'], ['m2', 'resolved', 1, 'Kept.']])
    const read = (await daemon.toolCalls(thread)).find((c) => c.name === 'canvas_read')!
    expect(read.result?.text).toContain('Round 2: Answering marks')

    await expect(daemon.dispatch('canvas.send', { thread: thread.id })).rejects.toThrow(/Nothing to send/)
  })

  it('sends frames selected, alone or with the marks, each with its own picture read from the canvas', async () => {
    daemon = await testDaemon({
      extensions: [canvasExtension({ generate: generator().generate })], pages: stills().pages,
      model: [
        callTool('canvas_add', { title: 'deck-proofs', round: { kind: 'Directions' }, frames: [{ url: `${base}/deck?v=r1a`, label: 'Dense rows' }, { url: `${base}/deck?v=r1b`, label: 'Cards' }] }),
        say('Two.'), say('Seen them.'), say('Seen the mark.'),
      ],
    })
    const thread = await daemon.thread('Deck')
    const canvas = await daemon.watch<Canvas>(CANVAS, { scope: thread.id })
    await canvas.until((c) => c.rounds[0]?.frames.every((f) => f.snapshot) ?? false)
    const photo = b64(jpeg(30, 20))
    await daemon.dispatch('canvas.addImages', { thread: thread.id, images: [{ data: photo, name: 'photo.jpg' }] })
    await canvas.until((c) => Boolean(c.rounds[1]?.frames[0]?.snapshot))
    await daemon.idle(thread)

    // Nothing marked and nothing selected: nothing to send; a frame that isn't there is said.
    await expect(daemon.dispatch('canvas.send', { thread: thread.id })).rejects.toThrow('Nothing to send: mark a frame or select one first.')
    await expect(daemon.dispatch('canvas.send', { thread: thread.id, selection: ['r1a', 'r9z'] })).rejects.toThrow('No frame r9z on the canvas.')

    // Selected alone, with a note: each frame's own picture, as it's kept (the photo a JPEG).
    expect(await daemon.dispatch('canvas.send', { thread: thread.id, note: 'Which of these?', selection: ['r1b', 'r2a'] })).toEqual({ sent: 0, frames: 2 })
    await daemon.until(async () => (await daemon!.transcript(thread)).includes('Seen them.'))
    let sent = await lastSent(thread.id)
    expect(sent.text).toContain('Which of these?\n\n2 selected frames on deck-proofs, round 2:\n- r1b “Cards” (round 1)\n- r2a “photo” (round 2)')
    expect(sent.images).toEqual([{ name: 'r1b.png', mimeType: 'image/png', data: PNG }, { name: 'r2a.jpg', mimeType: 'image/jpeg', data: photo }])
    expect(sent.payload.selection).toMatchObject([{ id: 'r1b', name: 'Cards', round: 1, source: { url: `${base}/deck?v=r1b` } }, { id: 'r2a', name: 'photo', source: { added: { name: 'photo' } } }])

    // With a mark and its picture: a selected frame drawn in it isn't sent again.
    await daemon.dispatch('canvas.mark', { thread: thread.id, on: 'r1a', shape: { kind: 'note', x: 0.5, y: 0.5 }, text: 'Tighter' })
    const marks = Buffer.from(png(8, 8)).toString('base64')
    expect(await daemon.dispatch('canvas.send', { thread: thread.id, selection: ['r1a', 'r1b'], attachments: [{ name: 'marks.png', mimeType: 'image/png', data: marks }] })).toEqual({ sent: 1, frames: 2 })
    await daemon.until(async () => (await daemon!.transcript(thread)).includes('Seen the mark.'))
    sent = await lastSent(thread.id)
    expect(sent.images.map((i) => [i.name, i.data])).toEqual([['marks-round-2.png', marks], ['r1b.png', PNG]])
    expect(sent.text).toContain('r1a is in marks-round-2.png, with its marks.')
    expect(canvas.value!.marks.map((m) => m.status)).toEqual(['sent'])
  })

  it("says why a frame wasn't captured, and builds only on frames there are", async () => {
    const gone = 'http://127.0.0.1:9/nothing'
    daemon = await testDaemon({
      extensions: [canvasExtension({ generate: generator().generate })], pages: stills().pages,
      model: [
        callTool('canvas_add', { brief: { ask: 'Try it' }, round: { kind: 'Directions' }, frames: [{ url: gone, label: 'Gone' }] }),
        callTool('canvas_add', { round: { kind: 'Next', from: ['r9z'] } }),
        say('Hm.'),
      ],
    })
    const thread = await daemon.thread('Go')
    const [added, refused] = await daemon.toolCalls(thread)
    expect(added!.result?.text).toContain('Captured 0 of 1.')
    expect(refused!.result).toMatchObject({ isError: true, text: expect.stringContaining('No frame r9z to build on') })
    const canvas = await daemon.watch<Canvas>(CANVAS, { scope: thread.id })
    await canvas.until((c) => c.rounds.length === 2)
    expect(canvas.value!.rounds[1]!.frames[0]).toMatchObject({ error: expect.stringContaining("didn't load") })
    expect(describeCanvas(canvas.value!)).toContain(`r1a A "Gone" ${gone} 1280x800 light, not captured:`)
  })

  it('makes images from a prompt and from frames, beside them, for the pane and for the agent', async () => {
    const gen = generator()
    daemon = await testDaemon({
      extensions: [canvasExtension({ generate: gen.generate })], pages: stills().pages,
      model: [
        callTool('canvas_add', { brief: { ask: 'Icons' }, round: { kind: 'Directions' }, frames: [{ url: `${base}/icons`, label: 'Icons' }] }),
        say('There.'),
        callTool('canvas_generate', { prompt: 'Make it a pencil sketch', from: ['r1a'], n: 2, shape: 'landscape' }),
        callTool('canvas_read', {}),
        say('Two sketches.'),
      ],
    })
    await daemon.dispatch('secrets.set', { key: KEY_SETTING, value: 'sk-test' })
    const thread = await daemon.thread('Icons please')
    const canvas = await daemon.watch<Canvas>(CANVAS, { scope: thread.id })
    await canvas.until((c) => Boolean(c.rounds[1]?.frames[0]?.snapshot))

    // The pane's prompt: one image from nothing, where the view's centre is.
    const made = await daemon.dispatch<{ round: string; frames: string[] }>('canvas.generate', { thread: thread.id, prompt: 'A cat', n: 1, quality: 'low', centre: { x: 5000, y: 5000 } })
    expect(made).toEqual({ round: 'r2', prompt: 'r2-p', frames: ['r2a'] })
    await canvas.until((c) => Boolean(c.rounds.find((r) => r.id === 'r2')?.frames[0]?.snapshot))
    const cat = canvas.value!.rounds.find((r) => r.id === 'r2')!
    expect(cat).toMatchObject({ kind: 'Prompt', frames: [{ id: 'r2a', kind: 'image', prompt: 'A cat', inputs: [], viewport: { width: 30, height: 20 }, model: 'openai/gpt-image-2.6-sunburst' }] })
    expect(cat.frames[0]!.state).toBeUndefined()
    expect(cat.frames[0]!.pos).toMatchObject({ w: 1024 })
    expect(gen.asked[0]).toMatchObject({ prompt: 'A cat', n: 1, quality: 'low', size: { width: 1024, height: 1024 }, auth: { key: 'sk-test' }, model: 'gpt-image-2.6-sunburst' })
    expect(gen.inputs[0]).toBe(0)

    // The agent's: two from r1a, beside it, the page's picture as their input — generated as independent n: 1 calls.
    await daemon.send(thread, 'Sketch it')
    await daemon.idle(thread)
    const sketches = canvas.value!.rounds.find((r) => r.id === 'r3')!
    expect(sketches).toMatchObject({ from: ['r1a'], frames: [{ id: 'r3a', inputs: ['r1a'] }, { id: 'r3b', inputs: ['r1a'] }] })
    expect(sketches.frames.every((f) => f.snapshot)).toBe(true)
    expect(gen.asked.slice(1)).toMatchObject([
      { prompt: 'Make it a pencil sketch', n: 1, size: { width: 1536, height: 1024 }, quality: 'medium' },
      { prompt: 'Make it a pencil sketch', n: 1, size: { width: 1536, height: 1024 }, quality: 'medium' },
    ])
    expect(gen.inputs.slice(1)).toEqual([1, 1])
    const calls = await daemon.toolCalls(thread)
    expect(calls.find((c) => c.name === 'canvas_generate')!.result?.text).toContain('Made r3a, r3b in round 3, from prompt r3-p.')
    expect(calls.find((c) => c.name === 'canvas_read')!.result?.text).toContain('- r3a A image "Make it a pencil sketch" from r1a 30x20, picture')
    // Reading the canvas, the agent's told the models set up, by the ids it names them with.
    expect(calls.find((c) => c.name === 'canvas_read')!.result?.text).toContain("Image models set up (canvas_generate's `model`): openai/gpt-image-2.6-sunburst (GPT Image 2.6 Sunburst, the default), openai/gpt-image-2.6-flare (GPT Image 2.6 Flare).")

    // Moved by hand, and taken off.
    await daemon.dispatch('canvas.place', { thread: thread.id, items: [{ key: 'f:r1a', x: 10, y: 20, w: 500 }] })
    await canvas.until((c) => c.rounds[1]!.frames[0]!.pos?.w === 500)
    expect(canvas.value!.rounds[1]!.frames[0]!.pos).toEqual({ x: 10, y: 20, w: 500 })
    // Its image taken off, the prompt stays, to run again; taken off too, its round goes.
    await daemon.dispatch('canvas.remove', { thread: thread.id, frames: ['r2a'] })
    await canvas.until((c) => c.rounds.find((r) => r.id === 'r2')?.frames.length === 0)
    expect(canvas.value!.rounds.find((r) => r.id === 'r2')!.prompt).toMatchObject({ id: 'r2-p', text: 'A cat' })
    await daemon.dispatch('canvas.remove', { thread: thread.id, frames: ['r2-p'] })
    await canvas.until((c) => !c.rounds.some((r) => r.id === 'r2'))
    await expect(daemon.call('canvas.snapshot', { thread: thread.id, frame: 'r2a' })).rejects.toThrow(/No picture of r2a/)
  })

  it("asks the agent for pages from the prompt box, with no key; says whether images can be made", async () => {
    daemon = await testDaemon({
      extensions: [canvasExtension({ generate: generator().generate })], pages: stills().pages,
      model: [
        callTool('canvas_add', { title: 'deck-proofs', brief: { ask: 'Lighter cards' }, round: { kind: 'Directions' }, frames: [{ url: `${base}/deck?v=r1a`, label: 'Dense rows' }] }),
        say('One direction.'),
        say('Making two.'),
      ],
    })
    const thread = await daemon.thread('Lighter cards')
    expect(await daemon.call('canvas.images', {})).toMatchObject({ models: [], providers: { openai: { ready: false } } })
    await expect(daemon.dispatch('canvas.ask', { thread: thread.id, prompt: 'Denser', from: ['r9z'] })).rejects.toThrow(/No frame r9z/)
    await daemon.dispatch('canvas.ask', { thread: thread.id, prompt: 'Denser, with the picture smaller', from: ['r1a'], n: 2 })
    await daemon.until(async () => (await daemon!.transcript(thread)).includes('Making two.'))
    const transcript = await daemon.transcript(thread)
    expect(transcript).toContain('Generate more on deck-proofs: “Denser, with the picture smaller”')
    expect(transcript).toContain(`- r1a “Dense rows”: ${base}/deck?v=r1a`)
    expect(transcript).toContain('Make 2 variants as a new round of pages with canvas_add (a frame each, its own URL), building on r1a (its `from`).')

    await daemon.dispatch('secrets.set', { key: KEY_SETTING, value: 'sk-test' })
    expect(await daemon.call('canvas.images', {})).toMatchObject({
      default: 'openai/gpt-image-2.6-sunburst', models: [{ id: 'openai/gpt-image-2.6-sunburst', label: 'GPT Image 2.6 Sunburst', provider: 'openai', ready: true, listed: true }, { id: 'openai/gpt-image-2.6-flare', label: 'GPT Image 2.6 Flare', listed: true }], providers: { openai: { ready: true } },
    })
  })

  it("makes images with Canvas's key, else Settings → Models & Providers' OpenAI key, else the environment's, else the Codex sign-in; not with ChatGPT's", async () => {
    const gen = generator()
    vi.stubEnv('OPENAI_API_KEY', '')
    daemon = await testDaemon({ extensions: [canvasExtension({ generate: gen.generate })], loginEnv: async () => ({ env: {} }) })
    const thread = await daemon.thread('Cats')
    const providers = (auth: object) => writeFile(join(daemon!.dataDir, 'auth.json'), JSON.stringify(auth))
    const make = async (prompt: string) => {
      const before = gen.asked.length
      await daemon!.dispatch('canvas.generate', { thread: thread.id, prompt })
      await daemon!.until(() => gen.asked.length > before, `${prompt} asked for`)
      return gen.asked.at(-1)!.auth
    }

    // A ChatGPT sign-in is no key the Images API takes, and doesn't reach the plan's images.
    await providers({ openai: { type: 'oauth', access: 'token', refresh: 'refresh', expires: Date.now() + 3600_000 } })
    expect(await daemon.call('canvas.images', {})).toMatchObject({
      providers: { openai: { ready: false, why: 'Images need an OpenAI API key or a ChatGPT plan: add a key in Settings → Models & Providers, set OPENAI_API_KEY in your shell, or Sign in with Codex in Settings → Models & Providers.' } },
    })
    await daemon.call('settings.set', { key: MODELS_SETTING, value: ['openai/gpt-image-2.6-sunburst'] })
    await expect(daemon.dispatch('canvas.generate', { thread: thread.id, prompt: 'A cat' })).rejects.toThrow(/Sign in with Codex in Settings → Models & Providers/)

    // Signed in with Codex: the plan, the daemon making the request (no token handed over).
    await providers({ 'openai-codex': CODEX })
    expect(await daemon.call('canvas.images', {})).toMatchObject({ providers: { openai: { ready: true } } })
    const codex = await make('A cat')
    expect(Object.keys(codex)).toEqual(['codex'])
    expect(JSON.stringify(codex)).not.toContain(CODEX.access)

    // Any OpenAI key wins over it: the environment's, then Settings → Models & Providers', then Canvas's own.
    vi.stubEnv('OPENAI_API_KEY', 'sk-env')
    expect(await make('A bird')).toEqual({ key: 'sk-env' })
    await providers({ openai: { type: 'api_key', key: 'sk-provider' }, 'openai-codex': CODEX })
    expect(await make('A fox')).toEqual({ key: 'sk-provider' })
    await daemon.dispatch('secrets.set', { key: KEY_SETTING, value: 'sk-canvas' })
    expect(await make('A dog')).toEqual({ key: 'sk-canvas' })
  })

  it("says the login shell didn't answer, rather than that there's no key; finds the key there once it does", async () => {
    const gen = generator()
    const shell: { answers: boolean } = { answers: false }
    daemon = await testDaemon({
      extensions: [canvasExtension({ generate: gen.generate })],
      loginEnv: async () => shell.answers ? { env: { OPENAI_API_KEY: 'sk-shell' } } : { error: "Couldn't read your login shell's environment (/bin/zsh): it didn't answer within 5s" },
    })
    const thread = await daemon.thread('Cats')
    const why = "Couldn't read your login shell's environment (/bin/zsh): it didn't answer within 5s, so OPENAI_API_KEY couldn't be looked for there. Add an OpenAI API key in Settings → Models & Providers, Sign in with Codex there, or try again."
    expect(await daemon.call('canvas.images', {})).toMatchObject({ providers: { openai: { ready: false, why } } })
    await daemon.call('settings.set', { key: MODELS_SETTING, value: ['openai/gpt-image-2.6-sunburst'] })
    await expect(daemon.dispatch('canvas.generate', { thread: thread.id, prompt: 'A cat' })).rejects.toThrow(why)

    // A failed read is tried again by the next to ask.
    shell.answers = true
    expect(await daemon.call('canvas.images', {})).toMatchObject({ providers: { openai: { ready: true } } })
    await daemon.dispatch('canvas.generate', { thread: thread.id, prompt: 'A cat' })
    await daemon.until(() => gen.asked.length === 1, 'the cat asked for')
    expect(gen.asked[0]).toMatchObject({ auth: { key: 'sk-shell' } })
  })

  it('fans out n > 1 prompts into distinct labeled variants and calls the generator n times with n: 1', async () => {
    const gen = generator()
    const diversifyCalls: { prompt: string; n: number; hasInputs: boolean }[] = []
    daemon = await testDaemon({
      extensions: [canvasExtension({
        generate: gen.generate,
        diversify: async (req) => {
          diversifyCalls.push({ prompt: req.prompt, n: req.n, hasInputs: req.hasInputs })
          return [
            { label: 'Warm ink wash', prompt: 'Warm sepia ink wash of a lighthouse at dusk' },
            { label: 'Bold geometric', prompt: 'Mid-century bold geometric poster of a lighthouse' },
            { label: 'Moody woodcut', prompt: 'High-contrast moody woodcut print of a stormy lighthouse' },
          ]
        },
      })],
    })
    await daemon.dispatch('secrets.set', { key: KEY_SETTING, value: 'sk-test' })
    const thread = await daemon.thread('Lighthouses')
    const canvas = await daemon.watch<Canvas>(CANVAS, { scope: thread.id })

    const made = await daemon.dispatch<{ round: string; frames: string[] }>('canvas.generate', { thread: thread.id, prompt: 'A lighthouse', n: 3 })
    expect(made).toEqual({ round: 'r1', prompt: 'r1-p', frames: ['r1a', 'r1b', 'r1c'] })
    await canvas.until((c) => Boolean(c.rounds[0]?.frames.every((f) => f.snapshot)))

    expect(diversifyCalls).toEqual([{ prompt: 'A lighthouse', n: 3, hasInputs: false }])
    expect(gen.asked).toHaveLength(3)
    expect(gen.asked.every((r) => r.n === 1)).toBe(true)
    expect(gen.asked.map((r) => r.prompt)).toEqual([
      'Warm sepia ink wash of a lighthouse at dusk',
      'Mid-century bold geometric poster of a lighthouse',
      'High-contrast moody woodcut print of a stormy lighthouse',
    ])
    expect(canvas.value!.rounds[0]!.frames.map((f) => [f.id, f.label, f.prompt])).toEqual([
      ['r1a', 'Warm ink wash', 'Warm sepia ink wash of a lighthouse at dusk'],
      ['r1b', 'Bold geometric', 'Mid-century bold geometric poster of a lighthouse'],
      ['r1c', 'Moody woodcut', 'High-contrast moody woodcut print of a stormy lighthouse'],
    ])
  })

  it('uses explicit variants on canvas_generate without calling prompt fan-out', async () => {
    const gen = generator()
    let diversifyCalled = 0
    daemon = await testDaemon({
      extensions: [canvasExtension({
        generate: gen.generate,
        diversify: async () => { diversifyCalled++; return [] },
      })],
      model: [
        callTool('canvas_generate', {
          prompt: 'App icon concepts',
          variants: [
            { label: 'Flat badge', prompt: 'Minimal flat vector app icon badge on cream' },
            { label: 'Glass tile', prompt: 'Translucent frosted glass app icon on dark slate' },
          ],
        }),
        say('Two concepts ready.'),
      ],
    })
    await daemon.dispatch('secrets.set', { key: KEY_SETTING, value: 'sk-test' })
    const thread = await daemon.thread('Icons')
    const canvas = await daemon.watch<Canvas>(CANVAS, { scope: thread.id })
    await canvas.until((c) => Boolean(c.rounds[0]?.frames.every((f) => f.snapshot)))
    await daemon.idle(thread)

    expect(diversifyCalled).toBe(0)
    expect(gen.asked).toHaveLength(2)
    expect(gen.asked.every((r) => r.n === 1)).toBe(true)
    expect(canvas.value!.rounds[0]!.frames.map((f) => [f.id, f.label, f.prompt])).toEqual([
      ['r1a', 'Flat badge', 'Minimal flat vector app icon badge on cream'],
      ['r1b', 'Glass tile', 'Translucent frosted glass app icon on dark slate'],
    ])
  })

  it('fills frames progressively and isolates per-frame failures', async () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      let count = 0
      daemon = await testDaemon({
        extensions: [canvasExtension({
          diversify: async () => [
            { label: 'First', prompt: 'First variant' },
            { label: 'Second', prompt: 'Second variant' },
            { label: 'Third', prompt: 'Third variant' },
          ],
          generate: async (req) => {
            count++
            if (req.prompt === 'Second variant') throw new Error('Safety filter triggered')
            if (req.prompt === 'Third variant') await new Promise((r) => setTimeout(r, 40))
            return [Buffer.from(png(30, 20))]
          },
        })],
      })
      await daemon.dispatch('secrets.set', { key: KEY_SETTING, value: 'sk-test' })
      const thread = await daemon.thread('Progressive')
      const canvas = await daemon.watch<Canvas>(CANVAS, { scope: thread.id })

      await daemon.dispatch('canvas.generate', { thread: thread.id, prompt: 'Three tries', n: 3 })
      // First frame lands before the third finishes.
      await canvas.until((c) => Boolean(c.rounds[0]?.frames[0]?.snapshot))
      await canvas.until((c) => Boolean(c.rounds[0]?.frames.every((f) => !isCapturing(f))))

      expect(count).toBe(3)
      const [a, b, c] = canvas.value!.rounds[0]!.frames
      expect(a!.snapshot).toBeTruthy()
      expect(a!.error).toBeUndefined()
      expect(b!.snapshot).toBeUndefined()
      expect(b!.error).toBe('Safety filter triggered')
      expect(c!.snapshot).toBeTruthy()
      expect(c!.error).toBeUndefined()
    } finally {
      errSpy.mockRestore()
    }
  })

  it('says what went wrong making an image, on its frames and to the agent', async () => {
    daemon = await testDaemon({
      extensions: [canvasExtension({ generate: generator('Your prompt was rejected.').generate })],
      model: [callTool('canvas_generate', { prompt: 'Something' }), say('Oh.')],
    })
    await daemon.dispatch('secrets.set', { key: KEY_SETTING, value: 'sk-test' })
    const thread = await daemon.thread('Make something')
    const [call] = await daemon.toolCalls(thread)
    expect(call!.result).toMatchObject({ isError: true, text: expect.stringContaining('Your prompt was rejected.') })
    const canvas = await daemon.watch<Canvas>(CANVAS, { scope: thread.id })
    await canvas.until((c) => Boolean(c.rounds[0]?.frames[0]?.error))
    expect(canvas.value!.rounds[0]!.frames[0]).toMatchObject({ state: { kind: 'failed', error: 'Your prompt was rejected.' }, error: 'Your prompt was rejected.' })
  })

  describe('on the ChatGPT plan, signed in with Codex', () => {
    /** The route, and OpenAI's token endpoint, stood in for: each request heard; the route answers `answer`. */
    function route(answer: (url: string, body: Record<string, unknown>) => Response) {
      const heard: { url: string; headers: Record<string, string>; body: string }[] = []
      const real = globalThis.fetch
      vi.stubGlobal('fetch', async (input: string | URL | Request, init: RequestInit = {}) => {
        const url = String(input instanceof Request ? input.url : input)
        if (!url.startsWith('https://chatgpt.com/') && !url.startsWith('https://auth.openai.com/')) return real(input, init)
        const body = init.body instanceof URLSearchParams ? init.body.toString() : String(init.body ?? '')
        heard.push({ url, headers: Object.fromEntries(new Headers(init.headers).entries()), body })
        if (url === 'https://auth.openai.com/oauth/token') {
          return Response.json({ access_token: jwt('account-1', 'renewed'), refresh_token: 'refresh-2', expires_in: 3600 })
        }
        return answer(url, JSON.parse(body) as Record<string, unknown>)
      })
      return heard
    }
    const images = (n: number) => Response.json({ created: 1, data: Array.from({ length: n }, () => ({ b64_json: Buffer.from(png(30, 20)).toString('base64') })) })

    it('makes images and edits on its route, as the Codex CLI asks them', async () => {
      const heard = route((_url, body) => images(Number(body.n)))
      daemon = await testDaemon({ extensions: [canvasExtension()] })
      await writeFile(join(daemon.dataDir, 'auth.json'), JSON.stringify({ 'openai-codex': CODEX }))
      const thread = await daemon.thread('Cats')
      const canvas = await daemon.watch<Canvas>(CANVAS, { scope: thread.id })

      await daemon.dispatch('canvas.generate', { thread: thread.id, prompt: 'A cat', n: 1, quality: 'low' })
      await canvas.until((c) => Boolean(c.rounds[0]?.frames[0]?.snapshot))
      expect(heard).toHaveLength(1)
      expect(heard[0]!.url).toBe('https://chatgpt.com/backend-api/codex/images/generations')
      expect(heard[0]!.headers).toMatchObject({ authorization: `Bearer ${CODEX.access}`, 'chatgpt-account-id': 'account-1', originator: 'codex_cli_rs', 'content-type': 'application/json' })
      expect(JSON.parse(heard[0]!.body)).toEqual({ model: 'gpt-image-2', prompt: 'A cat', n: 1, size: '1024x1024', quality: 'low' })
      expect(canvas.value!.rounds[0]!.frames[0]).toMatchObject({ viewport: { width: 30, height: 20 } })

      // From a frame: an edit, its picture a data URL — each variant sent as an independent n: 1 edit call.
      await daemon.dispatch('canvas.generate', { thread: thread.id, prompt: 'As a sketch', from: ['r1a'], n: 2, quality: 'medium' })
      await canvas.until((c) => Boolean(c.rounds[1]?.frames.every((f) => f.snapshot)))
      expect(heard).toHaveLength(3)
      for (const req of heard.slice(1)) {
        expect(req.url).toBe('https://chatgpt.com/backend-api/codex/images/edits')
        const edit = JSON.parse(req.body) as { images: { image_url: string }[] }
        expect(edit).toMatchObject({ model: 'gpt-image-2', prompt: 'As a sketch', n: 1, size: '1024x1024', quality: 'medium' })
        expect(edit.images).toHaveLength(1)
        expect(Buffer.from(edit.images[0]!.image_url.replace(/^data:image\/png;base64,/, ''), 'base64').equals(Buffer.from(png(30, 20)))).toBe(true)
      }
    })

    it('renews an expired sign-in first, and keeps it', async () => {
      const heard = route(() => images(1))
      daemon = await testDaemon({ extensions: [canvasExtension()] })
      await writeFile(join(daemon.dataDir, 'auth.json'), JSON.stringify({ 'openai-codex': { ...CODEX, expires: Date.now() - 1000 } }))
      const thread = await daemon.thread('Cats')
      const canvas = await daemon.watch<Canvas>(CANVAS, { scope: thread.id })
      await daemon.dispatch('canvas.generate', { thread: thread.id, prompt: 'A cat' })
      await canvas.until((c) => Boolean(c.rounds[0]?.frames[0]?.snapshot))

      expect(heard.map((h) => h.url)).toEqual(['https://auth.openai.com/oauth/token', 'https://chatgpt.com/backend-api/codex/images/generations'])
      expect(new URLSearchParams(heard[0]!.body).get('refresh_token')).toBe('refresh-1')
      expect(heard[1]!.headers.authorization).toBe(`Bearer ${jwt('account-1', 'renewed')}`)
      const kept = JSON.parse(await readFile(join(daemon.dataDir, 'auth.json'), 'utf8'))['openai-codex']
      expect(kept).toMatchObject({ type: 'oauth', access: jwt('account-1', 'renewed'), refresh: 'refresh-2', accountId: 'account-1' })
    })

    it("shows the route's words on the frame: the Free plan, a limit", async () => {
      const limit = () => new Response(JSON.stringify({ error: { message: "You've hit your image limit. Try again later.", code: 'rate_limit_exceeded' } }), { status: 429 })
      const said = [
        new Response(JSON.stringify({ detail: 'Image generation is not available on the Free plan.' }), { status: 403, headers: { 'content-type': 'application/json' } }),
        limit(),
        limit(),
        limit(),
      ]
      route(() => said.shift()!)
      daemon = await testDaemon({ extensions: [canvasExtension({ retry: { delays: [0, 0] } })] })
      await writeFile(join(daemon.dataDir, 'auth.json'), JSON.stringify({ 'openai-codex': CODEX }))
      const thread = await daemon.thread('Cats')
      const canvas = await daemon.watch<Canvas>(CANVAS, { scope: thread.id })
      await daemon.dispatch('canvas.generate', { thread: thread.id, prompt: 'A cat' })
      await canvas.until((c) => Boolean(c.rounds[0]?.frames[0]?.error))
      expect(canvas.value!.rounds[0]!.frames[0]!.error).toBe('Image generation is not available on the Free plan.')
      await daemon.dispatch('canvas.generate', { thread: thread.id, prompt: 'A dog' })
      await canvas.until((c) => Boolean(c.rounds[1]?.frames[0]?.error))
      expect(canvas.value!.rounds[1]!.frames[0]!.error).toBe("You've hit your image limit. Try again later.")
    })

    it('retries 429 responses on the Codex route and succeeds when the retry lands', async () => {
      let calls = 0
      const waited: number[] = []
      route(() => {
        calls++
        if (calls === 1) return new Response(JSON.stringify({ error: { message: 'Slow down' } }), { status: 429, headers: { 'retry-after': '1' } })
        return images(1)
      })
      daemon = await testDaemon({ extensions: [canvasExtension({ retry: { delays: [10, 20], wait: async (ms) => { waited.push(ms) } } })] })
      await writeFile(join(daemon.dataDir, 'auth.json'), JSON.stringify({ 'openai-codex': CODEX }))
      const thread = await daemon.thread('Cats')
      const canvas = await daemon.watch<Canvas>(CANVAS, { scope: thread.id })
      await daemon.dispatch('canvas.generate', { thread: thread.id, prompt: 'A cat' })
      await canvas.until((c) => Boolean(c.rounds[0]?.frames[0]?.snapshot))
      expect(calls).toBe(2)
      expect(waited).toEqual([1000])
    })

    it('caps Codex image requests to 2 concurrent calls', async () => {
      let active = 0
      let peak = 0
      const real = globalThis.fetch
      vi.stubGlobal('fetch', async (input: string | URL | Request, init: RequestInit = {}) => {
        const url = String(input instanceof Request ? input.url : input)
        if (!url.startsWith('https://chatgpt.com/')) return real(input, init)
        active++
        peak = Math.max(peak, active)
        await new Promise((r) => setTimeout(r, 30))
        active--
        return images(1)
      })
      daemon = await testDaemon({ extensions: [canvasExtension()] })
      await writeFile(join(daemon.dataDir, 'auth.json'), JSON.stringify({ 'openai-codex': CODEX }))
      const thread = await daemon.thread('Cats')
      const canvas = await daemon.watch<Canvas>(CANVAS, { scope: thread.id })
      await daemon.dispatch('canvas.generate', { thread: thread.id, prompt: 'A cat', n: 4 })
      await canvas.until((c) => Boolean(c.rounds[0]?.frames.every((f) => f.snapshot)))
      expect(peak).toBe(2)
    })

    it("says to sign in again when the sign-in can't be renewed", async () => {
      const real = globalThis.fetch
      vi.stubGlobal('fetch', async (input: string | URL | Request, init?: RequestInit) => {
        const url = String(input instanceof Request ? input.url : input)
        if (url === 'https://auth.openai.com/oauth/token') return new Response('{"error":"invalid_grant"}', { status: 400 })
        if (url.startsWith('https://chatgpt.com/')) throw new Error('asked the route with an expired token')
        return real(input, init)
      })
      daemon = await testDaemon({ extensions: [canvasExtension()] })
      await writeFile(join(daemon.dataDir, 'auth.json'), JSON.stringify({ 'openai-codex': { ...CODEX, expires: Date.now() - 1000 } }))
      const thread = await daemon.thread('Cats')
      const canvas = await daemon.watch<Canvas>(CANVAS, { scope: thread.id })
      await daemon.dispatch('canvas.generate', { thread: thread.id, prompt: 'A cat' })
      await canvas.until((c) => Boolean(c.rounds[0]?.frames[0]?.error))
      expect(canvas.value!.rounds[0]!.frames[0]!.error).toMatch(/^Codex \(ChatGPT plan\)'s sign-in couldn't be renewed \(.*invalid_grant.*\): sign in again in Settings → Models & Providers$/)
    })
  })
})

describe("a frame's status", () => {
  it('keeps the last picture through a recapture that fails, until one that works replaces it; taken off, its picture goes', async () => {
    let down = false
    let shot = 0
    daemon = await testDaemon({
      extensions: [canvasExtension()],
      pages: { capture: (_thread, { url, width, height }) => {
        if (down) throw new Error(`${url} didn't load.`)
        shot++
        return { data: b64(png(10 + shot, 10)), mimeType: 'image/png', width, height, url }
      } },
      model: [callTool('canvas_add', { round: { kind: 'Directions' }, frames: [{ url: `${base}/a`, label: 'A' }] }), say('One.')],
    })
    const thread = await daemon.thread('Again')
    const canvas = await daemon.watch<Canvas>(CANVAS, { scope: thread.id })
    await canvas.until((c) => Boolean(c.rounds[0]?.frames[0]?.snapshot))
    const first = canvas.value!.rounds[0]!.frames[0]!
    expect(first.state).toBeUndefined()
    const picture = await daemon.call<{ data: string }>('canvas.snapshot', { thread: thread.id, frame: 'r1a' })

    down = true
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    await expect(daemon.dispatch('canvas.recapture', { thread: thread.id, frame: 'r1a' })).rejects.toThrow("didn't load")
    const failed = canvas.value!.rounds[0]!.frames[0]!
    expect(failed).toMatchObject({ snapshot: first.snapshot, captured: first.captured, state: { kind: 'failed', error: `${base}/a didn't load.` }, error: `${base}/a didn't load.` })
    // What Gunk's export reads of it: a picture still there, and why it wasn't captured again.
    expect(await daemon.call('canvas.snapshot', { thread: thread.id, frame: 'r1a' })).toEqual(picture)
    expect(describeCanvas(canvas.value!)).toContain(`not captured: ${base}/a didn't load.`)

    down = false
    await daemon.dispatch('canvas.recapture', { thread: thread.id, frame: 'r1a' })
    const again = canvas.value!.rounds[0]!.frames[0]!
    expect(again.snapshot).not.toBe(first.snapshot)
    expect([again.state, again.error]).toEqual([undefined, undefined])
    expect(await daemon.call('canvas.snapshot', { thread: thread.id, frame: 'r1a' })).not.toEqual(picture)
    const kept = join(daemon.dataDir, 'extensions', 'canvas', 'snapshots', thread.id)
    expect(await readdir(kept)).toEqual([again.snapshot])

    await daemon.dispatch('canvas.remove', { thread: thread.id, frames: ['r1a'] })
    expect(await readdir(kept)).toEqual([])
    errors.mockRestore()
  })

  it("brings a canvas kept before a status was one value to its shape as it starts, published so, each frame's picture kept", async () => {
    // A canvas as Canvas 1.4 kept it (CANVAS_V 5): statuses as flags, a prompt stopped mid-run, a page stopped mid-recapture.
    const page = (id: string, more: object) => ({ ...frame(id, id.toUpperCase()), snapshot: `${id}-1.png`, captured: 1, ...more })
    const old = {
      v: 5, title: 'old', seq: 0, marks: [],
      rounds: [
        { id: 'r1', n: 1, kind: 'Directions', at: 0, cards: [], frames: [
          page('r1a', {}),
          page('r1b', { error: "didn't load" }),
          page('r1c', { capturing: true }),
          page('r1d', { capturing: true, error: 'the time before' }),
        ] },
        { id: 'r2', n: 2, kind: 'Prompt', at: 0, cards: [],
          frames: [{ id: 'r2a', letter: 'A', label: '', url: '', kind: 'image', viewport: { width: 1024, height: 1024 }, scheme: 'light', prompt: 'Cat', inputs: [], capturing: true }],
          prompt: { id: 'r2-p', text: 'Cat', inputs: [], n: 1, size: { width: 1024, height: 1024 }, quality: 'low', made: 1, running: true, error: 'the run before' } },
        { id: 'r3', n: 3, kind: 'Prompt', at: 0, cards: [], frames: [],
          prompt: { id: 'r3-p', text: 'Dog', inputs: [], n: 1, size: { width: 1024, height: 1024 }, quality: 'low', error: 'No key.' } },
      ],
    }
    // Kept as Canvas 1.4 would have: the same extension, its first start only seeding its state and pictures.
    const real = canvasExtension()
    let seeding = true
    daemon = await testDaemon({ extensions: [{ ...real, setup: (superego) => {
      if (!seeding) return real.setup!(superego)
      const state = superego.state<Json>()
      superego.method('canvas.seed', async (params) => {
        const thread = String(params.thread)
        await state.set(thread, old as Json)
        await mkdir(join(superego.dir, 'snapshots', thread), { recursive: true })
        for (const id of ['r1a', 'r1b', 'r1c', 'r1d']) await writeFile(join(superego.dir, 'snapshots', thread, `${id}-1.png`), png(8, 8))
        return null
      })
    } }] })
    const thread = (await daemon.thread('Before')).id
    await daemon.call('canvas.seed', { thread })
    seeding = false

    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    const canvas = await daemon.watch<Canvas>(CANVAS, { scope: thread })
    await daemon.restart()
    await canvas.until((c) => c.v === CANVAS_V && c.rounds.length === 3)
    const [r1, r2, r3] = canvas.value!.rounds
    expect(r1!.frames.map((f) => [f.id, f.snapshot, f.state, f.error])).toEqual([
      ['r1a', 'r1a-1.png', undefined, undefined],
      ['r1b', 'r1b-1.png', { kind: 'failed', error: "didn't load" }, "didn't load"],
      // A page isn't a run's: left as it was, its picture kept.
      ['r1c', 'r1c-1.png', { kind: 'capturing' }, undefined],
      ['r1d', 'r1d-1.png', { kind: 'capturing' }, undefined],
    ])
    for (const f of r1!.frames) expect('capturing' in f).toBe(false)
    expect(r2!.frames[0]).toMatchObject({ state: { kind: 'failed', error: INTERRUPTED }, error: INTERRUPTED })
    expect(r2!.prompt).toMatchObject({ made: 1, state: { kind: 'failed', error: INTERRUPTED } })
    expect(r3!.prompt!.state).toEqual({ kind: 'failed', error: 'No key.' })
    for (const p of [r2!.prompt!, r3!.prompt!]) expect(['running' in p, 'error' in p]).toEqual([false, false])
    // As Gunk's export reads the board: a frame with a picture has it, and a failed one says why.
    for (const f of r1!.frames) expect(await daemon.call('canvas.snapshot', { thread, frame: f.id })).toMatchObject({ mimeType: 'image/png' })
    expect(r1!.frames.flatMap((f) => f.error ? [[f.id, f.error]] : [])).toEqual([['r1b', "didn't load"]])
    errors.mockRestore()
  })
})

describe('prompts on the canvas', () => {
  it('runs a prompt again after what it made, changed for later runs only; one run at a time; edits while it runs kept', async () => {
    const asked: { prompt: string; inputs: number }[] = []
    let hold: (() => void) | undefined
    daemon = await testDaemon({
      extensions: [canvasExtension({
        diversify: async (req) => Array.from({ length: req.n }, (_, i) => ({ label: `V${i + 1}`, prompt: `${req.prompt} ${i + 1}` })),
        generate: async (req) => {
          asked.push({ prompt: req.prompt, inputs: req.inputs.length })
          if (req.prompt.startsWith('Slow')) await new Promise<void>((done) => { hold = done })
          return [Buffer.from(png(30, 20))]
        },
      })],
      pages: stills().pages,
      model: [
        callTool('canvas_add', { round: { kind: 'Directions' }, frames: [{ url: `${base}/a`, label: 'A' }, { url: `${base}/b`, label: 'B' }] }),
        say('Two.'),
        callTool('canvas_generate', { rerun: 'r2-p', prompt: 'Agent ink', n: 1 }),
        callTool('canvas_read', {}),
        say('Again.'),
      ],
    })
    await daemon.dispatch('secrets.set', { key: KEY_SETTING, value: 'sk-test' })
    const thread = await daemon.thread('Prompts')
    const canvas = await daemon.watch<Canvas>(CANVAS, { scope: thread.id })
    await canvas.until((c) => Boolean(c.rounds[0]?.frames.every((f) => f.snapshot)))
    const round = () => canvas.value!.rounds.find((r) => r.id === 'r2')!

    await daemon.dispatch('canvas.generate', { thread: thread.id, prompt: 'Sketch', from: ['r1a'], n: 2 })
    await canvas.until(() => round().frames.length === 2 && round().frames.every((f) => f.snapshot) && !isRunning(round().prompt!))
    expect(round().prompt).toMatchObject({ id: 'r2-p', text: 'Sketch', inputs: ['r1a'], n: 2, made: 2, model: 'openai/gpt-image-2.6-sunburst' })

    // References and words changed: the next run's; what was made keeps what it was made from. Run, it goes on after them.
    await daemon.dispatch('canvas.editPrompt', { thread: thread.id, prompt: 'r2-p', inputs: ['r1b', 'r1a'], n: 1 })
    const again = await daemon.dispatch<{ frames: string[] }>('canvas.runPrompt', { thread: thread.id, prompt: 'r2-p', text: 'Slow ink' })
    expect(again).toEqual({ frames: ['r2c'] })
    await canvas.until(() => isRunning(round().prompt!) && Boolean(hold))
    // Running: a second run is refused; an edit meanwhile is kept through the run's end.
    await expect(daemon.dispatch('canvas.runPrompt', { thread: thread.id, prompt: 'r2-p' })).rejects.toThrow('r2-p is making images already')
    await daemon.dispatch('canvas.editPrompt', { thread: thread.id, prompt: 'r2-p', text: 'Next time: watercolour', quality: 'high' })
    hold!()
    await canvas.until(() => !isRunning(round().prompt!) && Boolean(round().frames[2]?.snapshot))
    expect(round().frames.map((f) => [f.id, f.prompt, f.inputs])).toEqual([
      ['r2a', 'Sketch 1', ['r1a']], ['r2b', 'Sketch 2', ['r1a']], ['r2c', 'Slow ink', ['r1b', 'r1a']],
    ])
    expect(round().prompt).toMatchObject({ text: 'Next time: watercolour', quality: 'high', inputs: ['r1b', 'r1a'], n: 1, made: 3 })
    expect(failure(round().prompt!)).toBeUndefined()
    expect(asked.map((a) => [a.prompt, a.inputs])).toEqual([['Sketch 1', 1], ['Sketch 2', 1], ['Slow ink', 2]])

    // The agent runs it again, changed first; and reads it.
    await daemon.send(thread, 'Once more')
    await daemon.idle(thread)
    expect(round().frames.map((f) => f.id)).toEqual(['r2a', 'r2b', 'r2c', 'r2d'])
    expect(round().frames[3]).toMatchObject({ prompt: 'Agent ink', inputs: ['r1b', 'r1a'] })
    const calls = await daemon.toolCalls(thread)
    expect(calls.find((c) => c.name === 'canvas_generate')!.result?.text).toContain('Made r2d in round 2, from prompt r2-p.')
    expect(calls.find((c) => c.name === 'canvas_read')!.result?.text).toContain('Prompt r2-p: "Agent ink" from r1b, r1a, 1 image, 1024x1024, high')
  })

  it('keeps a prompt that could not run, saying why, to run again once it can; says when a run made nothing', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    let fail = true
    vi.stubEnv('OPENAI_API_KEY', '')
    daemon = await testDaemon({
      extensions: [canvasExtension({ generate: async () => { if (fail) throw new Error('Rejected.'); return [Buffer.from(png(30, 20))] } })],
      loginEnv: async () => ({ env: {} }),
    })
    const thread = await daemon.thread('Retry')
    const canvas = await daemon.watch<Canvas>(CANVAS, { scope: thread.id })
    // Nothing signed in, so no models set up: it says what to do.
    await expect(daemon.dispatch('canvas.generate', { thread: thread.id, prompt: 'A cat' })).rejects.toThrow(/No image models are set up here: add an OpenAI, Google or OpenRouter key in Settings → Models & Providers/)
    await canvas.until((c) => Boolean(c.rounds[0]?.prompt && failure(c.rounds[0].prompt)))
    expect(canvas.value!.rounds[0]).toMatchObject({ frames: [], prompt: { id: 'r1-p', text: 'A cat', state: { kind: 'failed', error: expect.stringContaining('No image models are set up here') } } })
    // Set up, but its provider not signed in: why not, on the prompt.
    await daemon.call('settings.set', { key: MODELS_SETTING, value: ['openai/gpt-image-2.6-sunburst'] })
    await expect(daemon.dispatch('canvas.runPrompt', { thread: thread.id, prompt: 'r1-p' })).rejects.toThrow(/Images need an OpenAI API key/)
    await canvas.until((c) => Boolean(c.rounds[0]?.prompt && failure(c.rounds[0].prompt)?.startsWith('Images need')))

    await daemon.dispatch('secrets.set', { key: KEY_SETTING, value: 'sk-test' })
    await daemon.dispatch('canvas.runPrompt', { thread: thread.id, prompt: 'r1-p' })
    await canvas.until((c) => failure(c.rounds[0]!.prompt!) === 'None of its images could be made: Rejected.')
    expect(canvas.value!.rounds[0]!.frames).toMatchObject([{ id: 'r1a', error: 'Rejected.' }])
    fail = false
    await daemon.dispatch('canvas.runPrompt', { thread: thread.id, prompt: 'r1-p' })
    await canvas.until((c) => Boolean(c.rounds[0]!.frames[1]?.snapshot) && !isRunning(c.rounds[0]!.prompt!))
    expect(failure(canvas.value!.rounds[0]!.prompt!)).toBeUndefined()
    expect(canvas.value!.rounds[0]!.frames.map((f) => [f.id, Boolean(f.snapshot)])).toEqual([['r1a', false], ['r1b', true]])
    await expect(daemon.dispatch('canvas.runPrompt', { thread: thread.id, prompt: 'r9-p' })).rejects.toThrow('No prompt r9-p on the canvas.')
    await expect(daemon.dispatch('canvas.editPrompt', { thread: thread.id, prompt: 'r1-p', inputs: ['r9z'] })).rejects.toThrow('No frame r9z on the canvas.')
    expect(errors).toHaveBeenCalled()
    errors.mockRestore()
  })

  it('says a run the daemon stopped in was interrupted, on its prompt and its images, and runs again after', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    let held = true
    daemon = await testDaemon({
      extensions: [canvasExtension({ generate: async (_req, signal) => {
        if (held) await new Promise((_, fail) => signal.addEventListener('abort', () => fail(new Error('aborted'))))
        return [Buffer.from(png(30, 20))]
      } })],
    })
    await daemon.dispatch('secrets.set', { key: KEY_SETTING, value: 'sk-test' })
    const thread = await daemon.thread('Stopped')
    const canvas = await daemon.watch<Canvas>(CANVAS, { scope: thread.id })
    await daemon.dispatch('canvas.generate', { thread: thread.id, prompt: 'A cat' })
    await canvas.until((c) => Boolean(c.rounds[0]?.prompt && isRunning(c.rounds[0].prompt) && isCapturing(c.rounds[0].frames[0]!)))

    await daemon.restart({ model: [callTool('canvas_read', {}), say('Read.')] })
    await canvas.until((c) => failure(c.rounds[0]!.prompt!) === INTERRUPTED)
    expect(canvas.value!.rounds[0]!.prompt!.state).toEqual({ kind: 'failed', error: INTERRUPTED })
    expect(canvas.value!.rounds[0]!.frames[0]).toMatchObject({ id: 'r1a', state: { kind: 'failed', error: INTERRUPTED }, error: INTERRUPTED })
    expect(errors).toHaveBeenCalledWith(expect.stringContaining('interrupted before they were made: r1-p, r1a'))
    await daemon.send(thread, 'What is there?')
    await daemon.idle(thread)
    const read = (await daemon.toolCalls(thread)).find((c) => c.name === 'canvas_read')!.result!.text
    expect(read).toContain(`last run: ${INTERRUPTED}`)
    expect(read).toContain(`not made: ${INTERRUPTED}`)
    expect(read).not.toContain('making')

    held = false
    await daemon.dispatch('canvas.runPrompt', { thread: thread.id, prompt: 'r1-p' })
    await canvas.until((c) => Boolean(c.rounds[0]!.frames[1]?.snapshot) && !isRunning(c.rounds[0]!.prompt!))
    expect(failure(canvas.value!.rounds[0]!.prompt!)).toBeUndefined()
    errors.mockRestore()
  })

  it("never gives a new round the id of one taken off, so a run still finishing there can't touch it", async () => {
    let release: (() => void) | undefined
    daemon = await testDaemon({ extensions: [canvasExtension({ generate: async (req) => {
      if (req.prompt === 'Slow') await new Promise<void>((done) => { release = done })
      return [Buffer.from(png(30, 20))]
    } })] })
    await daemon.dispatch('secrets.set', { key: KEY_SETTING, value: 'sk-test' })
    const thread = await daemon.thread('Ids')
    const canvas = await daemon.watch<Canvas>(CANVAS, { scope: thread.id })
    await daemon.dispatch('canvas.generate', { thread: thread.id, prompt: 'Slow' })
    await daemon.until(() => Boolean(release), 'the slow run begun')
    // The newest round, running, taken off whole: the next round is r2, its prompt r2-p.
    await daemon.dispatch('canvas.remove', { thread: thread.id, frames: ['r1-p', 'r1a'] })
    await canvas.until((c) => c.rounds.length === 0)
    expect(await daemon.dispatch('canvas.generate', { thread: thread.id, prompt: 'Quick' })).toMatchObject({ round: 'r2', prompt: 'r2-p', frames: ['r2a'] })
    await canvas.until((c) => Boolean(c.rounds[0]?.frames[0]?.snapshot) && !isRunning(c.rounds[0]!.prompt!))
    // The old run finishes: nothing of it comes back, and the new prompt is as it was.
    release!()
    await new Promise((r) => setTimeout(r, 50))
    const before = canvas.value!
    await daemon.dispatch('canvas.editPrompt', { thread: thread.id, prompt: 'r2-p', quality: 'high' })
    await canvas.until((c) => c.rounds[0]!.prompt!.quality === 'high')
    expect(canvas.value!.rounds.map((r) => r.id)).toEqual(['r2'])
    expect(canvas.value!.rounds[0]!.prompt).toEqual({ ...before.rounds[0]!.prompt, quality: 'high' })
    expect(canvas.value!.last).toBe(2)
    // An added image's round, after: r3.
    expect(await daemon.dispatch('canvas.addImages', { thread: thread.id, images: [{ data: PNG }] })).toMatchObject({ round: 'r3' })
  })

  it('duplicates a prompt without its images; takes a prompt off leaving its images, and a reference off its prompts', async () => {
    daemon = await testDaemon({ extensions: [canvasExtension({ generate: async () => [Buffer.from(png(30, 20))] })], pages: stills().pages,
      model: [callTool('canvas_add', { round: { kind: 'Directions' }, frames: [{ url: `${base}/a`, label: 'A' }] }), say('One.')] })
    await daemon.dispatch('secrets.set', { key: KEY_SETTING, value: 'sk-test' })
    const thread = await daemon.thread('Copies')
    const canvas = await daemon.watch<Canvas>(CANVAS, { scope: thread.id })
    await canvas.until((c) => Boolean(c.rounds[0]?.frames[0]?.snapshot))
    await daemon.dispatch('canvas.generate', { thread: thread.id, prompt: 'Sketch', from: ['r1a'], quality: 'medium' })
    await canvas.until((c) => Boolean(c.rounds[1]?.frames[0]?.snapshot) && !isRunning(c.rounds[1]!.prompt!))

    expect(await daemon.dispatch('canvas.duplicatePrompt', { thread: thread.id, prompt: 'r2-p' })).toEqual({ round: 'r3', prompt: 'r3-p' })
    await canvas.until((c) => c.rounds.length === 3)
    expect(canvas.value!.rounds[2]).toMatchObject({ kind: 'Prompt', frames: [], prompt: { id: 'r3-p', text: 'Sketch', inputs: ['r1a'], quality: 'medium' } })

    await daemon.dispatch('canvas.remove', { thread: thread.id, frames: ['r2-p', 'r1a'] })
    await canvas.until((c) => c.rounds.length === 2)
    expect(canvas.value!.rounds.map((r) => r.id)).toEqual(['r2', 'r3'])
    expect(canvas.value!.rounds[0]!.prompt).toBeUndefined()
    expect(canvas.value!.rounds[0]!.frames).toMatchObject([{ id: 'r2a', prompt: 'Sketch', inputs: ['r1a'] }])
    expect(canvas.value!.rounds[1]!.prompt!.inputs).toEqual([])
  })
})

describe('images the user drops or pastes', () => {

  it('puts them where they were dropped or pasted, kept as they came, served as their type, read and prompted from', async () => {
    const gen = generator()
    daemon = await testDaemon({
      extensions: [canvasExtension({ generate: gen.generate })],
      model: [say('Drop them in.'), callTool('canvas_read', {}), callTool('canvas_generate', { prompt: 'In this style', from: ['r1b'] }), say('Done.')],
    })
    await daemon.dispatch('secrets.set', { key: KEY_SETTING, value: 'sk-test' })
    const thread = await daemon.thread('References')
    const canvas = await daemon.watch<Canvas>(CANVAS, { scope: thread.id })

    // Dropped: three at once, each its own kind, the size its header gives (not the one said), the type its bytes are.
    const dropped = await daemon.dispatch<{ round: string; frames: string[] }>('canvas.addImages', {
      thread: thread.id, at: { x: 100, y: 200 },
      images: [
        { data: b64(png(64, 40)), mimeType: 'image/png', name: 'mood board.png', width: 1, height: 1 },
        { data: b64(jpeg(300, 200)), mimeType: 'image/png', name: 'photo.JPG' },
        { data: b64(webp(120, 90)), name: 'icon.webp' },
      ],
    })
    expect(dropped).toEqual({ round: 'r1', frames: ['r1a', 'r1b', 'r1c'] })
    await canvas.until((c) => Boolean(c.rounds[0]?.frames.every((f) => f.snapshot)))
    const round = canvas.value!.rounds[0]!
    expect(canvas.value!.title).toBe('images')
    expect(round).toMatchObject({ id: 'r1', n: 1, kind: 'Added images' })
    expect(round.frames.map((f) => [f.id, f.label, f.kind, f.added, f.url, f.viewport, f.state, f.snapshot?.split('.').pop()])).toEqual([
      ['r1a', 'mood board', 'image', true, '', { width: 64, height: 40 }, undefined, 'png'],
      ['r1b', 'photo', 'image', true, '', { width: 300, height: 200 }, undefined, 'jpg'],
      ['r1c', 'icon', 'image', true, '', { width: 120, height: 90 }, undefined, 'webp'],
    ])
    expect(round.frames[0]!.pos).toEqual({ x: 68, y: 180, w: 64 })
    expect(round.frames[0]!.snapshot).toMatch(/^r1a-\d+\.png$/)
    const served = async (frame: string) => daemon!.call<{ data: string; mimeType: string }>('canvas.snapshot', { thread: thread.id, frame })
    expect(await served('r1a')).toEqual({ data: b64(png(64, 40)), mimeType: 'image/png', whole: true })
    expect(await served('r1b')).toEqual({ data: b64(jpeg(300, 200)), mimeType: 'image/jpeg', whole: true })
    expect((await served('r1c')).mimeType).toBe('image/webp')

    // Pasted, with no name: a GIF, in the middle of the view; then more after the first drop's.
    await daemon.dispatch('canvas.addImages', { thread: thread.id, centre: { x: 5000, y: 5000 }, images: [{ data: b64(gif(50, 50)) }] })
    await daemon.dispatch('canvas.addImages', { thread: thread.id, round: 'r1', images: [{ data: b64(png(10, 10)), name: 'dot.png' }] })
    await canvas.until((c) => c.rounds.length === 2 && c.rounds.every((r) => r.frames.every((f) => f.snapshot)))
    expect(canvas.value!.rounds[1]!.frames[0]).toMatchObject({ id: 'r2a', label: 'Pasted image', pos: { x: 4975, y: 4975, w: 50 } })
    expect((await served('r2a')).mimeType).toBe('image/gif')
    expect(canvas.value!.rounds[0]!.frames.map((f) => f.id)).toEqual(['r1a', 'r1b', 'r1c', 'r1d'])

    // What the agent reads of them, and makes an image from one: the JPEG goes as a JPEG.
    await daemon.send(thread, 'Look at these')
    await daemon.idle(thread)
    const calls = await daemon.toolCalls(thread)
    const read = calls.find((c) => c.name === 'canvas_read')!.result!.text
    expect(read).toContain('Round 1: Added images')
    expect(read).toContain('- r1b B image the user added "photo" 300x200, picture')
    expect(read).toContain('- r2a A image the user added "Pasted image" 50x50, picture')
    expect(calls.find((c) => c.name === 'canvas_generate')!.result).toMatchObject({ isError: false, text: expect.stringContaining('in round 3, from prompt r3-p') })
    expect(gen.types).toEqual([['image/jpeg']])

    // A GIF isn't something OpenAI makes images from: said, on its prompt too (kept, to change and run again), and no image begun.
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    await expect(daemon.dispatch('canvas.generate', { thread: thread.id, prompt: 'Like this', from: ['r2a'] })).rejects.toThrow('r2a is a GIF: images are made from PNG, JPEG or WebP pictures.')
    await canvas.until((c) => Boolean(c.rounds[3]?.prompt && failure(c.rounds[3].prompt)))
    expect(canvas.value!.rounds[3]).toMatchObject({ id: 'r4', frames: [], prompt: { inputs: ['r2a'], state: { kind: 'failed', error: 'r2a is a GIF: images are made from PNG, JPEG or WebP pictures.' } } })
    expect(canvas.value!.rounds[3]!.prompt!.state?.kind).not.toBe('running')
    expect(errors).toHaveBeenCalledWith(expect.stringContaining('r2a is a GIF'))
    errors.mockRestore()

    // Marked and sent: where it came from is its name.
    const marked = { ...canvas.value!, marks: [mark('m1', { kind: 'note', x: 0.5, y: 0.5 }, 'This palette', 'pending', 'r1a')] }
    expect(outbox(marked, { picture: false })!.payload.marks[0]!.on).toMatchObject({ id: 'r1a', name: 'mood board', source: { added: { name: 'mood board', size: '64x40' } } })
    expect(describeMark(marked, marked.marks[0]!)).toBe('On “mood board” (round 1), 50% across and 50% down: “This palette”')
    expect(askText(marked, { prompt: 'More like it', from: ['r1a'], n: 2 })).toContain('- r1a “mood board”: an image the user added (64x40)')
    await expect(daemon.dispatch('canvas.recapture', { thread: thread.id, frame: 'r1a' })).rejects.toThrow('r1a is an image you added, not a page.')

    // Taken off, its file goes too.
    await daemon.dispatch('canvas.remove', { thread: thread.id, frames: ['r1b'] })
    await expect(served('r1b')).rejects.toThrow(/No picture of r1b/)
  })

  it('serves a large one at about the size the pane draws it, made where it is kept, and whole to save, copy or send', async () => {
    daemon = await testDaemon({ extensions: [canvasExtension()] })
    const thread = await daemon.thread('A big one')
    const canvas = await daemon.watch<Canvas>(CANVAS, { scope: thread.id })
    const big = png(3000, 2000)
    await daemon.dispatch('canvas.addImages', { thread: thread.id, images: [{ data: b64(big), name: 'big.png' }] })
    await canvas.until((c) => Boolean(c.rounds[0]?.frames[0]?.snapshot))
    type Shot = { data: string; mimeType: string; width?: number; height?: number; whole: boolean }
    const served = (size?: number) => daemon!.call<Shot>('canvas.snapshot', { thread: thread.id, frame: 'r1a', ...(size ? { size } : {}) })

    // Drawn 200 pixels wide, it's read 256 wide; 1500, 2048; past that, and saved, copied or sent (no size), whole.
    const small = await served(200)
    expect({ ...small, data: undefined }).toEqual({ data: undefined, mimeType: 'image/png', width: 256, height: 171, whole: false })
    expect(Buffer.from(small.data, 'base64').length).toBeLessThan(big.length)
    expect(await served(1500)).toMatchObject({ width: 2048, height: 1365, whole: false })
    expect(await served(3000)).toEqual({ data: b64(big), mimeType: 'image/png', width: 3000, height: 2000, whole: true })
    expect(await served()).toEqual({ data: b64(big), mimeType: 'image/png', whole: true })

    // Kept in the extension's folder by its content and size; taken off, they go with it.
    const dir = join(daemon.dataDir, 'extensions', 'canvas', 'sizes')
    expect((await readdir(dir)).map((n) => n.replace(/^[0-9a-f]+-/, '')).sort()).toEqual(['2048.png', '256.png'])
    await daemon.dispatch('canvas.remove', { thread: thread.id, frames: ['r1a'] })
    expect(await readdir(dir)).toEqual([])
  })

  it("says which won't do, and adds none of them then", async () => {
    daemon = await testDaemon({ extensions: [canvasExtension({ generate: generator().generate })] })
    const thread = await daemon.thread('References')
    const add = (images: object[], more: object = {}) => daemon!.dispatch('canvas.addImages', { thread: thread.id, images, ...more })
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"/>').toString('base64')
    await expect(add([{ data: b64(png(5, 5)), name: 'ok.png' }, { data: svg, name: 'logo.svg' }])).rejects.toThrow("“logo.svg” isn't a PNG, JPEG, WebP or GIF (it's SVG).")
    await expect(add([{ data: Buffer.from('hello').toString('base64'), mimeType: 'image/png' }])).rejects.toThrow("The pasted image isn't a PNG, JPEG, WebP or GIF.")
    await expect(add([{ data: b64(png(5, 5)) }], { round: 'r7' })).rejects.toThrow('No round r7 of added images to add to.')
    await expect(add([])).rejects.toThrow()
    expect(await daemon.watch<Canvas>(CANVAS, { scope: thread.id }).then((w) => w.value)).toEqual(EMPTY)

    // Too big, or empty, or of no size it says: checked before it's kept.
    const big = Buffer.alloc(MAX_ADDED_BYTES + 1)
    Buffer.from(png(5, 5)).copy(big)
    expect(() => checkAdded({ data: big.toString('base64'), name: 'huge.png' })).toThrow('“huge.png” is 16 MB: images up to 16 MB go on the canvas.')
    expect(() => checkAdded({ data: '', name: 'none.png' })).toThrow('“none.png” is empty.')
    // A JPEG whose header gives no size: the window's measure stands in; without one, it's said.
    const sizeless = b64(jpeg(0, 0))
    expect(checkAdded({ data: sizeless, width: 30, height: 20 }).image).toEqual({ label: 'Pasted image', viewport: { width: 30, height: 20 } })
    expect(() => checkAdded({ data: sizeless, name: 'x.jpg' })).toThrow("“x.jpg”'s size couldn't be read from it.")
  })
})

describe("Google's Nano Banana, in a daemon", () => {
  /** Gemini's endpoint stood in for: each request heard; each answered with an image, a JPEG of 40×30. */
  function gemini() {
    const heard: { url: string; key: string | null; body: any }[] = []
    const real = globalThis.fetch
    vi.stubGlobal('fetch', async (input: string | URL | Request, init: RequestInit = {}) => {
      const url = String(input instanceof Request ? input.url : input)
      if (!url.startsWith('https://generativelanguage.googleapis.com/')) return real(input, init)
      heard.push({ url, key: new Headers(init.headers).get('x-goog-api-key'), body: JSON.parse(String(init.body)) })
      return Response.json({ candidates: [{ content: { role: 'model', parts: [{ inlineData: { mimeType: 'image/jpeg', data: b64(jpeg(40, 30)) } }] }, finishReason: 'STOP' }] })
    })
    return heard
  }
  const keys = (auth: object) => writeFile(join(daemon!.dataDir, 'auth.json'), JSON.stringify(auth))

  it("makes images with Google's key alone, by default; each an image a call, kept as it came", async () => {
    vi.stubEnv('OPENAI_API_KEY', '')
    vi.stubEnv('GEMINI_API_KEY', '')
    const heard = gemini()
    daemon = await testDaemon({ extensions: [canvasExtension({ retry: { delays: [] } })], loginEnv: async () => ({ env: {} }) })
    await keys({ google: { type: 'api_key', key: 'gm-key' } })
    const thread = await daemon.thread('Cats')
    const canvas = await daemon.watch<Canvas>(CANVAS, { scope: thread.id })
    expect(await daemon.call('canvas.images', {})).toMatchObject({
      default: 'google/gemini-nano-banana-3', models: [{ id: 'google/gemini-nano-banana-3', label: 'Nano Banana 3' }, { id: 'google/gemini-3-pro-image', label: 'Nano Banana Pro' }],
      providers: { google: { ready: true }, openai: { ready: false, why: expect.stringContaining('OpenAI API key') } },
    })

    await daemon.dispatch('canvas.addImages', { thread: thread.id, images: [{ data: b64(png(64, 40)), name: 'cat.png' }] })
    await daemon.dispatch('canvas.generate', { thread: thread.id, prompt: 'As a sketch', from: ['r1a'], n: 2, width: 1536, height: 1024, quality: 'high' })
    const round = () => canvas.value!.rounds.find((r) => r.id === 'r2')
    await canvas.until(() => Boolean(round()?.frames.length === 2 && round()!.frames.every((f) => f.snapshot) && !isRunning(round()!.prompt!)))
    expect(round()!.prompt).toMatchObject({ model: 'google/gemini-nano-banana-3', quality: 'high' })
    expect(round()!.frames.map((f) => [f.model, f.viewport, /\.jpg$/.test(f.snapshot!)])).toEqual([
      ['google/gemini-nano-banana-3', { width: 40, height: 30 }, true], ['google/gemini-nano-banana-3', { width: 40, height: 30 }, true],
    ])
    expect(heard).toHaveLength(2)
    for (const req of heard) {
      expect(req.url).toBe('https://generativelanguage.googleapis.com/v1beta/models/gemini-nano-banana-3:generateContent')
      expect(req.key).toBe('gm-key')
      expect(req.body.generationConfig).toEqual({ responseModalities: ['IMAGE'], imageConfig: { aspectRatio: '3:2' } })
      expect(req.body.contents[0].parts).toEqual([{ text: 'As a sketch' }, { inlineData: { mimeType: 'image/png', data: b64(png(64, 40)) } }])
    }
    const picture = await daemon.call<{ data: string; mimeType: string }>('canvas.snapshot', { thread: thread.id, frame: 'r2a' })
    expect(picture).toMatchObject({ mimeType: 'image/jpeg', data: b64(jpeg(40, 30)) })
  })

  it('takes the model a prompt picks, OpenAI staying the default with both keys; Settings changes the default', async () => {
    vi.stubEnv('OPENAI_API_KEY', '')
    vi.stubEnv('GEMINI_API_KEY', '')
    const heard = gemini()
    const gen = generator()
    // Only OpenAI's requests stood in for: Google's go to its (stood-in) endpoint.
    daemon = await testDaemon({
      extensions: [canvasExtension({ providers: (superego) => [{ ...openaiProvider(superego, KEY_SETTING), generate: gen.generate }, googleProvider(superego)] })],
      loginEnv: async () => ({ env: {} }),
      model: [
        say('Animals, then.'),
        callTool('canvas_generate', { prompt: 'A fox', model: 'gemini-3-pro-image', shape: 'portrait' }),
        callTool('canvas_read', {}),
        say('A fox.'),
      ],
    })
    await keys({ google: { type: 'api_key', key: 'gm-key' }, openai: { type: 'api_key', key: 'sk-provider' } })
    const thread = await daemon.thread('Animals')
    await daemon.idle(thread)
    const canvas = await daemon.watch<Canvas>(CANVAS, { scope: thread.id })
    // Both signed in, neither picked: each one's recommended, OpenAI's first, so the default.
    expect(await daemon.call('canvas.images', {})).toMatchObject({
      default: 'openai/gpt-image-2.6-sunburst', models: ['openai/gpt-image-2.6-sunburst', 'openai/gpt-image-2.6-flare', 'google/gemini-nano-banana-3', 'google/gemini-3-pro-image'].map((id) => ({ id, listed: true, ready: true })),
    })

    // Without a model: OpenAI's. Picked on the prompt (by its id at Google, as before): Google's, from its next run on.
    await daemon.dispatch('canvas.generate', { thread: thread.id, prompt: 'A cat' })
    await canvas.until((c) => Boolean(c.rounds[0]?.frames[0]?.snapshot && !isRunning(c.rounds[0].prompt!)))
    expect(gen.asked.map((a) => a.model)).toEqual(['gpt-image-2.6-sunburst'])
    expect(canvas.value!.rounds[0]!.prompt!.model).toBe('openai/gpt-image-2.6-sunburst')
    await daemon.dispatch('canvas.runPrompt', { thread: thread.id, prompt: 'r1-p', model: 'gemini-nano-banana-3' })
    await canvas.until((c) => Boolean(c.rounds[0]!.frames[1]?.snapshot && !isRunning(c.rounds[0]!.prompt!)))
    expect(canvas.value!.rounds[0]!.frames.map((f) => f.model)).toEqual(['openai/gpt-image-2.6-sunburst', 'google/gemini-nano-banana-3'])
    expect(heard.map((h) => h.url)).toEqual(['https://generativelanguage.googleapis.com/v1beta/models/gemini-nano-banana-3:generateContent'])

    // The agent names a model; reading the canvas, a Nano Banana prompt says its model and no quality.
    await daemon.send(thread, 'A fox')
    await daemon.idle(thread)
    expect(heard.at(-1)!.url).toContain('/models/gemini-3-pro-image:generateContent')
    expect(heard.at(-1)!.body.generationConfig.imageConfig).toEqual({ aspectRatio: '2:3' })
    const calls = await daemon.toolCalls(thread)
    expect(calls.find((c) => c.name === 'canvas_read')!.result?.text).toContain('Prompt r2-p: "A fox", 1 image, 1024x1536, google/gemini-3-pro-image')

    // A model not set up is refused, naming those that are; one a prompt has already may stay.
    await expect(daemon.dispatch('canvas.generate', { thread: thread.id, prompt: 'A bird', model: 'google/gemini-3.1-flash-lite-image' }))
      .rejects.toThrow('google/gemini-3.1-flash-lite-image isn\'t an image model set up here. Set up: openai/gpt-image-2.6-sunburst (GPT Image 2.6 Sunburst), openai/gpt-image-2.6-flare (GPT Image 2.6 Flare), google/gemini-nano-banana-3 (Nano Banana 3), google/gemini-3-pro-image (Nano Banana Pro).')
    await expect(daemon.dispatch('canvas.generate', { thread: thread.id, prompt: 'A bird', model: 'fal/flux' })).rejects.toThrow("fal/flux isn't an image model set up here.")

    // Settings: the list as the user has it, and the default among it, for prompts that don't say.
    await daemon.call('settings.set', { key: MODELS_SETTING, value: ['google/gemini-3.1-flash-lite-image', 'openai/gpt-image-2.6-sunburst'] })
    expect(await daemon.call('canvas.images', { also: ['google/gemini-3-pro-image'] })).toMatchObject({
      default: 'google/gemini-3.1-flash-lite-image',
      models: [{ id: 'google/gemini-3.1-flash-lite-image', listed: true }, { id: 'openai/gpt-image-2.6-sunburst', listed: true }, { id: 'google/gemini-3-pro-image', label: 'Nano Banana Pro', listed: false }],
    })
    await daemon.call('settings.set', { key: MODEL_SETTING, value: 'openai/gpt-image-2.6-sunburst' })
    expect(await daemon.call('canvas.images', {})).toMatchObject({ default: 'openai/gpt-image-2.6-sunburst' })
    await expect(daemon.call('settings.set', { key: MODEL_SETTING, value: 'gpt-image-2.6-sunburst' })).rejects.toThrow('unknown choice "gpt-image-2.6-sunburst"')
    await daemon.call('settings.set', { key: MODEL_SETTING, value: null })
    await daemon.dispatch('canvas.generate', { thread: thread.id, prompt: 'A bird' })
    await daemon.until(() => heard.at(-1)!.url.includes('gemini-3.1-flash-lite-image'), 'the bird asked of Google')
    // The fox's prompt keeps its model, set up or not: run again, it's made with it.
    await daemon.dispatch('canvas.runPrompt', { thread: thread.id, prompt: 'r2-p', model: 'google/gemini-3-pro-image' })
    await daemon.until(() => heard.at(-1)!.url.includes('gemini-3-pro-image'), 'the fox again')
  })

  it('brings a default image model named as before (`gemini-3-pro-image`) to provider/model', async () => {
    daemon = await testDaemon({ extensions: [canvasExtension({ generate: generator().generate })] })
    await daemon.restart({ whileStopped: async () => {
      const file = join(daemon!.dataDir, 'settings.json')
      const kept = JSON.parse(await readFile(file, 'utf8').catch(() => '{}'))
      await writeFile(file, JSON.stringify({ ...kept, [MODEL_SETTING]: 'gemini-3-pro-image' }))
    } })
    await daemon.until(async () => JSON.parse(await readFile(join(daemon!.dataDir, 'settings.json'), 'utf8'))[MODEL_SETTING] === 'google/gemini-3-pro-image', 'the setting kept anew')
  })

  it('moves image models their providers shut down to their successors: in the list, as the default, asked for by name', async () => {
    const warned = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const gen = generator()
    daemon = await testDaemon({ extensions: [canvasExtension({ generate: gen.generate })], loginEnv: async () => ({ env: {} }) })
    await daemon.restart({ whileStopped: async () => {
      const file = join(daemon!.dataDir, 'settings.json')
      const kept = JSON.parse(await readFile(file, 'utf8').catch(() => '{}'))
      await writeFile(file, JSON.stringify({ ...kept, [MODEL_SETTING]: 'gpt-image-1', [MODELS_SETTING]: ['openai/gpt-image-1', 'replicate/google/imagen-4', 'openai/gpt-image-2.6-sunburst'] }))
    } })
    const settings = async () => JSON.parse(await readFile(join(daemon!.dataDir, 'settings.json'), 'utf8'))
    await daemon.until(async () => (await settings())[MODEL_SETTING] === 'openai/gpt-image-2.6-sunburst', 'the default moved')
    await daemon.until(async () => JSON.stringify((await settings())[MODELS_SETTING]) === '["openai/gpt-image-2.6-sunburst","replicate/google/nano-banana-2.1"]', 'the list moved')
    expect(warned).toHaveBeenCalledWith(expect.stringContaining('openai/gpt-image-1 → openai/gpt-image-2.6-sunburst, replicate/google/imagen-4 → replicate/google/nano-banana-2.1'))
    // Asked for by its old name, made with its successor.
    await daemon.dispatch('secrets.set', { key: KEY_SETTING, value: 'sk-test' })
    const thread = await daemon.thread('Cats')
    await daemon.dispatch('canvas.generate', { thread: thread.id, prompt: 'A cat', model: 'gpt-image-1' })
    await daemon.until(() => gen.asked.length > 0, 'the cat asked for')
    expect(gen.asked[0]!.model).toBe('gpt-image-2.6-sunburst')
  })

  it('sets up GPT Image 2 for a ChatGPT plan, as the Codex CLI asks its route; 2.6 Sunburst and Flare for a key', async () => {
    vi.stubEnv('OPENAI_API_KEY', '')
    vi.stubEnv('GEMINI_API_KEY', '')
    daemon = await testDaemon({ extensions: [canvasExtension({ generate: generator().generate })], loginEnv: async () => ({ env: {} }) })
    await writeFile(join(daemon.dataDir, 'auth.json'), JSON.stringify({ 'openai-codex': CODEX }))
    expect((await daemon.call<ImagesState>('canvas.images', {})).models.map((m) => m.id)).toEqual(['openai/gpt-image-2'])
    await daemon.dispatch('secrets.set', { key: KEY_SETTING, value: 'sk-test' })
    expect((await daemon.call<ImagesState>('canvas.images', {})).models.map((m) => m.id)).toEqual(['openai/gpt-image-2.6-sunburst', 'openai/gpt-image-2.6-flare'])
  })

  it("says Google's key is missing on the prompt, and how to add it; OpenAI's images still made", async () => {
    vi.stubEnv('GEMINI_API_KEY', '')
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const gen = generator()
    daemon = await testDaemon({ extensions: [canvasExtension({ generate: gen.generate })], loginEnv: async () => ({ env: {} }) })
    await daemon.dispatch('secrets.set', { key: KEY_SETTING, value: 'sk-test' })
    const thread = await daemon.thread('Cats')
    const canvas = await daemon.watch<Canvas>(CANVAS, { scope: thread.id })
    expect(await daemon.call('canvas.images', {})).toMatchObject({ default: 'openai/gpt-image-2.6-sunburst', providers: { google: { ready: false, why: NO_GOOGLE } } })
    // Not signed in to Google, its models aren't set up until the user adds them; then they say why they can't run.
    await expect(daemon.dispatch('canvas.generate', { thread: thread.id, prompt: 'A cat', model: 'gemini-nano-banana-3' })).rejects.toThrow("gemini-nano-banana-3 isn't an image model set up here. Set up: openai/gpt-image-2.6-sunburst (GPT Image 2.6 Sunburst), openai/gpt-image-2.6-flare (GPT Image 2.6 Flare).")
    await daemon.call('settings.set', { key: MODELS_SETTING, value: ['openai/gpt-image-2.6-sunburst', 'google/gemini-nano-banana-3'] })
    expect(await daemon.call('canvas.images', {})).toMatchObject({ models: [{ ready: true }, { id: 'google/gemini-nano-banana-3', ready: false, why: NO_GOOGLE }] })
    await expect(daemon.dispatch('canvas.generate', { thread: thread.id, prompt: 'A cat', model: 'google/gemini-nano-banana-3' })).rejects.toThrow(NO_GOOGLE)
    await canvas.until((c) => Boolean(c.rounds[0]?.prompt && failure(c.rounds[0].prompt)))
    expect(canvas.value!.rounds[0]!.prompt).toMatchObject({ model: 'google/gemini-nano-banana-3', state: { kind: 'failed', error: NO_GOOGLE } })
    expect(gen.asked).toEqual([])
    // Switched to OpenAI's, it runs.
    await daemon.dispatch('canvas.runPrompt', { thread: thread.id, prompt: 'r1-p', model: 'openai/gpt-image-2.6-sunburst' })
    await daemon.until(() => gen.asked.length === 1, 'the cat asked of OpenAI')
    expect(gen.asked[0]).toMatchObject({ model: 'gpt-image-2.6-sunburst', auth: { key: 'sk-test' } })
  })
})

describe("OpenRouter's image models, in a daemon", () => {
  const model = (id: string, params: object) => ({ id, name: id, supported_parameters: params })
  const MODELS = [
    model('google/gemini-nano-banana-3', { aspect_ratio: { type: 'enum', values: ['1:1', '2:3', '3:2', '16:9'] }, input_references: { type: 'range', min: 0, max: 14 } }),
    model('black-forest-labs/flux-3-1-image', { aspect_ratio: { type: 'enum', values: ['16:9', '4:3', '1:1', '3:4'] }, quality: { type: 'enum', values: ['low', 'high'] }, input_references: { type: 'range', min: 0, max: 10 } }),
    model('recraft/recraft-v4', { aspect_ratio: { type: 'enum', values: ['1:1'] } }),
    model('krea/k3-edit', { input_references: { type: 'range', min: 1, max: 8 } }),
  ]
  /** OpenRouter stood in for: its model list (asked how often), and its Images API (each request's body), answering a PNG. */
  function openrouter() {
    const heard: { url: string; auth: string | null; body: any }[] = []
    let listed = 0
    const real = globalThis.fetch
    vi.stubGlobal('fetch', async (input: string | URL | Request, init: RequestInit = {}) => {
      const url = String(input instanceof Request ? input.url : input)
      if (!url.startsWith('https://openrouter.ai/')) return real(input, init)
      if (url.endsWith('/images/models')) { listed++; return Response.json({ data: MODELS }) }
      heard.push({ url, auth: new Headers(init.headers).get('authorization'), body: JSON.parse(String(init.body)) })
      return Response.json({ data: [{ b64_json: b64(png(30, 20)), media_type: 'image/png' }] })
    })
    return { heard, listed: () => listed }
  }

  it('sets up its recommended models once its key is in, makes images with one as each takes them, and refuses what a model can\'t take', async () => {
    vi.stubEnv('OPENAI_API_KEY', '')
    vi.stubEnv('GEMINI_API_KEY', '')
    const or = openrouter()
    daemon = await testDaemon({
      extensions: [canvasExtension({ retry: { delays: [] }, diversify: async ({ n }) => Array.from({ length: n }, (_, i) => ({ label: `V${i + 1}`, prompt: `Variant ${i + 1}` })) })],
      loginEnv: async () => ({ env: {} }),
    })
    await writeFile(join(daemon.dataDir, 'auth.json'), JSON.stringify({ openrouter: { type: 'api_key', key: 'or-key' } }))
    const thread = await daemon.thread('Posters')
    const canvas = await daemon.watch<Canvas>(CANVAS, { scope: thread.id })

    // Its recommended ones that it lists, its first the default; what each takes, from its list.
    const state = await daemon.call<ImagesState>('canvas.images', {})
    expect(state).toMatchObject({
      default: 'openrouter/google/gemini-nano-banana-3',
      models: [
        { id: 'openrouter/google/gemini-nano-banana-3', provider: 'openrouter', ready: true, caps: { ratios: ['1:1', '2:3', '3:2', '16:9'], qualities: [] } },
        { id: 'openrouter/black-forest-labs/flux-3-1-image', caps: { qualities: ['low', 'high'], references: { min: 0, max: 10 } } },
      ],
      providers: { openrouter: { ready: true }, openai: { ready: false }, google: { ready: false } },
    })
    // Settings sees every model it offers, and why the others' can't be had.
    const catalog = await daemon.call<ImageCatalog>('canvas.imageCatalog', {})
    expect(catalog.providers.map((p) => [p.id, p.ready, p.models.length])).toEqual([['openai', false, 0], ['google', false, 0], ['openrouter', true, 4], ['replicate', false, 0]])
    expect(catalog).toMatchObject({ recommended: true, chosen: null, default: 'openrouter/google/gemini-nano-banana-3' })
    expect(or.listed()).toBe(1)

    // Two from a reference, landscape, with FLUX: its nearest ratio, its quality, the picture as a data URL; an image a request.
    await daemon.dispatch('canvas.addImages', { thread: thread.id, images: [{ data: b64(png(64, 40)), name: 'ref.png' }] })
    await daemon.dispatch('canvas.generate', { thread: thread.id, prompt: 'A poster', from: ['r1a'], n: 2, width: 1536, height: 1024, quality: 'high', model: 'openrouter/black-forest-labs/flux-3-1-image' })
    await canvas.until((c) => Boolean(c.rounds[1]?.frames.length === 2 && c.rounds[1].frames.every((f) => f.snapshot) && !isRunning(c.rounds[1].prompt!)))
    expect(canvas.value!.rounds[1]!.frames.map((f) => f.model)).toEqual(['openrouter/black-forest-labs/flux-3-1-image', 'openrouter/black-forest-labs/flux-3-1-image'])
    expect(or.heard.map((h) => [h.url, h.auth, h.body.prompt])).toEqual([
      ['https://openrouter.ai/api/v1/images', 'Bearer or-key', 'Variant 1'], ['https://openrouter.ai/api/v1/images', 'Bearer or-key', 'Variant 2'],
    ])
    expect(or.heard[0]!.body).toEqual({
      model: 'black-forest-labs/flux-3-1-image', prompt: 'Variant 1', aspect_ratio: '4:3', quality: 'high',
      input_references: [{ type: 'image_url', image_url: { url: `data:image/png;base64,${b64(png(64, 40))}` } }],
    })
    // Its list kept: not asked again.
    expect(or.listed()).toBe(1)

    // Set up by the user: one that makes from words alone, and an edit model, each refused what it can't take, before any request.
    await daemon.call('settings.set', { key: MODELS_SETTING, value: ['openrouter/recraft/recraft-v4', 'openrouter/krea/k3-edit'] })
    const before = or.heard.length
    await expect(daemon.dispatch('canvas.generate', { thread: thread.id, prompt: 'A poster', from: ['r1a'], model: 'recraft/recraft-v4' }))
      .rejects.toThrow('recraft/recraft-v4 makes images from words alone: take the references out, or pick another model.')
    await expect(daemon.dispatch('canvas.generate', { thread: thread.id, prompt: 'A poster', model: 'openrouter/krea/k3-edit' }))
      .rejects.toThrow('krea/k3-edit edits a picture: select one to make it from.')
    expect(or.heard).toHaveLength(before)
    // Made from words, the recraft one: square, no quality it hasn't.
    await daemon.dispatch('canvas.generate', { thread: thread.id, prompt: 'A badge', model: 'openrouter/recraft/recraft-v4', quality: 'medium' })
    await daemon.until(() => or.heard.length === before + 1, 'the badge asked for')
    expect(or.heard.at(-1)!.body).toEqual({ model: 'recraft/recraft-v4', prompt: 'A badge', aspect_ratio: '1:1' })
  })
  it("has the lists an earlier daemon kept in image-models.json before it asks, and asks again where that file didn't read, said in Settings", async () => {
    vi.stubEnv('OPENAI_API_KEY', '')
    vi.stubEnv('GEMINI_API_KEY', '')
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const or = openrouter()
    const dataDir = await mkdtemp(join(tmpdir(), 'canvas-models-'))
    try {
      const dir = join(dataDir, 'extensions', 'canvas')
      await mkdir(dir, { recursive: true })
      await writeFile(join(dataDir, 'auth.json'), JSON.stringify({ openrouter: { type: 'api_key', key: 'or-key' } }))
      const start = () => testDaemon({ dataDir, extensions: [canvasExtension({ retry: { delays: [] } })], loginEnv: async () => ({ env: {} }) })
      // As Canvas wrote it before it was a jsonFile: no newline, and a provider Canvas doesn't have now (passed over).
      const kept = { at: Date.now(), models: [{ model: 'black-forest-labs/flux-3-1-image', label: 'FLUX 3', caps: { ratios: ['16:9'], qualities: ['low', 'high'], references: { min: 0, max: 10 } } }] }
      await writeFile(join(dir, 'image-models.json'), JSON.stringify({ openrouter: kept, midjourney: { at: 1, models: [] } }))
      daemon = await start()
      const fromFile = await daemon.call<ImageCatalog>('canvas.imageCatalog', {})
      expect(fromFile.providers.find((p) => p.id === 'openrouter')).toEqual({
        id: 'openrouter', name: 'OpenRouter', ready: true, models: [{ id: 'openrouter/black-forest-labs/flux-3-1-image', label: 'FLUX 3', caps: kept.models[0]!.caps }],
      })
      expect(or.listed()).toBe(0)
      await daemon.close()

      // One that doesn't read is kept aside: the list asked for again, kept anew, and what happened said with it.
      await writeFile(join(dir, 'image-models.json'), '{"openrouter": ')
      daemon = await start()
      const asked = await daemon.call<ImageCatalog>('canvas.imageCatalog', {})
      const openrouter = asked.providers.find((p) => p.id === 'openrouter')!
      expect(openrouter.models).toHaveLength(4)
      expect(openrouter.error).toMatch(/^image-models\.json didn't read \(.+\), so what it held is gone for now: it's kept as .+image-models\.json\.bad-\d+\.$/)
      expect(or.listed()).toBe(1)
      const files = await readdir(dir)
      expect(files.filter((f) => f.startsWith('image-models.json.bad-'))).toHaveLength(1)
      await daemon.until(async () => JSON.parse(await readFile(join(dir, 'image-models.json'), 'utf8').catch(() => '{}')).openrouter?.models.length === 4, 'the new list kept')
    } finally {
      await daemon?.close()
      daemon = undefined
      await rm(dataDir, { recursive: true, force: true })
    }
  })
})

describe("Replicate's image models, in a daemon", () => {
  const API = 'https://api.replicate.com/v1'
  /** Replicate stood in for: its model pages, predictions (each made heard, answered by `predict`), and its files. */
  function replicate(predict: (body: any, i: number) => object) {
    const made: { url: string; auth: string | null; prefer: string | null; body: any }[] = []
    const polls: Record<string, object[]> = {}
    const real = globalThis.fetch
    vi.stubGlobal('fetch', async (input: string | URL | Request, init: RequestInit = {}) => {
      const url = String(input instanceof Request ? input.url : input)
      if (url.startsWith('https://replicate.delivery/')) return new Response(new Uint8Array(png(30, 20)))
      if (!url.startsWith(API)) return real(input, init)
      const headers = new Headers(init.headers)
      if (url === `${API}/models/someone/pixel-art`) return Response.json({ owner: 'someone', name: 'pixel-art', latest_version: { id: 'v1' } })
      if (url === `${API}/models/someone/gone`) return Response.json({ detail: 'Not found.' }, { status: 404 })
      if (init.method === 'POST') {
        const body = JSON.parse(String(init.body))
        made.push({ url, auth: headers.get('authorization'), prefer: headers.get('prefer'), body })
        const answer = predict(body, made.length - 1) as { id: string; later?: object[] }
        if (answer.later) polls[answer.id] = answer.later
        return Response.json({ ...answer, later: undefined, urls: { get: `${API}/predictions/${answer.id}` } }, { status: 201 })
      }
      const id = url.split('/').at(-1)!
      return Response.json(polls[id]!.shift()!)
    })
    return made
  }

  it('sets up its models with its token, any owner/name besides, waits on a prediction or looks again, and says on the frame why one failed', async () => {
    vi.stubEnv('OPENAI_API_KEY', '')
    vi.stubEnv('GEMINI_API_KEY', '')
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const made = replicate((_body, i) => i === 0 ? { id: 'p1', status: 'succeeded', output: ['https://replicate.delivery/a.png'] }
      : i === 1 ? { id: 'p2', status: 'starting', later: [{ id: 'p2', status: 'processing' }, { id: 'p2', status: 'succeeded', output: 'https://replicate.delivery/b.png' }] }
      : { id: `p${i + 1}`, status: 'starting', later: [{ id: `p${i + 1}`, status: 'failed', error: 'NSFW content detected.' }] })
    daemon = await testDaemon({ extensions: [canvasExtension({ retry: { delays: [] }, poll: { every: 0 } })], loginEnv: async () => ({ env: {} }) })
    const thread = await daemon.thread('Pixels')
    const canvas = await daemon.watch<Canvas>(CANVAS, { scope: thread.id })
    expect(await daemon.call('canvas.images', {})).toMatchObject({ models: [], providers: { replicate: { ready: false, why: expect.stringContaining('REPLICATE_API_TOKEN') } } })
    await expect(daemon.call('canvas.replicateModel', { model: 'someone/pixel-art' })).rejects.toThrow('Replicate needs an API token')

    // Its token in Settings → Models & Providers, Canvas's own provider's: its recommended set up.
    await writeFile(join(daemon.dataDir, 'auth.json'), JSON.stringify({ 'canvas.replicate': { type: 'api_key', key: 'r8-key' } }))
    expect(await daemon.call('canvas.images', {})).toMatchObject({
      default: 'replicate/black-forest-labs/flux-3.1-image',
      models: [{ id: 'replicate/black-forest-labs/flux-3.1-image', label: 'FLUX 3.1', ready: true }, { id: 'replicate/google/nano-banana-3', label: 'Nano Banana 3' }],
    })
    // Any model there, by its owner/name or its page: checked to be there.
    expect(await daemon.call('canvas.replicateModel', { model: 'https://replicate.com/someone/pixel-art' })).toEqual({ id: 'replicate/someone/pixel-art' })
    await expect(daemon.call('canvas.replicateModel', { model: 'someone/gone' })).rejects.toThrow('Replicate has no model someone/gone.')
    await daemon.call('settings.set', { key: MODELS_SETTING, value: ['replicate/black-forest-labs/flux-1.1-pro', 'replicate/someone/pixel-art'] })

    // FLUX, as its inputs say, answered within the wait.
    await daemon.dispatch('canvas.generate', { thread: thread.id, prompt: 'A castle', width: 1536, height: 1024 })
    await canvas.until((c) => Boolean(c.rounds[0]?.frames[0]?.snapshot))
    expect(made[0]).toMatchObject({ url: `${API}/models/black-forest-labs/flux-1.1-pro/predictions`, auth: 'Bearer r8-key', prefer: 'wait', body: { input: { prompt: 'A castle', aspect_ratio: '3:2', output_format: 'png' } } })

    // One it doesn't know: its prompt alone; not done in the wait, looked at again until it is.
    await daemon.dispatch('canvas.generate', { thread: thread.id, prompt: 'A knight', model: 'replicate/someone/pixel-art' })
    await canvas.until((c) => Boolean(c.rounds[1]?.frames[0]?.snapshot && !isRunning(c.rounds[1].prompt!)))
    expect(made[1]!.body).toEqual({ input: { prompt: 'A knight' } })
    expect(canvas.value!.rounds[1]!.frames[0]!.model).toBe('replicate/someone/pixel-art')

    // Failed: said on the frame, and the prompt.
    await daemon.dispatch('canvas.runPrompt', { thread: thread.id, prompt: 'r2-p' })
    await canvas.until((c) => Boolean(failure(c.rounds[1]!.prompt!)))
    expect(canvas.value!.rounds[1]!.frames[1]).toMatchObject({ error: "Replicate's prediction failed: NSFW content detected." })
    expect(failure(canvas.value!.rounds[1]!.prompt!)).toBe("None of its images could be made: Replicate's prediction failed: NSFW content detected.")
  })
})

describe('several images: variants or alternatives', () => {
  /** OpenAI's Images API and Gemini's endpoint stood in for: the prompt each request asked, by provider. */
  function both() {
    const asked: { provider: 'openai' | 'google'; prompt: string; n: number }[] = []
    const real = globalThis.fetch
    vi.stubGlobal('fetch', async (input: string | URL | Request, init: RequestInit = {}) => {
      const url = String(input instanceof Request ? input.url : input)
      if (url === 'https://api.openai.com/v1/images/generations') {
        const body = JSON.parse(String(init.body))
        asked.push({ provider: 'openai', prompt: body.prompt, n: body.n })
        return Response.json({ data: [{ b64_json: b64(png(30, 20)) }] })
      }
      if (url.startsWith('https://generativelanguage.googleapis.com/')) {
        const body = JSON.parse(String(init.body))
        asked.push({ provider: 'google', prompt: body.contents[0].parts[0].text, n: 1 })
        return Response.json({ candidates: [{ content: { parts: [{ inlineData: { mimeType: 'image/png', data: b64(png(30, 20)) } }] } }] })
      }
      return real(input, init)
    })
    return asked
  }

  it('fans the prompt out for variants, and sends it as written for alternatives, with either provider; a run again keeps its mode', async () => {
    vi.stubEnv('OPENAI_API_KEY', '')
    vi.stubEnv('GEMINI_API_KEY', '')
    const asked = both()
    const fanned: string[] = []
    daemon = await testDaemon({
      extensions: [canvasExtension({ diversify: async (req) => { fanned.push(req.prompt); return Array.from({ length: req.n }, (_, i) => ({ label: `Direction ${i + 1}`, prompt: `${req.prompt}, direction ${i + 1}` })) } })],
      loginEnv: async () => ({ env: {} }),
    })
    await writeFile(join(daemon.dataDir, 'auth.json'), JSON.stringify({ openai: { type: 'api_key', key: 'sk-test' }, google: { type: 'api_key', key: 'gm-key' } }))
    const thread = await daemon.thread('Owls')
    const canvas = await daemon.watch<Canvas>(CANVAS, { scope: thread.id })
    const runOf = async (round: string, count: number) => {
      await canvas.until((c) => {
        const r = c.rounds.find((x) => x.id === round)
        return Boolean(r && r.frames.length === count && r.frames.every((f) => f.snapshot) && !isRunning(r.prompt!))
      })
      return canvas.value!.rounds.find((x) => x.id === round)!
    }

    for (const model of ['gpt-image-2.6-sunburst', 'gemini-nano-banana-3']) {
      const provider = model.startsWith('gemini') ? 'google' : 'openai'
      asked.length = 0
      fanned.length = 0
      // Variants (the default): rewritten into directions, each its own request.
      const v = await daemon.dispatch<{ round: string }>('canvas.generate', { thread: thread.id, prompt: 'An owl', n: 2, model })
      const variants = await runOf(v.round, 2)
      expect(fanned).toEqual(['An owl'])
      expect(asked).toEqual([
        { provider, prompt: 'An owl, direction 1', n: 1 }, { provider, prompt: 'An owl, direction 2', n: 1 },
      ])
      expect(variants.frames.map((f) => f.label)).toEqual(['Direction 1', 'Direction 2'])
      expect(variants.prompt!.mode).toBeUndefined()

      // Alternatives: the words exactly as written, every time; labelled by their place in the run.
      asked.length = 0
      const a = await daemon.dispatch<{ round: string }>('canvas.generate', { thread: thread.id, prompt: 'An owl', n: 3, model, mode: 'alternatives' })
      const alternatives = await runOf(a.round, 3)
      expect(fanned).toEqual(['An owl'])
      expect(asked).toEqual(Array.from({ length: 3 }, () => ({ provider, prompt: 'An owl', n: 1 })))
      expect(alternatives.frames.map((f) => [f.label, f.prompt])).toEqual([['1/3', 'An owl'], ['2/3', 'An owl'], ['3/3', 'An owl']])
      expect(alternatives.prompt).toMatchObject({ mode: 'alternatives' })

      // Run again: alternatives still, after the ones before.
      asked.length = 0
      await daemon.dispatch('canvas.runPrompt', { thread: thread.id, prompt: `${a.round}-p`, n: 2 })
      const again = await runOf(a.round, 5)
      expect(asked).toEqual([{ provider, prompt: 'An owl', n: 1 }, { provider, prompt: 'An owl', n: 1 }])
      expect(again.frames.slice(3).map((f) => f.label)).toEqual(['1/2', '2/2'])
      expect(fanned).toEqual(['An owl'])

      // Switched back to variants: fanned out once more.
      await daemon.dispatch('canvas.runPrompt', { thread: thread.id, prompt: `${a.round}-p`, mode: 'variants' })
      await runOf(a.round, 7)
      expect(fanned).toEqual(['An owl', 'An owl'])
      expect(canvas.value!.rounds.find((r) => r.id === a.round)!.prompt!.mode).toBeUndefined()
    }
  })

  it('takes the mode from the agent, alternatives refused with exact variants, and says it reading the canvas', async () => {
    const gen = generator()
    const fanned: string[] = []
    daemon = await testDaemon({
      extensions: [canvasExtension({ generate: gen.generate, diversify: async (req) => { fanned.push(req.prompt); return Array.from({ length: req.n }, (_, i) => ({ label: `D${i}`, prompt: `${req.prompt} ${i}` })) } })],
      model: [
        callTool('canvas_generate', { prompt: 'A heron', n: 2, mode: 'alternatives' }),
        callTool('canvas_generate', { prompt: 'A heron', variants: [{ prompt: 'Ink heron' }], mode: 'alternatives' }),
        callTool('canvas_read', {}),
        say('Two herons.'),
      ],
    })
    await daemon.dispatch('secrets.set', { key: KEY_SETTING, value: 'sk-test' })
    const thread = await daemon.thread('Herons')
    await daemon.idle(thread)
    expect(gen.asked.map((a) => a.prompt)).toEqual(['A heron', 'A heron'])
    expect(fanned).toEqual([])
    const calls = await daemon.toolCalls(thread)
    expect(calls.filter((c) => c.name === 'canvas_generate')[1]!.result).toMatchObject({ isError: true, text: expect.stringContaining('`variants` are exact prompts') })
    expect(calls.find((c) => c.name === 'canvas_read')!.result?.text).toContain('Prompt r1-p: "A heron", 2 images, alternatives (as written), 1024x1024')
    expect(calls.find((c) => c.name === 'canvas_read')!.result?.text).toContain('- r1a A image "A heron"')
  })
})
