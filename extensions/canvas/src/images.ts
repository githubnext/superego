// The image providers Canvas makes images with, behind one seam (ImageProvider): what each is asked with (its key, or
// a sign-in), how many of its requests go at once, the models it offers and what each takes (ImageCaps), and its images
// from a prompt, the pictures they're made from, a shape and a quality. OpenAI's: the Images API with a key, else the
// ChatGPT plan through the Codex sign-in. Google's: the Gemini API's Nano Banana models (`generateContent`, an image a
// call) with a Gemini API key. OpenRouter's: its Images API (`/api/v1/images`), its models listed with what each takes
// (`/api/v1/images/models`). All retry 429s.
import type { DaemonApi, ProviderSignIn } from '@superegotools/daemon'
import { ADDED_TYPES, nearestRatio, type AddedType, type ImageCaps, type ImageProviderId, type Quality } from './shared.ts'
import { fetchWith429Retry, type RetryOptions } from './variants.ts'

/** What images are made with: an API key, or the user's ChatGPT plan through their Codex sign-in (OpenAI's only). */
export type ImageAuth = { key: string } | { codex: ProviderSignIn }
/** A picture an image is made from: its bytes and their type (PNG, JPEG or WebP, as all take them). */
export type InputImage = { data: Buffer; mimeType: string }
/**
 * What an image generator is asked: a prompt, the pictures it's made from, how many, their size and quality, the model
 * (its id at its provider: `gpt-image-2`, `black-forest-labs/flux-3-image`) and what it takes.
 */
export type GenerateRequest = { prompt: string; inputs: InputImage[]; n: number; size: { width: number; height: number }; quality: Quality; model: string; caps: ImageCaps; auth: ImageAuth }
/** What it gives back: each image (PNG, JPEG or WebP). */
export type Generator = (request: GenerateRequest, signal: AbortSignal) => Promise<Buffer[]>
/** A model a provider offers: its id there, its name, and what it takes. */
export type ProviderModel = { model: string; label: string; caps: ImageCaps }

/** Who makes images, as Canvas asks them. */
export type ImageProvider = {
  id: ImageProviderId
  /** What its images are made with now, or why they can't be: no key anywhere, or a login shell that couldn't be read. */
  auth(): Promise<{ auth: ImageAuth } | { why: string }>
  /** How many of its requests go at once: a run's images are asked for one a request. */
  concurrency(auth: ImageAuth): number
  /**
   * The models it offers. `list`: asked of its API (and kept by the catalog, catalog.ts), else `known`, those Canvas
   * knows it has.
   */
  known: ProviderModel[]
  list?(auth: ImageAuth, signal: AbortSignal): Promise<ProviderModel[]>
  /** What a model of its that isn't listed takes (one named by hand, or before its list came). */
  caps(model: string): ImageCaps
  /** The models to start on, best first, for what it's asked with: set up for the user once it's signed in, those it offers. */
  recommended(auth: ImageAuth): string[]
  generate: Generator
}

/**
 * Models their providers shut down (`provider/model`), and what each became, as the provider says to move to: a list,
 * default, prompt or tool call that names one is made with its successor.
 */
export const RETIRED: Record<string, string> = {
  'openai/gpt-image-1': 'openai/gpt-image-2.6-sunburst',
  'openai/gpt-image-1.5': 'openai/gpt-image-2.6-sunburst',
  'openai/gpt-image-1-mini': 'openai/gpt-image-2.6-flare',
  'openai/chatgpt-image-latest': 'openai/gpt-image-2.6-sunburst',
  'google/gemini-2.0-flash-preview-image-generation': 'google/gemini-nano-banana-3',
  'google/gemini-2.5-flash-image-preview': 'google/gemini-nano-banana-3',
  'google/gemini-3.1-flash-image-preview': 'google/gemini-nano-banana-3',
  'google/gemini-3-pro-image-preview': 'google/gemini-3-pro-image',
  // Imagen 4 is shut down at Google; Nano Banana 2.1 is Replicate's Google model like it.
  'replicate/google/imagen-4': 'replicate/google/nano-banana-2.1',
}
/** A model (`provider/model`) as it is now: its successor, if it was retired. */
export const current = (id: string): string => RETIRED[id] ?? id

/** Where providers' keys are found: Settings → Models & Providers, the login shell (and Canvas's own OpenAI key from before). */
type Keys = Pick<DaemonApi, 'secrets' | 'loginEnv' | 'providerKey' | 'providerSignIn'>

export const NO_OPENAI = 'Images need an OpenAI API key or a ChatGPT plan: add a key in Settings → Models & Providers, set OPENAI_API_KEY in your shell, or Sign in with Codex in Settings → Models & Providers.'
export const NO_GOOGLE = "Nano Banana needs a Gemini API key: add Google's in Settings → Models & Providers (from aistudio.google.com/apikey), or set GEMINI_API_KEY in your shell."
export const NO_OPENROUTER = 'Images need an OpenRouter key: add it in Settings → Models & Providers (from openrouter.ai/keys), or set OPENROUTER_API_KEY in your shell.'
/** Codex's sign-in, in Settings → Models & Providers: the user's ChatGPT plan. */
const CODEX = 'openai-codex'

const extOf = (mimeType: string) => ADDED_TYPES[mimeType as AddedType] ?? 'png'
const dataUrl = ({ data, mimeType }: InputImage) => `data:${mimeType};base64,${data.toString('base64')}`
/** Canvas's three qualities, in order. */
const QUALITIES: Quality[] = ['low', 'medium', 'high']
/**
 * A provider's API key, else what `otherwise` finds (a sign-in), else why there's none: the login shell unread (`env`,
 * the variable looked for there), else `none`.
 */
async function keyOf(keys: Keys, provider: string, env: string, none: string, add: string, otherwise?: () => Promise<ImageAuth | undefined>): Promise<{ auth: ImageAuth } | { why: string }> {
  const login = await keys.loginEnv()
  const key = await keys.providerKey(provider)
  if (key) return { auth: { key } }
  const other = await otherwise?.()
  if (other) return { auth: other }
  if ('error' in login) return { why: `${login.error}, so ${env} couldn't be looked for there. ${add}, or try again.` }
  return { why: none }
}

/** A reply read whole: as JSON where it is, else `{}`, with its text (a proxy's page, plain words) to say what it said. */
async function readReply<T extends object>(res: Response): Promise<{ out: Partial<T>; text: string }> {
  const text = await res.text()
  try { return { out: JSON.parse(text), text } } catch { return { out: {}, text } }
}

/** `n` images made one after another, an image a call. */
async function oneByOne(n: number, make: () => Promise<Buffer>): Promise<Buffer[]> {
  const out: Buffer[] = []
  for (let i = 0; i < n; i++) out.push(await make())
  return out
}

// ── OpenAI ─────────────────────────────────────────────────────────────────────────────────────────────────────────

/** What OpenAI's image models take: the three shapes as sizes, three qualities, up to 16 pictures to edit. */
const OPENAI_CAPS: ImageCaps = { ratios: ['1:1', '3:2', '2:3'], qualities: QUALITIES, references: { min: 0, max: 16 } }
/**
 * OpenAI's image models, newest first: its API lists no image models apart, and the ChatGPT plan's route none at all.
 * Sunburst for detail and edits, Flare for speed; GPT Image 2 is deprecated (shut down February 10, 2027).
 */
export const OPENAI_MODELS: ProviderModel[] = [
  { model: 'gpt-image-2.6-sunburst', label: 'GPT Image 2.6 Sunburst' },
  { model: 'gpt-image-2.6-flare', label: 'GPT Image 2.6 Flare' },
  { model: 'gpt-image-2.5-sunburst', label: 'GPT Image 2.5 Sunburst' },
  { model: 'gpt-image-2.5-flare', label: 'GPT Image 2.5 Flare' },
  { model: 'gpt-image-2', label: 'GPT Image 2' },
].map((m) => ({ ...m, caps: OPENAI_CAPS }))

/**
 * OpenAI's images: with a key (Canvas's own from before, else `providerKey`'s: Settings → Models & Providers', else
 * OPENAI_API_KEY from the login shell or the daemon's environment), the Images API; else the ChatGPT plan, signed in
 * with Codex.
 */
export function openaiProvider(keys: Keys, keySetting: string, retry?: RetryOptions): ImageProvider {
  return {
    id: 'openai',
    known: OPENAI_MODELS,
    caps: () => OPENAI_CAPS,
    // The ChatGPT plan's route is asked as the Codex CLI asks it, for GPT Image 2 alone.
    recommended: (auth) => 'key' in auth ? ['gpt-image-2.6-sunburst', 'gpt-image-2.6-flare'] : ['gpt-image-2'],
    async auth() {
      const set = await keys.secrets.get(keySetting)
      if (set) return { auth: { key: set } }
      return keyOf(keys, 'openai', 'OPENAI_API_KEY', NO_OPENAI, 'Add an OpenAI API key in Settings → Models & Providers, Sign in with Codex there', async () => {
        const codex = await keys.providerSignIn(CODEX)
        return codex ? { codex } : undefined
      })
    },
    // The ChatGPT plan's route 429s in bursts: 2 at once; an API key takes 4.
    concurrency: (auth) => 'key' in auth ? 4 : 2,
    generate: (request, signal) => {
      const { auth } = request
      return 'key' in auth ? imagesApi(request, auth.key, signal, retry) : codexImages(request, auth.codex, signal, retry)
    },
  }
}

/** The Images API: `generations` from a prompt alone, `edits` with the inputs as its images. */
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
  const images = inputs.map((i) => ({ image_url: dataUrl(i) }))
  const body = JSON.stringify({ ...(images.length ? { images } : {}), model, prompt, n, size: `${size.width}x${size.height}`, quality })
  const route = inputs.length ? 'images/edits' : 'images/generations'
  const res = await fetchWith429Retry(
    () => codex.fetch(route, { method: 'POST', signal, headers: { 'content-type': 'application/json' }, body }),
    signal,
    retry,
  )
  const { out, text } = await readReply<{ data?: { b64_json?: string }[] } & Record<string, unknown>>(res)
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

// ── Google ─────────────────────────────────────────────────────────────────────────────────────────────────────────

export const GEMINI_API = 'https://generativelanguage.googleapis.com/v1beta'
/** The aspect ratios every Nano Banana model makes. */
export const ASPECT_RATIOS = ['1:1', '2:3', '3:2', '3:4', '4:3', '4:5', '5:4', '9:16', '16:9', '21:9'] as const
/** And the panoramic ones the Flash and Nano Banana 2.1 and 3 models add. */
const PANORAMIC = ['1:4', '4:1', '1:8', '8:1']

/** The aspect ratio of Gemini's nearest a size: 1024² is 1:1, 1536×1024 3:2, 1024×1536 2:3. */
export const aspectRatioOf = (size: { width: number; height: number }): string => nearestRatio(ASPECT_RATIOS, size)!

/** What Nano Banana takes: its aspect ratios, no quality (it has one), up to 14 pictures. */
const GOOGLE_CAPS: ImageCaps = { ratios: [...ASPECT_RATIOS], qualities: [], references: { min: 0, max: 14 } }
const PANORAMIC_CAPS: ImageCaps = { ...GOOGLE_CAPS, ratios: [...ASPECT_RATIOS, ...PANORAMIC] }
/**
 * Google's Nano Banana models, best first (the Gemini API lists every model, with no word of which make images). Nano
 * Banana 2 is deprecated for 2.1; Nano Banana shuts down March 15, 2027.
 */
export const GOOGLE_MODELS: ProviderModel[] = [
  { model: 'gemini-nano-banana-3', label: 'Nano Banana 3', caps: PANORAMIC_CAPS },
  { model: 'gemini-3-pro-image', label: 'Nano Banana Pro' },
  { model: 'gemini-nano-banana-2.1', label: 'Nano Banana 2.1', caps: PANORAMIC_CAPS },
  { model: 'gemini-3.1-flash-image', label: 'Nano Banana 2', caps: PANORAMIC_CAPS },
  { model: 'gemini-3.1-flash-lite-image', label: 'Nano Banana 2 Lite', caps: PANORAMIC_CAPS },
  { model: 'gemini-2.5-flash-image', label: 'Nano Banana', caps: { ...GOOGLE_CAPS, references: { min: 0, max: 3 } } },
].map((m) => ({ caps: GOOGLE_CAPS, ...m }))

/**
 * Google's Nano Banana: a Gemini API key (Settings → Models & Providers' Google key, else GEMINI_API_KEY from the login shell or
 * the daemon's environment). Its images come in one quality: a prompt's is not sent.
 */
export function googleProvider(keys: Keys, retry?: RetryOptions): ImageProvider {
  return {
    id: 'google',
    known: GOOGLE_MODELS,
    caps: () => GOOGLE_CAPS,
    recommended: () => ['gemini-nano-banana-3', 'gemini-3-pro-image'],
    auth: () => keyOf(keys, 'google', 'GEMINI_API_KEY', NO_GOOGLE, "Add Google's API key in Settings → Models & Providers"),
    concurrency: () => 4,
    generate: async (request, signal) => {
      if (!('key' in request.auth)) throw new Error('Nano Banana is made with a Gemini API key, not a sign-in.')
      // An image a call: as many calls as images, one after the other (a run asks for one at a time, side by side).
      const { key } = request.auth
      return oneByOne(request.n, () => geminiImage(request, key, signal, retry))
    },
  }
}

type GeminiPart = { text?: string; thought?: boolean; inlineData?: { mimeType?: string; data?: string } }
type GeminiReply = {
  candidates?: { content?: { parts?: GeminiPart[] }; finishReason?: string; finishMessage?: string }[]
  promptFeedback?: { blockReason?: string; blockReasonMessage?: string }
  error?: { message?: string; status?: string }
}

/** The request `generateContent` is asked: the prompt, then each picture inline, for an image of the nearest aspect ratio. */
export function geminiBody({ prompt, inputs, size }: Pick<GenerateRequest, 'prompt' | 'inputs' | 'size'>) {
  return {
    contents: [{
      role: 'user',
      parts: [{ text: prompt }, ...inputs.map(({ data, mimeType }) => ({ inlineData: { mimeType, data: data.toString('base64') } }))],
    }],
    generationConfig: { responseModalities: ['IMAGE'], imageConfig: { aspectRatio: aspectRatioOf(size) } },
  }
}

/** One image from `generateContent`: its last image part that isn't one of its thoughts. */
async function geminiImage(request: GenerateRequest, key: string, signal: AbortSignal, retry?: RetryOptions): Promise<Buffer> {
  const model = request.model.replace(/^models\//, '')
  const body = JSON.stringify(geminiBody(request))
  const res = await fetchWith429Retry(() => fetch(`${GEMINI_API}/models/${encodeURIComponent(model)}:generateContent`, {
    method: 'POST', signal, headers: { 'x-goog-api-key': key, 'content-type': 'application/json' }, body,
  }), signal, retry)
  const { out, text } = await readReply<GeminiReply>(res)
  if (!res.ok) throw new Error(out.error?.message?.trim() || routeWords(out as Record<string, unknown>, text) || `Google answered ${res.status}.`)
  const candidate = out.candidates?.[0]
  const parts = candidate?.content?.parts ?? []
  const image = parts.filter((p) => !p.thought && p.inlineData?.data && p.inlineData.mimeType?.startsWith('image/')).at(-1)
  if (image) return Buffer.from(image.inlineData!.data!, 'base64')
  throw new Error(noImage(out))
}

/** Why `generateContent` gave no image, in Google's words where it said. */
function noImage(out: GeminiReply): string {
  const blocked = out.promptFeedback?.blockReason
  if (blocked) return `Google blocked the prompt (${blocked})${out.promptFeedback?.blockReasonMessage ? `: ${out.promptFeedback.blockReasonMessage}` : '.'}`
  const candidate = out.candidates?.[0]
  const said = candidate?.content?.parts?.filter((p) => p.text && !p.thought).map((p) => p.text!.trim()).join(' ').trim()
  const why = candidate?.finishReason && candidate.finishReason !== 'STOP' ? ` (${candidate.finishReason})` : ''
  if (candidate?.finishMessage) return `Google made no image${why}: ${candidate.finishMessage}`
  if (said) return `Google made no image${why}; it said: “${said}”`
  return `Google made no image${why}.`
}

// ── OpenRouter ─────────────────────────────────────────────────────────────────────────────────────────────────────

export const OPENROUTER_API = 'https://openrouter.ai/api/v1'

/** A model as OpenRouter's `images/models` lists it: what it takes, by the request's fields (an absent one it doesn't). */
type OpenRouterModel = {
  id: string
  name?: string
  supported_parameters?: Record<string, { type?: string; values?: string[]; min?: number; max?: number } | undefined>
}

/** What a model OpenRouter lists takes: its aspect ratios, which of Canvas's qualities, how many references. */
export function openrouterCaps(m: OpenRouterModel): ImageCaps {
  const params = m.supported_parameters ?? {}
  const enumOf = (key: string) => params[key]?.type === 'enum' ? params[key]!.values ?? [] : []
  const refs = params.input_references
  return {
    ratios: enumOf('aspect_ratio').filter((r) => /^\d+(\.\d+)?:\d+(\.\d+)?$/.test(r)),
    qualities: QUALITIES.filter((q) => enumOf('quality').includes(q)),
    references: refs?.type === 'range' ? { min: refs.min ?? 0, max: refs.max ?? 0 } : { min: 0, max: 0 },
  }
}

/** What a model OpenRouter hasn't listed yet takes, as most it lists do: the three shapes, no quality, a few pictures. */
const OPENROUTER_CAPS: ImageCaps = { ratios: ['1:1', '3:2', '2:3'], qualities: [], references: { min: 0, max: 4 } }

/**
 * OpenRouter's image models, through its Images API with its key (Settings → Models & Providers', a sign-in's minted key, or
 * OPENROUTER_API_KEY). Its models are listed with what each takes, kept by the catalog; batch variants (answered
 * later, not as a request waits) left out.
 */
export function openrouterProvider(keys: Keys, retry?: RetryOptions): ImageProvider {
  return {
    id: 'openrouter',
    known: [],
    caps: () => OPENROUTER_CAPS,
    recommended: () => ['google/gemini-nano-banana-3', 'openai/gpt-image-2.6-sunburst', 'black-forest-labs/flux-3-1-image'],
    auth: () => keyOf(keys, 'openrouter', 'OPENROUTER_API_KEY', NO_OPENROUTER, "Add OpenRouter's key in Settings → Models & Providers"),
    concurrency: () => 4,
    async list(auth, signal) {
      const res = await fetch(`${OPENROUTER_API}/images/models`, { signal, headers: 'key' in auth ? { authorization: `Bearer ${auth.key}` } : {} })
      const out = await res.json().catch(() => ({})) as { data?: OpenRouterModel[]; error?: { message?: string } }
      if (!res.ok || !Array.isArray(out.data)) throw new Error(out.error?.message ?? `OpenRouter answered ${res.status} listing its image models.`)
      return out.data.filter((m) => typeof m.id === 'string' && !m.id.endsWith(':batch'))
        .map((m) => ({ model: m.id, label: m.name?.trim() || m.id, caps: openrouterCaps(m) }))
    },
    generate: async (request, signal) => {
      if (!('key' in request.auth)) throw new Error("OpenRouter's images are made with its key, not a sign-in.")
      // An image a call, as Canvas asks for them: as many calls as images.
      const { key } = request.auth
      return oneByOne(request.n, () => openrouterImage(request, key, signal, retry))
    },
  }
}

/**
 * The request OpenRouter's Images API is asked: the prompt, the aspect ratio of the model's nearest the size (none for a
 * model that picks its own), the quality where the model has it, and each picture as a data URL reference.
 */
export function openrouterBody({ prompt, inputs, size, quality, model, caps }: Omit<GenerateRequest, 'auth' | 'n'>) {
  const ratio = nearestRatio(caps.ratios, size)
  return {
    model, prompt,
    ...(ratio ? { aspect_ratio: ratio } : {}),
    ...(caps.qualities.includes(quality) ? { quality } : {}),
    ...(inputs.length ? { input_references: inputs.map((i) => ({ type: 'image_url', image_url: { url: dataUrl(i) } })) } : {}),
  }
}

type OpenRouterReply = { data?: { b64_json?: string; url?: string; media_type?: string }[]; error?: { message?: string } }

/** One image from OpenRouter's Images API: inline, else from the signed URL it gave instead. */
async function openrouterImage(request: GenerateRequest, key: string, signal: AbortSignal, retry?: RetryOptions): Promise<Buffer> {
  const body = JSON.stringify(openrouterBody(request))
  const res = await fetchWith429Retry(() => fetch(`${OPENROUTER_API}/images`, {
    method: 'POST', signal, headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' }, body,
  }), signal, retry)
  const { out, text } = await readReply<OpenRouterReply>(res)
  if (!res.ok) throw new Error(out.error?.message?.trim() || routeWords(out as Record<string, unknown>, text) || `OpenRouter answered ${res.status}.`)
  const image = out.data?.find((d) => d.b64_json || d.url)
  if (image?.b64_json) return Buffer.from(image.b64_json, 'base64')
  if (image?.url) {
    const got = await fetch(image.url, { signal })
    if (!got.ok) throw new Error(`OpenRouter's image couldn't be fetched: ${got.status}.`)
    return Buffer.from(await got.arrayBuffer())
  }
  throw new Error(out.error?.message?.trim() || 'OpenRouter made no image.')
}

// ── Replicate ──────────────────────────────────────────────────────────────────────────────────────────────────────

export const REPLICATE_API = 'https://api.replicate.com/v1'
/** Replicate's key, in Settings → Models & Providers: a provider of Canvas's own (Replicate runs no chat models). */
export const REPLICATE_KEY = 'canvas.replicate'
export const NO_REPLICATE = 'Replicate needs an API token: add it in Settings → Models & Providers (from replicate.com/account/api-tokens), or set REPLICATE_API_TOKEN in your shell.'

/**
 * How a Replicate model is asked, its inputs being its own: where the prompt goes; the shape, as one of its aspect
 * ratios (`aspect`) or as a width and height (`size`); the pictures it's made from, as one input (`images.many`: a list
 * of them); how many images a prediction makes (`count`, its field); the field that takes Canvas's three qualities
 * (`quality`); and inputs always sent (`fixed`: a PNG, say).
 */
export type ReplicateInputs = {
  prompt: string
  aspect?: { field: string; ratios: string[] }
  size?: { width: string; height: string }
  images?: { field: string; many: boolean; max: number; min?: number }
  count?: { field: string; max: number }
  quality?: string
  fixed?: Record<string, string | number | boolean>
}
/** A model of Replicate's Canvas knows how to ask: `owner/name`, its name, its inputs. */
export type ReplicateModel = { model: string; label: string; inputs: ReplicateInputs }

const FLUX_RATIOS = ['1:1', '16:9', '3:2', '2:3', '4:5', '5:4', '9:16', '3:4', '4:3']
const FLUX_3_RATIOS = ['21:9', '2:1', '16:9', '3:2', '7:5', '4:3', '5:4', '1:1', '4:5', '3:4', '5:7', '2:3', '9:16', '1:2', '9:21']
const GPT_IMAGE_RATIOS = ['1:1', '3:2', '2:3', '4:3', '3:4', '16:9', '9:16']
const PNG_OUT = { output_format: 'png' }
/** GPT Image 2.6 on Replicate: its ratios, up to 16 pictures, 10 images a prediction, Canvas's qualities, a PNG. */
const GPT_IMAGE_INPUTS: ReplicateInputs = {
  prompt: 'prompt', aspect: { field: 'aspect_ratio', ratios: GPT_IMAGE_RATIOS }, images: { field: 'input_images', many: true, max: 16 },
  count: { field: 'number_of_images', max: 10 }, quality: 'quality', fixed: PNG_OUT,
}
/** Nano Banana on Replicate: its ratios (a model's own, where it has more), up to 14 pictures, a PNG. */
const nanoBanana = (ratios: string[] = [...ASPECT_RATIOS]): ReplicateInputs =>
  ({ prompt: 'prompt', aspect: { field: 'aspect_ratio', ratios }, images: { field: 'image_input', many: true, max: 14 }, fixed: PNG_OUT })
/** Popular image models on Replicate, newest first by maker, with their inputs as their pages say them. */
export const REPLICATE_MODELS: ReplicateModel[] = [
  { model: 'black-forest-labs/flux-3.1-image', label: 'FLUX 3.1', inputs: { prompt: 'prompt', aspect: { field: 'aspect_ratio', ratios: FLUX_3_RATIOS }, images: { field: 'images', many: true, max: 10 }, fixed: PNG_OUT } },
  { model: 'black-forest-labs/flux-1.1-pro', label: 'FLUX 1.1 Pro', inputs: { prompt: 'prompt', aspect: { field: 'aspect_ratio', ratios: FLUX_RATIOS }, images: { field: 'image_prompt', many: false, max: 1 }, fixed: PNG_OUT } },
  { model: 'black-forest-labs/flux-kontext-pro', label: 'FLUX Kontext Pro', inputs: { prompt: 'prompt', aspect: { field: 'aspect_ratio', ratios: ['1:1', '16:9', '9:16', '4:3', '3:4', '3:2', '2:3', '4:5', '5:4', '21:9', '9:21', '2:1', '1:2'] }, images: { field: 'input_image', many: false, max: 1 }, fixed: PNG_OUT } },
  { model: 'black-forest-labs/flux-schnell', label: 'FLUX Schnell', inputs: { prompt: 'prompt', aspect: { field: 'aspect_ratio', ratios: ['1:1', '16:9', '21:9', '3:2', '2:3', '4:5', '5:4', '3:4', '4:3', '9:16', '9:21'] }, count: { field: 'num_outputs', max: 4 }, fixed: PNG_OUT } },
  { model: 'google/nano-banana-3', label: 'Nano Banana 3', inputs: nanoBanana() },
  { model: 'google/nano-banana-pro', label: 'Nano Banana Pro', inputs: nanoBanana() },
  { model: 'google/nano-banana-2.1', label: 'Nano Banana 2.1', inputs: nanoBanana([...ASPECT_RATIOS, ...PANORAMIC]) },
  { model: 'google/nano-banana', label: 'Nano Banana', inputs: { prompt: 'prompt', aspect: { field: 'aspect_ratio', ratios: [...ASPECT_RATIOS] }, images: { field: 'image_input', many: true, max: 8 }, fixed: PNG_OUT } },
  { model: 'openai/gpt-image-2.6-sunburst', label: 'GPT Image 2.6 Sunburst', inputs: GPT_IMAGE_INPUTS },
  { model: 'openai/gpt-image-2.6-flare', label: 'GPT Image 2.6 Flare', inputs: GPT_IMAGE_INPUTS },
  { model: 'ideogram-ai/ideogram-v3-turbo', label: 'Ideogram 3 Turbo', inputs: { prompt: 'prompt', aspect: { field: 'aspect_ratio', ratios: ['1:3', '3:1', '1:2', '2:1', '9:16', '16:9', '10:16', '16:10', '2:3', '3:2', '3:4', '4:3', '4:5', '5:4', '1:1'] }, images: { field: 'style_reference_images', many: true, max: 3 } } },
  { model: 'recraft-ai/recraft-v3', label: 'Recraft V3', inputs: { prompt: 'prompt', aspect: { field: 'aspect_ratio', ratios: ['1:1', '4:3', '3:4', '3:2', '2:3', '16:9', '9:16', '1:2', '2:1', '7:5', '5:7', '4:5', '5:4', '3:5', '5:3'] } } },
  { model: 'stability-ai/sdxl', label: 'SDXL', inputs: { prompt: 'prompt', size: { width: 'width', height: 'height' }, images: { field: 'image', many: false, max: 1 }, count: { field: 'num_outputs', max: 4 } } },
]
/** How a model Canvas doesn't know is asked: its prompt alone (its shape its own; no pictures). */
export const PROMPT_ONLY: ReplicateInputs = { prompt: 'prompt' }
export const replicateInputs = (model: string) => REPLICATE_MODELS.find((m) => m.model === model)?.inputs ?? PROMPT_ONLY

/** What a Replicate model takes, by its inputs: its ratios (the three shapes for one sized by pixels), its qualities, its pictures. */
export function replicateCaps(inputs: ReplicateInputs): ImageCaps {
  return {
    ratios: inputs.aspect?.ratios ?? (inputs.size ? ['1:1', '3:2', '2:3'] : []),
    qualities: inputs.quality ? QUALITIES : [],
    references: inputs.images ? { min: inputs.images.min ?? 0, max: inputs.images.max } : { min: 0, max: 0 },
  }
}

/** A prediction's inputs: the prompt, the shape, the pictures as data URLs, how many where it makes several, the quality, its fixed ones. */
export function replicateInput({ prompt, inputs, size, n, quality }: Pick<GenerateRequest, 'prompt' | 'inputs' | 'size' | 'n' | 'quality'>, how: ReplicateInputs): Record<string, unknown> {
  const ratio = how.aspect && nearestRatio(how.aspect.ratios, size)
  return {
    ...how.fixed,
    [how.prompt]: prompt,
    ...(how.aspect && ratio ? { [how.aspect.field]: ratio } : {}),
    ...(how.size ? { [how.size.width]: size.width, [how.size.height]: size.height } : {}),
    ...(how.images && inputs.length ? { [how.images.field]: how.images.many ? inputs.map(dataUrl) : dataUrl(inputs[0]!) } : {}),
    ...(how.count && n > 1 ? { [how.count.field]: n } : {}),
    ...(how.quality ? { [how.quality]: quality } : {}),
  }
}

type Prediction = { id?: string; status?: string; output?: unknown; error?: unknown; urls?: { get?: string }; detail?: string; title?: string }
/** How long to wait between looks at a prediction that wasn't done within `Prefer: wait`, and how to wait. */
export type PollOptions = { every?: number; wait?: (ms: number) => Promise<void> }

/**
 * Replicate's image models, with its API token (Settings → Models & Providers' Replicate, or REPLICATE_API_TOKEN): any
 * `owner/name`, asked as its inputs say (REPLICATE_MODELS, else its prompt alone). A prediction is made with `Prefer:
 * wait`; not done by then, looked at again (`urls.get`) until it is; its outputs, URLs, downloaded.
 */
export function replicateProvider(keys: Keys, retry?: RetryOptions, poll: PollOptions = {}): ImageProvider {
  return {
    id: 'replicate',
    known: REPLICATE_MODELS.map((m) => ({ model: m.model, label: m.label, caps: replicateCaps(m.inputs) })),
    caps: (model) => replicateCaps(replicateInputs(model)),
    recommended: () => ['black-forest-labs/flux-3.1-image', 'google/nano-banana-3'],
    auth: () => keyOf(keys, REPLICATE_KEY, 'REPLICATE_API_TOKEN', NO_REPLICATE, 'Add a Replicate API token in Settings → Models & Providers'),
    concurrency: () => 4,
    generate: async (request, signal) => {
      if (!('key' in request.auth)) throw new Error('Replicate is asked with its API token, not a sign-in.')
      const how = replicateInputs(request.model)
      // Several in one prediction where the model makes several; else a prediction an image.
      const per = how.count ? Math.min(request.n, how.count.max) : 1
      const out: Buffer[] = []
      while (out.length < request.n) {
        const n = Math.min(per, request.n - out.length)
        out.push(...await replicateImages({ ...request, n }, how, request.auth.key, signal, retry, poll))
      }
      return out
    },
  }
}

/** Replicate's words for what went wrong: its `detail` (an API error), a prediction's `error`, else its status. */
const replicateWords = (p: Prediction): string | undefined =>
  (typeof p.detail === 'string' && p.detail.trim()) || (typeof p.error === 'string' && p.error.trim()) || p.title?.trim() || undefined

/** A model's predictions endpoint (an official model's own), else its latest version's, for a community model. */
async function startPrediction(model: string, input: Record<string, unknown>, key: string, signal: AbortSignal, retry?: RetryOptions): Promise<Prediction> {
  const headers = { authorization: `Bearer ${key}`, 'content-type': 'application/json', prefer: 'wait' }
  const post = (url: string, body: object) => fetchWith429Retry(() => fetch(url, { method: 'POST', signal, headers, body: JSON.stringify(body) }), signal, retry)
  let res = await post(`${REPLICATE_API}/models/${model}/predictions`, { input })
  if (res.status === 404) {
    // Not an official model: its latest version, by its id.
    const found = await fetch(`${REPLICATE_API}/models/${model}`, { signal, headers: { authorization: `Bearer ${key}` } })
    const about = await found.json().catch(() => ({})) as { latest_version?: { id?: string }; detail?: string }
    if (!found.ok) throw new Error(found.status === 404 ? `Replicate has no model ${model}.` : about.detail ?? `Replicate answered ${found.status} looking up ${model}.`)
    if (!about.latest_version?.id) throw new Error(`${model} on Replicate has no version to run.`)
    res = await post(`${REPLICATE_API}/predictions`, { version: about.latest_version.id, input })
  }
  const { out, text } = await readReply<Prediction>(res)
  if (!res.ok) throw new Error(replicateWords(out) ?? routeWords(out as Record<string, unknown>, text) ?? `Replicate answered ${res.status}.`)
  return out
}

/** One prediction's images: waited for (`Prefer: wait`, then its `urls.get` looked at until it's done), then downloaded. */
async function replicateImages(request: GenerateRequest, how: ReplicateInputs, key: string, signal: AbortSignal, retry: RetryOptions | undefined, poll: PollOptions): Promise<Buffer[]> {
  let p = await startPrediction(request.model, replicateInput(request, how), key, signal, retry)
  const pause = poll.wait ?? ((ms: number) => new Promise<void>((done) => setTimeout(done, ms)))
  while (!['succeeded', 'failed', 'canceled'].includes(p.status ?? '')) {
    if (!p.urls?.get) throw new Error(`Replicate's prediction is ${p.status ?? 'in an unknown state'}, with nowhere to look for it.`)
    signal.throwIfAborted()
    await pause(poll.every ?? 1000)
    const res = await fetchWith429Retry(() => fetch(p.urls!.get!, { signal, headers: { authorization: `Bearer ${key}` } }), signal, retry)
    const next = await res.json().catch(() => ({})) as Prediction
    if (!res.ok) throw new Error(replicateWords(next) ?? `Replicate answered ${res.status}.`)
    p = { ...next, urls: next.urls ?? p.urls }
  }
  if (p.status !== 'succeeded') throw new Error(p.status === 'canceled' ? 'Replicate\'s prediction was canceled.' : `Replicate's prediction failed: ${typeof p.error === 'string' && p.error.trim() ? p.error.trim() : 'it said no more.'}`)
  const urls = (Array.isArray(p.output) ? p.output : [p.output]).filter((u): u is string => typeof u === 'string' && /^(https:|data:)/.test(u))
  if (!urls.length) throw new Error('Replicate made no image.')
  // Its files are served apart from its API: no token goes with them.
  return Promise.all(urls.map(async (url) => {
    if (url.startsWith('data:')) return Buffer.from(url.slice(url.indexOf(',') + 1), 'base64')
    const got = await fetch(url, { signal })
    if (!got.ok) throw new Error(`Replicate's image couldn't be fetched: ${got.status}.`)
    return Buffer.from(await got.arrayBuffer())
  }))
}

/** Whether Replicate has a model (`owner/name`): thrown, why not. */
export async function checkReplicateModel(model: string, key: string, signal: AbortSignal): Promise<void> {
  if (!/^[\w.-]+\/[\w.-]+$/.test(model)) throw new Error(`${model} isn't a Replicate model: name it as owner/name (black-forest-labs/flux-dev).`)
  const res = await fetch(`${REPLICATE_API}/models/${model}`, { signal, headers: { authorization: `Bearer ${key}` } })
  if (res.status === 404) throw new Error(`Replicate has no model ${model}.`)
  if (!res.ok) throw new Error(replicateWords(await res.json().catch(() => ({}))) ?? `Replicate answered ${res.status} looking up ${model}.`)
}
