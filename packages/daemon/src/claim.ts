// One daemon per data folder: a daemon claims its folder before it opens anything in it (settings, its machine id,
// projects, the database), and one that finds it claimed leaves it alone. Two daemons on one folder (the app's and a
// service's, say) would otherwise both write the database, each undoing what the other knows of it.
//
// The claim is an exclusive SQLite lock on `daemon.lock`, held for as long as the daemon lives: an OS lock (fcntl on
// macOS and Linux, LockFileEx on Windows), so taking it is one step only one process can win, and it goes with the
// process, however it ends (a crash, SIGKILL): nothing stale is left to block the next start. SQLite because Node has
// no file lock of its own, and the daemon runs node:sqlite already. Only this module imports node builtins, so a test
// can hold a claim from a bare process.
import { readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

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
export function claimDataDir(dataDir: string, build: string): { claim: Claim } | { owner: Owner | undefined } {
  // A second to get it: two taking it at once each hold a shared lock on the way to the exclusive one, and one must let
  // go for the other to get there (with none, both can fail).
  const db = new DatabaseSync(lockPath(dataDir), { timeout: 1000 })
  try {
    // The journal in memory: no file beside it. The transaction is never ended: its exclusive lock is the claim, until
    // the connection closes.
    db.exec('PRAGMA journal_mode = MEMORY')
    db.exec('BEGIN EXCLUSIVE')
  } catch (error) {
    db.close()
    // SQLITE_BUSY, SQLITE_LOCKED: another process holds it.
    const code = (error as { errcode?: number }).errcode
    if (code === 5 || code === 6) {
      for (const end = Date.now() + 2000; ; Atomics.wait(pause, 0, 0, 50)) {
        const owner = readOwner(dataDir)
        if (owner || Date.now() > end) return { owner }
      }
    }
    throw error
  }
  const temp = `${ownerPath(dataDir)}.${process.pid}.tmp`
  writeFileSync(temp, JSON.stringify({ pid: process.pid, build } satisfies Owner), { mode: 0o600 })
  renameSync(temp, ownerPath(dataDir))
  // Held here as well as by the daemon, so the connection, and with it the lock, outlives whatever drops the claim.
  held.add(db)
  let released = false
  return {
    claim: {
      release() {
        if (released) return
        released = true
        rmSync(ownerPath(dataDir), { force: true })
        db.close()
        held.delete(db)
      },
    },
  }
}

const held = new Set<DatabaseSync>()
const pause = new Int32Array(new SharedArrayBuffer(4))

function readOwner(dataDir: string): Owner | undefined {
  try {
    const owner = JSON.parse(readFileSync(ownerPath(dataDir), 'utf8')) as Partial<Owner>
    if (typeof owner.pid !== 'number') return undefined
    // Left by a daemon that died: whoever holds the claim now hasn't said yet.
    process.kill(owner.pid, 0)
    return { pid: owner.pid, build: String(owner.build ?? '') }
  } catch {
    return undefined
  }
}
