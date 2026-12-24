// Machines an extension owns, as this computer's daemon has them (packages/daemon/src/away), over real links to real
// daemons that start and stop: linked to only once their owner says they run, put to sleep and woken one thing at a
// time, copied, claimed from machines.json, kept, deleted, gone; and taken up again wherever home stopped.
import { readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { connectSocket, defineDaemonExtension, listen, openDaemon, type DaemonApi } from '@superegotools/daemon'
import { PROTOCOL_VERSION, RpcError, type MachineEntry, type RpcPeer } from '@superegotools/protocol'
import { IMAGES_LIMIT } from '../../daemon/src/away/copies.ts'
import { machineHub } from '../src/index.ts'
import { box, home, homeApp, linked, machinesFile, SHORT, talk, until, VM, workspace, type Workspace } from './owned-machines.ts'

let w: Workspace
beforeEach(async () => { w = await workspace(); for (const say of ['error', 'warn'] as const) vi.spyOn(console, say).mockImplementation(() => {}) })
afterEach(async () => { await w.end(); vi.restoreAllMocks() })

it('is linked to by the daemon alone, listed with its owner, and in no machines.json', async () => {
  const b = await box(w)
  const h = await home(w, b.owner)
  const id = await linked(h, b)
  expect(h.entry(id)).toMatchObject({ label: 'Box', owner: 'vms', kind: VM, colour: 2, machine: { id: b.daemon.machine.id }, remote: { ssh: false } })
  expect(b.asked).toEqual(['look'])
  expect(machinesFile(w).list()).toEqual([])
  if (process.platform !== 'win32') expect(statSync(join(w.dir, 'home', 'away.sqlite')).mode & 0o777).toBe(0o600)
  expect(await h.call(id, 'thread.list')).toEqual([])
  // Changed and removed by the core alone.
  await expect(h.relay.list.update(id, { enabled: false })).rejects.toMatchObject({ kind: 'owned' })
  await expect(h.relay.list.remove(id)).rejects.toMatchObject({ kind: 'owned' })
  // One for a thread is called what that is, and has no colour.
  const other = await box(w, 'other')
  b.owner.look = async () => 'running'
  const its = await linked(h, other, 'start.7')
  expect(h.entry(its)).toMatchObject({ label: 'Box', thread: 'start.7' })
  expect(h.entry(its).colour).toBeUndefined()
})

it('sleeps with its threads copied, and wakes', async () => {
  const b = await box(w)
  const h = await home(w, b.owner)
  const id = await linked(h, b)
  const first = await talk(h, id, 'Fix the dates')
  const daemon = b.daemon.machine.id
  const hidden = await talk(h, id, 'Later')
  await h.call(id, 'thread.archive', { thread: hidden })
  const seen: (string | undefined)[] = []
  h.relay.watch((entries) => seen.push(entries.find((m) => m.id === id)?.state))
  const watch = await h.call<{ sub: string }>(id, 'thread.watch', { thread: first })
  b.asked.length = 0
  expect(await h.away.sleep('vms', id)).toEqual({ behind: [] })
  await until(() => !h.entry(id).sleep?.pausing, 'it to have stopped')
  expect(b.running).toBe(false)
  expect(b.asked).toEqual(['stop'])
  expect(h.entry(id)).toMatchObject({ state: 'asleep', machine: { id: daemon }, features: expect.arrayContaining(['relay-as']) })
  // What was watched there ended, to be asked again.
  expect(h.events).toContainEqual({ machine: id, method: 'watch.end', params: { sub: watch.sub, reason: 'stopped' } })
  await expect(h.call(id, 'thread.rename', { thread: first, title: 'x' })).rejects.toMatchObject({ kind: 'asleep' })
  // Every thread is here, the archived one too.
  expect(h.away.copies.threads(id).map((t) => [t.title, Boolean(t.archived)]).sort()).toEqual([['Fix the dates', false], ['Later', true]])
  expect(JSON.stringify(h.away.copies.view(id, first).entries)).toContain('Fix the dates')

  await h.away.machines.wake(id)
  expect(h.entry(id).state).toBe('connected')
  expect(b.asked).toEqual(['stop', 'start', 'look', 'started'])
  expect(await h.call(id, 'thread.list')).toMatchObject([{ id: first }])
  expect(new Set(seen)).toEqual(new Set(['connected', 'asleep', 'waking']))
  expect(b.transports()).not.toContain('STOPPED')
})

it("never reaches for one that isn't known to run: stopped while home was down, by itself, or its owner not saying", async () => {
  const b = await box(w)
  let h = await home(w, b.owner)
  const id = await linked(h, b)
  await talk(h, id, 'Hello')
  await until(() => h.away.copies.threads(id)[0]?.copy && !h.away.copies.threads(id)[0]!.copy!.behind, 'its copy')
  await h.close()
  // It dozes off while home is down.
  await b.stop()
  h = await home(w, b.owner)
  await until(() => h.state(id) === 'asleep', 'it to be found asleep')
  expect(b.transports()).toEqual(['running'])
  await h.close()

  // Its owner can't say, then isn't there: not linked to, and said; asked again until it can.
  await b.start()
  const look = b.owner.look
  let fail = true
  b.owner.look = async (machine, call) => { if (fail) throw new Error('503'); return look(machine, call) }
  h = await home(w)
  h.away.store.run("UPDATE machines SET state = 'up', wanted = 0 WHERE id = ?", id)
  h.away.machines.begin()
  await until(() => h.entry(id).error?.includes("isn't on"), 'it said its owner isn’t on')
  h.away.own('vms', b.owner, [])
  await until(() => h.entry(id).error?.includes('503'), 'it said why')
  expect(h.state(id)).not.toBe('connected')
  const before = b.transports().length
  fail = false
  await until(() => h.state(id) === 'connected', 'the link')
  expect(b.transports().length).toBe(before + 1)

  // Stopped under a link: the drop is looked into first, and it's asleep, its copy behind if it had gone on.
  await b.stop()
  await until(() => h.state(id) === 'asleep', 'it to be found asleep')
  await new Promise((resolve) => setTimeout(resolve, 200))
  expect(b.transports()).not.toContain('STOPPED')
})

it('stays up while a thread there works, and while the threads’ half needs it', async () => {
  const b = await box(w)
  const h = await home(w, b.owner)
  const id = await linked(h, b)
  h.away.use.stays = () => 'It is being made ready'
  await expect(h.away.sleep('vms', id)).rejects.toMatchObject({ kind: 'busy', message: 'It is being made ready' })
  delete h.away.use.stays
  await expect(h.away.sleep('others', id)).rejects.toMatchObject({ kind: 'not_found' })
  // A wake asked for as it settles: it stays.
  let woken: Promise<void> | undefined
  const off = h.relay.watch(() => { if (h.state(id) === 'asleep') woken ??= h.away.machines.wake(id) })
  await expect(h.away.sleep('vms', id)).rejects.toMatchObject({ kind: 'busy' })
  await woken
  off()
  expect(h.state(id)).toBe('connected')
  expect(b.asked).not.toContain('stop')
})

it("says a stop that fails, tries it again, and a wake that crosses it waits for it", async () => {
  const b = await box(w)
  const h = await home(w, b.owner)
  const id = await linked(h, b)
  let stops = 0
  let release: (() => void) | undefined
  const stop = b.owner.stop
  b.owner.stop = async (machine, call) => {
    if (++stops === 1) throw new Error('409 conflict')
    await new Promise<void>((resolve) => { release = resolve })
    await stop(machine, call)
  }
  await h.away.sleep('vms', id)
  await until(() => h.entry(id).sleep?.problem, 'the problem')
  expect(h.entry(id)).toMatchObject({ state: 'asleep', sleep: { pausing: true, problem: 'Still running, and may cost: 409 conflict' } })
  await until(() => release, 'the second try')
  b.asked.length = 0
  const woken = h.away.machines.wake(id)
  expect(h.entry(id).state).toBe('waking')
  await new Promise((resolve) => setTimeout(resolve, 50))
  expect(b.asked).toEqual([])
  release!()
  await woken
  expect(b.asked).toEqual(['stop', 'start', 'look', 'started'])
  expect(b.transports()).not.toContain('STOPPED')
})

it("a wake that fails says so, and it's stopped again", async () => {
  const b = await box(w)
  const h = await home(w, b.owner)
  const id = await linked(h, b)
  await h.away.sleep('vms', id)
  const start = b.owner.start
  b.owner.start = async (machine, call) => { await start(machine, call); throw new Error('no capacity') }
  await expect(h.away.machines.wake(id)).rejects.toThrow('no capacity')
  await until(() => h.entry(id).state === 'asleep' && !h.entry(id).sleep?.pausing, 'it to have stopped again')
  expect(b.running).toBe(false)
  expect(h.entry(id).sleep?.problem).toBe("The VM couldn't be woken: no capacity")
  b.owner.start = start
  await h.away.machines.wake(id)
  expect(h.entry(id).sleep).toBeUndefined()
})

it('is refreshed linked to by nothing, and stopped by home’s next start when that was cut short', async () => {
  const b = await box(w)
  let h = await home(w, b.owner)
  const id = await linked(h, b)
  await h.away.sleep('vms', id)
  await until(() => !b.running)
  const transports = b.transports().length
  b.asked.length = 0
  await h.away.refresh('vms', id)
  expect(b.asked).toEqual(['start', 'stop'])
  expect(h.entry(id)).toMatchObject({ state: 'asleep', sleep: expect.not.objectContaining({ pausing: true }) })
  // Home stops while it's started: it's on record.
  const start = b.owner.start
  let begun = false
  b.owner.start = async (machine, call) => { await start(machine, call); begun = true; await new Promise(() => {}) }
  const refreshed = h.away.refresh('vms', id).catch(() => {})
  await until(() => begun)
  await h.close()
  await refreshed
  expect(b.running).toBe(true)
  b.owner.start = start
  h = await home(w, b.owner)
  await until(() => !b.running && !h.entry(id).sleep?.pausing, 'it to be stopped')
  expect(b.transports().length).toBe(transports)
})

it('claims a machine of machines.json by its id and target alone, once its row is in, and again if a save brings it back', async () => {
  const b = await box(w)
  const file = machinesFile(w)
  const line = await file.add({ label: 'Old box', via: b.via })
  const other = await file.add({ label: 'Mine', target: 'me@elsewhere' })
  await file.update(other.id, { enabled: false })
  // An app that read the file before.
  const stale = machinesFile(w)
  await file.close()
  const h = await home(w)
  await until(() => h.state(line.id) === 'connected', 'the link of the file')
  h.away.own('vms', b.owner, [{ id: other.id, target: 'me@another', kind: VM }, { id: line.id, target: '', kind: VM }])
  expect(h.entry(line.id)).toMatchObject({ label: 'Old box', owner: 'vms', colour: line.colour })
  expect(h.relay.entries().filter((m) => m.id === line.id)).toHaveLength(1)
  expect(h.entry(other.id)).toMatchObject({ label: 'Mine', state: 'disabled' })
  await until(() => h.state(line.id) === 'connected', 'its own link')
  await until(() => !machinesFile(w).get(line.id), 'its line to go')
  // The stale one saves.
  await stale.update(other.id, { label: 'Mine too' })
  expect(machinesFile(w).get(line.id) ?? 'gone').toBeTruthy()
  await until(() => !machinesFile(w).get(line.id) && machinesFile(w).get(other.id)?.label === 'Mine too', 'its line to go again')
  expect(h.relay.entries().filter((m) => m.id === line.id)).toHaveLength(1)
  // A line left there as home starts isn't followed.
  await h.close()
  await b.stop()
  await stale.add({ label: 'x', target: 'nowhere.invalid' }).then((m) => stale.update(m.id, { enabled: false }))
  const again = await home(w, b.owner)
  await until(() => again.state(line.id) === 'asleep')
  expect(b.transports()).not.toContain('STOPPED')
})

it('is kept under a name, with a colour, and removed only as the asker saw it', async () => {
  const b = await box(w)
  const h = await home(w, b.owner)
  const id = await linked(h, b, 'start.7')
  await expect(h.away.machines.keep(id, 'Builds')).rejects.toMatchObject({ kind: 'busy' })
  const thread = await talk(h, id, 'Fix it')
  h.away.store.transaction(() => h.away.machines.change(id, { thread }))
  await until(() => h.entry(id).label === 'Fix it', 'it to be called what its thread is')
  h.away.store.transaction(() => h.away.machines.change(id, { reserved: 'job1' }))
  await expect(h.away.machines.keep(id, 'Builds')).rejects.toMatchObject({ kind: 'busy' })
  await expect(h.call(id, 'thread.rename', { thread, title: 'x' })).rejects.toMatchObject({ kind: 'busy', message: 'Archiving…' })
  expect(await h.call(id, 'thread.list')).toHaveLength(1)
  // What a window shows is told all the same: its machine is to know it once the archive is given up.
  expect(await h.call(id, 'client.view', { window: 'w', thread, focused: true })).toBeNull()
  h.away.store.transaction(() => h.away.machines.change(id, { reserved: null }))
  const removed: (string | undefined)[] = []
  h.away.use.archive = (machine) => { removed.push(machine.thread) }
  // Kept just before: what the user asked to remove was its thread's machine, which it's no longer.
  const keeping = h.away.machines.keep(id, 'Builds')
  await expect(h.away.machines.remove(id, thread)).rejects.toMatchObject({ kind: 'stale' })
  await keeping
  expect(h.entry(id)).toMatchObject({ label: 'Builds', colour: 2, state: 'connected' })
  expect(h.entry(id).thread).toBeUndefined()
  expect(removed).toEqual([])
  await h.away.machines.remove(id, null)
  expect(removed).toEqual([undefined])
})

it('once being deleted is never linked to or woken again, and is stopped before it is deleted', async () => {
  const b = await box(w)
  let h = await home(w, b.owner)
  const id = await linked(h, b)
  await talk(h, id, 'Fix it')
  await h.away.machines.exclusive(id, async (at) => {
    await at.unlink()
    h.away.store.transaction(() => h.away.machines.deleting(id))
  })
  expect(h.entry(id)).toMatchObject({ state: 'disconnected', errorKind: 'deleting' })
  await expect(h.away.machines.wake(id)).rejects.toMatchObject({ kind: 'gone' })
  await expect(h.call(id, 'thread.list')).rejects.toMatchObject({ kind: 'gone' })
  const transports = b.transports().length
  await h.close()
  h = await home(w, b.owner)
  // It can't be deleted: it doesn't go on costing all the same.
  const erase = b.owner.delete
  b.owner.delete = async () => { throw new Error('500') }
  b.asked.length = 0
  await expect(h.away.machines.exclusive(id, (at) => at.erase())).rejects.toThrow('500')
  expect(b.running).toBe(false)
  // Deleted, and the answer lost.
  b.owner.delete = async (machine, call) => { await erase(machine, call); throw new Error('timeout') }
  await h.away.machines.exclusive(id, (at) => at.erase())
  expect(b.asked).toEqual(['look', 'stop', 'look', 'look', 'delete', 'look'])
  h.away.store.transaction(() => h.away.machines.change(id, 'removed'))
  expect(h.entry(id)).toBeUndefined()
  expect(b.transports().length).toBe(transports)
})

it('gives up on an owner that does not answer, and looks at what came of it', async () => {
  const b = await box(w)
  const h = await home(w, b.owner, { ...SHORT, stop: 100, start: 100 })
  const id = await linked(h, b)
  const stop = b.owner.stop
  let signal: AbortSignal | undefined
  // Stopped, and never says so.
  b.owner.stop = async (machine, call) => { signal = call.signal; await stop(machine, call); return new Promise(() => {}) }
  await h.away.sleep('vms', id)
  await until(() => h.entry(id).state === 'asleep' && !h.entry(id).sleep?.pausing, 'it to be found stopped')
  expect(signal!.aborted).toBe(true)
  expect(h.entry(id).sleep?.problem).toBeUndefined()
  // Never starts, never stops.
  b.owner.start = () => new Promise(() => {})
  b.owner.look = async () => 'running'
  b.owner.stop = () => new Promise(() => {})
  await expect(h.away.machines.wake(id)).rejects.toThrow("vms didn't answer in 0.1s")
  await until(() => h.entry(id).sleep?.problem?.startsWith('Still running, and may cost'), 'it to say it may cost')
})

it('is barred for as long as asked, and what its worker calls is part of the same', async () => {
  const b = await box(w)
  const h = await home(w, b.owner)
  const id = await linked(h, b)
  await h.away.machines.exclusive(id, async (at) => {
    // An owner using git, or the core's own next step, from within: not queued behind itself.
    expect(await h.relay.whileUp(id, async () => 'inside')).toBe('inside')
    await expect(h.away.sleep('vms', id)).rejects.toMatchObject({ kind: 'busy' })
    await at.bar()
    await expect(at.up()).rejects.toMatchObject({ kind: 'busy' })
  })
  await new Promise((resolve) => setTimeout(resolve, 100))
  expect(b.transports()).toHaveLength(1)
  await h.away.machines.exclusive(id, async (at) => { at.unbar(); await at.up() })
  expect(h.state(id)).toBe('connected')
  expect(b.transports()).toHaveLength(2)
})

it('starts no work there between the look at its threads and its stop, and takes it up again', async () => {
  const b = await box(w)
  const h = await home(w, b.owner)
  const id = await linked(h, b)
  const thread = await talk(h, id, 'Hello')
  for (const [method, params] of [['machine.quiesce', {}], ['action.run', { id: 'machine.quiesce' }]] as const) {
    await expect(h.call(id, method, params)).rejects.toMatchObject({ kind: 'invalid' })
    await expect(h.relay.call(id, method, params, { extension: 'vms' })).rejects.toMatchObject({ kind: 'invalid' })
  }
  await h.away.machines.exclusive(id, async (at) => {
    await at.call('machine.quiesce', {})
    await expect(at.call('thread.send', { thread, text: 'Now?' })).rejects.toMatchObject({ kind: 'busy' })
  })
  await until(() => h.call(id, 'thread.send', { thread, text: 'Now?' }).then(() => true, () => false), 'it back at work')
})

it('gone at its provider, leaves its conversations here', async () => {
  const b = await box(w)
  const h = await home(w, b.owner)
  const id = await linked(h, b)
  const thread = await talk(h, id, 'Remember this')
  const daemon = b.daemon.machine.id
  await h.away.sleep('vms', id)
  await until(() => !h.entry(id).sleep?.pausing)
  b.owner.start = async () => { throw new RpcError('gone', '404') }
  // Not known to be gone by a start that fails: only by its owner's look.
  await expect(h.away.machines.wake(id)).rejects.toThrow('404')
  expect(h.entry(id)).toBeDefined()
  b.gone = true
  await expect(h.away.machines.wake(id)).rejects.toMatchObject({ kind: 'gone' })
  expect(h.entry(id)).toBeUndefined()
  const kept = h.away.copies.keptOf(id, thread)!
  expect(kept).toBe(`kept.${daemon}.${thread}`)
  expect(h.away.copies.info('', kept)).toMatchObject({ id: kept, title: 'Remember this', archived: true, copy: { ended: { title: 'The VM is gone', detail: expect.stringMatching(/^Deleted at Acme\. The conversation is as of .+; its branches weren't brought here\.$/) } } })
  expect(JSON.stringify(h.away.copies.view('', kept).entries)).toContain('Remember this')
})

it('gives what needs it the machine to itself, up, and links to it again after', async () => {
  const b = await box(w)
  const h = await home(w, b.owner)
  const id = await linked(h, b)
  await h.away.sleep('vms', id)
  const order: string[] = []
  const work = h.away.machines.exclusive(id, async (at) => {
    await at.up()
    order.push('up')
    expect(await at.threads()).toEqual([])
    expect((await at.models()).models.length).toBeGreaterThan(0)
    const thread = await at.call('thread.start', { title: 'By the core' }) as { id: string }
    await at.copyAll(await at.threads())
    expect(h.away.copies.info(id, thread.id)).toMatchObject({ title: 'By the core' })
    await at.unlink()
    order.push('unlinked')
  })
  const slept = h.away.sleep('vms', id).then(() => order.push('slept'), (error: Error) => order.push(error.message))
  await work
  await until(() => h.state(id) === 'connected' || order.length > 2)
  await slept
  expect(order.slice(0, 2)).toEqual(['up', 'unlinked'])
  await expect(h.away.machines.exclusive('nowhere', async () => {})).rejects.toMatchObject({ kind: 'not_found' })
})

it("takes up a wake where home stopped, whichever step it was at", async () => {
  const b = await box(w)
  let h = await home(w, b.owner)
  const id = await linked(h, b)
  await h.away.sleep('vms', id)
  await until(() => !b.running)
  for (const step of ['start', 'look', 'started'] as const) {
    const was = b.owner[step]!
    let reached = false
    b.owner[step] = (async (machine: string, call: never) => { await was(machine, call); reached = true; return new Promise(() => {}) }) as never
    const woken = h.away.machines.wake(id).catch((error: unknown) => error)
    await until(() => reached, step)
    await h.close()
    await woken
    b.owner[step] = was as never
    h = await home(w, b.owner)
    await until(() => h.state(id) === 'connected', `it up after ${step}`)
    await h.away.sleep('vms', id)
    await until(() => !b.running && !(h.entry(id) as MachineEntry).sleep?.pausing)
  }
  expect(b.transports()).not.toContain('STOPPED')
}, 30_000)

it('without its owner a wake says so, and is made once it is back', async () => {
  const b = await box(w)
  let h = await home(w, b.owner)
  const id = await linked(h, b)
  await h.away.sleep('vms', id)
  await until(() => !b.running && !h.entry(id).sleep?.pausing)
  await h.close()
  h = await home(w, undefined, SHORT)
  await expect(h.away.machines.wake(id)).rejects.toThrow("vms isn't on, so the VM can't be woken")
  expect(h.entry(id)).toMatchObject({ state: 'asleep', sleep: { problem: "vms isn't on, so the VM can't be woken" } })
  h.away.own('vms', b.owner, [])
  await until(() => h.state(id) === 'connected', 'it up')
})

it('is every client’s through this computer’s daemon: woken by the user, never by an agent, across a restart', async () => {
  const b = await box(w)
  const file = machinesFile(w)
  const line = await file.add({ label: 'Builds', via: b.via })
  await file.close()
  let machines!: DaemonApi['machines']
  const vms = defineDaemonExtension({ name: 'vms', version: '1.0.0', setup(superego) { machines = superego.machines; machines.own(b.owner, { claim: [{ id: line.id, target: '', kind: VM }] }) } })
  const dataDir = join(w.dir, 'home')
  const start = async (name: string) => {
    const daemon = await openDaemon({ app: homeApp, dataDir, defaultCwd: w.dir, agentsDir: join(w.dir, 'agents'), extensions: [vms], reach: (self) => machineHub({ app: homeApp, dataDir, self }) })
    const socket = join(w.dir, `${name}.sock`)
    const server = await listen(daemon, socket)
    let open = true
    const close = async () => { if (!open) return; open = false; server.close(); await daemon.close() }
    w.cleanups.push(close)
    const client = async (from?: string) => {
      const { peer, socket: conn } = await connectSocket(socket)
      w.cleanups.push(() => conn.destroy())
      await peer.call('hello', { client: 'test', version: PROTOCOL_VERSION, ...(from ? { from } : {}) })
      return peer
    }
    const state = async (peer: RpcPeer) => (await peer.call<{ value: MachineEntry[] }>('machines.watch', {})).value.find((m) => m.id === line.id)?.state
    return { client, close, state }
  }
  const first = await start('h1')
  const window = await first.client()
  await until(async () => await first.state(window) === 'connected', 'the link')
  expect(await window.call('relay.call', { machine: line.id, method: 'thread.list', params: {} })).toEqual([])
  await machines.sleep(line.id)
  const shell = await first.client('7')
  await expect(shell.call('machine.wake', { id: line.id })).rejects.toMatchObject({ kind: 'consent' })
  await expect(shell.call('action.run', { id: 'machine.delete', params: { id: line.id, thread: null } })).rejects.toMatchObject({ kind: 'consent' })
  await expect(machines.update(line.id, { enabled: true })).rejects.toMatchObject({ kind: 'owned' })
  await until(() => !b.running)
  await first.close()

  const second = await start('h2')
  const again = await second.client()
  expect(await second.state(again)).toBe('asleep')
  await again.call('machine.wake', { id: line.id })
  expect(await second.state(again)).toBe('connected')
  expect(b.transports()).not.toContain('STOPPED')
})

it('says it may cost while nobody can stop it, and stops it once somebody can', async () => {
  const b = await box(w)
  let h = await home(w, b.owner)
  const id = await linked(h, b)
  const stop = b.owner.stop
  // Its extension goes before it has stopped it.
  b.owner.stop = async () => { h.release!(); return new Promise(() => {}) }
  await h.away.sleep('vms', id)
  await until(() => h.entry(id).sleep?.problem, 'it to say so')
  expect(h.entry(id)).toMatchObject({ state: 'asleep', sleep: { pausing: true, problem: "Still running, and may cost: vms isn't on" } })
  await h.close()
  h = await home(w)
  expect(h.entry(id).sleep?.problem).toBe("Still running, and may cost: vms isn't on")
  b.owner.stop = stop
  h.away.own('vms', b.owner, [])
  await until(() => !h.entry(id).sleep?.pausing, 'it stopped')
  expect(h.entry(id).sleep?.problem).toBeUndefined()
  expect(b.running).toBe(false)
})

it('leaves no watch behind there as a sleep is given up', async () => {
  const b = await box(w)
  const h = await home(w, b.owner)
  const id = await linked(h, b)
  for (let i = 0; i < 3; i++) {
    const off = h.relay.watch(() => { if (h.state(id) === 'asleep') void h.away.machines.wake(id).catch(() => {}) })
    await expect(h.away.sleep('vms', id)).rejects.toMatchObject({ kind: 'busy' })
    off()
    await until(() => h.state(id) === 'connected')
  }
  const heard: string[] = []
  const off = h.away.machines.onEvent((_machine, method, params) => { if (method === 'threads.changed') heard.push((params as { sub: string }).sub) })
  await h.call(id, 'thread.start', { title: 'x' })
  await until(() => h.away.copies.threads(id).length === 1, 'it to be heard of')
  await new Promise((resolve) => setTimeout(resolve, 100))
  off()
  expect(heard).toEqual([])
})

it('answers what machines there were, asked as the daemon ends', async () => {
  const b = await box(w)
  const h = await home(w, b.owner)
  const id = await linked(h, b)
  await h.close()
  expect(h.relay.entries().find((m) => m.id === id)).toMatchObject({ label: 'Box', owner: 'vms' })
  await expect(h.away.sleep('vms', id)).rejects.toMatchObject({ kind: 'closed' })
})

it('keeps the newest images within its budget', async () => {
  const b = await box(w)
  const h = await home(w, b.owner)
  const id = await linked(h, b)
  const png = readFileSync(join(import.meta.dirname, '../../../app/resources/icon.png')).toString('base64')
  const image = (name: string) => ({ attachments: [{ name, mimeType: 'image/png', data: png }] })
  const thread = await talk(h, id, 'first', image('a.png'))
  await until(() => h.away.store.all('SELECT entry FROM images').length === 1, 'its image')
  const [{ entry, size }] = h.away.store.all<{ entry: number; size: number }>('SELECT entry, length(data) AS size FROM images') as [{ entry: number; size: number }]
  // The budget taken up by it.
  h.away.store.run('UPDATE images SET data = zeroblob(?)', IMAGES_LIMIT - Math.floor(size / 2))
  await h.call(id, 'thread.send', { thread, text: 'second', ...image('b.png') })
  await until(() => h.away.store.all<{ entry: number }>('SELECT entry FROM images').some((row) => row.entry > entry), 'the newer one')
  expect(h.away.store.all('SELECT entry FROM images')).toHaveLength(1)
})

it('is one machine for a thread, however often it is added', async () => {
  const b = await box(w)
  const h = await home(w, b.owner)
  const add = (more: object = {}) => h.away.add('vms', { label: 'Box', via: b.via, kind: VM, thread: 'start.7', ...more })
  const { id } = await add()
  expect((await add()).id).toBe(id)
  await expect(add({ via: undefined, target: 'me@other' })).rejects.toMatchObject({ kind: 'conflict' })
  // Another thread's is another, and so is each kept one.
  expect((await add({ thread: 'start.8' })).id).not.toBe(id)
  expect((await add({ thread: undefined })).id).not.toBe((await add({ thread: undefined })).id)
})

it('is up after all when it is found running, and says it may cost when it will not stay stopped', async () => {
  const b = await box(w)
  let h = await home(w, b.owner, { ...SHORT, stayed: 30 })
  const id = await linked(h, b)
  const costs = () => h.entry(id).problems?.some((problem) => problem.startsWith('Running, and may cost')) ?? false
  const stop = b.owner.stop
  /** Stopped, and running again by the time that's said: somebody started it, or it doesn't stay stopped. */
  const back: typeof stop = async (machine, call) => { await stop(machine, call); await b.start() }
  const rest = async () => { await h.away.sleep('vms', id); expect(h.state(id)).toBe('asleep'); await until(() => h.state(id) === 'connected', 'it to be taken for up') }
  b.owner.stop = back
  await rest()
  expect(await h.call(id, 'thread.list')).toEqual([])
  expect(costs()).toBe(false)
  // Asleep by its owner's rule again, and running again: said, by the next home too.
  await rest()
  expect(costs()).toBe(true)
  await h.close()
  h = await home(w, b.owner, { ...SHORT, stayed: 30 })
  await until(() => h.state(id) === 'connected')
  expect(costs()).toBe(true)
  // Stopped, and found to have stayed so: it's as any.
  b.owner.stop = stop
  await h.away.sleep('vms', id)
  await until(() => h.away.store.all<{ revived: number }>('SELECT revived FROM machines')[0]!.revived === 0, 'it seen to have stayed so')
  await h.away.machines.wake(id)
  expect(costs()).toBe(false)
  await h.close()

  // Long after it was stopped, it's somebody's doing: no sign of anything.
  h = await home(w, b.owner)
  await until(() => h.state(id) === 'connected')
  for (let i = 0; i < 2; i++) {
    await h.away.sleep('vms', id)
    await until(() => h.state(id) === 'asleep' && !h.entry(id).sleep?.pausing)
    await h.close()
    await b.start()
    h = await home(w)
    h.away.store.run('UPDATE machines SET stopped = stopped - 7200000')
    h.away.own('vms', b.owner, [])
    await until(() => h.state(id) === 'connected', 'it to be taken for up')
  }
  expect(costs()).toBe(false)
  expect(b.transports()).not.toContain('STOPPED')
})
