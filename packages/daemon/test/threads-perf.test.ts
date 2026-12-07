import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createRegistry, defineDoc, Harness, MemoryStorage, type ConversationId, type LiveState } from '@earendil-works/pi-durable'
import { createRouter, defineApp, PROTOCOL_VERSION, type Notifications, type ThreadInfo } from '@superego/protocol'
import { MemorySettingsStore, SettingsRegistry } from '@superego/settings'
import { createAgentSettings } from '../src/agent-settings.ts'
import { createAuthFlows } from '../src/auth-flows.ts'
import { connectSocket, listen, openDaemon } from '../src/index.ts'
import { createExtensionHost } from '../src/extension-host.ts'
import { Catalog, context, type DaemonContext, type Host } from '../src/host.ts'
import { createInstalledHost } from '../src/installed.ts'
import { Allowances } from '../src/profiles.ts'
import { createProfileHost } from '../src/profile-host.ts'
import { ProfileSources } from '../src/profile-sources.ts'
import { Projects } from '../src/projects.ts'
import { createThreads } from '../src/threads.ts'
import { Values } from '../src/values.ts'
import { until } from './until.ts'

const SUPEREGO = defineApp({ name: 'superego', id: 'superego' })

describe('daemon thread lifecycle and streaming optimizations', () => {
  let dir: string
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'superego-threads-perf-'))
    process.env.SUPEREGO_MODEL = 'faux'
  })
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true })
  })

  async function openHarness() {
    const settings = new SettingsRegistry(new MemorySettingsStore())
    const flows = createAuthFlows()
    const agent = await createAgentSettings(settings, dir, SUPEREGO, flows)
    const listeners = new Set<() => void>()
    let changedCalls = 0
    let queued = false
    const host: Host = {
      options: { app: SUPEREGO, dataDir: dir, defaultCwd: dir },
      machine: { id: 'test-machine', hostname: 'test-host' },
      machineName: () => 'test-host',
      settings,
      agent,
      flows,
      router: createRouter<DaemonContext>(),
      registry: createRegistry(),
      values: new Values(),
      mounted: new Map(),
      changed() {
        changedCalls++
        if (queued) return
        queued = true
        queueMicrotask(() => { queued = false; for (const l of listeners) l() })
      },
      onChanged(listener) {
        listeners.add(listener)
        return () => { listeners.delete(listener) }
      },
      state: { restarting: false, closing: false },
      defaultCwd: dir,
      folderOf: () => dir,
      agentsDir: join(dir, 'agents'),
      loginEnv: async () => ({ env: {} }),
      profileSources: new ProfileSources(dir),
      allowances: new Allowances(dir),
      profileKeys: new Map(),
      projects: await Projects.open(dir, 'test-machine'),
      setupTimeout: 5_000,
      inTime: '5s',
    }
    const extensions = createExtensionHost(host, {
      profiles: () => profiles,
      threads: () => threads,
      relay: () => { throw new Error('no relay') },
      pages: () => { throw new Error('no pages') },
    })
    const profiles = createProfileHost(host, extensions, { threads: () => threads, installed: () => installed })
    const installed = createInstalledHost(host, extensions)
    const storage = new MemoryStorage()
    const harness = await Harness.open(storage, { models: agent.models, registry: host.registry }, context)
    const threads = createThreads(host, { harness, extensions, profiles, installed })
    const close = async () => {
      extensions.close()
      profiles.unloadAll()
      flows.close()
      for (const m of host.mounted.values()) await m.stop()
      await harness.close(context)
      await agent.close()
      await settings.close()
    }
    return { host, harness, threads, close, changedCount: () => changedCalls }
  }

  it('unmounts threads on archive, never mounts archived threads on list/archived/get-info, and remounts on unarchive', async () => {
    const { host, threads, close } = await openHarness()
    try {
      const a = await threads.startThread({ title: 'active', cwd: dir })
      const b = await threads.startThread({ title: 'to-archive', cwd: dir })
      expect(host.mounted.size).toBe(2)
      expect(host.mounted.has(b.id)).toBe(true)

      await threads.archive(b.id)
      expect(host.mounted.has(b.id)).toBe(false)
      expect(host.mounted.size).toBe(1)

      // Listing archived threads or reading archived metadata must not mount them.
      const archivedList = await threads.list({ archived: true })
      expect(archivedList.map((t) => t.id)).toEqual([b.id])
      expect(archivedList[0]).toMatchObject({ id: b.id, title: 'to-archive', archived: true })
      expect(host.mounted.has(b.id)).toBe(false)

      const paged = await threads.archived({ limit: 10 })
      expect(paged.total).toBe(1)
      expect(paged.threads.map((t) => t.id)).toEqual([b.id])
      expect(host.mounted.has(b.id)).toBe(false)

      // Extension API threads.get() on an archived thread reads from ThreadDoc without mounting.
      const api = threads.apiFor('test-ext')
      const got = await api.get(b.id)
      expect(got).toMatchObject({ id: b.id, title: 'to-archive', archived: true })
      expect(host.mounted.has(b.id)).toBe(false)

      // Unarchiving remounts the thread cleanly.
      await threads.unarchive(b.id)
      expect(host.mounted.has(b.id)).toBe(true)
      expect((await threads.list()).map((t) => t.id)).toContain(b.id)
      expect((await threads.list()).map((t) => t.id)).toContain(a.id)
    } finally {
      await close()
    }
  })

  it('backfills legacy Catalog without index and never mounts archived threads on startup list()', async () => {
    const { host, harness, threads, close } = await openHarness()
    try {
      const a = await threads.startThread({ title: 'keep', cwd: dir })
      const b = await threads.startThread({ title: 'away', cwd: dir })
      await threads.archive(b.id)
      expect(host.mounted.has(b.id)).toBe(false)

      // Simulate a legacy database that only has Catalog.ids (no Catalog.index).
      await harness.commit(async (tx) => {
        const cat = await tx.doc(Catalog)
        delete cat.index
      }, context)

      const active = await threads.list()
      expect(active.map((t) => t.id)).toEqual([a.id])
      expect(host.mounted.has(b.id)).toBe(false)
      expect(host.mounted.has(a.id)).toBe(true)

      const cat = await harness.snapshot(Catalog, context)
      expect(cat?.index?.[b.id]?.archived).toBe(true)
      expect(cat?.index?.[a.id]?.archived).toBeUndefined()
    } finally {
      await close()
    }
  })

  it('does not emit spurious changed() on pure pi.live token streaming deltas, but emits on status/cost/title changes', async () => {
    const { host, harness, threads, close, changedCount } = await openHarness()
    try {
      const created = await threads.startThread({ title: 'stream-test', cwd: dir })
      const m = host.mounted.get(created.id)!
      const convId = Number(created.id) as ConversationId

      const LiveDoc = defineDoc<LiveState>({ kind: 'pi.live', version: 3, scope: 'conversation', history: 'latest', fork: 'initial', initial: () => ({} as LiveState), checkpointWhen: () => true })
      // Transition to running: must emit changed().
      const beforeStart = changedCount()
      await m.conversation.commit(async (tx) => {
        const live = await tx.doc(LiveDoc, convId)
        live.run = { taskId: 1, startedAt: Date.now(), inputs: [], turns: 0 } as unknown as LiveState['run']
        live.generation = { message: { role: 'assistant', content: [{ type: 'text', text: 'hel' }] } } as unknown as LiveState['generation']
      }, context)
      await until(() => m.live?.run !== undefined)
      const afterStart = changedCount()
      expect(afterStart).toBeGreaterThan(beforeStart)

      // Pure streaming token deltas on pi.live.generation: must NOT emit changed().
      for (const chunk of ['hello', 'hello world', 'hello world! more tokens']) {
        await m.conversation.commit(async (tx) => {
          const live = await tx.doc(LiveDoc, convId)
          live.generation = { message: { role: 'assistant', content: [{ type: 'text', text: chunk }] } } as unknown as LiveState['generation']
        }, context)
      }
      // Give the conversation watch a tick to process all deltas.
      await new Promise((resolve) => setTimeout(resolve, 60))
      expect(changedCount()).toBe(afterStart)

      // Title change: must emit changed().
      await threads.updateMeta(created.id, (meta) => { meta.title = 'renamed' })
      expect(changedCount()).toBeGreaterThan(afterStart)
      const afterRename = changedCount()

      // Run ending: must emit changed().
      await m.conversation.commit(async (tx) => {
        const live = await tx.doc(LiveDoc, convId)
        delete live.run
        delete live.generation
      }, context)
      await until(() => m.live?.run === undefined)
      expect(changedCount()).toBeGreaterThan(afterRename)
      void harness
    } finally {
      await close()
    }
  })

  it('fans out threads.watch updates to multiple subscribers and cleans up on unwatch', async () => {
    const daemon = await openDaemon({ app: SUPEREGO, dataDir: dir, defaultCwd: dir, agentsDir: join(dir, 'agents') })
    const sock = join(dir, 'superego.sock')
    const server = await listen(daemon, sock)
    const c1 = await connectSocket(sock)
    const c2 = await connectSocket(sock)
    try {
      await c1.peer.call('hello', { client: 'w1', version: PROTOCOL_VERSION })
      await c2.peer.call('hello', { client: 'w2', version: PROTOCOL_VERSION })
      const w1 = await c1.peer.call<{ sub: string; value: ThreadInfo[] }>('threads.watch', {})
      const w2 = await c2.peer.call<{ sub: string; value: ThreadInfo[] }>('threads.watch', {})
      const seen1: ThreadInfo[][] = []
      const seen2: ThreadInfo[][] = []
      c1.peer.on('threads.changed', ({ sub, value }: Notifications['threads.changed']) => { if (sub === w1.sub) seen1.push(value) })
      c2.peer.on('threads.changed', ({ sub, value }: Notifications['threads.changed']) => { if (sub === w2.sub) seen2.push(value) })

      const created = await c1.peer.call<ThreadInfo>('thread.start', { title: 'shared' })
      await until(() => seen1.some((l) => l.some((t) => t.id === created.id)) && seen2.some((l) => l.some((t) => t.id === created.id)))

      await c1.peer.call('unwatch', { sub: w1.sub })
      const count1 = seen1.length
      await c2.peer.call('thread.rename', { thread: created.id, title: 'after-unwatch' })
      await until(() => seen2.some((l) => l[0]?.title === 'after-unwatch'))
      expect(seen1.length).toBe(count1)
    } finally {
      c1.socket.destroy()
      c2.socket.destroy()
      server.close()
      await daemon.close()
    }
  })
})
