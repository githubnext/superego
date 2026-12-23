// Places and owned machines, as far as they're built: registered, seen by the inspector, one of each, gone with their
// extension; and what would act refuses, saying so.
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { defineApp, type ExtensionsReport, PROTOCOL_VERSION } from '@superegotools/protocol'
import { connectSocket, type DaemonApi, defineDaemonExtension, listen, openDaemon } from '../src/index.ts'

let dir: string
beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), 'superego-away-')) })
afterEach(async () => { await rm(dir, { recursive: true, force: true }) })

it('takes a place and what an extension does with its machines, and refuses what acts until it is built', async () => {
  process.env.SUPEREGO_MODEL = 'faux'
  const kind = { icon: 'cloud', noun: 'VM' }
  const place = (id: string): Parameters<DaemonApi['place']>[0] => ({
    id, label: 'New VM', kind, starting: 'Starting', failed: 'Failed', offer: () => true, describe: () => ({}),
    prepare: async () => ({ machine: 'x', cwd: '/' }), discard: async () => {},
  })
  const owner: Parameters<DaemonApi['machines']['own']>[0] = {
    look: async () => 'running', start: async () => {}, stop: async () => {}, print: async () => '', delete: async () => {},
    archive: async () => ({ print: '', commits: [], ended: { title: 'Done' } }),
  }
  let api!: DaemonApi
  const vms = defineDaemonExtension({
    name: 'vms', version: '1.0.0', api: '^5.96',
    setup(superego) {
      api = superego
      superego.place(place('vms.small'))
      superego.machines.own(owner)
    },
  })
  const other = defineDaemonExtension({ name: 'other', setup(superego) { superego.place(place('vms.small')) } })
  const daemon = await openDaemon({ app: defineApp({ name: 'superego', id: 'superego' }), dataDir: dir, defaultCwd: dir, agentsDir: join(dir, 'agents'), extensions: [vms, other] })
  const server = await listen(daemon, join(dir, 'superego.sock'))
  const { peer, socket } = await connectSocket(join(dir, 'superego.sock'))
  await peer.call('hello', { client: 'test', version: PROTOCOL_VERSION })
  const { extensions } = await peer.call<ExtensionsReport>('extension.inspect', {})
  expect(extensions.find((e) => e.name === 'vms')).toMatchObject({ state: 'set up', registered: { places: ['vms.small'], machines: ['its own'] } })
  // Another's name isn't its to offer.
  expect(extensions.find((e) => e.name === 'other')).toMatchObject({ state: 'failed', error: expect.stringContaining('"other.<place>"') })
  expect(() => api.place(place('vms.small'))).toThrow(/already offered/)
  expect(() => api.machines.own(owner)).toThrow(/already says/)
  await expect(api.secrets.move('vms.a', 'vms.b')).rejects.toMatchObject({ kind: 'not_built' })
  // This daemon was given no way to reach other machines.
  await expect(api.machines.add({ target: 'x', kind })).rejects.toMatchObject({ kind: 'invalid' })
  // Only its own machines, and it has none (how they're run: packages/client/test/owned-machines.test.ts).
  for (const act of [() => api.machines.sleep('x'), () => api.machines.refresh('x')]) await expect(act()).rejects.toMatchObject({ kind: 'not_found' })
  // Waking, keeping and deleting one is the user's alone.
  for (const [id, params] of [['machine.wake', { id: 'x' }], ['machine.keep', { id: 'x', name: 'x' }], ['machine.delete', { id: 'x', thread: null }]] as const) {
    await expect(api.dispatch(id, params)).rejects.toMatchObject({ kind: 'consent' })
    await expect(peer.call(id, params)).rejects.toMatchObject({ kind: 'not_found' })
  }
  // Nor is it taken for a start here.
  await expect(peer.call('thread.start', { cwd: dir, place: 'vms.small' })).rejects.toMatchObject({ kind: 'invalid_params' })
  socket.destroy(); server.close(); await daemon.close()
})
