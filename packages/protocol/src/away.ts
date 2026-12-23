// Threads that aren't at hand: on a machine that sleeps, on one that's gone, or on one still being made. What this
// computer's daemon (the one beside `machines.json`) keeps and says of them, so any window, phone or command line that
// reaches it sees the same. Four things, the design in full in the "Cloud VMs: the contract" document:
//
// - a machine an extension owns: it may sleep (`MachineSleep`), and may belong to one thread (`MachineEntry.thread`);
// - a copy of its threads kept here (`ThreadCopy`): read while it sleeps, and for good once it's gone;
// - messages written meanwhile, held here until the thread can take them (`HeldMessage`);
// - work an extension does for a thread that the user follows and answers (`Job`): starting it somewhere, archiving it.
//
// Features (none announced until it's built): `away`, this daemon answers for sleeping machines through `relay.call`,
// holds messages, keeps copies (`thread.where`, `thread.forget`, `machine.wake`, `machine.keep`, the HELD value);
// `places`, `place.list`, `place.describe`, `thread.start`'s `place`, `job.answer`, `job.log` and the JOBS value;
// `start-once`, `thread.start`'s `requestId`.
import type { ModelCatalog, NewThread, ReturnedMessage, ThreadId } from './methods.ts'

// ── Machines ──────────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * What sort of machine it is, as its extension says: `icon`, shown in place of a colour and initials while it belongs to
 * one thread (a Phosphor icon's name, `cloud`, as a project's); `detail`, a quiet word on whose it is ("Cubicle");
 * `noun`, what the window calls it in a sentence ("VM": "Waking the VM").
 */
export type MachineKind = { icon: string; detail?: string; noun: string }

/**
 * A machine asleep, as `machines.json` keeps it: while it's there no process links to the machine, but the daemon beside
 * the file, and it only to settle it or wake it. `settling`: about to sleep, its threads' copies being brought up to
 * date. `waking`: its extension was asked to start it; it's awake (this gone) once it's linked and what was held for it
 * is sent. `failed`: why the last wake didn't work. `said`: what its daemon last offered, for a window to draw its
 * threads by.
 */
export type MachineSleep = {
  state: 'settling' | 'asleep' | 'waking'
  /** Since when it's in `state` (ms). */
  since: number
  failed?: string
  said?: { hostname: string; features: string[]; extensions: { name: string; version?: string; api?: string; title?: string }[] }
}

// ── Threads not at hand ───────────────────────────────────────────────────────────────────────────────────────────

/** Where a thread is, as the window names machines: a link's id (`local`, this daemon's own). */
export type ThreadPlace = { machine: string; thread: ThreadId }
/** Its key in the JOBS and HELD values. */
export const placeKey = ({ machine, thread }: ThreadPlace) => `${machine}/${thread}`

/** A thread being started somewhere (`NewThread.place`): one of this daemon's, by an id of this shape, until it's the real one. */
export const START_ID = 'start.'
export const isStart = (thread: ThreadId) => thread.startsWith(START_ID)
/** A thread whose machine is gone, kept here for good: `kept.<its daemon's id>.<its id there>`, an archived thread of this daemon's. */
export const KEPT_ID = 'kept.'
export const isKept = (thread: ThreadId) => thread.startsWith(KEPT_ID)
export const keptId = (at: { machine: string; thread: ThreadId }) => `${KEPT_ID}${at.machine}.${at.thread}`
/** Where a kept thread was: its machine by its daemon's id, and its id there. */
export function keptAt(thread: ThreadId): { machine: string; thread: ThreadId } | undefined {
  if (!isKept(thread)) return undefined
  const rest = thread.slice(KEPT_ID.length)
  const dot = rest.lastIndexOf('.')
  return dot > 0 && dot < rest.length - 1 ? { machine: rest.slice(0, dot), thread: rest.slice(dot + 1) } : undefined
}
/** Neither has a folder, panes or extensions of its own on this daemon: a window draws its transcript, not its extensions' slots. */
export const isAway = (thread: ThreadId) => isStart(thread) || isKept(thread)

/**
 * What's shown of a thread is a copy kept on this computer: made `at`; `behind`, why it may miss the newest messages.
 * `ended`: its machine is gone and this is all there is of it (it's archived, and can't be unarchived).
 */
export type ThreadCopy = { at: number; behind?: string; ended?: ThreadEnded }

/**
 * How a thread whose machine went with it ended: `title` and `detail`, what its extension did ("fix-offline-earnings is
 * on this computer", "2 commits. The VM is deleted."), drawn as the transcript's last row; `next`, what Continue in new
 * thread starts with on this computer. Without `next`, it offers nothing.
 */
export type ThreadEnded = { title: string; detail?: string; next?: Pick<NewThread, 'cwd' | 'options' | 'profile' | 'model' | 'thinking'> }

/**
 * A message the user wrote to a thread that can't take it yet (asleep, or still starting: its first is the prompt), kept
 * here until it's sent, once. Taken back with `thread.withdraw` (its `submission` is `id`). `failed`: the thread refused
 * it, and why; those after it wait.
 */
export type HeldMessage = { id: string; at: number; text: string; attachments?: { name: string; mimeType: string; bytes: number }[]; failed?: string }

/** The core value of every thread's held messages, oldest first: `Record<placeKey, HeldMessage[]>`. Watch one with its key as `scope`. */
export const HELD = 'held'

// ── Jobs ──────────────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * Something to pick in a job. `cancel`: the job is given up, the thread as it was (a start: nothing's left of it).
 * `pick: 'model'`: the window opens its model menu on the job's catalogue (`Job.models`), and answers with what's picked
 * as `value`.
 */
export type JobChoice = { id: string; label: string; detail?: string; style?: 'primary' | 'danger'; cancel?: true; pick?: 'model' }

/**
 * Work done for a thread that the user follows at its transcript's end, kept on this daemon's disk: a thread's `start`
 * at a place, or its `archive` with its machine. `running`: `title` what ("Starting a cloud VM"), `detail` the step it's
 * at; `asking`: `title` the question, `detail` and `items` (files) what it's about, `choices` to pick from, over the
 * window as a dialog with `dialog`; `failed`: `title` what didn't work, `detail` why, `choices` what to do. `choices`
 * while it runs are what may be done meanwhile (Cancel), for a menu. `since`: when this try began (ms). `log`: it has
 * output (`job.log`). `kind`: the machine it's for, for its thread's icon.
 */
export type Job = {
  id: string
  what: 'start' | 'archive'
  state: 'running' | 'asking' | 'failed'
  title: string
  detail?: string
  items?: string[]
  choices?: JobChoice[]
  dialog?: true
  since: number
  log?: true
  kind?: MachineKind
  models?: ModelCatalog
}

/** The core value of the jobs there are now: `Record<placeKey, Job>`, the thread each is for. */
export const JOBS = 'jobs'

/** What `job.answer` answers: a start cancelled gives what was written back, to write again. */
export type JobAnswered = { returned?: ReturnedMessage[] }

// ── Places ────────────────────────────────────────────────────────────────────────────────────────────────────────

/** A place to start a thread besides the machines there are, as the machine menus list it (`place.list`): "New cloud VM", "Cubicle". */
export type PlaceInfo = { id: string; label: string; kind: MachineKind; unavailable?: string }

/**
 * A place, picked (`place.describe`): `note`, what a thread there starts from ("main as it is on this computer", "3
 * uncommitted files stay here"); the models there'll be, before there's a machine to ask. `from: 'machine'`: as one just
 * like it last reported them; `keys`: worked out from the names of the keys it'll have, so a model may turn out
 * missing (the start then asks). `about`: a line under a provider's name in the menu, by group ("Key from the superego
 * environment").
 */
export type PlaceDescription = { note?: string; models?: { catalog: ModelCatalog; from: 'machine' | 'keys'; about?: Record<string, string> } }

/** What a place is asked about: a folder on this computer (a project's), and the project it's of. */
export type PlaceQuery = { cwd: string; project?: string }
