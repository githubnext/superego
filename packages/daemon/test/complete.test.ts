// One-off completions (complete.ts, `superego.complete`): which model a tier picks, and how a request is cut off and
// fails, each said by its kind; then the API against a real daemon, its echo model and a replayed one.
import { fauxAssistantMessage } from '@earendil-works/pi-ai'
import type { ModelRef } from '@earendil-works/pi-durable'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defineApp, PROTOCOL_VERSION, RpcError, type ThreadInfo } from '@superegotools/protocol'
import { connectSocket, defineDaemonExtension, listen, openDaemon, type DaemonApi } from '../src/index.ts'
import { until } from './until.ts'
import { pickModel, runCompletion, type CompletionRequest } from '../src/complete.ts'

const ref = (value: string): ModelRef => ({ provider: value.split('/')[0]!, modelId: value.split('/').slice(1).join('/') })
/** What each provider offers, as its sign-in would. */
const offering: Record<string, string[]> = {
  anthropic: ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5'],
  openai: ['gpt-6.1-sol', 'gpt-5.4-mini'],
  xai: ['grok-4.7'],
}
const offered = (provider: string) => (offering[provider] ?? []).map((id) => ({ id }))

describe('pickModel', () => {
  it('runs quick work on the Quick model set, while its provider offers it', () => {
    expect(pickModel({ tier: 'quick', quick: ref('openai/gpt-5.4-mini'), base: ref('anthropic/claude-opus-5-5'), offered }))
      .toEqual({ ref: ref('openai/gpt-5.4-mini'), by: 'quick' })
  })

  it("else on a light model of the thread's provider, also when the Quick model set isn't offered (signed out)", () => {
    const light = { ref: ref('anthropic/claude-haiku-5-5'), by: 'light' }
    expect(pickModel({ tier: 'quick', base: ref('anthropic/claude-opus-5-5'), offered })).toEqual(light)
    expect(pickModel({ tier: 'quick', quick: ref('google/gemini-flash-latest'), base: ref('anthropic/claude-opus-5-5'), offered })).toEqual(light)
    expect(pickModel({ tier: 'quick', quick: ref('openai/gpt-gone'), base: ref('openai/gpt-6.1-sol'), offered })).toEqual({ ref: ref('openai/gpt-5.4-mini'), by: 'light' })
  })

  it("else on the thread's own, for a provider with no light model", () => {
    expect(pickModel({ tier: 'quick', base: ref('xai/grok-4.7'), offered })).toEqual({ ref: ref('xai/grok-4.7'), by: 'thread' })
    // A light model it lists but doesn't offer with this sign-in isn't picked.
    expect(pickModel({ tier: 'quick', base: ref('anthropic/claude-opus-5-5'), offered: () => [{ id: 'claude-opus-5-5' }] }))
      .toEqual({ ref: ref('anthropic/claude-opus-5-5'), by: 'thread' })
    // Asked not to fall back: none.
    expect(pickModel({ tier: 'quick', base: ref('xai/grok-4.7'), offered, fallback: false })).toBeUndefined()
    expect(pickModel({ tier: 'quick', base: ref('anthropic/claude-opus-5-5'), offered, fallback: false })).toEqual({ ref: ref('anthropic/claude-haiku-5-5'), by: 'light' })
  })

  it("runs thread work on the thread's own, whatever the Quick model; falls back to Quick when base is absent; and finds none with no model at all", () => {
    expect(pickModel({ tier: 'thread', quick: ref('openai/gpt-5.4-mini'), base: ref('anthropic/claude-opus-5-5'), offered }))
      .toEqual({ ref: ref('anthropic/claude-opus-5-5'), by: 'thread' })
    expect(pickModel({ tier: 'thread', quick: ref('openai/gpt-5.4-mini'), offered }))
      .toEqual({ ref: ref('openai/gpt-5.4-mini'), by: 'quick' })
    expect(pickModel({ tier: 'thread', quick: ref('openai/gpt-gone'), offered })).toBeUndefined()
    expect(pickModel({ tier: 'thread', offered })).toBeUndefined()
    expect(pickModel({ tier: 'quick', offered })).toBeUndefined()
    expect(pickModel({ tier: 'quick', quick: ref('openai/gpt-5.4-mini'), offered })).toEqual({ ref: ref('openai/gpt-5.4-mini'), by: 'quick' })
  })
})

describe('runCompletion', () => {
  type Answer = ReturnType<typeof fauxAssistantMessage>
  /** Models answering with `answer`, given the signal the request was sent with. */
  const modelsAnswering = (answer: (signal: AbortSignal) => Answer | Promise<Answer>) => {
    const sent: { systemPrompt?: string; prompt: unknown; maxTokens?: number; signal?: AbortSignal }[] = []
    const models = {
      getModel: (provider: string, id: string) => provider === 'acme' ? { id, provider, name: id, api: 'faux' } : undefined,
      getProvider: (provider: string) => provider === 'acme' ? { id: provider, name: 'Acme' } : undefined,
      completeSimple: vi.fn(async (_model: unknown, context: { systemPrompt?: string; messages: { content: unknown }[] }, options: { maxTokens?: number; signal: AbortSignal }) => {
        sent.push({ ...(context.systemPrompt ? { systemPrompt: context.systemPrompt } : {}), prompt: context.messages[0]!.content, maxTokens: options.maxTokens, signal: options.signal })
        return answer(options.signal)
      }),
    }
    return { models: models as unknown as Parameters<typeof runCompletion>[0], sent, completeSimple: models.completeSimple }
  }
  const asked: CompletionRequest = { system: 'Be brief.', prompt: 'Group these changes.' }
  /** Answers once the request's signal aborts, as a provider does: stopped, without an answer. */
  const untilAborted = (signal: AbortSignal) => new Promise<Answer>((resolve) => signal.addEventListener('abort', () => resolve(fauxAssistantMessage('', { stopReason: 'aborted' }))))
  const kindOf = (promise: Promise<unknown>) => promise.then(() => 'answered', (error: unknown) => error instanceof RpcError ? error.kind : `not an RpcError: ${String(error)}`)

  it("answers the model's text, trimmed, with which model wrote it and whether it ran out of tokens", async () => {
    const { models, sent } = modelsAnswering(() => fauxAssistantMessage('  Two groups.\n'))
    expect(await runCompletion(models, ref('acme/small'), asked)).toEqual({ text: 'Two groups.', model: 'acme/small', truncated: false })
    expect(sent).toMatchObject([{ systemPrompt: 'Be brief.', prompt: 'Group these changes.', maxTokens: 1000 }])
    const cut = modelsAnswering(() => fauxAssistantMessage('Two gr', { stopReason: 'length' }))
    expect(await runCompletion(cut.models, ref('acme/small'), { ...asked, tier: 'thread', maxTokens: 5 })).toMatchObject({ truncated: true })
    expect(cut.sent[0]!.maxTokens).toBe(5)
  })

  it('is cut off by its signal, saying cancelled, and the request with it', async () => {
    const { models, sent } = modelsAnswering(untilAborted)
    const stop = new AbortController()
    const asking = kindOf(runCompletion(models, ref('acme/small'), { ...asked, signal: stop.signal }))
    await vi.waitFor(() => expect(sent).toHaveLength(1))
    stop.abort()
    expect(await asking).toBe('cancelled')
    expect(sent[0]!.signal!.aborted).toBe(true)
  })

  it("is cut off by its owner's teardown too, and isn't sent once either is aborted already", async () => {
    const owner = new AbortController()
    const { models, sent } = modelsAnswering(untilAborted)
    const asking = kindOf(runCompletion(models, ref('acme/small'), asked, owner.signal))
    await vi.waitFor(() => expect(sent).toHaveLength(1))
    owner.abort()
    expect(await asking).toBe('cancelled')
    const never = modelsAnswering(untilAborted)
    expect(await kindOf(runCompletion(never.models, ref('acme/small'), { ...asked, signal: AbortSignal.abort() }))).toBe('cancelled')
    expect(never.completeSimple).not.toHaveBeenCalled()
  })

  it('times out, saying so, also when the provider throws as it stops', async () => {
    const { models } = modelsAnswering(untilAborted)
    await expect(runCompletion(models, ref('acme/small'), { ...asked, timeout: 20 })).rejects.toMatchObject({ kind: 'timeout', message: 'Acme gave no answer in 0s' })
    const throwing = modelsAnswering((signal) => new Promise((_, reject) => signal.addEventListener('abort', () => reject(new Error('Request was aborted')))))
    expect(await kindOf(runCompletion(throwing.models, ref('acme/small'), { ...asked, timeout: 20 }))).toBe('timeout')
  })

  it("says a provider's failure in its words, a refused key as rejected, and a model that isn't here", async () => {
    const failing = modelsAnswering(() => fauxAssistantMessage('', { stopReason: 'error', errorMessage: '529 {"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}' }))
    await expect(runCompletion(failing.models, ref('acme/small'), asked)).rejects.toMatchObject({ kind: 'model_failed', message: expect.stringMatching(/^Acme: .*Overloaded/) })
    const refused = modelsAnswering(() => fauxAssistantMessage('', { stopReason: 'error', errorMessage: '401 {"type":"error","error":{"type":"authentication_error","message":"invalid x-api-key"}}' }))
    await expect(runCompletion(refused.models, ref('acme/small'), asked)).rejects.toMatchObject({ kind: 'rejected' })
    const thrown = modelsAnswering(() => { throw new Error('socket hang up') })
    await expect(runCompletion(thrown.models, ref('acme/small'), asked)).rejects.toMatchObject({ kind: 'model_failed', message: 'Acme: socket hang up' })
    await expect(runCompletion(failing.models, ref('nobody/x'), asked)).rejects.toMatchObject({ kind: 'no_model' })
  })
})

describe('superego.complete', () => {
  const SUPEREGO = defineApp({ name: 'superego', id: 'superego' })
  let dir: string
  let close: (() => Promise<void>) | undefined
  beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), 'superego-complete-')) })
  afterEach(async () => {
    await close?.()
    close = undefined
    delete process.env.SUPEREGO_MODEL
    delete process.env.SUPEREGO_REPLAY_SPEED
    await rm(dir, { recursive: true, force: true })
  })
  /** A daemon on `model` (`SUPEREGO_MODEL`), with an extension that hands over its API, for the test to ask through. */
  async function open(model: string) {
    process.env.SUPEREGO_MODEL = model
    process.env.SUPEREGO_REPLAY_SPEED = '0'
    let api: DaemonApi | undefined
    const daemon = await openDaemon({ app: SUPEREGO, dataDir: join(dir, 'home'), defaultCwd: dir, extensions: [defineDaemonExtension({ name: 'asker', setup(superego) { api = superego } })] })
    const server = await listen(daemon, join(dir, 'home', 'superego.sock'))
    const { peer, socket } = await connectSocket(join(dir, 'home', 'superego.sock'))
    await peer.call('hello', { client: 'test', version: PROTOCOL_VERSION })
    close = async () => { socket.destroy(); server.close(); await daemon.close() }
    return { api: api!, daemon, thread: await peer.call<ThreadInfo>('thread.start', { cwd: dir }) }
  }

  it("asks the thread's model when nothing lighter is set, and the Quick model once it is", async () => {
    const { api, daemon, thread } = await open('faux')
    const own = await api.complete({ thread: thread.id, system: 'Echo.', prompt: 'Group these' })
    expect(own).toMatchObject({ text: 'echo: Group these', model: expect.stringMatching(/^faux\//), truncated: false })
    // No thread: the machine's default.
    expect(await api.complete({ tier: 'thread', system: 'Echo.', prompt: 'Hi' })).toMatchObject({ text: 'echo: Hi', model: own.model })

    await daemon.settings.set('agent.quick', own.model)
    expect(await api.complete({ thread: thread.id, system: 'Echo.', prompt: 'Again' })).toMatchObject({ text: 'echo: Again', model: own.model })
    await expect(api.complete({ thread: 'nope', system: 'x', prompt: 'y' })).rejects.toMatchObject({ kind: 'not_found' })
  })

  it('refuses a replayed model, which would take the answer its script has for a turn', async () => {
    const turns = join(dir, 'turns.jsonl')
    await writeFile(turns, '')
    const { api, thread } = await open(`replay:${turns}`)
    await expect(api.complete({ thread: thread.id, system: 'x', prompt: 'y' })).rejects.toMatchObject({ kind: 'scripted' })
    await expect(api.complete({ tier: 'thread', system: 'x', prompt: 'y' })).rejects.toMatchObject({ kind: 'scripted' })
  })

  it("answers a side call from a replay's side turn for its prompt, and only that", async () => {
    const turns = join(dir, 'turns.jsonl')
    const line = (thread: string, text: string, side?: true) => JSON.stringify({ at: 0, provider: 'x', model: 'x', thread, ...(side ? { side } : {}), message: { role: 'assistant', content: [{ type: 'text', text }], stopReason: 'stop' } })
    await writeFile(turns, [line('Request: a poster', 'Three directions', true), line('Request: a poster', 'A turn')].join('\n') + '\n')
    const { api, thread } = await open(`replay:${turns}`)
    await api.threads.send(thread.id, 'Request: a poster')
    await until(async () => (await api.threads.entries(thread.id, 10)).some((entry) => entry.kind === 'pi.assistant'))
    expect((await api.threads.entries(thread.id, 10)).find((entry) => entry.kind === 'pi.assistant')).toMatchObject({ model: [{ content: [{ text: 'A turn' }] }] })
    expect(await api.complete({ thread: thread.id, system: 'x', prompt: 'Request: a poster\nCount: 3' })).toMatchObject({ text: 'Three directions' })
    // Taken: none left for it.
    await expect(api.complete({ thread: thread.id, system: 'x', prompt: 'Request: a poster\nCount: 3' })).rejects.toMatchObject({ kind: 'scripted' })
    await expect(api.complete({ thread: thread.id, system: 'x', prompt: 'Something else' })).rejects.toMatchObject({ kind: 'scripted' })
  })
})
