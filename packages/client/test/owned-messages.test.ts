// What's written to, and read of, threads on a machine that sleeps (packages/daemon/src/away): messages held and sent
// once, in order, whatever the machine does meanwhile; taken back; answers from the copies; and threads that are only
// here. Over real links to real daemons, as owned-machines.test.ts.
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { HELD, isKept, PROTOCOL_VERSION, type HeldMessage, type ReturnedMessage, type RpcPeer, type ThreadInfo } from '@superegotools/protocol'
import { connectSocket, defineDaemonExtension, listen, openDaemon } from '@superegotools/daemon'
import { machineHub } from '../src/index.ts'
import { box, home, homeApp, linked, SHORT, talk, until, VM, workspace, type Box, type Home, type Workspace } from './owned-machines.ts'

let w: Workspace
beforeEach(async () => { w = await workspace(); for (const say of ['error', 'warn'] as const) vi.spyOn(console, say).mockImplementation(() => {}) })
afterEach(async () => { await w.end(); vi.restoreAllMocks() })

type View = { value: { entries: { id: number; kind: string; model?: { role: string; content: unknown }[] }[] } }
/** What the user said in a thread, in order. */
const said = async (h: Home, id: string, thread: string) => (await h.call<View>(id, 'thread.watch', { thread })).value.entries
  .flatMap((entry) => entry.model ?? []).filter((m) => m.role === 'user').map((m) => typeof m.content === 'string' ? m.content : (m.content as { text?: string }[]).map((part) => part.text ?? '').join(''))
const asleep = async (h: Home, id: string) => { await h.away.sleep('vms', id); await until(() => h.state(id) === 'asleep' && !h.entry(id).sleep?.pausing, 'it asleep') }
const send = (h: Home, id: string, thread: string, text: string, requestId = text) => h.call<{ submission: string }>(id, 'thread.send', { thread, text, requestId })
const held = (h: Home, id: string, thread: string) => h.away.machines.held({ machine: id, thread })

it('wakes for a message, and sends what was written meanwhile once, in order', async () => {
  const b = await box(w)
  const h = await home(w, b.owner)
  const id = await linked(h, b)
  const thread = await talk(h, id, 'one')
  // Up, with nothing before it, it's passed on, and answered as its thread answers.
  expect((await send(h, id, thread, 'two')).submission).toMatch(/^\d+$/)
  expect(held(h, id, thread)).toEqual([])
  await until(async () => (await h.call<{ thread: ThreadInfo }>(id, 'thread.read', { thread })).thread.status.state === 'done')
  await asleep(h, id)
  const start = b.owner.start
  let go!: () => void
  b.owner.start = async (machine, call) => { await new Promise<void>((resolve) => { go = resolve }); await start(machine, call) }
  expect(await send(h, id, thread, 'three')).toEqual({ submission: 'three' })
  expect(h.state(id)).toBe('waking')
  await until(() => go)
  await h.call(id, 'action.run', { id: 'thread.send', params: { thread, text: 'four', requestId: 'four' }, exposure: 'cli' })
  // The same again is the same one; another under its id isn't.
  await send(h, id, thread, 'three')
  await expect(send(h, id, thread, 'thirty', 'three')).rejects.toMatchObject({ kind: 'conflict' })
  expect(held(h, id, thread)).toMatchObject([{ id: 'three', text: 'three' }, { id: 'four', text: 'four' }])
  go()
  await until(() => held(h, id, thread).length === 0, 'them to go')
  await until(async () => (await said(h, id, thread)).length === 4)
  expect(await said(h, id, thread)).toEqual(['one', 'two', 'three', 'four'])
  // Sent again after it went: it isn't sent twice.
  await send(h, id, thread, 'three')
  await new Promise((resolve) => setTimeout(resolve, 100))
  expect(await said(h, id, thread)).toHaveLength(4)
  expect(b.transports()).not.toContain('STOPPED')
})

it('sends one written at each step of falling asleep and waking once, in order', async () => {
  const b = await box(w)
  const h = await home(w, b.owner)
  const id = await linked(h, b)
  const thread = await talk(h, id, 'zero')
  const texts = ['zero']
  const write = (text: string) => { texts.push(text); void send(h, id, thread, text) }
  const { look, start, stop, started } = b.owner
  let at = ''
  const step = <A extends unknown[], R>(name: string, was: (...args: A) => Promise<R>) => async (...args: A) => {
    if (at === `${name} before`) { at = ''; write(name + ' before') }
    const answer = await was(...args)
    if (at === `${name} after`) { at = ''; write(name + ' after') }
    return answer
  }
  Object.assign(b.owner, { look: step('look', look), start: step('start', start), stop: step('stop', stop), started: step('started', started!) })
  for (const when of ['settling', 'stop before', 'stop after', 'start before', 'start after', 'look after', 'started before', 'started after']) {
    at = when
    const off = when === 'settling' ? h.relay.watch(() => { if (at === 'settling' && h.state(id) === 'asleep') { at = ''; write('settling') } }) : () => {}
    await h.away.sleep('vms', id).catch(() => {})
    if (at) await h.away.machines.wake(id)
    off()
    await until(() => at === '' && held(h, id, thread).length === 0 && h.state(id) === 'connected', `“${when}” to be sent`)
    await until(async () => { const { status } = (await h.call<{ thread: ThreadInfo }>(id, 'thread.read', { thread })).thread; return status.state !== 'working' && (await said(h, id, thread)).length === texts.length }, `“${when}” to be there`)
  }
  expect(await said(h, id, thread)).toEqual(texts)
  expect(b.transports()).not.toContain('STOPPED')
}, 30_000)

it('is taken back while it waits, and once it went as it would have been; one on its way is waited for', async () => {
  const b = await box(w)
  const h = await home(w, b.owner)
  const id = await linked(h, b)
  const thread = await talk(h, id, 'one')
  await asleep(h, id)
  const start = b.owner.start
  b.owner.start = async () => { throw new Error('no capacity') }
  const attachments = [{ name: 'a.txt', mimeType: 'text/plain', data: Buffer.from('seeds').toString('base64') }]
  await h.call(id, 'thread.send', { thread, text: 'two', requestId: 'two', attachments })
  await send(h, id, thread, 'three')
  await until(() => h.entry(id).sleep?.problem)
  // It couldn't be woken: they stay.
  expect(held(h, id, thread)).toMatchObject([{ id: 'two', attachments: [{ name: 'a.txt', bytes: 5 }] }, { id: 'three' }])
  expect(await h.call<{ returned: ReturnedMessage }>(id, 'thread.withdraw', { thread, submission: 'two' })).toEqual({ status: 'withdrawn', returned: { content: 'two', attachments } })
  // Lost on the way, the machine gone to sleep: not known to have arrived.
  b.owner.start = start
  h.away.store.run('UPDATE held SET sending = 1')
  await expect(h.call(id, 'thread.withdraw', { thread, submission: 'three' })).rejects.toMatchObject({ kind: 'undecided' })
  await h.away.machines.wake(id)
  await until(() => held(h, id, thread).length === 0)
  // It's in the thread by now, and stays.
  await until(async () => (await said(h, id, thread)).includes('three'))
  expect(await h.call(id, 'thread.withdraw', { thread, submission: 'three' })).toMatchObject({ status: expect.stringMatching(/placed|settled/) })
  expect(await said(h, id, thread)).toEqual(['one', 'three'])
})

it('one its thread refuses says why, and holds those behind it alone until it is taken back', async () => {
  const b = await box(w)
  const h = await home(w, b.owner)
  const id = await linked(h, b)
  const thread = await talk(h, id, 'one')
  const other = await talk(h, id, 'other')
  // Refused as it's passed on: its sender has it still.
  await expect(h.call(id, 'thread.send', { thread: '99', text: 'x', requestId: 'x' })).rejects.toMatchObject({ kind: 'not_found' })
  expect(h.away.queue.all()).toEqual({})
  await asleep(h, id)
  await h.call(id, 'thread.send', { thread, text: 'two', requestId: 'two', view: { nonsense: true } })
  await send(h, id, thread, 'three')
  await send(h, id, other, 'elsewhere')
  await until(() => held(h, id, thread)[0]?.failed, 'it refused')
  expect(held(h, id, thread)).toMatchObject([{ id: 'two', failed: expect.any(String) }, { id: 'three' }])
  await until(() => held(h, id, other).length === 0)
  // Neither keeps the machine up.
  await until(async () => (await h.call<ThreadInfo[]>(id, 'thread.list')).every((t) => t.status.state !== 'working'))
  await asleep(h, id)
  await h.away.machines.wake(id)
  expect(held(h, id, thread)).toHaveLength(2)
  await h.call(id, 'thread.withdraw', { thread, submission: 'two' })
  await until(() => held(h, id, thread).length === 0)
  await until(async () => (await said(h, id, thread)).length === 2)
  expect(await said(h, id, thread)).toEqual(['one', 'three'])
})

it("holds nothing of an agent's or an extension's, and wakes for neither", async () => {
  const b = await box(w)
  const h = await home(w, b.owner)
  const id = await linked(h, b)
  const thread = await talk(h, id, 'one')
  await asleep(h, id)
  const message = { thread, text: 'psst' }
  await expect(h.relay.call(id, 'thread.send', message, { extension: 'vms' })).rejects.toMatchObject({ kind: 'asleep', hint: 'Ask the user to wake it.' })
  await expect(h.relay.call(id, 'action.run', { id: 'thread.send', params: message }, { from: '7' })).rejects.toMatchObject({ kind: 'asleep' })
  await expect(h.call(id, 'action.run', { id: 'thread.send', params: message, exposure: 'outside' })).rejects.toMatchObject({ kind: 'asleep' })
  expect(await h.relay.call(id, 'thread.lastAnswer', { thread }, { from: '7' })).toMatchObject({ text: expect.any(String) })
  expect(h.state(id)).toBe('asleep')
  expect(h.away.queue.all()).toEqual({})
})

it('answers from the copies what the machine would, and says so', async () => {
  const b = await box(w)
  const h = await home(w, b.owner)
  const id = await linked(h, b)
  const thread = await talk(h, id, 'Count the seeds')
  const put = await talk(h, id, 'Put away')
  await h.call(id, 'thread.archive', { thread: put })
  const reads: [string, object][] = [
    ['thread.history', { thread, before: 1_000_000 }], ['thread.lastAnswer', { thread }], ['thread.archived', {}], ['agent.models', {}], ['thread.list', { archived: true }],
  ]
  const plain = (value: unknown) => JSON.parse(JSON.stringify(value, (key, v) => key === 'copy' ? undefined : v)) as unknown
  const there = []
  for (const [method, params] of reads) there.push(plain(await h.call(id, method, params)))
  const view = await h.call<View>(id, 'thread.watch', { thread })
  expect((await h.call<ThreadInfo[]>(id, 'thread.list'))[0]!.copy).toBeUndefined()
  await asleep(h, id)
  for (const [i, [method, params]] of reads.entries()) expect(plain(await h.call(id, method, params)), method).toEqual(there[i])
  const copy = await h.call<View & { value: { docs: object } }>(id, 'thread.watch', { thread })
  expect(copy.value.entries).toEqual(view.value.entries)
  expect(Object.keys(copy.value.docs)).toContain('pi.agent')
  expect(await h.call(id, 'action.run', { id: 'thread.lastAnswer', params: { thread } })).toEqual(there[1])
  expect((await h.call<{ value: unknown }>(id, 'value.watch', { key: 'projects' })).value).toBeInstanceOf(Array)
  expect((await h.call<{ value: unknown }>(id, 'value.watch', { key: 'git.status', scope: thread })).value).toBeNull()

  // Looked at here: clear here at once, for whoever lists them, and there once it's up.
  const list = await h.call<{ sub: string; value: ThreadInfo[] }>(id, 'threads.watch')
  expect(list.value).toMatchObject([{ id: thread, status: { state: 'done' }, copy: { at: expect.any(Number) } }])
  await h.call(id, 'thread.seen', { thread })
  await until(() => h.events.some((e) => e.method === 'threads.changed' && (e.params as { sub: string; value: ThreadInfo[] }).sub === list.sub && (e.params as { value: ThreadInfo[] }).value[0]!.status.state === 'idle'))
  await expect(h.call(id, 'thread.rename', { thread, title: 'x' })).rejects.toMatchObject({ kind: 'asleep' })
  await expect(h.call(id, 'image.read', { thread, image: { path: 'a.png' } })).rejects.toMatchObject({ kind: 'not_found' })
  await expect(h.call(id, 'thread.watch', { thread: '99' })).rejects.toMatchObject({ kind: 'not_found' })
  expect(b.running).toBe(false)
  await h.away.machines.wake(id)
  await until(() => h.events.some((e) => e.method === 'watch.end' && (e.params as { sub: string }).sub === list.sub))
  expect((await h.call<ThreadInfo[]>(id, 'thread.list'))[0]).toMatchObject({ id: thread, status: { state: 'idle' } })

  // Looked at here, and gone on there since: it's new to them still.
  const again = await talk(h, id, 'Again')
  await asleep(h, id)
  await b.start()
  const direct = await connectSocket(join(w.dir, 'box.sock'))
  await direct.peer.call('hello', { client: 'test', version: PROTOCOL_VERSION })
  await direct.peer.call('thread.send', { thread: again, text: 'More' })
  await until(async () => (await direct.peer.call<{ thread: ThreadInfo }>('thread.read', { thread: again, wait: true })).thread.status.state === 'done')
  direct.socket.destroy()
  await h.call(id, 'thread.seen', { thread: again })
  await h.away.machines.wake(id)
  expect((await h.call<ThreadInfo[]>(id, 'thread.list')).find((t) => t.id === again)).toMatchObject({ status: { state: 'done' } })
})

it('gives back what was held once the machine is gone, with the conversation it was for', async () => {
  const b = await box(w)
  const h = await home(w, b.owner)
  const id = await linked(h, b)
  const thread = await talk(h, id, 'one')
  await asleep(h, id)
  b.gone = true
  b.owner.start = async () => {}
  await send(h, id, thread, 'two')
  await until(() => !h.entry(id), 'it off the list')
  const { synthetic } = h.away
  const [kept] = synthetic.list({ archived: true })
  expect(isKept(kept!.id)).toBe(true)
  const call = <T>(method: string, params: object) => synthetic.answer(method, { thread: kept!.id, ...params }, {})!.answer() as Promise<T>
  expect(h.away.queue.held({ machine: 'local', thread: kept!.id })).toMatchObject([{ id: 'two', failed: 'The VM is gone' }])
  expect(await call('thread.withdraw', { submission: 'two' })).toMatchObject({ status: 'withdrawn', returned: { content: 'two' } })
  expect((await call<View>('thread.watch', {})).value.entries.length).toBeGreaterThan(0)
  expect(await call('thread.read', {})).toMatchObject({ thread: { id: kept!.id, archived: true }, answer: expect.any(String) })
  expect(await call('thread.handoffDraft', {})).toMatchObject({ title: 'one (handoff)', prompt: expect.stringContaining('one') })
  for (const [method, params] of [['thread.send', { text: 'x' }], ['thread.unarchive', {}]] as const) await expect(call(method, params)).rejects.toMatchObject({ kind: 'gone' })
  expect(synthetic.answer('thread.forget', { thread: kept!.id }, {})).toBeUndefined()
})

/** Home as the app runs it, with an extension that starts threads on `b`: what a window sees of it. */
async function daemon(b: Box, prepare: () => Promise<void>) {
  const vms = defineDaemonExtension({ name: 'vms', version: '1.0.0', api: '^5.96', setup(superego) {
    superego.machines.own(b.owner)
    superego.place({
      id: 'vms', label: 'New VM', kind: VM, starting: 'Starting a VM', failed: "Couldn't start a VM", offer: () => true, describe: () => ({}),
      async prepare(at) {
        const machine = superego.machines.list().find((m) => m.thread === at.id) ?? await superego.machines.add({ label: at.title, target: 'box', kind: VM, thread: at.id })
        await prepare()
        return { machine: machine.id, cwd: w.dir }
      },
      discard: async () => {},
    })
  } })
  const dataDir = join(w.dir, 'home')
  const daemon = await openDaemon({ app: homeApp, dataDir, defaultCwd: w.dir, agentsDir: join(w.dir, 'agents'), extensions: [vms], reach(self) {
    const hub = machineHub({ app: homeApp, dataDir, self })
    return { ...hub, own: { ...hub.own!, link: (options) => hub.own!.link({ ...options, route: { target: '', via: b.via } }) } }
  } })
  const socket = join(w.dir, 'home.sock')
  const server = await listen(daemon, socket)
  w.cleanups.push(async () => { server.close(); await daemon.close() })
  const { peer, socket: conn } = await connectSocket(socket)
  w.cleanups.push(() => conn.destroy())
  await peer.call('hello', { client: 'test', version: PROTOCOL_VERSION })
  return peer
}
const heldIn = async (peer: RpcPeer) => (await peer.call<{ value: Record<string, HeldMessage[]> }>('value.watch', { key: HELD })).value

it('holds what is written to a start, behind the message it goes with, and sends it to the thread it becomes', async () => {
  const b = await box(w)
  let go!: () => void
  const window = await daemon(b, () => new Promise<void>((resolve) => { go = resolve }))
  const listed: ThreadInfo[][] = []
  const { sub, value } = await window.call<{ sub: string; value: ThreadInfo[] }>('threads.watch', {})
  listed.push(value)
  window.on('threads.changed', (change: { sub: string; value: ThreadInfo[] }) => { if (change.sub === sub) listed.push(change.value) })
  const mine = await window.call<ThreadInfo>('thread.start', { title: 'Mine' })
  const { id } = await window.call<ThreadInfo>('thread.start', { cwd: w.dir, place: 'vms', prompt: 'one' })
  await until(() => listed.at(-1)!.length === 2, 'both listed')
  expect(listed.at(-1)!.map((t) => t.id)).toEqual([id, mine.id])
  expect((await window.call<ThreadInfo[]>('thread.list', {})).map((t) => t.id)).toEqual([id, mine.id])
  expect(await window.call('action.run', { id: 'thread.send', params: { thread: id, text: 'two', requestId: 'two' } })).toEqual({ submission: 'two' })
  await window.call('thread.send', { thread: id, text: 'three', requestId: 'three' })
  expect((await heldIn(window))[`local/${id}`]).toMatchObject([{ id, text: 'one', prompt: true }, { id: 'two' }, { id: 'three' }])
  await window.call('thread.withdraw', { thread: id, submission: 'three' })
  await expect(window.call('relay.as', { caller: { from: mine.id }, method: 'thread.send', params: { thread: id, text: 'x' } })).rejects.toMatchObject({ kind: 'consent' })
  expect((await window.call<View>('thread.watch', { thread: id })).value.entries).toEqual([])
  await expect(window.call('thread.stop', { thread: id })).rejects.toMatchObject({ kind: 'not_found' })
  await until(() => go)
  go()
  const where = () => window.call<{ machine: string; thread: string } | null>('thread.where', { machine: 'local', thread: id })
  await until(where, 'it to be the thread')
  const there = (await where())!
  // From a window that didn't hear: to the same thread.
  await window.call('thread.send', { thread: id, text: 'four', requestId: 'four' })
  await until(async () => Object.keys(await heldIn(window)).length === 0, 'all sent')
  const said = async () => (await window.call<View>('relay.call', { machine: there.machine, method: 'thread.watch', params: { thread: there.thread } })).value.entries
    .flatMap((entry) => entry.model ?? []).filter((m) => m.role === 'user').map((m) => typeof m.content === 'string' ? m.content : (m.content as { text?: string }[]).map((part) => part.text ?? '').join(''))
  await until(async () => (await said()).length === 3)
  expect(await said()).toEqual(['one', 'two', 'four'])
})

it('holds what was written to a start for the thread it becomes here, its refused first message before it', async () => {
  const b = await box(w)
  const window = await daemon(b, async () => { throw new Error('setup exited 1') })
  const { id } = await window.call<ThreadInfo>('thread.start', { cwd: w.dir, place: 'vms', prompt: 'one' })
  await window.call('thread.send', { thread: id, text: 'two', requestId: 'two' })
  const job = async () => (await window.call<{ value: Record<string, { state: string; token: string }> }>('value.watch', { key: 'jobs' })).value[`local/${id}`]
  await until(async () => (await job())?.state === 'failed')
  await window.call('job.answer', { job: id, token: (await job())!.token, choice: 'here' })
  const where = () => window.call<{ machine: string; thread: string } | null>('thread.where', { machine: 'local', thread: id })
  await until(where)
  const { machine, thread } = (await where())!
  expect(machine).toBe('local')
  const said = async () => (await window.call<View>('thread.watch', { thread })).value.entries.flatMap((entry) => entry.model ?? []).filter((m) => m.role === 'user').length
  await until(async () => await said() === 2, 'both there')
  expect(await heldIn(window)).toEqual({})
})

it('gives back what is taken, files and all, until it is said to be safe', async () => {
  const b = await box(w)
  let h = await home(w, b.owner)
  const id = await linked(h, b)
  const thread = await talk(h, id, 'one')
  await asleep(h, id)
  b.owner.start = async () => { throw new Error('no capacity') }
  const attachments = [{ name: 'a.txt', mimeType: 'text/plain', data: Buffer.from('seeds').toString('base64') }]
  await h.call(id, 'thread.send', { thread, text: 'two', requestId: 'two', attachments })
  await send(h, id, thread, 'three')
  await until(() => h.entry(id).sleep?.problem)
  const given = { status: 'withdrawn', returned: { content: 'two', attachments } }
  const take = (more: object = {}) => h.call(id, 'thread.withdraw', { thread, submission: 'two', ...more })
  expect(await take()).toEqual(given)
  // Out of what's held, and there all the same: asked again, after a restart too.
  expect(held(h, id, thread)).toMatchObject([{ id: 'three' }])
  expect(Object.values(h.away.queue.all()).flat()).toHaveLength(1)
  await h.close()
  h = await home(w, b.owner)
  expect(await take()).toEqual(given)
  // Safe with who took it: gone. Said again, it's no other message.
  expect(await take({ done: true })).toEqual({ status: 'settled' })
  expect(await take({ done: true })).toEqual({ status: 'settled' })
  expect(await take()).toEqual({ status: 'settled' })
  // One waiting isn't dropped by a word meant for one taken; one taken and sent again after all goes.
  await h.call(id, 'thread.withdraw', { thread, submission: 'three', done: true })
  expect(held(h, id, thread)).toHaveLength(1)
  await h.call(id, 'thread.withdraw', { thread, submission: 'three' })
  await send(h, id, thread, 'three')
  await h.call(id, 'thread.withdraw', { thread, submission: 'three', done: true })
  expect(held(h, id, thread)).toMatchObject([{ id: 'three' }])
})

it('gives back what was taken with the conversation, when its machine is gone before it is safe', async () => {
  const b = await box(w)
  const h = await home(w, b.owner)
  const id = await linked(h, b)
  const thread = await talk(h, id, 'one')
  await asleep(h, id)
  b.owner.start = async () => { throw new Error('no capacity') }
  await send(h, id, thread, 'two')
  await until(() => h.entry(id).sleep?.problem)
  await h.call(id, 'thread.withdraw', { thread, submission: 'two' })
  b.gone = true
  b.owner.start = async () => {}
  await h.away.machines.wake(id).catch(() => {})
  const [kept] = h.away.synthetic.list({ archived: true })
  expect(h.away.queue.held({ machine: 'local', thread: kept!.id })).toEqual([])
  expect(await h.away.synthetic.answer('thread.withdraw', { thread: kept!.id, submission: 'two' }, {})!.answer()).toMatchObject({ status: 'withdrawn', returned: { content: 'two' } })
})

it('takes a message to a start that has become a thread as one to that thread: it wakes its machine, and is refused as it is put away', async () => {
  const b = await box(w)
  const h = await home(w, b.owner)
  const id = await linked(h, b)
  const thread = await talk(h, id, 'one')
  h.away.local.went.to({ machine: 'local', thread: 'start.7' }, { machine: id, thread })
  const write = (text: string) => h.away.synthetic.answer('thread.send', { thread: 'start.7', text, requestId: text }, {})!.answer()
  h.away.store.transaction(() => h.away.machines.change(id, { reserved: 'job' }))
  await expect(write('two')).rejects.toMatchObject({ kind: 'busy', message: 'Archiving…' })
  h.away.store.transaction(() => h.away.machines.change(id, { reserved: null }))
  await asleep(h, id)
  await write('three')
  await until(async () => h.state(id) === 'connected' && (await said(h, id, thread)).includes('three'), 'it to be woken for')
  expect(await said(h, id, thread)).toEqual(['one', 'three'])
})

it('finds out what became of a message on its way when its machine stopped while home was down', async () => {
  const b = await box(w)
  let h = await home(w, b.owner)
  const id = await linked(h, b)
  const thread = await talk(h, id, 'one')
  h.away.store.run('INSERT INTO held (machine, thread, id, at, params, sending) VALUES (?, ?, ?, 1, ?, 1)', id, thread, 'two', JSON.stringify({ text: 'two' }))
  await h.close()
  await b.stop()
  h = await home(w, b.owner)
  await until(() => h.state(id) === 'connected' && held(h, id, thread).length === 0, 'it to be woken and asked')
  await until(async () => (await said(h, id, thread)).length === 2)
  expect(b.transports()).not.toContain('STOPPED')
})

it("gives back a cancelled start's first message, the same each time, until it is said to be safe", async () => {
  const b = await box(w)
  const window = await daemon(b, () => new Promise(() => {}))
  const attachments = [{ name: 'a.txt', mimeType: 'text/plain', data: Buffer.from('seeds').toString('base64') }]
  const { id } = await window.call<ThreadInfo>('thread.start', { cwd: w.dir, place: 'vms', prompt: 'one', attachments })
  const take = (more: object = {}) => window.call('thread.withdraw', { thread: id, submission: id, ...more })
  await expect(take()).rejects.toMatchObject({ kind: 'too_late' })
  await window.call('thread.archive', { thread: id })
  expect((await heldIn(window))[`local/${id}`]).toMatchObject([{ id, prompt: true }])
  const given = { status: 'withdrawn', returned: { content: 'one', attachments } }
  expect(await take()).toEqual(given)
  await until(async () => (await heldIn(window))[`local/${id}`] === undefined, 'it out of what is held')
  expect(await take()).toEqual(given)
  expect(await take({ done: true })).toEqual({ status: 'settled' })
  expect(await take()).toEqual({ status: 'settled' })
})

it('sends what is held once a machine is back from rest, with nobody writing again', async () => {
  const b = await box(w)
  let h = await home(w, b.owner)
  const id = await linked(h, b)
  const thread = await talk(h, id, 'one')
  // Written to as it settled, its Superego at rest already, and home killed there.
  await h.away.machines.exclusive(id, async (at) => { await at.call('machine.quiesce', {}); await at.bar() })
  h.away.store.run("UPDATE machines SET state = 'settling', wanted = 1 WHERE id = ?", id)
  h.away.store.run('INSERT INTO held (machine, thread, id, at, params) VALUES (?, ?, ?, 1, ?)', id, thread, 'two', JSON.stringify({ text: 'two' }))
  await h.close()
  h = await home(w, b.owner)
  await until(() => held(h, id, thread).length === 0, 'it to go')
  await until(async () => (await said(h, id, thread)).length === 2)
})

it('holds what was written behind a message that turns out refused, which stays at their head', async () => {
  const b = await box(w)
  const h = await home(w, b.owner)
  const id = await linked(h, b)
  const thread = await talk(h, id, 'one')
  // Refused by its thread: asked for as it's no window's to say.
  const first = h.call(id, 'action.run', { id: 'thread.send', params: { thread, text: 'two', requestId: 'two', whenBusy: 'never' } })
  const second = send(h, id, thread, 'three')
  expect(await first).toEqual({ submission: 'two' })
  await second
  expect(held(h, id, thread)).toMatchObject([{ id: 'two', failed: expect.any(String) }, { id: 'three' }])
  await new Promise((resolve) => setTimeout(resolve, 100))
  expect(await said(h, id, thread)).toEqual(['one'])
  await h.call(id, 'thread.withdraw', { thread, submission: 'two' })
  await until(async () => (await said(h, id, thread)).length === 2)
  expect(await said(h, id, thread)).toEqual(['one', 'three'])
})

it('takes a message sent again for the same one, whatever the window shows beside it by then', async () => {
  const b = await box(w)
  const h = await home(w, b.owner)
  const id = await linked(h, b)
  const thread = await talk(h, id, 'one')
  await asleep(h, id)
  b.owner.start = async () => { throw new Error('no capacity') }
  await send(h, id, thread, 'two')
  expect(await h.call(id, 'thread.send', { thread, text: 'two', requestId: 'two', whenBusy: 'steer', view: { panes: [] } })).toEqual({ submission: 'two' })
  await expect(h.call(id, 'thread.send', { thread, text: 'two', requestId: 'two', attachments: [{ name: 'a', mimeType: 'text/plain', data: 'aGk=' }] })).rejects.toMatchObject({ kind: 'conflict' })
  expect(held(h, id, thread)).toHaveLength(1)
})

/** What a window has of a watch there: asked again as it's told it ended, as a window does. */
function watching<T>(h: Home, id: string, method: string, params: object) {
  const seen: { value?: T } = {}
  let sub = '', from = 0, again: Promise<void> | undefined
  const ask = async () => { from = h.events.length; const answer = await h.call<{ sub: string; value: T }>(id, method, params); sub = answer.sub; seen.value = answer.value }
  const heard = setInterval(() => {
    for (; from < h.events.length; from++) {
      const { method: told, params: given } = h.events[from]!
      const change = given as { sub: string; value: T }
      if (change.sub !== sub) continue
      if (told === 'watch.end') { again = ask(); return }
      if (told !== 'watch.ops') seen.value = change.value
    }
  }, 1)
  // Before home closes: one asked again as the test ends is answered, or fails the test.
  w.cleanups.push(async () => { clearInterval(heard); await again })
  return { seen, open: ask }
}

it('shows what was there as it fell asleep, not as it was before that was copied: its projects, threads and transcripts', async () => {
  const b = await box(w)
  const h = await home(w, b.owner)
  const id = await linked(h, b)
  const thread = await talk(h, id, 'one')
  await until(() => !h.away.copies.info(id, thread)?.copy?.behind && h.away.copies.view(id, thread).entries.length > 0, 'its copy')
  const projects = watching<{ id: string; name: string }[]>(h, id, 'value.watch', { key: 'projects' })
  const threads = watching<ThreadInfo[]>(h, id, 'threads.watch', {})
  const view = watching<View['value']>(h, id, 'thread.watch', { thread })
  await Promise.all([projects.open(), threads.open(), view.open()])
  // Since it was linked to: a project there.
  await h.call(id, 'project.create', { name: 'Farm', path: w.dir })
  const last = (await h.call<View>(id, 'thread.watch', { thread })).value.entries.at(-1)!.id
  // As it settles, its copy is a step behind, as one is whose run has only just ended: brought up to date after that.
  let settled = false
  const off = h.relay.watch(() => {
    if (settled || h.state(id) !== 'asleep') return
    settled = true
    h.away.store.run('DELETE FROM entries WHERE machine = ? AND id = ?', id, last)
    h.away.store.run("UPDATE copies SET info = json_set(info, '$.title', 'As it was') WHERE machine = ?", id)
  })
  w.cleanups.push(off)
  await asleep(h, id)
  await new Promise((resolve) => setTimeout(resolve, 50))
  expect(projects.seen.value?.map((p) => p.name)).toContain('Farm')
  expect(threads.seen.value).toMatchObject([{ id: thread, title: 'one' }])
  expect(settled).toBe(true)
  expect(view.seen.value?.entries.at(-1)?.id).toBe(last)
})

it('knows of the projects there when it stops by itself', async () => {
  const b = await box(w)
  const h = await home(w, b.owner)
  const id = await linked(h, b)
  await until(() => h.away.store.all<{ projects: string | null }>('SELECT projects FROM machines')[0]!.projects !== null)
  await h.call(id, 'project.create', { name: 'Farm', path: w.dir })
  await new Promise((resolve) => setTimeout(resolve, 100))
  await b.stop()
  await until(() => h.state(id) === 'asleep')
  expect((await h.call<{ value: { name: string }[] }>(id, 'value.watch', { key: 'projects' })).value.map((p) => p.name)).toContain('Farm')
})

it('answers from the copies while it is out of reach, and holds what is written until it is back', async () => {
  const b = await box(w)
  const h = await home(w, b.owner, { ...SHORT, away: 100, gate: [150] })
  const id = await linked(h, b)
  const thread = await talk(h, id, 'one')
  await until(() => h.away.copies.view(id, thread).entries.length > 0 && !h.away.copies.info(id, thread)?.copy?.behind, 'its copy')
  const list = watching<ThreadInfo[]>(h, id, 'threads.watch', {})
  const view = watching<View['value']>(h, id, 'thread.watch', { thread })
  await Promise.all([list.open(), view.open()])
  const entries = view.seen.value!.entries.length
  expect(list.seen.value![0]!.copy).toBeUndefined()

  // Its provider is down: nobody can say how it stands, and its link is gone.
  const { look } = b.owner
  b.owner.look = async () => { throw new Error('503') }
  await b.stop()
  await until(() => h.entry(id).copied, 'it to be answered for')
  expect(h.state(id)).not.toBe('connected')
  // A window lets its watches go as it's out of reach, and asks again once it can be read: as it is now.
  await Promise.all([list.open(), view.open()])
  expect(list.seen.value).toMatchObject([{ id: thread, title: 'one', copy: { at: expect.any(Number) } }])
  expect(view.seen.value!.entries).toHaveLength(entries)
  expect(await h.call(id, 'thread.lastAnswer', { thread })).toMatchObject({ text: expect.any(String) })
  // What isn't a read of a thread is as to any machine out of reach; an extension is told that of all of it.
  await expect(h.call(id, 'thread.rename', { thread, title: 'x' })).rejects.toMatchObject({ kind: 'disconnected' })
  await expect(h.relay.call(id, 'thread.list', {}, { extension: 'vms' })).rejects.toMatchObject({ kind: 'disconnected' })
  await expect(h.relay.call(id, 'thread.send', { thread, text: 'psst' }, { from: '7' })).rejects.toMatchObject({ kind: 'disconnected' })

  // Written to: held, and gone once it's back. Nothing was started for it meanwhile.
  await send(h, id, thread, 'two')
  expect(held(h, id, thread)).toMatchObject([{ id: 'two' }])
  await new Promise((resolve) => setTimeout(resolve, 300))
  expect(held(h, id, thread)).toHaveLength(1)
  expect(b.asked).not.toContain('start')
  await b.start()
  b.owner.look = look
  await until(() => h.state(id) === 'connected', 'it back')
  expect(h.entry(id).copied).toBeUndefined()
  await until(async () => (await said(h, id, thread)).length === 2, 'the message there')
  await until(() => list.seen.value !== undefined && list.seen.value[0]!.copy === undefined, 'the list told by the machine again')
  expect(b.transports()).not.toContain('STOPPED')
})

it('is handed over by neither a short drop nor a machine never seen', async () => {
  const b = await box(w)
  const h = await home(w, b.owner, { ...SHORT, away: 2_000 })
  const id = await linked(h, b)
  const thread = await talk(h, id, 'one')
  const { sub } = await h.call<{ sub: string }>(id, 'threads.watch')
  h.relay.reconnect(id)
  await until(() => h.state(id) !== 'connected')
  await until(() => h.state(id) === 'connected')
  expect(h.events.filter((e) => e.method === 'watch.end' && (e.params as { sub: string }).sub === sub)).toEqual([])
  expect(thread).toBeDefined()

  const other = await box(w, 'other')
  const next = await h.away.add('vms', { label: 'New', via: other.via, kind: VM })
  h.away.store.run('UPDATE machines SET daemon = NULL WHERE id = ?', next.id)
  expect(h.entry(next.id).copied).toBeUndefined()
})

it('answers from the copies where this computer started while it was out of reach', async () => {
  const b = await box(w)
  const first = await home(w, b.owner)
  const id = await linked(first, b)
  const thread = await talk(first, id, 'one')
  await until(() => first.away.copies.view(id, thread).entries.length > 0 && !first.away.copies.info(id, thread)?.copy?.behind, 'its copy')
  await first.close()
  await b.stop()
  const { look } = b.owner
  b.owner.look = async () => { throw new Error('503') }
  const h = await home(w, b.owner, { ...SHORT, away: 100 })
  await until(() => h.entry(id).copied, 'it to be answered for')
  expect(await h.call(id, 'thread.list')).toMatchObject([{ id: thread, copy: { at: expect.any(Number) } }])
  await send(h, id, thread, 'two')
  expect(held(h, id, thread)).toMatchObject([{ id: 'two' }])
  await b.start()
  b.owner.look = look
  await until(async () => h.state(id) === 'connected' && (await said(h, id, thread)).length === 2, 'the message there')
  expect(b.transports()).not.toContain('STOPPED')
})
