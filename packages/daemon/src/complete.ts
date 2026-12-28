// One-off completions outside a thread's turn (`superego.complete`, a handoff): a system prompt and a prompt, answered
// as text by a model picked for the job. `quick` work (suggestions, labels, grouping) goes to the Quick model the user
// set, else a light model of the thread's provider (recommended.ts's `LIGHT`), else the thread's own; `thread` work to
// the thread's own model. Cut off by the caller's signal, its owner's (an extension torn down) or a timeout, each said
// as such; a provider's failure is said in its words.
import { randomUUID } from 'node:crypto'
import type { SimpleStreamOptions } from '@earendil-works/pi-ai'
import { clampReasoning, thinkingBudgetForLevel } from '@earendil-works/pi-ai/api/simple-options'
import { clampThinkingLevel, type Models } from '@earendil-works/pi-ai/models'
import { cleanupSessionResources } from '@earendil-works/pi-ai/session-resources'
import type { ModelRef } from '@earendil-works/pi-durable'
import { RpcError } from '@superegotools/protocol'
import { authFailure, providerWords } from './provider-auth.ts'
import { lightOf } from './recommended.ts'

/** Which model a completion runs on: `quick`, a small, fast one; `thread`, the thread's own (or this machine's default). */
export type CompletionTier = 'quick' | 'thread'

/** What `superego.complete` is asked. */
export type CompletionRequest = {
  /** The thread it's for: its model (and provider) is where the pick starts. None: this machine's default model. */
  thread?: string
  /** `quick` unless said. */
  tier?: CompletionTier
  /**
   * `false`: a `quick` completion runs only on the Quick model or a light one, never falling back to the thread's own
   * (or the default): it rejects `no_model` instead. For a nicety not worth an expensive model's time.
   */
  fallback?: boolean
  /** The system prompt: what the model is, and how it answers. */
  system: string
  /** What it's asked, as the user's message. */
  prompt: string
  /** At most this many tokens in its answer: 1000 for `quick`, 4000 for `thread`, unless said. A model that always thinks gets room for that on top. */
  maxTokens?: number
  /** Aborted: the request is cut off, and it rejects `cancelled`. */
  signal?: AbortSignal
  /** How long it may take, in ms, before it rejects `timeout`: 60s for `quick`, 180s for `thread`, unless said. */
  timeout?: number
}

/** What decides which model a completion runs on (`superego.completeModel`). */
export type CompletionModelRequest = Pick<CompletionRequest, 'thread' | 'tier' | 'fallback'>

/** What a completion answered: its text (trimmed), the model that wrote it (`provider/model`), and whether it ran out of tokens. */
export type Completion = { text: string; model: string; truncated: boolean }

/** How a completion's model was picked: the Quick model set, a light model of the provider, or the thread's own. */
export type PickedModel = { ref: ModelRef; by: 'quick' | 'light' | 'thread' }

const MAX_TOKENS: Record<CompletionTier, number> = { quick: 1000, thread: 4000 }
const TIMEOUT: Record<CompletionTier, number> = { quick: 60_000, thread: 180_000 }

/**
 * The model a completion of `tier` runs on. `quick`: the Quick model (`quick`) while its provider offers it, else the
 * first light model `base`'s provider offers, else `base` (unless `fallback` is false). `thread`: `base`, the thread's
 * model (or the default). Undefined with no model at all.
 */
export function pickModel({ tier, quick, base, offered, fallback = true }: {
  tier: CompletionTier; quick?: ModelRef; base?: ModelRef; offered(provider: string): readonly { id: string }[]; fallback?: boolean
}): PickedModel | undefined {
  if (tier === 'quick') {
    if (quick && offered(quick.provider).some((m) => m.id === quick.modelId)) return { ref: quick, by: 'quick' }
    const [light] = base ? lightOf(base.provider, offered(base.provider)) : []
    if (light) return { ref: { provider: base!.provider, modelId: light.id }, by: 'light' }
    if (!fallback) return undefined
  }
  return base && { ref: base, by: 'thread' }
}

/** The most a model that always thinks is given for it, beside a one-off request's answer, however hard its least is. */
const MAX_THINKING = 4096

/**
 * How a one-off request of `model` spends: no thinking, or the least it can do where it always thinks, with room for
 * that (`MAX_THINKING` at most) on top of the answer's `maxTokens`. Said as a budget where pi-ai adds that to the cap
 * itself (an Anthropic API's model without adaptive thinking), so it's never counted twice.
 */
function spending(model: Parameters<Models['completeSimple']>[0], maxTokens: number): Pick<SimpleStreamOptions, 'maxTokens' | 'reasoning' | 'thinkingBudgets'> {
  const reasoning = clampThinkingLevel(model, 'off')
  if (reasoning === 'off') return { maxTokens }
  const room = Math.min(thinkingBudgetForLevel(reasoning), MAX_THINKING)
  const compat = model.compat as { forceAdaptiveThinking?: boolean } | undefined
  if (model.api === 'anthropic-messages' && !compat?.forceAdaptiveThinking) return { maxTokens, reasoning, thinkingBudgets: { [clampReasoning(reasoning)!]: room } }
  return { maxTokens: Math.min(maxTokens + room, model.maxTokens), reasoning }
}

/**
 * Every request made outside a conversation goes through here. It's a session of its own (some providers, OpenCode Go
 * for one, refuse a request that names none), let go once it's answered. `maxTokens` is the answer's (`spending`).
 */
export async function completeOnce(
  models: Pick<Models, 'completeSimple'>, model: Parameters<Models['completeSimple']>[0], context: Parameters<Models['completeSimple']>[1],
  { maxTokens, ...options }: Omit<SimpleStreamOptions, 'sessionId' | 'reasoning'> & { maxTokens: number },
) {
  const sessionId = randomUUID()
  try {
    return await models.completeSimple(model, context, { ...options, ...spending(model, maxTokens), sessionId })
  } finally {
    // The answer stands though its session couldn't be let go.
    try { cleanupSessionResources(sessionId) } catch (error) { console.error(`Letting go of a one-off request's session (${model.provider}/${model.id}):`, error) }
  }
}

/**
 * Ask `ref` once: `request.system` and `request.prompt`, answered as text. Rejects with an `RpcError`: `cancelled`
 * (the request's `signal`, or `owner`'s: the extension asking was torn down), `timeout`, `rejected` (the provider
 * refused its credentials), `model_failed` (anything else it said), `no_model` (no such model here).
 */
export async function runCompletion(
  models: Pick<Models, 'getModel' | 'getProvider' | 'completeSimple'>, ref: ModelRef, request: CompletionRequest, owner?: AbortSignal, replay: 'turn' | 'side' = 'side',
): Promise<Completion> {
  const tier = request.tier ?? 'quick'
  const model = models.getModel(ref.provider, ref.modelId)
  if (!model) throw new RpcError('no_model', `No model ${ref.provider}/${ref.modelId} here`)
  const name = models.getProvider(ref.provider)?.name ?? ref.provider
  const timeout = request.timeout ?? TIMEOUT[tier]
  const timer = AbortSignal.timeout(timeout)
  const signal = AbortSignal.any([timer, ...request.signal ? [request.signal] : [], ...owner ? [owner] : []])
  /** Why it was cut off, if it was: the caller's word first, then the clock's. */
  const stopped = () => request.signal?.aborted || owner?.aborted ? new RpcError('cancelled', 'The completion was cancelled')
    : timer.aborted ? new RpcError('timeout', `${name} gave no answer in ${Math.round(timeout / 1000)}s`)
    : undefined
  const failed = (said: string) => authFailure(said)
    ? new RpcError('rejected', `${name} refused this machine's credentials: ${providerWords(said)}`, { hint: `Sign in to ${name} again in Settings.` })
    : new RpcError('model_failed', `${name}: ${providerWords(said)}`)
  const early = stopped()
  if (early) throw early
  let reply: Awaited<ReturnType<Models['completeSimple']>>
  try {
    reply = await completeOnce(models, model, {
      systemPrompt: request.system, messages: [{ role: 'user', content: request.prompt, timestamp: Date.now() }],
    }, {
      maxTokens: request.maxTokens ?? MAX_TOKENS[tier], signal,
      ...(ref.provider === 'replay' ? { metadata: { replay } } : {}),
    })
  } catch (error) {
    throw stopped() ?? failed(error instanceof Error ? error.message : String(error))
  }
  if (reply.stopReason === 'aborted') throw stopped() ?? new RpcError('cancelled', `${name} stopped without answering`)
  if (reply.stopReason === 'error') throw stopped() ?? failed(reply.errorMessage ?? 'It failed without saying why')
  const text = reply.content.map((block) => block.type === 'text' ? block.text : '').join('').trim()
  if (reply.stopReason === 'length' && !text) throw new RpcError('model_failed', `${name} ran out of tokens before answering`)
  return { text, model: `${ref.provider}/${ref.modelId}`, truncated: reply.stopReason === 'length' }
}
