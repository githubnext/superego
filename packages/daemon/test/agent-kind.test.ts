// Another kind of agent: an extension's task runs a thread's turns in place of a model (`agentKind`, on pi-durable's
// agent `runner`, patches/@earendil-works__pi-durable@1.10.0.patch). pi-durable keeps the run: streaming, entries, the
// answer, and Stop; the daemon picks the kind from the thread's profile, for its whole life.
import { mkdirSync, writeFileSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { createModels } from '@earendil-works/pi-ai'
import { BACKGROUND_CONTEXT as ctx } from '@earendil-works/chord/context'
import { AssistantEntry, createRegistry, defineExtension, defineTask, Harness, InboxDoc, LiveDoc, MemoryStorage, placeSteers, ToolResultEntry, type ConversationId, type EntryId, type PlacedSteer } from '@earendil-works/pi-durable'
import { defineApp, PROTOCOL_VERSION, summarizeAgentCapabilities, type AgentCapability, type Hello, type ModelCatalog, type SettingsSnapshot, type SetupProbe, type ThreadInfo } from '@superegotools/protocol'
import { connectSocket, defineDaemonExtension, listen, openDaemon } from '../src/index.ts'
import { until } from './until.ts'

const msg = (content: unknown[], stopReason = 'stop') => ({ role: 'assistant', content, api: 'claude-agent', provider: 'claude-agent', model: 'claude', usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } }, stopReason, timestamp: Date.now() })

let release: () => void = () => {}
const Runner = defineTask({
  name: 'probe.turn', version: 1, initial: () => ({ phase: 'run' as const }),
  phases: {
    run: async (_task, runtime, context) => {
      const view = await runtime.context(runtime.conversationId, context)
      const said = JSON.stringify(view.messages.at(-1))
      await runtime.commit(async (tx) => { (await tx.doc(LiveDoc, runtime.conversationId)).generation = { attempt: 1, message: msg([{ type: 'text', text: 'Thinking' }]) as never }; return undefined }, context, { persistence: { kind: 'deferred' } })
      await new Promise<void>((r) => { release = r; runtime.signal.addEventListener('abort', () => r()) })
      runtime.signal.throwIfAborted()
      await runtime.commit(async (tx) => {
        const live = await tx.doc(LiveDoc, runtime.conversationId)
        delete live.generation
        await tx.appendEntry(AssistantEntry, runtime.conversationId, { model: [msg([{ type: 'toolCall', id: 't1', name: 'Bash', arguments: { command: 'ls' } }], 'toolUse')] as never })
        await tx.appendEntry(ToolResultEntry, runtime.conversationId, { data: { diagnostics: [] }, model: [{ role: 'toolResult', toolCallId: 't1', toolName: 'Bash', content: [{ type: 'text', text: 'a b' }], isError: false, timestamp: Date.now() }] as never })
        const answer = await tx.appendEntry(AssistantEntry, runtime.conversationId, { model: [msg([{ type: 'text', text: `Got ${said.length}` }])] as never })
        return { status: 'terminal', outcome: { status: 'completed', result: { entryId: answer.id } } }
      }, context)
    },
  },
  abort: async (_task, runtime, context) => { await runtime.commit(async () => ({ status: 'terminal', outcome: { status: 'aborted' } }), context) },
})

it('pi-durable: a runner runs a turn, and Stop ends it keeping what it streamed', async () => {
  const registry = createRegistry()
  registry.install(defineExtension({ name: 'probe', tasks: [Runner] }))
  const harness = await Harness.open(new MemoryStorage(), { registry, models: createModels({ credentials: { get: async () => undefined } as never }) }, ctx)
  harness.resume()
  const c = await harness.createConversation({ ownership: { kind: 'ownerless' }, agent: { runner: 'probe.turn' } }, ctx)
  await c.submit({ type: 'input', content: 'hi' }, ctx)
  await new Promise((r) => setTimeout(r, 100))
  const live = await harness.snapshot(LiveDoc, c.id as ConversationId, ctx)
  expect(live?.run).toBeDefined()
  expect((live?.generation?.message as { content: unknown[] }).content).toEqual([{ type: 'text', text: 'Thinking' }])
  release()
  await c.waitForIdle(ctx)
  const { items } = await c.entries({}, 10, undefined, ctx)
  expect(items.map((e) => e.kind)).toEqual(['pi.assistant', 'pi.tool-result', 'pi.assistant', 'pi.user'])
  expect((await harness.snapshot(LiveDoc, c.id as ConversationId, ctx))?.run).toBeUndefined()
  // Stop mid-turn: the partial becomes an aborted entry, the run fails `aborted`.
  await c.submit({ type: 'input', content: 'again' }, ctx)
  await new Promise((r) => setTimeout(r, 100))
  await c.abort(ctx)
  const after = await harness.snapshot(LiveDoc, c.id as ConversationId, ctx)
  expect(after).toMatchObject({ runFailure: { reason: 'aborted' } })
  const all = await c.entries({}, 20, undefined, ctx)
  expect(all.items[0]!.model).toMatchObject([{ content: [{ type: 'text', text: 'Thinking' }], stopReason: 'aborted' }])
  await harness.close(ctx)
})

/** A runner that takes the steers sent while it works (`placeSteers`), and answers with what they said, once told to. */
let steered: PlacedSteer[] = []
let finish: () => void = () => {}
/** Answer at once, from the next run on. */
let atOnce = false
const Steered = defineTask({
  name: 'steered.turn', version: 1, initial: () => ({ phase: 'run' as const }),
  phases: {
    run: async (_task, runtime, context) => {
      const id = runtime.conversationId
      const watch = await runtime.watchDoc(InboxDoc, id, context)
      const done = new Promise<void>((r) => { finish = r })
      if (atOnce) finish()
      watch?.start(async () => {
        await runtime.commit(async (tx) => { steered.push(...await placeSteers(tx, id, runtime.settings, runtime.now())); return undefined }, context)
      })
      await done
      watch?.stop()
      await runtime.commit(async (tx) => {
        const answer = await tx.appendEntry(AssistantEntry, id, { model: [msg([{ type: 'text', text: `Took ${steered.map((s) => s.content).join(', ')}` }])] as never })
        return { status: 'terminal', outcome: { status: 'completed', result: { entryId: answer.id } } }
      }, context)
    },
  },
  abort: async (_task, runtime, context) => { await runtime.commit(async () => ({ status: 'terminal', outcome: { status: 'aborted' } }), context) },
})

it('pi-durable: a runner places the steers sent mid-turn (placeSteers); follow-ups wait for the next run', async () => {
  const registry = createRegistry()
  registry.install(defineExtension({ name: 'steered', tasks: [Steered] }))
  const harness = await Harness.open(new MemoryStorage(), { registry, models: createModels({ credentials: { get: async () => undefined } as never }) }, ctx)
  harness.resume()
  const c = await harness.createConversation({ ownership: { kind: 'ownerless' }, agent: { runner: 'steered.turn' } }, ctx)
  const first = await c.submit({ type: 'input', content: 'start' }, ctx)
  await new Promise((r) => setTimeout(r, 100))
  const steer = await c.submit({ type: 'input', content: 'now this', whenBusy: 'steer' }, ctx)
  const later = await c.submit({ type: 'input', content: 'after', whenBusy: 'followUp' }, ctx)
  await until(async () => steered.length === 1)
  expect(steered.map((s) => s.content)).toEqual(['now this'])
  // It joined the run: placed in the conversation, the follow-up still queued.
  expect((await harness.snapshot(InboxDoc, c.id as ConversationId, ctx))?.items.map((i) => 'content' in i ? i.content : i.mode)).toEqual(['after'])
  const live = await harness.snapshot(LiveDoc, c.id as ConversationId, ctx)
  expect(live?.run?.inputs).toEqual([first.id, steer.id])
  steered = []
  atOnce = true
  // The run answers both; the follow-up starts the next.
  finish()
  await until(async () => (await c.entries({}, 10, undefined, ctx)).items.length === 5 && !(await harness.snapshot(LiveDoc, c.id as ConversationId, ctx))?.run)
  const { items } = await c.entries({ order: 'descending' }, 10, undefined, ctx)
  expect(items.map((e) => e.kind)).toEqual(['pi.assistant', 'pi.user', 'pi.assistant', 'pi.user', 'pi.user'])
  await harness.close(ctx)
})

/** A kind of agent that answers with what it was told, without a model. */
const Echo = defineTask<Record<string, never>, { phase: 'run' }, { entryId: EntryId }>({
  name: 'echo-agent.turn', version: 1, initial: () => ({ phase: 'run' }),
  phases: {
    run: async (_task, runtime, context) => {
      const view = await runtime.context(runtime.conversationId, context)
      const said = view.messages.filter((m) => m.role === 'user').map((m) => typeof m.content === 'string' ? m.content : m.content.map((c) => c.type === 'text' ? c.text : '').join('')).at(-1)
      await runtime.commit(async (tx) => {
        const entry = await tx.appendEntry(AssistantEntry, runtime.conversationId, { model: [msg([{ type: 'text', text: `Echo: ${said}` }])] as never })
        return { status: 'terminal', outcome: { status: 'completed', result: { entryId: entry.id } } }
      }, context)
    },
  },
  abort: async (_task, runtime, context) => { await runtime.commit(async () => ({ status: 'terminal', outcome: { status: 'aborted' } }), context) },
})
const echo = defineDaemonExtension({ name: 'echo-agent', version: '1.0.0', api: '^5.3', setup(s) { s.agentKind({ name: 'echo-agent', runner: Echo }) } })

async function daemonWith(profile: string) {
  const dir = await mkdtemp(join(tmpdir(), 'superego-agent-kind-'))
  mkdirSync(join(dir, 'profiles', 'default'), { recursive: true })
  writeFileSync(join(dir, 'profiles', 'default', 'profile.ts'), profile)
  // No model on this machine: a thread of another kind doesn't need one.
  delete process.env.SUPEREGO_MODEL
  for (const key of ['ANTHROPIC_API_KEY', 'ANTHROPIC_OAUTH_TOKEN', 'OPENAI_API_KEY']) delete process.env[key]
  const daemon = await openDaemon({ app: defineApp({ name: 'superego', id: 'superego' }), dataDir: dir, defaultCwd: dir, agentsDir: join(dir, 'agents'), extensions: [echo] })
  const server = await listen(daemon, join(dir, 'superego.sock'))
  const { peer, socket } = await connectSocket(join(dir, 'superego.sock'))
  await peer.call<Hello>('hello', { client: 'test', version: PROTOCOL_VERSION })
  return { peer, dir, close: async () => { socket.destroy(); server.close(); await daemon.close(); await rm(dir, { recursive: true, force: true }) } }
}

it("runs the turns of a thread whose profile picks another kind of agent with that kind's runner, no model needed", async () => {
  const { peer, close } = await daemonWith("export default { agent: 'echo-agent' }\n")
  try {
    const thread = await peer.call<ThreadInfo>('thread.start', { prompt: 'Hello there' })
    let info = thread
    await until(async () => { info = (await peer.call<{ thread: ThreadInfo }>('thread.read', { thread: thread.id })).thread; return info.status.state === 'done' })
    expect(info.status.msg).toBe('Echo: Hello there')
    // It has no model of Superego's to show.
    expect(info.model).toBeUndefined()
  } finally { await close() }
})

it('refuses to start a thread with a profile whose kind of agent no extension here has', async () => {
  const { peer, close } = await daemonWith("export default { agent: 'nobody' }\n")
  try {
    await expect(peer.call('thread.start', {})).rejects.toThrow("Profile default runs on nobody, which isn't here")
  } finally { await close() }
})

it("takes another kind's model as the machine's default: new threads start on that kind, with its profile", async () => {
  // As Claude Agent offers itself: a group in the model menus, and the profile its threads start with, made when first needed.
  let dir = ''
  const offered = defineDaemonExtension({
    name: 'echo-agent', version: '1.0.0', api: '^5.3',
    setup(s) {
      s.agentKind({
        name: 'echo-agent', runner: Echo,
        menu: () => ({ title: 'Echo', models: [{ value: 'big', label: 'Big', thinking: [] }] }),
        profile: {
          name: 'echo',
          async make() { mkdirSync(join(dir, 'profiles', 'echo'), { recursive: true }); writeFileSync(join(dir, 'profiles', 'echo', 'profile.ts'), "export default { agent: 'echo-agent' }\n") },
        },
      })
    },
  })
  dir = await mkdtemp(join(tmpdir(), 'superego-agent-kind-'))
  delete process.env.SUPEREGO_MODEL
  for (const key of ['ANTHROPIC_API_KEY', 'ANTHROPIC_OAUTH_TOKEN', 'OPENAI_API_KEY']) delete process.env[key]
  const daemon = await openDaemon({ app: defineApp({ name: 'superego', id: 'superego' }), dataDir: dir, defaultCwd: dir, agentsDir: join(dir, 'agents'), extensions: [offered], localServers: [] })
  const server = await listen(daemon, join(dir, 'superego.sock'))
  const { peer, socket } = await connectSocket(join(dir, 'superego.sock'))
  try {
    await peer.call<Hello>('hello', { client: 'test', version: PROTOCOL_VERSION })
    expect(await peer.call<SetupProbe>('setup.probe', {})).toMatchObject({ usable: false })
    await peer.call('settings.set', { key: 'agent.model', value: 'echo-agent/big' })
    expect((await peer.call<ModelCatalog>('agent.models', {})).default.model).toBe('echo-agent/big')
    expect(await peer.call<SetupProbe>('setup.probe', {})).toMatchObject({ usable: true })
    // The Model setting shows it as chosen, among its kind's.
    const section = (await peer.call<{ value: SettingsSnapshot }>('settings.watch', {})).value.sections.find((s) => s.id === 'model')!
    expect(section.settings.find((s) => s.key === 'agent.model')).toMatchObject({ options: expect.arrayContaining([{ value: 'echo-agent/big', label: 'Big', group: 'Echo' }]) })

    // Started with nothing named, a thread runs on that kind, with its profile (made now).
    const thread = await peer.call<ThreadInfo>('thread.start', { prompt: 'Hello there' })
    let info = thread
    await until(async () => { info = (await peer.call<{ thread: ThreadInfo }>('thread.read', { thread: thread.id })).thread; return info.status.state === 'done' })
    expect(info.status.msg).toBe('Echo: Hello there')
    expect(info.profile?.name).toBe('echo')
  } finally {
    socket.destroy(); server.close(); await daemon.close(); await rm(dir, { recursive: true, force: true })
  }
})

it("checks another kind's default each time: refused while that kind can't run, never another provider instead; a project's own profile first", async () => {
  // As Claude Code is: signed in, signed out, gone (saying so, or saying nothing).
  let state: 'in' | 'out' | 'gone' | 'silent' = 'in'
  let dir = ''
  const offered = defineDaemonExtension({
    name: 'echo-agent', version: '1.0.0', api: '^5.9',
    setup(s) {
      s.agentKind({
        name: 'echo-agent', runner: Echo,
        menu: () => state === 'gone' ? { unavailable: "Echo isn't installed here" } : state === 'silent' ? undefined
          : { title: 'Echo', models: [{ value: 'big', label: 'Big', thinking: [] }], ...(state === 'out' ? { unavailable: "Echo isn't signed in here" } : {}) },
        profile: {
          name: 'echo',
          async make() { mkdirSync(join(dir, 'profiles', 'echo'), { recursive: true }); writeFileSync(join(dir, 'profiles', 'echo', 'profile.ts'), "export default { agent: 'echo-agent' }\n") },
        },
      })
    },
  })
  dir = await mkdtemp(join(tmpdir(), 'superego-agent-kind-'))
  // Another provider works here: what a thread would have fallen back on.
  process.env.SUPEREGO_MODEL = 'faux'
  const daemon = await openDaemon({ app: defineApp({ name: 'superego', id: 'superego' }), dataDir: dir, defaultCwd: dir, agentsDir: join(dir, 'agents'), extensions: [offered], localServers: [] })
  const server = await listen(daemon, join(dir, 'superego.sock'))
  const { peer, socket } = await connectSocket(join(dir, 'superego.sock'))
  const runsOn = async (params: object) => {
    const thread = await peer.call<ThreadInfo>('thread.start', { prompt: 'Hi', ...params })
    let info = thread
    await until(async () => { info = (await peer.call<{ thread: ThreadInfo }>('thread.read', { thread: thread.id })).thread; return info.status.state === 'done' })
    return info
  }
  try {
    await peer.call<Hello>('hello', { client: 'test', version: PROTOCOL_VERSION })
    await peer.call('settings.set', { key: 'agent.model', value: 'echo-agent/big' })
    expect(await peer.call<SetupProbe>('setup.probe', {})).toMatchObject({ usable: true })
    expect((await runsOn({})).status.msg).toBe('Echo: Hi')

    for (const [now, said] of [['out', "Echo isn't signed in here"], ['gone', "Echo isn't installed here"], ['silent', "echo-agent isn't available here"]] as const) {
      state = now
      expect(await peer.call<SetupProbe>('setup.probe', {})).toMatchObject({ usable: false })
      await expect(peer.call('thread.start', { prompt: 'Hi' })).rejects.toMatchObject({ kind: 'model_unavailable', message: said })
      // Its default stays what was picked: the window says what it can't run on.
      expect((await peer.call<ModelCatalog>('agent.models', {})).default.model).toBe('echo-agent/big')
    }
    // A model asked for by name runs as before.
    expect((await runsOn({ model: 'faux/' + (await peer.call<ModelCatalog>('agent.models', {})).models.find((m) => m.value.startsWith('faux/'))!.value.slice(5) })).status.msg).toMatch(/^echo: /)

    // A project with a default profile of its own: its threads start on that, not on the machine's default.
    state = 'in'
    const project = join(dir, 'project')
    mkdirSync(join(project, '.superego', 'profiles', 'default'), { recursive: true })
    writeFileSync(join(project, '.superego', 'profiles', 'default', 'profile.ts'), 'export default {}\n')
    await peer.call('profile.allow', { cwd: project })
    const own = await runsOn({ cwd: project })
    expect(own.profile).toMatchObject({ name: 'default', scope: 'project' })
    expect(own.status.msg).toMatch(/^echo: /)

    // Yours named default doesn't stand in for it; one you pick does.
    mkdirSync(join(dir, 'profiles', 'default'), { recursive: true })
    writeFileSync(join(dir, 'profiles', 'default', 'profile.ts'), 'export default {}\n')
    mkdirSync(join(dir, 'profiles', 'lead'), { recursive: true })
    writeFileSync(join(dir, 'profiles', 'lead', 'profile.ts'), 'export default {}\n')
    expect((await runsOn({})).status.msg).toBe('Echo: Hi')
    await peer.call('settings.set', { key: 'profile.default', value: 'lead' })
    const picked = await runsOn({})
    expect(picked.profile).toMatchObject({ name: 'lead', scope: 'user' })
    expect(picked.status.msg).toMatch(/^echo: /)
  } finally {
    delete process.env.SUPEREGO_MODEL
    socket.destroy(); server.close(); await daemon.close(); await rm(dir, { recursive: true, force: true })
  }
})

it("runs another kind's model at this machine's Thinking, moved to the nearest level it has, unless the thread picked its own", async () => {
  // As Claude Agent offers itself: models with effort levels of their own (one with none), told the thread's thinking.
  let dir = ''
  const told: (string | undefined)[] = []
  const offered = defineDaemonExtension({
    name: 'echo-agent', version: '1.0.0', api: '^5.3',
    setup(s) {
      s.agentKind({
        name: 'echo-agent', runner: Echo,
        menu: () => ({ title: 'Echo', models: [{ value: 'big', label: 'Big', thinking: ['low', 'medium', 'high', 'max'] }, { value: 'small', label: 'Small', thinking: [] }, { value: 'wide', label: 'Wide', thinking: ['off', 'low', 'medium', 'high', 'xhigh', 'max'] }] }),
        profile: {
          name: 'echo',
          async make() { mkdirSync(join(dir, 'profiles', 'echo'), { recursive: true }); writeFileSync(join(dir, 'profiles', 'echo', 'profile.ts'), "export default { agent: 'echo-agent' }\n") },
        },
        describe: (thread) => ({ model: thread.model ?? 'Echo', ...(thread.thinking ? { thinking: thread.thinking } : {}) }),
      })
      s.agentParts((thread) => { if (thread.model?.startsWith('echo-agent/')) told.push(thread.thinking); return [] })
    },
  })
  dir = await mkdtemp(join(tmpdir(), 'superego-agent-kind-'))
  delete process.env.SUPEREGO_MODEL
  for (const key of ['ANTHROPIC_API_KEY', 'ANTHROPIC_OAUTH_TOKEN', 'OPENAI_API_KEY']) delete process.env[key]
  const daemon = await openDaemon({ app: defineApp({ name: 'superego', id: 'superego' }), dataDir: dir, defaultCwd: dir, agentsDir: join(dir, 'agents'), extensions: [offered], localServers: [] })
  const server = await listen(daemon, join(dir, 'superego.sock'))
  const { peer, socket } = await connectSocket(join(dir, 'superego.sock'))
  const thinkingRow = async () => (await peer.call<{ value: SettingsSnapshot }>('settings.watch', {})).value.sections.find((s) => s.id === 'model')!.settings.find((s) => s.key === 'agent.thinking')!
  const run = async (params: Record<string, unknown>) => {
    const thread = await peer.call<ThreadInfo>('thread.start', { prompt: 'Hi', ...params })
    let info = thread
    await until(async () => { info = (await peer.call<{ thread: ThreadInfo }>('thread.read', { thread: thread.id })).thread; return info.status.state === 'done' })
    return { info, told: told.at(-1) }
  }
  try {
    await peer.call<Hello>('hello', { client: 'test', version: PROTOCOL_VERSION })
    await peer.call('settings.set', { key: 'agent.model', value: 'echo-agent/big' })
    // The Thinking row offers its levels, not another provider's.
    expect(await thinkingRow()).toMatchObject({ options: ['low', 'medium', 'high', 'max'].map((l) => ({ value: l, label: l })) })
    expect((await thinkingRow()).hidden).toBeUndefined()

    // A new thread runs at the machine's Thinking (medium, the default), told it, and shows it.
    expect(await run({})).toMatchObject({ told: 'medium', info: { thinking: 'medium' } })
    // A level it lacks (picked with another model) moves to the nearest it has, as the row says.
    const pick = async (level: string) => {
      await peer.call('settings.set', { key: 'agent.model', value: 'echo-agent/wide' })
      await peer.call('settings.set', { key: 'agent.thinking', value: level })
      await peer.call('settings.set', { key: 'agent.model', value: 'echo-agent/big' })
    }
    await pick('xhigh')
    expect(await thinkingRow()).toMatchObject({ options: [{ value: 'xhigh', label: 'xhigh (max on this model)' }, ...['low', 'medium', 'high', 'max'].map((l) => ({ value: l, label: l }))] })
    expect(await run({})).toMatchObject({ told: 'max', info: { thinking: 'max' } })
    await pick('off')
    expect(await run({})).toMatchObject({ told: 'low', info: { thinking: 'low' } })
    // The thread's own pick wins.
    expect(await run({ model: 'echo-agent/big', thinking: 'high' })).toMatchObject({ told: 'high', info: { thinking: 'high' } })

    // A model with no levels: no Thinking row, and none told.
    await peer.call('settings.set', { key: 'agent.model', value: 'echo-agent/small' })
    expect((await thinkingRow()).hidden).toBe(true)
    const small = await run({})
    expect(small.told).toBeUndefined()
    expect(small.info.thinking).toBeUndefined()
  } finally {
    socket.destroy(); server.close(); await daemon.close(); await rm(dir, { recursive: true, force: true })
  }
})

it('carries structured agent capabilities through menu and describe across healthy, offline, restored, and disabled-extension states', async () => {
  let dir = ''
  let bridgeStatus: 'supported' | 'offline' = 'supported'
  let forkStatus: 'supported' | 'unsupported' = 'supported'
  let invalidate: () => void = () => {}
  const caps = (): AgentCapability[] => [
    {
      id: 'host-tools',
      label: 'Superego tools',
      status: bridgeStatus,
      ...(bridgeStatus === 'offline' ? { reason: "Superego tools didn't connect.", remedy: 'Retry the tool bridge.' } : {}),
    },
    {
      id: 'fork',
      label: 'Thread fork',
      status: forkStatus,
      ...(forkStatus === 'unsupported' ? { reason: "You can't fork this thread.", remedy: 'Start a new thread in the same folder.' } : {}),
    },
    {
      id: 'optional-ext',
      label: 'Optional tool',
      status: 'unsupported',
      extension: 'opt-ext',
      reason: 'Optional tool is unsupported.',
    },
  ]
  const optionalExt = defineDaemonExtension({ name: 'opt-ext', version: '1.0.0', api: '^5.3', setup() {} })
  const offered = defineDaemonExtension({
    name: 'echo-agent', version: '1.0.0', api: '^5.3',
    setup(s) {
      invalidate = () => s.invalidate()
      s.agentKind({
        name: 'echo-agent', runner: Echo,
        menu: () => ({
          title: 'Echo',
          description: 'Runs Echo',
          models: [{ value: 'big', label: 'Big', thinking: [] }],
          capabilities: caps(),
        }),
        profile: {
          name: 'echo',
          async make() { mkdirSync(join(dir, 'profiles', 'echo'), { recursive: true }); writeFileSync(join(dir, 'profiles', 'echo', 'profile.ts'), "export default { agent: 'echo-agent' }\n") },
        },
        describe: () => ({ model: 'Big', provider: 'google', about: 'runs Echo', capabilities: caps() }),
      })
    },
  })
  dir = await mkdtemp(join(tmpdir(), 'superego-agent-kind-'))
  delete process.env.SUPEREGO_MODEL
  for (const key of ['ANTHROPIC_API_KEY', 'ANTHROPIC_OAUTH_TOKEN', 'OPENAI_API_KEY']) delete process.env[key]
  const daemon = await openDaemon({ app: defineApp({ name: 'superego', id: 'superego' }), dataDir: dir, defaultCwd: dir, agentsDir: join(dir, 'agents'), extensions: [optionalExt, offered], localServers: [] })
  const server = await listen(daemon, join(dir, 'superego.sock'))
  const { peer, socket } = await connectSocket(join(dir, 'superego.sock'))
  try {
    await peer.call<Hello>('hello', { client: 'test', version: PROTOCOL_VERSION })
    // Disable the optional extension so its unsupported capability is omitted (not a false positive).
    await peer.call('settings.set', { key: 'extensions.opt-ext', value: false })

    // 1. Healthy: all applicable capabilities supported -> no gaps in menu or thread.
    const menuHealthy = (await peer.call<ModelCatalog>('agent.models', {})).agents?.find((a) => a.kind === 'echo-agent')
    expect(menuHealthy?.capabilities?.map((c) => c.id)).toEqual(['host-tools', 'fork'])
    expect(summarizeAgentCapabilities(menuHealthy?.capabilities)).toEqual({ state: 'healthy', gaps: [] })

    const started = await peer.call<ThreadInfo>('thread.start', { model: 'echo-agent/big', prompt: 'Hi' })
    let info = started
    await until(async () => { info = (await peer.call<{ thread: ThreadInfo }>('thread.read', { thread: started.id })).thread; return info.status.state === 'done' })
    expect(summarizeAgentCapabilities(info.agent?.capabilities)).toEqual({ state: 'healthy', gaps: [] })

    // 2. Tools offline (distinct from unsupported): state becomes tools-offline.
    bridgeStatus = 'offline'
    forkStatus = 'unsupported'
    invalidate()
    const offlineInfo = (await peer.call<{ thread: ThreadInfo }>('thread.read', { thread: started.id })).thread
    const offlineSummary = summarizeAgentCapabilities(offlineInfo.agent?.capabilities)
    expect(offlineSummary.state).toBe('tools-offline')
    expect(offlineSummary.badge).toBe('Tools offline')
    expect(offlineSummary.gaps.map((g) => g.id)).toEqual(['host-tools', 'fork'])

    // 3. Tools restored while fork still unsupported: transitions to limited.
    bridgeStatus = 'supported'
    invalidate()
    const limitedInfo = (await peer.call<{ thread: ThreadInfo }>('thread.read', { thread: started.id })).thread
    const limitedSummary = summarizeAgentCapabilities(limitedInfo.agent?.capabilities)
    expect(limitedSummary.state).toBe('limited')
    expect(limitedSummary.badge).toBe('Limited')
    expect(limitedSummary.gaps.map((g) => g.id)).toEqual(['fork'])

    // 4. Fully restored: back to healthy with zero gaps.
    forkStatus = 'supported'
    invalidate()
    const restoredInfo = (await peer.call<{ thread: ThreadInfo }>('thread.read', { thread: started.id })).thread
    expect(summarizeAgentCapabilities(restoredInfo.agent?.capabilities)).toEqual({ state: 'healthy', gaps: [] })
  } finally {
    socket.destroy(); server.close(); await daemon.close(); await rm(dir, { recursive: true, force: true })
  }
})
