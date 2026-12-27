// A thread's archive state as kept (`ThreadMeta.archive`, thread-archive.ts): read from older daemons' flags (with the
// catalog's index or without), kept with the flags beside it so an older build reads it too, and to be archived once
// done across a restart. Each "daemon" here is the threads over one database file, opened again on it.
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createRegistry, Harness, LiveDoc, type ConversationId, type LiveState } from '@earendil-works/pi-durable'
import { SqliteStorage } from '@earendil-works/pi-durable/storage/sqlite'
import { createRouter, defineApp } from '@superegotools/protocol'
import { MemorySettingsStore, SettingsRegistry } from '@superegotools/settings'
import { createAgentSettings } from '../src/agent-settings.ts'
import { createAuthFlows } from '../src/auth-flows.ts'
import { openDatabase } from '../src/database.ts'
import { createExtensionHost } from '../src/extension-host.ts'
import { Catalog, context, ThreadDoc, type DaemonContext, type Host, type ThreadMeta } from '../src/host.ts'
import { createInstalledHost } from '../src/installed.ts'
import { Allowances } from '../src/profiles.ts'
import { createProfileHost } from '../src/profile-host.ts'
import { ProfileSources } from '../src/profile-sources.ts'
import { Projects } from '../src/projects.ts'
import { archiveStale, upgradeArchive, type LegacyArchive } from '../src/thread-archive.ts'
import { createThreads } from '../src/threads.ts'
import { Values } from '../src/values.ts'
import { until } from './until.ts'

const SUPEREGO = defineApp({ name: 'superego', id: 'superego' })
const base = { title: 't', cwd: '/', createdAt: 1 }
type Kept = ThreadMeta & LegacyArchive

describe('reading older daemons\' archive flags', () => {
  it('reads an archived thread\'s flags into `archive`, keeping the flags, once', () => {
    const meta: Kept = { ...base, archived: true, archivedAt: 100, archivedActiveAt: 90, archivedStatus: { state: 'error', msg: 'boom' } }
    expect(upgradeArchive(meta)).toBe(true)
    expect(meta).toEqual({
      ...base, archive: { state: 'archived', at: 100, activeAt: 90, ended: { state: 'error', msg: 'boom' } },
      archived: true, archivedAt: 100, archivedActiveAt: 90, archivedStatus: { state: 'error', msg: 'boom' },
    })
    expect(upgradeArchive(meta)).toBe(false)
    expect(archiveStale(meta)).toBe(false)
  })

  it('reads one archived before its time was kept, without one', () => {
    const meta: Kept = { ...base, archived: true }
    upgradeArchive(meta)
    expect(meta.archive).toEqual({ state: 'archived' })
  })

  it('takes archived over a stale to-be-archived flag, and drops the flag', () => {
    const meta: Kept = { ...base, archived: true, archivedAt: 5, archiveWhenDone: true }
    upgradeArchive(meta)
    expect(meta).toEqual({ ...base, archive: { state: 'archived', at: 5 }, archived: true, archivedAt: 5 })
  })

  it('reads one to be archived once done', () => {
    const meta: Kept = { ...base, archiveWhenDone: true }
    upgradeArchive(meta)
    expect(meta.archive).toEqual({ state: 'whenDone' })
    expect(meta.archiveWhenDone).toBe(true)
  })

  it('leaves one never archived (or `archived: false`) in use', () => {
    const meta: Kept = { ...base, archived: false }
    expect(upgradeArchive(meta)).toBe(false)
    expect(meta.archive).toBeUndefined()
  })

  it('goes by the flags where an older daemon changed them since: unarchived, or archived anew', () => {
    const unarchived: Kept = { ...base, archive: { state: 'archived', at: 100 } }
    expect(upgradeArchive(unarchived)).toBe(true)
    expect(unarchived).toEqual(base)

    const again: Kept = { ...base, archive: { state: 'archived', at: 100, activeAt: 90 }, archived: true, archivedAt: 200, archivedActiveAt: 190 }
    upgradeArchive(again)
    expect(again.archive).toEqual({ state: 'archived', at: 200, activeAt: 190 })
  })
})

describe('archive state across daemons', () => {
  let dir: string
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'superego-archive-state-'))
    process.env.SUPEREGO_MODEL = 'faux'
  })
  afterEach(async () => { await rm(dir, { recursive: true, force: true }) })

  /** The threads over the database, as a daemon starting on it has them. */
  async function open() {
    const storage = await SqliteStorage.open((await openDatabase(join(dir, 'threads.sqlite'))).db)
    const settings = new SettingsRegistry(new MemorySettingsStore())
    const flows = createAuthFlows()
    const agent = await createAgentSettings(settings, dir, SUPEREGO, flows)
    const listeners = new Set<() => void>()
    const host: Host = {
      options: { app: SUPEREGO, dataDir: dir, defaultCwd: dir },
      machine: { id: 'test-machine', hostname: 'test-host' },
      machineName: () => 'test-host',
      settings, agent, flows,
      router: createRouter<DaemonContext>(),
      registry: createRegistry(),
      values: new Values(),
      mounted: new Map(),
      changed() { queueMicrotask(() => { for (const l of listeners) l() }) },
      onChanged(listener) { listeners.add(listener); return () => { listeners.delete(listener) } },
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
      profiles: () => profiles, threads: () => threads,
      relay: () => { throw new Error('no relay') }, pages: () => { throw new Error('no pages') },
      away: () => { throw new Error('nothing away') },
      parked: () => { throw new Error('nothing parked') },
    })
    const profiles = createProfileHost(host, extensions, { threads: () => threads, installed: () => installed })
    const installed = createInstalledHost(host, extensions)
    const harness = await Harness.open(storage, { models: agent.models, registry: host.registry }, context)
    const threads = createThreads(host, { harness, extensions, profiles, installed })
    /** A thread's metadata as stored. */
    const stored = async (id: string) => await harness.snapshot(ThreadDoc, Number(id) as ConversationId, context) as Kept
    /** Its metadata as stored rewritten: as an older daemon would have left it. */
    const keep = (id: string, edit: (meta: Kept) => void) => harness.commit(async (tx) => { edit(await tx.doc(ThreadDoc, Number(id) as ConversationId) as Kept) }, context)
    const close = async () => {
      extensions.close()
      profiles.unloadAll()
      flows.close()
      for (const m of host.mounted.values()) await m.stop()
      await harness.close(context)
      await agent.close()
      await settings.close()
    }
    return { host, harness, threads, stored, keep, close }
  }

  /** The flags an older daemon keeps alone: `archive` gone. */
  const asOlder = (meta: Kept) => { delete meta.archive }

  for (const indexed of [true, false]) {
    it(`reads an older daemon's archived threads${indexed ? '' : ', from before the catalog\'s index,'} without mounting them`, async () => {
        const first = await open()
      await first.threads.startThread({ title: 'kept', cwd: dir })
      const away = await first.threads.startThread({ title: 'away', cwd: dir })
      const ended = await first.threads.startThread({ title: 'ended', cwd: dir })
      const pending = await first.threads.startThread({ title: 'pending', cwd: dir })
      await first.threads.archive(away.id)
      await first.threads.archive(ended.id)
      await first.close()

      // As an older daemon kept them: flags only, one with how it ended; one to be archived once done.
      const older = await open()
      await older.keep(away.id, (m) => { asOlder(m); m.archivedAt = 2_000; m.archivedActiveAt = 1_900; delete m.archivedStatus })
      await older.keep(ended.id, (m) => { asOlder(m); m.archivedAt = 1_000; m.archivedActiveAt = 900; m.archivedStatus = { state: 'error', msg: 'boom' } })
      await older.keep(pending.id, (m) => { m.archiveWhenDone = true })
      await older.harness.commit(async (tx) => {
        const cat = await tx.doc(Catalog)
        if (indexed) cat.index = { ...cat.index, [away.id]: { archived: true, archivedAt: 2_000 }, [ended.id]: { archived: true, archivedAt: 1_000 } }
        else delete cat.index
      }, context)
      await older.close()

      const { host, threads, stored, close } = await open()
      try {
        const archived = await threads.archived({})
        expect(archived.threads.map((t) => t.title)).toEqual(['away', 'ended'])
        expect(archived.threads[0]).toMatchObject({ archived: true, archivedAt: 2_000, status: { state: 'idle' } })
        expect(archived.threads[1]).toMatchObject({ archived: true, archivedAt: 1_000, status: { state: 'error', msg: 'boom' } })
        expect(archived.threads[1]!.activeAt).toBe(Math.max(900, archived.threads[1]!.createdAt))
        expect((await threads.list({ archived: true })).map((t) => t.title).sort()).toEqual(['away', 'ended'])
        expect((await threads.apiFor('test').get(ended.id))).toMatchObject({ archived: true, archivedAt: 1_000 })
        expect(await threads.metaOf(ended.id)).toMatchObject({ archive: { state: 'archived', at: 1_000, activeAt: 900, ended: { state: 'error', msg: 'boom' } } })
        expect(host.mounted.has(away.id) || host.mounted.has(ended.id)).toBe(false)

        // In use, listed (and mounted): the one to be archived once done, idle, is.
        expect((await threads.list()).map((t) => t.title)).toContain('kept')
        await until(async () => (await threads.apiFor('test').get(pending.id)).archived === true, 2_000)
        expect(await stored(pending.id)).toMatchObject({ archive: { state: 'archived' }, archived: true })
        expect((await stored(pending.id)).archiveWhenDone).toBeUndefined()

        // Unmounted ones are read the new way, not written; brought back, nothing of the archive is kept, either way.
        expect((await stored(away.id)).archive).toBeUndefined()
        await threads.unarchive(away.id)
        const back = await stored(away.id)
        expect([back.archive, back.archived, back.archivedAt, back.archivedActiveAt]).toEqual([undefined, undefined, undefined, undefined])
        expect((await threads.archived({})).threads.map((t) => t.title)).toEqual(['pending', 'ended'])
      } finally { await close() }
    })
  }

  it('keeps the flags beside `archive`, so an older daemon reads it archived; and goes by one that brought it back since', async () => {
    const first = await open()
    const thread = await first.threads.startThread({ title: 'one', cwd: dir })
    await first.threads.archive(thread.id)
    const kept = await first.stored(thread.id)
    expect(kept.archive).toMatchObject({ state: 'archived', at: expect.any(Number) })
    expect(kept).toMatchObject({ archived: true, archivedAt: kept.archive!.state === 'archived' ? kept.archive!.at : 0, archivedActiveAt: expect.any(Number) })
    await first.close()

    // An older daemon brings it back: its flags and its index entry gone, `archive` left as it was.
    const older = await open()
    await older.keep(thread.id, (m) => { delete m.archived; delete m.archivedAt; delete m.archivedActiveAt; delete m.archivedStatus })
    await older.harness.commit(async (tx) => { const cat = await tx.doc(Catalog); cat.index = { ...cat.index, [thread.id]: {} } }, context)
    await older.close()

    const { threads, stored, close } = await open()
    try {
      const listed = await threads.list()
      expect(listed.find((t) => t.id === thread.id)?.archived).toBeUndefined()
      expect((await stored(thread.id)).archive).toBeUndefined()
      await expect(threads.archived({})).resolves.toMatchObject({ total: 0 })
    } finally { await close() }
  })

  it('archives a thread asked to be once done after a restart, once its run ends', async () => {
    const first = await open()
    const thread = await first.threads.startThread({ title: 'busy', cwd: dir })
    const m = first.host.mounted.get(thread.id)!
    const run = async (on: boolean) => m.conversation.commit(async (tx) => {
      const live = await tx.doc(LiveDoc, Number(thread.id) as ConversationId)
      if (on) live.run = { taskId: 1, startedAt: Date.now(), inputs: [], turns: 0 } as unknown as LiveState['run']
      else delete live.run
    }, context)
    await run(true)
    await until(() => m.live?.run !== undefined)
    await first.threads.apiFor('test').archive(thread.id, { whenIdle: true })
    expect(await first.stored(thread.id)).toMatchObject({ archive: { state: 'whenDone' }, archiveWhenDone: true })
    expect((await first.threads.apiFor('test').get(thread.id)).archived).toBeUndefined()
    await first.close()

    const { host, threads, stored, close } = await open()
    try {
      expect((await threads.list()).map((t) => t.id)).toContain(thread.id)
      const again = host.mounted.get(thread.id)!
      if (again.live?.run) {
        await again.conversation.commit(async (tx) => { delete (await tx.doc(LiveDoc, Number(thread.id) as ConversationId)).run }, context)
      }
      await until(async () => (await threads.apiFor('test').get(thread.id)).archived === true, 2_000)
      expect(await stored(thread.id)).toMatchObject({ archive: { state: 'archived' }, archived: true })
      expect((await stored(thread.id)).archiveWhenDone).toBeUndefined()
    } finally { await close() }
  })
})
