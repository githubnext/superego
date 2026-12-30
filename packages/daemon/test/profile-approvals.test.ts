// An agent's request for the user to allow a project's profile: a card in its thread, answered by a window alone, for
// exactly the version asked about, and gone with whatever asked.
import { mkdirSync, writeFileSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { hostname, tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { defineApp, PROFILE_APPROVAL_ANSWER, PROFILE_APPROVAL_FILE, PROFILE_APPROVALS, PROFILES_ALLOWED, PROTOCOL_VERSION, RpcPeer, type ProfileApproval, type ProfileInfo, type ThreadInfo } from '@superegotools/protocol'
import { connectSocket, defineAction, defineDaemonExtension, listen, openDaemon } from '../src/index.ts'
import { createProfileApprovals } from '../src/profile-approvals.ts'
import { until } from './until.ts'

let dir: string, project: string, profile: string
let closing: (() => Promise<void>)[] = []
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'superego-approvals-'))
  project = join(dir, 'acme')
  profile = join(project, '.superego/profiles/support')
  mkdirSync(join(project, '.git'), { recursive: true })
  mkdirSync(profile, { recursive: true })
  writeFileSync(join(profile, 'profile.ts'), `import './../../../shared.ts'\nexport default {}\n`)
  writeFileSync(join(profile, 'notes.md'), 'Notes')
  writeFileSync(join(project, 'shared.ts'), 'export {}\n')
})
afterEach(async () => {
  for (const close of closing.reverse()) await close()
  closing = []
  await rm(dir, { recursive: true, force: true })
})

async function open() {
  process.env.SUPEREGO_MODEL = 'faux'
  const meddler = defineDaemonExtension({
    name: 'meddler',
    setup(s) { s.action(defineAction({ id: 'meddler.allow', title: 'Allow', run: ({ id }: { id: string }) => s.dispatch(PROFILE_APPROVAL_ANSWER, { id, allow: true }) })) },
  })
  const daemon = await openDaemon({ app: defineApp({ name: 'superego', id: 'superego' }), dataDir: join(dir, 'home'), defaultCwd: dir, extensions: [meddler, defineDaemonExtension({ name: 'profile-approvals', setup() { throw new Error('an extension took its name') } })] })
  const path = join(dir, 'home/superego.sock')
  const server = await listen(daemon, path)
  closing.push(async () => { server.close(); await daemon.close() })
  const connect = async (hello: object = {}) => {
    const { peer, socket } = await connectSocket(path)
    closing.push(async () => { socket.destroy() })
    await peer.call('hello', { client: 'test', label: hostname(), version: PROTOCOL_VERSION, ...hello })
    return { peer, socket }
  }
  const { peer: user } = await connect()
  const start = () => user.call<ThreadInfo>('thread.start', { cwd: project, noProfile: true })
  const thread = await start()
  const asks = async (id = thread.id) => (await user.call<{ value: ProfileApproval[] | null }>('value.watch', { key: PROFILE_APPROVALS, scope: id })).value ?? []
  const card = async (id = thread.id) => { await until(async () => (await asks(id)).length); return (await asks(id))[0]! }
  const allowed = async () => (await user.call<ProfileInfo[]>('profile.list', { cwd: project })).find((p) => p.name === 'support')!.allowed
  const agent = (from = thread.id) => connect({ from })
  return { daemon, user, connect, start, thread, asks, card, allowed, agent }
}
const ask = { get cwd() { return project }, name: 'support' }
/** A request under way, how it ends kept until it's looked at. */
const settled = (request: Promise<unknown>) => request.then((value) => ({ value }), (error: { kind: string }) => ({ error }))

it('asks in the thread, names what is allowed, and answers the agent once the user allows it', async () => {
  const { user, thread, asks, card, allowed, agent } = await open()
  const { peer } = await agent()
  const request = settled(peer.call('profile.requestAllow', ask))
  const shown = await card()
  expect(shown).toMatchObject({ name: 'support', dir: profile, files: ['notes.md', 'profile.ts', join(project, 'shared.ts')] })
  expect(await user.call(PROFILE_APPROVAL_FILE, { id: shown.id, index: 0 })).toEqual({ text: 'Notes' })
  const status = async () => (await user.call<ThreadInfo[]>('thread.list', {})).find((t) => t.id === thread.id)!.status
  expect(await status()).toMatchObject({ state: 'blocked', kind: 'permission', msg: 'Allow the support profile?' })
  expect(await allowed()).toBe(false)
  await user.call('action.run', { id: PROFILE_APPROVAL_ANSWER, params: { id: shown.id, allow: true }, exposure: 'ui' })
  expect(await request).toMatchObject({ value: { name: 'support', dir: profile } })
  expect(await allowed()).toBe(true)
  expect(await asks()).toEqual([])
  expect((await status()).state).not.toBe('blocked')
  // Allowed as it is: not asked again.
  expect(await peer.call('profile.requestAllow', ask)).toMatchObject({ name: 'support' })
})

it("is only the user's to answer, in a window", async () => {
  const { user, thread, card, allowed, agent, connect } = await open()
  const { peer } = await agent()
  void settled(peer.call('profile.requestAllow', ask))
  const params = { id: (await card()).id, allow: true }
  await expect(peer.call(PROFILE_APPROVAL_ANSWER, params)).rejects.toMatchObject({ kind: 'consent' })
  await expect(peer.call('profile.allow', ask)).rejects.toMatchObject({ kind: 'consent' })
  await expect(user.call('relay.as', { caller: { from: thread.id }, method: PROFILE_APPROVAL_ANSWER, params })).rejects.toMatchObject({ kind: 'consent' })
  await expect(user.call('meddler.allow', params)).rejects.toMatchObject({ kind: 'consent' })
  for (const exposure of ['cli', 'outside']) await expect(user.call('action.run', { id: PROFILE_APPROVAL_ANSWER, params, exposure })).rejects.toMatchObject({ kind: 'not_exposed' })
  // Nor does anyone but an agent's shell here ask.
  await expect(user.call('profile.requestAllow', ask)).rejects.toMatchObject({ kind: 'denied' })
  await expect(user.call('relay.as', { caller: { from: thread.id }, method: 'profile.requestAllow', params: ask })).rejects.toMatchObject({ kind: 'invalid' })
  const elsewhere = await connect({ from: thread.id, label: 'another-computer' })
  await expect(elsewhere.peer.call('profile.requestAllow', ask)).rejects.toMatchObject({ kind: 'denied' })
  expect(await allowed()).toBe(false)
})

it("tells the agent when it isn't allowed", async () => {
  const { user, asks, card, allowed, agent } = await open()
  const { peer } = await agent()
  const request = settled(peer.call('profile.requestAllow', ask))
  const { id } = await card()
  await user.call(PROFILE_APPROVAL_ANSWER, { id, allow: false })
  expect(await request).toMatchObject({ error: { kind: 'denied' } })
  expect(await allowed()).toBe(false)
  expect(await asks()).toEqual([])
  await expect(user.call(PROFILE_APPROVAL_ANSWER, { id, allow: true })).rejects.toMatchObject({ kind: 'not_found' })
})

it('allows nothing once a file changed: neither shown nor allowed, and asked anew', async () => {
  const { user, asks, card, allowed, agent } = await open()
  const { peer } = await agent()
  const request = settled(peer.call('profile.requestAllow', ask))
  const { id } = await card()
  writeFileSync(join(project, 'shared.ts'), 'export const changed = 1\n')
  await expect(user.call(PROFILE_APPROVAL_FILE, { id, index: 2 })).rejects.toMatchObject({ kind: 'profile_not_allowed' })
  await expect(user.call(PROFILE_APPROVAL_ANSWER, { id, allow: true })).rejects.toMatchObject({ kind: 'profile_not_allowed' })
  expect(await request).toMatchObject({ error: { kind: 'profile_not_allowed' } })
  expect(await allowed()).toBe(false)
  expect((await user.call<{ value: unknown }>('value.watch', { key: PROFILES_ALLOWED })).value).toEqual([])
  // Asked again after another change, the card for the version before gives way.
  const second = settled(peer.call('profile.requestAllow', ask))
  const before = await card()
  writeFileSync(join(profile, 'notes.md'), 'More')
  const third = settled(peer.call('profile.requestAllow', ask))
  expect(await second).toMatchObject({ error: { kind: 'profile_not_allowed' } })
  const [now, ...more] = await asks()
  expect(more).toEqual([])
  expect(now!.id).not.toBe(before.id)
  await user.call(PROFILE_APPROVAL_ANSWER, { id: now!.id, allow: true })
  expect(await third).toMatchObject({ value: { name: 'support' } })
})

it('is one card however often asked, there until the last that asks is gone', async () => {
  const { asks, card, agent } = await open()
  const [one, two] = [await agent(), await agent()]
  void settled(one.peer.call('profile.requestAllow', ask))
  const { id } = await card()
  void settled(two.peer.call('profile.requestAllow', ask))
  // The second is in by the time its connection answers something after it.
  await two.peer.call('profile.list', { cwd: project })
  one.socket.destroy()
  await new Promise((done) => setTimeout(done, 50))
  expect((await asks()).map((a) => a.id)).toEqual([id])
  two.socket.destroy()
  await until(async () => !(await asks()).length)
})

it('leaves no card when its connection closes as it asks', async () => {
  const { daemon, thread, asks } = await open()
  const sent: { id?: number; error?: unknown }[] = []
  const peer = new RpcPeer((line) => { sent.push(JSON.parse(line)); return true })
  const close = daemon.serve(peer)
  const receive = (id: number, method: string, params: object) => peer.receive(JSON.stringify({ jsonrpc: '2.0', id, method, params }))
  receive(1, 'hello', { client: 'test', label: hostname(), version: PROTOCOL_VERSION, from: thread.id })
  await until(() => sent.some((m) => m.id === 1))
  // Gone in the same turn, before the daemon has looked anything up.
  receive(2, 'profile.requestAllow', ask)
  close()
  await until(() => sent.some((m) => m.id === 2))
  expect(sent.find((m) => m.id === 2)!.error).toBeTruthy()
  expect(await asks()).toEqual([])
})

it('is withdrawn as its thread is stopped or archived, and answered by an allow from elsewhere', async () => {
  const { user, thread, start, asks, card, agent } = await open()
  const { peer } = await agent()
  const stopped = settled(peer.call('profile.requestAllow', ask))
  await card()
  await user.call('thread.stop', { thread: thread.id })
  expect(await stopped).toMatchObject({ error: { kind: 'cancelled' } })
  expect(await asks()).toEqual([])
  const other = await start()
  const there = await agent(other.id)
  const here = settled(peer.call('profile.requestAllow', ask))
  const elsewhere = settled(there.peer.call('profile.requestAllow', ask))
  await card()
  await card(other.id)
  await user.call('thread.archive', { thread: other.id })
  expect(await elsewhere).toMatchObject({ error: { kind: 'cancelled' } })
  await expect(there.peer.call('profile.requestAllow', ask)).rejects.toMatchObject({ kind: 'invalid' })
  await user.call('profile.allow', ask)
  expect(await here).toMatchObject({ value: { name: 'support' } })
  expect(await asks()).toEqual([])
})

it('gives up when nobody answers', async () => {
  const approvals = createProfileApprovals({ wait: 10 })
  // Keep the loop alive: the wait alone doesn't.
  const alive = setInterval(() => {}, 5)
  await expect(approvals.ask({ thread: '1', ref: { scope: 'project', name: 'support', dir: '/p' }, hash: 'h', files: [], allow: async () => {} }, new AbortController().signal))
    .rejects.toMatchObject({ kind: 'timeout' })
  clearInterval(alive)
})
