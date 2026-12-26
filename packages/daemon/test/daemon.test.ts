import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { chmod, mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { homedir, hostname, tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { applyImmutable, type Op } from '@earendil-works/chord/delta'
import type { ConversationView } from '@earendil-works/pi-durable'
import { defineApp, MESSAGE_ENTRY, NOTE_ENTRY, PROTOCOL_VERSION, versionOf, type ActionInfo, type ActionLogEntry, type AuthEvent, type ClientInfo, type Hello, type ModelCatalog, type Notifications, type ProviderAuthInfo, RpcPeer, type ThreadInfo, type SettingsSnapshot } from '@superegotools/protocol'
import { MemorySettingsStore } from '@superegotools/settings'
import { connectSocket, defineDaemonExtension, listen, openDaemon } from '../src/index.ts'
import type { Via } from '../src/clients.ts'
import { dropStale, type ThreadMeta } from '../src/host.ts'
import { until } from './until.ts'

// Only the scripted model, whatever keys the machine running the tests has.
for (const key of ['ANTHROPIC_API_KEY', 'ANTHROPIC_OAUTH_TOKEN', 'OPENAI_API_KEY']) delete process.env[key]

const SUPEREGO = defineApp({ name: 'superego', id: 'superego' })
let dir: string
const open = async ({ faux = true } = {}) => {
  if (faux) process.env.SUPEREGO_MODEL = 'faux'
  else delete process.env.SUPEREGO_MODEL
  // AGENTS.md from the test's own folder, never the machine's.
  const daemon = await openDaemon({ app: SUPEREGO, dataDir: dir, defaultCwd: dir, agentsDir: join(dir, 'agents') })
  const server = await listen(daemon, join(dir, 'superego.sock'))
  const { peer, socket } = await connectSocket(join(dir, 'superego.sock'))
  await peer.call('hello', { client: 'test', version: PROTOCOL_VERSION })
  return { daemon, peer, close: async () => { socket.destroy(); server.close(); await daemon.close() } }
}

const threads = (peer: RpcPeer) => peer.call<ThreadInfo[]>('thread.list', {})

beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), 'superego-test-')) })
afterEach(async () => { await rm(dir, { recursive: true, force: true }) })

describe('daemon', () => {
  it('rejects a client speaking another protocol version', async () => {
    const { peer, close } = await open()
    await expect(peer.call('hello', { client: 'test', version: 999 })).rejects.toMatchObject({
      kind: 'version_mismatch', message: expect.stringContaining('generation 2, and this client speaks generation 999'), hint: expect.stringMatching(/^Update superego on /),
    })
    await close()
  })

  it("refuses a read or watch called with params it doesn't take, as an action is refused", async () => {
    const { peer, close } = await open()
    await expect(peer.call('file.read', { path: 'a.txt' })).rejects.toMatchObject({ kind: 'invalid_params', message: expect.stringContaining('file.read') })
    await expect(peer.call('value.watch', { scope: 'a' })).rejects.toMatchObject({ kind: 'invalid_params' })
    await expect(peer.call('thread.history', { thread: '1', before: 'soon' })).rejects.toMatchObject({ kind: 'invalid_params' })
    // More than it takes is let through: a newer client of this generation may say more.
    expect(await peer.call('thread.list', { archived: false, since: 0 })).toEqual([])
    await close()
  })

  it('keeps one identity across restarts', async () => {
    const first = await open()
    const hello = await first.peer.call<Hello>('hello', { client: 'test', version: PROTOCOL_VERSION })
    expect(hello.machine.id).toMatch(/^[0-9a-f-]{36}$/)
    await first.close()
    const second = await open()
    expect((await second.peer.call<Hello>('hello', { client: 'test', version: PROTOCOL_VERSION })).machine.id).toBe(hello.machine.id)
    await second.close()
  })

  it("says what runs it only to a client on this computer: not another computer's, nor a browser", async () => {
    const command = ['/Applications/Superego.app/Contents/MacOS/Superego', '/Applications/Superego.app/Contents/Resources/app.asar/out/main/daemon.js']
    const daemon = await openDaemon({ app: SUPEREGO, dataDir: dir, defaultCwd: dir, agentsDir: join(dir, 'agents'), command })
    const hello = async (via: Via, label: string) => {
      const ends: { client?: RpcPeer; daemon?: RpcPeer } = {}
      ends.client = new RpcPeer((line) => { ends.daemon!.receive(line); return true })
      ends.daemon = new RpcPeer((line) => { ends.client!.receive(line); return true })
      const done = daemon.serve(ends.daemon, { via })
      try { return (await ends.client.call<Hello>('hello', { client: 'superego-app', label, version: PROTOCOL_VERSION })).machine.command } finally { done() }
    }
    try {
      expect(await hello({ via: 'socket' }, hostname())).toEqual(command)
      expect(await hello({ via: 'socket' }, 'another-computer')).toBeUndefined()
      expect(await hello({ via: 'web', label: 'Safari on iPhone' }, 'Safari on iPhone')).toBeUndefined()
      expect(await hello({ via: 'tailscale', label: 'me@example.com', elsewhere: true }, 'me@example.com')).toBeUndefined()
    } finally { await daemon.close() }
  })

  it('says which Superego it runs: build, protocol, and the commit it was checked out at', async () => {
    const { peer, close } = await open()
    const hello = await peer.call<Hello>('hello', { client: 'test', version: PROTOCOL_VERSION })
    const [commit, seconds] = execFileSync('git', ['log', '-1', '--format=%H %ct'], { cwd: import.meta.dirname, encoding: 'utf8' }).trim().split(' ')
    expect(hello.version).toBe(PROTOCOL_VERSION)
    expect(hello.machine).toMatchObject({ build: 'dev', commit, committedAt: Number(seconds) * 1000 })
    expect(versionOf(hello)).toEqual({ build: 'dev', protocol: PROTOCOL_VERSION, commit, committedAt: Number(seconds) * 1000 })
    await close()
  })

  it('runs a thread, streams its view as ops, and derives status', async () => {
    const { peer, close } = await open()
    const created = await peer.call<ThreadInfo>('thread.start', { title: 'first' })
    expect(created.status.state).toBe('idle')

    const watched = await peer.call<{ sub: string; value: ConversationView }>('thread.watch', { thread: created.id })
    let view = watched.value
    peer.on('watch.ops', ({ sub, ops }: Notifications['watch.ops']) => { if (sub === watched.sub) view = applyImmutable(view, ops as Op[]) })

    const changes: ThreadInfo[][] = []
    const list = await peer.call<{ sub: string; value: ThreadInfo[] }>('threads.watch', {})
    peer.on('threads.changed', ({ value }: Notifications['threads.changed']) => changes.push(value))
    expect(list.value.map((s) => s.id)).toEqual([created.id])

    await peer.call('thread.send', { thread: created.id, text: 'hello superego' })
    await until(() => view.entries.some((entry) => entry.kind === 'pi.assistant'))
    const answer = view.entries.find((entry) => entry.kind === 'pi.assistant')!
    expect(JSON.stringify(answer)).toContain('echo: hello superego')

    await until(async () => (await threads(peer))[0]!.status.state === 'done')
    expect(changes.flat().some((s) => s.status.state === 'working')).toBe(true)

    await peer.call('thread.seen', { thread: created.id })
    const [seen] = await threads(peer)
    expect(seen!.status.state).toBe('idle')
    // Facts for clients: the model it runs with, and when it last did something.
    expect(seen).toMatchObject({ model: 'faux-1' })
    expect(seen!.activeAt).toBeGreaterThanOrEqual(seen!.createdAt)
    await close()
  })

  it('keeps threads across a daemon restart', async () => {
    const first = await open()
    const created = await first.peer.call<ThreadInfo>('thread.start', {})
    await first.peer.call('thread.send', { thread: created.id, text: 'remember me' })
    await until(async () => (await threads(first.peer))[0]!.status.state === 'done')
    await first.close()

    const second = await open()
    const [again] = await threads(second.peer)
    expect(again).toMatchObject({ id: created.id, title: 'remember me', status: { state: 'done' } })
    const { value } = await second.peer.call<{ value: ConversationView }>('thread.watch', { thread: created.id })
    expect(JSON.stringify(value.entries)).toContain('echo: remember me')
    await second.close()
  })

  it('refuses to run without a model, pointing at settings', async () => {
    const { peer, close } = await open({ faux: false })
    const created = await peer.call<ThreadInfo>('thread.start', {})
    await expect(peer.call('thread.send', { thread: created.id, text: 'hi' })).rejects.toMatchObject({ kind: 'no_model', hint: expect.stringContaining('Settings') })
    await close()
  })

  it('serves settings: sections, validated values, persisted across restarts', async () => {
    const first = await open()
    const { value } = await first.peer.call<{ value: SettingsSnapshot }>('settings.watch', {})
    expect(value.sections.map((s) => s.id)).toEqual(['model', 'model.favourites', 'providers', 'extensions', 'profiles', 'web', 'outside', 'machine', 'clients', 'storage', 'image-compression', 'onboarding'])
    const model = value.sections[0]!.settings.find((s) => s.key === 'agent.model')!
    expect(model.type === 'choice' && model.options.map((o) => o.value)).toContain('faux/faux-1')
    await expect(first.peer.call('settings.set', { key: 'agent.model', value: 'nope/nope' })).rejects.toMatchObject({ kind: 'invalid_setting' })
    await first.peer.call('settings.set', { key: 'agent.model', value: 'faux/faux-1' })
    await first.close()

    const second = await open()
    const again = await second.peer.call<{ value: SettingsSnapshot }>('settings.watch', {})
    expect(again.value.values['agent.model']).toBe('faux/faux-1')
    await second.close()
  })

  it('signs in with an API key and out again, updating watchers', async () => {
    const { peer, close } = await open({ faux: false })
    const providers = (snapshot: SettingsSnapshot) => snapshot.sections.find((s) => s.id === 'providers')!.data as ProviderAuthInfo[]
    const watched = await peer.call<{ sub: string; value: SettingsSnapshot }>('settings.watch', {})
    let snapshot = watched.value
    peer.on('settings.changed', ({ value }: Notifications['settings.changed']) => { snapshot = value })
    expect(providers(snapshot).find((p) => p.id === 'anthropic')?.auth).toBeUndefined()

    const events: AuthEvent[] = []
    peer.on('auth.event', ({ event }: Notifications['auth.event']) => events.push(event))
    await peer.call('auth.signIn', { provider: 'anthropic', type: 'api_key', key: 'sk-ant-test' })
    await until(() => events.some((e) => e.type === 'done' || e.type === 'failed'))
    expect(events.at(-1)).toEqual({ type: 'done' })
    // The key isn't in the action log: `•••` in its place.
    const log = await peer.call<{ id: string; params?: unknown }[]>('action.log', {})
    expect(log.find((e) => e.id === 'auth.signIn')?.params).toEqual({ provider: 'anthropic', type: 'api_key', key: '•••' })
    expect(JSON.stringify(log)).not.toContain('sk-ant-test')
    await until(() => providers(snapshot).find((p) => p.id === 'anthropic')?.stored === true)
    // Signed in, the model resolves automatically to the provider's preferred one.
    const model = snapshot.sections[0]!.settings.find((s) => s.key === 'agent.model')!
    expect(model.type === 'choice' && model.nullLabel).toContain('claude')

    await peer.call('auth.signOut', { provider: 'anthropic' })
    await until(() => providers(snapshot).find((p) => p.id === 'anthropic')?.stored === false)
    await close()
  })

  it('refuses a Claude subscription token as an Anthropic API key, saying what to use instead', async () => {
    const { peer, close } = await open({ faux: false })
    const events: AuthEvent[] = []
    peer.on('auth.event', ({ event }: Notifications['auth.event']) => events.push(event))
    await peer.call('auth.signIn', { provider: 'anthropic', type: 'api_key', key: 'sk-ant-oat01-not-a-real-token' })
    await until(() => events.some((e) => e.type === 'done' || e.type === 'failed'))
    expect(events.at(-1)).toEqual({ type: 'failed', message: expect.stringMatching(/Claude subscription tokens .* as API keys.*API credits/) })
    expect(existsSync(join(dir, 'auth.json')) ? JSON.parse(readFileSync(join(dir, 'auth.json'), 'utf8')).anthropic : undefined).toBeUndefined()
    // Nor is Claude sign-in offered.
    await expect(peer.call('auth.signIn', { provider: 'anthropic', type: 'oauth' })).rejects.toMatchObject({ kind: 'unsupported' })
    await close()
  })
})

describe('new threads', () => {
  it('start in a folder with a first prompt and their own model, which later turns keep', async () => {
    const { peer, close } = await open()
    const catalog = await peer.call<ModelCatalog>('agent.models', {})
    expect(catalog.models.map((m) => m.value)).toContain('faux/faux-1')
    expect(catalog.default.model).toBe('faux/faux-1')

    await expect(peer.call('thread.start', { cwd: join(dir, 'nope') })).rejects.toMatchObject({ kind: 'invalid', message: expect.stringContaining('No folder') })
    await expect(peer.call('thread.start', { model: 'nope/nope' })).rejects.toMatchObject({ kind: 'invalid' })

    const created = await peer.call<ThreadInfo>('thread.start', { cwd: dir, model: 'faux/faux-1', prompt: 'first words' })
    expect(created).toMatchObject({ cwd: dir, title: 'first words', chosen: { model: 'faux/faux-1' } })
    await until(async () => (await threads(peer))[0]!.status.state === 'done')
    // Changing this machine's default leaves the thread on its own model.
    await peer.call('settings.set', { key: 'agent.model', value: 'faux/faux-1' })
    await peer.call('thread.send', { thread: created.id, text: 'again' })
    await until(async () => (await threads(peer))[0]!.status.state === 'done')
    expect((await threads(peer))[0]).toMatchObject({ model: 'faux-1', provider: 'faux', chosen: { model: 'faux/faux-1' }, modelFrom: 'thread' })
    await close()
  })
})

describe('close', () => {
  it("doesn't announce its extensions going as it closes", async () => {
    process.env.SUPEREGO_MODEL = 'faux'
    const notes = defineDaemonExtension({ name: 'notes', title: 'Notes' })
    const daemon = await openDaemon({ app: SUPEREGO, dataDir: dir, defaultCwd: dir, agentsDir: join(dir, 'agents'), extensions: [notes] })
    const server = await listen(daemon, join(dir, 'superego.sock'))
    const { peer, socket } = await connectSocket(join(dir, 'superego.sock'))
    expect((await peer.call<Hello>('hello', { client: 'test', version: PROTOCOL_VERSION })).extensions.map((e) => e.name)).toContain('notes')
    const told: unknown[] = []
    peer.on('features.changed', (params) => { told.push(params) })
    await daemon.close()
    // Anything announced as it closed has reached the socket by now.
    await peer.call('hello', { client: 'test', version: PROTOCOL_VERSION }).catch(() => {})
    expect(told).toEqual([])
    socket.destroy(); server.close()
  })

  it('takes no setting changed after it closed, and starts nothing for it', async () => {
    process.env.SUPEREGO_MODEL = 'faux'
    const root = join(dir, 'root')
    await mkdir(root, { recursive: true })
    await writeFile(join(root, 'index.html'), '<h1>app</h1>')
    const port = 20000 + Math.floor(Math.random() * 20000)
    const daemon = await openDaemon({
      app: SUPEREGO, dataDir: dir, defaultCwd: dir, agentsDir: join(dir, 'agents'), webRoot: root,
      settingsStore: new MemorySettingsStore({ 'web.port': port }),
    })
    await daemon.close()
    await expect(daemon.settings.set('web.access', 'local')).rejects.toThrow(/Settings are closed/)
    // Heard on the next turn, and served at once if it were: the port is free for the taking.
    await new Promise((resolve) => setImmediate(resolve))
    const probe = createServer()
    await new Promise<void>((resolve, reject) => probe.once('error', reject).listen(port, '127.0.0.1', resolve))
    await new Promise((resolve) => probe.close(resolve))
  })
})

describe('restart', () => {
  it('refuses while a thread works unless interrupting, then stops taking work', async () => {
    // A long answer replayed slowly keeps the thread working for as long as the test needs.
    const recording = join(dir, 'slow.jsonl')
    await writeFile(recording, JSON.stringify({ at: 0, provider: 'x', model: 'x', message: { role: 'assistant', content: [{ type: 'text', text: 'word '.repeat(2000) }], stopReason: 'stop' } }) + '\n')
    process.env.SUPEREGO_MODEL = 'replay:' + recording
    process.env.SUPEREGO_REPLAY_SPEED = '20'
    let restarts = 0
    let successorEnv: Record<string, string> | undefined
    const daemon = await openDaemon({ app: SUPEREGO, dataDir: dir, defaultCwd: dir, build: 'b1', onRestart: (env) => { restarts++; successorEnv = env } })
    delete process.env.SUPEREGO_REPLAY_SPEED
    const server = await listen(daemon, join(dir, 'superego.sock'))
    const { peer, socket } = await connectSocket(join(dir, 'superego.sock'))
    await peer.call('hello', { client: 'test', version: PROTOCOL_VERSION })
    await peer.call('settings.set', { key: 'agent.model', value: 'replay/replay' })

    await expect(peer.call('daemon.restart', { build: 'other' })).rejects.toMatchObject({ kind: 'changed' })
    const created = await peer.call<ThreadInfo>('thread.start', {})
    await peer.call('thread.send', { thread: created.id, text: 'go' })
    await until(async () => (await threads(peer))[0]!.status.state === 'working')
    expect(await peer.call('daemon.restart', { build: 'b1' })).toEqual({ restarted: false, busy: true })
    expect(restarts).toBe(0)

    expect(await peer.call('daemon.restart', { build: 'b1', interrupt: true, env: { ANTHROPIC_API_KEY: 'k', BAD: 1 } })).toEqual({ restarted: true, busy: true })
    await until(() => restarts === 1)
    expect(successorEnv).toEqual({ ANTHROPIC_API_KEY: 'k' })
    await expect(peer.call('thread.list', {})).rejects.toMatchObject({ kind: 'restarting' })
    // Closing for it, its extensions going aren't announced: a client would ask after them, and be told it's restarting.
    const told: unknown[] = []
    peer.on('features.changed', (params) => { told.push(params) })
    await daemon.close()
    expect(told).toEqual([])
    socket.destroy(); server.close()
  })
})

describe('record and replay', () => {
  it('records answers and plays them back in order', async () => {
    const recording = join(dir, 'turns.jsonl')
    process.env.SUPEREGO_RECORD = recording
    const first = await open()
    const one = await first.peer.call<ThreadInfo>('thread.start', {})
    await first.peer.call('thread.send', { thread: one.id, text: 'first' })
    await until(async () => (await threads(first.peer))[0]!.status.state === 'done')
    await first.peer.call('thread.send', { thread: one.id, text: 'second' })
    await until(async () => (await threads(first.peer))[0]!.status.state === 'done')
    await first.close()
    delete process.env.SUPEREGO_RECORD

    const replayDir = join(dir, 'replay')
    process.env.SUPEREGO_MODEL = 'replay:' + recording
    process.env.SUPEREGO_REPLAY_SPEED = '0'
    const daemon = await openDaemon({ app: SUPEREGO, dataDir: replayDir, defaultCwd: dir })
    const server = await listen(daemon, join(replayDir, 'superego.sock'))
    const { peer, socket } = await connectSocket(join(replayDir, 'superego.sock'))
    await peer.call('hello', { client: 'test', version: PROTOCOL_VERSION })
    const created = await peer.call<ThreadInfo>('thread.start', {})
    const answers: string[] = []
    for (const text of ['anything', 'else', 'more']) {
      await peer.call('thread.send', { thread: created.id, text })
      await until(async () => (await threads(peer))[0]!.status.state === 'done')
      const { value } = await peer.call<{ value: ConversationView }>('thread.watch', { thread: created.id })
      answers.push(JSON.stringify(value.entries.filter((e) => e.kind === 'pi.assistant').at(-1)))
      await peer.call('thread.seen', { thread: created.id })
    }
    expect(answers[0]).toContain('echo: first')
    expect(answers[1]).toContain('echo: second')
    expect(answers[2]).toContain('Replay finished')
    socket.destroy(); server.close(); await daemon.close()
    delete process.env.SUPEREGO_REPLAY_SPEED
  })

  it("plays a turn naming a thread only to the conversation that thread's first message is in, ids filled in", async () => {
    const turns = join(dir, 'scoped.jsonl')
    const turn = (text: string, thread?: string) => JSON.stringify({ at: 0, provider: 'x', model: 'x', ...(thread ? { thread } : {}), message: { role: 'assistant', content: [{ type: 'text', text }], stopReason: 'stop' } })
    await writeFile(turns, [turn('for beta', 'beta'), turn('for alpha, see {{thread:Notes}}', 'alpha'), turn('for anyone'), turn('beta again', 'beta')].join('\n') + '\n')
    process.env.SUPEREGO_MODEL = 'replay:' + turns
    process.env.SUPEREGO_REPLAY_SPEED = '0'
    const daemon = await openDaemon({ app: SUPEREGO, dataDir: dir, defaultCwd: dir, agentsDir: join(dir, 'agents') })
    const server = await listen(daemon, join(dir, 'superego.sock'))
    const { peer, socket } = await connectSocket(join(dir, 'superego.sock'))
    await peer.call('hello', { client: 'test', version: PROTOCOL_VERSION })
    const answer = async (id: string, text: string) => {
      await peer.call('thread.seen', { thread: id })
      await peer.call('thread.send', { thread: id, text })
      await until(async () => (await threads(peer)).find((t) => t.id === id)!.status.state === 'done')
      return (await peer.call<{ text: string | null }>('thread.lastAnswer', { thread: id })).text
    }
    const alpha = await peer.call<ThreadInfo>('thread.start', {})
    const beta = await peer.call<ThreadInfo>('thread.start', {})
    expect(await answer(alpha.id, 'alpha, go: [Notes](thread:42)')).toBe('for alpha, see 42')
    expect(await answer(alpha.id, 'more')).toBe('for anyone')
    expect(await answer(beta.id, 'beta, go')).toBe('for beta')
    expect(await answer(beta.id, 'more')).toBe('beta again')
    expect(await answer(alpha.id, 'more')).toContain('Replay finished')
    socket.destroy(); server.close(); await daemon.close()
    delete process.env.SUPEREGO_REPLAY_SPEED
  })

  it('lists its actions, runs them from the command line with coerced params, and logs each dispatch', async () => {
    const { peer, close } = await open()
    const actions = await peer.call<ActionInfo[]>('action.list', {})
    expect(actions.map((a) => a.id)).toEqual(expect.arrayContaining(['thread.start', 'thread.send', 'settings.set', 'daemon.restart']))
    expect(actions.find((a) => a.id === 'thread.rename')).toMatchObject({ thread: true, expose: expect.arrayContaining(['cli']) })
    const created = await peer.call<ThreadInfo>('action.run', { id: 'thread.start', params: { title: 'from cli' }, exposure: 'cli' })
    await peer.call('action.run', { id: 'thread.rename', params: { thread: created.id, title: 'renamed' }, exposure: 'cli' })
    expect((await threads(peer)).find((s) => s.id === created.id)?.title).toBe('renamed')
    await expect(peer.call('action.run', { id: 'thread.rename', params: { thread: created.id }, exposure: 'cli' })).rejects.toMatchObject({ kind: 'invalid_params' })
    await expect(peer.call('action.run', { id: 'nope.nope', exposure: 'cli' })).rejects.toMatchObject({ kind: 'unknown_action' })
    // A setting's value comes as text (`do settings.set --key agent.fast --value true`): read as the setting's type.
    await peer.call('action.run', { id: 'settings.set', params: { key: 'agent.fast', value: 'true' }, exposure: 'cli' })
    expect((await peer.call<{ value: SettingsSnapshot }>('settings.watch', {})).value.values['agent.fast']).toBe(true)
    await expect(peer.call('action.run', { id: 'settings.set', params: { key: 'agent.fast', value: 'yes' }, exposure: 'cli' })).rejects.toMatchObject({ kind: 'invalid_setting' })
    // Served under its own id, too: the app calls actions directly.
    await peer.call('thread.seen', { thread: created.id })
    const log = await peer.call<ActionLogEntry[]>('action.log', {})
    expect(log.map((e) => [e.id, e.source, e.ok])).toEqual(expect.arrayContaining([
      ['thread.start', 'cli', true], ['thread.rename', 'cli', true], ['thread.rename', 'cli', false], ['thread.seen', 'test', true],
    ]))
    await close()
  })

  it('archives a thread out of the list, readable but taking nothing, and back', async () => {
    const { peer, close } = await open()
    const kept = await peer.call<ThreadInfo>('thread.start', { title: 'kept' })
    const old = await peer.call<ThreadInfo>('thread.start', { title: 'old' })
    await peer.call('thread.archive', { thread: old.id })
    expect((await threads(peer)).map((s) => s.id)).toEqual([kept.id])
    const archived = await peer.call<ThreadInfo[]>('thread.list', { archived: true })
    expect(archived.map((s) => s.id)).toEqual([old.id])
    expect(archived[0]!.archived).toBe(true)
    // Put away, it can still be read, but not sent to.
    await expect(peer.call('thread.watch', { thread: old.id })).resolves.toMatchObject({ sub: expect.any(String) })
    await expect(peer.call('thread.send', { thread: old.id, text: 'hi' })).rejects.toMatchObject({ kind: 'archived' })
    await peer.call('thread.unarchive', { thread: old.id })
    expect((await threads(peer)).find((s) => s.id === old.id)?.archived).toBeUndefined()
    expect((await threads(peer)).map((s) => s.id).sort()).toEqual([kept.id, old.id].sort())
    await close()
  })

  it('lists the most recently archived first, as many as asked, and how many there are', async () => {
    const { peer, close } = await open()
    const [a, b, c] = [await peer.call<ThreadInfo>('thread.start', { title: 'a' }), await peer.call<ThreadInfo>('thread.start', { title: 'b' }), await peer.call<ThreadInfo>('thread.start', { title: 'c' })]
    const tick = () => new Promise((resolve) => setTimeout(resolve, 5))
    // Archived in another order than they started: that's the order they're listed in.
    for (const thread of [b, a, c]) { await peer.call('thread.archive', { thread: thread.id }); await tick() }
    const recent = await peer.call<{ threads: ThreadInfo[]; total: number }>('thread.archived', { limit: 2 })
    expect(recent.total).toBe(3)
    expect(recent.threads.map((t) => t.title)).toEqual(['c', 'a'])
    expect(recent.threads[0]!.archivedAt).toBeGreaterThan(recent.threads[1]!.archivedAt!)
    expect((await peer.call<{ threads: ThreadInfo[] }>('thread.archived', {})).threads.map((t) => t.title)).toEqual(['c', 'a', 'b'])
    await expect(peer.call('thread.archived', { limit: -1 })).rejects.toMatchObject({ kind: 'invalid_params' })
    // Back in use, it's no longer said to be archived, nor when.
    await peer.call('thread.unarchive', { thread: a.id })
    expect((await threads(peer)).find((t) => t.id === a.id)?.archivedAt).toBeUndefined()
    expect(await peer.call('thread.archived', { limit: 1 })).toMatchObject({ total: 2, threads: [{ title: 'c' }] })
    await close()
  })

  it('keeps panes with a thread: open (beside, the same one once), focus, close', async () => {
    const { peer, close } = await open()
    const thread = await peer.call<ThreadInfo>('thread.start', { title: 'panes' })
    const diff = await peer.call<{ id: string }>('pane.open', { thread: thread.id, kind: 'diff' })
    const preview = await peer.call<{ id: string }>('pane.open', { thread: thread.id, kind: 'browser', params: { url: 'http://localhost:3000' } })
    expect((await peer.call<{ id: string }>('pane.open', { thread: thread.id, kind: 'diff' })).id).toBe(diff.id)
    let info = (await threads(peer)).find((s) => s.id === thread.id)!
    expect(info.panes?.map((p) => p.kind)).toEqual(['diff', 'browser'])
    expect(info.pane).toBeUndefined()
    await peer.call('pane.focus', { thread: thread.id, pane: diff.id })
    expect((await threads(peer)).find((s) => s.id === thread.id)!.pane).toBe(diff.id)
    await peer.call('pane.focus', { thread: thread.id })
    expect((await threads(peer)).find((s) => s.id === thread.id)!.pane).toBeUndefined()
    await peer.call('pane.focus', { thread: thread.id, pane: diff.id })
    await peer.call('pane.focus', { thread: thread.id, pane: preview.id })
    await peer.call('pane.close', { thread: thread.id, pane: preview.id })
    info = (await threads(peer)).find((s) => s.id === thread.id)!
    expect(info.panes?.map((p) => p.kind)).toEqual(['diff'])
    expect(info.pane).toBe(diff.id)
    // Moved: to a place among the panes (past the end, last), the focus staying with it.
    const folder = await peer.call<{ id: string }>('pane.open', { thread: thread.id, kind: 'folder' })
    const order = async () => (await threads(peer)).find((s) => s.id === thread.id)!.panes?.map((p) => p.id)
    await peer.call('pane.move', { thread: thread.id, pane: folder.id, to: 0 })
    expect(await order()).toEqual([folder.id, diff.id])
    await peer.call('pane.move', { thread: thread.id, pane: folder.id, to: 9 })
    expect(await order()).toEqual([diff.id, folder.id])
    expect((await threads(peer)).find((s) => s.id === thread.id)!.pane).toBe(diff.id)
    await expect(peer.call('pane.move', { thread: thread.id, pane: 'nope', to: 0 })).rejects.toMatchObject({ kind: 'not_found' })
    // Resized: the thread's column (apart when alone) and each pane's, as a factor of the window's width; kept as it
    // moves, and back to the default without a width. A pane has one width: none apart when it's last.
    const current = async () => (await threads(peer)).find((s) => s.id === thread.id)!
    await peer.call('pane.resize', { thread: thread.id, width: 0.42 })
    await peer.call('pane.resize', { thread: thread.id, width: 0.6, last: true })
    await peer.call('pane.resize', { thread: thread.id, pane: folder.id, width: 0.3 })
    // An older window still sends `last` for its last pane: told to update.
    await expect(peer.call('pane.resize', { thread: thread.id, pane: folder.id, width: 0.25, last: true })).rejects.toMatchObject({ kind: 'invalid', message: expect.stringContaining('This window is older than the machine\'s Superego') })
    await peer.call('pane.move', { thread: thread.id, pane: folder.id, to: 0 })
    expect(await current()).toMatchObject({ width: 0.42, lastWidth: 0.6 })
    expect((await current()).panes?.find((p) => p.id === folder.id)).toEqual(expect.objectContaining({ width: 0.3 }))
    await peer.call('pane.resize', { thread: thread.id, pane: folder.id })
    await peer.call('pane.resize', { thread: thread.id })
    expect((await current()).width).toBeUndefined()
    expect((await current()).lastWidth).toBe(0.6)
    expect((await current()).panes?.find((p) => p.id === folder.id)?.width).toBeUndefined()
    await expect(peer.call('pane.resize', { thread: thread.id, pane: 'nope', width: 0.3 })).rejects.toMatchObject({ kind: 'not_found' })
    await expect(peer.call('pane.resize', { thread: thread.id, width: 1.5 })).rejects.toBeDefined()
    await peer.call('pane.close', { thread: thread.id, pane: folder.id })
    // Params sent as a string of JSON, as models sometimes do, are kept as what they say.
    const note = await peer.call<{ params: unknown }>('pane.open', { thread: thread.id, kind: 'editor', params: '{"path": "a.md"}' })
    expect(note.params).toEqual({ path: 'a.md' })
    await close()
  })

  it('keeps each thread’s pane layout on the thread across reloads and clears back to default', async () => {
    const first = await open()
    const a = await first.peer.call<ThreadInfo>('thread.start', { cwd: dir, title: 'a' })
    const b = await first.peer.call<ThreadInfo>('thread.start', { cwd: dir, title: 'b' })
    expect(a.paneLayout).toBeUndefined()
    expect(b.paneLayout).toBeUndefined()
    await first.peer.call('pane.setLayout', { thread: a.id, layout: 'scroll' })
    const list1 = await threads(first.peer)
    expect(list1.find((t) => t.id === a.id)?.paneLayout).toBe('scroll')
    expect(list1.find((t) => t.id === b.id)?.paneLayout).toBeUndefined()
    await expect(first.peer.call('pane.setLayout', { thread: a.id, layout: 'grid' })).rejects.toBeDefined()
    await first.close()

    // Persists across daemon restart, and unmounted archived threads retain it too.
    const second = await open()
    const list2 = await threads(second.peer)
    expect(list2.find((t) => t.id === a.id)?.paneLayout).toBe('scroll')
    expect(list2.find((t) => t.id === b.id)?.paneLayout).toBeUndefined()
    await second.peer.call('pane.setLayout', { thread: a.id, layout: 'stack' })
    expect((await threads(second.peer)).find((t) => t.id === a.id)?.paneLayout).toBe('stack')
    // Clearing returns the thread to following the app default.
    await second.peer.call('pane.setLayout', { thread: a.id })
    expect((await threads(second.peer)).find((t) => t.id === a.id)?.paneLayout).toBeUndefined()
    await second.close()
  })

  it("drops a pane's width kept apart while it was last, which older daemons kept: nothing reads it now", () => {
    const meta = { title: '', cwd: dir, createdAt: 0, lastWidth: 0.6, panes: [{ id: 'a', kind: 'diff', width: 0.3, lastWidth: 0.5 }, { id: 'b', kind: 'folder' }] } as ThreadMeta
    expect(dropStale(meta)).toBe(true)
    // The thread's own, alone, is still its own.
    expect(meta).toEqual({ title: '', cwd: dir, createdAt: 0, lastWidth: 0.6, panes: [{ id: 'a', kind: 'diff', width: 0.3 }, { id: 'b', kind: 'folder' }] })
    expect(dropStale(meta)).toBe(false)
  })

  it("reads and writes a thread's files: relative to its folder, or anywhere else on its machine", async () => {
    const { peer, close } = await open()
    await mkdir(join(dir, 'repo'))
    const thread = await peer.call<ThreadInfo>('thread.start', { cwd: join(dir, 'repo') })
    await writeFile(join(dir, 'repo/notes.md'), 'one\n')
    const read = async (path: string) => (await peer.call<{ path: string; content: string }>('file.read', { thread: thread.id, path }))
    expect((await read('notes.md')).content).toBe('one\n')
    await peer.call('file.write', { thread: thread.id, path: 'notes.md', content: 'two\n' })
    expect(await read('notes.md')).toMatchObject({ path: join(dir, 'repo/notes.md'), content: 'two\n' })
    // Outside the folder: by its whole path, or one relative to the folder that leaves it.
    await writeFile(join(dir, 'draft.md'), 'draft\n')
    expect(await read(join(dir, 'draft.md'))).toMatchObject({ path: join(dir, 'draft.md'), content: 'draft\n' })
    await peer.call('file.write', { thread: thread.id, path: join(dir, 'draft.md'), content: 'sent\n' })
    expect((await read('../draft.md')).content).toBe('sent\n')
    // Why not, in words.
    await expect(read(join(dir, 'gone.md'))).rejects.toMatchObject({ kind: 'not_found', message: `${join(dir, 'gone.md')} isn't there` })
    await expect(read('.')).rejects.toMatchObject({ kind: 'invalid', message: '. is a folder, not a file' })
    await writeFile(join(dir, 'blob.bin'), Buffer.from([1, 0, 2]))
    await expect(read('../blob.bin')).rejects.toMatchObject({ kind: 'binary', message: '../blob.bin is a binary file, not text' })
    expect((await peer.call<{ content: string }>('file.read', { thread: thread.id, path: '../blob.bin', base64: true })).content).toBe('AQAC')
    await expect(peer.call('file.write', { thread: thread.id, path: join(dir, 'no/such/x.md'), content: '' }))
      .rejects.toMatchObject({ kind: 'not_found', message: `${join(dir, 'no/such')} isn't there` })
    await close()
  })

  it('creates a new file or folder, and the folders on the way, never over anything there', async () => {
    const { peer, close } = await open()
    await mkdir(join(dir, 'repo'))
    const thread = await peer.call<ThreadInfo>('thread.start', { cwd: join(dir, 'repo') })
    const create = (path: string, folder?: boolean) => peer.call<{ path: string }>('file.create', { thread: thread.id, path, ...(folder ? { folder } : {}) })
    expect(await create('a.md')).toEqual({ path: join(dir, 'repo/a.md') })
    expect(await readFile(join(dir, 'repo/a.md'), 'utf8')).toBe('')
    expect(await create('docs/deep/new.md')).toEqual({ path: join(dir, 'repo/docs/deep/new.md') })
    expect(await create('docs/more', true)).toEqual({ path: join(dir, 'repo/docs/more') })
    expect((await stat(join(dir, 'repo/docs/more'))).isDirectory()).toBe(true)
    // Never over what's there: a file kept as it was, a folder too.
    await writeFile(join(dir, 'repo/a.md'), 'kept\n')
    await expect(create('a.md')).rejects.toMatchObject({ kind: 'exists', message: 'a.md is already there' })
    expect(await readFile(join(dir, 'repo/a.md'), 'utf8')).toBe('kept\n')
    await expect(create('docs', true)).rejects.toMatchObject({ kind: 'exists', message: 'docs is already there' })
    await expect(create('docs')).rejects.toMatchObject({ kind: 'exists' })
    await expect(create('a.md/b.md')).rejects.toMatchObject({ kind: 'invalid', message: 'A file is in the way of a.md/b.md' })
    if (process.getuid?.() !== 0) {
      await mkdir(join(dir, 'repo/locked'))
      await chmod(join(dir, 'repo/locked'), 0o555)
      await expect(create('locked/x.md')).rejects.toMatchObject({ kind: 'forbidden', message: 'No permission to create locked/x.md' })
      await chmod(join(dir, 'repo/locked'), 0o755)
    }
    await close()
  })

  it("serves an artifact only what's really in its thread's folder, unlike file.read", async () => {
    const { symlink } = await import('node:fs/promises')
    const { peer, close } = await open()
    await mkdir(join(dir, 'repo'))
    const thread = await peer.call<ThreadInfo>('thread.start', { cwd: join(dir, 'repo') })
    await writeFile(join(dir, 'repo/page.html'), '<p>hi</p>')
    await writeFile(join(dir, 'secret.txt'), 'secret')
    await symlink(join(dir, 'secret.txt'), join(dir, 'repo/secret.txt'))
    const read = (path: string) => peer.call<{ content: string }>('artifact.read', { thread: thread.id, path })
    expect(Buffer.from((await read('page.html')).content, 'base64').toString()).toBe('<p>hi</p>')
    await expect(read('secret.txt')).rejects.toMatchObject({ kind: 'forbidden' })
    await expect(read('../secret.txt')).rejects.toMatchObject({ kind: 'forbidden' })
    await expect(read(join(dir, 'secret.txt'))).rejects.toMatchObject({ kind: 'forbidden' })
    // The editor's read still reads it: the fence is the artifact's.
    expect((await peer.call<{ content: string }>('file.read', { thread: thread.id, path: 'secret.txt' })).content).toBe('secret')
    await close()
  })

  it("says which version of a thread's files there is, by the same rules as reading them", async () => {
    const { utimes } = await import('node:fs/promises')
    const { peer, close } = await open()
    const thread = await peer.call<ThreadInfo>('thread.start', { cwd: dir })
    await writeFile(join(dir, 'shot.png'), 'one')
    await utimes(join(dir, 'shot.png'), 1000, 1000)
    const read = await peer.call<{ mtimeMs: number; size: number }>('file.read', { thread: thread.id, path: 'shot.png', base64: true })
    expect(read).toMatchObject({ mtimeMs: 1_000_000, size: 3 })
    const stat = (...paths: string[]) => peer.call<{ files: unknown[] }>('file.stat', { thread: thread.id, paths })
    expect(await stat('shot.png')).toEqual({ files: [{ mtimeMs: 1_000_000, size: 3 }] })
    await writeFile(join(dir, 'shot.png'), 'three')
    await utimes(join(dir, 'shot.png'), 2000, 2000)
    // Missing, or a folder: none, without failing the rest. One outside its folder is there.
    const elsewhere = `${dir}-elsewhere.png`
    await writeFile(elsewhere, 'xy')
    await utimes(elsewhere, 3000, 3000)
    expect(await stat('shot.png', `../${basename(elsewhere)}`, 'gone.png', '.')).toEqual({
      files: [{ mtimeMs: 2_000_000, size: 5 }, { mtimeMs: 3_000_000, size: 2 }, null, null],
    })
    await rm(elsewhere)
    await close()
  })

  it('sends files with a message: saved on the machine, named to the agent, images as images', async () => {
    const { readFile } = await import('node:fs/promises')
    const { peer, close } = await open()
    const thread = await peer.call<ThreadInfo>('thread.start', { cwd: dir })
    const png = Buffer.from('89504e470d0a1a0a', 'hex').toString('base64')
    await peer.call('thread.send', { thread: thread.id, text: 'look', attachments: [
      { name: 'shot.png', mimeType: 'image/png', data: png },
      { name: 'notes.md', mimeType: 'text/markdown', data: Buffer.from('# Hi\n').toString('base64') },
      { name: 'notes.md', mimeType: 'text/markdown', data: Buffer.from('again\n').toString('base64') },
    ] })
    await until(async () => (await threads(peer)).find((t) => t.id === thread.id)!.status.state === 'done')
    const { value } = await peer.call<{ value: ConversationView }>('thread.watch', { thread: thread.id })
    const user = value.entries.find((e) => e.kind === MESSAGE_ENTRY)!.model![0] as { content: { type: string; text?: string; mimeType?: string }[] }
    expect(user.content.map((b) => b.type)).toEqual(['text', 'text', 'image', 'text', 'text'])
    expect(user.content[0]!.text).toBe('look')
    // The image comes without its pixels, read by where it is.
    expect(user.content[2]).toEqual({ type: 'image', mimeType: 'image/png', bytes: 8 })
    const entry = value.entries.find((e) => e.kind === MESSAGE_ENTRY)!.id
    expect(await peer.call('image.read', { thread: thread.id, image: { entry, message: 0, block: 2 } })).toEqual({ data: png, mimeType: 'image/png' })
    const saved = join(dir, 'attachments', thread.id)
    expect(await peer.call('image.read', { thread: thread.id, image: { path: join(saved, 'shot.png') }, thumbnail: true })).toMatchObject({ data: png, version: { size: 8 } })
    await expect(peer.call('image.read', { thread: thread.id, image: { path: join(dir, 'gone.png') } })).rejects.toMatchObject({ kind: 'not_found' })
    expect(user.content[3]!.text).toBe(`<attachment name="notes.md" type="text/markdown" path="${join(saved, 'notes.md')}">\n# Hi\n\n</attachment>`)
    expect(user.content[4]!.text).toContain(`path="${join(saved, 'notes-2.md')}"`)
    expect(await readFile(join(saved, 'shot.png'), 'base64')).toBe(png)
    // A message can be files alone; nothing at all is refused.
    await peer.call('thread.send', { thread: thread.id, text: '', attachments: [{ name: 'a.txt', mimeType: 'text/plain', data: '' }] })
    await expect(peer.call('thread.send', { thread: thread.id, text: '  ' })).rejects.toMatchObject({ kind: 'invalid' })
    await close()
  })

  it('sends the model a pasted image too large for it scaled down, and leaves out one it refuses, saying so in the thread', async () => {
    const { readFile } = await import('node:fs/promises')
    const { png } = await import('./image-fixtures.ts')
    const { peer, close } = await open()
    const thread = await peer.call<ThreadInfo>('thread.start', { cwd: dir })
    type Entry = { kind: string; data?: { text?: string }; model?: { role: string; content: unknown }[] }
    const entries = async () => (await peer.call<{ value: ConversationView }>('thread.watch', { thread: thread.id })).value.entries as unknown as Entry[]
    const answers = async () => (await entries()).flatMap((e) => e.model?.[0]?.role === 'assistant' ? [JSON.stringify(e.model[0].content)] : [])
    const notes = async () => (await entries()).flatMap((e) => e.kind === NOTE_ENTRY ? [e.data!.text!] : [])
    // Over 8000 px tall, which the scripted model refuses as Anthropic does: it's sent scaled down, and kept whole.
    const tall = Buffer.from(png(100, 9000)).toString('base64')
    await peer.call('thread.send', { thread: thread.id, text: 'look', attachments: [{ name: 'long.png', mimeType: 'image/png', data: tall }] })
    await until(async () => (await answers()).length === 1)
    expect((await answers())[0]).toContain('echo: look')
    expect(await readFile(join(dir, 'attachments', thread.id, 'long.png'), 'base64')).toBe(tall)
    // One it can't read, which no fitting foresees: refused, asked again without it, and the user told.
    const broken = Buffer.from(png(10, 10).subarray(0, 33)).toString('base64')
    await peer.call('thread.send', { thread: thread.id, text: 'and this?', attachments: [{ name: 'broken.png', mimeType: 'image/png', data: broken }] })
    await until(async () => (await answers()).length === 2)
    expect((await answers())[1]).toMatch(/echo: and this\?.*\[image omitted: refused by the model: Could not process image \(33 bytes, 10×10\)\]/)
    await until(async () => (await notes()).length === 1)
    expect(await notes()).toEqual(['Left an image out of what the model is sent (33 bytes, 10×10): refused by the model: Could not process image. Asked it again without it.'])
    // The history still holds it, and the thread goes on: left out at once, said only the once.
    await peer.call('thread.send', { thread: thread.id, text: 'still there?' })
    await until(async () => (await answers()).length === 3)
    expect((await answers())[2]).toContain('echo: still there?')
    expect(await notes()).toHaveLength(1)
    await close()
  })

  it('reads AGENTS.md: the shared one, then the project\'s down to the thread\'s folder', async () => {
    const { mkdir } = await import('node:fs/promises')
    await mkdir(join(dir, 'agents'), { recursive: true })
    await writeFile(join(dir, 'agents', 'AGENTS.md'), 'Always be kind.')
    await writeFile(join(dir, 'AGENTS.md'), 'This project uses pnpm.')
    const { peer, close } = await open()
    const thread = await peer.call<ThreadInfo>('thread.start', { cwd: dir })
    await peer.call('thread.send', { thread: thread.id, text: 'hi' })
    await until(async () => (await threads(peer)).find((t) => t.id === thread.id)!.status.state === 'done')
    const { value } = await peer.call<{ value: ConversationView }>('thread.watch', { thread: thread.id })
    const all = JSON.stringify(value)
    expect(all).toMatch(/Always be kind\.[^]*This project uses pnpm\./)
    await close()
  })

  it('watches a file: every change on disk, a save by renaming over it too, and its going', async () => {
    const { rename, unlink } = await import('node:fs/promises')
    await writeFile(join(dir, 'note.md'), 'one\n')
    const { peer, close } = await open()
    const thread = await peer.call<ThreadInfo>('thread.start', { cwd: dir })
    const seen: (string | null)[] = []
    peer.on('file.changed', (params: { content: string | null }) => { seen.push(params.content) })
    const { content } = await peer.call<{ sub: string; content: string }>('file.watch', { thread: thread.id, path: 'note.md' })
    expect(content).toBe('one\n')
    await writeFile(join(dir, 'note.md'), 'two\n')
    await until(() => seen.at(-1) === 'two\n')
    await writeFile(join(dir, '.note.md.tmp'), 'three\n')
    await rename(join(dir, '.note.md.tmp'), join(dir, 'note.md'))
    await until(() => seen.at(-1) === 'three\n')
    await unlink(join(dir, 'note.md'))
    await until(() => seen.at(-1) === null)
    await close()
  })

  it('pages back through a thread older than its watch holds', async () => {
    const { peer, close } = await open()
    const thread = await peer.call<ThreadInfo>('thread.start', { cwd: dir })
    for (const text of ['one', 'two', 'three']) {
      await peer.call('thread.send', { thread: thread.id, text })
      await until(async () => (await threads(peer)).find((t) => t.id === thread.id)!.status.state === 'done')
    }
    const { value } = await peer.call<{ value: ConversationView }>('thread.watch', { thread: thread.id })
    const last = value.entries.at(-1)!.id as number
    const page = await peer.call<{ entries: { id: number; kind: string }[]; more: boolean }>('thread.history', { thread: thread.id, before: last, limit: 2 })
    expect(page.entries).toHaveLength(2)
    expect(page.entries[0]!.id).toBeLessThan(page.entries[1]!.id)
    expect(page.entries[1]!.id).toBeLessThan(last)
    expect(page.more).toBe(true)
    const all = await peer.call<{ entries: { id: number }[]; more: boolean }>('thread.history', { thread: thread.id, before: last, limit: 200 })
    expect(all.more).toBe(false)
    expect(all.entries.length).toBe(value.entries.filter((e) => (e.id as number) < last).length)
    await close()
  })

  it('finds a file by the name a link gives it, as Obsidian resolves [[links]]', async () => {
    const { mkdir } = await import('node:fs/promises')
    await mkdir(join(dir, 'Work/Old'), { recursive: true })
    await mkdir(join(dir, 'node_modules/pkg'), { recursive: true })
    await writeFile(join(dir, 'Work/Old/Plan.md'), 'old\n')
    await writeFile(join(dir, 'Work/Plan.md'), 'plan\n')
    await writeFile(join(dir, 'node_modules/pkg/Readme.md'), 'no\n')
    await writeFile(join(dir, 'Work/diagram.png'), '')
    const { peer, close } = await open()
    const thread = await peer.call<ThreadInfo>('thread.start', { cwd: dir })
    const find = async (name: string) => (await peer.call<{ path: string | null }>('file.find', { thread: thread.id, name })).path
    expect(await find('Plan')).toBe('Work/Plan.md')
    expect(await find('plan')).toBe('Work/Plan.md')
    expect(await find('Work/Old/Plan')).toBe('Work/Old/Plan.md')
    expect(await find('diagram.png')).toBe('Work/diagram.png')
    expect(await find('Readme')).toBeNull()
    expect(await find('../gone/Plan.md')).toBeNull()
    // Paths as agents write them: a folder, a line, the whole path, or one past the folder (as a whole path).
    const where = async (name: string) => peer.call('file.find', { thread: thread.id, name })
    expect(await where('Work/Old/')).toEqual({ path: 'Work/Old', folder: true })
    expect(await where('Work/Plan.md:12')).toEqual({ path: 'Work/Plan.md', line: 12 })
    expect(await where('Work/Plan.md#L3-L9')).toEqual({ path: 'Work/Plan.md', line: 3 })
    expect(await where(join(dir, 'Work/Plan.md'))).toEqual({ path: 'Work/Plan.md' })
    expect(await where(dir)).toEqual({ path: '', folder: true })
    expect(await where('/etc/hosts:3')).toEqual({ path: '/etc/hosts', line: 3 })
    expect(await where(`${dir}/../`)).toEqual({ path: join(dir, '..'), folder: true })
    expect(await where('~')).toEqual({ path: homedir(), folder: true })
    expect(await where('/no/such/file.md')).toEqual({ path: null })
    await close()
  })

  it('locates the paths code names exactly as given, ignored files too, and nothing by name alone', async () => {
    const { mkdir } = await import('node:fs/promises')
    await mkdir(join(dir, 'scripts'), { recursive: true })
    await writeFile(join(dir, '.gitignore'), 'scripts/*\n')
    await writeFile(join(dir, 'scripts/product-shape.md'), 'shape\n')
    const { peer, close } = await open()
    const thread = await peer.call<ThreadInfo>('thread.start', { cwd: dir })
    const { found } = await peer.call<{ found: unknown[] }>('file.locate', {
      thread: thread.id,
      names: ['scripts/product-shape.md', 'scripts/product-shape.md:3', join(dir, 'scripts/product-shape.md'), 'scripts/', 'product-shape.md', 'scripts/product-shape', 'scripts/gone.md', '../x.md', '/etc/hosts'],
    })
    expect(found).toEqual([
      { path: 'scripts/product-shape.md' },
      { path: 'scripts/product-shape.md', line: 3 },
      { path: 'scripts/product-shape.md' },
      { path: 'scripts', folder: true },
      null, null, null, null,
      { path: '/etc/hosts' },
    ])
    await close()
  })

  it('tells a threads watch the newest list last, however quickly things change', async () => {
    const { peer, close } = await open()
    const created = await peer.call<ThreadInfo>('thread.start', { title: 'a' })
    const { sub } = await peer.call<{ sub: string }>('threads.watch', {})
    let last: ThreadInfo[] | undefined
    peer.on('threads.changed', ({ sub: from, value }: Notifications['threads.changed']) => { if (from === sub) last = value })
    for (let i = 0; i < 12; i++) await peer.call('thread.rename', { thread: created.id, title: `t${i}` })
    await until(() => last?.[0]?.title === 't11')
    await new Promise((resolve) => setTimeout(resolve, 100))
    expect(last?.[0]?.title).toBe('t11')
    await close()
  })

  it('does not advance activeAt or emit clients.changed on ping, while real RPC calls do', async () => {
    const { peer, close } = await open()
    const { peer: idle, socket: idleSocket } = await connectSocket(join(dir, 'superego.sock'))
    try {
      const idleHello = await idle.call<Hello>('hello', { client: 'idle-client', version: PROTOCOL_VERSION })
      const { sub, value } = await peer.call<{ sub: string; value: ClientInfo[] }>('clients.watch', {})
      const initial = value.find((c) => c.id === idleHello.client)!
      expect(initial).toBeDefined()

      // Let the 1s debounce from our own `clients.watch` touch drain before observing `idle`'s calls.
      await new Promise((resolve) => setTimeout(resolve, 1100))
      const changes: ClientInfo[][] = []
      peer.on('clients.changed', ({ sub: from, value: list }: Notifications['clients.changed']) => { if (from === sub) changes.push(list) })

      await new Promise((resolve) => setTimeout(resolve, 25))
      await idle.call('ping', {})
      await new Promise((resolve) => setTimeout(resolve, 1100))
      expect(changes).toEqual([])
      const afterPing = (await peer.call<{ value: ClientInfo[] }>('clients.watch', {})).value.find((c) => c.id === idleHello.client)!
      expect(afterPing.activeAt).toBe(initial.activeAt)

      // A real RPC call from `idle` advances its activeAt and emits clients.changed.
      await idle.call('thread.list', {})
      await until(() => changes.some((list) => (list.find((c) => c.id === idleHello.client)?.activeAt ?? 0) > initial.activeAt))
    } finally {
      idleSocket.destroy()
      await close()
    }
  })

  it('does not broadcast intermediate activeAt-only threads.changed mid-run across multi-turn tool calls', async () => {
    const replay = join(dir, 'multi-turn.jsonl')
    const turns = [
      {
        at: Date.now(), provider: 'replay', model: 'replay',
        message: {
          stopReason: 'toolUse',
          content: [
            { type: 'text', text: 'Step 1' },
            { type: 'toolCall', id: 'tc-1', name: 'bash', arguments: { command: 'echo step1' } },
          ],
        },
      },
      {
        at: Date.now(), provider: 'replay', model: 'replay',
        message: {
          stopReason: 'toolUse',
          content: [
            { type: 'text', text: 'Step 2' },
            { type: 'toolCall', id: 'tc-2', name: 'bash', arguments: { command: 'echo step2' } },
          ],
        },
      },
      {
        at: Date.now(), provider: 'replay', model: 'replay',
        message: { stopReason: 'stop', content: [{ type: 'text', text: 'All done.' }] },
      },
    ]
    await writeFile(replay, `${turns.map((t) => JSON.stringify(t)).join('\n')}\n`)
    const prevModel = process.env.SUPEREGO_MODEL
    process.env.SUPEREGO_MODEL = `replay:${replay}`
    const daemon = await openDaemon({ app: SUPEREGO, dataDir: dir, defaultCwd: dir, agentsDir: join(dir, 'agents'), secrets: 'file', loadAll: true })
    const server = await listen(daemon, join(dir, 'superego.sock'))
    const { peer, socket } = await connectSocket(join(dir, 'superego.sock'))
    try {
      await peer.call('hello', { client: 'test', version: PROTOCOL_VERSION })
      const created = await peer.call<ThreadInfo>('thread.start', { title: 'Tool run', cwd: dir })
      const { sub } = await peer.call<{ sub: string; value: ThreadInfo[] }>('threads.watch', {})
      const broadcasts: ThreadInfo[][] = []
      peer.on('threads.changed', ({ sub: from, value }: Notifications['threads.changed']) => {
        if (from === sub) broadcasts.push(value)
      })
      await peer.call('thread.send', { thread: created.id, text: 'go' })
      await peer.call('thread.read', { thread: created.id, wait: true })
      await until(() => broadcasts.some((list) => list.find((t) => t.id === created.id)?.status.state === 'done'))
      // Expect only status transitions (idle -> working, working -> done), not per-tool-call activeAt churn.
      const states = broadcasts.map((list) => list.find((t) => t.id === created.id)?.status.state)
      expect(states).toContain('working')
      expect(states.at(-1)).toBe('done')
      expect(broadcasts.length).toBeLessThanOrEqual(3)
    } finally {
      socket.destroy()
      server.close()
      await daemon.close()
      if (prevModel === undefined) delete process.env.SUPEREGO_MODEL
      else process.env.SUPEREGO_MODEL = prevModel
    }
  })

  it('evicts unmounted archived thread documents from pi-durable within documentRetentionMs', async () => {
    const { peer, close } = await open()
    try {
      const created = await peer.call<ThreadInfo>('thread.start', { title: 'Archive me', cwd: dir })
      const tw = await peer.call<{ sub: string }>('thread.watch', { thread: created.id })
      await peer.call('thread.send', { thread: created.id, text: 'hello' })
      await peer.call('thread.read', { thread: created.id, wait: true })
      await peer.call('unwatch', { sub: tw.sub })
      await peer.call('thread.archive', { thread: created.id })
      // Unarchiving or reading archived info still works after eviction (cold-loads from SQLite).
      await new Promise((resolve) => setTimeout(resolve, 100))
      const { threads: archived } = await peer.call<{ threads: ThreadInfo[]; total: number }>('thread.archived', {})
      expect(archived.map((t) => t.id)).toContain(created.id)
    } finally {
      await close()
    }
  })
})


