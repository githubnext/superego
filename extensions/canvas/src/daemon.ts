// canvas, daemon half: a thread's canvas. The canvas (rounds, the agent's cards, frames, the user's marks) is kept with
// the thread (`superego.state`) and published, scoped by the thread, for the pane to draw. A frame is a picture: a page
// captured (`superego.pages.capture`, at 2× so it stays sharp zoomed in) or an image generated from a prompt and the
// frames it's made from (OpenAI's Images API with the user's key, else their ChatGPT plan through Sign in with Codex).
// The agent adds pages (`canvas_add`), makes images (`canvas_generate`), reads the canvas (`canvas_read`) and resolves
// the user's marks (`canvas_resolve`); the pane moves things, marks frames, prompts, and sends the marks to the thread
// (`threads.send`): the words, a picture with the marks drawn on, and the payload for the agent alone.
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { defineExtension, defineTool, section } from '@earendil-works/pi-durable'
import { arr, int, lit, num, obj, oneOf, opt, str, union } from '@earendil-works/pi-schema'
import { defineAction, defineDaemonExtension, sniff, type DaemonApi, type ProviderSignIn } from '@superego/daemon'
import { RpcError, type Json } from '@superego/protocol'
import {
  addImages, addPromptNode, addRun, arrange, duplicatePrompt, editPrompt, migrate, placeItems, removeItems, underAll, type AddedImage, type AddedPlace, type PromptChange,
} from './model.ts'
import {
  about, ADDED_TYPES, addedProblem, askText, CANVAS, MAX_ADDED, MAX_ADDED_BYTES, PASTED_LABEL, type AddedType, DEFAULT_MODEL, DEFAULT_VIEWPORT, EMPTY, describeMark, frameOf, IMAGE_SIZES, KEY_SETTING, lastRound, MODEL_SETTING, nextRound, noteOf, outbox, PANE,
  payloadBlock, pending, pictureName, promptOf, type Canvas, type Frame, type Mark, type Pos, type PromptNode, type Quality, type Round, type Scheme, type Shape,
} from './shared.ts'
import { createThumbnails } from './thumbnails.ts'
import { diversifyPrompt, fetchWith429Retry, runWithConcurrency, type Diversifier, type RetryOptions, type Variant } from './variants.ts'

const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'
/** What a prompt, or an image it was making, says when the daemon stopped before it was done. */
export const INTERRUPTED = 'Interrupted: Superego stopped before it was made. Run its prompt again.'
const NO_KEY = 'Images need an OpenAI API key or a ChatGPT plan: add a key in Settings → Providers or Settings → Canvas, set OPENAI_API_KEY in your shell, or Sign in with Codex in Settings → Providers.'
/** Codex's sign-in, in Settings → Providers: the user's ChatGPT plan. */
const CODEX = 'openai-codex'

/** What images are made with: an OpenAI API key, or the user's ChatGPT plan through their Codex sign-in. */
export type ImageAuth = { key: string } | { codex: ProviderSignIn }
/** A picture an image is made from: its bytes and their type (PNG, JPEG or WebP, as OpenAI takes them). */
export type InputImage = { data: Buffer; mimeType: string }
/** What an image generator is asked: a prompt, the pictures it's made from, how many, their size and quality. */
export type GenerateRequest = { prompt: string; inputs: InputImage[]; n: number; size: { width: number; height: number }; quality: Quality; model: string; auth: ImageAuth }
/** What it gives back: each image, a PNG. */
export type Generator = (request: GenerateRequest, signal: AbortSignal) => Promise<Buffer[]>

/**
 * OpenAI's images: with a key, the Images API (`generations` from a prompt alone, `edits` with the inputs as its
 * images); signed in with Codex, the same two on the ChatGPT plan's route, the inputs as data URLs.
 * Retries HTTP 429 responses with Retry-After / exponential backoff.
 */
export function openaiGenerator(retry?: RetryOptions): Generator {
  return async (request, signal) => {
    const { auth } = request
    return 'key' in auth ? imagesApi(request, auth.key, signal, retry) : codexImages(request, auth.codex, signal, retry)
  }
}

export const openai: Generator = openaiGenerator()

async function imagesApi({ prompt, inputs, n, size, quality, model }: GenerateRequest, key: string, signal: AbortSignal, retry?: RetryOptions): Promise<Buffer[]> {
  const sized = `${size.width}x${size.height}`
  const res = await fetchWith429Retry(() => {
    if (inputs.length) {
      const form = new FormData()
      for (const [k, v] of Object.entries({ model, prompt, n: String(n), size: sized, quality })) form.set(k, v)
      inputs.forEach(({ data, mimeType }, i) => form.append('image[]', new Blob([new Uint8Array(data)], { type: mimeType }), `input-${i + 1}.${extOf(mimeType)}`))
      return fetch('https://api.openai.com/v1/images/edits', { method: 'POST', headers: { authorization: `Bearer ${key}` }, body: form, signal })
    }
    return fetch('https://api.openai.com/v1/images/generations', {
      method: 'POST', signal,
      headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
      body: JSON.stringify({ model, prompt, n, size: sized, quality }),
    })
  }, signal, retry)
  const out = await res.json().catch(() => ({})) as { data?: { b64_json?: string }[]; error?: { message?: string } }
  if (!res.ok || !out.data) throw new Error(out.error?.message ?? `OpenAI answered ${res.status}.`)
  return out.data.flatMap((d) => d.b64_json ? [Buffer.from(d.b64_json, 'base64')] : [])
}

/** The ChatGPT plan's image route, through the Codex sign-in (the daemon adds the token): as the Codex CLI asks it. */
async function codexImages({ prompt, inputs, n, size, quality, model }: GenerateRequest, codex: ProviderSignIn, signal: AbortSignal, retry?: RetryOptions): Promise<Buffer[]> {
  const images = inputs.map(({ data, mimeType }) => ({ image_url: `data:${mimeType};base64,${data.toString('base64')}` }))
  const body = JSON.stringify({ ...(images.length ? { images } : {}), model, prompt, n, size: `${size.width}x${size.height}`, quality })
  const route = inputs.length ? 'images/edits' : 'images/generations'
  const res = await fetchWith429Retry(
    () => codex.fetch(route, { method: 'POST', signal, headers: { 'content-type': 'application/json' }, body }),
    signal,
    retry,
  )
  const text = await res.text()
  let out: { data?: { b64_json?: string }[] } & Record<string, unknown> = {}
  // Not JSON (a proxy's page, plain words): what it said is read from the text instead.
  try { out = JSON.parse(text) } catch {}
  if (!res.ok || !Array.isArray(out.data)) throw new Error(routeWords(out, text) ?? `ChatGPT answered ${res.status}.`)
  return out.data.flatMap((d) => d.b64_json ? [Buffer.from(d.b64_json, 'base64')] : [])
}

/** What the route said went wrong, in its words: `error.message`, `detail` (or its `message`), else a short text. */
function routeWords(out: Record<string, unknown>, text: string): string | undefined {
  const said = (value: unknown): string | undefined => {
    if (typeof value === 'string') return value.trim() || undefined
    if (value && typeof value === 'object') return said((value as { message?: unknown }).message)
    return undefined
  }
  const words = said(out.error) ?? said(out.detail) ?? said(out.message)
  if (words) return words
  const plain = text.trim()
  return plain && plain.length <= 500 && !plain.startsWith('<') && !plain.startsWith('{') ? plain : undefined
}

/** A PNG's size, from its header. */
const pngSize = (png: Buffer) => ({ width: png.readUInt32BE(16), height: png.readUInt32BE(20) })

const extOf = (mimeType: string) => ADDED_TYPES[mimeType as AddedType] ?? 'png'
/** The pictures OpenAI makes images from. */
const INPUT_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp'])

/** A picture the user added, as it came: base64, the type it said it was, its file's name, the size the window measured. */
export type AddedFile = { data: string; mimeType?: string; name?: string; width?: number; height?: number }
/** One that will do: its bytes, its type (by its bytes, not its name), the file it's kept as, its label and size. */
type Checked = { bytes: Buffer; mimeType: AddedType; ext: string; image: AddedImage }

/** An added picture read and checked: one of ADDED_TYPES by its bytes, no bigger than MAX_ADDED_BYTES, its size known. */
export function checkAdded(file: AddedFile): Checked {
  const name = file.name?.trim()
  const called = addedProblem.called(name)
  const bytes = Buffer.from(file.data, 'base64')
  if (!bytes.length) throw new RpcError('invalid_params', `${called} is empty.`)
  if (bytes.length > MAX_ADDED_BYTES) throw new RpcError('invalid_params', addedProblem.size(called, bytes.length))
  const kind = sniff(bytes)
  if (!kind || !(kind.mimeType in ADDED_TYPES)) throw new RpcError('invalid_params', addedProblem.kind(called, kind?.ext.toUpperCase()))
  // The header's size, else what the window measured.
  const width = kind.width ?? file.width
  const height = kind.height ?? file.height
  if (!width || !height) throw new RpcError('invalid_params', `${called}'s size couldn't be read from it.`)
  const mimeType = kind.mimeType as AddedType
  const label = name ? name.replace(/\.[a-z0-9]{2,5}$/i, '') || name : PASTED_LABEL
  return { bytes, mimeType, ext: ADDED_TYPES[mimeType], image: { label, viewport: { width, height } } }
}

export type CanvasOptions = { generate?: Generator; diversify?: Diversifier; retry?: RetryOptions }

export function canvasExtension(options: CanvasOptions = {}) {
  const generator = options.generate ?? (options.retry ? openaiGenerator(options.retry) : openai)
  return defineDaemonExtension({
    ...about,
    // Bundled, it reads the key without asking; declared all the same, so Settings says it does.
    // Codex's sign-in isn't a key: requests are made with it by the daemon (`providerSignIn`), bundled extensions' only.
    providerKeys: ['openai'],
    settings: [{
      id: 'canvas', title: 'Canvas', description: 'Images made on the canvas, by OpenAI.',
      settings: [
        { key: KEY_SETTING, title: 'OpenAI API key', description: 'Without one, the OpenAI API key from Settings → Providers, then OPENAI_API_KEY from your login shell, then your ChatGPT plan if you Sign in with Codex.', type: { type: 'secret' } },
        { key: MODEL_SETTING, title: 'Image model', type: { type: 'string' }, default: DEFAULT_MODEL },
      ],
    }],
    setup: (superego) => setup(superego, generator, options.diversify),
  })
}

export default canvasExtension()

function setup(superego: DaemonApi, generator: Generator, diversify?: Diversifier) {
  const canvases = superego.state<Canvas>({ publish: { key: CANVAS, empty: EMPTY } })
  const settle = ({ capturing: _, ...rest }: Frame): Frame => rest

  /** What this daemon is making now, by thread: prompts running (`thread\nr3-p`), and the images their runs make (`thread\nr3a`). */
  const inFlight = new Set<string>()
  const making = new Set<string>()
  const slotOf = (thread: string, id: string) => `${thread}\n${id}`
  /**
   * A canvas without what no run of this daemon's is making: a prompt kept as running, or an image as being made, when the
   * daemon stopped part way (quit, crashed, restarted). Each says it was interrupted, so the prompt can be run again.
   */
  const interrupted = (thread: string, canvas: Canvas): Canvas => {
    let changed = false
    const rounds = canvas.rounds.map((r) => {
      const stale = r.prompt?.running && !inFlight.has(slotOf(thread, r.prompt.id))
      const frames = r.frames.map((f) => {
        if (!f.capturing || f.kind !== 'image' || f.added || making.has(slotOf(thread, f.id))) return f
        changed = true
        return { ...settle(f), error: INTERRUPTED }
      })
      if (!stale && frames.every((f, i) => f === r.frames[i])) return r
      changed = true
      if (!stale) return { ...r, frames }
      const { running: _, ...prompt } = r.prompt!
      return { ...r, frames, prompt: { ...prompt, error: INTERRUPTED } }
    })
    return changed ? { ...canvas, rounds } : canvas
  }
  const read = async (thread: string): Promise<Canvas> => interrupted(thread, migrate((await canvases.get(thread)) ?? EMPTY))
  // Every change keeps what was interrupted so.
  const edit = (thread: string, change: (canvas: Canvas) => Canvas) => canvases.update(thread, (c) => change(interrupted(thread, migrate(c ?? EMPTY))))

  // Started, what the daemon before was making and didn't finish is said to be interrupted, on each thread's canvas.
  void (async () => {
    const threads = [...await superego.threads.list(), ...await superego.threads.list({ archived: true })]
    for (const { id } of threads) {
      const kept = await canvases.get(id)
      if (!kept) continue
      const now = migrate(kept)
      const after = interrupted(id, now)
      if (after === now) continue
      const stopped = after.rounds.flatMap((r) => [...(r.prompt?.error === INTERRUPTED ? [r.prompt.id] : []), ...r.frames.filter((f) => f.error === INTERRUPTED).map((f) => f.id)])
      console.error(`canvas: thread ${id}: interrupted before they were made: ${stopped.join(', ')}`)
      await edit(id, (c) => c)
    }
  })().catch((error: Error) => { if (!superego.signal.aborted) console.error(`canvas: looking for images left unmade: ${error.message}`) })

  const snapshots = join(superego.dir, 'snapshots')
  const fileOf = (thread: string, name: string) => join(snapshots, thread, name)
  // Each picture at the sizes the pane draws it (thumbnails.ts), the larger ones made ahead as they're kept.
  const sizes = createThumbnails({ dir: join(superego.dir, 'sizes') })
  const save = async (thread: string, name: string, data: Buffer) => {
    await mkdir(join(snapshots, thread), { recursive: true })
    await writeFile(fileOf(thread, name), data)
    sizes.ahead(fileOf(thread, name))
  }
  // A file that's gone already is what removing it wanted.
  const drop = async (thread: string, name: string) => {
    await sizes.forget(fileOf(thread, name))
    await rm(fileOf(thread, name), { force: true })
  }

  /** Change the frames `change` answers for; undefined leaves one as it is. */
  const editFrames = (thread: string, change: (frame: Frame) => Frame | undefined) => edit(thread, (canvas) => ({
    ...canvas, rounds: canvas.rounds.map((r) => ({ ...r, frames: r.frames.map((f) => change(f) ?? f) })),
  }))
  const setFrame = (thread: string, id: string, change: (frame: Frame) => Frame) => editFrames(thread, (f) => f.id === id ? change(f) : undefined)
  /** A frame's picture as it's kept, and its type by its bytes. */
  const pictureOf = async (thread: string, id: string, snapshot: string) => {
    const data = await readFile(fileOf(thread, snapshot)).catch(() => undefined)
    if (!data) throw new RpcError('not_found', `${id}'s picture is gone: capture, make or add it again.`)
    return { data, mimeType: sniff(data)?.mimeType ?? 'image/png' }
  }

  // ── Capturing ────────────────────────────────────────────────────────────────────────────────────────────────────

  /** Capture a page frame into its snapshot; its error, if it couldn't. */
  async function captureFrame(thread: string, frame: Frame): Promise<string | undefined> {
    await setFrame(thread, frame.id, (f) => ({ ...f, capturing: true, error: undefined }))
    const at = Date.now()
    const name = `${frame.id}-${at}.png`
    try {
      const still = await superego.pages.capture(thread, { url: frame.url, ...frame.viewport, scheme: frame.scheme, scale: 2 })
      await save(thread, name, Buffer.from(still.data, 'base64'))
      const before = frameOf(await read(thread), frame.id)?.frame.snapshot
      await setFrame(thread, frame.id, (f) => ({ ...settle(f), snapshot: name, captured: at, error: undefined }))
      if (before && before !== name) await drop(thread, before)
      return undefined
    } catch (error) {
      const message = (error as Error).message
      if (!superego.signal.aborted) await setFrame(thread, frame.id, (f) => ({ ...settle(f), error: message }))
      return message
    }
  }

  // ── Generating ───────────────────────────────────────────────────────────────────────────────────────────────────

  /**
   * What images are made with: an OpenAI key (Canvas's setting, else the one `providerKey` finds: Settings → Providers',
   * else OPENAI_API_KEY from the user's login shell or the daemon's environment), else the ChatGPT plan, signed in with
   * Codex. Without either, why: nothing anywhere, or the login shell that couldn't be read (so whether it sets a key
   * isn't known).
   */
  async function findAuth(): Promise<{ auth: ImageAuth } | { why: string }> {
    const set = await superego.secrets.get(KEY_SETTING)
    if (set) return { auth: { key: set } }
    const login = await superego.loginEnv()
    const key = await superego.providerKey('openai')
    if (key) return { auth: { key } }
    const codex = await superego.providerSignIn(CODEX)
    if (codex) return { auth: { codex } }
    if ('error' in login) return { why: `${login.error}, so OPENAI_API_KEY couldn't be looked for there. Add an OpenAI API key in Settings → Providers or Settings → Canvas, Sign in with Codex there, or try again.` }
    return { why: NO_KEY }
  }

  async function authOf(): Promise<ImageAuth> {
    const found = await findAuth()
    if ('auth' in found) return found.auth
    throw new RpcError('failed', found.why)
  }

  type GenerateSpec = {
    prompt: string
    variants?: { label?: string; prompt: string }[]
    from: string[]
    n: number
    size: { width: number; height: number }
    quality: Quality
    centre?: { x: number; y: number }
  }

  const fanOut: Diversifier = diversify ?? ((req, signal) => diversifyPrompt((r) => superego.complete(r), req, signal))

  /** Change a prompt, if it's still on the canvas. */
  const setPrompt = (thread: string, id: string, change: (prompt: PromptNode) => PromptNode) => edit(thread, (canvas) => ({
    ...canvas, rounds: canvas.rounds.map((r) => r.prompt?.id === id ? { ...r, prompt: change(r.prompt) } : r),
  }))
  /** A prompt's settings changed, its references checked to be frames on the canvas. */
  const changePrompt = (thread: string, id: string, change: PromptChange) => edit(thread, (canvas) => {
    if (!promptOf(canvas, id)) throw new RpcError('not_found', `No prompt ${id} on the canvas.`)
    for (const f of change.inputs ?? []) if (!frameOf(canvas, f)) throw new RpcError('not_found', `No frame ${f} on the canvas.`)
    return editPrompt(canvas, id, change)
  })

  /** A prompt on the canvas, its round, nothing made yet: the references it names must be frames on it. */
  async function addPromptTo(thread: string, spec: GenerateSpec): Promise<Round> {
    let round: Round | undefined
    await edit(thread, (canvas) => {
      for (const id of spec.from) if (!frameOf(canvas, id)) throw new RpcError('not_found', `No frame ${id} on the canvas.`)
      const made = addPromptNode(canvas, {
        text: spec.prompt, ...(spec.variants?.length ? { variants: spec.variants } : {}), inputs: spec.from, n: spec.n, size: spec.size, quality: spec.quality,
        centre: spec.centre ?? underAll(arrange(canvas)),
      })
      round = made.round
      return { ...made.canvas, title: canvas.title || 'images' }
    })
    return round!
  }

  /**
   * Run a prompt: its images made in the background, after those it made before. It's kept whatever happens: why a run
   * couldn't start (no key, a reference gone) is said on it, and thrown; one that made nothing says so on it too. Its
   * settings are read as the run starts: changed meanwhile, they're the next run's. The run's frames, and a promise of
   * what went wrong making them.
   */
  async function runPrompt(thread: string, id: string): Promise<{ round: Round; frames: Frame[]; done: Promise<string[]> }> {
    const slot = slotOf(thread, id)
    if (inFlight.has(slot)) throw new RpcError('failed', `${id} is making images already: wait for them, or duplicate it to run it alongside.`)
    inFlight.add(slot)
    let run: { round: Round; frames: Frame[]; prompt: PromptNode; inputs: InputImage[]; auth: ImageAuth; model: string }
    try {
      const found = promptOf(await read(thread), id)
      if (!found) throw new RpcError('not_found', `No prompt ${id} on the canvas.`)
      try {
        const auth = await authOf()
        const model = superego.settings.get<string | null>(MODEL_SETTING) || DEFAULT_MODEL
        // The pictures it's made from, read first: one that's missing, or of a kind OpenAI doesn't take, stops it before any image is begun.
        const before = await read(thread)
        const refs = promptOf(before, id)?.prompt.inputs ?? []
        const inputs = await Promise.all(refs.map(async (ref): Promise<InputImage> => {
          const frame = frameOf(before, ref)?.frame
          if (!frame) throw new RpcError('not_found', `No frame ${ref} on the canvas.`)
          if (!frame.snapshot) throw new RpcError('failed', `${ref} has no picture yet to make an image from.`)
          const { data, mimeType } = await pictureOf(thread, ref, frame.snapshot)
          if (!INPUT_TYPES.has(mimeType)) throw new RpcError('invalid_params', `${ref} is ${mimeType === 'image/gif' ? 'a GIF' : mimeType}: images are made from PNG, JPEG or WebP pictures.`)
          return { data, mimeType }
        }))
        let made: ReturnType<typeof addRun> | undefined
        await edit(thread, (canvas) => {
          const now = promptOf(canvas, id)?.prompt
          // Its references changed while their pictures were read: those read aren't what it says now.
          if (now && now.inputs.join() !== refs.join()) throw new RpcError('failed', `${id}'s references changed as it started: run it again.`)
          try { made = addRun(canvas, id, model) } catch (error) { throw new RpcError('invalid_params', (error as Error).message) }
          // Its images this daemon's to make from the moment they're on the canvas.
          for (const f of made.frames) making.add(slotOf(thread, f.id))
          return made.canvas
        })
        run = { round: made!.round, frames: made!.frames, prompt: made!.round.prompt!, inputs, auth, model }
      } catch (error) {
        const message = (error as Error).message
        console.error(`canvas: running ${id} in thread ${thread}: ${message}`)
        if (!superego.signal.aborted) await setPrompt(thread, id, (p) => ({ ...p, error: message }))
        throw error
      }
    } catch (error) {
      inFlight.delete(slot)
      throw error
    }
    const { round, frames, prompt, inputs, auth, model } = run
    const done = (async () => {
      const problems: string[] = []
      try {
        let variants: Variant[]
        if (prompt.variants?.length) {
          variants = prompt.variants.map((v) => ({ label: v.label ?? '', prompt: v.prompt }))
        } else if (frames.length > 1) {
          const same = () => Array.from({ length: frames.length }, () => ({ label: '', prompt: prompt.text }))
          try {
            variants = await fanOut({ prompt: prompt.text, n: frames.length, hasInputs: inputs.length > 0, thread }, superego.signal)
            if (variants.length !== frames.length) {
              console.warn(`canvas: diversifier returned ${variants.length} variants for ${frames.length} frames; falling back to original prompt.`)
              variants = same()
            }
          } catch (error) {
            if (!superego.signal.aborted) console.error(`canvas: prompt fan-out failed, falling back to original prompt:`, error)
            variants = same()
          }
          // Each frame's label and prompt, as soon as fan-out is done.
          if (!superego.signal.aborted) {
            const byId = new Map(frames.map((f, i) => [f.id, variants[i]!]))
            await editFrames(thread, (f) => {
              const v = byId.get(f.id)
              return v ? { ...f, label: v.label, prompt: v.prompt } : undefined
            })
          }
        } else {
          variants = [{ label: '', prompt: prompt.text }]
        }

        if (superego.signal.aborted) return []
        // Cap Codex (ChatGPT plan) concurrency to 2 to avoid 429 bursts; OpenAI API keys allow up to 4.
        const concurrency = 'key' in auth ? 4 : 2
        await runWithConcurrency(frames, concurrency, async (frame, i) => {
          if (superego.signal.aborted) return
          const variant = variants[i]!
          try {
            const images = await generator({ prompt: variant.prompt, inputs, n: 1, size: prompt.size, quality: prompt.quality, model, auth }, superego.signal)
            const png = images[0]
            if (!png) {
              const message = 'No image came back.'
              problems.push(`${frame.id}: ${message}`)
              if (!superego.signal.aborted) await setFrame(thread, frame.id, (f) => ({ ...settle(f), error: message }))
              return
            }
            const at = Date.now()
            const name = `${frame.id}-${at}.png`
            await save(thread, name, png)
            if (!superego.signal.aborted) {
              await setFrame(thread, frame.id, (f) => ({ ...settle(f), snapshot: name, captured: at, viewport: pngSize(png), error: undefined }))
            }
          } catch (error) {
            const message = (error as Error).message
            problems.push(message)
            if (!superego.signal.aborted) {
              console.error(`canvas: generating ${frame.id} in thread ${thread}: ${message}`)
              await setFrame(thread, frame.id, (f) => ({ ...settle(f), error: message }))
            }
          } finally {
            making.delete(slotOf(thread, frame.id))
          }
        })
        return problems
      } finally {
        // Settled before it's let go: until then, it's this daemon's, not interrupted.
        if (!superego.signal.aborted) {
          const failed = problems.length && problems.length >= frames.length ? `None of its images could be made: ${problems[0]}` : undefined
          await setPrompt(thread, id, ({ running: _, error: __, ...p }) => ({ ...p, ...(failed ? { error: failed } : {}) }))
            .catch((error: Error) => console.error(`canvas: settling ${id} in thread ${thread}: ${error.message}`))
        }
        for (const f of frames) making.delete(slotOf(thread, f.id))
        inFlight.delete(slot)
      }
    })()
    return { round, frames, done }
  }

  /** A prompt put on the canvas and run: its round, the frames it's making, and a promise of what went wrong. */
  async function generate(thread: string, spec: GenerateSpec): Promise<{ round: Round; frames: Frame[]; done: Promise<string[]> }> {
    const round = await addPromptTo(thread, spec)
    return runPrompt(thread, round.prompt!.id)
  }

  // ── Adding images ────────────────────────────────────────────────────────────────────────────────────────────────

  /**
   * Pictures the user dropped or pasted, put on the canvas where `place` says: each checked first (none is added if one
   * won't do, and the error names it), then its frame made, then its file kept beside the snapshots.
   */
  async function addFiles(thread: string, files: AddedFile[], place: AddedPlace): Promise<{ round: Round; frames: Frame[] }> {
    const checked = files.map(checkAdded)
    let made: { round: Round; frames: Frame[] } | undefined
    await edit(thread, (canvas) => {
      let next
      try { next = addImages(canvas, checked.map((c) => c.image), place) } catch (error) { throw new RpcError('invalid_params', (error as Error).message) }
      made = { round: next.round, frames: next.frames }
      return { ...next.canvas, title: canvas.title || 'images' }
    })
    const { round, frames } = made!
    const at = Date.now()
    const names = frames.map((f, i) => `${f.id}-${at}.${checked[i]!.ext}`)
    try {
      await Promise.all(checked.map((c, i) => save(thread, names[i]!, c.bytes)))
    } catch (error) {
      const message = `Couldn't keep it: ${(error as Error).message}`
      console.error(`canvas: adding images in thread ${thread}: ${message}`)
      const ids = new Set(frames.map((f) => f.id))
      await editFrames(thread, (f) => ids.has(f.id) ? { ...settle(f), error: message } : undefined)
      throw new RpcError('failed', message)
    }
    const kept = new Map(frames.map((f, i) => [f.id, names[i]!]))
    await editFrames(thread, (f) => { const snapshot = kept.get(f.id); return snapshot ? { ...settle(f), snapshot, captured: at } : undefined })
    return { round, frames }
  }

  // ── Adding pages ─────────────────────────────────────────────────────────────────────────────────────────────────

  type FrameSpec = { url: string; label?: string; width?: number; height?: number; scheme?: Scheme }
  type AddSpec = {
    title?: string
    brief?: { ask: string; read?: string }
    round?: { kind: string; card?: string; from?: string[] }
    card?: string
    frames?: FrameSpec[]
    pick?: { frame: string; as: 'chosen' | 'dropped' | 'none' }[]
  }

  /** Add what's asked; the frames made, to capture, and what was done, in words. */
  async function add(thread: string, spec: AddSpec): Promise<{ frames: Frame[]; done: string[] }> {
    const done: string[] = []
    let made: Frame[] = []
    let problem: string | undefined
    await edit(thread, (canvas) => {
      const next = { ...canvas, rounds: [...canvas.rounds] }
      const ids = new Set(next.rounds.flatMap((r) => r.frames.map((f) => f.id)))
      for (const f of spec.round?.from ?? []) if (!ids.has(f)) { problem = `No frame ${f} to build on (frames: ${[...ids].join(', ') || 'none'}).`; return canvas }
      for (const p of spec.pick ?? []) if (!ids.has(p.frame)) { problem = `No frame ${p.frame} to pick.`; return canvas }
      if (spec.title) { next.title = spec.title; done.push(`titled it “${spec.title}”`) }
      if (spec.brief) {
        const old = next.rounds.find((r) => r.n === 0)
        const brief: Round = {
          id: 'brief', n: 0, kind: 'The ask', at: old?.at ?? Date.now(), ask: spec.brief.ask,
          cards: spec.brief.read ? [{ id: 'brief-1', text: spec.brief.read }] : old?.cards ?? [], frames: old?.frames ?? [],
          ...(old?.askPos ? { askPos: old.askPos } : {}),
        }
        next.rounds = [brief, ...next.rounds.filter((r) => r.n !== 0)]
        done.push(old ? 'changed the brief' : 'added the brief')
      }
      if (spec.round) {
        const n = nextRound(next)
        next.last = n
        next.rounds.push({
          id: `r${n}`, n, kind: spec.round.kind, at: Date.now(), cards: [], frames: [],
          ...(spec.round.from?.length ? { from: spec.round.from } : {}),
        })
        done.push(`added round ${n} (${spec.round.kind})`)
      }
      const card = spec.round?.card ?? spec.card
      const target = next.rounds.at(-1)
      if ((card || spec.frames?.length) && !target) { problem = 'Start with a brief or a round.'; return canvas }
      if (target && card) {
        const i = next.rounds.length - 1
        next.rounds[i] = { ...target, cards: [...target.cards, { id: `${target.id}-${target.cards.length + 1}`, text: card }] }
        done.push(`added a card to ${target.n ? `round ${target.n}` : 'the brief'}`)
      }
      if (target && spec.frames?.length) {
        const i = next.rounds.length - 1
        const round = next.rounds[i]!
        made = spec.frames.map((f, k): Frame => {
          const letter = LETTERS[(round.frames.length + k) % LETTERS.length]!
          return {
            id: `${round.id === 'brief' ? 'b' : round.id}${letter.toLowerCase()}`, letter, label: f.label ?? '', url: f.url,
            viewport: { width: f.width ?? DEFAULT_VIEWPORT.width, height: f.height ?? DEFAULT_VIEWPORT.height },
            scheme: f.scheme ?? 'light', capturing: true,
          }
        })
        next.rounds[i] = { ...round, frames: [...round.frames, ...made] }
        done.push(`added ${made.length} frame${made.length === 1 ? '' : 's'} to ${round.n ? `round ${round.n}` : 'the brief'}: ${made.map((f) => f.id).join(', ')}`)
      }
      if (spec.pick?.length) {
        const picks = new Map(spec.pick.map((p) => [p.frame, p.as]))
        next.rounds = next.rounds.map((r) => ({
          ...r,
          frames: r.frames.map((f) => {
            const as = picks.get(f.id)
            if (!as) return f
            const { pick: _, ...rest } = f
            return as === 'none' ? rest : { ...rest, pick: as }
          }),
        }))
        done.push(spec.pick.map((p) => `${p.frame} ${p.as === 'none' ? 'unpicked' : p.as}`).join(', '))
      }
      return next
    })
    if (problem) throw new Error(problem)
    return { frames: made, done }
  }

  /** Open the thread's canvas beside it, unless it's open already. */
  async function show(thread: string) {
    const info = await superego.threads.get(thread)
    if (info.panes?.some((p) => p.kind === PANE)) return
    await superego.dispatch('pane.open', { thread, kind: PANE }).catch((error: Error) => console.error(`canvas: opening the canvas: ${error.message}`))
  }

  // ── Sending marks ────────────────────────────────────────────────────────────────────────────────────────────────

  /**
   * Send the pending marks and the frames selected: the user's note, the words, the picture of the marks the pane drew
   * (if it could), each selected frame's own picture (but those drawn in the marks' one), and the payload for the agent alone.
   */
  async function send(thread: string, { picture, note, selection = [] }: { picture?: { name: string; mimeType: string; data: string }; note?: string; selection?: string[] }) {
    const canvas = await read(thread)
    for (const id of selection) if (!frameOf(canvas, id)) throw new RpcError('not_found', `No frame ${id} on the canvas.`)
    const box = outbox(canvas, { picture: Boolean(picture), selection, note })
    if (!box) throw new RpcError('invalid_params', 'Nothing to send: mark a frame or select one first.')
    const round = lastRound(canvas)
    const frames = await Promise.all(box.pictures.map(async (p) => {
      const { data, mimeType } = await pictureOf(thread, p.frame, p.snapshot)
      return { name: p.name, mimeType, data: data.toString('base64') }
    }))
    const attachments = [...(picture && box.marks.length ? [{ ...picture, name: pictureName(round) }] : []), ...frames]
    await superego.threads.send(thread, box.text, { context: payloadBlock(box), ...(attachments.length ? { attachments } : {}) })
    const sent = new Set(box.marks)
    if (sent.size) await edit(thread, (c) => ({ ...c, marks: c.marks.map((m) => sent.has(m.id) && m.status === 'pending' ? { ...m, status: 'sent', sentIn: round } : m) }))
    return { sent: box.marks.length, frames: box.frames.length }
  }

  // ── The pane's reads and actions ─────────────────────────────────────────────────────────────────────────────────

  const thread = str({ minLength: 1 })
  const shape = union([
    obj({ kind: lit('ellipse'), x: num(), y: num(), w: num(), h: num() }),
    obj({ kind: lit('pen'), points: arr(arr(num(), { minItems: 2, maxItems: 2 }), { minItems: 1, maxItems: 2000 }) }),
    obj({ kind: lit('note'), x: num(), y: num() }),
  ])
  const quality = oneOf(['low', 'medium', 'high'] as const)

  // A frame's picture: whole (to save, copy or send it), or at about `size` px along its longest edge (sizes.ts), as the
  // pane draws it; `whole` says when that's the picture as it's kept all the same.
  superego.method('canvas.snapshot', async ({ thread, frame, size }: { thread: string; frame: string; size?: number }) => {
    const found = frameOf(await read(thread), frame)
    if (!found?.frame.snapshot) throw new RpcError('not_found', `No picture of ${frame} yet.`)
    if (!size) {
      const { data, mimeType } = await pictureOf(thread, frame, found.frame.snapshot)
      return { data: data.toString('base64'), mimeType, whole: true }
    }
    const sized = await sizes.read(fileOf(thread, found.frame.snapshot), size).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') throw new RpcError('not_found', `${frame}'s picture is gone: capture, make or add it again.`)
      throw new RpcError('failed', `${frame}'s picture at ${size}px: ${error.message}`)
    })
    const { data, ...rest } = sized
    return { data: data.toString('base64'), ...rest }
  }, { params: obj({ thread, frame: str(), size: opt(int({ minimum: 1 })) }) })

  // Whether images can be made here: the pane's prompt box says how to set a key when they can't.
  superego.method('canvas.images', async (): Promise<{ ready: boolean; why?: string }> => {
    const found = await findAuth()
    return 'auth' in found ? { ready: true } : { ready: false, why: found.why }
  })

  superego.action(defineAction({
    id: 'canvas.mark', title: 'Mark a frame or a note', expose: ['ui', 'cli'],
    params: obj({ thread, on: str({ description: "a frame's id (r2a), or one of the agent's notes' (r2-1)" }), shape, text: opt(str()), quote: opt(str()) }),
    async run({ thread, on, shape, text, quote }) {
      let id = ''
      await edit(thread, (canvas) => {
        const note = noteOf(canvas, on)
        if (!note && !frameOf(canvas, on)) throw new RpcError('not_found', `No frame or note ${on}.`)
        if (note && (shape as Shape).kind !== 'note') throw new RpcError('invalid_params', 'A note takes pins, not circles or strokes.')
        id = `m${canvas.seq + 1}`
        const mark: Mark = {
          id, on, shape: shape as Shape, status: 'pending', at: Date.now(),
          ...(text?.trim() ? { text: text.trim() } : {}), ...(note && quote?.trim() ? { quote: quote.trim() } : {}),
        }
        return { ...canvas, seq: canvas.seq + 1, marks: [...canvas.marks, mark] }
      })
      return { id }
    },
  }))

  superego.action(defineAction({
    id: 'canvas.editMark', title: 'Change a mark', expose: ['ui', 'cli'], params: obj({ thread, mark: str(), text: opt(str()), shape: opt(shape) }),
    async run({ thread, mark, text, shape }) {
      await edit(thread, (canvas) => ({
        ...canvas,
        marks: canvas.marks.map((m) => {
          if (m.id !== mark) return m
          const { text: _, ...rest } = m
          const said = text === undefined ? m.text : text.trim()
          return { ...rest, ...(shape ? { shape: shape as Shape } : {}), ...(said ? { text: said } : {}) }
        }),
      }))
      return null
    },
  }))

  superego.action(defineAction({
    id: 'canvas.unmark', title: 'Remove a mark', expose: ['ui', 'cli'], params: obj({ thread, mark: str() }),
    async run({ thread, mark }) {
      await edit(thread, (canvas) => ({ ...canvas, marks: canvas.marks.filter((m) => m.id !== mark || m.status !== 'pending') }))
      return null
    },
  }))

  superego.action(defineAction({
    id: 'canvas.place', title: 'Move things on the canvas', expose: ['ui', 'cli'],
    params: obj({ thread, items: arr(obj({ key: str(), x: num(), y: num(), w: num({ exclusiveMinimum: 0 }) }), { minItems: 1, maxItems: 500 }) }),
    async run({ thread, items }) {
      await edit(thread, (canvas) => placeItems(canvas, new Map(items.map((i) => [i.key, { x: i.x, y: i.y, w: i.w } satisfies Pos]))))
      return null
    },
  }))

  superego.action(defineAction({
    id: 'canvas.remove', title: 'Take frames and prompts off the canvas', expose: ['ui', 'cli'],
    params: obj({ thread, frames: arr(str(), { minItems: 1, description: "frames' ids (r2a), and prompts' (r2-p): a prompt's images stay" }) }),
    async run({ thread, frames }) {
      let files: string[] = []
      await edit(thread, (canvas) => {
        files = frames.flatMap((id) => frameOf(canvas, id)?.frame.snapshot ?? [])
        return removeItems(canvas, frames)
      })
      await Promise.all(files.map((f) => drop(thread, f)))
      return null
    },
  }))

  superego.action(defineAction({
    id: 'canvas.generate', title: 'Make images from a prompt', expose: ['ui', 'cli'],
    params: obj({
      thread, prompt: str({ minLength: 1 }), from: opt(arr(str())), n: opt(int({ minimum: 1, maximum: 4 })),
      width: opt(int()), height: opt(int()), quality: opt(quality), centre: opt(obj({ x: num(), y: num() })),
    }),
    async run({ thread, prompt, from, n, width, height, quality, centre }) {
      const { round, frames } = await generate(thread, {
        prompt, from: from ?? [], n: n ?? 1, quality: quality ?? 'low',
        size: { width: width ?? IMAGE_SIZES[0].width, height: height ?? IMAGE_SIZES[0].height }, ...(centre ? { centre } : {}),
      })
      return { round: round.id, prompt: round.prompt!.id, frames: frames.map((f) => f.id) }
    },
  }))

  const promptChange = {
    text: opt(str({ description: 'what to make (drops its variants)' })),
    inputs: opt(arr(str(), { maxItems: 16, description: 'the frames it is made from, by id: all of them, replacing those it had' })),
    n: opt(int({ minimum: 1, maximum: 4, description: 'how many images a run makes (drops its variants)' })),
    width: opt(int()), height: opt(int()), quality: opt(quality),
  }
  type PromptParams = { text?: string; inputs?: string[]; n?: number; width?: number; height?: number; quality?: Quality }
  const changeOf = ({ text, inputs, n, width, height, quality }: PromptParams): PromptChange | undefined => {
    const change: PromptChange = {
      ...(text !== undefined ? { text } : {}), ...(inputs ? { inputs } : {}), ...(n ? { n } : {}), ...(quality ? { quality } : {}),
      ...(width && height ? { size: { width, height } } : {}),
    }
    return Object.keys(change).length ? change : undefined
  }

  superego.action(defineAction({
    id: 'canvas.editPrompt', title: 'Change a prompt', description: "Change a prompt on the canvas: its words, references and settings, for its next runs (what it made stays as it was).",
    expose: ['ui', 'cli'], params: obj({ thread, prompt: str({ description: "its id: r3-p" }), ...promptChange }),
    async run({ thread, prompt, ...rest }) {
      const change = changeOf(rest)
      if (change) await changePrompt(thread, prompt, change)
      return null
    },
  }))

  superego.action(defineAction({
    id: 'canvas.runPrompt', title: 'Run a prompt again', description: 'Make images from a prompt on the canvas, after those it made before; changes given are made to it first.',
    expose: ['ui', 'cli'], params: obj({ thread, prompt: str({ description: "its id: r3-p" }), ...promptChange }),
    async run({ thread, prompt, ...rest }) {
      const change = changeOf(rest)
      if (change) await changePrompt(thread, prompt, change)
      const { frames } = await runPrompt(thread, prompt)
      return { frames: frames.map((f) => f.id) }
    },
  }))

  superego.action(defineAction({
    id: 'canvas.duplicatePrompt', title: 'Duplicate a prompt', description: 'A copy of a prompt on the canvas, without the images it made.',
    expose: ['ui', 'cli'], params: obj({ thread, prompt: str({ description: "its id: r3-p" }) }),
    async run({ thread, prompt }) {
      let copy: Round | undefined
      await edit(thread, (canvas) => {
        try { const made = duplicatePrompt(canvas, prompt); copy = made.round; return made.canvas } catch (error) { throw new RpcError('not_found', (error as Error).message) }
      })
      return { round: copy!.id, prompt: copy!.prompt!.id }
    },
  }))

  superego.action(defineAction({
    id: 'canvas.send', title: 'Send notes to the thread', description: "Send the canvas's pending notes, and frames picked to go with them, to its thread, as one message.", expose: ['ui', 'cli'],
    // The picture: the marked frames with their marks drawn on, as the pane drew it (a PNG).
    params: obj({
      thread, note: opt(str({ description: 'your own words to go with the marks' })),
      attachments: opt(arr(obj({ name: str(), mimeType: lit('image/png'), data: str({ minLength: 1 }) }), { maxItems: 1 })),
      selection: opt(arr(str(), { maxItems: 50, description: 'frames to send along (ids: r2a), each with its picture' })),
    }),
    run: ({ thread, note, attachments, selection }) => send(thread, { picture: attachments?.[0], note, selection }),
  }))

  superego.action(defineAction({
    id: 'canvas.ask', title: 'Ask the agent for more pages', description: 'Send a prompt and the frames it starts from to the thread, for the agent to answer with a round of pages.', expose: ['ui', 'cli'],
    params: obj({ thread, prompt: str({ minLength: 1 }), from: opt(arr(str())), n: opt(int({ minimum: 1, maximum: 8 })) }),
    async run({ thread, prompt, from, n }) {
      const canvas = await read(thread)
      for (const id of from ?? []) if (!frameOf(canvas, id)) throw new RpcError('not_found', `No frame ${id} on the canvas.`)
      await superego.threads.send(thread, askText(canvas, { prompt: prompt.trim(), from: from ?? [], n: n ?? 3 }))
      return null
    },
  }))

  superego.action(defineAction({
    id: 'canvas.addImages', title: 'Add images to the canvas',
    description: 'Put pictures (PNG, JPEG, WebP or GIF, base64) on the canvas as frames: dropped at a point, in the middle of the view, or after the ones added before.',
    expose: ['ui', 'cli'],
    params: obj({
      thread,
      images: arr(obj({
        data: str({ minLength: 1, description: 'the picture, base64' }),
        mimeType: opt(str()), name: opt(str({ description: "its file's name, its label without the extension" })),
        width: opt(int({ minimum: 1 })), height: opt(int({ minimum: 1 })),
      }), { minItems: 1, maxItems: MAX_ADDED }),
      at: opt(obj({ x: num(), y: num() }, { description: 'dropped here (world units): the first centred on it, the rest to its right' })),
      centre: opt(obj({ x: num(), y: num() }, { description: "the view's middle: the row centred there, moved down past what's there" })),
      round: opt(str({ description: 'a round of added images to add these to, right of its frames' })),
    }),
    async run({ thread, images, at, centre, round }) {
      const place: AddedPlace = round ? { round } : at ? { at } : centre ? { centre } : {}
      const made = await addFiles(thread, images, place)
      return { round: made.round.id, frames: made.frames.map((f) => f.id) }
    },
  }))

  superego.action(defineAction({
    id: 'canvas.recapture', title: 'Capture a frame again', expose: ['ui', 'cli'], params: obj({ thread, frame: str() }),
    async run({ thread, frame }) {
      const found = frameOf(await read(thread), frame)
      if (!found) throw new RpcError('not_found', `No frame ${frame}.`)
      if (found.frame.kind === 'image') throw new RpcError('invalid_params', `${frame} is ${found.frame.added ? 'an image you added' : 'a generated image'}, not a page.`)
      const error = await captureFrame(thread, found.frame)
      if (error) throw new RpcError('failed', error)
      return null
    },
  }))

  superego.action(defineAction({
    id: 'canvas.open', title: 'Show the canvas', expose: ['ui', 'cli'], thread: true, params: obj({ thread: opt(str()) }),
    async run({ thread }) {
      if (!thread) throw new RpcError('invalid_params', 'Say which thread (--thread).')
      await show(thread)
      return null
    },
  }))

  // ── The agent ────────────────────────────────────────────────────────────────────────────────────────────────────

  const threadOf = (api: { conversationId: number }) => superego.threads.of(api.conversationId as never)!
  const text = (value: string, details?: Json) => ({ output: [{ type: 'text' as const, text: value }], ...(details ? { details } : {}) })

  superego.agent(defineExtension({
    name: 'canvas',
    tools: [
      defineTool({
        name: 'canvas_add',
        description: "Add to this thread's canvas (opened beside the thread if it isn't): the brief, a new round, the agent's card, frames of web pages, and which frames go on. Each frame is a page (a dev server's URL with a variant in it, say), captured now into a picture at its viewport; it answers once they're captured, with each frame's id (r2a: round 2's A). Without `round`, a card and frames go on the latest round.",
        parameters: obj({
          title: opt(str({ description: 'what the canvas is about, a word or two: "deck-proofs"' })),
          brief: opt(obj({
            ask: str({ description: "the user's ask, in their words, short: it's drawn as a sticky note" }),
            read: opt(str({ description: 'your read of it, Markdown: "**My read:** …" and what you will try; a note on the canvas, like a card' })),
          })),
          round: opt(obj({
            kind: str({ description: 'what the round does, a few words: "Directions", "Merge A and B", "In a lane", "Answering marks"' }),
            card: opt(str({ description: 'your card for it, Markdown: "**My read:** …", "**Questions**" and a list, "**Done:** …". The canvas shows its first dozen lines or so as a note (the user opens it to read the rest): lead with your read and your questions, detail after' })),
            from: opt(arr(str(), { description: "the frames it builds on, by id; default: the round before's chosen frames" })),
          })),
          card: opt(str({ description: 'a card for the latest round, Markdown, when not starting one; read and questions first, as for a round\'s card' })),
          frames: opt(arr(obj({
            url: str({ description: 'the page: http://localhost:5173/deck?v=r1a' }),
            label: opt(str({ description: 'what this direction is, a few words: "Dense rows"' })),
            width: opt(int({ minimum: 200, maximum: 3000, description: 'viewport width (1280)' })),
            height: opt(int({ minimum: 200, maximum: 3000, description: 'viewport height (800)' })),
            scheme: opt(union([lit('light'), lit('dark')])),
          }), { maxItems: 8 })),
          pick: opt(arr(obj({
            frame: str({ description: 'a frame id' }),
            as: union([lit('chosen'), lit('dropped'), lit('none')], { description: 'chosen: carried on; dropped: let go; none: neither' }),
          }))),
        }),
        async execute(args, api) {
          const id = threadOf(api)
          const { frames, done } = await add(id, args)
          void show(id)
          if (frames.length) api.output(`capturing ${frames.map((f) => f.url).join(', ')}…\n`)
          const errors = await Promise.all(frames.map((f) => captureFrame(id, f)))
          const failed = frames.map((f, i) => errors[i] ? `${f.id} (${f.url}): ${errors[i]}` : undefined).filter(Boolean)
          const lines = [
            done.length ? `Done: ${done.join('; ')}.` : 'Nothing to add.',
            ...(frames.length ? [`Captured ${frames.length - failed.length} of ${frames.length}.`] : []),
            ...(failed.length ? ['Not captured:', ...failed.map((f) => `- ${f}`)] : []),
          ]
          return text(lines.join('\n'), { frames: frames.map((f) => f.id), failed: failed.length })
        },
      }),
      defineTool({
        name: 'canvas_generate',
        description: "Make images on this thread's canvas from a prompt, and from frames already on it (pages, images, or pictures the user added, by id) as the pictures to work from: the prompt goes on the canvas as a round of its own (r3-p), joined from its references and to its images. When `n > 1` without `variants`, distinct visual directions are fanned out automatically; pass `variants` (1–4 items) to specify exact per-frame labels and prompts directly. To run a prompt already on the canvas again (more images after its earlier ones), pass its id as `rerun`, with any of prompt, from, n, shape and quality to change first. It answers once they're made, with their ids.",
        parameters: obj({
          rerun: opt(str({ description: 'a prompt on the canvas to run again, by id: r3-p' })),
          prompt: opt(str({ description: 'what to make, or what to change about the frames it starts from (also the round brief when `variants` is given); required unless `rerun`' })),
          variants: opt(arr(obj({
            label: opt(str({ description: 'short 2–4 word label for this variant' })),
            prompt: str({ minLength: 1, description: 'complete image-generation prompt for this frame' }),
          }), { minItems: 1, maxItems: 4, description: 'explicit per-frame directions (skips automatic prompt fan-out)' })),
          from: opt(arr(str(), { description: 'frames to make it from, by id: r2a' })),
          n: opt(int({ minimum: 1, maximum: 4, description: 'how many images (1; ignored when `variants` is given)' })),
          shape: opt(oneOf(['square', 'landscape', 'portrait'] as const, { description: 'square (1024²), landscape (1536×1024) or portrait (1024×1536)' })),
          quality: opt(quality),
        }),
        async execute({ rerun, prompt, variants, from, n, shape, quality }, api) {
          const id = threadOf(api)
          const sized = IMAGE_SIZES[shape === 'landscape' ? 1 : shape === 'portrait' ? 2 : 0]
          const size = { width: sized.width, height: sized.height }
          if (rerun) {
            if (variants) throw new Error('A prompt run again keeps its own variants, or fans its words out: leave `variants` out with `rerun`.')
            const change = changeOf({ text: prompt, inputs: from, n, quality, ...(shape ? size : {}) })
            if (change) await changePrompt(id, rerun, change)
          } else if (!prompt?.trim()) throw new Error('Say what to make (`prompt`), or which prompt to run again (`rerun`).')
          const { round, frames, done } = rerun ? await runPrompt(id, rerun)
            : await generate(id, { prompt: prompt!, ...(variants ? { variants } : {}), from: from ?? [], n: variants?.length ?? n ?? 1, size, quality: quality ?? 'medium' })
          void show(id)
          api.output(`making ${frames.length} image${frames.length === 1 ? '' : 's'}…\n`)
          const problems = await done
          const ids = frames.map((f) => f.id).join(', ')
          if (problems.length && problems.length >= frames.length) throw new Error(`Couldn't make them: ${problems.join('; ')}`)
          return text([`Made ${ids} in round ${round.n}, from prompt ${round.prompt!.id}.`, ...problems.map((p) => `Problem: ${p}`)].join('\n'), {
            round: round.id, prompt: round.prompt!.id, frames: frames.map((f) => f.id),
          })
        },
      }),
      defineTool({
        name: 'canvas_resolve',
        description: "Resolve one of the user's marks on the canvas, with a short note shown with it: \"Round 5 takes this on.\", \"Kept as is: …\". Resolve each mark they sent once you've answered it.",
        parameters: obj({
          mark: str({ description: 'its id: m3' }),
          note: str({ description: 'a line, what became of it' }),
        }),
        async execute({ mark, note }, api) {
          const id = threadOf(api)
          let found: Mark | undefined
          await edit(id, (canvas) => {
            found = canvas.marks.find((m) => m.id === mark)
            if (!found) return canvas
            return { ...canvas, marks: canvas.marks.map((m) => m.id === mark ? { ...m, status: 'resolved', note: note.trim() } : m) }
          })
          if (!found) throw new Error(`No mark ${mark}. canvas_read lists them.`)
          return text(`Resolved ${mark}.`)
        },
      }),
      defineTool({
        name: 'canvas_read',
        description: "This thread's canvas as it stands: each round, its prompt (to run again), cards and frames (a page's id, label, URL and capture; an image's prompt and what it was made from; an image the user added, by its name), and the user's marks (id, where, what they say, sent or resolved).",
        parameters: obj({}),
        async execute(_args, api) {
          return text(describeCanvas(await read(threadOf(api))))
        },
      }),
    ],
    sections: [section('canvas', () => [
      'The canvas sits beside the thread (pane kind "canvas"); name it to the user as a link, [the canvas](pane:canvas), which opens it. It holds the brief, then rounds of frames, each a picture: a live page captured, an image made from a prompt, or a reference image the user dropped or pasted in. The user moves them, marks them, prompts from them, and sends you the marks and frames they selected as one message, with the picture of each selected frame.',
      'When you explore visual directions on a running page (a dev server), put each round on it with canvas_add: a brief first, then a round with your card ("**My read:** …", questions) and a frame per direction, each its own URL. A card shows on the canvas as a short note, cut after a dozen lines or so: put your read and questions first, the detail after. To make or change images, use canvas_generate, from frames on the canvas where it builds on them; its prompt stays on the canvas, for you or the user to change and run again (its `rerun`). Answer sent marks in a new round, and canvas_resolve each mark.',
    ].join(' '))],
  }))
}

/** A prompt in words, for the agent: what it says, from what, how, and how its last run went. */
function describePrompt(p: PromptNode): string {
  const said = p.text ? JSON.stringify(p.text) : '(its words not kept)'
  const how = p.variants?.length ? `${p.variants.length} variants: ${p.variants.map((v) => JSON.stringify(v.label || v.prompt)).join(', ')}` : `${p.n} image${p.n === 1 ? '' : 's'}`
  const state = p.running ? ', making images' : p.error ? `, last run: ${p.error}` : ''
  return `Prompt ${p.id}: ${said}${p.inputs.length ? ` from ${p.inputs.join(', ')}` : ''}, ${how}, ${p.size.width}x${p.size.height}, ${p.quality}${state}`
}

/** The canvas in words, for the agent. */
export function describeCanvas(canvas: Canvas): string {
  if (!canvas.rounds.length) return 'The canvas is empty. Start it with canvas_add (a brief, then a round with frames of pages) or canvas_generate (images from a prompt).'
  const out: string[] = [`Canvas: ${canvas.title || '(untitled)'}`]
  for (const round of canvas.rounds) {
    out.push('', round.n ? `Round ${round.n}: ${round.kind}` : 'Brief')
    if (round.ask) out.push(`Ask: ${round.ask}`)
    if (round.from?.length && !round.prompt) out.push(`Builds on: ${round.from.join(', ')}`)
    if (round.prompt) out.push(describePrompt(round.prompt))
    for (const card of round.cards) out.push(`Card ${card.id}: ${card.text.replace(/\n+/g, ' / ')}`)
    for (const f of round.frames) {
      const making = f.added ? 'adding' : f.kind === 'image' ? 'making' : 'capturing'
      const state = f.capturing ? making : f.error ? `${f.added ? 'not added' : f.kind === 'image' ? 'not made' : 'not captured'}: ${f.error}` : f.snapshot ? 'picture' : 'no picture'
      const what = f.added ? `image the user added ${JSON.stringify(f.label)} ${f.viewport.width}x${f.viewport.height}`
        : f.kind === 'image'
        ? `image ${JSON.stringify(f.prompt ?? '')}${f.inputs?.length ? ` from ${f.inputs.join(', ')}` : ''} ${f.viewport.width}x${f.viewport.height}`
        : `${JSON.stringify(f.label)} ${f.url} ${f.viewport.width}x${f.viewport.height} ${f.scheme}`
      out.push(`- ${f.id} ${f.letter} ${what}, ${state}${f.pick ? `, ${f.pick}` : ''}`)
    }
  }
  if (canvas.marks.length) {
    out.push('', 'Marks:')
    for (const m of canvas.marks) out.push(`- ${m.id} [${m.status}] ${describeMark(canvas, m)}${m.note ? ` → ${m.note}` : ''}`)
  }
  const waiting = pending(canvas).length
  if (waiting) out.push('', `${waiting} not sent yet.`)
  return out.join('\n')
}
