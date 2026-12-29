// What Canvas is, for both halves (spread into each), the canvas's shape, and the words the agent reads: the text of a
// send and its payload are made here, so the dialog's preview and the message sent are the same.
import type { ExtensionAbout } from '@superegotools/protocol'

/** A thread's canvas, kept with the thread (`superego.state`) and published as a live value scoped by its id. */
export const CANVAS = 'canvas.board'
/** The pane: the thread's iteration canvas. */
export const PANE = 'canvas'

export const about = {
  name: 'canvas', version: '1.5.0', api: '^5.105', title: 'Canvas', group: 'beside',
  description: 'A canvas beside the thread: frames of pages and generated images to mark up, prompt from and send to the agent.',
  panes: { [PANE]: { key: [], about: "the thread's canvas: the brief, the agent's rounds of frames (captured pages and generated images), and the user's notes on them; no params" } },
} satisfies ExtensionAbout

/**
 * Its settings: the image models set up (`provider/model`, in the user's order; null until set: those recommended for
 * each provider that's signed in), the default among them (null: the first whose provider is signed in), and an OpenAI
 * key of Canvas's own from before keys lived in Settings → Models & Providers (still read, no longer shown).
 */
export const MODELS_SETTING = 'canvas.image-models'
export const MODEL_SETTING = 'canvas.image-model'
export const KEY_SETTING = 'canvas.openai-key'
/** Its section in Settings (Models & Providers), drawn by the UI half. */
export const SECTION = 'canvas'
/** The image models' settings as they are (`{ list, chosen }`), published so the pane asks `canvas.images` again as they change. */
export const IMAGE_SETTINGS = 'canvas.imageSettings'

/** Who makes a model's images: OpenAI (its Images API, or the ChatGPT plan), Google (the Gemini API's Nano Banana), OpenRouter (its Images API), or Replicate (predictions of any model there). */
export const IMAGE_PROVIDER_IDS = ['openai', 'google', 'openrouter', 'replicate'] as const
export type ImageProviderId = typeof IMAGE_PROVIDER_IDS[number]
export const IMAGE_PROVIDERS: Record<ImageProviderId, { name: string }> = {
  openai: { name: 'OpenAI' },
  google: { name: 'Google' },
  openrouter: { name: 'OpenRouter' },
  replicate: { name: 'Replicate' },
}

/**
 * What a model takes: the aspect ratios it makes (none: it picks its own shape), the qualities it offers of Canvas's
 * three (none: it has one), and how many reference images (`min` 1: an edit model, which needs one).
 */
export type ImageCaps = { ratios: string[]; qualities: Quality[]; references: { min: number; max: number } }
/** An image model, as `provider/model` (`openai/gpt-image-2`, `openrouter/black-forest-labs/flux-3-image`), its name and what it takes. */
export type ImageModel = { id: string; label: string; caps: ImageCaps }
/** One as the pane picks from: whose, and whether its images can be made here (its provider signed in), and why not. */
export type ImageModelEntry = ImageModel & { provider: ImageProviderId; ready: boolean; why?: string; listed: boolean }
/** Whether a provider's images can be made here, and why not. */
export type Readiness = { ready: boolean; why?: string }
/**
 * What `canvas.images` says: the models set up, in order (then any others asked about, `listed` false), the default
 * among them, and each provider's readiness.
 */
export type ImagesState = { models: ImageModelEntry[]; default?: string; providers: Record<ImageProviderId, Readiness> }
/** What `canvas.imageCatalog` says, for Settings: each provider, signed in or not, with the models it offers; the list and default as set. */
export type ImageCatalog = {
  providers: (Readiness & { id: ImageProviderId; name: string; models: ImageModel[]; error?: string })[]
  /** The models set up: as set, else those recommended (`recommended`). */
  list: string[]
  recommended: boolean
  /** The default as set (null: the first of the list whose provider is signed in), and the one that is. */
  chosen: string | null
  default?: string
}

/** A model's provider and its id there, or undefined for one that doesn't name a provider Canvas has. */
export function modelRef(id: string): { provider: ImageProviderId; model: string } | undefined {
  const at = id.indexOf('/')
  const provider = id.slice(0, at) as ImageProviderId
  return at > 0 && at < id.length - 1 && IMAGE_PROVIDER_IDS.includes(provider) ? { provider, model: id.slice(at + 1) } : undefined
}

/**
 * A model named as before models were `provider/model` (a prompt's, a frame's, the default setting's): Google's Gemini
 * ones by their names (`gemini-…`, `models/gemini-…`), the rest OpenAI's. One that names its provider already is as it is.
 */
export function qualify(model: string): string {
  if (modelRef(model)) return model
  const bare = model.replace(/^models\//, '')
  return /^gemini-/.test(bare) ? `google/${bare}` : `openai/${model}`
}

/** A model for people, when it isn't listed: its id at its provider. */
export const bareName = (id: string) => modelRef(id)?.model ?? id

/** The shapes a prompt's images come in, as OpenAI's Images API takes them, and the aspect ratio each is. */
export const IMAGE_SIZES = [
  { label: 'Square', width: 1024, height: 1024, ratio: '1:1' },
  { label: 'Landscape', width: 1536, height: 1024, ratio: '3:2' },
  { label: 'Portrait', width: 1024, height: 1536, ratio: '2:3' },
] as const

/** How far apart two shapes are: 0 the same, ln 2 one twice as wide for its height as the other. */
const skew = (a: number, b: number) => Math.abs(Math.log(a) - Math.log(b))
const ratioOf = (ratio: string) => { const [w, h] = ratio.split(':').map(Number) as [number, number]; return w > 0 && h > 0 ? w / h : NaN }

/** Of `ratios` (`3:2`, `16:9`; `auto` and the like skipped), the nearest a size's: undefined when there's none. */
export function nearestRatio(ratios: readonly string[], { width, height }: { width: number; height: number }): string | undefined {
  const want = width / height
  return ratios.filter((r) => Number.isFinite(ratioOf(r))).reduce<string | undefined>((best, r) => !best || skew(ratioOf(r), want) < skew(ratioOf(best), want) ? r : best, undefined)
}

/**
 * The shapes (indices of IMAGE_SIZES) a model makes: those it has a ratio near (a 4:3 for landscape where it has no
 * 3:2, not a 5:4 for square). None for a model that picks its own shape.
 */
export const shapesOf = (caps: ImageCaps): number[] => IMAGE_SIZES.flatMap((s, i) => {
  const near = nearestRatio(caps.ratios, s)
  return near && skew(ratioOf(near), s.width / s.height) < 0.2 ? [i] : []
})

/** Why a model can't be made from these many references, if it can't. */
export function referencesProblem(model: Pick<ImageModel, 'label' | 'caps'>, count: number): string | undefined {
  const { min, max } = model.caps.references
  if (count < min) return `${model.label} edits a picture: select ${min === 1 ? 'one' : `at least ${min}`} to make it from.`
  if (count > max) return max ? `${model.label} takes at most ${plural(max, 'reference image')}: take ${count - max} out.` : `${model.label} makes images from words alone: take the references out, or pick another model.`
  return undefined
}
export type Quality = 'low' | 'medium' | 'high'
/**
 * How a run of several images treats its prompt: `variants`, rewritten by the quick model into as many distinct
 * directions; `alternatives`, the prompt as written for each, only the image model's own randomness between them.
 */
export type RunMode = 'variants' | 'alternatives'
export const RUN_MODES: Record<RunMode, { label: string; about: string }> = {
  variants: { label: 'Variants', about: 'rewritten into distinct directions' },
  alternatives: { label: 'Alternatives', about: 'the prompt as written, each' },
}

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

const megabytes = (bytes: number) => `${(bytes / 1024 / 1024).toFixed(1).replace(/\.0$/, '')} MB`
/** What's wrong with a picture added, in words, the window's and the daemon's alike: by its file's name, else as pasted. */
export const addedProblem = {
  called: (name?: string) => name ? `“${name}”` : 'The pasted image',
  kind: (called: string, was?: string) => `${called} isn't a PNG, JPEG, WebP or GIF${was ? ` (it's ${was})` : ''}.`,
  size: (called: string, bytes: number) => `${called} is ${megabytes(bytes)}: images up to ${megabytes(MAX_ADDED_BYTES)} go on the canvas.`,
}

/** Where a frame's page is laid out when it's captured, and its colour scheme. */
export type Viewport = { width: number; height: number }
export type Scheme = 'light' | 'dark'

/**
 * Where something was put by hand on the canvas, in world units: its top left and width (a frame keeps its aspect). A
 * round's row kept where it was (rowPos): its head's top left and width, and `h`, how tall the row is from there.
 */
export type Pos = { x: number; y: number; w: number; h?: number }

/**
 * A frame's status, one at a time: being captured (a page), made (a prompt's image) or added (a picture dropped); failed,
 * and why; or ready, its picture in `snapshot` (a frame never captured has none). Kept without `ready`: a settled frame
 * has no `state`. Changed only by `frameTo` (model.ts).
 */
export type FrameState = { kind: 'capturing' } | { kind: 'ready' } | { kind: 'failed'; error: string }
/** A prompt's status: idle, running (making images), or failed (its last run couldn't start, or made nothing). Kept without `idle`. Changed only by `promptTo` (model.ts). */
export type PromptState = { kind: 'idle' } | { kind: 'running' } | { kind: 'failed'; error: string }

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
  /** The snapshot's file (in the extension's folder), once captured; kept while it's captured again, and if that fails. */
  snapshot?: string
  /** When it was captured (ms). */
  captured?: number
  /** Being captured (or made, or added) now, or why it last couldn't be; none: ready (`frameState`, model.ts, reads it). */
  state?: Exclude<FrameState, { kind: 'ready' }>
  /**
   * The failed state's error again, derived from `state` (written only by `frameTo`), for readers of the published
   * board that read a frame's `error` as it was before `state` (Gunk's export). Read `state`.
   */
  error?: string
  /** The round after picked it to go on with, or dropped it. */
  pick?: 'chosen' | 'dropped'
}

/**
 * A prompt as a thing on the canvas: its words, the frames it's made from (references), and how it makes images. Run, it
 * makes a set of images (frames of its round, each with its own prompt and inputs as they were then); run again, more,
 * after them. Changing it changes what later runs make, never what earlier ones made.
 */
export type PromptNode = {
  /** `r3-p`: its round's id. */
  id: string
  /** What to make; '' when only `variants` say it (a prompt from before nodes, its brief not kept). */
  text: string
  /** The frames it's made from (ids). */
  inputs: string[]
  /** How many images a run makes, without `variants`. */
  n: number
  size: Viewport
  quality: Quality
  /** The image model it makes images with (`provider/model`): picked on it, else the one its first run took (the default then). */
  model?: string
  /** How several images are made from `text`: fanned out into directions (variants, without one) or as written. */
  mode?: RunMode
  /** Exact prompts, one image each, instead of fanning `text` out into `n` directions. Changing `text` or `n`, or picking alternatives, drops them. */
  variants?: { label?: string; prompt: string }[]
  pos?: Pos
  /** How many frames its runs have made: the next one's letter. */
  made?: number
  /** Making images now, or why its last run couldn't start, or made nothing; none: idle (`promptState`, model.ts, reads it). */
  state?: Exclude<PromptState, { kind: 'idle' }>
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
  /**
   * Where its row was when what was in it was fixed there (as something was moved out of it by hand): its head stays
   * there, and the rows below keep below its room, wherever what was moved went.
   */
  rowPos?: Pos
  /** A prompt's round: the prompt, its frames what its runs made. */
  prompt?: PromptNode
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
  /** The highest round number given (rounds taken off since too), so a new round's id is never one an earlier had. */
  last?: number
}

/**
 * 2: world units are a page's CSS pixels (they were a 1280-wide page drawn 400 wide). 3: a mark is `on` a frame or a note
 * (it was a frame's `frame`). 4: a prompt's round has its prompt (`prompt`), to run again. 5: a prompt's and an image's
 * model is `provider/model` (it was the model's id alone, its provider guessed from it). 6: a prompt's and a frame's status
 * is one `state` (they were flags that could disagree: a prompt's `running` and `error`, a frame's `capturing` and
 * `error`); a pane reads a 5's flags by migrating it, so SHAPED stays. A new shape is a new minor of
 * `about.version`, and the pane draws only a machine's Canvas at it or later (SHAPED): the pane brings a canvas up to its
 * shape as the daemon would, so a daemon on an older shape keeps what the pane draws from it, and the two disagree.
 */
export const CANVAS_V = 6
/** The Canvas a machine runs for the pane to draw its canvases: the version that brought the last shape a pane can't read by migrating (5). */
export const SHAPED = 'ext:canvas@^1.4'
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

export function promptOf(canvas: Canvas, id: string): { round: Round; prompt: PromptNode } | undefined {
  const round = canvas.rounds.find((r) => r.prompt?.id === id)
  return round?.prompt ? { round, prompt: round.prompt } : undefined
}

/** A round's prompt's id. */
export const promptId = (round: string) => `${round}-p`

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
/** A new round's number: past every round's there is or was (a run of a round taken off may still be finishing). */
export const nextRound = (canvas: Canvas) => Math.max(canvas.last ?? 0, lastRound(canvas)) + 1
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
  /** The selected frames it sends (ids), in order. */
  frames: string[]
  /** The selected frames' own pictures to attach (those not drawn in the marks' picture): the frame, its snapshot's file, the name it's sent as. */
  pictures: { frame: string; snapshot: string; name: string }[]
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

/** A frame as the payload names it. */
export type FrameRef = { id: string; name: string; round: number; source: Source }
const refOf = (round: Round, frame: Frame): FrameRef => ({ id: frame.id, name: frameName(round, frame), round: round.n, source: sourceOf(frame) })

export type Payload = {
  canvas: string
  round: number
  /** The user's words that went with the marks. */
  note?: string
  marks: {
    id: string
    kind: Shape['kind']
    on: FrameRef | { id: string; note: true; round: number } | { id: string }
    /** Where on its frame (fractions); on a note, where its pin is. */
    at: { x: number; y: number }
    shape: Shape
    text?: string
    /** On a note: the words of it it's about. */
    quote?: string
  }[]
  /** The frames the user had selected and sent along. */
  selection?: FrameRef[]
}

/** A selected frame's picture, as it's attached: its id and its snapshot's kind (`r2a.png`, `r1b.jpg`). */
export const framePictureName = (frame: string, snapshot: string) => `${frame}${/\.[a-z0-9]+$/i.exec(snapshot)?.[0] ?? '.png'}`

export const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`
const list = (items: string[]) => items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`

/**
 * What sending says: the pending marks and the frames selected (`selection`, ids; one not on the canvas is left out),
 * or undefined when there's neither. `picture`: whether the marks' picture goes with it (each marked frame with its
 * marks drawn on); a selected frame not in it goes as its own picture. `note`: the user's own words, first.
 */
export function outbox(canvas: Canvas, { picture, note, selection = [] }: { picture: boolean; note?: string; selection?: string[] }): Outbox | undefined {
  const marks = pending(canvas)
  const chosen = [...new Set(selection)].flatMap((id) => frameOf(canvas, id) ?? [])
  if (!marks.length && !chosen.length) return undefined
  const round = lastRound(canvas)
  const title = canvas.title || 'the canvas'
  const said = note?.trim()
  // The marks' picture has each marked frame with a picture.
  const drawn = new Set(picture ? marks.flatMap((m) => frameOf(canvas, m.on)?.frame.snapshot ? [m.on] : []) : [])
  const pictures = chosen.flatMap(({ frame }) => frame.snapshot && !drawn.has(frame.id)
    ? [{ frame: frame.id, snapshot: frame.snapshot, name: framePictureName(frame.id, frame.snapshot) }] : [])
  const inMarks = chosen.filter(({ frame }) => drawn.has(frame.id)).map(({ frame }) => frame.id)
  const unseen = chosen.filter(({ frame }) => !frame.snapshot).map(({ frame }) => frame.id)
  const which = marks.length && chosen.length ? 'marked or selected' : marks.length ? 'marked' : 'selected'
  const text = [
    ...(said ? [said, ''] : []),
    ...(marks.length ? [
      `${plural(marks.length, 'new mark')} on ${title}, round ${round}:`,
      '',
      ...marks.map((m, i) => `${i + 1}. ${describeMark(canvas, m)}`),
      '',
    ] : []),
    ...(chosen.length ? [
      marks.length ? `Selected with them, ${plural(chosen.length, 'frame')}:` : `${plural(chosen.length, 'selected frame')} on ${title}, round ${round}:`,
      ...chosen.map(({ round, frame }) => `- ${frame.id} “${frameName(round, frame)}” (round ${round.n})`),
      '',
    ] : []),
    `Where each ${which} frame came from (a page's URL and viewport, an image's prompt and inputs, or the name of an image the user added) is in the payload.`,
    ...(picture && marks.length ? [`Attached: ${pictureName(round)}: each marked frame with its marks drawn on.`] : []),
    ...(pictures.length ? [`Attached: ${list(pictures.map((p) => p.name))}: ${pictures.length === 1 ? 'the selected frame' : 'each selected frame'} as it is.`] : []),
    ...(inMarks.length ? [`${list(inMarks)} ${inMarks.length === 1 ? 'is' : 'are'} in ${pictureName(round)}, with ${inMarks.length === 1 ? 'its' : 'their'} marks.`] : []),
    ...(unseen.length ? [`${list(unseen)} ${unseen.length === 1 ? 'has' : 'have'} no picture yet.`] : []),
    ...(marks.length ? ['Answer in a new round (canvas_add for pages, canvas_generate for images), and resolve each mark with canvas_resolve.'] : []),
    ...(chosen.length ? ['Name the selected frames by their ids where you build on them (canvas_add\'s round `from`, canvas_generate\'s `from`).'] : []),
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
        on: found ? refOf(found.round, found.frame) : note ? { id: m.on, note: true as const, round: note.round.n } : { id: m.on },
        at: { x: round2(x), y: round2(y) },
        shape: m.shape,
        ...(m.text?.trim() ? { text: m.text.trim() } : {}),
        ...(m.quote?.trim() ? { quote: m.quote.trim() } : {}),
      }
    }),
    ...(chosen.length ? { selection: chosen.map(({ round, frame }) => refOf(round, frame)) } : {}),
  }
  return { marks: marks.map((m) => m.id), frames: chosen.map(({ frame }) => frame.id), pictures, text, payload }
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
