// A thread asked for under a `requestId` (`start-once`) is made once and gets its first message once: asked twice at
// the same moment, after its answer was lost, or after the daemon stopped between the thread and its message.
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { Harness } from '@earendil-works/pi-durable'
import { defineApp, type Hello, MESSAGE_ENTRY, PROTOCOL_VERSION, type RpcPeer, type StartRefused, type ThreadInfo } from '@superegotools/protocol'
import { connectSocket, type DaemonApi, type DaemonExtension, defineDaemonExtension, listen, openDaemon } from '../src/index.ts'
import { Catalog, context } from '../src/host.ts'
import { until } from './until.ts'

for (const key of ['ANTHROPIC_API_KEY', 'ANTHROPIC_OAUTH_TOKEN', 'OPENAI_API_KEY']) delete process.env[key]
let dir: string
beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), 'superego-once-')) })
afterEach(async () => { await rm(dir, { recursive: true, force: true }) })

async function open(extensions: DaemonExtension[] = []) {
  process.env.SUPEREGO_MODEL = 'faux'
  const daemon = await openDaemon({ app: defineApp({ name: 'superego', id: 'superego' }), dataDir: dir, defaultCwd: dir, agentsDir: join(dir, 'agents'), extensions })
  const server = await listen(daemon, join(dir, 'superego.sock'))
  const { peer, socket } = await connectSocket(join(dir, 'superego.sock'))
  const hello = await peer.call<Hello>('hello', { client: 'test', version: PROTOCOL_VERSION })
  const connect = async (client: string, from?: string) => {
    const other = await connectSocket(join(dir, 'superego.sock'))
    sockets.push(other.socket)
    await other.peer.call('hello', { client, version: PROTOCOL_VERSION, ...(from ? { from } : {}) })
    return other.peer
  }
  const sockets = [socket]
  return { peer, hello, connect, close: async () => { for (const s of sockets) s.destroy(); server.close(); await daemon.close() } }
}
type Replaced = { created: ThreadInfo; notes?: Record<string, string>; archiveError?: string }
const ids = async (peer: RpcPeer, archived = false) => (await peer.call<ThreadInfo[]>('thread.list', { archived })).map((t) => t.id)
const done = (peer: RpcPeer, id: string) => until(async () => (await peer.call<ThreadInfo[]>('thread.list', {})).find((t) => t.id === id)?.status.state === 'done')
/** The messages sent to a thread, in order. */
async function said(peer: RpcPeer, id: string) {
  const { value } = await peer.call<{ value: { entries: { kind: string; model?: { content: unknown }[] }[] } }>('thread.watch', { thread: id })
  return value.entries.filter((e) => e.kind === MESSAGE_ENTRY).map((e) => {
    const content = e.model![0]!.content
    return typeof content === 'string' ? content : (content as { text?: string }[]).map((b) => b.text ?? '').join('')
  })
}

it('starts one thread for one request, asked twice at once, again, and after a restart', async () => {
  const first = await open()
  expect(first.hello.features).toContain('start-once')
  const ask = { cwd: dir, title: 'Once', prompt: 'hello', options: { b: 1, a: 2 }, requestId: 'start.7' }
  const [one, two] = await Promise.all([first.peer.call<ThreadInfo>('thread.start', ask), first.peer.call<ThreadInfo>('thread.start', ask)])
  expect(two.id).toBe(one.id)
  await done(first.peer, one.id)
  await first.close()
  const second = await open()
  // The same however its params are put together, or it's dispatched.
  const again = await second.peer.call<ThreadInfo>('thread.start', { requestId: 'start.7', options: { a: 2, b: 1 }, prompt: 'hello', title: 'Once', cwd: dir })
  expect(again.id).toBe(one.id)
  expect(await ids(second.peer)).toEqual([one.id])
  expect(await said(second.peer, one.id)).toEqual(['hello'])
  // Anything else under it is refused, and isn't said to be a thread that wasn't made: there is one.
  const refused = await second.peer.call('thread.start', { ...ask, prompt: 'bye' }).catch((e: unknown) => e) as { kind: string; data?: { threadNotCreated?: boolean } }
  expect(refused.kind).toBe('conflict')
  expect(refused.data?.threadNotCreated).toBeUndefined()
  // Put away since, it's still the answer.
  await second.peer.call('thread.archive', { thread: one.id })
  expect(await second.peer.call('thread.start', ask)).toMatchObject({ id: one.id, archived: true })
  expect(await ids(second.peer)).toEqual([])
  await second.close()
})

it('sends the first message once when the daemon stopped between the thread and the message', async () => {
  let held!: () => void
  const holding = new Promise<void>((resolve) => { held = resolve })
  const first = await open([defineDaemonExtension({ name: 'hold', setup(s) { s.beforeSend(() => { held(); return new Promise<never>(() => {}) }) } })])
  const ask = { cwd: dir, prompt: 'hello', requestId: 'r1' }
  void first.peer.call('thread.start', ask).catch(() => {})
  await holding
  const [id] = await ids(first.peer)
  await first.close()
  const second = await open()
  expect(await said(second.peer, id!)).toEqual([])
  const again = await Promise.all([second.peer.call<ThreadInfo>('thread.start', ask), second.peer.call<ThreadInfo>('thread.start', ask)])
  expect(again.map((t) => t.id)).toEqual([id, id])
  await done(second.peer, id!)
  expect(await said(second.peer, id!)).toEqual(['hello'])
  expect(await ids(second.peer)).toEqual([id])
  await second.close()
})

it("makes it when asked again after it couldn't be, and a sent message isn't sent again to a thread put away since", async () => {
  let refuse = true
  const { peer, close } = await open([defineDaemonExtension({ name: 'guard', setup(s) { s.thread({ starting() { if (refuse) throw new Error('not now') } }) } })])
  const ask = { cwd: dir, prompt: 'hello', requestId: 'r1' }
  await expect(peer.call('thread.start', ask)).rejects.toMatchObject({ kind: 'refused', data: { threadNotCreated: true } })
  refuse = false
  const thread = await peer.call<ThreadInfo>('thread.start', ask)
  await done(peer, thread.id)
  const sent = await peer.call<{ submission: string }>('thread.send', { thread: thread.id, text: 'more', requestId: 'm1' })
  await until(async () => (await said(peer, thread.id)).length === 2)
  await done(peer, thread.id)
  await peer.call('thread.archive', { thread: thread.id })
  expect(await peer.call('thread.send', { thread: thread.id, text: 'more', requestId: 'm1' })).toEqual(sent)
  await expect(peer.call('thread.send', { thread: thread.id, text: 'more', requestId: 'm2' })).rejects.toMatchObject({ kind: 'archived' })
  await close()
})

it('replaces a thread once: asked twice at once, again after a restart, and with the old one left to put away', async () => {
  let refuse = true
  const guard = () => defineDaemonExtension({ name: 'guard', setup(s) { s.thread({ archiving() { if (refuse) throw new Error('still needed') } }) } })
  const first = await open([guard()])
  const old = await first.peer.call<ThreadInfo>('thread.start', { cwd: dir })
  const ask = { thread: old.id, cwd: dir, prompt: 'afresh', requestId: 'clear.1' }
  const [one, two] = await Promise.all([first.peer.call<Replaced>('thread.replace', ask), first.peer.call<Replaced>('thread.replace', ask)])
  expect(one.archiveError).toContain('still needed')
  expect(two).toMatchObject({ created: { id: one.created.id }, archiveError: one.archiveError })
  await done(first.peer, one.created.id)
  await first.close()
  refuse = false
  const second = await open([guard()])
  const again = await second.peer.call<Replaced>('thread.replace', ask)
  expect(again).toMatchObject({ created: { id: one.created.id }, notes: {} })
  // Its answer lost too: the old one is put away already.
  expect(await second.peer.call('thread.replace', ask)).toMatchObject({ created: { id: one.created.id }, notes: {} })
  expect(await ids(second.peer)).toEqual([one.created.id])
  expect(await ids(second.peer, true)).toEqual([old.id])
  expect(await said(second.peer, one.created.id)).toEqual(['afresh'])
  await expect(second.peer.call('thread.start', { cwd: dir, prompt: 'afresh', requestId: 'clear.1' })).rejects.toMatchObject({ kind: 'conflict' })
  await second.close()
})

it('makes another replacement when the first was put away for its message being refused', async () => {
  let refuse = true
  const { peer, close } = await open([defineDaemonExtension({ name: 'reject', setup(s) { s.beforeSend(() => { if (refuse) throw new Error('Not sent') }) } })])
  const old = await peer.call<ThreadInfo>('thread.start', { cwd: dir })
  const ask = { thread: old.id, cwd: dir, prompt: 'afresh', requestId: 'clear.1' }
  await expect(peer.call('thread.replace', ask)).rejects.toThrow(/Not sent/)
  expect(await ids(peer)).toEqual([old.id])
  refuse = false
  const { created } = await peer.call<Replaced>('thread.replace', ask)
  await done(peer, created.id)
  expect(await ids(peer)).toEqual([created.id])
  expect((await peer.call<Replaced>('thread.replace', ask)).created.id).toBe(created.id)
  expect(await said(peer, created.id)).toEqual(['afresh'])
  await close()
})

it('hands a thread off once, going on from where a stopped daemon got to', async () => {
  let hold = false
  let held!: () => void
  const holding = new Promise<void>((resolve) => { held = resolve })
  const first = await open([defineDaemonExtension({ name: 'hold', setup(s) { s.beforeSend(() => { if (hold) { held(); return new Promise<never>(() => {}) } }) } })])
  const old = await first.peer.call<ThreadInfo>('thread.start', { cwd: dir, prompt: 'hello' })
  await done(first.peer, old.id)
  hold = true
  const ask = { thread: old.id, requestId: 'handoff.1' }
  void first.peer.call('thread.handoff', ask).catch(() => {})
  await holding
  await first.close()
  const second = await open()
  const made = (await ids(second.peer)).filter((id) => id !== old.id)
  expect(made).toHaveLength(1)
  const [one, two] = await Promise.all([second.peer.call('thread.handoff', ask), second.peer.call('thread.handoff', ask)])
  expect(one).toEqual({ thread: made[0] })
  expect(two).toEqual(one)
  await done(second.peer, made[0]!)
  expect(await said(second.peer, made[0]!)).toHaveLength(1)
  expect((await ids(second.peer)).sort()).toEqual([old.id, made[0]].sort())
  await expect(second.peer.call('thread.handoff', { thread: old.id })).rejects.toThrow(/continued in thread/)
  await second.close()
})

it('answers which thread it made when its first message was refused, and sends it when asked again', async () => {
  let refuse = true
  const { peer, close } = await open([defineDaemonExtension({ name: 'reject', setup(s) { s.beforeSend(() => { if (refuse) throw new Error('Not sent') }) } })])
  const ask = { cwd: dir, prompt: 'hello', requestId: 'r1' }
  const answer = await peer.call<StartRefused>('thread.start', ask)
  expect(answer.refused).toMatch(/Not sent/)
  expect(await ids(peer)).toEqual([answer.thread.id])
  refuse = false
  expect(await peer.call('thread.start', ask)).toMatchObject({ id: answer.thread.id })
  await done(peer, answer.thread.id)
  expect(await said(peer, answer.thread.id)).toEqual(['hello'])
  // Without one, a failure, as ever.
  refuse = true
  await expect(peer.call('thread.start', { cwd: dir, prompt: 'hello' })).rejects.toThrow(/Not sent/)
  await close()
})

it('puts a machine to rest for the daemon that reaches it: nothing begins in any thread, all are read, until off or a restart', async () => {
  let api!: DaemonApi
  let hold: Promise<void> | undefined
  const ext = () => defineDaemonExtension({ name: 'ext', setup(s) { api = s; s.beforeSend(async () => { await hold }) } })
  const first = await open([ext()])
  const { peer } = first
  const home = await first.connect('superego-daemon')
  const thread = await peer.call<ThreadInfo>('thread.start', { cwd: dir, prompt: 'hello' })
  await done(peer, thread.id)
  // Home's link alone: not a window, the command line, an agent's shell, an extension, nor anyone it's passed on for.
  const denied = { kind: 'denied' }
  await expect(peer.call('machine.quiesce', {})).rejects.toMatchObject(denied)
  await expect((await first.connect('superego-daemon', thread.id)).call('machine.quiesce', {})).rejects.toMatchObject(denied)
  await expect(home.call('relay.as', { caller: { from: thread.id }, method: 'machine.quiesce', params: {} })).rejects.toMatchObject(denied)
  await expect(home.call('relay.as', { caller: { extension: 'x' }, method: 'action.run', params: { id: 'machine.quiesce' } })).rejects.toMatchObject(denied)
  for (const exposure of ['ui', 'cli', 'outside']) await expect(home.call('action.run', { id: 'machine.quiesce', exposure })).rejects.toMatchObject({ kind: 'not_exposed' })
  await expect(api.dispatch('machine.quiesce', {})).rejects.toMatchObject(denied)
  // A message on its way in is work: refused, and nothing rests.
  let release!: () => void
  hold = new Promise((resolve) => { release = resolve })
  const sending = peer.call('thread.send', { thread: thread.id, text: 'more' })
  await until(async () => (await home.call('machine.quiesce', {}).catch((e: { kind: string; data?: unknown }) => e) as { kind?: string })?.kind === 'busy')
  release()
  await sending
  await until(async () => (await said(peer, thread.id)).length === 2)
  await done(peer, thread.id)
  hold = undefined

  await home.call('machine.quiesce', {})
  const busy = { kind: 'busy', message: expect.stringContaining('put away') }
  const before = JSON.stringify(await api.threads.entries(thread.id, 100))
  await expect(peer.call('thread.send', { thread: thread.id, text: 'late' })).rejects.toMatchObject(busy)
  await expect(peer.call('thread.start', { cwd: dir })).rejects.toMatchObject({ ...busy, data: { threadNotCreated: true } })
  await expect(peer.call('thread.retry', { thread: thread.id })).rejects.toMatchObject(busy)
  await expect(peer.call('thread.archive', { thread: thread.id })).rejects.toMatchObject(busy)
  await expect(api.threads.send(thread.id, 'late')).rejects.toMatchObject(busy)
  await expect(api.threads.start({ prompt: 'late' })).rejects.toMatchObject(busy)
  await expect(api.threads.notice(thread.id, { text: 'late' })).rejects.toMatchObject(busy)
  await expect(api.threads.conversation(thread.id)).rejects.toMatchObject(busy)
  await api.threads.archive(thread.id, { whenIdle: true })
  expect(JSON.stringify(await api.threads.entries(thread.id, 100))).toBe(before)
  expect(await ids(peer)).toEqual([thread.id])
  expect(await said(peer, thread.id)).toEqual(['hello', 'more'])
  // Off, what waited for a thread to be done goes on.
  await home.call('machine.quiesce', { off: true })
  await until(async () => (await ids(peer, true)).includes(thread.id))
  await home.call('machine.quiesce', {})
  await first.close()
  const second = await open()
  const next = await second.peer.call<ThreadInfo>('thread.start', { cwd: dir, prompt: 'again' })
  await done(second.peer, next.id)
  await second.close()
})

it("answers which thread it handed off to when the handoff's message was refused, keeping what it said", async () => {
  let refuse = false
  const { peer, close } = await open([defineDaemonExtension({ name: 'reject', setup(s) { s.beforeSend(() => { if (refuse) throw new Error('Not sent') }) } })])
  const old = await peer.call<ThreadInfo>('thread.start', { cwd: dir, prompt: 'hello' })
  await done(peer, old.id)
  refuse = true
  const ask = { thread: old.id, requestId: 'handoff.1' }
  const answer = await peer.call<{ thread: string; refused?: string }>('thread.handoff', ask)
  expect(answer.refused).toMatch(/Not sent/)
  expect((await peer.call<ThreadInfo[]>('thread.list', {})).find((t) => t.id === old.id)?.continuedIn).toBe(answer.thread)
  const { value } = await peer.call<{ value: unknown }>('thread.watch', { thread: answer.thread })
  expect(JSON.stringify(value)).toContain('Not sent')
  expect(JSON.stringify(value)).toContain('hello')
  // Asked again, it's the same thread, and the message tried again.
  refuse = false
  expect(await peer.call('thread.handoff', ask)).toEqual({ thread: answer.thread })
  await done(peer, answer.thread)
  expect(await said(peer, answer.thread)).toHaveLength(1)
  await close()
})

it('lets go of what was asked for under a request once nobody can be asking any more', async () => {
  const snapshot = vi.spyOn(Harness, 'open')
  const { peer, close } = await open()
  const harness = await snapshot.mock.results[0]!.value as Harness
  const requests = async () => Object.keys((await harness.snapshot(Catalog, context))?.requests ?? {})
  const now = Date.now()
  const clock = vi.spyOn(Date, 'now')
  try {
    for (const [day, requestId] of [[0, 'a'], [20, 'b'], [31, 'c']] as const) {
      clock.mockReturnValue(now + day * 86_400_000)
      await peer.call('thread.start', { cwd: dir, requestId })
    }
    expect(await requests()).toEqual(['b', 'c'])
  } finally { clock.mockRestore(); snapshot.mockRestore() }
  await close()
})
