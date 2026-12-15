// Snoozing a thread (`thread.snooze`): out of the list while it runs on, back by itself when it needs the user, at its
// time (across a restart too), or when the user writes to it, looks at it or unsnoozes it; never for a routine wake.
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { defineApp, PROTOCOL_VERSION, unread, type RpcPeer, type ThreadInfo } from '@superegotools/protocol'
import { connectSocket, defineDaemonExtension, listen, openDaemon, type DaemonApi, type StatusContribution } from '../src/index.ts'
import { SAY_NOTHING } from '../src/agent-settings.ts'
import { until } from './until.ts'

const SUPEREGO = defineApp({ name: 'superego', id: 'superego' })
let dir: string
beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), 'superego-snooze-')) })
afterEach(async () => { await rm(dir, { recursive: true, force: true }) })

/**
 * A daemon with an extension (`api`) that can tell threads things and say one asks the user something (`asking`, as
 * given: what's asked as it starts).
 */
async function open(asking = new Map<string, StatusContribution>()) {
  process.env.SUPEREGO_MODEL = 'faux'
  let api: DaemonApi | undefined
  const checks = defineDaemonExtension({ name: 'checks', title: 'Checks', setup(superego) { api = superego; superego.status((id) => asking.get(id)) } })
  const daemon = await openDaemon({ app: SUPEREGO, dataDir: join(dir, 'home'), defaultCwd: dir, extensions: [checks] })
  const server = await listen(daemon, join(dir, 'home', 'superego.sock'))
  const { peer, socket } = await connectSocket(join(dir, 'home', 'superego.sock'))
  await peer.call('hello', { client: 'test', version: PROTOCOL_VERSION })
  return { peer, api: api!, asking, close: async () => { socket.destroy(); server.close(); await daemon.close() } }
}

const listed = async (peer: RpcPeer, params: { snoozed?: boolean; archived?: boolean } = {}) => (await peer.call<ThreadInfo[]>('thread.list', params)).map((t) => t.id)
const find = async (peer: RpcPeer, id: string) => [...await peer.call<ThreadInfo[]>('thread.list', {}), ...await peer.call<ThreadInfo[]>('thread.list', { snoozed: true })].find((t) => t.id === id)!
const snooze = (peer: RpcPeer, thread: string, until?: number) => peer.call<{ at: number; until?: number }>('action.run', { id: 'thread.snooze', params: { thread, ...(until ? { until } : {}) } })
/** A thread that answered once, and was seen: idle. */
async function seenThread(peer: RpcPeer) {
  const thread = await peer.call<ThreadInfo>('thread.start', { cwd: dir, prompt: 'hello' })
  await until(async () => (await find(peer, thread.id)).status.state === 'done')
  await peer.call('thread.seen', { thread: thread.id })
  return thread
}

it('leaves the list while it runs on, listed with snoozed, reachable by id; archiving wins', async () => {
  const { peer, api, close } = await open()
  const thread = await seenThread(peer)
  const other = await seenThread(peer)
  const until_ = Date.now() + 3_600_000
  const said = await snooze(peer, thread.id, until_)
  expect(said).toEqual({ at: expect.any(Number), until: until_ })
  expect(await listed(peer)).toEqual([other.id])
  expect(await listed(peer, { snoozed: true })).toEqual([thread.id])
  const info = await find(peer, thread.id)
  expect(info.snoozed).toEqual({ at: said.at, until: until_ })
  // Never unread while snoozed, as the one rule has it.
  expect(unread({ ...info, status: { state: 'done' } })).toBe(false)
  // An extension's list has it, as it runs on; it can be told to, read, and woken without coming back.
  expect((await api.threads.list()).map((t) => t.id)).toContain(thread.id)
  expect((await api.threads.list({ snoozed: false })).map((t) => t.id)).not.toContain(thread.id)
  expect((await peer.call<{ thread: ThreadInfo }>('thread.read', { thread: thread.id })).thread.snoozed).toBeDefined()
  // A snoozed thread's list watch, and the rest's.
  const watched = await peer.call<{ value: ThreadInfo[] }>('threads.watch', { snoozed: true })
  expect(watched.value.map((t) => t.id)).toEqual([thread.id])
  expect((await peer.call<{ value: ThreadInfo[] }>('threads.watch', {})).value.map((t) => t.id)).toEqual([other.id])
  // Refused: a time gone, an archived thread. Archiving a snoozed one ends its snooze.
  await expect(snooze(peer, other.id, Date.now() - 1000)).rejects.toMatchObject({ kind: 'invalid' })
  await peer.call('thread.archive', { thread: thread.id })
  expect(await listed(peer, { snoozed: true })).toEqual([])
  const archived = (await peer.call<ThreadInfo[]>('thread.list', { archived: true })).find((t) => t.id === thread.id)!
  expect(archived.snoozed).toBeUndefined()
  await expect(snooze(peer, thread.id)).rejects.toMatchObject({ kind: 'archived' })
  await peer.call('thread.unarchive', { thread: thread.id })
  expect((await find(peer, thread.id)).snoozed).toBeUndefined()
  await close()
})

it("comes back when it needs the user: something new to read, a question; not for what needed them as it was snoozed", async () => {
  const { peer, api, asking, close } = await open()
  // Snoozed while unread: that it's done doesn't bring it back, nor does a quiet notice.
  const thread = await peer.call<ThreadInfo>('thread.start', { cwd: dir, prompt: 'hello' })
  await until(async () => (await find(peer, thread.id)).status.state === 'done')
  await snooze(peer, thread.id)
  await api.threads.notice(thread.id, { text: 'Started a lane.', quiet: true })
  await new Promise((resolve) => setTimeout(resolve, 200))
  expect((await find(peer, thread.id)).snoozed).toBeDefined()
  // A notice with news: back, unread, saying why it came back.
  await api.threads.notice(thread.id, { text: 'Checks failed on #12.' })
  await until(async () => (await listed(peer)).includes(thread.id))
  const back = await find(peer, thread.id)
  expect(back.snoozed).toBeUndefined()
  expect(back.unsnoozed).toEqual({ at: expect.any(Number), woke: 'needed' })
  expect(back.status).toEqual({ state: 'done', msg: 'Checks failed on #12.' })
  // Looked at: no longer saying how its snooze ended.
  await peer.call('thread.seen', { thread: thread.id })
  expect((await find(peer, thread.id)).unsnoozed).toBeUndefined()

  // A question asked while snoozed brings it back; one it was asking as it was snoozed doesn't, until asked again.
  asking.set(thread.id, { kind: 'question', msg: 'Which branch?' })
  api.invalidate()
  await until(async () => (await find(peer, thread.id)).status.state === 'blocked')
  await snooze(peer, thread.id)
  await new Promise((resolve) => setTimeout(resolve, 200))
  expect((await find(peer, thread.id)).snoozed).toBeDefined()
  asking.delete(thread.id)
  api.invalidate()
  await until(async () => (await find(peer, thread.id)).status.state !== 'blocked')
  expect((await find(peer, thread.id)).snoozed).toBeDefined()
  asking.set(thread.id, { kind: 'question', msg: 'Which branch?' })
  api.invalidate()
  await until(async () => (await listed(peer)).includes(thread.id))
  expect((await find(peer, thread.id)).unsnoozed?.woke).toBe('needed')
  await close()
})

it("stays snoozed through routine: a wake whose run says nothing, an extension's message; back when the user writes", async () => {
  const { peer, api, close } = await open()
  const thread = await seenThread(peer)
  await snooze(peer, thread.id)
  const answers = async () => JSON.stringify((await peer.call<{ value: unknown }>('thread.watch', { thread: thread.id })).value).match(/"role":"assistant"/g)?.length ?? 0
  await api.threads.notice(thread.id, { text: 'A lane finished.', agent: `A lane finished. ${SAY_NOTHING}`, wake: true })
  await until(async () => await answers() === 2 && (await find(peer, thread.id)).status.state !== 'working')
  await api.threads.send(thread.id, `Tick. ${SAY_NOTHING}`)
  await until(async () => await answers() === 3 && (await find(peer, thread.id)).status.state !== 'working')
  await new Promise((resolve) => setTimeout(resolve, 200))
  const still = await find(peer, thread.id)
  expect(still.snoozed).toBeDefined()
  expect(still.status.state).toBe('idle')
  // The user writing to it: back, nothing kept of why.
  await peer.call('thread.send', { thread: thread.id, text: 'Anything new?' })
  const back = await find(peer, thread.id)
  expect(back.snoozed).toBeUndefined()
  expect(back.unsnoozed).toBeUndefined()
  // Unsnoozed by hand: said so.
  await until(async () => (await find(peer, thread.id)).status.state === 'done')
  await peer.call('thread.seen', { thread: thread.id })
  await snooze(peer, thread.id)
  expect(await peer.call('action.run', { id: 'thread.unsnooze', params: { thread: thread.id } })).toEqual({ unsnoozed: true })
  expect((await find(peer, thread.id)).unsnoozed?.woke).toBe('user')
  expect(await peer.call('action.run', { id: 'thread.unsnooze', params: { thread: thread.id } })).toEqual({ unsnoozed: false })
  await close()
})

it('comes back at its time, a restart in between too; one due while the daemon was down comes back as it starts', async () => {
  let { peer, close } = await open()
  const thread = await seenThread(peer)
  const later = await seenThread(peer)
  const gone = await seenThread(peer)
  await snooze(peer, thread.id, Date.now() + 300)
  await until(async () => (await listed(peer)).includes(thread.id))
  expect((await find(peer, thread.id)).unsnoozed?.woke).toBe('time')

  // One due after a restart, and one due while it's down.
  await snooze(peer, later.id, Date.now() + 1500)
  await snooze(peer, gone.id, Date.now() + 300)
  await close()
  await new Promise((resolve) => setTimeout(resolve, 500))
  ;({ peer, close } = await open())
  await until(async () => (await listed(peer)).includes(gone.id))
  expect((await find(peer, gone.id)).unsnoozed?.woke).toBe('time')
  expect(await listed(peer, { snoozed: true })).toEqual([later.id])
  await until(async () => (await listed(peer)).includes(later.id), 5000)
  expect((await find(peer, later.id)).unsnoozed?.woke).toBe('time')
  await close()
}, 20_000)

it('keeps what it no longer needs the user for: a question answered while snoozed, asked again after a restart, brings it back', async () => {
  let { peer, api, asking, close } = await open()
  const thread = await seenThread(peer)
  const question: StatusContribution = { kind: 'question', msg: 'Which branch?' }
  asking.set(thread.id, question)
  api.invalidate()
  await until(async () => (await find(peer, thread.id)).status.state === 'blocked')
  await snooze(peer, thread.id)
  // Answered while snoozed: no longer what it needed as it was snoozed, kept so.
  asking.delete(thread.id)
  api.invalidate()
  await until(async () => (await find(peer, thread.id)).status.state !== 'blocked')
  await new Promise((resolve) => setTimeout(resolve, 200))
  expect((await find(peer, thread.id)).snoozed).toBeDefined()
  await close()

  // Asked again as it starts: back.
  ;({ peer, close } = await open(new Map([[thread.id, question]])))
  await until(async () => (await listed(peer)).includes(thread.id))
  expect((await find(peer, thread.id)).unsnoozed?.woke).toBe('needed')
  await close()
}, 20_000)
