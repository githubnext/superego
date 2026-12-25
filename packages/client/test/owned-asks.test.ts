// What a process on a machine an extension owns asks of the computer whose it is (packages/daemon/src/away/asked.ts),
// over real daemons and a real link: answered by the machine's owner, told by the link which machine asks; refused to
// anyone else, on either side; bounded; and over as the link is. Nothing asked or answered is ever logged or kept.
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { connectSocket } from '@superegotools/daemon'
import { PROTOCOL_VERSION, QUESTION_LIMITS, RpcError, RpcPeer, type Json, type MachineQuestion, type ThreadInfo } from '@superegotools/protocol'
import { askHome, createAsked, HOME } from '../../daemon/src/away/asked.ts'
import { box, home, homeDaemon, linked, talk, until, workspace, type Box, type Workspace } from './owned-machines.ts'

let w: Workspace
let said: ReturnType<typeof vi.spyOn>[]
beforeEach(async () => { w = await workspace(); said = (['error', 'warn', 'log', 'info'] as const).map((say) => vi.spyOn(console, say).mockImplementation(() => {})) })
afterEach(async () => { await w.end(); vi.restoreAllMocks() })

const PARAMS = 'what-is-asked-77', ANSWER = 'what-is-answered-88'

/** A process on the box: a client of its daemon, as its command line is. `from`: in that thread's shell. */
async function on(b: Box, hello: Record<string, unknown> = {}) {
  const { peer, socket } = await connectSocket(`${b.dataDir}.sock`)
  w.cleanups.push(() => socket.destroy())
  await peer.call('hello', { client: 'ownedtest-cli', version: PROTOCOL_VERSION, ...hello })
  return { peer, ask: (name = 'vms.key', params?: Json) => peer.call<Json>('home.ask', { name, ...(params !== undefined ? { params } : {}) }) }
}

/** Every file under `dir`, its contents. */
function everything(dir: string): string {
  return readdirSync(dir, { withFileTypes: true }).map((entry) => {
    const path = join(dir, entry.name)
    return entry.isDirectory() ? everything(path) : entry.isFile() && statSync(path).size ? readFileSync(path, 'latin1') : ''
  }).join('\n')
}

it("answers a process on the machine, an agent's shell too, as the machine its link says it is; and keeps none of it", async () => {
  const b = await box(w)
  const asked: [string, MachineQuestion][] = []
  b.owner.asked = async (machine, question) => { asked.push([machine, question]); return { key: ANSWER } }
  const h = await homeDaemon(w, b)
  const there = await on(b)
  // It says it's another: it's answered as itself.
  expect(await there.ask('vms.key', { machine: 'another', what: PARAMS })).toEqual({ key: ANSWER })
  expect(asked).toEqual([[h.id, { name: 'vms.key', params: { machine: 'another', what: PARAMS } }]])
  const { id: thread } = await (await h.client()).there<ThreadInfo>('thread.start', { title: 'Seeds' })
  const agent = await on(b, { from: thread })
  expect(await agent.ask()).toEqual({ key: ANSWER })
  await expect(agent.ask('vms.key', PARAMS.repeat(400))).rejects.toMatchObject({ kind: 'too_large' })
  // Refused in the owner's own words, which aren't logged either.
  b.owner.asked = async () => { throw new RpcError('off', `Not for ${PARAMS}`, { hint: 'Turn it on.' }) }
  await expect(there.ask()).rejects.toMatchObject({ kind: 'owner', message: `Not for ${PARAMS}`, hint: 'Turn it on.' })

  const logs = [await (await h.client()).peer.call('action.log', {}), await there.peer.call('action.log', {})]
  const words = [JSON.stringify(logs), said.map((spy) => JSON.stringify(spy.mock.calls)).join(), everything(w.dir)].join('\n')
  expect(words).toContain('asked vms.key')
  for (const secret of [PARAMS, ANSWER]) expect(words).not.toContain(secret)
})

it("is asked by nobody at home, nor for another machine: not a window, an agent's shell or an extension", async () => {
  const b = await box(w), other = await box(w, 'other')
  const asked: string[] = []
  b.owner.asked = async (machine) => { asked.push(machine); return ANSWER }
  const h = await homeDaemon(w, b)
  const window = await h.client(), agent = await h.client({ from: '7' })
  for (const client of [window, agent]) {
    await expect(client.there('home.ask', { name: 'vms.key' })).rejects.toMatchObject({ kind: 'invalid' })
    await expect(client.there('action.run', { id: 'home.ask', params: { name: 'vms.key' } })).rejects.toMatchObject({ kind: 'invalid' })
    // Home is nobody's machine.
    await expect(client.peer.call('home.ask', { name: 'vms.key' })).rejects.toMatchObject({ kind: 'no_home' })
  }
  await expect(h.api.machines.call(h.id, 'home.ask', { name: 'vms.key' })).rejects.toMatchObject({ kind: 'invalid' })
  await expect(h.api.dispatch('home.ask', { name: 'vms.key' })).rejects.toThrow()
  // A machine that isn't its owner's has no home here; what calls itself a home there without being its daemon isn't one.
  const stranger = await on(other)
  await expect(stranger.ask()).rejects.toMatchObject({ kind: 'no_home' })
  const fake = await on(other, { client: 'someone', features: [HOME] })
  fake.peer.handle('home.ask', () => 'mine')
  await expect(stranger.ask()).rejects.toMatchObject({ kind: 'no_home' })
  // Passed on for a caller, or by the daemon that has it, it's no process there that asks.
  await expect(stranger.peer.call('relay.as', { caller: {}, method: 'home.ask', params: { name: 'vms.key' } })).rejects.toMatchObject({ kind: 'invalid' })
  const daemon = await on(b, { client: 'ownedtest-daemon' })
  await expect(daemon.ask()).rejects.toMatchObject({ kind: 'denied' })
  expect(asked).toEqual([])
})

it('refuses what nobody answers, a name that is none, an answer too large; and a flood, until it slows down', async () => {
  const b = await box(w)
  const h = await homeDaemon(w, b)
  const { ask } = await on(b)
  await expect(ask()).rejects.toMatchObject({ message: 'Nothing here answers that' })
  for (const name of ['key', 'Vms.key', `vms.${'k'.repeat(QUESTION_LIMITS.name)}`, 'vms.key now']) await expect(ask(name)).rejects.toMatchObject({ kind: 'invalid_params' })
  b.owner.asked = async () => 'a'.repeat(QUESTION_LIMITS.answer)
  await expect(ask()).rejects.toMatchObject({ kind: 'too_large' })
  let going = 0, most = 0, answered = 0
  b.owner.asked = async () => { most = Math.max(most, ++going); await new Promise((resolve) => setTimeout(resolve, 5)); going--; answered++; return null }
  const all = await Promise.allSettled(Array.from({ length: 200 }, () => ask()))
  expect(all.filter((r) => r.status === 'rejected').every((r) => (r.reason as RpcError).kind === 'busy')).toBe(true)
  expect(most).toBeLessThanOrEqual(8)
  expect(answered).toBeLessThanOrEqual(30)
  // The link is as good as ever; and a new one doesn't start its count over.
  expect(await h.state()).toBe('connected')
  while (await ask().then(() => true, () => false)) { /* Until it has used up what it may. */ }
  await expect(ask()).rejects.toMatchObject({ kind: 'busy' })
  await until(() => ask().then(() => true, () => false), 'its turn again', 5_000)
})

it('says at once that home is away: asleep, its link gone, or never there; and goes with the link, home told to stop', async () => {
  const b = await box(w)
  const h = await home(w, b.owner)
  let aborted: unknown
  let reached = false
  b.owner.asked = (_machine, _question, { signal }) => new Promise((_, reject) => { reached = true; signal.addEventListener('abort', () => { aborted = signal.reason; reject(signal.reason as Error) }) })
  const id = await linked(h, b)
  await talk(h, id, 'Hello')
  const { ask } = await on(b)
  const asking = ask().then(() => 'answered', (error: RpcError) => error)
  await until(() => reached, 'it to be asked')
  // Home restarts in the middle of it.
  await h.close()
  expect(await asking).toMatchObject({ kind: 'no_home', hint: 'Try again once it’s back.' })
  expect(aborted).toBeDefined()
  const before = Date.now()
  await expect(ask()).rejects.toMatchObject({ kind: 'no_home', message: expect.stringContaining("isn't connected") })
  expect(Date.now() - before).toBeLessThan(500)
  b.owner.asked = async () => ANSWER
  const again = await home(w, b.owner)
  await until(() => again.state(id) === 'connected', 'the link')
  expect(await ask()).toBe(ANSWER)
})

it('gives up on a home that has gone quiet, or takes too long, and passes nothing on to one that is quiet', async () => {
  const pair = (handle: (question: MachineQuestion) => unknown, heard = Date.now()) => ({ offering: () => [{ info: { id: 'c', kind: 'd', label: 'home', connectedAt: 0, activeAt: 0, via: 'socket' as const }, heard, call: async <T,>(_: string, params: unknown) => await handle(params as MachineQuestion) as T }] })
  const passed = vi.fn(() => 1)
  await expect(askHome(pair(passed, Date.now() - 13_000), 'd', { name: 'vms.key' })).rejects.toMatchObject({ kind: 'no_home' })
  expect(passed).not.toHaveBeenCalled()
  await expect(askHome(pair(() => new Promise(() => {})), 'd', { name: 'vms.key' }, { answer: 10, home: 20, silent: 100 })).rejects.toMatchObject({ kind: 'no_home', message: expect.stringContaining('in time') })
  expect(await askHome(pair(passed), 'd', { name: 'vms.key' })).toBe(1)
})

it('is no longer answered once it is going to sleep, or put away', async () => {
  const b = await box(w)
  const h = await home(w, b.owner)
  b.owner.asked = async () => ANSWER
  const id = await linked(h, b)
  const { ask } = await on(b)
  expect(await ask()).toBe(ANSWER)
  h.away.store.transaction(() => h.away.machines.change(id, { reserved: 'job' }))
  await expect(ask()).rejects.toMatchObject({ kind: 'busy' })
  h.away.store.transaction(() => h.away.machines.change(id, { reserved: null }))
  expect(await ask()).toBe(ANSWER)
  // Its extension off: nobody there to answer.
  h.release?.()
  await expect(ask()).rejects.toMatchObject({ kind: 'no_home' })
})

it('counts what a machine asks across its links', async () => {
  let peers: RpcPeer[] = []
  const asked = createAsked({ ask: async () => 1, may: () => {}, flood: { burst: 2, every: 60_000, together: 1 } })
  const link = () => {
    const ends = {} as { a: RpcPeer; b: RpcPeer }
    ends.a = new RpcPeer((line) => { queueMicrotask(() => ends.b.receive(line)) })
    ends.b = new RpcPeer((line) => { queueMicrotask(() => ends.a.receive(line)) })
    peers = [ends.a, ends.b]
    asked.serve('vm', ends.a)
    return () => ends.b.call('home.ask', { name: 'vms.key' })
  }
  const first = link()
  expect([await first(), await first()]).toEqual([1, 1])
  for (const peer of peers) peer.close()
  await expect(link()()).rejects.toMatchObject({ kind: 'busy' })
})
