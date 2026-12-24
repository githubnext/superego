// Owned machines for tests: a box (a daemon of its own that starts and stops, as a VM does), the owner that runs it, and
// home (what this computer's daemon keeps of it, over real links). The box's `via` command writes a line for every
// transport opened to it, and whether it ran then: nothing may ever reach for a stopped one.
import { appendFileSync, existsSync, readFileSync } from 'node:fs'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { connectSocket, defineDaemonExtension, listen, openDaemon, type Daemon, type DaemonApi, type DaemonExtension } from '@superegotools/daemon'
import { defineApp, PROTOCOL_VERSION, type MachineEntry, type Notifications, type ThreadInfo } from '@superegotools/protocol'
import { createAway } from '../../daemon/src/away/index.ts'
import type { TIMES } from '../../daemon/src/away/machines.ts'
import { createRelay } from '../../daemon/src/relay.ts'
import { machineHub, MachineStore } from '../src/index.ts'

export type Owner = Parameters<DaemonApi['machines']['own']>[0]
/** One app at both ends, as a VM runs the Superego this computer does: only its own daemon may put it to rest. */
export const homeApp = defineApp({ name: 'owned', id: 'ownedtest' })
const boxApp = homeApp
export const VM = { icon: 'cloud', detail: 'Acme', noun: 'VM' }

export const until = async (check: () => unknown, what = 'it', ms = 10_000) => {
  const end = Date.now() + ms
  while (!(await check())) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`)
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}

/** A folder of the test's own, and what to undo after it. */
export async function workspace() {
  for (const key of ['ANTHROPIC_API_KEY', 'ANTHROPIC_OAUTH_TOKEN', 'OPENAI_API_KEY']) delete process.env[key]
  process.env.OWNEDTEST_MODEL = 'faux'
  const dir = await mkdtemp(join(tmpdir(), 'superego-owned-'))
  const cleanups: (() => unknown)[] = []
  return {
    dir, cleanups,
    async end() {
      for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
      await rm(dir, { recursive: true, force: true })
      delete process.env.OWNEDTEST_MODEL
    },
  }
}
export type Workspace = Awaited<ReturnType<typeof workspace>>

/** A VM: its daemon runs while it does. `owner` runs it, writing down what it's asked (`asked`). */
export async function box({ dir, cleanups }: Workspace, name = 'box', extensions: DaemonExtension[] = []) {
  const dataDir = join(dir, name)
  await mkdir(dataDir, { recursive: true })
  const socket = join(dir, `${name}.sock`)
  const opened = join(dir, `${name}.opened`)
  const runs = join(dir, `${name}.runs`)
  const script = join(dir, 'splice.cjs')
  await writeFile(script, [
    "const fs = require('fs')",
    'const [, , socket, opened, runs] = process.argv',
    "fs.appendFileSync(opened, (fs.existsSync(runs) ? 'running' : 'STOPPED') + '\\n')",
    "const s = require('net').connect(socket)",
    "process.stdin.pipe(s); s.pipe(process.stdout); s.on('close', () => process.exit(0)); s.on('error', () => process.exit(1))", '',
  ].join('\n'))
  let running: { daemon: Daemon; close(): Promise<void> } | undefined
  const machine = {
    via: `'${process.execPath}' '${script}' '${socket}' '${opened}' '${runs}'`,
    dataDir,
    gone: false,
    get daemon() { return running!.daemon },
    get running() { return running !== undefined },
    /** Every transport opened to it so far: whether it ran at the time. */
    transports: () => existsSync(opened) ? readFileSync(opened, 'utf8').trim().split('\n') : [],
    async start() {
      if (running) return
      const daemon = await openDaemon({ app: boxApp, dataDir, defaultCwd: dir, agentsDir: join(dir, 'agents'), extensions })
      const server = await listen(daemon, socket)
      const conns = new Set<{ destroy(): void }>()
      server.on('connection', (conn) => { conns.add(conn); conn.once('close', () => conns.delete(conn)) })
      appendFileSync(runs, '')
      running = { daemon, async close() { for (const conn of conns) conn.destroy(); server.close(); await daemon.close() } }
    },
    async stop() {
      const was = running
      running = undefined
      await rm(runs, { force: true })
      await was?.close()
    },
  }
  cleanups.push(() => machine.stop())
  await machine.start()
  const asked: string[] = []
  const owner: Owner = {
    async look() { asked.push('look'); return machine.gone ? 'gone' : machine.running ? 'running' : 'stopped' },
    async start() { asked.push('start'); await machine.start() },
    async stop() { asked.push('stop'); await machine.stop() },
    async started() { asked.push('started') },
    async archive() { throw new Error('not here') },
    async print() { return '' },
    async delete() { asked.push('delete'); await machine.stop(); machine.gone = true },
  }
  return { ...machine, get gone() { return machine.gone }, set gone(value) { machine.gone = value }, get daemon() { return machine.daemon }, get running() { return machine.running }, asked, owner }
}
export type Box = Awaited<ReturnType<typeof box>>

/** Short waits, for the tries again. */
export const SHORT: Partial<typeof TIMES> = { gate: [30, 60], look: 500, link: 5_000, settle: 300, copy: 5_000, again: [40, 80], away: 5_000, start: 5_000, stop: 5_000, delete: 5_000 }

/** What this computer's daemon has of owned machines, over real links: `owner` is extension `vms`'s, unless it isn't set up. */
export async function home({ dir, cleanups }: Workspace, owner?: Owner, times = SHORT, limits: Parameters<typeof createAway>[0]['limits'] = {}) {
  const dataDir = join(dir, 'home')
  await mkdir(dataDir, { recursive: true })
  const self = { id: 'home', hostname: 'home', platform: 'test', pid: 1, dataDir, build: 'b' }
  // It has no threads of its own, nor apps connected: the machines alone.
  const none = async () => { throw new Error('not here') }
  const away = createAway({
    dataDir, times, limits, reach: machineHub({ app: homeApp, dataDir, self }), clients: { offering: () => [] },
    here: { id: '', start: none, dispatch: none, projectOf: async (cwd) => ({ root: cwd, name: cwd }), modelLabel: () => undefined, extensionTitle: (name) => name, publish: () => {}, hold: () => {} },
  })
  const relay = createRelay(away.reach, () => ({ id: 'local', label: 'home', state: 'connected' }), { consentOf: () => undefined })
  away.machines.begin()
  const release = owner && away.own('vms', owner, [])
  let open = true
  const close = async () => { if (!open) return; open = false; await away.close(); await relay.close() }
  cleanups.push(close)
  /** A client of home: what it hears. */
  const events: { machine: string; method: string; params: unknown }[] = []
  const client = relay.connect((machine, method, params) => events.push({ machine, method, params }))
  return {
    away, relay, events, close, release,
    entry: (id: string) => relay.entries().find((machine) => machine.id === id) as MachineEntry,
    state: (id: string) => relay.entries().find((machine) => machine.id === id)?.state,
    call: <T = unknown>(id: string, method: string, params: unknown = {}) => client.call(id, method, params, {}) as Promise<T>,
  }
}
export type Home = Awaited<ReturnType<typeof home>>

/** A box home owns, up and linked to, for `thread` if it's said. */
export async function linked(h: Home, b: Box, thread?: string) {
  const added = await h.away.add('vms', { label: 'Box', via: b.via, kind: VM, ...(thread ? { thread } : {}) })
  await until(() => h.state(added.id) === 'connected', 'the link')
  return added.id
}

/** A thread there with a finished exchange. */
export async function talk(h: Home, id: string, text: string, params: Record<string, unknown> = {}) {
  const thread = await h.call<ThreadInfo>(id, 'thread.start', { title: text, prompt: text, ...params })
  await until(async () => (await h.call<{ thread: ThreadInfo }>(id, 'thread.read', { thread: thread.id })).thread.status.state === 'done', `“${text}” to be answered`)
  return thread.id
}
/** This computer's daemon itself, owning `b` (claimed from its machines.json): clients of it, and its extension's API. */
export async function homeDaemon(w: Workspace, b: Box) {
  const file = machinesFile(w)
  const { id } = await file.add({ label: 'Box', via: b.via })
  await file.close()
  let api!: DaemonApi
  const vms = defineDaemonExtension({ name: 'vms', version: '1.0.0', api: '^5.96', setup(superego) { api = superego; superego.machines.own(b.owner, { claim: [{ id, target: '', kind: VM }] }) } })
  const dataDir = join(w.dir, 'home')
  const daemon = await openDaemon({ app: homeApp, dataDir, defaultCwd: w.dir, agentsDir: join(w.dir, 'agents'), extensions: [vms], reach: (self) => machineHub({ app: homeApp, dataDir, self }) })
  const socket = join(w.dir, 'home.sock')
  const server = await listen(daemon, socket)
  w.cleanups.push(async () => { server.close(); await daemon.close() })
  /** A client: `hello`, what it says it is. What it hears from the box is in `events`. */
  const client = async (hello: Record<string, unknown> = {}) => {
    const { peer, socket: conn } = await connectSocket(socket)
    w.cleanups.push(() => conn.destroy())
    const events: Notifications['relay.event'][] = []
    peer.on('relay.event', (event: Notifications['relay.event']) => { events.push(event) })
    await peer.call('hello', { client: 'test', version: PROTOCOL_VERSION, ...hello })
    return { peer, conn, events, there: <T = unknown>(method: string, params: unknown = {}) => peer.call<T>('relay.call', { machine: id, method, params }) }
  }
  const { peer } = await client()
  const state = async () => (await peer.call<{ value: MachineEntry[] }>('machines.watch', {})).value.find((m) => m.id === id)?.state
  await until(async () => await state() === 'connected', 'the link')
  return { id, daemon, api, client, state }
}

export const machinesFile = (w: Workspace) => new MachineStore(join(w.dir, 'home'))
