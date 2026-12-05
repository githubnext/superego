// The threads' database: SQLite in a file of the data folder, opened for pi-durable's storage, and compacted
// (`storage.compact`) without stopping the daemon.
//
// VACUUM rewrites the whole file: half a minute for a couple of GB. On the daemon's own connection, which node:sqlite
// runs on the main thread, nothing else would run meanwhile and clients would hang up on a daemon that stopped answering.
// So it runs in a worker on a connection of its own, while the daemon's waits: every call on it held at a gate (in order)
// from just before until it's done, so nothing here asks for the lock VACUUM holds. The rest of the daemon goes on.
import { Worker } from 'node:worker_threads'
import type { SqliteDatabase, SqliteExecutor, SqliteValue } from '@earendil-works/pi-durable/storage/sqlite'
import { openNodeSqliteDatabase } from '@earendil-works/pi-durable/storage/sqlite/node'

/** What runs in the worker: checkpoint, VACUUM, checkpoint again (VACUUM writes through the WAL), then close. */
const COMPACT = `
const { workerData } = require('node:worker_threads')
const { DatabaseSync } = require('node:sqlite')
const db = new DatabaseSync(workerData.file, { timeout: 30000 })
try { db.exec('PRAGMA wal_checkpoint(TRUNCATE); VACUUM; PRAGMA wal_checkpoint(TRUNCATE);') } finally { db.close() }
`

export type Database = {
  /** For pi-durable's SqliteStorage: the connection, its calls held while it's compacted. */
  db: SqliteDatabase
  /** Checkpoint and VACUUM the file, in a worker; calls on `db` meanwhile wait, and go on after, in order. */
  compact(): Promise<void>
}

export async function openDatabase(file: string): Promise<Database> {
  const inner = await openNodeSqliteDatabase(file)
  /** While compacting: settles once it's done, and calls wait for it. */
  let held: Promise<void> | undefined
  const gated = <T>(call: () => Promise<T>): Promise<T> => held ? held.then(call) : call()
  const db: SqliteDatabase = {
    exec: (sql) => gated(() => inner.exec(sql)),
    run: (sql, ...params: SqliteValue[]) => gated(() => inner.run(sql, ...params)),
    runCounted: (sql, ...params: SqliteValue[]) => gated(() => inner.runCounted(sql, ...params)),
    get: <T extends object>(sql: string, ...params: SqliteValue[]) => gated(() => inner.get<T>(sql, ...params)),
    all: <T extends object>(sql: string, ...params: SqliteValue[]) => gated(() => inner.all<T>(sql, ...params)),
    transaction: <T>(callback: (transaction: SqliteExecutor) => Promise<T>) => gated(() => inner.transaction(callback)),
    close: () => gated(() => inner.close()),
  }
  return {
    db,
    async compact() {
      if (held) throw new Error('The database is being compacted already')
      let release!: () => void
      held = new Promise<void>((done) => { release = done })
      try {
        // Asked of the connection after everything before the gate, so done once that is: it holds no lock now.
        await inner.get('SELECT 1')
        await new Promise<void>((done, fail) => {
          const worker = new Worker(COMPACT, { eval: true, workerData: { file } })
          worker.once('error', fail)
          worker.once('exit', (code) => code === 0 ? done() : fail(new Error(`Compacting the database stopped (exit ${code})`)))
        })
      } finally {
        // The calls held go on, in the order they came.
        held = undefined
        release()
      }
    },
  }
}
