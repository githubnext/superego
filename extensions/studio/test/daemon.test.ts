// studio against a real daemon: the words a send says on their own; then the agent building the canvas from pages an
// app captures (testDaemon's `pages`), the pane's marks sent to the thread with a picture and the payload and the agent
// answering them; images made from a prompt and from frames (a generator standing in for OpenAI's), by the pane and by
// the agent; and things moved and taken off the canvas.
import { afterEach, describe, expect, it } from 'vitest'
import { png } from '@superego/daemon/image-fixtures'
import { callTool, callTools, say, testDaemon, type TestDaemon } from '@superego/sdk/testing'
import { describeCanvas, studioExtension, type GenerateRequest } from '../src/daemon.ts'
import { CANVAS, EMPTY, describeMark, KEY_SETTING, outbox, payloadBlock, type Canvas, type Mark } from '../src/shared.ts'

const PNG = Buffer.from(png(64, 40)).toString('base64')
const base = 'http://localhost:5173'

let daemon: TestDaemon | undefined
afterEach(async () => { await daemon?.close(); daemon = undefined })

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
  return {
    asked, inputs,
    generate: async (request: GenerateRequest) => {
      const { inputs: given, ...rest } = request
      asked.push(rest)
      inputs.push(given.length)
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
const mark = (id: string, shape: Mark['shape'], text?: string, status: Mark['status'] = 'pending', on = 'r4a'): Mark => ({ id, frame: on, shape, status, at: 0, ...(text ? { text } : {}) })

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
      "Where each marked frame came from (a page's URL and viewport, or an image's prompt and inputs) is in the payload.",
      'Attached: marks-round-5.png: each marked frame with its marks drawn on.',
      'Answer in a new round (studio_add for pages, studio_generate for images), and resolve each mark with studio_resolve.',
    ].join('\n'))
    expect(box.payload.marks[0]).toMatchObject({ on: { id: 'r4a', source: { url: `${base}/deck?v=r4a`, viewport: '1280x800', scheme: 'light' } } })
    expect(box.payload.marks[1]).toMatchObject({ on: { id: 'r5a', source: { image: { prompt: 'As a pencil sketch', inputs: ['r4a'], size: '1024x1024' } } } })
    expect(payloadBlock(box)).toContain('```json studio-payload\n{\n  "canvas": "deck-proofs"')
    expect(outbox(canvas, { picture: false })!.text).not.toContain('Attached')
    expect(outbox(EMPTY, { picture: true })).toBeUndefined()
  })
})

describe('the canvas, in a daemon', () => {
  it('the agent adds a brief and a round, its frames captured at 2×; the pane marks one and sends it; the agent answers', async () => {
    const { asked, pages } = stills()
    daemon = await testDaemon({
      extensions: [studioExtension({ generate: generator().generate })], pages,
      model: [
        callTool('studio_add', {
          title: 'deck-proofs',
          brief: { ask: 'The cards are heavy. I want to see 20 at once.', read: '**My read:** scanning beats reading.' },
          round: { kind: 'Directions', card: '**My read:** the picture is what makes a proof believable.' },
          frames: [{ url: `${base}/deck?v=r1a`, label: 'Dense rows' }, { url: `${base}/deck?v=r1b`, label: 'Picture first', width: 800, height: 600, scheme: 'dark' }],
        }),
        say('Two directions on the canvas.'),
        callTools(
          { name: 'studio_add', args: { round: { kind: 'Answering marks', card: '**Done:** smaller picture.' }, frames: [{ url: `${base}/deck?v=r2a`, label: 'Smaller picture' }], pick: [{ frame: 'r1b', as: 'chosen' }, { frame: 'r1a', as: 'dropped' }] } },
          { name: 'studio_resolve', args: { mark: 'm1', note: 'Round 2 takes this on.' } },
          { name: 'studio_resolve', args: { mark: 'm2', note: 'Kept.' } },
        ),
        callTool('studio_read', {}),
        say('Round 2 is up.'),
      ],
    })
    const thread = await daemon.thread('Make the deck lighter')
    const canvas = await daemon.watch<Canvas>(CANVAS, { scope: thread.id })
    await canvas.until((c) => c.rounds.length === 2 && c.rounds[1]!.frames.every((f) => f.snapshot))
    const [brief, r1] = canvas.value!.rounds
    expect(canvas.value!.title).toBe('deck-proofs')
    expect(brief).toMatchObject({ id: 'brief', n: 0, ask: 'The cards are heavy. I want to see 20 at once.', cards: [{ text: '**My read:** scanning beats reading.' }] })
    expect(r1!.frames.map((f) => [f.id, f.letter, f.label, f.viewport, f.scheme, f.capturing])).toEqual([
      ['r1a', 'A', 'Dense rows', { width: 1280, height: 800 }, 'light', undefined],
      ['r1b', 'B', 'Picture first', { width: 800, height: 600 }, 'dark', undefined],
    ])
    expect((await daemon.toolCalls(thread))[0]!.result).toMatchObject({ isError: false, text: expect.stringContaining('Captured 2 of 2.') })
    expect(asked).toEqual([
      { thread: thread.id, url: `${base}/deck?v=r1a`, width: 1280, height: 800, scheme: 'light', scale: 2 },
      { thread: thread.id, url: `${base}/deck?v=r1b`, width: 800, height: 600, scheme: 'dark', scale: 2 },
    ])

    const shot = await daemon.call<{ data: string; mimeType: string }>('studio.snapshot', { thread: thread.id, frame: 'r1a' })
    expect(shot.data).toBe(PNG)

    // The user circles a row and says why, pins a note, draws and takes the drawing back, and sends with a picture.
    const m1 = await daemon.dispatch<{ id: string }>('studio.mark', { thread: thread.id, frame: 'r1a', shape: { kind: 'note', x: 0.84, y: 0.19 }, text: 'Should this say Mark done?' })
    const m2 = await daemon.dispatch<{ id: string }>('studio.mark', { thread: thread.id, frame: 'r1a', shape: { kind: 'ellipse', x: 0.1, y: 0.2, w: 0.5, h: 0.3 } })
    const m3 = await daemon.dispatch<{ id: string }>('studio.mark', { thread: thread.id, frame: 'r1b', shape: { kind: 'pen', points: [[0.1, 0.1], [0.2, 0.3]] } })
    expect([m1.id, m2.id, m3.id]).toEqual(['m1', 'm2', 'm3'])
    await daemon.dispatch('studio.unmark', { thread: thread.id, mark: 'm3' })
    await daemon.dispatch('studio.editMark', { thread: thread.id, mark: 'm2', text: 'This row is the one.' })

    const preview = await daemon.call<{ text: string; marks: string[] }>('studio.outbox', { thread: thread.id })
    expect(preview.marks).toEqual(['m1', 'm2'])
    expect(preview.text).toContain('2. Circled on “Dense rows” (round 1), 10%–60% across and 20%–50% down: “This row is the one.”')

    expect(await daemon.dispatch('studio.send', { thread: thread.id, attachments: [{ name: 'marks.png', mimeType: 'image/png', data: shot.data }] })).toEqual({ sent: 2 })
    await daemon.until(async () => (await daemon!.info(thread)).status.state !== 'working' && (await daemon!.toolCalls(thread)).length >= 5)
    await daemon.idle(thread)

    const transcript = await daemon.transcript(thread)
    expect(transcript).toContain('2 new marks on deck-proofs, round 1:')
    expect(transcript).toContain('studio-payload')
    expect(transcript).toContain('marks-round-1.png')

    await canvas.until((c) => c.marks.every((m) => m.status === 'resolved') && c.rounds.length === 3)
    const after = canvas.value!
    expect(after.rounds[1]!.frames.map((f) => f.pick)).toEqual(['dropped', 'chosen'])
    expect(after.marks.map((m) => [m.id, m.status, m.sentIn, m.note])).toEqual([['m1', 'resolved', 1, 'Round 2 takes this on.'], ['m2', 'resolved', 1, 'Kept.']])
    const read = (await daemon.toolCalls(thread)).find((c) => c.name === 'studio_read')!
    expect(read.result?.text).toContain('Round 2: Answering marks')

    expect(await daemon.call('studio.outbox', { thread: thread.id })).toBeNull()
    await expect(daemon.dispatch('studio.send', { thread: thread.id })).rejects.toThrow(/Nothing to send/)
  })

  it("says why a frame wasn't captured, and builds only on frames there are", async () => {
    const gone = 'http://127.0.0.1:9/nothing'
    daemon = await testDaemon({
      extensions: [studioExtension({ generate: generator().generate })], pages: stills().pages,
      model: [
        callTool('studio_add', { brief: { ask: 'Try it' }, round: { kind: 'Directions' }, frames: [{ url: gone, label: 'Gone' }] }),
        callTool('studio_add', { round: { kind: 'Next', from: ['r9z'] } }),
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
      extensions: [studioExtension({ generate: gen.generate })], pages: stills().pages,
      model: [
        callTool('studio_add', { brief: { ask: 'Icons' }, round: { kind: 'Directions' }, frames: [{ url: `${base}/icons`, label: 'Icons' }] }),
        say('There.'),
        callTool('studio_generate', { prompt: 'Make it a pencil sketch', from: ['r1a'], n: 2, shape: 'landscape' }),
        callTool('studio_read', {}),
        say('Two sketches.'),
      ],
    })
    await daemon.dispatch('secrets.set', { key: KEY_SETTING, value: 'sk-test' })
    const thread = await daemon.thread('Icons please')
    const canvas = await daemon.watch<Canvas>(CANVAS, { scope: thread.id })
    await canvas.until((c) => Boolean(c.rounds[1]?.frames[0]?.snapshot))

    // The pane's prompt: one image from nothing, where the view's centre is.
    const made = await daemon.dispatch<{ round: string; frames: string[] }>('studio.generate', { thread: thread.id, prompt: 'A cat', n: 1, quality: 'low', centre: { x: 5000, y: 5000 } })
    expect(made).toEqual({ round: 'r2', frames: ['r2a'] })
    await canvas.until((c) => Boolean(c.rounds.find((r) => r.id === 'r2')?.frames[0]?.snapshot))
    const cat = canvas.value!.rounds.find((r) => r.id === 'r2')!
    expect(cat).toMatchObject({ kind: 'Prompt', frames: [{ id: 'r2a', kind: 'image', prompt: 'A cat', inputs: [], viewport: { width: 30, height: 20 }, model: 'gpt-image-2' }] })
    expect(cat.frames[0]!.capturing).toBeUndefined()
    expect(cat.frames[0]!.pos).toMatchObject({ w: 360 })
    expect(gen.asked[0]).toMatchObject({ prompt: 'A cat', n: 1, quality: 'low', size: { width: 1024, height: 1024 }, key: 'sk-test', model: 'gpt-image-2' })
    expect(gen.inputs[0]).toBe(0)

    // The agent's: two from r1a, beside it, the page's picture as their input.
    await daemon.send(thread, 'Sketch it')
    await daemon.idle(thread)
    const sketches = canvas.value!.rounds.find((r) => r.id === 'r3')!
    expect(sketches).toMatchObject({ from: ['r1a'], frames: [{ id: 'r3a', inputs: ['r1a'] }, { id: 'r3b', inputs: ['r1a'] }] })
    expect(sketches.frames.every((f) => f.snapshot)).toBe(true)
    expect(gen.asked[1]).toMatchObject({ prompt: 'Make it a pencil sketch', n: 2, size: { width: 1536, height: 1024 }, quality: 'medium' })
    expect(gen.inputs[1]).toBe(1)
    const calls = await daemon.toolCalls(thread)
    expect(calls.find((c) => c.name === 'studio_generate')!.result?.text).toContain('Made round 3: r3a, r3b.')
    expect(calls.find((c) => c.name === 'studio_read')!.result?.text).toContain('- r3a A image "Make it a pencil sketch" from r1a 30x20, picture')

    // Moved by hand, and taken off.
    await daemon.dispatch('studio.place', { thread: thread.id, items: [{ key: 'f:r1a', x: 10, y: 20, w: 500 }] })
    await canvas.until((c) => c.rounds[1]!.frames[0]!.pos?.w === 500)
    expect(canvas.value!.rounds[1]!.frames[0]!.pos).toEqual({ x: 10, y: 20, w: 500 })
    await daemon.dispatch('studio.remove', { thread: thread.id, frames: ['r2a'] })
    await canvas.until((c) => !c.rounds.some((r) => r.id === 'r2'))
    await expect(daemon.call('studio.snapshot', { thread: thread.id, frame: 'r2a' })).rejects.toThrow(/No picture of r2a/)
  })

  it('says what went wrong making an image, on its frames and to the agent', async () => {
    daemon = await testDaemon({
      extensions: [studioExtension({ generate: generator('Your prompt was rejected.').generate })],
      model: [callTool('studio_generate', { prompt: 'Something' }), say('Oh.')],
    })
    await daemon.dispatch('secrets.set', { key: KEY_SETTING, value: 'sk-test' })
    const thread = await daemon.thread('Make something')
    const [call] = await daemon.toolCalls(thread)
    expect(call!.result).toMatchObject({ isError: true, text: expect.stringContaining('Your prompt was rejected.') })
    const canvas = await daemon.watch<Canvas>(CANVAS, { scope: thread.id })
    await canvas.until((c) => Boolean(c.rounds[0]?.frames[0]?.error))
    expect(canvas.value!.rounds[0]!.frames[0]).toMatchObject({ error: 'Your prompt was rejected.' })
    expect(canvas.value!.rounds[0]!.frames[0]!.capturing).toBeUndefined()
  })
})
