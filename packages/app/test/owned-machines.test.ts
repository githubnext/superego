// The app's main process and the machines only this computer's daemon links to: listed as the daemon says, called and
// streamed to through it, their threads followed whether they're up or asleep, and never reached by an ssh of the app's own.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createRouter, defineApp, RpcPeer, type MachineEntry, type PageDrive, type PageEvent } from '@superegotools/protocol'

let emit: (method: string, params: unknown) => void
let home: { state: string; hello?: { client: string } }
const calls: [string, unknown][] = []
const channels: [string, unknown][] = []
const opened: string[] = []
let list: MachineEntry[] = []
let sub = 0
vi.mock('electron', () => ({ BrowserWindow: class {}, dialog: {} }))
vi.mock('@superegotools/client', async (original) => ({
  ...await original<typeof import('@superegotools/client')>(),
  Link: class {
    state = 'connected'
    hello = { client: 'one' }
    label = 'This computer'
    constructor(options: { onEvent(method: string, params: unknown): void }) { emit = options.onEvent; home = this }
    entry() { return { id: 'local', label: 'This computer', state: this.state } }
    start() {}
    stop() {}
    has() { return true }
    async call(method: string, params: unknown) {
      calls.push([method, params])
      if (method === 'machines.watch') return { sub: 'machines', value: list }
      const { method: inner = method } = (params ?? {}) as { method?: string }
      if (inner === 'threads.watch') return { sub: `t${++sub}`, value: [{ id: '1', status: { state: 'working' } }] }
      return inner === 'value.watch' ? { sub: `v${++sub}`, value: [] } : null
    }
    async channel(kind: string, params: unknown) { channels.push([kind, params]); return {} }
  },
  MachineStore: class { hereColour() {} get() {} },
  MachineLinks: class { entries() { return [] } list() { return [] } get() {} restart(id: string) { opened.push(id) } },
  UiAllowStore: class { onChange() {} watch() {} async revoke() {} },
}))
const { createMachines, servePagesFor } = await import('../src/main/machines.ts')

const vm = (more: Partial<MachineEntry> = {}): MachineEntry => ({ id: 'vm', label: 'Fix it', state: 'connected', owner: 'vms', thread: '1', features: ['away'], remote: { route: 'ssh vm', enabled: true, ssh: false }, ...more })
const said = (method: string) => calls.filter(([m, p]) => m === 'relay.call' && (p as { method: string }).method === method).length
const settle = () => new Promise((resolve) => setTimeout(resolve, 5))
beforeEach(() => { calls.length = channels.length = opened.length = 0; list = [vm()] })
afterEach(() => { vi.restoreAllMocks() })

async function app() {
  const heard: [string, string][] = []
  const connections: string[] = []
  const machines = createMachines({
    app: defineApp({ name: 'Superego', id: 'superego' }), dataDir: '/unused', headless: true,
    broadcast() {}, onEvent: (machine, method) => heard.push([machine, method]), changed() {}, connection: (machine) => connections.push(machine), threads() {}, rejected() {},
  })
  machines.restartLocal()
  emit('$connection', { state: 'connected' })
  await settle()
  return { machines, heard, connections }
}

it('lists them as the daemon says, and calls and streams through it', async () => {
  const { machines, heard } = await app()
  expect(machines.entries().map((m) => [m.id, m.state])).toEqual([['local', 'connected'], ['vm', 'connected']])
  const link = machines.linkOf('vm')!
  await link.call('thread.send', { thread: '1', text: 'x' })
  expect(calls.at(-1)).toEqual(['relay.call', { machine: 'vm', method: 'thread.send', params: { thread: '1', text: 'x' } }])
  await link.channel('terminal', { cwd: '/' })
  expect(channels).toEqual([['relay', { machine: 'vm', kind: 'terminal', params: { cwd: '/' } }]])
  expect(link.has('away')).toBe(true)
  // Its threads are followed, and its news is its own.
  expect(machines.threads('vm')).toMatchObject([{ id: '1' }])
  emit('relay.event', { machine: 'vm', method: 'auth.event', params: { flow: 'f', event: { type: 'done' } } })
  emit('relay.event', { machine: 'elsewhere', method: 'auth.event', params: {} })
  expect(heard).toEqual([['vm', 'auth.event']])
})

it('follows its threads asleep as awake, asking again as each answers', async () => {
  const { machines, connections } = await app()
  expect(said('threads.watch')).toBe(1)
  const [threads] = [`t${sub - 1}`]
  // It fell asleep: what was watched there ended, and the copies answer.
  emit('relay.event', { machine: 'vm', method: 'watch.end', params: { sub: threads, reason: 'stopped' } })
  emit('machines.changed', { sub: 'machines', value: [vm({ state: 'asleep' })] })
  await settle()
  expect(said('threads.watch')).toBe(2)
  expect(machines.threads('vm')).toHaveLength(1)
  expect(connections).toContain('vm')
  emit('machines.changed', { sub: 'machines', value: [vm({ state: 'waking' })] })
  await settle()
  expect(said('threads.watch')).toBe(2)
  // The daemon itself restarts: it's out of reach, as it was, and back with it.
  home.state = 'disconnected'
  emit('$connection', { state: 'disconnected' })
  expect(machines.entries().find((m) => m.id === 'vm')).toMatchObject({ state: 'disconnected', label: 'Fix it' })
  home.state = 'connected'
  home.hello = { client: 'two' }
  emit('$connection', { state: 'connected' })
  await settle()
  expect(machines.entries().find((m) => m.id === 'vm')?.state).toBe('connected')
  // Deleted: off the list.
  emit('machines.changed', { sub: 'machines', value: [] })
  expect(machines.linkOf('vm')).toBeUndefined()
  expect(machines.allThreads().filter((t) => t.machine === 'vm')).toEqual([])
})

it('refuses what takes an ssh of its own, and removes one through the daemon', async () => {
  const { machines } = await app()
  const router = createRouter<never>()
  machines.registerActions(router as never)
  for (const [id, params] of [['machine.edit', { id: 'vm', enabled: false }], ['machine.login', { id: 'vm' }], ['machine.trust', { id: 'vm' }], ['machine.installService', { id: 'vm' }]] as const) {
    await expect(router.dispatch(id, params, undefined as never), id).rejects.toMatchObject({ kind: 'owned' })
  }
  await expect(machines.update('vm')).rejects.toMatchObject({ kind: 'owned' })
  await router.dispatch('machine.remove', { id: 'vm' }, undefined as never)
  expect(calls.at(-1)).toEqual(['machine.delete', { id: 'vm', thread: '1' }])
  await router.dispatch('machine.remove', { id: 'vm', thread: null }, undefined as never)
  expect(calls.at(-1)).toEqual(['machine.delete', { id: 'vm', thread: null }])
  await router.dispatch('machine.reconnect', { id: 'vm' }, undefined as never)
  expect(calls.at(-1)).toEqual(['machine.reconnect', { id: 'vm' }])
  expect(opened).toEqual([])
})

it("answers each machine's pages as that machine's, on the one connection", async () => {
  const [daemon, app] = [0, 1].map(() => undefined) as unknown as [RpcPeer, RpcPeer]
  const ends = { daemon, app }
  ends.daemon = new RpcPeer((line) => { queueMicrotask(() => ends.app.receive(line)) })
  ends.app = new RpcPeer((line) => { queueMicrotask(() => ends.daemon.receive(line)) })
  const closed: string[] = []
  servePagesFor(ends.app, (machine, peer) => {
    peer.onClose(() => closed.push(machine))
    peer.handle('page.drive', (drive: PageDrive) => { peer.notify('page.event', { session: machine, method: 'x' } satisfies PageEvent); return { machine, drive } })
  })
  const events: string[] = []
  ends.daemon.on('page.event', (event: PageEvent) => events.push(event.session))
  const drive = { op: 'find', thread: '1', pane: 'p' }
  expect(await ends.daemon.call('page.drive', drive)).toEqual({ machine: 'local', drive })
  expect(await ends.daemon.call('page.drive', { ...drive, machine: 'vm' })).toEqual({ machine: 'vm', drive })
  expect(events).toEqual(['local', 'vm'])
  ends.app.close()
  expect(closed).toEqual(['local', 'vm'])
})
