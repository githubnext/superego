// Antigravity Agent threads end to end, on a fake `agy` (fake-agy.mjs): a daemon with the extension and a profile that
// picks it. Its turns (streamed, kept, resumed), tool calls and what they ask, Stop, sign-in, the model menu and setup.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context'
import type { LiveState } from '@earendil-works/pi-durable'
import type { ModelCatalog, SettingsSnapshot, ThreadInfo } from '@superegotools/protocol'
import { defineDaemonExtension, type ToolCallRecord } from '@superegotools/daemon'
import { testDaemon, type TestDaemon } from '@superegotools/sdk/testing'
import { deferred } from '@superegotools/daemon/agent-runner'
import { AgyProcesses, type PermissionOutcome } from '../src/acp.ts'
import { antigravityAgent } from '../src/daemon.ts'
import { about, AGY, ANSWER, CHECK, KEPT, MAKE_PROFILE, RECONNECT, SECTION, SESSION_RECOVERY_KIND, SETTINGS, SIGN_IN, SIGNED_OUT, WAITING, type AgyCheck, type Approval, type Kept } from '../src/shared.ts'
import { turnTask } from '../src/turn.ts'
import { fakeAgy, type FakeAgy } from './fake.ts'

const profileOf = (antigravityAgent?: object, prompt?: string) => ({
  'profile.ts': `export default ${JSON.stringify({ agent: 'antigravity-agent', ...(antigravityAgent ? { antigravityAgent } : {}), ...(prompt ? { prompt } : {}) })}\n`,
})
/** Asks before commands, as Antigravity's `default` mode does (the machine's own is `auto`). */
const asking = profileOf({ mode: 'default' })

let fake: FakeAgy
let d: TestDaemon | undefined
let cwd: string
afterEach(async () => {
  await d?.close()
  d = undefined
  fake?.remove()
  if (cwd) rmSync(cwd, { recursive: true, force: true })
})

async function start({ signedIn = true, profile = profileOf(), idleMs, extensions = [] }: { signedIn?: boolean; profile?: Record<string, string>; idleMs?: number; extensions?: unknown[] } = {}) {
  fake = fakeAgy({ signedIn })
  cwd = mkdtempSync(join(tmpdir(), 'agy-work-'))
  d = await testDaemon({
    extensions: [antigravityAgent({ executable: async () => fake.path, ...(idleMs !== undefined ? { idleMs } : {}) }), ...extensions],
    profile,
  } as Parameters<typeof testDaemon>[0])
  // Once its first look at agy is done: a menu waits only so long for one.
  await (await d.watch<AgyCheck | null>(AGY)).until((check) => check !== null, 'agy looked at')
  return d
}
const live = async (thread: string) => (await d!.call<{ value: { docs: Record<string, unknown> } }>('thread.watch', { thread })).value.docs['pi.live'] as LiveState | undefined
/** Send without waiting for the run: the approval it waits on. */
async function asked(thread: ThreadInfo, text: string) {
  const waiting = await d!.watch<Approval[]>(WAITING, { scope: thread.id })
  await d!.call('thread.send', { thread: thread.id, text })
  const [approval] = await waiting.until((list) => list.length > 0, 'an approval')
  return { approval: approval!, waiting }
}

describe('a turn', () => {
  it('streams thinking and text, keeps them with the turn\'s usage, and goes on in the same session', async () => {
    await start({ profile: profileOf(undefined, 'Speak plainly.') })
    const thread = await d!.thread(undefined, { cwd })
    const done = await d!.send(thread, 'Say hi')
    expect(done.status).toMatchObject({ state: 'done', msg: 'Hello there' })
    const transcript = await d!.transcript(thread)
    expect(transcript).toContain('"provider":"antigravity-agent"')
    expect(transcript).toContain('"thinking":"Thinking it over"')
    expect(transcript).toContain('"input":100')
    // A new session in its folder, Superego's part of the prompt appended, the profile's instructions with it.
    const [created] = fake.calls('session/new')
    expect(created).toMatchObject({ cwd, mcpServers: [expect.objectContaining({ name: 'superego' })] })
    expect(created._meta.antigravity.systemPrompt.append).toContain('Superego thread')
    expect(created._meta.antigravity.systemPrompt.append).toContain('Speak plainly.')
    // The machine's mode (auto), set as it isn't the session's.
    expect(fake.calls('session/set_config_option')).toEqual([{ sessionId: created && expect.any(String), configId: 'mode', value: 'auto' }])
    expect(fake.calls('initialize')[0].clientInfo).toEqual({ name: 'superego', version: about.version })

    // The next turn: the same agy, the same session, nothing set again.
    expect((await d!.send(thread, 'Count')).status.msg).toBe('Turn 2 of this session')
    expect(fake.spawns()).toBe(1)
    expect(fake.calls('session/new')).toHaveLength(1)
    expect(fake.calls('session/set_config_option')).toHaveLength(1)
    // What the thread keeps: its session, model, context and title.
    const kept = await d!.watch<Kept>(KEPT, { scope: thread.id })
    expect(kept.value).toMatchObject({ sessionId: expect.stringMatching(/^session-/), model: 'gemini-4-hydrogen', effort: 'high', context: { tokens: 1234, max: 1048576 }, title: 'A fake session', tier: 'Antigravity Starter Quota' })
    expect(await d!.info(thread)).toMatchObject({ model: 'Gemini 4 Hydrogen', thinking: 'high', provider: 'google', agent: { kind: 'antigravity-agent' } })
  })

  it('resumes its session in a new agy once the last one went idle, retries transport failures, and asks before starting fresh', async () => {
    await start({ idleMs: 50 })
    const thread = await d!.thread(undefined, { cwd })
    expect((await d!.send(thread, 'Count')).status.msg).toBe('Turn 1 of this session')
    await d!.until(() => fake.log().filter((m) => m.method === 'session/prompt').length === 1 && fake.spawns() === 1)
    await new Promise((r) => setTimeout(r, 300))
    expect((await d!.send(thread, 'Count')).status.msg).toBe('Turn 2 of this session')
    expect(fake.spawns()).toBe(2)
    expect(fake.calls('session/resume')).toEqual([{ sessionId: fake.calls('session/new')[0] && expect.any(String), cwd, mcpServers: [expect.objectContaining({ name: 'superego' })] }])
    expect(fake.calls('session/new')).toHaveLength(1)

    // Transient transport failure on resume: automatically retried once on a fresh process without losing the session.
    await new Promise((r) => setTimeout(r, 300))
    writeFileSync(join(fake.dir, 'fail-resume-once'), '')
    expect((await d!.send(thread, 'Count')).status.msg).toBe('Turn 3 of this session')
    expect(fake.calls('session/new')).toHaveLength(1)

    // Missing session: does NOT silently start a new session — asks Retry or Start fresh.
    const saved = readFileSync(join(fake.dir, 'sessions.json'), 'utf8')
    rmSync(join(fake.dir, 'sessions.json'))
    await new Promise((r) => setTimeout(r, 300))
    const { approval: retryPrompt, waiting } = await asked(thread, 'Count')
    expect(retryPrompt).toMatchObject({ kind: SESSION_RECOVERY_KIND, tool: 'session/resume', title: "Couldn't resume Antigravity session" })
    expect(fake.calls('session/new')).toHaveLength(1)

    // Restoring the session and picking Retry preserves the same session.
    writeFileSync(join(fake.dir, 'sessions.json'), saved)
    await d!.dispatch(ANSWER, { id: retryPrompt.id, choice: 'allow' })
    await waiting.until((list) => list.length === 0, 'recovery answered')
    expect((await d!.idle(thread)).status.msg).toBe('Turn 4 of this session')
    expect(fake.calls('session/new')).toHaveLength(1)

    // Missing session again, and user explicitly picks Start fresh: starts a new session on a clean process and clears stale KEPT metadata.
    rmSync(join(fake.dir, 'sessions.json'))
    await new Promise((r) => setTimeout(r, 300))
    const spawnsBeforeFresh = fake.spawns()
    const { approval: freshPrompt, waiting: waiting2 } = await asked(thread, 'Quiet')
    expect(freshPrompt.kind).toBe(SESSION_RECOVERY_KIND)
    // Process that failed session/resume with -32603 is retired; Start fresh spawns a clean one.
    const spawnsDuringPrompt = fake.spawns()
    expect(spawnsDuringPrompt).toBe(spawnsBeforeFresh + 1)
    await d!.dispatch(ANSWER, { id: freshPrompt.id, choice: 'deny' })
    await waiting2.until((list) => list.length === 0, 'start fresh answered')
    expect((await d!.idle(thread)).status.msg).toBe('Quiet turn 1')
    expect(fake.spawns()).toBe(spawnsDuringPrompt + 1)
    expect(fake.calls('session/new')).toHaveLength(2)
    expect(await d!.transcript(thread)).toContain('Turn 4 of this session')
    const keptAfterFresh = await d!.watch<Kept>(KEPT, { scope: thread.id })
    expect(keptAfterFresh.value.context).toBeUndefined()
    expect(keptAfterFresh.value.title).toBeUndefined()
  })

  it('starts a clean process and clears stale KEPT context/title when the thread is reset', async () => {
    const resetter = defineDaemonExtension({
      name: 'resetter',
      setup(superego) {
        superego.method('resetter.reset', async ({ thread }) => {
          const conv = await superego.threads.conversation(String(thread))
          await conv.reset(undefined, BACKGROUND_CONTEXT)
          return null
        })
      },
    })
    await start({ idleMs: 60_000, extensions: [resetter] })
    const thread = await d!.thread(undefined, { cwd })
    expect((await d!.send(thread, 'Count')).status.msg).toBe('Turn 1 of this session')
    const kept = await d!.watch<Kept>(KEPT, { scope: thread.id })
    expect(kept.value).toMatchObject({ context: { tokens: 1234, max: 1048576 }, title: 'A fake session' })
    const firstSession = kept.value.sessionId
    expect(fake.spawns()).toBe(1)

    // Reset the thread (changes head) while the old agy process is still warm.
    await d!.call('resetter.reset', { thread: thread.id })
    expect((await d!.send(thread, 'Quiet')).status.msg).toBe('Quiet turn 1')
    // Must spawn a clean process (head is part of the process key) and start a new session.
    expect(fake.spawns()).toBe(2)
    expect(fake.calls('session/new')).toHaveLength(2)
    expect(kept.value.sessionId).not.toBe(firstSession)
    expect(kept.value.context).toBeUndefined()
    expect(kept.value.title).toBeUndefined()
  })

  it('routes initialize failure during automatic resume retry to human recovery without looping', async () => {
    await start({ idleMs: 50 })
    const thread = await d!.thread(undefined, { cwd })
    expect((await d!.send(thread, 'Count')).status.msg).toBe('Turn 1 of this session')
    await new Promise((r) => setTimeout(r, 300))

    // Resume hits transport failure -> 1 automatic retry -> automatic retry fails initialize -> asks human (no infinite loop).
    writeFileSync(join(fake.dir, 'fail-resume-once'), '')
    writeFileSync(join(fake.dir, 'fail-init-once'), '')
    const { approval, waiting } = await asked(thread, 'Count')
    expect(approval.kind).toBe(SESSION_RECOVERY_KIND)
    expect(fake.calls('session/new')).toHaveLength(1)

    // Human picks Retry -> spawns a clean process and resumes Turn 2.
    await d!.dispatch(ANSWER, { id: approval.id, choice: 'allow' })
    await waiting.until((list) => list.length === 0, 'recovery answered')
    expect((await d!.idle(thread)).status.msg).toBe('Turn 2 of this session')
    expect(fake.calls('session/new')).toHaveLength(1)
  })

  it('stopping during session recovery leaves the stored session intact without creating a new one', async () => {
    await start({ idleMs: 50 })
    const thread = await d!.thread(undefined, { cwd })
    expect((await d!.send(thread, 'Count')).status.msg).toBe('Turn 1 of this session')
    const saved = readFileSync(join(fake.dir, 'sessions.json'), 'utf8')
    rmSync(join(fake.dir, 'sessions.json'))
    await new Promise((r) => setTimeout(r, 300))
    const { waiting } = await asked(thread, 'Count')
    await d!.call('thread.stop', { thread: thread.id })
    await waiting.until((list) => list.length === 0, 'recovery withdrawn')
    await d!.idle(thread)
    expect(fake.calls('session/new')).toHaveLength(1)
    // Restoring the session lets the next send resume Turn 2 of the original session.
    writeFileSync(join(fake.dir, 'sessions.json'), saved)
    expect((await d!.send(thread, 'Count')).status.msg).toBe('Turn 2 of this session')
    expect(fake.calls('session/new')).toHaveLength(1)
  })

  it('skips private systemPrompt.append metadata when the server does not advertise it', async () => {
    await start({ profile: profileOf(undefined, 'Speak plainly.') })
    writeFileSync(join(fake.dir, 'no-prompt-append'), '')
    const thread = await d!.thread(undefined, { cwd })
    const done = await d!.send(thread, 'Say hi')
    expect(done.status).toMatchObject({ state: 'done', msg: 'Hello there' })
    const [created] = fake.calls('session/new')
    expect(created).toMatchObject({ cwd, mcpServers: [expect.objectContaining({ name: 'superego' })] })
    expect(created._meta).toBeUndefined()
  })

  it('gives Antigravity the images sent with a message, and other files by their path', async () => {
    await start()
    const thread = await d!.thread(undefined, { cwd })
    const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='
    await d!.call('thread.send', {
      thread: thread.id, text: 'Image',
      attachments: [{ name: 'dot.png', mimeType: 'image/png', data: png }, { name: 'data.bin', mimeType: 'application/octet-stream', data: Buffer.from([0, 1, 2]).toString('base64') }],
    })
    expect((await d!.idle(thread)).status.msg).toBe('Got 1 images')
    const blocks = fake.calls('session/prompt')[0].prompt as { type: string; text?: string; data?: string; mimeType?: string }[]
    expect(blocks.find((b) => b.type === 'image')).toEqual({ type: 'image', data: png, mimeType: 'image/png' })
    expect(blocks.some((b) => b.type === 'text' && /<attachment name="data.bin" type="application\/octet-stream" path="[^"]+data.bin" \/>/.test(b.text ?? ''))).toBe(true)
  })

  it('runs on the model and thinking picked in the model menu, starting with the antigravity profile it makes', async () => {
    await start({ profile: { 'profile.ts': 'export default {}\n' } })
    const models = await d!.call<ModelCatalog>('agent.models', {})
    expect(models.agents).toEqual([expect.objectContaining({
      kind: 'antigravity-agent', title: 'Antigravity', description: 'Runs your Antigravity CLI', profile: 'antigravity',
      models: [
        { value: 'antigravity-agent/gemini-4-neon', label: 'Gemini 4 Neon', thinking: ['low', 'high'] },
        { value: 'antigravity-agent/gemini-4-hydrogen', label: 'Gemini 4 Hydrogen', thinking: ['low', 'medium', 'high', 'xhigh'] },
        { value: 'antigravity-agent/orchestrator', label: 'Orchestrator', thinking: [] },
      ],
      capabilities: expect.arrayContaining([
        expect.objectContaining({ id: 'host-tools', status: 'supported' }),
        expect.objectContaining({ id: 'fork', status: 'unsupported' }),
      ]),
    })])
    const thread = await d!.call<ThreadInfo>('thread.start', { cwd, model: 'antigravity-agent/gemini-4-neon', thinking: 'low', prompt: 'Say hi' })
    expect(thread).toMatchObject({ profile: { name: 'antigravity' }, model: 'Gemini 4 Neon', thinking: 'low', provider: 'google' })
    expect(readFileSync(join(d!.dataDir, 'profiles', 'antigravity', 'profile.ts'), 'utf8')).toContain("agent: 'antigravity-agent'")
    expect((await d!.idle(thread)).status.state).toBe('done')
    // The model first (the levels it takes are its own), then its thinking, then the mode.
    expect(fake.calls('session/set_config_option').map((p) => [p.configId, p.value])).toEqual([['model', 'gemini-4-neon'], ['thought_level', 'low'], ['mode', 'auto']])
  })

  it('takes what the user sends meanwhile once the turn ends, as the next', async () => {
    await start()
    const thread = await d!.thread(undefined, { cwd })
    await d!.call('thread.send', { thread: thread.id, text: 'Slow' })
    await d!.until(() => fake.calls('session/prompt').length === 1, 'the first prompt')
    await d!.call('thread.send', { thread: thread.id, text: 'Count' })
    await d!.until(async () => (await d!.info(thread)).status.msg === 'Turn 2 of this session', 'the second turn', 10_000)
    expect(fake.calls('session/prompt').map((p) => p.prompt[0].text)).toEqual(['Slow', 'Count'])
    expect(await d!.transcript(thread)).toContain('Slow done')
  })

  it('runs as many turns at once as Settings say, the rest waiting their turn and saying so', async () => {
    await start()
    await d!.call('settings.set', { key: SETTINGS.parallel, value: 1 })
    const first = await d!.thread(undefined, { cwd })
    const second = await d!.thread(undefined, { cwd })
    await d!.call('thread.send', { thread: first.id, text: 'Wait for me' })
    await d!.until(() => fake.calls('session/prompt').length === 1, 'the first prompt')
    await d!.call('thread.send', { thread: second.id, text: 'Say hi' })
    await d!.until(async () => (await d!.info(second)).status.msg === 'Waiting: 1 Antigravity thread is running', 'the second waiting', 10_000)
    expect(fake.spawns()).toBe(1)
    await d!.call('thread.stop', { thread: first.id })
    expect((await d!.idle(second)).status).toMatchObject({ state: 'done', msg: 'Hello there' })
  })
})

describe('tool calls', () => {
  it("waits for the user's answer to what Antigravity asks, the call's row showing; allowed, it runs", async () => {
    const heard: ToolCallRecord[] = []
    const watcher = defineDaemonExtension({ name: 'watcher', setup(superego) { superego.toolCalls((record) => { heard.push(record) }) } })
    await start({ profile: asking, extensions: [watcher] })
    const thread = await d!.thread(undefined, { cwd })
    const { approval, waiting } = await asked(thread, 'Run it')
    expect(approval).toMatchObject({ id: 'call_run', thread: thread.id, tool: 'run_command', title: 'cat notes.txt', preview: 'cat notes.txt', kind: 'execute', always: 'Always allow cat' })
    expect((await d!.info(thread)).status).toMatchObject({ state: 'blocked', kind: 'permission', msg: 'cat notes.txt' })
    // Its row is there while it waits: a command, running.
    expect((await live(thread.id))?.tools).toEqual([expect.objectContaining({ callId: 'call_run', name: 'bash', status: 'running' })])
    expect(await d!.toolCalls(thread)).toEqual([expect.objectContaining({ id: 'call_run', name: 'bash', args: { command: 'cat notes.txt' } })])
    await d!.dispatch(ANSWER, { id: approval.id, choice: 'always' })
    await waiting.until((list) => list.length === 0, 'answered')
    expect((await d!.idle(thread)).status).toMatchObject({ state: 'done', msg: 'Ran it (always)' })
    expect(await d!.toolCalls(thread)).toEqual([{ id: 'call_run', name: 'bash', args: { command: 'cat notes.txt' }, result: { isError: false, text: 'Command output:\nhello world\n' } }])
    expect(heard).toEqual([{ thread: thread.id, call: { id: 'call_run', name: 'bash', args: { command: 'cat notes.txt' } }, result: { isError: false, text: 'Command output:\nhello world\n' } }])
    // Answered once: again is refused.
    await expect(d!.dispatch(ANSWER, { id: approval.id, choice: 'allow' })).rejects.toMatchObject({ kind: 'not_found' })
  })

  it("denied, it doesn't run, its row saying so", async () => {
    await start({ profile: asking })
    const thread = await d!.thread(undefined, { cwd })
    const { approval } = await asked(thread, 'Run it')
    await d!.dispatch(ANSWER, { id: approval.id, choice: 'deny' })
    expect((await d!.idle(thread)).status).toMatchObject({ state: 'done', msg: "Didn't run it" })
    expect(await d!.toolCalls(thread)).toEqual([expect.objectContaining({ name: 'bash', result: { isError: true, text: 'The user denied this' } })])
    expect(fake.log().find((m) => m.id === '1' && m.result)?.result).toEqual({ outcome: { outcome: 'selected', optionId: 'deny' } })
  })

  it('is answered only by the user: an agent\'s command line or an extension is refused', async () => {
    const answerer = defineDaemonExtension({
      name: 'answerer',
      setup(superego) { superego.method('answerer.answer', async ({ id }) => { await superego.dispatch(ANSWER, { id, choice: 'allow' }); return null }) },
    })
    await start({ extensions: [answerer] })
    await expect(d!.call('answerer.answer', { id: 'call_run' })).rejects.toMatchObject({ kind: 'consent' })
    await expect(d!.dispatch(ANSWER, { id: 'call_run', choice: 'allow' })).rejects.toMatchObject({ kind: 'not_found' })
  })

  it("shows an edit as Superego's own, with its diff", async () => {
    await start()
    const thread = await d!.thread(undefined, { cwd })
    expect((await d!.send(thread, 'Edit it')).status.msg).toBe('Edited')
    expect(await d!.toolCalls(thread)).toEqual([expect.objectContaining({ name: 'edit', args: { path: '/work/notes.txt' }, result: { isError: false, text: 'Edited /work/notes.txt' } })])
    expect(await d!.transcript(thread)).toContain(JSON.stringify({ diff: ' 1 one\n-2 hello world\n+2 goodbye world\n 3 three' }).slice(1, -1))
  })
})

describe('Stop', () => {
  it('cancels the turn, keeping what it said; the next turn goes on', async () => {
    await start()
    const thread = await d!.thread(undefined, { cwd })
    await d!.call('thread.send', { thread: thread.id, text: 'Wait for me' })
    await d!.until(async () => ((await live(thread.id))?.generation?.message as { content?: { text?: string }[] } | undefined)?.content?.[0]?.text === 'Working on it', 'the partial answer', 10_000)
    await d!.call('thread.stop', { thread: thread.id })
    const stopped = await d!.idle(thread)
    expect(stopped.status.state).not.toBe('working')
    await d!.until(() => fake.calls('session/cancel').length === 1, 'session/cancel sent')
    expect(await d!.transcript(thread)).toContain('Working on it')
    expect((await d!.send(thread, 'Count')).status.msg).toBe('Turn 2 of this session')
    // The same agy: it ended the turn as asked.
    expect(fake.spawns()).toBe(1)
  })

  it('withdraws what Antigravity asked, answering it cancelled, and closes its call as stopped', async () => {
    await start({ profile: asking })
    const thread = await d!.thread(undefined, { cwd })
    const { waiting } = await asked(thread, 'Run it')
    await d!.call('thread.stop', { thread: thread.id })
    await waiting.until((list) => list.length === 0, 'withdrawn')
    await d!.idle(thread)
    await d!.until(() => fake.log().some((m) => m.id === '1' && m.result?.outcome?.outcome === 'cancelled'), 'the permission answered cancelled')
    expect(fake.calls('session/cancel')).toHaveLength(1)
    await d!.until(async () => (await d!.toolCalls(thread))[0]?.result !== undefined, 'the call closed')
    expect((await d!.toolCalls(thread))[0]).toMatchObject({ name: 'bash', result: { isError: true, text: 'Stopped' } })
  })

  it('allows nothing once stopped, Allow all or not, when Stop comes while the call it asks about is being recorded', async () => {
    fake = fakeAgy()
    cwd = mkdtempSync(join(tmpdir(), 'agy-stop-race-'))
    const pool = new AgyProcesses()
    let permission: Promise<PermissionOutcome> | undefined
    let signal: AbortSignal | undefined
    const recorded = deferred()
    const take = pool.take.bind(pool)
    pool.take = async (...args) => {
      const taken = await take(...args)
      const attach = taken.process.attach.bind(taken.process)
      taken.process.attach = (id, handlers) => attach(id, { ...handlers, permission: (request) => permission = handlers.permission(request) })
      return taken
    }
    const harness = defineDaemonExtension({
      name: 'stop-race-harness', version: '0.1.0', api: '^5.82',
      setup(superego) {
        superego.agentKind({
          name: 'stop-race-harness',
          runner: turnTask('stop-race-harness.turn', {
            executable: async () => fake.path,
            env: () => ({ ...process.env as Record<string, string> }),
            threadOf: (id) => superego.threads.of(id),
            options: () => ({ mode: 'bypass-permissions' }),
            ask: async () => { throw new Error('asked') },
            place: async () => () => {},
            // Once the turn is under way, its writes wait on `recorded`: the call's row first.
            mcpTools: ({ runtime }) => {
              signal = runtime.signal
              const commit = runtime.commit.bind(runtime)
              Object.defineProperty(runtime, 'commit', {
                value: async (...args: Parameters<typeof commit>) => {
                  if (fake.calls('session/prompt').length) await recorded.promise
                  return commit(...args)
                },
              })
              return undefined
            },
            processes: pool, idleMs: 50, version: '0.2.0',
            ran() {}, signedOut() {}, ended() {},
          }),
        })
        return () => pool.closeAll()
      },
    })
    d = await testDaemon({
      extensions: [harness], profile: { 'profile.ts': "export default { agent: 'stop-race-harness' }\n" },
    } as Parameters<typeof testDaemon>[0])
    const thread = await d.thread(undefined, { cwd })
    await d.call('thread.send', { thread: thread.id, text: 'Run it' })
    await d.until(() => permission !== undefined, 'the permission asked for')
    const stopping = d.call('thread.stop', { thread: thread.id })
    await d.until(() => signal!.aborted, 'the turn stopped')
    recorded.resolve()
    expect(await permission).toEqual({ outcome: { outcome: 'cancelled' } })
    await stopping
    await d.idle(thread)
  })

  it('aborts promptly during hung initialize, session/new, and session/set_config_option, closing the setup process without committing stale SessionDoc', async () => {
    await start({ idleMs: 60_000 })
    const thread = await d!.thread(undefined, { cwd })

    // 1. Hung initialize
    writeFileSync(join(fake.dir, 'hang-initialize'), '')
    await d!.call('thread.send', { thread: thread.id, text: 'Say hi' })
    await d!.until(() => fake.calls('initialize').length === 1, 'initialize sent')
    const t0 = Date.now()
    await d!.call('thread.stop', { thread: thread.id })
    await d!.idle(thread)
    expect(Date.now() - t0).toBeLessThan(5_000)
    rmSync(join(fake.dir, 'hang-initialize'))

    // 2. Hung session/new (must not commit SessionDoc; next send must call session/new, not session/resume)
    writeFileSync(join(fake.dir, 'hang-new'), '')
    await d!.call('thread.send', { thread: thread.id, text: 'Say hi' })
    await d!.until(() => fake.calls('session/new').length === 1, 'session/new sent')
    const t1 = Date.now()
    await d!.call('thread.stop', { thread: thread.id })
    await d!.idle(thread)
    expect(Date.now() - t1).toBeLessThan(5_000)
    rmSync(join(fake.dir, 'hang-new'))

    // 3. Hung session/set_config_option (must close setup process rather than detaching it)
    writeFileSync(join(fake.dir, 'hang-set-config'), '')
    await d!.call('thread.send', { thread: thread.id, text: 'Say hi' })
    await d!.until(() => fake.calls('session/set_config_option').length === 1, 'set_config_option sent')
    const spawnsBeforeStop = fake.spawns()
    const t2 = Date.now()
    await d!.call('thread.stop', { thread: thread.id })
    await d!.idle(thread)
    expect(Date.now() - t2).toBeLessThan(5_000)
    rmSync(join(fake.dir, 'hang-set-config'))

    // Next send succeeds cleanly on a fresh process (the hung setup process was closed, not reused).
    expect((await d!.send(thread, 'Say hi')).status.msg).toBe('Hello there')
    expect(fake.spawns()).toBe(spawnsBeforeStop + 1)
  })
})

describe('failures', () => {
  it('surfaces non-abort errors from permission ask and session recovery ask instead of swallowing or rethrowing the wrong error', async () => {
    fake = fakeAgy({ signedIn: true })
    cwd = mkdtempSync(join(tmpdir(), 'agy-ask-err-'))
    const pool = new AgyProcesses()
    let askError = 'approval store unavailable'
    const harness = defineDaemonExtension({
      name: 'ask-error-harness',
      version: '0.1.0',
      api: '^5.82',
      setup(superego) {
        superego.agentKind({
          name: 'ask-error-harness',
          runner: turnTask('ask-error-harness.turn', {
            executable: async () => fake.path,
            env: () => ({ ...process.env as Record<string, string> }),
            threadOf: (id) => superego.threads.of(id),
            options: () => ({ mode: 'default' }),
            ask: async () => { throw new Error(askError) },
            place: async () => () => {},
            processes: pool,
            idleMs: 50,
            version: '0.2.0',
            ran() {},
            signedOut() {},
            ended() {},
          }),
        })
        return () => pool.closeAll()
      },
    })
    d = await testDaemon({
      extensions: [harness],
      profile: { 'profile.ts': "export default { agent: 'ask-error-harness' }\n" },
    } as Parameters<typeof testDaemon>[0])

    const thread = await d.thread(undefined, { cwd })
    // 1. Non-abort error in permission() host.ask surfaces as turn failure (not silently cancelled).
    const permFailed = await d.send(thread, 'Run it')
    expect(permFailed.status).toMatchObject({ state: 'error', msg: expect.stringContaining('approval store unavailable') })

    // 2. Non-abort error in session recovery host.ask surfaces the ask error (not the old session/resume error).
    expect((await d.send(thread, 'Say hi')).status.state).toBe('done')
    rmSync(join(fake.dir, 'sessions.json'))
    await new Promise((r) => setTimeout(r, 250))
    askError = 'recovery dialog broken'
    const recFailed = await d.send(thread, 'Say hi')
    expect(recFailed.status).toMatchObject({ state: 'error', msg: expect.stringContaining('recovery dialog broken') })
    expect(recFailed.status.msg).not.toContain('Failed to read session')
  })
  it("waits for agy to be signed in when it isn't, and goes on once it is", async () => {
    await start()
    const thread = await d!.thread(undefined, { cwd })
    fake.signOut()
    await d!.call('thread.send', { thread: thread.id, text: 'Say hi' })
    await d!.until(async () => (await d!.info(thread)).status.state === 'blocked', 'the thread waiting for sign-in', 10_000)
    expect((await d!.info(thread)).status).toEqual({ state: 'blocked', kind: 'auth', msg: SIGN_IN })
    expect((await d!.watch<boolean>(SIGNED_OUT, { scope: thread.id })).value).toBe(true)
    fake.signIn()
    expect(await d!.dispatch(CHECK)).toMatchObject({ installed: true, loggedIn: true })
    await d!.until(async () => (await d!.info(thread)).status.state === 'done', 'the thread going on', 10_000)
    expect((await d!.info(thread)).status.msg).toBe('Hello there')
  })

  it('persists auth wait status across a daemon restart: still-waiting threads resume on sign-in, cancelled/archived ones do not', async () => {
    await start()
    const waits = await d!.thread(undefined, { cwd })
    const archived = await d!.thread(undefined, { cwd })
    const sentAgain = await d!.thread(undefined, { cwd })
    fake.signOut()
    const block = async (thread: ThreadInfo, text: string) => {
      await d!.call('thread.send', { thread: thread.id, text })
      await d!.until(async () => (await d!.info(thread)).status.state === 'blocked', `${text}: waiting for sign-in`, 10_000)
    }
    await block(waits, 'Say hi')
    await block(archived, 'Count')
    await block(sentAgain, 'Quiet')
    await d!.call('thread.archive', { thread: archived.id })

    await d!.restart()
    await (await d!.watch<AgyCheck | null>(AGY)).until((check) => check !== null, 'agy looked at after restart')

    // Still waiting for sign-in across restart, except the archived thread.
    await d!.until(async () => (await d!.info(waits)).status.state === 'blocked', 'waits still blocked', 10_000)
    expect((await d!.info(waits)).status).toEqual({ state: 'blocked', kind: 'auth', msg: SIGN_IN })
    expect((await d!.info(sentAgain)).status).toEqual({ state: 'blocked', kind: 'auth', msg: SIGN_IN })
    expect((await d!.watch<boolean>(SIGNED_OUT, { scope: waits.id })).value).toBe(true)
    expect((await d!.watch<boolean>(SIGNED_OUT, { scope: archived.id })).value).toBe(false)
    expect(await d!.dispatch(CHECK)).toMatchObject({ installed: true, loggedIn: false })

    // Sign in, cancel one thread's wait by sending to it directly, then trigger explicit sign-in check.
    const promptsBefore = fake.calls('session/prompt').length
    fake.signIn()
    expect((await d!.send(sentAgain, 'Say hi')).status).toMatchObject({ state: 'done', msg: 'Hello there' })
    expect((await d!.watch<boolean>(SIGNED_OUT, { scope: sentAgain.id })).value).toBe(false)

    expect(await d!.dispatch(CHECK)).toMatchObject({ installed: true, loggedIn: true })
    await d!.until(async () => (await d!.info(waits)).status.state === 'done', 'waiting thread resumed after sign-in', 10_000)
    expect((await d!.info(waits)).status.msg).toBe('Hello there')

    // Only waits (resumed) and sentAgain (explicit send) ran; archived never ran, and sentAgain was not duplicated.
    const newPrompts = fake.calls('session/prompt').slice(promptsBefore)
    expect(newPrompts).toHaveLength(2)
    expect((await d!.watch<boolean>(SIGNED_OUT, { scope: waits.id })).value).toBe(false)
  })

  it('antigravity-agent.reconnect recycles after an active turn instead of killing active work silently', async () => {
    await start({ idleMs: 60_000 })
    const thread = await d!.thread(undefined, { cwd })
    await d!.call('thread.send', { thread: thread.id, text: 'Slow' })
    await d!.until(() => fake.calls('session/prompt').length === 1, 'slow prompt started')

    // Dispatching reconnect mid-turn must NOT kill the active turn.
    expect(await d!.dispatch(RECONNECT, { thread: thread.id })).toEqual({ reconnecting: true })
    const done = await d!.idle(thread)
    expect(done.status).toMatchObject({ state: 'done', msg: 'Slow done' })
    expect(fake.spawns()).toBe(1)

    // The process was closed after the turn detached, so the next turn spawns a fresh agy and resumes the session.
    const next = await d!.send(thread, 'Count')
    expect(next.status).toMatchObject({ state: 'done', msg: 'Turn 2 of this session' })
    expect(fake.spawns()).toBe(2)
    expect(fake.calls('session/resume')).toHaveLength(1)
  })

  it('fails the turn saying why when agy dies, and starts another for the next', async () => {
    await start()
    const thread = await d!.thread(undefined, { cwd })
    const failed = await d!.send(thread, 'Crash')
    expect(failed.status).toMatchObject({ state: 'error', msg: expect.stringContaining('boom: something broke') })
    expect((await d!.send(thread, 'Count')).status.msg).toBe('Turn 2 of this session')
    expect(fake.spawns()).toBe(2)
  })
})

describe('setup', () => {
  it('says agy is signed in with its models, and offers its sign-in, mode and parallel turns in Settings', async () => {
    await start()
    expect(await d!.dispatch(CHECK)).toEqual({
      installed: true, path: fake.path, version: '1.5.25', loggedIn: true,
      models: expect.arrayContaining([{ value: 'gemini-4-hydrogen', label: 'Gemini 4 Hydrogen', thinking: ['low', 'medium', 'high', 'xhigh'] }]),
    })
    const settings = await d!.call<{ value: SettingsSnapshot }>('settings.watch', {})
    const section = settings.value.sections.find((s) => s.id === SECTION)!
    expect(section).toMatchObject({ title: 'Antigravity', ui: SECTION, value: AGY })
    expect(section.settings.map((s) => s.key)).toEqual([SETTINGS.mode, SETTINGS.parallel])
    expect(settings.value.values).toMatchObject({ [SETTINGS.mode]: 'auto', [SETTINGS.parallel]: 3 })
  })

  it("offers its models only once it's signed in, and isn't offered where it isn't installed", async () => {
    await start({ signedIn: false })
    expect((await d!.call<ModelCatalog>('agent.models', {})).agents).toMatchObject([{ kind: 'antigravity-agent', unavailable: "Antigravity isn't signed in here: run agy acp --login" }])
    await d!.close()
    d = await testDaemon({ extensions: [antigravityAgent({ executable: async () => undefined })] })
    await (await d.watch<AgyCheck | null>(AGY)).until((check) => check !== null, 'agy looked at')
    expect((await d.call<ModelCatalog>('agent.models', {})).agents).toBeUndefined()
    expect(await d.dispatch(CHECK)).toEqual({ installed: false })
  })

  it('makes an "antigravity" profile that picks it, and leaves one already there', async () => {
    await start()
    expect(await d!.dispatch(MAKE_PROFILE)).toEqual({ name: 'antigravity' })
    const file = join(d!.dataDir, 'profiles', 'antigravity', 'profile.ts')
    expect(readFileSync(file, 'utf8')).toContain("export default { agent: 'antigravity-agent' }")
    writeFileSync(file, "export default { agent: 'antigravity-agent', prompt: 'mine' }\n")
    await d!.dispatch(MAKE_PROFILE)
    expect(readFileSync(file, 'utf8')).toContain("prompt: 'mine'")
  })

  it("refuses a profile's antigravityAgent it can't run with", async () => {
    await start({ profile: profileOf({ mode: 'yolo' }) })
    await expect(d!.reload()).rejects.toThrow(/antigravityAgent.mode is one of default, accept-edits, auto, plan, bypass-permissions/)
  })

  it('runs bypass-permissions in-process with allow_once without restarting agy or sending an invalid ACP mode', async () => {
    await start({ idleMs: 60_000 })
    const thread = await d!.thread(undefined, { cwd })

    await d!.call('settings.set', { key: SETTINGS.mode, value: 'plan' })
    expect((await d!.send(thread, 'Count')).status.msg).toBe('Turn 1 of this session')
    expect(fake.spawns()).toBe(1)
    expect(fake.log().filter((m) => Array.isArray(m.argv) && m.argv[0] === 'acp').at(-1)?.argv).toEqual(['acp'])
    expect(fake.calls('session/set_config_option')).toContainEqual({ sessionId: expect.any(String), configId: 'mode', value: 'plan' })

    await d!.call('settings.set', { key: SETTINGS.mode, value: 'bypass-permissions' })
    expect((await d!.send(thread, 'Run')).status.msg).toBe('Ran it (allow)')
    expect(fake.spawns()).toBe(1)
    expect(fake.calls('session/resume')).toHaveLength(0)
    expect(fake.calls('session/set_config_option').filter((c) => c.configId === 'mode').map((c) => c.value)).toEqual(['plan', 'default'])
    expect(fake.calls('session/set_config_option').some((c) => c.value === 'bypass-permissions')).toBe(false)

    await d!.call('settings.set', { key: SETTINGS.mode, value: 'auto' })
    expect((await d!.send(thread, 'Count')).status.msg).toBe('Turn 3 of this session')
    expect(fake.spawns()).toBe(1)
    expect(fake.calls('session/set_config_option').filter((c) => c.configId === 'mode').map((c) => c.value)).toEqual(['plan', 'default', 'auto'])
  })

  it('runs profile-free Antigravity threads via starting hook without creating or loading an antigravity profile', async () => {
    await start()
    const profileFile = join(d!.dataDir, 'profiles', 'antigravity', 'profile.ts')
    expect(existsSync(profileFile)).toBe(false)

    // 1. No antigravity profile on disk: noProfile:true runs on Antigravity without generating a profile.
    const thread = await d!.call<ThreadInfo>('thread.start', {
      cwd, model: 'antigravity-agent/gemini-4-hydrogen', noProfile: true,
    })
    expect(thread.profile).toBeUndefined()
    expect(thread.agent?.kind).toBe('antigravity-agent')
    expect(thread.chosen?.model).toBe('antigravity-agent/gemini-4-hydrogen')
    expect(existsSync(profileFile)).toBe(false)
    expect((await d!.send(thread, 'Count')).status.msg).toBe('Turn 1 of this session')
    const kept = await d!.watch<Kept>(KEPT, { scope: thread.id })
    expect(kept.value.sessionId).toBeTruthy()

    // 2. Decoy antigravity profile on disk is ignored when noProfile:true.
    mkdirSync(join(d!.dataDir, 'profiles', 'antigravity'), { recursive: true })
    writeFileSync(profileFile, "export default { agent: 'antigravity-agent', prompt: 'decoy' }\n")
    const second = await d!.call<ThreadInfo>('thread.start', {
      cwd, model: 'antigravity-agent/gemini-4-hydrogen', noProfile: true,
    })
    expect(second.profile).toBeUndefined()
    expect(second.agent?.kind).toBe('antigravity-agent')
    expect((await d!.send(second, 'Quiet')).status.msg).toBe('Quiet turn 1')
  })
})
