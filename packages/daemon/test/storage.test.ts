// Settings → Remote & Access → Storage's actions: what the data folder holds measured by whose it is (threads in use, archived, none),
// and each cleanup removing only what's archived or orphaned, never a thread in use's, saying what it freed.
import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defineApp, PROTOCOL_VERSION, type Json, type RpcPeer, type SettingsSnapshot, type ThreadInfo } from '@superegotools/protocol'
import { connectSocket, defineDaemonExtension, listen, openDaemon, type DaemonApi } from '../src/index.ts'
import { openDatabase } from '../src/database.ts'
import { measure, storagePaths, type StorageUsage } from '../src/storage.ts'

const SUPEREGO = defineApp({ name: 'superego', id: 'superego' })
let dir: string
let home: string
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'superego-storage-'))
  home = join(dir, 'home')
  process.env.SUPEREGO_MODEL = 'faux'
})
afterEach(async () => { await rm(dir, { recursive: true, force: true }) })

/** A daemon with a stand-in for the worktrees extension, whose state with a thread the test sets. */
async function open() {
  let api!: DaemonApi
  const worktrees = defineDaemonExtension({ name: 'worktrees', setup(superego) { api = superego } })
  const daemon = await openDaemon({ app: SUPEREGO, dataDir: home, defaultCwd: dir, agentsDir: join(dir, 'agents'), extensions: [worktrees] })
  const server = await listen(daemon, join(dir, 's.sock'))
  const { peer, socket } = await connectSocket(join(dir, 's.sock'))
  await peer.call('hello', { client: 'test', version: PROTOCOL_VERSION })
  return { peer, state: () => api.state<Record<string, Json>>(), close: async () => { socket.destroy(); server.close(); await daemon.close() } }
}

const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', '-C', cwd, ...args], { encoding: 'utf8' }).trim()

/** A thread's folder of files in `root` (attachments or canvas snapshots), `kb` KiB of them. */
async function filesFor(root: string, thread: string, kb = 8) {
  await mkdir(join(root, thread), { recursive: true })
  await writeFile(join(root, thread, 'a.bin'), Buffer.alloc(kb * 1024, 1))
  await writeFile(join(root, thread, 'b.bin'), Buffer.alloc(kb * 1024, 2))
}

const start = async (peer: RpcPeer) => (await peer.call<ThreadInfo>('thread.start', {})).id

describe('storage', () => {
  it('is a section with no settings of its own, and measures nothing until asked', async () => {
    const { peer, close } = await open()
    const snapshot = (await peer.call<{ value: SettingsSnapshot }>('settings.watch', {})).value
    expect(snapshot.sections.find((s) => s.id === 'storage')).toMatchObject({ title: 'Storage', ui: 'storage', settings: [] })
    expect(snapshot.sections.find((s) => s.id === 'storage')?.data).toBeUndefined()
    await close()
  })

  it("measures media by whose it is, and prunes only archived threads' (by age) and orphaned ones", async () => {
    const { peer, close } = await open()
    const active = await start(peer)
    const archived = await start(peer)
    await peer.call('thread.archive', { thread: archived })
    const paths = storagePaths(home)
    await filesFor(paths.attachments, active)
    await filesFor(paths.attachments, archived, 16)
    await filesFor(paths.attachments, '9999')
    await filesFor(paths.canvas, active)
    await filesFor(paths.canvas, archived)
    await filesFor(paths.canvas, 'gone')

    const usage = await peer.call<StorageUsage>('storage.usage', {})
    expect(usage.database).toMatchObject({ threads: 2, archived: 1, compactable: true })
    expect(usage.database.bytes).toBeGreaterThan(0)
    const sizeOf = async (root: string, id: string) => (await measure(join(root, id))).bytes
    expect(usage.attachments).toMatchObject({
      count: 3, files: 6,
      archived: { count: 1, bytes: await sizeOf(paths.attachments, archived) },
      orphaned: { count: 1, bytes: await sizeOf(paths.attachments, '9999') },
      // Just archived: under 30 days, so only the orphaned one may go.
      prunable: { count: 1, bytes: await sizeOf(paths.attachments, '9999') },
    })
    expect(usage.attachments.bytes).toBe(await sizeOf(paths.attachments, active) + await sizeOf(paths.attachments, archived) + await sizeOf(paths.attachments, '9999'))
    expect(usage.canvas).toMatchObject({ count: 3, files: 6, archived: { count: 1 }, orphaned: { count: 1 } })

    // Past 30 days, nothing archived goes: the orphaned only.
    const kept = await peer.call<{ removed: Record<string, number>; bytes: number; errors: unknown[] }>('storage.pruneMedia', {})
    expect(kept).toEqual({ removed: { attachments: 1, canvas: 1 }, bytes: usage.attachments.orphaned.bytes + usage.canvas.orphaned.bytes, errors: [] })
    expect(existsSync(join(paths.attachments, archived))).toBe(true)
    expect(existsSync(join(paths.attachments, '9999'))).toBe(false)
    expect(existsSync(join(paths.canvas, 'gone'))).toBe(false)

    // Any age: the archived thread's go too, never the active one's.
    const asked = await peer.call<StorageUsage>('storage.usage', { days: 0 })
    expect(asked.attachments.prunable).toEqual(asked.attachments.archived)
    const pruned = await peer.call<{ removed: Record<string, number>; bytes: number; errors: unknown[] }>('storage.pruneMedia', { days: 0 })
    expect(pruned).toEqual({ removed: { attachments: 1, canvas: 1 }, bytes: asked.attachments.prunable.bytes + asked.canvas.prunable.bytes, errors: [] })
    expect(existsSync(join(paths.attachments, archived))).toBe(false)
    expect(existsSync(join(paths.canvas, archived))).toBe(false)
    expect(existsSync(join(paths.attachments, active, 'a.bin'))).toBe(true)
    expect(existsSync(join(paths.canvas, active, 'a.bin'))).toBe(true)
    // The thread itself stays, archived.
    expect((await peer.call<ThreadInfo[]>('thread.list', { archived: true })).map((t) => t.id)).toEqual([archived])
    const after = await peer.call<StorageUsage>('storage.usage', {})
    expect(after.attachments).toMatchObject({ count: 1, archived: { count: 0, bytes: 0 }, orphaned: { count: 0, bytes: 0 } })
    await close()
  })

  it("lists leftover worktrees with what's uncommitted, removes clean ones, a dirty one only by name, never a thread in use's", async () => {
    const { peer, state, close } = await open()
    const repo = join(dir, 'repo')
    await mkdir(repo)
    git(repo, 'init', '-q', '-b', 'main')
    await writeFile(join(repo, 'f.txt'), 'hello\n')
    git(repo, 'add', '.')
    git(repo, 'commit', '-qm', 'first')
    const trees = join(storagePaths(home).worktrees, 'repo')
    const add = async (name: string) => { git(repo, 'worktree', 'add', '-q', '-b', `superego/${name}`, join(trees, name)); return join(trees, name) }
    const inUse = await add('in-use')
    const clean = await add('clean')
    const dirty = await add('dirty')
    const stray = await add('stray')
    await writeFile(join(dirty, 'f.txt'), 'changed\n')
    await writeFile(join(inUse, 'f.txt'), 'changed too\n')

    const active = await start(peer)
    const archivedClean = await start(peer)
    const archivedDirty = await start(peer)
    for (const [id, path] of [[active, inUse], [archivedClean, clean], [archivedDirty, dirty]] as const) {
      await state().set(id, { path, branch: `superego/${path.split('/').at(-1)}`, root: repo })
    }
    await peer.call('thread.archive', { thread: archivedClean })
    await peer.call('thread.archive', { thread: archivedDirty })

    const usage = await peer.call<StorageUsage>('storage.usage', {})
    expect(usage.worktrees.count).toBe(4)
    expect(usage.worktrees.active.count).toBe(1)
    const leftover = Object.fromEntries(usage.worktrees.leftover.map((l) => [l.path, l]))
    expect(Object.keys(leftover).sort()).toEqual([clean, dirty, stray].sort())
    expect(leftover[clean]).toMatchObject({ thread: archivedClean, changes: 0 })
    expect(leftover[dirty]).toMatchObject({ thread: archivedDirty, changes: 1 })
    expect(leftover[stray]!.thread).toBeUndefined()
    expect(leftover[clean]!.bytes).toBe((await measure(clean)).bytes)

    // A thread in use's is refused by name, and never in the sweep.
    const refused = await peer.call<{ removed: number; errors: { path: string; message: string }[] }>('storage.removeWorktrees', { paths: [inUse] })
    expect(refused).toMatchObject({ removed: 0, errors: [{ path: inUse, message: 'It belongs to a thread in use.' }] })

    const bin = join(dir, 'bin')
    await mkdir(bin)
    await writeFile(join(bin, 'ps'), '#!/bin/sh\necho other\n', { mode: 0o755 })
    const inspect = (body: string) => writeFile(join(bin, 'lsof'), `#!/bin/sh\n${body}\n`, { mode: 0o755 })
    vi.stubEnv('PATH', `${bin}:${process.env.PATH}`)
    try {
      await inspect(`echo 'n${clean}'`)
      expect(await peer.call('storage.removeWorktrees', { paths: [clean], dirty: true })).toMatchObject({ removed: 0, errors: [{ message: expect.stringContaining('process') }] })
      await inspect(`echo new > '${clean}/late'; echo n/`)
      expect(await peer.call('storage.removeWorktrees', { paths: [clean] })).toMatchObject({ removed: 0 })
      await rm(join(clean, 'late'))
    } finally { vi.unstubAllEnvs() }

    // Without paths: the clean ones; the dirty one is skipped, said.
    const swept = await peer.call<{ removed: number; bytes: number; skipped: { path: string; changes: number }[]; errors: unknown[] }>('storage.removeWorktrees', {})
    expect(swept).toEqual({ removed: 2, bytes: leftover[clean]!.bytes + leftover[stray]!.bytes, skipped: [{ path: dirty, changes: 1 }], errors: [] })
    expect(existsSync(clean) || existsSync(stray)).toBe(false)
    expect(existsSync(dirty) && existsSync(inUse)).toBe(true)
    // git let go of them, and the archived thread's state says it's removed, at its tip, for unarchiving to make again.
    const listed = git(repo, 'worktree', 'list', '--porcelain')
    expect(listed).not.toContain(clean)
    expect(listed).not.toContain(stray)
    expect(await state().get(archivedClean)).toMatchObject({ path: clean, removed: true, commit: git(repo, 'rev-parse', 'superego/clean') })

    // By name, still not without `dirty`; with it, gone.
    expect(await peer.call('storage.removeWorktrees', { paths: [dirty] })).toMatchObject({ removed: 0, skipped: [{ path: dirty, changes: 1 }] })
    expect(await peer.call('storage.removeWorktrees', { paths: [dirty], dirty: true })).toMatchObject({ removed: 1, errors: [] })
    expect(existsSync(dirty)).toBe(false)
    expect(existsSync(join(inUse, 'f.txt'))).toBe(true)
    expect(git(repo, 'worktree', 'list')).toContain(inUse)
    expect((await peer.call<StorageUsage>('storage.usage', {})).worktrees).toMatchObject({ count: 1, leftover: [] })
    await close()
  })

  it('compacts the database, saying what it gave back', async () => {
    const { peer, close } = await open()
    for (let i = 0; i < 5; i++) await start(peer)
    const compacted = await peer.call<{ before: number; after: number; bytes: number }>('storage.compact', {})
    expect(compacted.before).toBeGreaterThan(0)
    expect(compacted.after).toBeGreaterThan(0)
    expect(compacted.bytes).toBe(Math.max(0, compacted.before - compacted.after))
    // The WAL checkpointed away: what's left is the database file itself (and SQLite's shared memory).
    expect(existsSync(join(home, 'superego.sqlite'))).toBe(true)
    // Still works after.
    await start(peer)
    expect((await peer.call<StorageUsage>('storage.usage', {})).database.threads).toBe(6)
    await close()
  })

  it('compacts in a worker, holding calls made meanwhile and running them after, in order', async () => {
    const file = join(dir, 'db.sqlite')
    const { db, compact } = await openDatabase(file)
    await db.exec('CREATE TABLE t (id INTEGER PRIMARY KEY, body BLOB)')
    await db.transaction(async (tx) => { for (let i = 0; i < 200; i++) await tx.run('INSERT INTO t (body) VALUES (?)', Buffer.alloc(32 * 1024)) })
    await db.run('DELETE FROM t')
    const before = (await measure(file)).bytes + (await measure(`${file}-wal`)).bytes
    const compacting = compact()
    const order: string[] = []
    const writes = [
      db.run('INSERT INTO t (body) VALUES (?)', 'during').then(() => order.push('insert')),
      db.get<{ n: number }>('SELECT count(*) AS n FROM t').then((row) => order.push(`count ${row!.n}`)),
    ]
    await expect(compact()).rejects.toThrow('compacted already')
    await compacting
    await Promise.all(writes)
    expect(order).toEqual(['insert', 'count 1'])
    const after = (await measure(file)).bytes + (await measure(`${file}-wal`)).bytes
    expect(after).toBeLessThan(before / 4)
    await db.close()
  })
})
