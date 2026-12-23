// Messages held for threads that can't take them yet: one queue a thread, in the store, in the order they were written.
// Every message the user sends to a thread on an owned machine is a row here first, up or not, so whatever becomes of
// the machine, this daemon or the link meanwhile, it's sent, once (its row's id is the message's `requestId` there),
// and nothing overtakes it. A thread that's a start (`local`, `start.<…>`) holds until it's the real one.
//
// A row is claimed before it's sent (`sending`), and gone in the transaction that writes what became of it. One whose
// answer never came stays claimed, and is asked about first, with the same id. One refused (`failed`) holds those
// behind it until it's taken back. Taking back is a read (`taken`: no longer held, nor ever sent), answered the same each time
// it's asked, until who took it says it's safe there: an answer lost on the way loses no message, nor its files.
import { randomUUID } from 'node:crypto'
import { isAway, isStart, placeKey, RpcError, type Attachment, type Exposure, type HeldMessage, type ReturnedMessage, type ThreadId, type ThreadPlace } from '@superegotools/protocol'
import type { Store } from './parts.ts'

/** A message as it was asked to be sent (`thread.send`'s params but its thread and id), and as whom. */
export type Sent = { text: string; attachments?: Attachment[]; whenBusy?: string; view?: unknown; exposure?: Exposure }
type Row = { seq: number; machine: string; thread: string; id: string; at: number; params: string; sending: number; failed: string | null; taken: number | null }
/** What became of an attempt: taken in there under `submission`; refused; or not known, or not sent, yet. */
type Outcome = { submission: string } | { refused: unknown } | 'later'

/** How long a withdrawal waits for one on its way to be known of. */
const ON_ITS_WAY = 5_000
/** How long what became of a message is remembered: for one taken back, or sent again, after it went. */
const REMEMBERED = 7 * 24 * 60 * 60_000
/** How long one taken back is kept for whoever took it, who never said it's safe. */
const TAKEN = 30 * 24 * 60 * 60_000
/** Before a machine that's up but wouldn't take a message now (its Superego restarting) is asked again. */
const AGAIN = 1_000
/** Errors that say nothing of the message: it's sent again once its machine can take it. */
const LATER = new Set(['undecided', 'disconnected', 'asleep', 'restarting', 'closed', 'unowned'])

/** Whether two are the same message: its words and files. How it's to be sent, and what showed beside it, may have changed since. */
const same = (a: Sent, b: Sent) => a.text === b.text && JSON.stringify((a.attachments ?? []).map(({ name, data }) => [name, data])) === JSON.stringify((b.attachments ?? []).map(({ name, data }) => [name, data]))
const reason = (error: unknown) => error instanceof Error ? error.message : String(error)
const bytesOf = (data: string) => Math.floor(data.length * 3 / 4) - (data.endsWith('==') ? 2 : data.endsWith('=') ? 1 : 0)
const messageOf = (row: Row): HeldMessage => {
  const { text, attachments } = JSON.parse(row.params) as Sent
  return {
    id: row.id, at: row.at, text,
    ...(attachments?.length ? { attachments: attachments.map(({ name, mimeType, data }) => ({ name, mimeType, bytes: bytesOf(data) })) } : {}),
    ...(row.sending ? { sending: true as const } : {}), ...(row.failed ? { failed: row.failed } : {}),
  }
}

export type Queue = ReturnType<typeof createQueue>

export function createQueue({ store, onItsWay = ON_ITS_WAY }: { store: Store; onItsWay?: number }) {
  /** How messages leave: `ready`, whether a machine takes any now (`local`: this daemon); set by whoever has the machines. */
  let door: { ready(machine: string): boolean; send(at: ThreadPlace, id: string, message: Sent): Promise<{ submission: string }> } | undefined
  const listeners = new Set<() => void>()
  let telling = false
  const changed = () => {
    if (telling) return
    telling = true
    queueMicrotask(() => { telling = false; for (const listener of listeners) listener() })
  }
  let closed = false
  /** The attempts under way, by row. */
  const flights = new Map<number, Promise<Outcome>>()
  /** Rows whose sender waits for the answer: passed on as if there were no queue, so not shown as held. */
  const direct = new Set<number>()
  /** The threads being sent to, one message at a time. */
  const sending = new Set<string>()

  const rowsOf = ({ machine, thread }: ThreadPlace) => store.all<Row>('SELECT * FROM held WHERE machine = ? AND thread = ? AND taken IS NULL ORDER BY seq', machine, thread)
  const head = (at: ThreadPlace) => store.all<Row>('SELECT * FROM held WHERE machine = ? AND thread = ? AND taken IS NULL ORDER BY seq LIMIT 1', at.machine, at.thread)[0]
  const byId = (at: ThreadPlace, id: string) => store.all<Row>('SELECT * FROM held WHERE machine = ? AND thread = ? AND id = ?', at.machine, at.thread, id)[0]
  const sentAs = (at: ThreadPlace, id: string) => store.all<{ submission: string }>('SELECT submission FROM sent WHERE machine = ? AND thread = ? AND id = ?', at.machine, at.thread, id)[0]?.submission
  const threadsOf = (machine: string) => store.all<{ thread: string }>('SELECT DISTINCT thread FROM held WHERE machine = ? AND taken IS NULL', machine).map(({ thread }) => thread)

  /** The thread that has a thread's place now: itself, unless it was replaced. */
  const lastOf = ({ machine, thread }: ThreadPlace): ThreadId => {
    const next = store.all<{ by_thread: string }>('SELECT by_thread FROM followed WHERE machine = ? AND thread = ?', machine, thread)[0]?.by_thread
    return next === undefined ? thread : lastOf({ machine, thread: next })
  }

  /** Send a row, or join the attempt under way. */
  function fly(row: Row): Promise<Outcome> {
    const under = flights.get(row.seq)
    if (under) return under
    const flight = (async (): Promise<Outcome> => {
      const at = { machine: row.machine, thread: row.thread }
      store.run('UPDATE held SET sending = 1 WHERE seq = ?', row.seq)
      changed()
      try {
        const { submission } = await door!.send(at, row.id, JSON.parse(row.params) as Sent)
        if (closed) return 'later'
        store.transaction(() => {
          store.run('DELETE FROM held WHERE seq = ?', row.seq)
          store.run('INSERT OR REPLACE INTO sent (machine, thread, id, submission, at) VALUES (?, ?, ?, ?, ?)', at.machine, at.thread, row.id, submission, Date.now())
          store.run('DELETE FROM sent WHERE at < ?', Date.now() - REMEMBERED)
        })
        return { submission }
      } catch (error) {
        if (closed) return 'later'
        const kind = error instanceof RpcError ? error.kind : 'error'
        if (LATER.has(kind)) {
          // Never left (and none before it did): it may be taken back.
          if (kind !== 'undecided' && !row.sending) store.run('UPDATE held SET sending = 0 WHERE seq = ?', row.seq)
          return 'later'
        }
        // Its sender is told, and has it still. Not with another written behind it by now: that one isn't to go before it, so
        // it's held after all, refused, at their head.
        if (direct.has(row.seq) && rowsOf(at).length === 1) store.run('DELETE FROM held WHERE seq = ?', row.seq)
        else {
          console.error(`A message held for thread ${at.thread} was refused:`, error)
          // Refused by a thread another has taken the place of: it's that one's to show, and the user's to take back there.
          store.run('UPDATE held SET sending = 0, failed = ?, thread = ? WHERE seq = ?', reason(error), lastOf(at), row.seq)
          if (direct.has(row.seq)) return 'later'
        }
        return { refused: error }
      } finally {
        flights.delete(row.seq)
        direct.delete(row.seq)
        if (!closed) changed()
      }
    })()
    flights.set(row.seq, flight)
    return flight
  }

  const takes = ({ machine, thread }: ThreadPlace) => !closed && door !== undefined && !(machine === 'local' && isAway(thread)) && door.ready(machine)

  /** Send what's held for a thread, one after another, until there's none, one is refused, or its machine takes no more. */
  async function pumpThread(at: ThreadPlace): Promise<void> {
    const key = placeKey(at)
    if (sending.has(key)) return
    sending.add(key)
    try {
      for (let row = head(at); row && !row.failed && takes(at); row = head(at)) {
        if (await fly(row) !== 'later') continue
        // Its machine is up all the same: in a moment. Else as it's back (`pump`).
        if (!closed && takes(at)) setTimeout(() => { if (!closed) void pumpThread(at) }, AGAIN).unref?.()
        return
      }
    } finally { sending.delete(key) }
  }
  /** Send what's held for a machine's threads, each on its own: resolves once each has been, as far as it goes now. */
  const pump = async (machine: string): Promise<void> => { if (!closed) await Promise.all(threadsOf(machine).map((thread) => pumpThread({ machine, thread }))) }

  const insert = (at: ThreadPlace, id: string, message: Sent, { seq, when = Date.now(), failed }: { seq?: number; when?: number; failed?: string } = {}) => {
    store.run('INSERT INTO held (seq, machine, thread, id, at, params, failed) VALUES (?, ?, ?, ?, ?, ?, ?)', seq ?? null, at.machine, at.thread, id, when, JSON.stringify(message), failed ?? null)
    changed()
  }

  return {
    /** What messages leave by. */
    open(by: NonNullable<typeof door>) { door = by },
    onChange(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener) } },
    pump,
    /**
     * Take in a message of the user's: sent at once and answered as its thread answers, when nothing is held before it
     * and its machine takes it; else held, its own id for an answer. The same `id` again is the same message.
     */
    async admit(at: ThreadPlace, id: string = randomUUID(), message: Sent): Promise<{ submission: string }> {
      if (typeof message.text !== 'string' || (message.attachments !== undefined && !(Array.isArray(message.attachments) && message.attachments.every((file) => typeof file?.name === 'string' && typeof file.data === 'string')))) throw new RpcError('invalid_params', 'A message is its text, and files by name with their data')
      if (!message.text.trim() && !message.attachments?.length) throw new RpcError('invalid', 'Nothing to send')
      const was = sentAs(at, id)
      if (was !== undefined) return { submission: was }
      const before = byId(at, id)
      if (before) {
        if (!same(JSON.parse(before.params) as Sent, message)) throw new RpcError('conflict', `Message ${id} was another one`)
        // One taken back, sent after all: as one just written.
        if (before.taken !== null) store.run('UPDATE held SET taken = NULL, failed = NULL, seq = (SELECT max(seq) FROM held) + 1 WHERE seq = ?', before.seq)
        // One refused, sent again as it was: tried again.
        else if (before.failed) store.run('UPDATE held SET failed = NULL WHERE seq = ?', before.seq)
        if (before.taken !== null || before.failed) { changed(); void pumpThread(at) }
        return { submission: id }
      }
      const waits = takes(at) && !head(at)
      insert(at, id, message)
      if (!waits) { void pumpThread(at); return { submission: id } }
      const row = byId(at, id)!
      direct.add(row.seq)
      const flight = fly(row)
      void pumpThread(at)
      const outcome = await flight
      if (outcome === 'later') return { submission: id }
      if ('refused' in outcome) throw outcome.refused
      return outcome
    },
    /**
     * Take back a message held for a thread, waiting or refused: given back whole, as often as it's asked, until `done`
     * says it's safe with who took it. One on its way is waited for a moment. `sent`: it went, and is known there by that;
     * undefined: it isn't, nor was, one of these (or it's done with).
     */
    async withdraw(at: ThreadPlace, id: string, done = false): Promise<{ status: 'withdrawn'; returned: ReturnedMessage } | { sent: string } | undefined> {
      let row = byId(at, id)
      if (done) {
        if (row?.taken != null) store.run('DELETE FROM held WHERE seq = ?', row.seq)
        return undefined
      }
      const flight = row && flights.get(row.seq)
      if (flight) {
        let timer: ReturnType<typeof setTimeout> | undefined
        await Promise.race([flight, new Promise((resolve) => { timer = setTimeout(resolve, onItsWay) })]).finally(() => clearTimeout(timer))
        row = byId(at, id)
      }
      if (!row) { const sent = sentAs(at, id); return sent === undefined ? undefined : { sent } }
      if (row.sending) throw new RpcError('undecided', "It's on its way: whether it arrived isn't known yet", { hint: 'It can be stopped in its thread once it has.' })
      const { text, attachments = [] } = JSON.parse(row.params) as Sent
      if (row.taken === null) {
        store.run('UPDATE held SET taken = ? WHERE seq = ?', Date.now(), row.seq)
        store.run('DELETE FROM held WHERE taken < ?', Date.now() - TAKEN)
        changed()
        void pumpThread(at)
      }
      return { status: 'withdrawn', returned: { content: text, attachments } }
    },
    held: (at: ThreadPlace): HeldMessage[] => rowsOf(at).map(messageOf),
    /** The threads of a machine something is held for. */
    threads: threadsOf,
    /** Those too that only something taken back is still kept for. */
    kept: (machine: string) => store.all<{ thread: string }>('SELECT DISTINCT thread FROM held WHERE machine = ?', machine).map(({ thread }) => thread),
    /** Whether a machine is wanted up for its messages: one that may go. `sending`: only for one whose answer never came. */
    wants(machine: string, { sending: only = false }: { sending?: boolean } = {}): boolean {
      return threadsOf(machine).some((thread) => { const row = head({ machine, thread }); return row !== undefined && !row.failed && (!only || Boolean(row.sending)) })
    },
    /** Everything held, by thread, but what's passed straight on. */
    all(): Record<string, HeldMessage[]> {
      const by: Record<string, HeldMessage[]> = {}
      for (const row of store.all<Row>('SELECT * FROM held WHERE taken IS NULL ORDER BY seq')) if (!direct.has(row.seq)) (by[placeKey(row)] ??= []).push(messageOf(row))
      return by
    },
    /**
     * What's on its way to a machine's threads, known of: its machine is up, and takes no more meanwhile. Rejects with why
     * one can't be. The rest stays as it is.
     */
    async settle(machine: string): Promise<void> {
      for (const thread of threadsOf(machine)) {
        const row = head({ machine, thread })
        if (row?.sending && await fly(row) === 'later') throw new RpcError('undecided', "Whether a message on its way arrived couldn't be found out")
      }
    },
    moveQueue(start: ThreadId, to: ThreadPlace, refused?: { id: string; text: string; attachments: Attachment[]; at: number; why: string }): void {
      if (!isStart(start)) throw new Error(`${start} isn't a start`)
      store.run("UPDATE held SET machine = ?, thread = ? WHERE machine = 'local' AND thread = ?", to.machine, to.thread, start)
      if (refused) {
        const first = store.all<{ seq: number | null }>('SELECT min(seq) AS seq FROM held')[0]?.seq ?? 1
        insert(to, refused.id, { text: refused.text, ...(refused.attachments.length ? { attachments: refused.attachments } : {}) }, { seq: first - 1, when: refused.at, failed: refused.why })
      }
      changed()
      // Once the transaction it's in is over.
      setImmediate(() => { if (!closed) void pumpThread(to) })
    },
    /**
     * Another thread took a thread's place: what's held for it, refused or waiting, is held for that one. One on its way
     * stays until it's known whether it arrived.
     */
    follow({ machine, thread }: ThreadPlace, next: ThreadId): void {
      if (thread === next) return
      store.transaction(() => {
        store.run('INSERT OR REPLACE INTO followed (machine, thread, by_thread) VALUES (?, ?, ?)', machine, thread, next)
        store.run('UPDATE held SET thread = ? WHERE machine = ? AND thread = ? AND sending = 0', next, machine, thread)
      })
      changed()
      void pumpThread({ machine, thread: next })
    },
    giveBack(from: ThreadPlace, to: ThreadId, why: string): void {
      store.run("UPDATE held SET machine = 'local', thread = ?, sending = 0, failed = CASE WHEN taken IS NULL THEN ? ELSE failed END WHERE machine = ? AND thread = ?", to, why, from.machine, from.thread)
      changed()
    },
    drop({ machine, thread }: ThreadPlace): void {
      store.run('DELETE FROM held WHERE machine = ? AND thread = ?', machine, thread)
      changed()
    },
    /** A machine gone from here: nothing goes to it, nor is asked of what went. */
    dropAll(machine: string): void {
      for (const table of ['held', 'sent', 'followed']) store.run(`DELETE FROM ${table} WHERE machine = ?`, machine)
      changed()
    },
    close() { closed = true },
  }
}
