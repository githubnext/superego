// One daemon per data folder: a daemon claims its folder before it writes or loads anything there (the snapshot of its
// build, settings, its machine id, projects, the database), and one that finds it claimed leaves it alone. Two daemons
// on one folder (the app's and a service's, say) would otherwise both write the database, each undoing what the other
// knows of it.
//
// The claim is an OS lock on `daemon.lock`, held for as long as the daemon lives: taking it is one step only one process
// can win, and it goes with the process however it ends (a crash, SIGKILL), so nothing stale blocks the next start. It's
// an exclusive SQLite transaction, as Node has no file lock of its own and the daemon runs node:sqlite already. Which lock
// that is matters: a POSIX (fcntl) lock, SQLite's usual one, belongs to the process and goes as soon as the process
// closes any descriptor of the file, so the daemon reading `daemon.lock` (an agent's read tool, the editor) would drop
// it without a word. So:
// - macOS: SQLite's unix-flock VFS. flock belongs to the descriptor: another one opened and closed leaves it held.
// - Linux: SQLite there is built without unix-flock, so fcntl, and with it an abstract unix socket named for the folder,
//   bound for the claim's life. A name is one socket's at a time and goes with the process, and nothing the daemon opens
//   by path can touch it. Abstract names are per network namespace, which the fcntl lock isn't: each covers the other.
// - Windows: SQLite's LockFileEx, which belongs to the handle already.
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:net'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { DatabaseSync } from 'node:sqlite'
import type { AppConfig } from '@superegotools/protocol'
import { appEnv, namedPid, pidPath } from './paths.ts'

/** The daemon holding a data folder, as it says of itself (`daemon.owner`). */
export type Owner = { pid: number; build: string }

export type Claim = {
  /** Let the folder go: the successor of a restart takes it as this daemon hands over. */
  release(): void
}

const lockPath = (dataDir: string) => join(dataDir, 'daemon.lock')
const ownerPath = (dataDir: string) => join(dataDir, 'daemon.owner')

/**
 * Claim `dataDir` for this process, a daemon of `build`: the claim, or, when another process holds it, who that is.
 * A daemon says so just after it claims the folder, so one that lost to it by a hair waits a moment to be told (two
 * started at once, say), and leaves it unknown past that. Fails on anything but the folder being claimed.
 */
export async function claimDataDir(dataDir: string, build: string): Promise<{ claim: Claim } | { owner: Owner | undefined }> {
  const socket = process.platform === 'linux' ? await bindName(dataDir) : undefined
  const db = socket === null ? undefined : lockFile(dataDir, socket)
  if (!db) {
    for (const end = Date.now() + 2000; ; await new Promise((resolve) => setTimeout(resolve, 50))) {
      const owner = dataDirOwner(dataDir)
      if (owner || Date.now() > end) return { owner }
    }
  }
  const temp = `${ownerPath(dataDir)}.${process.pid}.tmp`
  writeFileSync(temp, JSON.stringify({ pid: process.pid, build, started: startedAt(process.pid) }), { mode: 0o600 })
  renameSync(temp, ownerPath(dataDir))
  // Held here as well as by the daemon, so the lock outlives whatever drops the claim.
  const hold = { db, socket: socket ?? undefined }
  held.add(hold)
  let released = false
  return {
    claim: {
      release() {
        if (released) return
        released = true
        rmSync(ownerPath(dataDir), { force: true })
        db.close()
        socket?.close()
        held.delete(hold)
      },
    },
  }
}

const held = new Set<{ db: DatabaseSync; socket: Server | undefined }>()

/** The exclusive lock on `daemon.lock`, or undefined when another process holds it (`socket` is let go then). */
function lockFile(dataDir: string, socket: Server | undefined): DatabaseSync | undefined {
  // Loaded here, not with the module: a client asking who holds the folder (`dataDirOwner`) needn't load SQLite.
  const { DatabaseSync } = process.getBuiltinModule('node:sqlite')
  const path = lockPath(dataDir)
  // A second to get it: two taking it at once each hold a shared lock on the way to the exclusive one (fcntl), and one
  // must let go for the other to get there (with none, both can fail).
  let db: DatabaseSync
  try {
    db = new DatabaseSync(process.platform === 'darwin' ? `${pathToFileURL(path).href}?vfs=unix-flock` : path, { timeout: 1000 })
  } catch (error) {
    socket?.close()
    throw error
  }
  try {
    // The journal in memory: no file beside it. The transaction is never ended: its exclusive lock is the claim, until
    // the connection closes.
    db.exec('PRAGMA journal_mode = MEMORY')
    db.exec('BEGIN EXCLUSIVE')
    return db
  } catch (error) {
    db.close()
    socket?.close()
    // SQLITE_BUSY, SQLITE_LOCKED: another process holds it.
    const code = (error as { errcode?: number }).errcode
    if (code === 5 || code === 6) return undefined
    throw error
  }
}

/** Linux: the folder's abstract socket bound by this process, or null when another has it. */
function bindName(dataDir: string): Promise<Server | null> {
  const name = `\0superego-daemon-${createHash('sha256').update(realpathSync(dataDir)).digest('hex').slice(0, 32)}`
  return new Promise((resolve, reject) => {
    const server = createServer((connection) => connection.destroy())
    server.once('error', (error: NodeJS.ErrnoException) => error.code === 'EADDRINUSE' ? resolve(null) : reject(error))
    // Not what keeps the daemon running.
    server.listen(name, () => resolve(server.unref()))
  })
}

/**
 * The daemon holding `dataDir`, by what it said as it claimed it: undefined when no daemon does, or the one that said
 * so is gone. A file left by a daemon that died names a pid the system may have given another process since: the
 * process is only taken for the one that wrote the file when it started at the same moment.
 */
export function dataDirOwner(dataDir: string): Owner | undefined {
  let said: { pid?: unknown; build?: unknown; started?: unknown }
  try { said = JSON.parse(readFileSync(ownerPath(dataDir), 'utf8')) } catch { return undefined }
  if (typeof said.pid !== 'number') return undefined
  const owner = { pid: said.pid, build: String(said.build ?? '') }
  const started = startedAt(owner.pid)
  if (typeof said.started === 'string' && started !== undefined) return started === said.started ? owner : undefined
  // No start time to go by (Windows, or a file from before they were written): whether the pid is alive. EPERM is a
  // process alive, of another user.
  try { process.kill(owner.pid, 0) } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EPERM') return undefined }
  return owner
}

/** When the process `pid` started, as the system says (undefined where it doesn't, or there's no such process). */
function startedAt(pid: number): string | undefined {
  if (process.platform === 'linux') {
    // Field 22, in clock ticks since boot; after the command's name, which may hold spaces and parentheses.
    try {
      const stat = readFileSync(`/proc/${pid}/stat`, 'utf8')
      return stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19]
    } catch { return undefined }
  }
  if (process.platform === 'darwin') {
    const ps = spawnSync('ps', ['-o', 'lstart=', '-p', String(pid)], { encoding: 'utf8', env: { ...process.env, LC_ALL: 'C' }, timeout: 5000 })
    return ps.status === 0 && ps.stdout.trim() || undefined
  }
  return undefined
}

/** How a daemon holding a folder is named: "daemon 1234 (build x)". */
export const ownerName = (owner: Owner) => `daemon ${owner.pid}${owner.build ? ` (build ${owner.build})` : ''}`

/** A claim taken before the daemon's code loaded (see `launchDaemon`), for its `serveDaemon`: from another copy of this module. */
const HELD = Symbol.for('superego.daemon.claim')
type Held = { dataDir: string; claim: Claim }
const slot = globalThis as { [HELD]?: Held }

/** Keep `claim` for the daemon this process loads next: `claimOrLeave` takes it there. */
export function keepClaim(dataDir: string, claim: Claim) {
  slot[HELD] = { dataDir, claim }
}

/**
 * Claim `dataDir` for this daemon of `build`, or leave: the process exits, naming who holds it. A claim kept by the
 * launcher (`keepClaim`) is this daemon's already.
 */
export async function claimOrLeave(app: AppConfig, dataDir: string, build: string): Promise<Claim> {
  const kept = slot[HELD]
  delete slot[HELD]
  if (kept?.dataDir === dataDir) return kept.claim
  kept?.claim.release()
  mkdirSync(dataDir, { recursive: true, mode: 0o700 })
  const claimed = await claimDataDir(dataDir, build)
  if ('claim' in claimed) return claimed.claim
  const { owner } = claimed
  return leaveUnstarted(app, dataDir, `${owner ? ownerName(owner) : 'another daemon'} already runs on ${dataDir}`, owner)
}

/**
 * Exit without starting, saying `why`. A service is told it went well, so it doesn't start this daemon again and again,
 * and so is the client that started it (the pid file names it), which waits on `owner` instead (see spawnDaemon).
 * Someone who ran it by hand, or a script, is told it failed.
 */
export function leaveUnstarted(app: AppConfig, dataDir: string, why: string, owner?: Owner): never {
  const spawned = namedPid(dataDir) === process.pid
  if (owner && spawned) writeFileSync(pidPath(dataDir), String(owner.pid))
  console.error(`${app.id} daemon ${process.pid} not started: ${why}`)
  return process.exit(spawned || appEnv(app)('SERVICE') ? 0 : 1)
}
