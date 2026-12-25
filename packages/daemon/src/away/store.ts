// What this daemon keeps of threads that aren't at hand (`away.sqlite` in its data folder, its owner's alone to read): the
// machines extensions own, the copies of their threads, and what's held for them; and the threads' half's own (starts,
// jobs, deletions), which adds its tables with `run`. One database, so what must be true together is one transaction.
// The daemon is one process per data folder (claim.ts), and everything here is synchronous: a transaction is never
// interleaved with another.
import { chmodSync } from 'node:fs'
import { join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { RpcError } from '@superegotools/protocol'
import type { Store } from './parts.ts'

/**
 * `machines`: `state`, where its worker is with it (machines.ts); `wanted`, a wake was asked for and isn't done; `problem`,
 * why it couldn't be woken, `stopping`, why it couldn't be stopped; `claiming`, its line of `machines.json` isn't known
 * to be gone yet, so nothing is done with it; `resting`, its Superego was put to rest (`machine.quiesce`) and not back; `stopped`, when
 * it was last stopped from here, `revived`, how many times in a row it was found running soon after that; `facts`, who it was and what it offered
 * as it was last connected; `catalog` and `projects`, its models and projects then; `packed`, what its owner packed
 * as it went to sleep, of that sleep alone: gone in the write that ends it.
 * `copies`: a thread as last copied, `info` its ThreadInfo, `view` what of its transcript view isn't entries; `pull` the
 * number of the copying that wrote it, `seen` the entry the user saw it up to here, which its machine isn't told yet. Kept for good (`keptId`), its `machine` is '' and it says how it `ended`.
 * `moved`: the machines gone, by their link's id, to the daemon's that names what's kept of them.
 * `held`: messages waiting, in the order of `seq`, as they'd be sent (`params`); `taken`, when one was taken back:
 * kept until whoever took it has it safely. `sent`: what those that went are known by
 * where they went, for a while. `followed`: the thread that took a thread's place (`/clear`, a handoff), for what's held for it.
 */
const SCHEMA = `
CREATE TABLE IF NOT EXISTS machines (
  id TEXT PRIMARY KEY, owner TEXT NOT NULL, label TEXT NOT NULL, kind TEXT NOT NULL, target TEXT NOT NULL, command TEXT, via TEXT,
  colour INTEGER, daemon TEXT, thread TEXT, reserved TEXT, state TEXT NOT NULL, since INTEGER NOT NULL, wanted INTEGER NOT NULL DEFAULT 0,
  problem TEXT, stopping TEXT, claiming INTEGER NOT NULL DEFAULT 0, resting INTEGER NOT NULL DEFAULT 0,
  stopped INTEGER, revived INTEGER NOT NULL DEFAULT 0, facts TEXT, catalog TEXT, projects TEXT, packed TEXT
) STRICT;
CREATE TABLE IF NOT EXISTS copies (
  machine TEXT NOT NULL, thread TEXT NOT NULL, info TEXT NOT NULL, view TEXT NOT NULL, pull INTEGER NOT NULL, at INTEGER NOT NULL,
  behind TEXT, ended TEXT, seen INTEGER, PRIMARY KEY (machine, thread)
) STRICT;
CREATE TABLE IF NOT EXISTS entries (machine TEXT NOT NULL, thread TEXT NOT NULL, id INTEGER NOT NULL, json TEXT NOT NULL, PRIMARY KEY (machine, thread, id)) STRICT, WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS images (
  machine TEXT NOT NULL, thread TEXT NOT NULL, entry INTEGER NOT NULL, message INTEGER NOT NULL, block INTEGER NOT NULL,
  mime TEXT NOT NULL, width INTEGER, height INTEGER, data BLOB NOT NULL, PRIMARY KEY (machine, thread, entry, message, block)
) STRICT;
CREATE TABLE IF NOT EXISTS moved (machine TEXT PRIMARY KEY, daemon TEXT NOT NULL) STRICT;
CREATE TABLE IF NOT EXISTS held (
  seq INTEGER PRIMARY KEY AUTOINCREMENT, machine TEXT NOT NULL, thread TEXT NOT NULL, id TEXT NOT NULL, at INTEGER NOT NULL,
  params TEXT NOT NULL, sending INTEGER NOT NULL DEFAULT 0, failed TEXT, taken INTEGER, UNIQUE (machine, thread, id)
) STRICT;
CREATE TABLE IF NOT EXISTS sent (machine TEXT NOT NULL, thread TEXT NOT NULL, id TEXT NOT NULL, submission TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (machine, thread, id)) STRICT;
CREATE TABLE IF NOT EXISTS followed (machine TEXT NOT NULL, thread TEXT NOT NULL, by_thread TEXT NOT NULL, PRIMARY KEY (machine, thread)) STRICT;
`
/** Columns a table got after it was first made: added to one made before. */
const ADDED: [table: string, column: string, type: string][] = [
  ['machines', 'claiming', 'INTEGER NOT NULL DEFAULT 0'], ['machines', 'resting', 'INTEGER NOT NULL DEFAULT 0'], ['machines', 'stopped', 'INTEGER'], ['machines', 'revived', 'INTEGER NOT NULL DEFAULT 0'], ['machines', 'packed', 'TEXT'],
  ['copies', 'seen', 'INTEGER'], ['held', 'taken', 'INTEGER'],
]

export function openStore(dataDir: string): Store & { close(): void } {
  const { DatabaseSync: Database } = process.getBuiltinModule('node:sqlite')
  const file = join(dataDir, 'away.sqlite')
  const db: DatabaseSync = new Database(file, { timeout: 5_000 })
  // Conversations are in it: its owner's alone, before anything is written.
  if (process.platform !== 'win32') chmodSync(file, 0o600)
  // FULL: what's written before the provider is asked for something is there after a power cut, too.
  db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL;')
  db.exec(SCHEMA)
  for (const [table, column, type] of ADDED) {
    if (!db.prepare('SELECT 1 FROM pragma_table_info(?) WHERE name = ?').get(table, column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`)
  }
  const statements = new Map<string, ReturnType<DatabaseSync['prepare']>>()
  let closed = false
  const prepared = (sql: string) => {
    // Asked by what outlived the daemon's teardown (an extension's timer, a connection still going).
    if (closed) throw new RpcError('closed', 'The daemon is stopping')
    let statement = statements.get(sql)
    if (!statement) statements.set(sql, statement = db.prepare(sql))
    return statement
  }
  let inside = false
  return {
    transaction(run) {
      // One inside another is part of it.
      if (inside) return run()
      db.exec('BEGIN IMMEDIATE')
      inside = true
      try {
        const result = run()
        if (result instanceof Promise) throw new Error('A transaction is synchronous')
        db.exec('COMMIT')
        return result
      } catch (error) {
        // Rolled back already, where the failure did that itself (a full disk).
        if (db.isTransaction) db.exec('ROLLBACK')
        throw error
      } finally {
        inside = false
      }
    },
    run(sql, ...values) { prepared(sql).run(...values) },
    all: <Row extends object>(sql: string, ...values: (string | number | null | Uint8Array)[]) => prepared(sql).all(...values) as Row[],
    close() { closed = true; db.close() },
  }
}
