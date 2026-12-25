// How the away module is divided between those who build it: what the machines' half (`Machines`: owned machines, their
// one link, copies, held messages) gives the threads' half (starts, archives, what's kept for good), and what that gives
// back (`Synthetic`: the threads that are only here). Types alone; each half is written and tested against the other's.
import type { Attachment, Caller, HeldMessage, Json, MachineEntry, MachineKind, ModelCatalog, ThreadEnded, ThreadId, ThreadInfo, ThreadPlace } from '@superegotools/protocol'

/** The database both write in (`away.sqlite`): what must be true together is written in one `transaction`, synchronous. */
export type Store = {
  transaction<T>(run: () => T): T
  run(sql: string, ...values: (string | number | null | Uint8Array)[]): void
  all<Row extends object>(sql: string, ...values: (string | number | null | Uint8Array)[]): Row[]
}

/** An owned machine, as its row has it. `reserved`: the archive job that has it: nothing's written to it, nor is it kept. */
export type Owned = { id: string; owner: string; label: string; kind: MachineKind; daemon?: string; thread?: ThreadId; reserved?: string }

export type Machines = {
  get(id: string): Owned | undefined
  entry(id: string): MachineEntry | undefined
  /**
   * Do `work` as the one thing under way with this machine: after what's before it, nothing else beside it (a sleep, a
   * wake, another's work). It has an end: never while the user is asked something (a job's `ask` ends it, and its answer
   * takes the machine anew). Asked for inside `work`, by it or by what it calls (an owner's `archive` using
   * `machines.git`), it's part of the same: done at once, not queued behind itself.
   */
  exclusive<T>(id: string, work: (at: AtMachine) => Promise<T>): Promise<T>
  /** Change its row, inside a `Store.transaction`: whose thread it is, the archive that has it, or that it's gone. */
  change(id: string, patch: { thread?: ThreadId | null; reserved?: string | null } | 'removed'): void
  /**
   * Its row's one way step, inside a `Store.transaction`: from here it's being deleted. Nothing links to it or wakes it
   * again, whatever happens, and `AtMachine.erase` is what's left to do, until it's certain; then the row is `removed`.
   */
  deleting(id: string): void
  /**
   * What's held for a start is held for `to` from now, and sent there in order, inside a `Store.transaction`: a thread of
   * a machine's, or of this daemon's own (`local`). `refused`: its first message was, and `why`: it goes before them all
   * as `failed`, to be taken back. A send to the start goes there too, once `thread.where` says so.
   */
  moveQueue(start: ThreadId, to: ThreadPlace, refused?: { id: string; text: string; attachments: Attachment[]; at: number; why: string }): void
  /** What's held for a thread, oldest first; taken out of the queue, inside a `Store.transaction`, as failed rows of another (`why`). */
  held(at: { machine: string; thread: ThreadId }): HeldMessage[]
  giveBack(from: { machine: string; thread: ThreadId }, to: ThreadId, why: string): void
  /** What's held for a thread is gone with it, inside a `Store.transaction`: a start's (`local`), or a kept copy's, forgotten. */
  drop(at: ThreadPlace): void
}

/** A machine while something has it to itself (`Machines.exclusive`). */
export type AtMachine = {
  /** Up and linked: started if it's asleep. Rejects `gone`, or with why it can't be. What's held isn't sent by this. */
  up(): Promise<void>
  /** A call over its link, for `caller` (none: the user's). `undecided` when it was sent and its answer never came. */
  call(method: string, params: unknown, caller?: Caller): Promise<unknown>
  models(): Promise<ModelCatalog>
  /** Every thread there (hidden, snoozed and archived ones too), asked now: any list that can't be read rejects. */
  threads(): Promise<ThreadInfo[]>
  /** Their copies here brought up to date, all of them whole, or it rejects saying which wasn't. */
  copyAll(threads: ThreadInfo[]): Promise<void>
  /** Let its link go, and resolve once it's closed. Left up, it's linked to again once this work is done. */
  unlink(): Promise<void>
  /**
   * It sleeps, and all it takes to put it away is here from as it went to sleep: every thread's copy whole, and what its
   * owner packed, of the very sleep it's in, asked of its owner now. Undefined: it isn't so, or that can't be told, so it's `up` first.
   */
  packed(): Promise<{ pack: Json; threads: ThreadInfo[] } | undefined>
  /**
   * After its owner failed at something: whether there's no such machine any more, asked of `MachineOwner.look`. True, it's
   * off the list by then, its threads kept and what was held for them given back.
   */
  lost(): Promise<boolean>
  /** Let its link go, and have none made, through `up` neither, until `unbar`, or this daemon starts again. */
  bar(): Promise<void>
  unbar(): void
  /**
   * Settle every message on its way there (whether it arrived), and answer those still held for its threads, sent by
   * nobody: nothing is deleted with any. The queue takes no more meanwhile while the machine is `reserved`.
   */
  settle(): Promise<{ thread: ThreadId; messages: HeldMessage[] }[]>
  /** (`deleting` first) Have it stopped, then deleted: resolves once it's certain it's gone, else rejects with why not yet. */
  erase(): Promise<void>
}

/** Copies, once made: kept for good as threads of this daemon's (`keptId`), inside a `Store.transaction`. */
export type Copies = { keep(machine: string, ended: (thread: ThreadId) => ThreadEnded): void; forget(thread: ThreadId): void }

/** Threads only here (`isStart`, `isKept`): listed with this daemon's own, and answered for by whoever has them. */
export type Synthetic = {
  list(options: { archived: boolean }): ThreadInfo[]
  onChange(listener: () => void): () => void
  /** A method on one of them; undefined: it isn't theirs to answer (refused as `not_found`). */
  answer(thread: ThreadId, method: string, params: Record<string, unknown>, caller: Caller): Promise<unknown> | undefined
}
