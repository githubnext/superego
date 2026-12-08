// Mutually-aware prompt fan-out for multi-image generation, plus bounded-concurrency and 429 retry helpers.
import type { Completion, CompletionRequest } from '@superego/daemon'
import { RpcError } from '@superego/protocol'

export type Variant = { label: string; prompt: string }

export type DiversifyRequest = {
  prompt: string
  n: number
  hasInputs: boolean
  thread?: string
}

export type Diversifier = (request: DiversifyRequest, signal: AbortSignal) => Promise<Variant[]>

const DIVERSIFY_SYSTEM = [
  'You write image-generation prompts for a visual design canvas.',
  'Given the user\'s request (and whether it builds on reference image(s)), produce N genuinely distinct visual directions that are aware of each other so they explore different territory rather than near-duplicates.',
  'Deliberately vary composition, palette, lighting, style, framing, or mood across the directions while staying faithful to the core request.',
  'Return ONLY a JSON array of exactly N objects, each with:',
  '- "label": a short 2–4 word title naming that direction',
  '- "prompt": a complete, self-contained image-generation prompt',
  'No prose before or after the JSON array.',
].join('\n')

/** Strip optional markdown code fences and parse an array of exactly `n` valid `{ label, prompt }` variants. */
export function parseVariants(text: string, n: number): Variant[] | undefined {
  let cleaned = text.trim()
  const fenced = /^```(?:json)?\s*\n?([\s\S]*?)\n?```$/i.exec(cleaned)
  if (fenced) cleaned = fenced[1]!.trim()
  let parsed: unknown
  try {
    parsed = JSON.parse(cleaned)
  } catch {
    // Model output wasn't valid JSON: caller falls back to the original prompt.
    return undefined
  }
  if (!Array.isArray(parsed) || parsed.length !== n) return undefined
  const out: Variant[] = []
  for (const item of parsed) {
    if (!item || typeof item !== 'object') return undefined
    const rawPrompt = (item as { prompt?: unknown }).prompt
    const rawLabel = (item as { label?: unknown }).label
    if (typeof rawPrompt !== 'string' || !rawPrompt.trim()) return undefined
    const label = typeof rawLabel === 'string' ? rawLabel.trim().slice(0, 80) : ''
    out.push({ label, prompt: rawPrompt.trim() })
  }
  return out
}

const fallbackVariants = (prompt: string, n: number): Variant[] =>
  Array.from({ length: n }, () => ({ label: '', prompt }))

/**
 * Ask the quick model for `n` mutually-aware, distinct visual directions.
 * Always resolves to `n` variants: falls back to `n` copies of the original prompt if no quick model is configured,
 * the model is a test script, or the completion fails/returns unparseable output.
 */
export async function diversifyPrompt(
  complete: (request: CompletionRequest) => Promise<Completion>,
  request: DiversifyRequest,
  signal: AbortSignal,
): Promise<Variant[]> {
  if (request.n <= 1) return [{ label: '', prompt: request.prompt }]
  const userPrompt = [
    `Request: ${request.prompt}`,
    `Count: ${request.n}`,
    request.hasInputs ? 'Builds on: reference image(s) already provided to the image generator.' : 'Builds on: no reference images (generating from scratch).',
  ].join('\n')
  try {
    const reply = await complete({
      ...(request.thread ? { thread: request.thread } : {}),
      tier: 'quick',
      system: DIVERSIFY_SYSTEM,
      prompt: userPrompt,
      maxTokens: 900,
      timeout: 20_000,
      signal,
    })
    const parsed = parseVariants(reply.text, request.n)
    if (parsed) return parsed
    console.warn(`canvas: quick model returned unparseable variants for ${request.n} images; falling back to original prompt.`)
    return fallbackVariants(request.prompt, request.n)
  } catch (error) {
    // Expected when no quick model is configured, the daemon is shutting down, or a test uses a scripted model.
    if (signal.aborted || (error instanceof RpcError && ['cancelled', 'no_model', 'scripted'].includes(error.kind))) {
      return fallbackVariants(request.prompt, request.n)
    }
    console.error(`canvas: prompt fan-out failed, falling back to original prompt:`, error)
    return fallbackVariants(request.prompt, request.n)
  }
}

/** Run `worker` over `items` with at most `limit` in flight at once. */
export async function runWithConcurrency<T, R>(items: readonly T[], limit: number, worker: (item: T, index: number) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length)
  let next = 0
  const cap = Math.max(1, Math.min(limit, items.length))
  await Promise.all(Array.from({ length: cap }, async () => {
    while (next < items.length) {
      const i = next++
      results[i] = await worker(items[i]!, i)
    }
  }))
  return results
}

const DEFAULT_RETRY_DELAYS = [1500, 4000]
const MAX_RETRY_AFTER_MS = 15_000

/** Parse an HTTP Retry-After header (seconds or HTTP date) into milliseconds, capped at `MAX_RETRY_AFTER_MS`. */
export function parseRetryAfter(header: string | null): number | undefined {
  if (!header) return undefined
  const trimmed = header.trim()
  if (!trimmed) return undefined
  const seconds = Number(trimmed)
  if (Number.isFinite(seconds) && seconds >= 0) return Math.min(Math.round(seconds * 1000), MAX_RETRY_AFTER_MS)
  const date = Date.parse(trimmed)
  if (!Number.isNaN(date)) return Math.min(Math.max(0, date - Date.now()), MAX_RETRY_AFTER_MS)
  return undefined
}

/** Sleep for `ms` milliseconds, rejecting immediately if `signal` aborts. */
export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.reject(signal.reason ?? new DOMException('Aborted', 'AbortError'))
  if (ms <= 0) return Promise.resolve()
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer)
      reject(signal!.reason ?? new DOMException('Aborted', 'AbortError'))
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

export type RetryOptions = {
  delays?: readonly number[]
  wait?: (ms: number, signal: AbortSignal) => Promise<void>
}

/**
 * Call `attempt()` and retry on HTTP 429 responses up to `delays.length` times, respecting `Retry-After` (capped at
 * 15s) and `signal`. Never retries 400/401/403/5xx or network errors.
 */
export async function fetchWith429Retry(
  attempt: () => Promise<Response>,
  signal: AbortSignal,
  { delays = DEFAULT_RETRY_DELAYS, wait = sleep }: RetryOptions = {},
): Promise<Response> {
  for (let i = 0; ; i++) {
    const res = await attempt()
    if (res.status !== 429 || i >= delays.length) return res
    // Drain/cancel the 429 body so the underlying connection can be reused.
    await res.body?.cancel().catch(() => { /* body already closed or unreadable */ })
    const retryAfter = parseRetryAfter(res.headers.get('retry-after'))
    const delay = retryAfter ?? delays[i]!
    await wait(delay, signal)
  }
}
