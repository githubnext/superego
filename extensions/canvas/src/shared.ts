// What Canvas is, for both halves (spread into each), the canvas's shape, and the words the agent reads: the text of a
// send and its payload are made here, so the dialog's preview and the message sent are the same.
import type { ExtensionAbout } from '@superego/protocol'

/** A thread's canvas, kept with the thread (`superego.state`) and published as a live value scoped by its id. */
export const CANVAS = 'canvas.board'
/** The pane: the thread's iteration canvas. */
export const PANE = 'canvas'

export const about = {
  name: 'canvas', version: '1.0.0', api: '^5.75', title: 'Canvas', group: 'beside',
  description: 'A canvas beside the thread: frames of pages and generated images to mark up, prompt from and send to the agent.',
  panes: { [PANE]: "the thread's canvas: the brief, the agent's rounds of frames (captured pages and generated images), and the user's notes on them; no params" },
} satisfies ExtensionAbout

/** Its settings: the image model, and the OpenAI key it's asked with (else Settings → Providers' OpenAI key, else OPENAI_API_KEY from the user's login shell). */
export const KEY_SETTING = 'canvas.openai-key'
export const MODEL_SETTING = 'canvas.image-model'
export const DEFAULT_MODEL = 'gpt-image-2'

/** The shapes a prompt's images come in, as OpenAI's Images API takes them. */
export const IMAGE_SIZES = [
  { label: 'Square', width: 1024, height: 1024 },
  { label: 'Landscape', width: 1536, height: 1024 },
  { label: 'Portrait', width: 1024, height: 1536 },
] as const
export type Quality = 'low' | 'medium' | 'high'

/** The pictures the user can drop or paste onto the canvas, by type, and the file each is kept as. */
export const ADDED_TYPES = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif' } as const
export type AddedType = keyof typeof ADDED_TYPES
/** The most one may be (bytes): its base64 still goes in one message to the daemon. */
export const MAX_ADDED_BYTES = 16 * 1024 * 1024
/** The most added at once. */
export const MAX_ADDED = 20
/** The round dropped or pasted images make. */
export const ADDED_KIND = 'Added images'
export const PASTED_LABEL = 'Pasted image'

/** Where a frame's page is laid out when it's captured, and its colour scheme. */
export type Viewport = { width: number; height: number }
export type Scheme = 'light' | 'dark'

/** Where something was put by hand on the canvas, in world units: its top left and width (a frame keeps its aspect). */
export type Pos = { x: number; y: number; w: number }

export type Frame = {
  /** `r1a`: its round's number and its letter. */
  id: string
  letter: string
  label: string
  /** A page's address, captured into its snapshot; '' for a generated image. */
  url: string
  /** A page's viewport; a generated image's size in pixels. */
  viewport: Viewport
  /** 'image': generated from `prompt` (and `inputs`), or `added` by the user; not captured. Default 'page'. */
  kind?: 'page' | 'image'
  /** An image the user dropped or pasted onto the canvas (its label its file's name), not one made from a prompt. */
  added?: boolean
  /** A generated image's prompt, the frames it was made from (ids), and the model that made it. */
  prompt?: string
  inputs?: string[]
  model?: string
  /** Where it was put by hand; without one, the round's row places it. */
  pos?: Pos
  scheme: Scheme
  /** The snapshot's file (in the extension's folder), once captured. */
  snapshot?: string
  /** When it was captured (ms). */
  captured?: number
  /** Capturing now. */
  capturing?: boolean
  /** Why it couldn't be captured. */
  error?: string
  /** The round after picked it to go on with, or dropped it. */
  pick?: 'chosen' | 'dropped'
}

/** The agent's card in a round: "My read: …", "Questions", "Done: …", as Markdown. */
export type Card = { id: string; text: string; pos?: Pos }

export type Round = {
  /** `brief`, or `r1`, `r2`… */
  id: string
  /** 0 for the brief. */
  n: number
  /** "Directions", "Merge A and B", "In a lane"; the brief's is "The ask". */
  kind: string
  at: number
  /** The brief's: what the user asked, as a sticky note. */
  ask?: string
  cards: Card[]
  frames: Frame[]
  /** The frames it builds on (ids); none: the round before's chosen frames, else its card. */
  from?: string[]
  /** Where the brief's sticky note was put by hand. */
  askPos?: Pos
}

/** Where a mark is: in fractions of its frame (0–1 inside it; a note beside a frame goes past). */
export type Ellipse = { kind: 'ellipse'; x: number; y: number; w: number; h: number }
export type Pen = { kind: 'pen'; points: [number, number][] }
export type Note = { kind: 'note'; x: number; y: number }
export type Shape = Ellipse | Pen | Note

export type Mark = {
  id: string
  /** What it's on: a frame (`r2a`), or one of the agent's notes (`r2-1`; a pin only, `shape` placing it on the note). */
  on: string
  shape: Shape
  text?: string
  /** On a note: the words of it the user picked to say this about. */
  quote?: string
  /** pending until sent; sent until the agent resolves it. */
  status: 'pending' | 'sent' | 'resolved'
  at: number
  /** The round the canvas was at when it was sent. */
  sentIn?: number
  /** The agent's note as it resolved it: "Round 5 takes this on." */
  note?: string
}

export type Canvas = {
  /** Its shape's version (CANVAS_V; older ones are brought up to it by `migrate`, model.ts). */
  v?: number
  /** What the canvas is about, in a word or two: "deck-proofs". */
  title: string
  rounds: Round[]
  marks: Mark[]
  /** For mark ids. */
  seq: number
}

/** 2: world units are a page's CSS pixels (they were a 1280-wide page drawn 400 wide). 3: a mark is `on` a frame or a note (it was a frame's `frame`). */
export const CANVAS_V = 3
export const EMPTY: Canvas = { v: CANVAS_V, title: '', rounds: [], marks: [], seq: 0 }

export const DEFAULT_VIEWPORT: Viewport = { width: 1280, height: 800 }

// ── Finding things ─────────────────────────────────────────────────────────────────────────────────────────────────

export function frameOf(canvas: Canvas, id: string): { round: Round; frame: Frame } | undefined {
  for (const round of canvas.rounds) {
    const frame = round.frames.find((f) => f.id === id)
    if (frame) return { round, frame }
  }
  return undefined
}

export function noteOf(canvas: Canvas, id: string): { round: Round; card: Card } | undefined {
  for (const round of canvas.rounds) {
    const card = round.cards.find((c) => c.id === id)
    if (card) return { round, card }
  }
  return undefined
}

/** One of the agent's notes named for people: its round's, or the brief's. */
export const noteName = (round: Round) => round.n ? `your note on round ${round.n}` : 'your read of the brief'

export const lastRound = (canvas: Canvas) => canvas.rounds.reduce((n, r) => Math.max(n, r.n), 0)
export const pending = (canvas: Canvas) => canvas.marks.filter((m) => m.status === 'pending')

/** A frame named for people: its label, else its letter and round. */
export const frameName = (round: Round, frame: Frame) =>
  frame.label || (frame.prompt ? short(frame.prompt) : `${frame.letter} of round ${round.n}`)
const short = (text: string, most = 60) => text.length > most ? `${text.slice(0, most - 1).trimEnd()}…` : text

// ── What a send says ────────────────────────────────────────────────────────────────────────────────────────────────

const pct = (f: number) => `${Math.round(f * 100)}%`
const quote = (text: string) => `“${text.trim()}”`
const inside = (x: number, y: number) => x >= 0 && x <= 1 && y >= 0 && y <= 1

/** The middle of what a mark covers, in its frame's fractions. */
export function centreOf(shape: Shape): [number, number] {
  if (shape.kind === 'note') return [shape.x, shape.y]
  if (shape.kind === 'ellipse') return [shape.x + shape.w / 2, shape.y + shape.h / 2]
  const xs = shape.points.map((p) => p[0])
  const ys = shape.points.map((p) => p[1])
  return [(Math.min(...xs) + Math.max(...xs)) / 2, (Math.min(...ys) + Math.max(...ys)) / 2]
}

/** One mark as a line: where it is and what it says. */
export function describeMark(canvas: Canvas, mark: Mark): string {
  const said = mark.text?.trim() ? `: ${quote(mark.text)}` : ''
  const note = noteOf(canvas, mark.on)
  if (note) return `On ${noteName(note.round)}${mark.quote?.trim() ? `, where it says ${quote(mark.quote)}` : ''}${said}`
  const found = frameOf(canvas, mark.on)
  const name = found ? `“${frameName(found.round, found.frame)}”` : mark.on
  const where = found ? ` (round ${found.round.n})` : ''
  const { shape } = mark
  if (shape.kind === 'note') {
    return inside(shape.x, shape.y)
      ? `On ${name}${where}, ${pct(shape.x)} across and ${pct(shape.y)} down${said}`
      : `Note near ${name}${where}${said}`
  }
  if (shape.kind === 'ellipse') {
    const span = (a: number, b: number) => `${pct(Math.max(0, a))}–${pct(Math.min(1, b))}`
    return `Circled on ${name}${where}, ${span(shape.x, shape.x + shape.w)} across and ${span(shape.y, shape.y + shape.h)} down${said}`
  }
  const [x, y] = centreOf(shape)
  return `Drew on ${name}${where}, around ${pct(x)} across and ${pct(y)} down${said}`
}

/** The picture a send attaches: its file name. */
export const pictureName = (round: number) => `marks-round-${round}.png`

export type Outbox = {
  /** The marks it sends, in order. */
  marks: string[]
  /** The message, as the agent reads it (without the payload). */
  text: string
  payload: Payload
}

/** Where a frame's picture came from: a page captured, or an image made from a prompt (and the frames it was made from). */
export type Source =
  | { url: string; viewport: string; scheme: Scheme; captured?: string }
  | { image: { prompt: string; inputs: string[]; size: string; model?: string } }
  | { added: { name: string; size: string } }

export const sourceOf = (frame: Frame): Source => frame.added
  ? { added: { name: frame.label, size: `${frame.viewport.width}x${frame.viewport.height}` } }
  : frame.kind === 'image'
  ? { image: { prompt: frame.prompt ?? '', inputs: frame.inputs ?? [], size: `${frame.viewport.width}x${frame.viewport.height}`, ...(frame.model ? { model: frame.model } : {}) } }
  : {
    url: frame.url, viewport: `${frame.viewport.width}x${frame.viewport.height}`, scheme: frame.scheme,
    ...(frame.captured ? { captured: new Date(frame.captured).toISOString() } : {}),
  }

export type Payload = {
  canvas: string
  round: number
  /** The user's words that went with the marks. */
  note?: string
  marks: {
    id: string
    kind: Shape['kind']
    on: { id: string; name: string; round: number; source: Source } | { id: string; note: true; round: number } | { id: string }
    /** Where on its frame (fractions); on a note, where its pin is. */
    at: { x: number; y: number }
    shape: Shape
    text?: string
    /** On a note: the words of it it's about. */
    quote?: string
  }[]
}

/**
 * What sending the pending marks says, or undefined when there are none. `picture`: whether one goes with it; `note`:
 * the user's own words to go with them, first.
 */
export function outbox(canvas: Canvas, { picture, note }: { picture: boolean; note?: string }): Outbox | undefined {
  const marks = pending(canvas)
  if (!marks.length) return undefined
  const round = lastRound(canvas)
  const title = canvas.title || 'the canvas'
  const lines = marks.map((m, i) => `${i + 1}. ${describeMark(canvas, m)}`)
  const said = note?.trim()
  const text = [
    ...(said ? [said, ''] : []),
    `${marks.length} new mark${marks.length === 1 ? '' : 's'} on ${title}, round ${round}:`,
    '',
    ...lines,
    '',
    'Where each marked frame came from (a page\'s URL and viewport, an image\'s prompt and inputs, or the name of an image the user added) is in the payload.',
    ...(picture ? [`Attached: ${pictureName(round)}: each marked frame with its marks drawn on.`] : []),
    'Answer in a new round (canvas_add for pages, canvas_generate for images), and resolve each mark with canvas_resolve.',
  ].join('\n')
  const payload: Payload = {
    canvas: title,
    round,
    ...(said ? { note: said } : {}),
    marks: marks.map((m) => {
      const found = frameOf(canvas, m.on)
      const note = noteOf(canvas, m.on)
      const [x, y] = centreOf(m.shape)
      return {
        id: m.id,
        kind: m.shape.kind,
        on: found
          ? {
            id: found.frame.id, name: frameName(found.round, found.frame), round: found.round.n,
            source: sourceOf(found.frame),
          }
          : note ? { id: m.on, note: true as const, round: note.round.n } : { id: m.on },
        at: { x: round2(x), y: round2(y) },
        shape: m.shape,
        ...(m.text?.trim() ? { text: m.text.trim() } : {}),
        ...(m.quote?.trim() ? { quote: m.quote.trim() } : {}),
      }
    }),
  }
  return { marks: marks.map((m) => m.id), text, payload }
}

const round2 = (n: number) => Math.round(n * 100) / 100

/** What "Generate more" asks the agent for pages: the prompt, the frames it starts from, how many. */
export type PagesAsk = { prompt: string; from: string[]; n: number }

/** The message "Generate more" sends for pages: what to try, from which frames (where each came from), and how to answer. */
export function askText(canvas: Canvas, ask: PagesAsk): string {
  const title = canvas.title || 'the canvas'
  const from = ask.from.map((id) => {
    const found = frameOf(canvas, id)
    if (!found) return `- ${id}`
    const { frame } = found
    const where = frame.added ? `an image the user added (${frame.viewport.width}x${frame.viewport.height})`
      : frame.kind === 'image' ? `an image made from ${quote(frame.prompt ?? '')}` : frame.url
    return `- ${id} “${frameName(found.round, frame)}”: ${where}`
  })
  const n = `${ask.n} variant${ask.n === 1 ? '' : 's'}`
  return [
    `Generate more on ${title}: ${quote(ask.prompt)}`,
    '',
    ...(from.length ? [`From ${from.length === 1 ? 'this frame' : 'these frames'}:`, ...from, ''] : []),
    `Make ${n} as a new round of pages with canvas_add (a frame each, its own URL)${from.length ? `, building on ${ask.from.join(', ')} (its \`from\`)` : ''}.`,
  ].join('\n')
}

/** The payload as the agent alone is told it, after the words (`threads.send`'s `context`). */
export const payloadBlock = (box: Outbox) => `Payload:\n\`\`\`json canvas-payload\n${JSON.stringify(box.payload, null, 2)}\n\`\`\``
