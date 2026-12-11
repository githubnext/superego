// Forking a thread (`thread.fork`): a new thread whose conversation is the original's up to an entry, as pi-durable
// forks it (`at`: with it; `before`: up to the one before it, or an empty thread before the first), in the same folder
// with the same settings. The original stays as it was: transcript, children, extensions' state, archived or not.
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { AssistantEntry, defineExtension, defineTask, defineTool, type EntryId } from '@earendil-works/pi-durable'
import { defineApp, MESSAGE_ENTRY, obj, NOTE_ENTRY, PROTOCOL_VERSION, type RpcPeer, type ThreadInfo } from '@superegotools/protocol'
import { connectSocket, defineDaemonExtension, listen, openDaemon, type DaemonApi } from '../src/index.ts'
import { until } from './until.ts'

const SUPEREGO = defineApp({ name: 'superego', id: 'superego' })
let dir: string
beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), 'superego-fork-')) })
afterEach(async () => { await rm(dir, { recursive: true, force: true }) })

/** Another kind of agent, that answers with what it was told. */
const Echo = defineTask<Record<string, never>, { phase: 'run' }, { entryId: EntryId }>({
  name: 'echo-agent.turn', version: 1, initial: () => ({ phase: 'run' }),
  phases: {
    run: async (_task, runtime, context) => {
      await runtime.commit(async (tx) => {
        const entry = await tx.appendEntry(AssistantEntry, runtime.conversationId, { model: [{ role: 'assistant', content: [{ type: 'text', text: 'Echo' }], api: 'x', provider: 'x', model: 'x', usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } }, stopReason: 'stop', timestamp: Date.now() }] as never })
        return { status: 'terminal', outcome: { status: 'completed', result: { entryId: entry.id } } }
      }, context)
    },
  },
  abort: async (_task, runtime, context) => { await runtime.commit(async () => ({ status: 'terminal', outcome: { status: 'aborted' } }), context) },
})

/**
 * A daemon on the echoing model, with an extension that gives each thread it's asked to (`options.own`) a folder of its
 * own, as worktrees does, and removes it as the thread is archived: `removed`, the folders it removed.
 */
async function open({ waiting = false } = {}) {
  process.env.SUPEREGO_MODEL = 'faux'
  if (waiting) {
    // A model that calls `wait`, which runs until it's stopped.
    const recording = join(dir, 'wait.jsonl')
    writeFileSync(recording, JSON.stringify({ at: 0, provider: 'x', model: 'x', message: { role: 'assistant', content: [{ type: 'toolCall', id: 'wait-1', name: 'wait', arguments: {} }], stopReason: 'toolUse' } }) + '\n')
    process.env.SUPEREGO_MODEL = 'replay:' + recording
    process.env.SUPEREGO_REPLAY_SPEED = '0'
  }
  mkdirSync(join(dir, 'home', 'profiles', 'echo'), { recursive: true })
  writeFileSync(join(dir, 'home', 'profiles', 'echo', 'profile.ts'), "export default { agent: 'echo-agent' }\n")
  let api: DaemonApi | undefined
  const removed: string[] = []
  const owns = defineDaemonExtension({
    name: 'owns', title: 'Owns',
    setup(superego) {
      api = superego
      superego.agent(defineExtension({
        name: 'owns',
        tools: [defineTool({
          name: 'wait', description: 'Waits until stopped.', parameters: obj({}), replay: 'safe',
          async execute(_args, _api, context) {
            while (!context.abortSignal?.aborted) await new Promise((r) => setTimeout(r, 20))
            throw new Error('stopped')
          },
        })],
      }))
      const state = superego.state<{ path: string }>()
      superego.thread({
        starting(draft) {
          if (!draft.options.own) return
          const path = join(dir, `own-${Date.now()}`)
          mkdirSync(path)
          return { cwd: path, state: { path } }
        },
        async archived(thread) {
          const own = await state.get(thread.id)
          if (!own) return
          await rm(own.path, { recursive: true, force: true })
          removed.push(own.path)
        },
      })
    },
  })
  const extra = defineDaemonExtension({ name: 'extra', title: 'Extra', setup() {} })
  const echo = defineDaemonExtension({ name: 'echo-agent', version: '1.0.0', api: '^5.3', setup(s) { s.agentKind({ name: 'echo-agent', runner: Echo }) } })
  const daemon = await openDaemon({ app: SUPEREGO, dataDir: join(dir, 'home'), defaultCwd: dir, agentsDir: join(dir, 'agents'), extensions: [owns, extra, echo] })
  const server = await listen(daemon, join(dir, 'home', 'superego.sock'))
  const { peer, socket } = await connectSocket(join(dir, 'home', 'superego.sock'))
  await peer.call('hello', { client: 'test', version: PROTOCOL_VERSION })
  return { peer, api: api!, removed, close: async () => { socket.destroy(); server.close(); await daemon.close(); delete process.env.SUPEREGO_REPLAY_SPEED } }
}

type Entry = { id: number; kind: string; data?: { text?: string }; model?: { role: string; content: string | { type: string; text?: string }[] }[] }
const entries = async (peer: RpcPeer, id: string) => (await peer.call<{ value: { entries: Entry[] } }>('thread.watch', { thread: id })).value.entries
const textOf = (entry: Entry) => {
  if (entry.kind === NOTE_ENTRY) return `note: ${entry.data?.text}`
  const content = entry.model?.[0]?.content
  return typeof content === 'string' ? content : content?.map((c) => c.text ?? '').join('') ?? ''
}
/** What a thread's transcript says, entry by entry: messages and answers, notes as `note: …` (no system prompts). */
const said = async (peer: RpcPeer, id: string) => (await entries(peer, id)).filter((e) => e.kind !== 'pi.system').map(textOf)
const info = async (peer: RpcPeer, id: string) => (await peer.call<{ thread: ThreadInfo }>('thread.read', { thread: id })).thread
/** Send and wait for its answer. */
const ask = async (peer: RpcPeer, id: string, text: string) => {
  await peer.call('thread.send', { thread: id, text })
  await peer.call('thread.read', { thread: id, wait: true })
}
/** The id of the message saying `text`. */
const messageId = async (peer: RpcPeer, id: string, text: string) => (await entries(peer, id)).find((e) => e.kind === MESSAGE_ENTRY && textOf(e) === text)!.id
/** A thread with three exchanges, as the user had them: one, two, three. */
async function talked(peer: RpcPeer, start: Record<string, unknown> = {}) {
  const thread = await peer.call<ThreadInfo>('thread.start', { cwd: dir, title: 'Talk', prompt: 'one', ...start })
  await peer.call('thread.read', { thread: thread.id, wait: true })
  await ask(peer, thread.id, 'two')
  await ask(peer, thread.id, 'three')
  expect(await said(peer, thread.id)).toEqual(['one', 'echo: one', 'two', 'echo: two', 'three', 'echo: three'])
  return thread
}

it('forks before a later message: the conversation up to just before it, the original as it was', async () => {
  const { peer, close } = await open()
  try {
    const lead = await peer.call<ThreadInfo>('thread.start', { cwd: dir, title: 'Lead' })
    const source = await talked(peer, { parent: lead.id, thinking: 'low', without: ['extra'] })
    const child = await peer.call<ThreadInfo>('thread.start', { cwd: dir, title: 'Child', parent: source.id })
    const before = await said(peer, source.id)
    const sourceInfo = await info(peer, source.id)

    const { thread: id } = await peer.call<{ thread: string }>('thread.fork', { thread: source.id, before: await messageId(peer, source.id, 'three') })
    expect(await said(peer, id)).toEqual(['one', 'echo: one', 'two', 'echo: two', `note: Forked from [Talk](thread:${source.id}).`])
    const forked = await info(peer, id)
    expect(forked).toMatchObject({ title: 'Talk (fork)', cwd: source.cwd, parent: lead.id, without: ['extra'], chosen: { thinking: 'low' } })
    expect(forked.model).toBe(sourceInfo.model)
    expect(forked.profile).toEqual(sourceInfo.profile)
    expect(forked.project).toEqual(sourceInfo.project)
    // Nothing new in it: the note is seen.
    expect(forked.status.state).toBe('idle')
    expect(forked.archived).toBeUndefined()

    // It goes on from there, as a thread of its own; the model sees what came before.
    await ask(peer, id, 'three, edited')
    expect((await said(peer, id)).slice(-2)).toEqual(['three, edited', 'echo: three, edited'])
    // What its model is sent, as a handoff writes from it (the echoing model's summary is the transcript it was given).
    const { thread: next } = await peer.call<{ thread: string }>('thread.handoff', { thread: id })
    const told = (await said(peer, next))[0]!
    for (const text of ['one', 'echo: one', 'two', 'echo: two', 'three, edited']) expect(told).toContain(text)
    expect(told).not.toMatch(/\bthree\b(?!, edited)/)

    // The original as it was: its transcript, not archived, its child still its own.
    expect(await said(peer, source.id)).toEqual(before)
    expect((await info(peer, source.id)).archived).toBeUndefined()
    expect((await info(peer, child.id)).parent).toBe(source.id)
    expect((await info(peer, source.id)).continuedIn).toBeUndefined()
  } finally { await close() }
})

it('forks at a message: the conversation up to and with it', async () => {
  const { peer, close } = await open()
  try {
    const source = await talked(peer)
    const answer = (await entries(peer, source.id)).find((e) => textOf(e) === 'echo: two')!.id
    const { thread: id } = await peer.call<{ thread: string }>('thread.fork', { thread: source.id, at: answer })
    expect(await said(peer, id)).toEqual(['one', 'echo: one', 'two', 'echo: two', `note: Forked from [Talk](thread:${source.id}).`])
    const { thread: atMessage } = await peer.call<{ thread: string }>('thread.fork', { thread: source.id, at: await messageId(peer, source.id, 'two') })
    expect(await said(peer, atMessage)).toEqual(['one', 'echo: one', 'two', `note: Forked from [Talk](thread:${source.id}).`])
    // A fork of a fork is no fork of a fork's fork.
    const { thread: again } = await peer.call<{ thread: string }>('thread.fork', { thread: id, at: answer })
    expect((await info(peer, again)).title).toBe('Talk (fork)')
  } finally { await close() }
})

it('forks before the first message as an empty thread, with the same folder and settings', async () => {
  const { peer, close } = await open()
  try {
    const lead = await peer.call<ThreadInfo>('thread.start', { cwd: dir, title: 'Lead' })
    const source = await talked(peer, { parent: lead.id, thinking: 'high', without: ['extra'] })
    const { thread: id } = await peer.call<{ thread: string }>('thread.fork', { thread: source.id, before: await messageId(peer, source.id, 'one') })
    expect(await said(peer, id)).toEqual([`note: Forked from [Talk](thread:${source.id}).`])
    expect(await info(peer, id)).toMatchObject({ title: 'Talk (fork)', cwd: source.cwd, parent: lead.id, without: ['extra'], chosen: { thinking: 'high' }, status: { state: 'idle' } })
    await ask(peer, id, 'one, edited')
    expect(await said(peer, id)).toEqual([`note: Forked from [Talk](thread:${source.id}).`, 'one, edited', 'echo: one, edited'])
  } finally { await close() }
})

it('forks an archived thread, the fork in use and the original still archived', async () => {
  const { peer, close } = await open()
  try {
    const source = await talked(peer)
    await peer.call('thread.archive', { thread: source.id })
    const { thread: id } = await peer.call<{ thread: string }>('thread.fork', { thread: source.id, before: await messageId(peer, source.id, 'two') })
    expect((await info(peer, id)).archived).toBeUndefined()
    expect((await info(peer, source.id)).archived).toBe(true)
    await ask(peer, id, 'two, again')
    expect((await said(peer, id)).slice(-2)).toEqual(['two, again', 'echo: two, again'])
  } finally { await close() }
})

it('forks a thread at work, at what it has so far: the fork idle, the original still working', async () => {
  const { peer, close } = await open({ waiting: true })
  try {
    const source = await peer.call<ThreadInfo>('thread.start', { cwd: dir, title: 'Busy', prompt: 'go' })
    await until(async () => (await info(peer, source.id)).status.state === 'working')
    const { thread: id } = await peer.call<{ thread: string }>('thread.fork', { thread: source.id, at: await messageId(peer, source.id, 'go') })
    expect(await said(peer, id)).toEqual(['go', `note: Forked from [Busy](thread:${source.id}).`])
    expect((await info(peer, id)).status.state).toBe('idle')
    expect((await info(peer, source.id)).status.state).toBe('working')
    await peer.call('thread.stop', { thread: source.id })
  } finally { await close() }
})

it("keeps the original's extensions' state with it: archiving the fork leaves the original's folder alone", async () => {
  const { peer, removed, close } = await open()
  try {
    const source = await talked(peer, { options: { own: true } })
    const own = source.cwd
    expect(existsSync(own)).toBe(true)
    const { thread: id } = await peer.call<{ thread: string }>('thread.fork', { thread: source.id, at: await messageId(peer, source.id, 'two') })
    // It works where the original does, without owning it.
    expect((await info(peer, id)).cwd).toBe(own)
    await peer.call('thread.archive', { thread: id })
    expect(removed).toEqual([])
    expect(existsSync(own)).toBe(true)
    await peer.call('thread.archive', { thread: source.id })
    expect(removed).toEqual([own])
  } finally { await close() }
})

it("refuses another kind of agent's threads, an extension's own, and an entry that isn't in the transcript", async () => {
  const { peer, api, close } = await open()
  try {
    const kind = await peer.call<ThreadInfo>('thread.start', { cwd: dir, profile: 'echo', prompt: 'hi' })
    await peer.call('thread.read', { thread: kind.id, wait: true })
    await expect(peer.call('thread.fork', { thread: kind.id, at: await messageId(peer, kind.id, 'hi') })).rejects.toMatchObject({ kind: 'invalid', message: "echo-agent threads can't be forked" })

    const hidden = await api.threads.start({ cwd: dir, hidden: true })
    await expect(peer.call('thread.fork', { thread: hidden.id, at: 1 })).rejects.toMatchObject({ kind: 'invalid', message: "An extension's own thread can't be forked" })

    const source = await talked(peer)
    const two = await messageId(peer, source.id, 'two')
    await expect(peer.call('thread.fork', { thread: source.id })).rejects.toMatchObject({ kind: 'invalid' })
    await expect(peer.call('thread.fork', { thread: source.id, at: two, before: two })).rejects.toMatchObject({ kind: 'invalid' })
    await expect(peer.call('thread.fork', { thread: source.id, at: 999_999 })).rejects.toMatchObject({ kind: 'not_found' })
    // Another thread's entry isn't in this one's transcript.
    await expect(peer.call('thread.fork', { thread: source.id, at: await messageId(peer, kind.id, 'hi') })).rejects.toMatchObject({ kind: 'not_found' })
    await expect(peer.call('thread.fork', { thread: 'nope', at: two })).rejects.toMatchObject({ kind: 'not_found' })
  } finally { await close() }
})
