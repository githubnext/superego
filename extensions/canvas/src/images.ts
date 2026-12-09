// The image providers Canvas makes images with, behind one seam (ImageProvider): what each is asked with (its key, or
// a sign-in), how many of its requests go at once, and its images from a prompt, the pictures they're made from, a
// shape and a quality. OpenAI's: the Images API with a key, else the ChatGPT plan through the Codex sign-in. Google's:
// the Gemini API's Nano Banana models (`generateContent`, an image a call) with a Gemini API key. Both retry 429s.
import type { DaemonApi, ProviderSignIn } from '@superego/daemon'
import { ADDED_TYPES, type AddedType, type ImageProviderId, type Quality } from './shared.ts'
import { fetchWith429Retry, type RetryOptions } from './variants.ts'

/** What images are made with: an API key, or the user's ChatGPT plan through their Codex sign-in (OpenAI's only). */
export type ImageAuth = { key: string } | { codex: ProviderSignIn }
/** A picture an image is made from: its bytes and their type (PNG, JPEG or WebP, as both take them). */
export type InputImage = { data: Buffer; mimeType: string }
/** What an image generator is asked: a prompt, the pictures it's made from, how many, their size and quality. */
export type GenerateRequest = { prompt: string; inputs: InputImage[]; n: number; size: { width: number; height: number }; quality: Quality; model: string; auth: ImageAuth }
/** What it gives back: each image (PNG, JPEG or WebP). */
export type Generator = (request: GenerateRequest, signal: AbortSignal) => Promise<Buffer[]>

/** Who makes images, as Canvas asks them. */
export type ImageProvider = {
  id: ImageProviderId
  /** What its images are made with now, or why they can't be: no key anywhere, or a login shell that couldn't be read. */
  auth(): Promise<{ auth: ImageAuth } | { why: string }>
  /** How many of its requests go at once: a run's images are asked for one a request. */
  concurrency(auth: ImageAuth): number
  generate: Generator
}

/** Where providers' keys are found: Canvas's own settings, Settings → Providers, the login shell. */
type Keys = Pick<DaemonApi, 'secrets' | 'loginEnv' | 'providerKey' | 'providerSignIn'>

export const NO_OPENAI = 'Images need an OpenAI API key or a ChatGPT plan: add a key in Settings → Providers or Settings → Canvas, set OPENAI_API_KEY in your shell, or Sign in with Codex in Settings → Providers.'
export const NO_GOOGLE = "Nano Banana needs a Gemini API key: add Google's in Settings → Providers (from aistudio.google.com/apikey), or set GEMINI_API_KEY in your shell."
/** Codex's sign-in, in Settings → Providers: the user's ChatGPT plan. */
const CODEX = 'openai-codex'

const extOf = (mimeType: string) => ADDED_TYPES[mimeType as AddedType] ?? 'png'

// ── OpenAI ─────────────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * OpenAI's images: with a key (Canvas's setting, else `providerKey`'s: Settings → Providers', else OPENAI_API_KEY from
 * the login shell or the daemon's environment), the Images API; else the ChatGPT plan, signed in with Codex.
 */
export function openaiProvider(keys: Keys, keySetting: string, retry?: RetryOptions): ImageProvider {
  return {
    id: 'openai',
    async auth() {
      const set = await keys.secrets.get(keySetting)
      if (set) return { auth: { key: set } }
      const login = await keys.loginEnv()
      const key = await keys.providerKey('openai')
      if (key) return { auth: { key } }
      const codex = await keys.providerSignIn(CODEX)
      if (codex) return { auth: { codex } }
      if ('error' in login) return { why: `${login.error}, so OPENAI_API_KEY couldn't be looked for there. Add an OpenAI API key in Settings → Providers or Settings → Canvas, Sign in with Codex there, or try again.` }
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

/** The aspect ratio nearest a size: 1024² is 1:1, 1536×1024 3:2, 1024×1536 2:3. */
export function aspectRatioOf({ width, height }: { width: number; height: number }): string {
  const skew = (ratio: string) => {
    const [w, h] = ratio.split(':').map(Number) as [number, number]
    return Math.abs(Math.log(w / h) - Math.log(width / height))
  }
  return ASPECT_RATIOS.reduce((best, r) => skew(r) < skew(best) ? r : best)
}

/**
 * Google's Nano Banana: a Gemini API key (Settings → Providers' Google key, else GEMINI_API_KEY from the login shell or
 * the daemon's environment). Its images come in one quality: a prompt's is not sent.
 */
export function googleProvider(keys: Keys, retry?: RetryOptions): ImageProvider {
  return {
    id: 'google',
    async auth() {
      const login = await keys.loginEnv()
      const key = await keys.providerKey('google')
      if (key) return { auth: { key } }
      if ('error' in login) return { why: `${login.error}, so GEMINI_API_KEY couldn't be looked for there. Add Google's API key in Settings → Providers, or try again.` }
      return { why: NO_GOOGLE }
    },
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
