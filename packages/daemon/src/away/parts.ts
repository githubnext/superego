// How the away module is divided between those who build it: what the machines' half (`Machines`: owned machines, their
// one link, copies, held messages) gives the threads' half (starts, archives, what's kept for good), and what that gives
// back (`Synthetic`: the threads that are only here). Types alone; each half is written and tested against the other's.
import type { Caller, HeldMessage, MachineEntry, MachineKind, ModelCatalog, ThreadEnded, ThreadId, ThreadInfo } from '@superegotools/protocol'
import type { MachineStands } from './extension.ts'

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
   * wake, another's work). Short, or with an end: never while the user is asked something.
   */
  exclusive<T>(id: string, work: (at: AtMachine) => Promise<T>): Promise<T>
  /** Change its row, inside a `Store.transaction`: whose thread it is, the archive that has it, or that it's gone. */
  change(id: string, patch: { thread?: ThreadId | null; reserved?: string | null } | 'removed'): void
  /** A start's queue is its thread's from now, inside a `Store.transaction`; a send to the start goes there too. */
  moveQueue(start: ThreadId, to: { machine: string; thread: ThreadId }): void
  /** What's held for a thread, oldest first; taken out of the queue, inside a `Store.transaction`, as failed rows of another (`why`). */
  held(at: { machine: string; thread: ThreadId }): HeldMessage[]
  giveBack(from: { machine: string; thread: ThreadId }, to: ThreadId, why: string): void
}

/** A machine while something has it to itself (`Machines.exclusive`). */
export type AtMachine = {
  /** Up and linked: started if it's asleep. Rejects `gone`, or with why it can't be. What's held isn't sent by this. */
  up(): Promise<void>
  look(): Promise<MachineStands>
  /** A call over its link, for `caller` (none: the user's). `undecided` when it was sent and its answer never came. */
  call(method: string, params: unknown, caller?: Caller): Promise<unknown>
  models(): Promise<ModelCatalog>
  /** Every thread there (hidden, snoozed and archived ones too), asked now: any list that can't be read rejects. */
  threads(): Promise<ThreadInfo[]>
  /** Their copies here brought up to date, all of them whole, or it rejects saying which wasn't. */
  copyAll(threads: ThreadInfo[]): Promise<void>
  /** Let its link go, and resolve once it's closed. */
  unlink(): Promise<void>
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
