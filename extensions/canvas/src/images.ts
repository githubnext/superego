// The image providers Canvas makes images with, behind one seam (ImageProvider): what each is asked with (its key, or
// a sign-in), how many of its requests go at once, the models it offers and what each takes (ImageCaps), and its images
// from a prompt, the pictures they're made from, a shape and a quality. OpenAI's: the Images API with a key, else the
// ChatGPT plan through the Codex sign-in. Google's: the Gemini API's Nano Banana models (`generateContent`, an image a
// call) with a Gemini API key. OpenRouter's: its Images API (`/api/v1/images`), its models listed with what each takes
// (`/api/v1/images/models`). All retry 429s.
import type { DaemonApi, ProviderSignIn } from '@superego/daemon'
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
  /** The models to start on, best first: set up for the user once it's signed in, those it offers. */
  recommended: string[]
  generate: Generator
}

/** Where providers' keys are found: Settings → Providers, the login shell (and Canvas's own OpenAI key from before). */
type Keys = Pick<DaemonApi, 'secrets' | 'loginEnv' | 'providerKey' | 'providerSignIn'>

export const NO_OPENAI = 'Images need an OpenAI API key or a ChatGPT plan: add a key in Settings → Providers, set OPENAI_API_KEY in your shell, or Sign in with Codex in Settings → Providers.'
export const NO_GOOGLE = "Nano Banana needs a Gemini API key: add Google's in Settings → Providers (from aistudio.google.com/apikey), or set GEMINI_API_KEY in your shell."
export const NO_OPENROUTER = 'Images need an OpenRouter key: add it in Settings → Providers (from openrouter.ai/keys), or set OPENROUTER_API_KEY in your shell.'
/** Codex's sign-in, in Settings → Providers: the user's ChatGPT plan. */
const CODEX = 'openai-codex'

const extOf = (mimeType: string) => ADDED_TYPES[mimeType as AddedType] ?? 'png'
const dataUrl = ({ data, mimeType }: InputImage) => `data:${mimeType};base64,${data.toString('base64')}`
/** Canvas's three qualities, in order. */
const QUALITIES: Quality[] = ['low', 'medium', 'high']
/** A provider's API key, else why there's none: the login shell unread (`env`, the variable looked for there), else `none`. */
async function keyOf(keys: Keys, provider: string, env: string, none: string, add: string): Promise<{ auth: ImageAuth } | { why: string }> {
  const login = await keys.loginEnv()
  const key = await keys.providerKey(provider)
  if (key) return { auth: { key } }
  if ('error' in login) return { why: `${login.error}, so ${env} couldn't be looked for there. ${add}, or try again.` }
  return { why: none }
}

// ── OpenAI ─────────────────────────────────────────────────────────────────────────────────────────────────────────

/** What OpenAI's image models take: the three shapes as sizes, three qualities, up to 16 pictures to edit. */
const OPENAI_CAPS: ImageCaps = { ratios: ['1:1', '3:2', '2:3'], qualities: QUALITIES, references: { min: 0, max: 16 } }
/** OpenAI's image models, newest first: its API lists no image models apart, and the ChatGPT plan's route none at all. */
export const OPENAI_MODELS: ProviderModel[] = [
  { model: 'gpt-image-2', label: 'GPT Image 2' },
  { model: 'gpt-image-2.6-sunburst', label: 'GPT Image 2.6 Sunburst' },
  { model: 'gpt-image-2.6-flare', label: 'GPT Image 2.6 Flare' },
  { model: 'gpt-image-2.5-sunburst', label: 'GPT Image 2.5 Sunburst' },
  { model: 'gpt-image-2.5-flare', label: 'GPT Image 2.5 Flare' },
].map((m) => ({ ...m, caps: OPENAI_CAPS }))

/**
 * OpenAI's images: with a key (Canvas's own from before, else `providerKey`'s: Settings → Providers', else
 * OPENAI_API_KEY from the login shell or the daemon's environment), the Images API; else the ChatGPT plan, signed in
 * with Codex.
 */
export function openaiProvider(keys: Keys, keySetting: string, retry?: RetryOptions): ImageProvider {
  return {
    id: 'openai',
    known: OPENAI_MODELS,
    caps: () => OPENAI_CAPS,
    recommended: ['gpt-image-2'],
    async auth() {
      const set = await keys.secrets.get(keySetting)
      if (set) return { auth: { key: set } }
      const login = await keys.loginEnv()
      const key = await keys.providerKey('openai')
      if (key) return { auth: { key } }
      const codex = await keys.providerSignIn(CODEX)
      if (codex) return { auth: { codex } }
      if ('error' in login) return { why: `${login.error}, so OPENAI_API_KEY couldn't be looked for there. Add an OpenAI API key in Settings → Providers, Sign in with Codex there, or try again.` }
      return { why: NO_OPENAI }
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

// ── Google ─────────────────────────────────────────────────────────────────────────────────────────────────────────

export const GEMINI_API = 'https://generativelanguage.googleapis.com/v1beta'
/** The aspect ratios every Nano Banana model makes (Gemini 3's add 1:4, 4:1, 1:8 and 8:1). */
export const ASPECT_RATIOS = ['1:1', '2:3', '3:2', '3:4', '4:3', '4:5', '5:4', '9:16', '16:9', '21:9'] as const

/** The aspect ratio of Gemini's nearest a size: 1024² is 1:1, 1536×1024 3:2, 1024×1536 2:3. */
export const aspectRatioOf = (size: { width: number; height: number }): string => nearestRatio(ASPECT_RATIOS, size)!

/** What Nano Banana takes: its aspect ratios, no quality (it has one), up to 14 pictures. */
const GOOGLE_CAPS: ImageCaps = { ratios: [...ASPECT_RATIOS], qualities: [], references: { min: 0, max: 14 } }
/** Google's Nano Banana models, newest first (the Gemini API lists every model, with no word of which make images). */
export const GOOGLE_MODELS: ProviderModel[] = [
  { model: 'gemini-nano-banana-3', label: 'Nano Banana 3' },
  { model: 'gemini-3-pro-image', label: 'Nano Banana Pro' },
  { model: 'gemini-nano-banana-2.1', label: 'Nano Banana 2.1' },
  { model: 'gemini-3.1-flash-image', label: 'Nano Banana 2' },
  { model: 'gemini-3.1-flash-lite-image', label: 'Nano Banana 2 Lite' },
  { model: 'gemini-2.5-flash-image', label: 'Nano Banana', caps: { ...GOOGLE_CAPS, references: { min: 0, max: 3 } } },
].map((m) => ({ caps: GOOGLE_CAPS, ...m }))

/**
 * Google's Nano Banana: a Gemini API key (Settings → Providers' Google key, else GEMINI_API_KEY from the login shell or
 * the daemon's environment). Its images come in one quality: a prompt's is not sent.
 */
export function googleProvider(keys: Keys, retry?: RetryOptions): ImageProvider {
  return {
    id: 'google',
    known: GOOGLE_MODELS,
    caps: () => GOOGLE_CAPS,
    recommended: ['gemini-nano-banana-3', 'gemini-3-pro-image'],
    auth: () => keyOf(keys, 'google', 'GEMINI_API_KEY', NO_GOOGLE, "Add Google's API key in Settings → Providers"),
    concurrency: () => 4,
    generate: async (request, signal) => {
      if (!('key' in request.auth)) throw new Error('Nano Banana is made with a Gemini API key, not a sign-in.')
      // An image a call: as many calls as images, one after the other (a run asks for one at a time, side by side).
      const out: Buffer[] = []
      for (let i = 0; i < request.n; i++) out.push(await geminiImage(request, request.auth.key, signal, retry))
      return out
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
  const text = await res.text()
  let out: GeminiReply = {}
  // Not JSON (a proxy's page, plain words): what it said is read from the text instead.
  try { out = JSON.parse(text) } catch {}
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
 * OpenRouter's image models, through its Images API with its key (Settings → Providers', a sign-in's minted key, or
 * OPENROUTER_API_KEY). Its models are listed with what each takes, kept by the catalog; batch variants (answered
 * later, not as a request waits) left out.
 */
export function openrouterProvider(keys: Keys, retry?: RetryOptions): ImageProvider {
  return {
    id: 'openrouter',
    known: [],
    caps: () => OPENROUTER_CAPS,
    recommended: ['google/gemini-nano-banana-3', 'openai/gpt-image-2', 'black-forest-labs/flux-3-image'],
    auth: () => keyOf(keys, 'openrouter', 'OPENROUTER_API_KEY', NO_OPENROUTER, "Add OpenRouter's key in Settings → Providers"),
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
      const out: Buffer[] = []
      for (let i = 0; i < request.n; i++) out.push(await openrouterImage(request, request.auth.key, signal, retry))
      return out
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
  const text = await res.text()
  let out: OpenRouterReply = {}
  // Not JSON (a proxy's page, plain words): what it said is read from the text instead.
  try { out = JSON.parse(text) } catch {}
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
