// A thread started at a place, for real: this computer's daemon with an extension that makes machines, over a real link to
// a daemon that is one. Who may start, answer and read it; what's left once it's given up; and where it went.
import { execFileSync } from 'node:child_process'
import { realpathSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { connectSocket, defineDaemonExtension, listen, openDaemon, type DaemonApi } from '@superegotools/daemon'
import { HELD, type Job, JOBS, type MachineEntry, PROTOCOL_VERSION, type RpcPeer, type ThreadInfo, type ThreadPlace } from '@superegotools/protocol'
import { machineHub } from '../src/index.ts'
import { type Box, box, homeApp, until, VM, workspace, type Workspace } from './owned-machines.ts'

let w: Workspace, repo: string
beforeEach(async () => {
  w = await workspace()
  repo = join(w.dir, 'farm')
  execFileSync('git', ['init', '-q', '-b', 'main', repo])
  execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'first'])
  for (const say of ['error', 'warn'] as const) vi.spyOn(console, say).mockImplementation(() => {})
})
afterEach(async () => { await w.end(); vi.restoreAllMocks() })

const git = (...args: string[]) => execFileSync('git', ['-C', repo, ...args], { stdio: 'ignore' })
type Prepare = Parameters<DaemonApi['place']>[0]['prepare']
/** Home's daemon, its extension making `b` for each start (`prepare`, before it says so). */
async function start(b: Box, name: string, before: Prepare | undefined = undefined) {
  let api!: DaemonApi
  const discarded: string[] = []
  const vms = defineDaemonExtension({ name: 'vms', version: '1.0.0', api: '^5.96', setup(superego) {
    api = superego
    superego.machines.own(b.owner)
    superego.place({
      id: 'vms', label: 'New VM', kind: VM, starting: 'Starting a VM', failed: "Couldn't start a VM",
      offer: () => true, describe: () => ({ note: 'main as it is on this computer' }),
      async prepare(at, job) {
        const found = superego.machines.list().find((m) => m.thread === at.id)
        const machine = found ?? await superego.machines.add({ label: at.title, target: 'box', kind: VM, thread: at.id })
        await before?.(at, job)
        return { machine: machine.id, cwd: w.dir }
      },
      async discard(id) { discarded.push(id); await b.stop() },
    })
  } })
  const dataDir = join(w.dir, 'home')
  const daemon = await openDaemon({ app: homeApp, dataDir, defaultCwd: w.dir, agentsDir: join(w.dir, 'agents'), extensions: [vms], reach(self) {
    const hub = machineHub({ app: homeApp, dataDir, self })
    // Its ssh target is the box's own command: an extension can't add one reached by that.
    return { ...hub, own: { ...hub.own!, link: (options) => hub.own!.link({ ...options, route: { target: '', via: b.via } }) } }
  } })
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
  const jobs = async (peer: RpcPeer) => (await peer.call<{ value: Record<string, Job> }>('value.watch', { key: JOBS })).value
  const where = (peer: RpcPeer, thread: string, machine = 'local') => peer.call<ThreadPlace | null>('thread.where', { machine, thread })
  return { api, client, close, jobs, where, discarded, daemon }
}

it('starts a thread on a machine made for it, which then belongs to it, across a restart midway', async () => {
  const b = await box(w)
  let held = true
  const h = await start(b, 'h1', (_at, job) => new Promise((_done, fail) => { job.log('cloning\n'); job.signal.addEventListener('abort', () => fail(new Error('stopped'))); if (!held) fail(new Error('no')) }) as never)
  const window = await h.client()
  expect(await window.call('place.list', { cwd: repo })).toEqual([{ id: 'vms', label: 'New VM', kind: VM }])
  expect(await window.call('place.describe', { cwd: repo, place: 'vms' })).toEqual({ note: 'main as it is on this computer' })
  // Nothing to start from: not offered.
  execFileSync('git', ['init', '-q', join(w.dir, 'empty')])
  expect(await window.call('place.list', { cwd: join(w.dir, 'empty') })).toEqual([])
  const made = await window.call<ThreadInfo>('thread.start', { cwd: repo, place: 'vms', prompt: 'Count the seeds', requestId: 'w1' })
  expect(made.id).toMatch(/^start\./)
  await until(async () => (await h.jobs(window))[`local/${made.id}`]?.log)
  expect(await window.call('job.log', { job: made.id })).toEqual({ text: 'cloning\n', next: 8 })
  expect(await h.where(window, made.id)).toBeNull()
  // A thread like any: listed, its message shown, and more written to it held until it can take it.
  expect((await window.call<ThreadInfo[]>('thread.list', {})).find((t) => t.id === made.id)).toMatchObject({ title: 'Count the seeds', status: { state: 'working' } })
  await window.call('thread.send', { thread: made.id, text: 'And the shells', requestId: 'm1' })
  const waiting = async () => (await window.call<{ value: Record<string, { text: string; prompt?: true }[]> }>('value.watch', { key: HELD })).value[`local/${made.id}`]
  await until(async () => (await waiting())?.length === 2)
  expect(await waiting()).toMatchObject([{ text: 'Count the seeds', prompt: true }, { text: 'And the shells' }])
  // Reading its output, again and again, isn't in the log of what was done.
  expect((await window.call<{ id: string }[]>('action.log')).map((e) => e.id)).not.toContain('job.log')
  // It stays up while it's being made.
  const machine = h.api.machines.list().find((m) => m.thread === made.id)!
  await until(() => h.api.machines.list().find((m) => m.id === machine.id)?.state === 'connected')
  await expect(h.api.machines.sleep(machine.id)).rejects.toMatchObject({ kind: 'busy', message: 'Its thread is being started' })
  await h.close()

  held = false
  const next = await start(b, 'h2')
  const again = await next.client()
  await until(async () => await next.where(again, made.id), 'it to be there')
  const there = (await next.where(again, made.id))!
  expect(there.machine).toBe(machine.id)
  // Named by its daemon's id, too.
  expect(await next.where(again, made.id, next.daemon.machine.id)).toEqual(there)
  const threads = await again.call<ThreadInfo[]>('relay.call', { machine: there.machine, method: 'thread.list', params: {} })
  expect(threads).toMatchObject([{ id: there.thread, title: 'Count the seeds' }])
  const texts = async () => JSON.stringify(await again.call('relay.call', { machine: there.machine, method: 'thread.watch', params: { thread: there.thread } }))
  await until(async () => (await texts()).includes('And the shells'), 'what was written meanwhile')
  expect((await texts()).indexOf('Count the seeds')).toBeLessThan((await texts()).indexOf('And the shells'))
  const entry = () => next.api.machines.list().find((m) => m.id === machine.id) as MachineEntry
  expect(entry()).toMatchObject({ thread: there.thread, owner: 'vms' })
  expect(await next.jobs(again)).toEqual({})
  // The same ask again is the same start, and there's one machine.
  expect(await again.call('thread.start', { cwd: repo, place: 'vms', prompt: 'Count the seeds', requestId: 'w1' })).toMatchObject({ id: made.id, movedTo: there })
  expect(next.api.machines.list().filter((m) => m.owner === 'vms')).toHaveLength(1)
  expect(next.discarded).toEqual([])
})

it('is run here instead, for real, and what was made for it is gone', async () => {
  const b = await box(w)
  const h = await start(b, 'h1', () => { throw new Error('setup exited 1') })
  const window = await h.client()
  const { id } = await window.call<ThreadInfo>('thread.start', { cwd: repo, place: 'vms', prompt: 'Count the seeds' })
  const job = async () => (await h.jobs(window))[`local/${id}`]
  await until(async () => (await job())?.state === 'failed')
  expect(await job()).toMatchObject({ title: "Couldn't start a VM", detail: 'setup exited 1' })
  await window.call('job.answer', { job: id, token: (await job())!.token, choice: 'here' })
  await until(() => h.where(window, id))
  const there = (await h.where(window, id))!
  expect(there.machine).toBe('local')
  expect((await window.call<ThreadInfo[]>('thread.list', {})).find((t) => t.id === there.thread)).toMatchObject({ title: 'Count the seeds', cwd: repo })
  await until(() => h.api.machines.list().every((m) => m.owner !== 'vms'), 'its machine to be off the list')
  expect(h.discarded).toEqual([id])
  expect(b.running).toBe(false)
})

it("is the user's alone to start, answer, read and forget: refused an agent, an extension and an outside agent, bare or as an action run", async () => {
  const b = await box(w)
  const h = await start(b, 'h1', () => { throw new Error('no') })
  const window = await h.client(), shell = await h.client('7')
  await window.call('settings.set', { key: 'outside.startThreads', value: true })
  const at = { cwd: repo, place: 'vms', prompt: 'Go' }
  const { id } = await window.call<ThreadInfo>('thread.start', at)
  await until(async () => (await h.jobs(window))[`local/${id}`]?.state === 'failed')
  const { token } = (await h.jobs(window))[`local/${id}`]!
  const acts: [string, object][] = [
    ['thread.start', at], ['job.answer', { job: id, token, choice: 'cancel' }], ['job.log', { job: id }], ['thread.forget', { thread: id }],
    ['machine.wake', { id: 'x' }], ['machine.keep', { id: 'x', name: 'x' }], ['machine.delete', { id: 'x', thread: null }],
  ]
  const consent = { kind: 'consent' }
  for (const [method, params] of acts) {
    const run = { id: method, params }
    await expect(shell.call(method, params), method).rejects.toMatchObject(consent)
    await expect(shell.call('action.run', run), method).rejects.toMatchObject(consent)
    await expect(shell.call('action.run', { ...run, exposure: 'cli' }), method).rejects.toMatchObject(consent)
    await expect(h.api.dispatch(method, params), method).rejects.toMatchObject(consent)
    for (const caller of [{ from: '7' }, { extension: 'vms' }]) {
      await expect(window.call('relay.as', { caller, method, params }), method).rejects.toMatchObject(consent)
      await expect(window.call('relay.as', { caller, method: 'action.run', params: run }), method).rejects.toMatchObject(consent)
    }
    await expect(window.call('action.run', { ...run, exposure: 'outside' }), method).rejects.toMatchObject({ kind: method === 'thread.start' ? 'consent' : 'not_exposed' })
  }
  await expect(h.api.threads.start(at as never)).rejects.toMatchObject(consent)
  // Nothing came of any of it. The user's, from their own terminal too.
  expect((await h.jobs(window))[`local/${id}`]).toMatchObject({ state: 'failed', token })
  await window.call('action.run', { id: 'job.answer', params: { job: id, token, choice: 'cancel' }, exposure: 'cli' })
  // Once nothing of it is left (its machine deleted, and off the list), forgetting it lets it go altogether.
  await until(() => h.api.machines.list().every((m) => m.owner !== 'vms'), 'its machine to be off the list')
  expect(h.discarded).toEqual([id])
  await window.call('thread.forget', { thread: id })
  expect((await window.call<{ value: unknown }>('value.watch', { key: HELD })).value ?? {}).toEqual({})
  await expect(window.call('thread.forget', { thread: id })).rejects.toMatchObject({ kind: 'not_found' })
  await expect(window.call('thread.forget', { thread: '7' })).rejects.toMatchObject({ kind: 'invalid' })
})

it('is listed under the project its folder is in on a kept machine that sleeps, not one looked for here', async () => {
  const b = await box(w)
  let up = true
  Object.assign(b.owner, { look: async () => up ? 'running' : 'stopped', start: async () => { up = true; await b.start() }, stop: async () => { up = false; await b.stop() } })
  const h = await start(b, 'h1')
  const window = await h.client()
  // A folder that's there alone, of a project of its own.
  const there = join(realpathSync(w.dir), 'there', 'shop')
  execFileSync('mkdir', ['-p', join(there, 'src')])
  execFileSync('git', ['init', '-q', there])
  const kept = await h.api.machines.add({ label: 'Builds', target: 'box', kind: VM })
  await until(() => h.api.machines.list().find((m) => m.id === kept.id)?.state === 'connected')
  const project = await window.call<{ id: string }>('relay.call', { machine: kept.id, method: 'project.create', params: { path: there, name: 'The shop' } })
  await h.api.machines.sleep(kept.id)
  await until(() => !up)
  execFileSync('mv', [join(w.dir, 'there'), join(w.dir, 'elsewhere')])
  let release!: () => void
  const held = new Promise<void>((resolve) => { release = resolve })
  const wake = b.owner.start
  b.owner.start = async (...args) => { await held; return wake(...args) }
  const made = await window.call<ThreadInfo>('thread.start', { cwd: join(there, 'src'), place: kept.id, prompt: 'Open it' })
  expect(made.project).toEqual({ root: there, name: 'The shop', id: project.id })
  // One in no project of its is its own folder's.
  const other = await window.call<ThreadInfo>('thread.start', { cwd: '/srv/tools', place: kept.id, prompt: 'Look' })
  expect(other.project).toEqual({ root: '/srv/tools', name: 'tools' })
  execFileSync('mv', [join(w.dir, 'elsewhere'), join(w.dir, 'there')])
  release()
  await until(async () => await h.where(window, made.id), 'it to be there')
  const at = (await h.where(window, made.id))!
  expect((await window.call<ThreadInfo[]>('relay.call', { machine: kept.id, method: 'thread.list', params: {} })).find((t) => t.id === at.thread)?.project).toMatchObject({ id: project.id })
})

it('leaves a machine being put away out of keeping projects in step, without a word, and has it in step again once it is kept', async () => {
  const b = await box(w)
  b.owner.archive = async (_at, job) => { await job.ask({ id: 'files', title: 'Commit?', choices: [{ id: 'keep', label: 'Keep it', cancel: true }] }); throw new Error('unreachable') }
  const h = await start(b, 'h1')
  const window = await h.client()
  const kept = await h.api.machines.add({ label: 'Builds', target: 'box', kind: VM })
  await until(() => h.api.machines.list().find((m) => m.id === kept.id)?.state === 'connected')
  git('remote', 'add', 'origin', 'https://example.com/farm.git')
  const { id } = await window.call<{ id: string }>('project.create', { path: repo, name: 'Farm' })
  const there = join(w.dir, 'copy')
  execFileSync('git', ['clone', '-q', repo, there])
  execFileSync('git', ['-C', there, 'remote', 'set-url', 'origin', 'https://example.com/farm.git'])
  await window.call('relay.call', { machine: kept.id, method: 'project.create', params: { path: there, name: 'Farm' } })
  const named = async () => (await window.call<{ id: string; name: string }[]>('relay.call', { machine: kept.id, method: 'project.list', params: {} }).catch(() => [])).map((p) => p.name)
  await window.call('project.update', { id, name: 'Before' })
  await until(async () => (await named()).includes('Before'), 'the two in step')
  await window.call('machine.delete', { id: kept.id, thread: null })
  await until(async () => (await h.jobs(window))[`${kept.id}/`]?.state === 'asking')
  const said = vi.mocked(console.error).mock.calls
  await window.call('project.update', { id, name: 'Meanwhile' })
  await new Promise((resolve) => setTimeout(resolve, 300))
  expect(said.map((c) => String(c[0])).filter((c) => c.includes('projects'))).toEqual([])
  const { id: job, token } = (await h.jobs(window))[`${kept.id}/`]!
  await window.call('job.answer', { job, token, choice: 'keep' })
  await until(async () => (await named()).includes('Meanwhile'), 'it in step again')
})
