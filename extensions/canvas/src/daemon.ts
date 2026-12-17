// canvas, daemon half: a thread's canvas. The canvas (rounds, the agent's cards, frames, the user's marks) is kept with
// the thread (`superego.state`) and published, scoped by the thread, for the pane to draw. A frame is a picture: a page
// captured (`superego.pages.capture`, at 2× so it stays sharp zoomed in) or an image generated from a prompt and the
// frames it's made from, by an image provider (images.ts): OpenAI's (the Images API with the user's key, else their
// ChatGPT plan through Sign in with Codex), Google's Nano Banana (the Gemini API with their key) or OpenRouter's (its
// Images API), as its model (`provider/model`) says: one of those the user set up (Settings → Models & Providers → Image models, catalog.ts).
// The agent adds pages (`canvas_add`), makes images (`canvas_generate`), reads the canvas (`canvas_read`) and resolves
// the user's marks (`canvas_resolve`); the pane moves things, marks frames, prompts, and sends the marks to the thread
// (`threads.send`): the words, a picture with the marks drawn on, and the payload for the agent alone.
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { defineExtension, defineTool, section } from '@earendil-works/pi-durable'
import { arr, int, lit, num, obj, oneOf, opt, str, union } from '@earendil-works/pi-schema'
import { defineAction, defineDaemonExtension, sniff, type DaemonApi } from '@superegotools/daemon'
import { RpcError, type Json } from '@superegotools/protocol'
import {
  addImages, addPromptNode, addRun, arrange, duplicatePrompt, editPrompt, migrate, placeItems, removeItems, underAll, type AddedImage, type AddedPlace, type PromptChange,
} from './model.ts'
import {
  about, ADDED_TYPES, addedProblem, askText, CANVAS, MAX_ADDED, MAX_ADDED_BYTES, PASTED_LABEL, type AddedType, DEFAULT_VIEWPORT, EMPTY, describeMark, frameOf,
  IMAGE_PROVIDERS, IMAGE_SETTINGS, IMAGE_SIZES, type ImageCatalog, type ImageModel, type ImageModelEntry, type ImageProviderId, type ImagesState, KEY_SETTING, lastRound, modelRef, MODEL_SETTING, MODELS_SETTING,
  nextRound, noteOf, outbox, PANE, payloadBlock, pending, pictureName, promptOf, qualify, type Readiness, referencesProblem, SECTION,
  type Canvas, type Frame, type Mark, type Pos, type PromptNode, type Quality, type Round, RUN_MODES, type RunMode, type Scheme, type Shape,
} from './shared.ts'
import {
  checkReplicateModel, googleProvider, openaiProvider, openrouterProvider, REPLICATE_KEY, replicateProvider, type Generator, type ImageAuth, type ImageProvider, type InputImage, type PollOptions,
} from './images.ts'
import { createCatalog, type Offered } from './catalog.ts'
import { createThumbnails } from './thumbnails.ts'
import { diversifyPrompt, runWithConcurrency, type Diversifier, type RetryOptions, type Variant } from './variants.ts'

const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'
/** What a prompt, or an image it was making, says when the daemon stopped before it was done. */
export const INTERRUPTED = 'Interrupted: Superego stopped before it was made. Run its prompt again.'

export type { GenerateRequest, Generator, ImageAuth, ImageProvider, InputImage, ProviderModel } from './images.ts'

/** What `make` throws, as an RpcError of `kind`: the model's errors are the caller's to fix. */
function asRpc<T>(kind: 'invalid_params' | 'not_found', make: () => T): T {
  try { return make() } catch (error) { throw new RpcError(kind, (error as Error).message) }
}

/** The pictures images are made from, by either provider. */
const INPUT_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp'])
/** The kinds of picture an image comes back as. */
const MADE_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp'])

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

/**
 * `generate` stands in for every provider's requests (tests), each still asked with its own key; `providers` for the
 * providers themselves.
 */
export type CanvasOptions = { generate?: Generator; providers?: (superego: DaemonApi) => ImageProvider[]; diversify?: Diversifier; retry?: RetryOptions; poll?: PollOptions }

export function canvasExtension(options: CanvasOptions = {}) {
  const providersOf = (superego: DaemonApi): ImageProvider[] => {
    const made = options.providers?.(superego) ?? [openaiProvider(superego, KEY_SETTING, options.retry), googleProvider(superego, options.retry), openrouterProvider(superego, options.retry), replicateProvider(superego, options.retry, options.poll)]
    return options.generate ? made.map((p) => ({ ...p, generate: options.generate! })) : made
  }
  return defineDaemonExtension({
    ...about,
    // Bundled, it reads the keys without asking; declared all the same, so Settings says it does.
    // Codex's sign-in isn't a key: requests are made with it by the daemon (`providerSignIn`), bundled extensions' only.
    providerKeys: ['openai', 'google', 'openrouter'],
    // Replicate runs no chat models: its token is Canvas's own provider's, kept with the others in Settings → Models & Providers.
    providers: [{ id: REPLICATE_KEY, name: 'Replicate', url: 'https://replicate.com/account/api-tokens', env: 'REPLICATE_API_TOKEN' }],
    setup: (superego) => setup(superego, providersOf(superego), options.diversify),
  })
}

export default canvasExtension()

function setup(superego: DaemonApi, providerList: ImageProvider[], diversify?: Diversifier) {
  const providers = new Map(providerList.map((p) => [p.id, p]))
  const catalog = createCatalog({ providers, file: join(superego.dir, 'image-models.json') })
  /** The image models' settings as they're kept: the list (null: the recommended), the default (null: automatic). */
  const imageSettings = () => ({ list: superego.settings.get<string[] | null>(MODELS_SETTING), chosen: superego.settings.get<string | null>(MODEL_SETTING) })

  // Settings → Models & Providers → Image models, drawn by the UI half (its settings are kept here, shown there).
  superego.settings.register({
    id: SECTION, title: 'Image models', order: 12, ui: SECTION,
    description: "The models Canvas makes images with, to pick from on each prompt. Their providers' keys are in Providers.",
    settings: [
      { key: MODELS_SETTING, title: 'Image models', default: null, type: { type: 'models' }, hidden: () => true },
      // One of the models known (each provider's, those set up), or null: the first set up that can be used.
      {
        key: MODEL_SETTING, title: 'Default image model', default: null, hidden: () => true,
        type: () => ({ type: 'choice', nullable: true, options: [...new Set([...superego.settings.get<string[] | null>(MODELS_SETTING) ?? [], ...catalog.all()])].map((value) => ({ value, label: value })) }),
      },
      { key: KEY_SETTING, title: 'OpenAI API key (Canvas)', type: { type: 'secret' }, hidden: () => true },
    ],
    data: imageSettings,
  })
  // The image models' settings, as they change: for the pane to ask again what's set up.
  const published = superego.value<Json>(IMAGE_SETTINGS, imageSettings())
  superego.settings.onChange(() => {
    const now = imageSettings()
    if (JSON.stringify(now) !== JSON.stringify(published.get())) published.set(now)
  })
  // The default as it was kept before models named their provider (`gpt-image-2`): kept as `provider/model` now, or
  // let go (the first set up, then) for one no provider is known to have.
  const before = superego.settings.get<string | null>(MODEL_SETTING)
  if (before && !modelRef(before)) {
    const now = catalog.all().includes(qualify(before)) ? qualify(before) : null
    if (!now) console.warn(`canvas: the default image model ${before} isn't one Canvas knows: the first set up is the default now.`)
    void superego.dispatch('settings.set', { key: MODEL_SETTING, value: now })
      .catch((error: Error) => console.error(`canvas: keeping the default image model as ${now ?? 'automatic'}: ${error.message}`))
  }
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
      const frames = r.frames.map((f) => !f.capturing || f.kind !== 'image' || f.added || making.has(slotOf(thread, f.id)) ? f : { ...settle(f), error: INTERRUPTED })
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

  /** What each provider's images are made with now, or why they can't be. */
  const found = async () => new Map(await Promise.all([...providers.values()].map(async (p) => [p.id, await p.auth()] as const)))
  type Found = Awaited<ReturnType<typeof found>>
  const readinessOf = (f: Found, id: ImageProviderId): Readiness => {
    const got = f.get(id)
    return !got ? { ready: false, why: `Canvas on this machine makes no images with ${IMAGE_PROVIDERS[id].name}.` } : 'auth' in got ? { ready: true } : { ready: false, why: got.why }
  }

  /**
   * The image models set up, and the default: Settings' list, else (until it's set) those recommended for each signed-in
   * provider, in providers' order (so OpenAI's leads where it's signed in, as it did); the default Settings', where it's
   * in the list, else the first whose provider is signed in.
   */
  async function setUp(f?: Found) {
    await catalog.loaded
    const now = f ?? await found()
    const offered = new Map<ImageProviderId, Offered>()
    await Promise.all([...providers.values()].map(async (p) => {
      const got = now.get(p.id)
      if (got && 'auth' in got) offered.set(p.id, await catalog.offered(p, got.auth, superego.signal))
    }))
    const set = superego.settings.get<string[] | null>(MODELS_SETTING)
    const list = set ?? [...providers.values()].flatMap((p) => {
      const has = offered.get(p.id)?.models
      return has ? p.recommended.filter((m) => has.some((o) => o.model === m)).map((m) => `${p.id}/${m}`) : []
    })
    const chosen = superego.settings.get<string | null>(MODEL_SETTING)
    const ready = (id: string) => { const ref = modelRef(id); return Boolean(ref && readinessOf(now, ref.provider).ready) }
    const dflt = chosen && list.includes(qualify(chosen)) ? qualify(chosen) : list.find(ready) ?? list[0]
    return { found: now, offered, list, recommended: !set, chosen: chosen ? qualify(chosen) : null, default: dflt }
  }

  /** A model as last known (its name, what it takes), or as its provider guesses for one it never listed. */
  const infoOf = (id: string): ImageModel => catalog.info(id) ?? { id, label: id, caps: { ratios: [], qualities: [], references: { min: 0, max: 0 } } }

  /** Why images can't be made at all, with none set up: what to do. */
  const NONE_SET_UP = 'No image models are set up here: add an OpenAI, Google or OpenRouter key in Settings → Models & Providers, then pick models in Settings → Models & Providers → Image models.'
  const setUpWords = (list: string[]) => list.map((id) => `${id} (${infoOf(id).label})`).join(', ')

  /**
   * The model set up that `given` names: as `provider/model`, else by its id at its provider (`gpt-image-2`, as models
   * were named before) where that's one of them. `keep`: one that may stay, set up or not (a prompt's own). Not one:
   * refused, naming those that are.
   */
  async function modelFor(given: string, keep?: string): Promise<string> {
    const id = given.trim()
    if (keep && (id === keep || qualify(id) === keep)) return keep
    const { list } = await setUp()
    if (list.includes(id)) return id
    const named = list.filter((m) => m === qualify(id) || modelRef(m)?.model === id)
    if (named.length === 1) return named[0]!
    if (!list.length) throw new RpcError('invalid_params', `${id}: ${NONE_SET_UP}`)
    throw new RpcError('invalid_params', `${id} isn't an image model set up here. Set up: ${setUpWords(list)}. Others are added in Settings → Models & Providers → Image models.`)
  }

  /** Who makes a model's images, and with what; why they can't be, thrown. */
  async function authFor(model: string): Promise<{ provider: ImageProvider; auth: ImageAuth }> {
    const ref = modelRef(model)
    const provider = ref && providers.get(ref.provider)
    if (!provider) throw new RpcError('failed', `Canvas makes no images with ${model}: name a model as provider/model (openai/…, google/…, openrouter/…).`)
    const got = await provider.auth()
    if ('auth' in got) return { provider, auth: got.auth }
    throw new RpcError('failed', got.why)
  }

  type GenerateSpec = {
    prompt: string
    variants?: { label?: string; prompt: string }[]
    from: string[]
    n: number
    size: { width: number; height: number }
    quality: Quality
    model?: string
    mode?: RunMode
    centre?: { x: number; y: number }
  }

  const fanOut: Diversifier = diversify ?? ((req, signal) => diversifyPrompt((r) => superego.complete(r), req, signal))

  /** Change a prompt, if it's still on the canvas. */
  const setPrompt = (thread: string, id: string, change: (prompt: PromptNode) => PromptNode) => edit(thread, (canvas) => ({
    ...canvas, rounds: canvas.rounds.map((r) => r.prompt?.id === id ? { ...r, prompt: change(r.prompt) } : r),
  }))
  /** A prompt's settings changed, its references checked to be frames on the canvas, a model to be one set up (or its own). */
  async function changePrompt(thread: string, id: string, given: PromptChange) {
    let change = given
    if (given.model) {
      const own = promptOf(await read(thread), id)?.prompt.model
      change = { ...given, model: await modelFor(given.model, own) }
    }
    await edit(thread, (canvas) => {
      if (!promptOf(canvas, id)) throw new RpcError('not_found', `No prompt ${id} on the canvas.`)
      for (const f of change.inputs ?? []) if (!frameOf(canvas, f)) throw new RpcError('not_found', `No frame ${f} on the canvas.`)
      return editPrompt(canvas, id, change)
    })
  }

  type PreparedRun = { round: Round; frames: Frame[]; prompt: PromptNode; inputs: InputImage[]; provider: ImageProvider; auth: ImageAuth; model: string; info: ImageModel }

  /** Validate model, auth, and reference pictures, then add the run's pending frames to the canvas. */
  async function prepareRun(thread: string, id: string): Promise<PreparedRun> {
    const before = await read(thread)
    const found = promptOf(before, id)
    if (!found) throw new RpcError('not_found', `No prompt ${id} on the canvas.`)
    try {
      const model = found.prompt.model || (await setUp()).default
      if (!model) throw new RpcError('failed', NONE_SET_UP)
      const { provider, auth } = await authFor(model)
      // Its provider's models listed (kept a while), so what this one takes is known.
      await catalog.offered(provider, auth, superego.signal)
      const info = infoOf(model)
      // The pictures it's made from: as many as its model takes; read first, one that's missing, or of a kind no provider takes, stops it before any image is begun.
      const refs = found.prompt.inputs
      const tooMany = referencesProblem(info, refs.length)
      if (tooMany) throw new RpcError('invalid_params', tooMany)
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
        made = asRpc('invalid_params', () => addRun(canvas, id, model))
        // Its images this daemon's to make from the moment they're on the canvas.
        for (const f of made.frames) making.add(slotOf(thread, f.id))
        return made.canvas
      })
      return { round: made!.round, frames: made!.frames, prompt: made!.round.prompt!, inputs, provider, auth, model, info }
    } catch (error) {
      const message = (error as Error).message
      console.error(`canvas: running ${id} in thread ${thread}: ${message}`)
      if (!superego.signal.aborted) await setPrompt(thread, id, (p) => ({ ...p, error: message }))
      throw error
    }
  }

  /** Each frame's label and prompt: explicit variants, alternatives as written, or fanned out into distinct directions. */
  async function resolveVariants(thread: string, prompt: PromptNode, frames: Frame[], hasInputs: boolean): Promise<Variant[]> {
    let variants: Variant[] = frames.map((f) => ({ label: f.label, prompt: f.prompt ?? prompt.text }))
    if (prompt.variants?.length || frames.length <= 1 || prompt.mode === 'alternatives') return variants
    try {
      const fanned = await fanOut({ prompt: prompt.text, n: frames.length, hasInputs, thread }, superego.signal)
      if (fanned.length === frames.length) variants = fanned
      else console.warn(`canvas: diversifier returned ${fanned.length} variants for ${frames.length} frames; falling back to original prompt.`)
    } catch (error) {
      if (!superego.signal.aborted) console.error(`canvas: prompt fan-out failed, falling back to original prompt:`, error)
    }
    // Each frame's label and prompt, as soon as fan-out is done.
    if (!superego.signal.aborted) {
      const byId = new Map(frames.map((f, i) => [f.id, variants[i]!]))
      await editFrames(thread, (f) => {
        const v = byId.get(f.id)
        return v ? { ...f, label: v.label, prompt: v.prompt } : undefined
      })
    }
    return variants
  }

  /** Generate and save one frame's image; returns its error message if it failed. */
  async function generateFrame(thread: string, frame: Frame, variant: Variant, run: PreparedRun, named: string): Promise<string | undefined> {
    try {
      const images = await run.provider.generate({ prompt: variant.prompt, inputs: run.inputs, n: 1, size: run.prompt.size, quality: run.prompt.quality, model: named, caps: run.info.caps, auth: run.auth }, superego.signal)
      const image = images[0]
      const kind = image && sniff(image)
      const invalid = !image ? 'No image came back.'
        : !kind || !MADE_TYPES.has(kind.mimeType) || !kind.width || !kind.height
        ? `What came back isn't a PNG, JPEG or WebP picture (${kind?.mimeType ?? `${image.length} bytes`}).`
        : undefined
      if (invalid || !kind) {
        console.error(`canvas: generating ${frame.id} in thread ${thread}: ${invalid}`)
        if (!superego.signal.aborted) await setFrame(thread, frame.id, (f) => ({ ...settle(f), error: invalid }))
        return `${frame.id}: ${invalid}`
      }
      const at = Date.now()
      const name = `${frame.id}-${at}.${kind.ext}`
      await save(thread, name, image!)
      if (!superego.signal.aborted) {
        await setFrame(thread, frame.id, (f) => ({ ...settle(f), snapshot: name, captured: at, viewport: { width: kind.width!, height: kind.height! }, error: undefined }))
      }
      return undefined
    } catch (error) {
      const message = (error as Error).message
      if (!superego.signal.aborted) {
        console.error(`canvas: generating ${frame.id} in thread ${thread}: ${message}`)
        await setFrame(thread, frame.id, (f) => ({ ...settle(f), error: message }))
      }
      return message
    } finally {
      making.delete(slotOf(thread, frame.id))
    }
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
    let run: PreparedRun
    try {
      run = await prepareRun(thread, id)
    } catch (error) {
      inFlight.delete(slot)
      throw error
    }
    const { round, frames, prompt, inputs, provider, auth, model } = run
    const named = modelRef(model)!.model
    const done = (async () => {
      const problems: string[] = []
      try {
        const variants = await resolveVariants(thread, prompt, frames, inputs.length > 0)
        if (superego.signal.aborted) return []
        // An image a request, as many at once as its provider takes.
        await runWithConcurrency(frames, provider.concurrency(auth), async (frame, i) => {
          if (superego.signal.aborted) return
          const problem = await generateFrame(thread, frame, variants[i]!, run, named)
          if (problem) problems.push(problem)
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

  /**
   * A prompt put on the canvas (the references it names must be frames on it) and run: its round, the frames it's
   * making, and a promise of what went wrong.
   */
  async function generate(thread: string, spec: GenerateSpec): Promise<{ round: Round; frames: Frame[]; done: Promise<string[]> }> {
    let prompt = ''
    const model = spec.model && await modelFor(spec.model)
    await edit(thread, (canvas) => {
      for (const id of spec.from) if (!frameOf(canvas, id)) throw new RpcError('not_found', `No frame ${id} on the canvas.`)
      const made = addPromptNode(canvas, {
        text: spec.prompt, variants: spec.variants, inputs: spec.from, n: spec.n, size: spec.size, quality: spec.quality,
        ...(model ? { model } : {}), ...(spec.mode ? { mode: spec.mode } : {}),
        centre: spec.centre ?? underAll(arrange(canvas)),
      })
      prompt = made.round.prompt!.id
      return { ...made.canvas, title: canvas.title || 'images' }
    })
    return runPrompt(thread, prompt)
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
      const next = asRpc('invalid_params', () => addImages(canvas, checked.map((c) => c.image), place))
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
    await edit(thread, (canvas) => {
      const next = { ...canvas, rounds: [...canvas.rounds] }
      const ids = new Set(next.rounds.flatMap((r) => r.frames.map((f) => f.id)))
      for (const f of spec.round?.from ?? []) if (!ids.has(f)) throw new Error(`No frame ${f} to build on (frames: ${[...ids].join(', ') || 'none'}).`)
      for (const p of spec.pick ?? []) if (!ids.has(p.frame)) throw new Error(`No frame ${p.frame} to pick.`)
      if (spec.title) { next.title = spec.title; done.push(`titled it “${spec.title}”`) }
      if (spec.brief) {
        const old = next.rounds.find((r) => r.n === 0)
        const brief: Round = {
          id: 'brief', n: 0, kind: 'The ask', at: old?.at ?? Date.now(), ask: spec.brief.ask,
          cards: spec.brief.read ? [{ id: 'brief-1', text: spec.brief.read }] : old?.cards ?? [], frames: old?.frames ?? [],
          ...(old?.askPos ? { askPos: old.askPos } : {}),
          ...(old?.rowPos ? { rowPos: old.rowPos } : {}),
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
      if ((card || spec.frames?.length) && !target) throw new Error('Start with a brief or a round.')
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
  const quality = oneOf(['low', 'medium', 'high'] as const, { description: "low (fast), medium or high (slow), for a model that has qualities (OpenAI's do; Nano Banana has none: it's kept, not sent)" })
  const runMode = oneOf(['variants', 'alternatives'] as const, { description: `how several images are made: ${Object.entries(RUN_MODES).map(([k, m]) => `${k}, ${m.about}`).join('; ')} (variants by default)` })
  const model = str({ minLength: 1, description: "the image model, as provider/model: one of those set up in Settings (canvas_read lists them: openai/gpt-image-2, google/gemini-…, openrouter/<author>/<model>); default the default there" })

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

  // The image models set up, in order, with what each takes and whether its images can be made here (and why not), then
  // those asked about (`also`: the canvas's prompts' own) that aren't; the default; each provider's readiness.
  superego.method('canvas.images', async ({ also = [] }: { also?: string[] }): Promise<ImagesState> => {
    const now = await setUp()
    const entry = (id: string, listed: boolean): ImageModelEntry[] => {
      const ref = modelRef(id)
      return ref ? [{ ...infoOf(id), provider: ref.provider, listed, ...readinessOf(now.found, ref.provider) }] : []
    }
    const others = [...new Set(also.map(qualify))].filter((id) => !now.list.includes(id))
    return {
      models: [...now.list.flatMap((id) => entry(id, true)), ...others.flatMap((id) => entry(id, false))],
      ...(now.default ? { default: now.default } : {}),
      providers: Object.fromEntries([...providers.keys()].map((id) => [id, readinessOf(now.found, id)])) as ImagesState['providers'],
    }
  }, { params: obj({ also: opt(arr(str(), { maxItems: 200 })) }) })

  // For Settings: a Replicate model to set up by its `owner/name`, checked to be there; asked of it as its prompt alone,
  // unless Canvas knows its inputs. Its id, to add to the list.
  superego.method('canvas.replicateModel', async ({ model }: { model: string }) => {
    const provider = providers.get('replicate')
    const got = provider && await provider.auth()
    if (!got || !('auth' in got) || !('key' in got.auth)) throw new RpcError('failed', got && 'why' in got ? got.why : 'Canvas on this machine makes no images with Replicate.')
    const name = model.trim().replace(/^replicate\//, '').replace(/^https:\/\/replicate\.com\//, '')
    await checkReplicateModel(name, got.auth.key, superego.signal).catch((error: Error) => { throw new RpcError('invalid_params', error.message) })
    return { id: `replicate/${name}` }
  }, { params: obj({ model: str({ minLength: 1 }) }) })

  // For Settings: each provider, with the models it offers where it's signed in (or why it isn't); the list and default.
  superego.method('canvas.imageCatalog', async (): Promise<ImageCatalog> => {
    const now = await setUp()
    return {
      providers: [...providers.values()].map((p) => {
        const offered = now.offered.get(p.id)
        return {
          id: p.id, name: IMAGE_PROVIDERS[p.id].name, ...readinessOf(now.found, p.id),
          models: (offered?.models ?? []).map((m) => ({ id: `${p.id}/${m.model}`, label: m.label, caps: m.caps })),
          ...(offered?.error ? { error: offered.error } : {}),
        }
      }),
      list: now.list, recommended: now.recommended, chosen: now.chosen, ...(now.default ? { default: now.default } : {}),
    }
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
    params: obj({ thread, items: arr(obj({ key: str(), x: num(), y: num(), w: num({ exclusiveMinimum: 0 }), h: opt(num({ exclusiveMinimum: 0 })) }), { minItems: 1, maxItems: 500 }) }),
    async run({ thread, items }) {
      await edit(thread, (canvas) => placeItems(canvas, new Map(items.map((i) => [i.key, { x: i.x, y: i.y, w: i.w, ...(i.h ? { h: i.h } : {}) } satisfies Pos]))))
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
      width: opt(int()), height: opt(int()), quality: opt(quality), model: opt(model), mode: opt(runMode), centre: opt(obj({ x: num(), y: num() })),
    }),
    async run({ thread, prompt, from, n, width, height, quality, model, mode, centre }) {
      const { round, frames } = await generate(thread, {
        prompt, from: from ?? [], n: n ?? 1, quality: quality ?? 'low', ...(model ? { model } : {}), ...(mode ? { mode } : {}),
        size: { width: width ?? IMAGE_SIZES[0].width, height: height ?? IMAGE_SIZES[0].height }, ...(centre ? { centre } : {}),
      })
      return { round: round.id, prompt: round.prompt!.id, frames: frames.map((f) => f.id) }
    },
  }))

  const promptChange = {
    text: opt(str({ description: 'what to make (drops its variants)' })),
    inputs: opt(arr(str(), { maxItems: 16, description: 'the frames it is made from, by id: all of them, replacing those it had' })),
    n: opt(int({ minimum: 1, maximum: 4, description: 'how many images a run makes (drops its variants)' })),
    width: opt(int()), height: opt(int()), quality: opt(quality), model: opt(model), mode: opt(runMode),
  }
  type PromptParams = { text?: string; inputs?: string[]; n?: number; width?: number; height?: number; quality?: Quality; model?: string; mode?: RunMode }
  const changeOf = ({ text, inputs, n, width, height, quality, model, mode }: PromptParams): PromptChange | undefined => {
    const change: PromptChange = {
      ...(text !== undefined ? { text } : {}), ...(inputs ? { inputs } : {}), ...(n ? { n } : {}), ...(quality ? { quality } : {}), ...(model ? { model } : {}), ...(mode ? { mode } : {}),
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
        const made = asRpc('not_found', () => duplicatePrompt(canvas, prompt))
        copy = made.round
        return made.canvas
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
        description: "Make images on this thread's canvas from a prompt, and from frames already on it (pages, images, or pictures the user added, by id) as the pictures to work from: the prompt goes on the canvas as a round of its own (r3-p), joined from its references and to its images. When `n > 1` without `variants`, `mode` says how: `variants` (the default) fans the prompt out into distinct visual directions; `alternatives` makes each image from the prompt exactly as written, only the model's randomness between them. Pass `variants` (1–4 items) to specify exact per-frame labels and prompts directly. To run a prompt already on the canvas again (more images after its earlier ones), pass its id as `rerun`, with any of prompt, from, n, shape, quality, model and mode to change first. Images are made by the image model `model` names (provider/model: one the user set up, as canvas_read lists them), else the default. Some models take no reference images, or need one. It answers once they're made, with their ids.",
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
          model: opt(model),
          mode: opt(runMode),
        }),
        async execute({ rerun, prompt, variants, from, n, shape, quality, model, mode }, api) {
          const id = threadOf(api)
          const sized = IMAGE_SIZES[shape === 'landscape' ? 1 : shape === 'portrait' ? 2 : 0]
          const size = { width: sized.width, height: sized.height }
          if (rerun) {
            if (variants) throw new Error('A prompt run again keeps its own variants, or fans its words out: leave `variants` out with `rerun`.')
            const change = changeOf({ text: prompt, inputs: from, n, quality, model, mode, ...(shape ? size : {}) })
            if (change) await changePrompt(id, rerun, change)
          } else if (!prompt?.trim()) throw new Error('Say what to make (`prompt`), or which prompt to run again (`rerun`).')
          if (variants && mode === 'alternatives') throw new Error('`variants` are exact prompts, one image each: leave `mode` out with them, or pass `alternatives` with `n` instead.')
          const { round, frames, done } = rerun ? await runPrompt(id, rerun)
            : await generate(id, { prompt: prompt!, ...(variants ? { variants } : {}), from: from ?? [], n: variants?.length ?? n ?? 1, size, quality: quality ?? 'medium', ...(model ? { model } : {}), ...(mode ? { mode } : {}) })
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
          const canvas = await read(threadOf(api))
          const { list, default: dflt } = await setUp()
          const models = list.length
            ? `Image models set up (canvas_generate's \`model\`): ${list.map((id) => `${id} (${infoOf(id).label}${id === dflt ? ', the default' : ''})`).join(', ')}.`
            : NONE_SET_UP
          return text(describeCanvas(canvas, { hasQuality: (m) => infoOf(m).caps.qualities.length > 0, models }))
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
function describePrompt(p: PromptNode, hasQuality: (model: string) => boolean): string {
  const said = p.text ? JSON.stringify(p.text) : '(its words not kept)'
  const how = p.variants?.length ? `${p.variants.length} variants: ${p.variants.map((v) => JSON.stringify(v.label || v.prompt)).join(', ')}`
    : `${p.n} image${p.n === 1 ? '' : 's'}${p.n > 1 ? `, ${p.mode === 'alternatives' ? 'alternatives (as written)' : 'variants (fanned out)'}` : ''}`
  const state = p.running ? ', making images' : p.error ? `, last run: ${p.error}` : ''
  const by = p.model ? `, ${p.model}` : ''
  const quality = !p.model || hasQuality(p.model) ? `, ${p.quality}` : ''
  return `Prompt ${p.id}: ${said}${p.inputs.length ? ` from ${p.inputs.join(', ')}` : ''}, ${how}, ${p.size.width}x${p.size.height}${quality}${by}${state}`
}

/** A frame in words, for the agent: what kind it is, its size, and its current state. */
function describeFrame(f: Frame): string {
  const size = `${f.viewport.width}x${f.viewport.height}`
  const [making, failed, what] = f.added
    ? ['adding', 'not added', `image the user added ${JSON.stringify(f.label)} ${size}`]
    : f.kind === 'image'
    ? ['making', 'not made', `image ${JSON.stringify(f.prompt ?? '')}${f.inputs?.length ? ` from ${f.inputs.join(', ')}` : ''} ${size}`]
    : ['capturing', 'not captured', `${JSON.stringify(f.label)} ${f.url} ${size} ${f.scheme}`]
  const state = f.capturing ? making : f.error ? `${failed}: ${f.error}` : f.snapshot ? 'picture' : 'no picture'
  return `- ${f.id} ${f.letter} ${what}, ${state}${f.pick ? `, ${f.pick}` : ''}`
}

/**
 * The canvas in words, for the agent. `hasQuality`: whether a model has qualities (a prompt's is said only where it does);
 * `models`: the image models set up, said at the end.
 */
export function describeCanvas(canvas: Canvas, { hasQuality = () => true, models }: { hasQuality?: (model: string) => boolean; models?: string } = {}): string {
  if (!canvas.rounds.length) return ['The canvas is empty. Start it with canvas_add (a brief, then a round with frames of pages) or canvas_generate (images from a prompt).', ...(models ? ['', models] : [])].join('\n')
  const out: string[] = [`Canvas: ${canvas.title || '(untitled)'}`]
  for (const round of canvas.rounds) {
    out.push('', round.n ? `Round ${round.n}: ${round.kind}` : 'Brief')
    if (round.ask) out.push(`Ask: ${round.ask}`)
    if (round.from?.length && !round.prompt) out.push(`Builds on: ${round.from.join(', ')}`)
    if (round.prompt) out.push(describePrompt(round.prompt, hasQuality))
    for (const card of round.cards) out.push(`Card ${card.id}: ${card.text.replace(/\n+/g, ' / ')}`)
    for (const f of round.frames) out.push(describeFrame(f))
  }
  if (canvas.marks.length) {
    out.push('', 'Marks:')
    for (const m of canvas.marks) out.push(`- ${m.id} [${m.status}] ${describeMark(canvas, m)}${m.note ? ` → ${m.note}` : ''}`)
  }
  const waiting = pending(canvas).length
  if (waiting) out.push('', `${waiting} not sent yet.`)
  if (models) out.push('', models)
  return out.join('\n')
}
