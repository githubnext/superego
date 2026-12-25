// Settings → Remote & Access → Storage: what this machine's data folder holds, and what can go of it safely.
//
// `storage.usage` measures it when asked (never as settings are read: a walk of the worktrees takes seconds): the
// database, the threads' attachments and canvas images, and the worktrees, each split by whose it is: a thread in use
// (never touched), an archived one, or none (orphaned). Then three cleanups, each answering what it removed, what that
// freed and what failed:
// - `storage.pruneMedia`: the attachments and canvas images of threads archived some days ago, and of no thread; their
//   transcripts stay.
// - `storage.removeWorktrees`: worktrees left behind by archived threads (archiving keeps one with uncommitted changes,
//   or one it couldn't remove) and by no thread; one with uncommitted changes only when asked by name. The thread's
//   branch stays, so unarchiving makes it again.
// - `storage.compact`: the database checkpointed and vacuumed.
// One at a time: a second waits for the first.
import { realpath } from 'node:fs/promises'
import { removingCheckout } from './checkout-use.ts'
import { execFile } from 'node:child_process'
import { dirname, join, resolve } from 'node:path'
import { arr, bool, int, obj, opt, RpcError, str, type Json, type Router } from '@superegotools/protocol'
import type { SettingsRegistry } from '@superegotools/settings'
import { defineAction } from './extension.ts'
import type { DaemonContext } from './host.ts'

/**
 * The file system as plain Node has it: in Electron `fs` takes an `.asar` file for a folder, and reads into it rather
 * than measuring or deleting it (a worktree with Electron in its node_modules). `original-fs` is `fs` without that.
 */
const plainFs = ((process.getBuiltinModule('original-fs') ?? process.getBuiltinModule('node:fs')) as typeof import('node:fs')).promises

/** The worktrees extension's state with a thread (see extensions/worktrees): its worktree's path, unless removed. */
export const WORKTREES = 'worktrees'
/** How long a thread is archived before its media may go, by default. */
export const MEDIA_DAYS = 30
const DAY = 24 * 60 * 60 * 1000

/** A thread as storage sees it: whether it's archived (and since when), and its own worktree, if it has one now. */
export type StoredThread = { id: string; archived: boolean; archivedAt?: number; worktree?: string }

export type StorageHost = {
  dataDir: string
  /** The database's file and how to compact it; undefined when the threads aren't kept in a file here (tests' memory). */
  database?: { file: string; compact(): Promise<void> }
  /** Every thread, listed or hidden, in use or archived. */
  threads(): Promise<StoredThread[]>
  activeThreads(): Promise<{ cwd: string }[]>
  /** A thread's worktree removed here: its state says so (at `commit`, its tip), so unarchiving makes it again. */
  forgetWorktree(thread: string, commit: string | undefined): Promise<void>
}

/** Bytes and how many: files, or folders. */
export type Tally = { bytes: number; count: number }
/** A folder of threads' folders (attachments, canvas images): every thread's, and those of archived threads and of none. */
export type MediaUsage = Tally & {
  files: number
  /** Of threads archived (any time ago). */
  archived: Tally
  /** Of no thread here. */
  orphaned: Tally
  /** What `storage.pruneMedia` with these `days` would remove: orphaned, and archived at least `days` ago. */
  prunable: Tally
}
export type LeftoverWorktree = {
  path: string
  bytes: number
  /** The archived thread it's of; unset when no thread has it. */
  thread?: string
  /** How many files have uncommitted changes (0: clean); null when git couldn't say (`error`). */
  changes: number | null
  error?: string
}
export type StorageUsage = {
  dataDir: string
  measuredAt: number
  days: number
  database: { bytes: number; threads: number; archived: number; compactable: boolean }
  attachments: MediaUsage
  canvas: MediaUsage
  worktrees: Tally & { active: Tally; leftover: LeftoverWorktree[] }
}
export type CleanupError = { path: string; message: string }

/** The folders storage looks at, in `dataDir`. */
export const storagePaths = (dataDir: string) => ({
  attachments: join(dataDir, 'attachments'),
  canvas: join(dataDir, 'extensions', 'canvas', 'snapshots'),
  worktrees: join(dataDir, 'worktrees'),
})

/** What a call on a path answers, or `none` when the path isn't there. */
const unlessGone = <T>(none: T) => (error: NodeJS.ErrnoException): T => {
  if (error.code === 'ENOENT') return none
  throw error
}
/** The entries of a folder, by name; none when it isn't there. */
const entriesOf = (dir: string) => plainFs.readdir(dir, { withFileTypes: true }).catch(unlessGone([]))

const sum = (tallies: Tally[]): Tally => tallies.reduce((a, b) => ({ bytes: a.bytes + b.bytes, count: a.count + b.count }), { bytes: 0, count: 0 })

/**
 * What a file or folder takes on disk (as `du` says it: blocks, each file once however many links it has here) and how
 * many files are in it; symbolic links counted, never followed. One that's gone is nothing.
 */
export async function measure(path: string): Promise<{ bytes: number; files: number }> {
  const seen = new Set<string>()
  let bytes = 0
  let files = 0
  const take = (stats: import('node:fs').Stats) => {
    if (stats.nlink > 1) {
      const key = `${stats.dev}:${stats.ino}`
      if (seen.has(key)) return
      seen.add(key)
    }
    bytes += stats.blocks !== undefined ? stats.blocks * 512 : stats.size
  }
  const top = await plainFs.lstat(path).catch(unlessGone(undefined))
  if (!top) return { bytes, files }
  take(top)
  if (!top.isDirectory()) return { bytes, files: 1 }
  // Folders a few at a time: a node_modules has tens of thousands, and opening them all at once runs out of handles.
  const queue = [path]
  const worker = async () => {
    for (let dir = queue.pop(); dir !== undefined; dir = queue.pop()) {
      for (const entry of await entriesOf(dir)) {
        const inner = join(dir, entry.name)
        const stats = await plainFs.lstat(inner).catch(unlessGone(undefined))
        if (!stats) continue
        take(stats)
        if (stats.isDirectory()) queue.push(inner)
        else files++
      }
    }
  }
  // Each worker takes folders as the others find them, until none are left.
  do { await Promise.all(Array.from({ length: Math.min(16, queue.length) }, worker)) } while (queue.length)
  return { bytes, files }
}

/** git in `cwd`: its output, or its own message as the error. */
function git(cwd: string, args: string[]): Promise<string> {
  return new Promise((done, fail) => execFile('git', ['-C', cwd, ...args], { maxBuffer: 16 * 1024 * 1024, env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' } }, (error, out, err) =>
    error ? fail(new Error(String(err).trim() || error.message)) : err.trim() ? fail(new Error(err.trim())) : done(String(out).trim())))
}

/** Delete a file or folder and everything in it, never following a symbolic link; one that's gone already is fine. */
const remove = (path: string) => plainFs.rm(path, { recursive: true, force: true })

type Whose = { kind: 'active' } | { kind: 'archived'; at: number; thread: string } | { kind: 'orphaned' }
const whose = (thread: StoredThread | undefined): Whose =>
  !thread ? { kind: 'orphaned' } : thread.archived ? { kind: 'archived', at: thread.archivedAt ?? 0, thread: thread.id } : { kind: 'active' }

export function registerStorage(router: Router<DaemonContext>, settings: SettingsRegistry, host: StorageHost) {
  const paths = storagePaths(host.dataDir)
  /** One at a time: a usage measured while a cleanup runs would count what's half gone. */
  let queue: Promise<unknown> = Promise.resolve()
  const serially = <T>(work: () => Promise<T>): Promise<T> => {
    const next = queue.then(work, work)
    // Keep the chain going after a failure; the caller receives the rejection from `next`.
    queue = next.catch(() => {})
    return next
  }

  const statusOf = (path: string) => git(path, ['status', '--porcelain', '--untracked-files=normal', '--ignore-submodules=none'])

  /** Each thread by id, and each worktree path by the thread whose it is. */
  async function census() {
    const threads = await host.threads()
    const byId = new Map(threads.map((t) => [t.id, t]))
    const trees = new Map<string, StoredThread>()
    for (const t of threads) if (t.worktree) trees.set(resolve(t.worktree), t)
    return { threads, byId, trees }
  }
  type Census = Awaited<ReturnType<typeof census>>

  /** A folder of threads' folders: each measured, with whose it is. Anything else in it (a stray file) is no thread's. */
  async function mediaIn(dir: string, { byId }: Census) {
    const found: { path: string; whose: Whose; bytes: number; files: number }[] = []
    for (const entry of await entriesOf(dir)) {
      const path = join(dir, entry.name)
      found.push({ path, whose: entry.isDirectory() ? whose(byId.get(entry.name)) : { kind: 'orphaned' }, ...await measure(path) })
    }
    return found
  }
  /** Whether media of `whose` goes, with `days`: no thread's, or a thread's archived at least that long ago. */
  const goes = (whose: Whose, days: number, now: number) =>
    whose.kind === 'orphaned' || (whose.kind === 'archived' && now - whose.at >= days * DAY)

  async function mediaUsage(dir: string, known: Census, days: number, now: number): Promise<MediaUsage> {
    const found = await mediaIn(dir, known)
    const tally = (list: typeof found) => ({ bytes: list.reduce((n, f) => n + f.bytes, 0), count: list.length })
    return {
      ...tally(found), files: found.reduce((n, f) => n + f.files, 0),
      archived: tally(found.filter((f) => f.whose.kind === 'archived')),
      orphaned: tally(found.filter((f) => f.whose.kind === 'orphaned')),
      prunable: tally(found.filter((f) => goes(f.whose, days, now))),
    }
  }

  /**
   * The worktrees in `worktrees/<group>/<name>`: those of threads in use, and those left over (an archived thread's, or
   * no thread's), each with what's uncommitted in it. Those being deleted (`.<name>.removing-…`, the worktrees
   * extension's) count in the total only.
   */
  async function worktrees(known: Census) {
    let total = 0
    const active: Tally[] = []
    const leftover: LeftoverWorktree[] = []
    for (const group of await entriesOf(paths.worktrees)) {
      const at = join(paths.worktrees, group.name)
      if (!group.isDirectory()) { total += (await measure(at)).bytes; continue }
      for (const entry of await entriesOf(at)) {
        const path = join(at, entry.name)
        const { bytes } = await measure(path)
        total += bytes
        if (!entry.isDirectory() || entry.name.startsWith('.')) continue
        const owner = known.trees.get(path)
        if (owner && !owner.archived) { active.push({ bytes, count: 1 }); continue }
        const status = await statusOf(path).then((out) => ({ changes: out ? out.split('\n').length : 0 }), (error: Error) => ({ changes: null, error: error.message }))
        leftover.push({ path, bytes, ...(owner ? { thread: owner.id } : {}), ...status })
      }
    }
    return { bytes: total, count: active.length + leftover.length, active: sum(active), leftover }
  }

  /** The database's files' size together: its own, and its write-ahead log's and shared memory's beside it. */
  async function databaseBytes() {
    const file = host.database?.file
    if (!file) return 0
    const sizes = await Promise.all(['', '-wal', '-shm'].map((end) => measure(`${file}${end}`)))
    return sizes.reduce((n, s) => n + s.bytes, 0)
  }

  async function usage(days: number): Promise<StorageUsage> {
    const now = Date.now()
    const known = await census()
    const [database, attachments, canvas, trees] = await Promise.all([
      databaseBytes(), mediaUsage(paths.attachments, known, days, now), mediaUsage(paths.canvas, known, days, now), worktrees(known),
    ])
    return {
      dataDir: host.dataDir, measuredAt: now, days,
      database: { bytes: database, threads: known.threads.length, archived: known.threads.filter((t) => t.archived).length, compactable: Boolean(host.database) },
      attachments, canvas, worktrees: trees,
    }
  }

  settings.register({
    id: 'storage', title: 'Storage', order: 86, ui: 'storage', settings: [],
    description: "What this machine keeps for its threads, and what can go: archived threads' files and leftover worktrees.",
  })

  router.register(defineAction({
    id: 'storage.usage', title: "Measure what this machine's data takes", expose: ['ui', 'cli'],
    description: "The database, the threads' attachments and canvas images, and their worktrees, by whose they are: threads in use, archived ones, or none. `days`: how long ago a thread was archived for its media to count as prunable (30 unless said).",
    params: obj({ days: opt(int({ minimum: 0 })) }),
    run: ({ days }) => serially(() => usage(days ?? MEDIA_DAYS)),
  }))

  router.register(defineAction({
    id: 'storage.pruneMedia', title: "Remove archived threads' attachments and canvas images", expose: ['ui', 'cli'], consent: true,
    description: "Delete the attachments and canvas images of threads archived at least `days` ago (30 unless said), and of no thread here. Their transcripts stay; threads in use are never touched.",
    params: obj({ days: opt(int({ minimum: 0 })) }),
    run: ({ days = MEDIA_DAYS }) => serially(async () => {
      const now = Date.now()
      const known = await census()
      const removed = { attachments: 0, canvas: 0 }
      let bytes = 0
      const errors: CleanupError[] = []
      for (const kind of ['attachments', 'canvas'] as const) {
        for (const found of await mediaIn(paths[kind], known)) {
          if (!goes(found.whose, days, now)) continue
          try {
            await remove(found.path)
            removed[kind]++
            bytes += found.bytes
          } catch (error) {
            console.error(`Storage: removing ${found.path} failed:`, error)
            errors.push({ path: found.path, message: (error as Error).message })
          }
        }
      }
      return { removed, bytes, errors }
    }),
  }))

  router.register(defineAction({
    id: 'storage.removeWorktrees', title: 'Remove leftover worktrees', expose: ['ui', 'cli'], consent: true,
    description: "Delete worktrees archived threads left behind, and those of no thread: those at `paths`, else every clean one. One with uncommitted changes (or whose changes git can't tell) only with `dirty`. A thread in use keeps its own. Their branches stay, so an archived thread unarchived gets its worktree back at its branch's tip.",
    params: obj({ paths: opt(arr(str())), dirty: opt(bool()) }),
    run: ({ paths: asked, dirty = false }) => serially(async () => {
      const known = await census()
      const { leftover } = await worktrees(known)
      const byPath = new Map(leftover.map((l) => [l.path, l]))
      const errors: CleanupError[] = []
      const skipped: { path: string; changes: number | null }[] = []
      const targets = !asked ? leftover : asked.map((p) => resolve(p)).flatMap((path) => {
        const found = byPath.get(path)
        if (!found) errors.push({ path, message: known.trees.has(path) ? 'It belongs to a thread in use.' : "It isn't a leftover worktree here." })
        return found ?? []
      })
      let removed = 0
      let bytes = 0
      for (const tree of targets) {
        if (tree.changes !== 0 && !dirty) { skipped.push({ path: tree.path, changes: tree.changes }); continue }
        try {
          await removingCheckout(tree.path, host.activeThreads, async () => {
            // Where git keeps its record of it, and what it's at, before it goes: then git lets go of it (prune).
            const common = await git(tree.path, ['rev-parse', '--path-format=absolute', '--git-common-dir']).catch(() => undefined)
            const head = await git(tree.path, ['rev-parse', '-q', '--verify', 'HEAD^{commit}']).catch(() => undefined)
            if (!dirty) {
              if (!common || !head) throw new Error('Could not verify the checkout')
              if (await git(tree.path, ['rev-parse', '--show-toplevel']) !== await realpath(tree.path)) throw new Error('Its checkout changed')
              const status = await statusOf(tree.path)
              if (status) { skipped.push({ path: tree.path, changes: status.split('\n').length }); return }
            }
            await remove(tree.path)
            removed++
            bytes += tree.bytes
            if (common) await git(dirname(tree.path), ['--git-dir', common, 'worktree', 'prune']).catch((error: Error) => {
              console.error(`Storage: git worktree prune for ${tree.path} failed:`, error.message)
              errors.push({ path: tree.path, message: `Removed, but git still lists it: ${error.message}` })
            })
            if (tree.thread) await host.forgetWorktree(tree.thread, head)
          })
        } catch (error) {
          console.error(`Storage: removing the worktree ${tree.path} failed:`, error)
          errors.push({ path: tree.path, message: (error as Error).message })
        }
      }
      return { removed, bytes, skipped, errors }
    }),
  }))

  router.register(defineAction({
    id: 'storage.compact', title: 'Compact the database', expose: ['ui', 'cli'], consent: true,
    description: "Checkpoint and VACUUM this machine's database, giving back the space deleted rows left. Threads wait on it while it runs.",
    params: obj({}),
    run: () => serially(async () => {
      const database = host.database
      if (!database) throw new RpcError('unavailable', "This daemon's threads aren't kept in a database file it can compact")
      const before = await databaseBytes()
      await database.compact()
      const after = await databaseBytes()
      return { before, after, bytes: Math.max(0, before - after) }
    }),
  }))
}

/** A thread's worktree as the worktrees extension keeps it: its path while it's there. */
export function worktreeOf(state: Json | undefined): string | undefined {
  if (!state || typeof state !== 'object' || Array.isArray(state)) return undefined
  const { path, removed } = state as { path?: unknown; removed?: unknown }
  return typeof path === 'string' && !removed ? path : undefined
}
