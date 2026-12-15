// In-thread model and thinking switching (`thread.setModel`): within the same agent kind for Superego and external
// agent threads, persisted per thread, applied on the next turn, with daemon-side validation.
import { mkdirSync, writeFileSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { AssistantEntry, defineTask, LiveDoc } from '@earendil-works/pi-durable'
import { defineApp, PROTOCOL_VERSION, type Hello, type ModelCatalog, type ThreadInfo } from '@superegotools/protocol'
import { connectSocket, defineDaemonExtension, listen, openDaemon } from '../src/index.ts'
import { until } from './until.ts'

const APP = defineApp({ id: 'superego', name: 'Superego' })

const assistantMsg = (text: string, provider: string, model: string) => ({
  role: 'assistant',
  content: [{ type: 'text', text }],
  api: provider,
  provider,
  model,
  usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
  stopReason: 'stop',
  timestamp: Date.now(),
})

let dir: string
const savedEnv: Record<string, string | undefined> = {}

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'superego-thread-model-'))
  savedEnv.SUPEREGO_MODEL = process.env.SUPEREGO_MODEL
  savedEnv.SUPEREGO_REPLAY_SPEED = process.env.SUPEREGO_REPLAY_SPEED
})

afterEach(async () => {
  for (const [k, v] of Object.entries(savedEnv)) {
    if (v === undefined) delete process.env[k]
    else process.env[k] = v
  }
  await rm(dir, { recursive: true, force: true })
})

describe('thread.setModel', () => {
  it('switches model per thread for native Superego threads without changing machine defaults, and rejects invalid/cross-kind/busy/archived/owned requests', async () => {
    const recording = join(dir, 'reply.jsonl')
    writeFileSync(recording, JSON.stringify({ at: 0, provider: 'replay', model: 'replay', message: { role: 'assistant', content: [{ type: 'text', text: 'replayed' }], stopReason: 'stop' } }) + '\n')
    process.env.SUPEREGO_MODEL = 'faux'
    process.env.SUPEREGO_REPLAY = recording
    process.env.SUPEREGO_REPLAY_SPEED = '1000'

    let ownedId = ''
    const hiddenOwner = defineDaemonExtension({
      name: 'home-owner', title: 'Home Owner',
      setup(superego) {
        superego.action({
          id: 'home-owner.make', title: 'Make hidden thread', runs: 'machine', expose: ['cli'],
          params: { type: 'object', properties: {} },
          async run() {
            const made = await superego.threads.start({ cwd: dir, hidden: true })
            ownedId = made.id
            return { id: made.id }
          },
        })
      },
    })
    const extAgent = defineDaemonExtension({
      name: 'claude-agent',
      title: 'Claude Agent',
      setup(superego) {
        const task = defineTask({
          name: 'claude-agent.turn', version: 1, initial: () => ({ phase: 'run' as const }),
          phases: {
            run: async (_t, runtime, context) => {
              await runtime.commit(async (tx) => {
                const a = await tx.appendEntry(AssistantEntry, runtime.conversationId, { model: [assistantMsg('ok', 'claude-agent', 'opus')] as never })
                return { status: 'terminal', outcome: { status: 'completed', result: { entryId: a.id } } }
              }, context)
            },
          },
          abort: async (_t, runtime, context) => { await runtime.commit(async () => ({ status: 'terminal', outcome: { status: 'aborted' } }), context) },
        })
        superego.agentKind({
          name: 'claude-agent',
          menu: () => ({
            title: 'Claude Agent',
            models: [{ value: 'opus', label: 'Opus', thinking: ['low', 'medium', 'high'] }],
          }),
          profile: {
            name: 'claude',
            async make() {
              const pdir = join(dir, 'profiles', 'claude')
              mkdirSync(pdir, { recursive: true })
              writeFileSync(join(pdir, 'profile.ts'), `export default { agent: 'claude-agent' }\n`)
            },
          },
          runner: task,
        })
      },
    })

    const daemon = await openDaemon({ app: APP, dataDir: dir, defaultCwd: dir, agentsDir: join(dir, 'agents'), extensions: [hiddenOwner, extAgent] })
    const server = await listen(daemon, join(dir, 'superego.sock'))
    const { peer, socket } = await connectSocket(join(dir, 'superego.sock'))
    try {
      const hello = await peer.call<Hello>('hello', { client: 'test', version: PROTOCOL_VERSION })
      expect(hello.features).toContain('thread-model')

      const catalog = await peer.call<ModelCatalog>('agent.models', {})
      expect(catalog.models.map((m) => m.value)).toEqual(expect.arrayContaining(['faux/faux-1', 'replay/replay']))
      expect(catalog.default.model).toBe('faux/faux-1')

      // Two native threads: switching one must not alter machine default or the other thread.
      const t1 = await peer.call<ThreadInfo>('thread.start', { cwd: dir, prompt: 'first' })
      const t2 = await peer.call<ThreadInfo>('thread.start', { cwd: dir, prompt: 'second' })
      await until(async () => (await peer.call<ThreadInfo[]>('thread.list', {})).every((t) => t.status.state === 'done'))
      expect(t1.modelFrom).toBe('machine')

      // Switch t1 to replay/replay.
      const updated = await peer.call<ThreadInfo>('thread.setModel', { thread: t1.id, model: 'replay/replay' })
      expect(updated).toMatchObject({
        id: t1.id,
        model: 'replay',
        provider: 'replay',
        chosen: { model: 'replay/replay' },
        modelFrom: 'thread',
      })
      expect(updated.agent).toBeUndefined()

      // Machine default and t2 remain unchanged.
      expect((await peer.call<ModelCatalog>('agent.models', {})).default.model).toBe('faux/faux-1')
      const listed = await peer.call<ThreadInfo[]>('thread.list', {})
      expect(listed.find((t) => t.id === t2.id)).toMatchObject({ model: 'faux-1', provider: 'faux', modelFrom: 'machine' })

      // Next turn on t1 actually runs on replay/replay.
      await peer.call('thread.send', { thread: t1.id, text: 'after switch' })
      await until(async () => (await peer.call<{ text: string | null }>('thread.lastAnswer', { thread: t1.id })).text === 'replayed')

      // Resetting model to null restores inherited machine default.
      const reset = await peer.call<ThreadInfo>('thread.setModel', { thread: t1.id, model: null })
      expect(reset).toMatchObject({ model: 'faux-1', provider: 'faux', modelFrom: 'machine' })
      expect(reset.chosen).toBeUndefined()

      // Invalid requests rejected daemon-side.
      await expect(peer.call('thread.setModel', { thread: t1.id })).rejects.toMatchObject({ kind: 'invalid' })
      await expect(peer.call('thread.setModel', { thread: t1.id, model: '   ' })).rejects.toMatchObject({ kind: 'invalid' })
      await expect(peer.call('thread.setModel', { thread: t1.id, model: 'claude-agent/opus' })).rejects.toMatchObject({
        kind: 'invalid',
        message: expect.stringMatching(/not Claude Agent/),
      })
      await expect(peer.call('thread.setModel', { thread: t1.id, model: 'openai/not-signed-in' })).rejects.toMatchObject({ kind: 'invalid' })
      await expect(peer.call('thread.setModel', { thread: t1.id, thinking: 'high' })).rejects.toMatchObject({
        kind: 'invalid',
        message: expect.stringMatching(/doesn't support thinking levels/),
      })

      // Archived thread rejected.
      await peer.call('thread.archive', { thread: t2.id })
      await expect(peer.call('thread.setModel', { thread: t2.id, model: 'replay/replay' })).rejects.toMatchObject({ kind: 'archived' })

      // Extension-owned hidden thread rejected.
      await peer.call('home-owner.make', {})
      await expect(peer.call('thread.setModel', { thread: ownedId, model: 'replay/replay' })).rejects.toMatchObject({ kind: 'invalid' })
    } finally {
      delete process.env.SUPEREGO_REPLAY
      socket.destroy()
      server.close()
      await daemon.close()
    }
  })

  it('switches model and effort within same external agent kind, delivers new values to next turn, handles busy/unavailable/stale catalogs, and rejects cross-kind', async () => {
    process.env.SUPEREGO_MODEL = 'faux'
    const ranOptions: Array<{ thread: string; model?: string; thinking?: string }> = []
    let holdTurn = false
    let releaseTurn: () => void = () => {}
    let agyUnavailable: string | undefined
    let agyModels = [
      { value: 'gemini-2.5-pro', label: 'Gemini 2.5 Pro', thinking: ['low', 'medium', 'high', 'xhigh'] },
      { value: 'gemini-2.5-flash', label: 'Gemini 2.5 Flash', thinking: ['low', 'medium', 'high'] },
      { value: 'gemini-lite', label: 'Gemini Lite', thinking: [] as string[] },
    ]

    const makeExternal = (kind: string, title: string, profileName: string, getMenu: () => { models: { value: string; label: string; thinking: string[] }[]; unavailable?: string }) =>
      defineDaemonExtension({
        name: kind,
        title,
        setup(superego) {
          const chosen = new Map<string, { model?: string; thinking?: string }>()
          superego.agentParts((thread) => {
            const own = thread.model?.startsWith(`${kind}/`) ? thread.model.slice(kind.length + 1) : undefined
            chosen.set(thread.id, { ...(own ? { model: own } : {}), ...(own && thread.thinking ? { thinking: thread.thinking } : {}) })
          })
          const task = defineTask({
            name: `${kind}.turn`, version: 1, initial: () => ({ phase: 'run' as const }),
            phases: {
              run: async (_t, runtime, context) => {
                const tid = superego.threads.of(runtime.conversationId)!
                const opts = chosen.get(tid) ?? {}
                ranOptions.push({ thread: tid, ...opts })
                if (holdTurn) {
                  await runtime.commit(async (tx) => {
                    (await tx.doc(LiveDoc, runtime.conversationId)).generation = { attempt: 1, message: assistantMsg('working…', kind, opts.model ?? 'default') as never }
                    return undefined
                  }, context, { persistence: { kind: 'deferred' } })
                  await new Promise<void>((resolve) => {
                    releaseTurn = resolve
                    runtime.signal.addEventListener('abort', () => resolve())
                  })
                  runtime.signal.throwIfAborted()
                }
                await runtime.commit(async (tx) => {
                  const live = await tx.doc(LiveDoc, runtime.conversationId)
                  delete live.generation
                  const a = await tx.appendEntry(AssistantEntry, runtime.conversationId, {
                    model: [assistantMsg(`ran:${opts.model ?? 'default'}:${opts.thinking ?? 'none'}`, kind, opts.model ?? 'default')] as never,
                  })
                  return { status: 'terminal', outcome: { status: 'completed', result: { entryId: a.id } } }
                }, context)
              },
            },
            abort: async (_t, runtime, context) => { await runtime.commit(async () => ({ status: 'terminal', outcome: { status: 'aborted' } }), context) },
          })
          superego.agentKind({
            name: kind,
            menu: () => ({ title, description: `Runs ${title}`, ...getMenu() }),
            profile: {
              name: profileName,
              async make() {
                const pdir = join(dir, 'profiles', profileName)
                mkdirSync(pdir, { recursive: true })
                writeFileSync(join(pdir, 'profile.ts'), `export default { agent: '${kind}' }\n`)
              },
            },
            describe(thread) {
              const own = thread.model?.startsWith(`${kind}/`) ? thread.model.slice(kind.length + 1) : undefined
              const found = own ? getMenu().models.find((m) => m.value === own) : undefined
              return {
                model: found?.label ?? own ?? `${title} default`,
                provider: kind === 'claude-agent' ? 'anthropic' : 'google',
                ...(own && thread.thinking ? { thinking: thread.thinking } : {}),
                about: `runs ${title}`,
              }
            },
            runner: task,
          })
        },
      })

    const claudeExt = makeExternal('claude-agent', 'Claude Agent', 'claude', () => ({
      models: [
        { value: 'opus', label: 'Opus', thinking: ['low', 'medium', 'high', 'xhigh', 'max'] },
        { value: 'sonnet', label: 'Sonnet', thinking: ['low', 'medium', 'high', 'max'] },
        { value: 'haiku', label: 'Haiku', thinking: [] },
      ],
    }))
    const agyExt = makeExternal('antigravity-agent', 'Antigravity', 'antigravity', () => ({
      models: agyModels,
      ...(agyUnavailable ? { unavailable: agyUnavailable } : {}),
    }))

    const daemon = await openDaemon({ app: APP, dataDir: dir, defaultCwd: dir, agentsDir: join(dir, 'agents'), extensions: [claudeExt, agyExt] })
    const server = await listen(daemon, join(dir, 'superego.sock'))
    const { peer, socket } = await connectSocket(join(dir, 'superego.sock'))
    try {
      await peer.call('hello', { client: 'test', version: PROTOCOL_VERSION })
      await peer.call('agent.models', {})

      // Start an Antigravity thread on Gemini 2.5 Pro with xhigh thinking.
      const thread = await peer.call<ThreadInfo>('thread.start', {
        cwd: dir, model: 'antigravity-agent/gemini-2.5-pro', thinking: 'xhigh', prompt: 'turn 1',
      })
      await until(async () => (await peer.call<{ text: string | null }>('thread.lastAnswer', { thread: thread.id })).text === 'ran:gemini-2.5-pro:xhigh')
      expect(ranOptions.at(-1)).toEqual({ thread: thread.id, model: 'gemini-2.5-pro', thinking: 'xhigh' })

      // Switch to Gemini 2.5 Flash (which supports up to 'high'): thinking clamps to 'high', display updates immediately.
      const switched = await peer.call<ThreadInfo>('thread.setModel', { thread: thread.id, model: 'antigravity-agent/gemini-2.5-flash' })
      expect(switched).toMatchObject({
        model: 'Gemini 2.5 Flash',
        provider: 'google',
        thinking: 'high',
        chosen: { model: 'antigravity-agent/gemini-2.5-flash', thinking: 'high' },
        modelFrom: 'thread',
        agent: { kind: 'antigravity-agent', title: 'Antigravity' },
      })

      // Change effort to 'low' and verify next turn receives it.
      const lowered = await peer.call<ThreadInfo>('thread.setModel', { thread: thread.id, thinking: 'low' })
      expect(lowered).toMatchObject({ model: 'Gemini 2.5 Flash', thinking: 'low', chosen: { model: 'antigravity-agent/gemini-2.5-flash', thinking: 'low' } })
      await peer.call('thread.send', { thread: thread.id, text: 'turn 2' })
      await until(async () => (await peer.call<{ text: string | null }>('thread.lastAnswer', { thread: thread.id })).text === 'ran:gemini-2.5-flash:low')

      // Switch to a model with no thinking levels: thinking is cleared and unsupported thinking is rejected.
      const lite = await peer.call<ThreadInfo>('thread.setModel', { thread: thread.id, model: 'antigravity-agent/gemini-lite' })
      expect(lite.model).toBe('Gemini Lite')
      expect(lite.thinking).toBeUndefined()
      expect(lite.chosen).toEqual({ model: 'antigravity-agent/gemini-lite' })
      await expect(peer.call('thread.setModel', { thread: thread.id, thinking: 'medium' })).rejects.toMatchObject({
        kind: 'invalid',
        message: expect.stringMatching(/doesn't support thinking levels/),
      })

      // Cross-kind switching (Claude Agent or native paid provider) is strictly rejected.
      await expect(peer.call('thread.setModel', { thread: thread.id, model: 'claude-agent/opus' })).rejects.toMatchObject({
        kind: 'invalid',
        message: expect.stringMatching(/Antigravity, not Claude Agent/),
      })
      await expect(peer.call('thread.setModel', { thread: thread.id, model: 'faux/faux-1' })).rejects.toMatchObject({
        kind: 'invalid',
        message: expect.stringMatching(/Antigravity, not Superego's own agent/),
      })

      // Stale catalog: removed model or signed-out kind is rejected daemon-side.
      agyModels = agyModels.filter((m) => m.value !== 'gemini-2.5-pro')
      await expect(peer.call('thread.setModel', { thread: thread.id, model: 'antigravity-agent/gemini-2.5-pro' })).rejects.toMatchObject({ kind: 'invalid' })
      agyUnavailable = 'Antigravity is signed out'
      await expect(peer.call('thread.setModel', { thread: thread.id, model: 'antigravity-agent/gemini-2.5-flash' })).rejects.toMatchObject({
        kind: 'model_unavailable',
        message: 'Antigravity is signed out',
      })
      agyUnavailable = undefined

      // Busy thread rejects setModel until turn finishes.
      holdTurn = true
      await peer.call('thread.send', { thread: thread.id, text: 'slow turn' })
      await until(async () => (await peer.call<ThreadInfo[]>('thread.list', {})).find((t) => t.id === thread.id)?.status.state === 'working')
      await expect(peer.call('thread.setModel', { thread: thread.id, model: 'antigravity-agent/gemini-2.5-flash' })).rejects.toMatchObject({ kind: 'busy' })
      holdTurn = false
      releaseTurn()
      await until(async () => (await peer.call<ThreadInfo[]>('thread.list', {})).find((t) => t.id === thread.id)?.status.state === 'done')

      // Reset to default clears model + thinking and rejects setting thinking alone without a chosen external model.
      const cleared = await peer.call<ThreadInfo>('thread.setModel', { thread: thread.id, model: null })
      expect(cleared.chosen).toBeUndefined()
      expect(cleared.modelFrom).toBe('machine')
      await expect(peer.call('thread.setModel', { thread: thread.id, thinking: 'high' })).rejects.toMatchObject({
        kind: 'invalid',
        message: expect.stringMatching(/Pick a Antigravity model before setting thinking/),
      })

      // Machine default was never touched.
      expect((await peer.call<ModelCatalog>('agent.models', {})).default.model).toBe('faux/faux-1')
    } finally {
      socket.destroy()
      server.close()
      await daemon.close()
    }
  })
})
