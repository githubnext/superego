// Threads that aren't at hand: on a machine that sleeps, on one that's gone, or on one still being made. What this
// computer's daemon keeps and says of them, so any window, phone or command line that reaches it sees the same. Four
// things, the design in full in the "Cloud VMs: the contract" document:
//
// - a machine an extension owns: only this daemon knows how to reach it, and links to it; everyone else goes through
//   `relay.call`. It may sleep, and may belong to one thread (`MachineEntry`'s `owner`, `sleep`, `thread`);
// - a copy of its threads kept here (`ThreadCopy`): read while it sleeps, and for good once it's gone;
// - messages written meanwhile, held here until the thread can take them (`HeldMessage`);
// - work an extension does for a thread that the user follows and answers (`Job`): starting it somewhere, archiving it.
//
// And the other way, a process on such a machine asks its own daemon, which asks this one (`MachineQuestion`).
//
// Features (none announced until it's built): `away`, owned machines and all of the first three; `places`, places to
// start and jobs; `start-once`, the `requestId` of `thread.start`, `thread.replace` and `thread.handoff`, and
// `machine.quiesce`; `home-ask`, `home.ask`.
import type { ModelCatalog, NewThread, ThreadId } from './methods.ts'
import type { Json } from './settings.ts'

// ── Machines ──────────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * What sort of machine it is, as its extension says: `icon`, shown in place of a colour and initials while it belongs to
 * one thread (a Phosphor icon's name, `cloud`, as a project's); `detail`, a quiet word on whose it is ("Cubicle");
 * `noun`, what the window calls it in a sentence ("VM": "Waking the VM").
 */
export type MachineKind = { icon: string; detail?: string; noun: string }

/**
 * A machine not up (`MachineEntry.sleep`): `since` when (ms). `pausing`: nothing here links to it any more, but it isn't
 * known to have stopped yet, so it may still cost. `problem`: why it couldn't be stopped, or woken; tried again by itself
 * (stopping), or as the user asks (waking).
 */
export type MachineSleep = { since: number; pausing?: true; problem?: string }

/**
 * What a process on a machine an extension owns asks of the computer whose it is (`home.ask`, `superego ask-home`): a
 * question by its `name` (`<extension>.<what>`: lowercase words, dots and dashes), and what goes with it, small JSON. Its
 * daemon passes it on over that computer's link to it; there the machine's owner answers (`MachineOwner.asked`), told by
 * the link which machine asks, whatever `params` says. The name may be logged. `params` and the answer are nobody's but
 * the two that ask and answer: neither is ever logged or kept.
 */
export type MachineQuestion = { name: string; params?: Json }
export const QUESTION_NAME = /^[a-z][a-z0-9-]*(\.[a-z][a-z0-9-]*)+$/
/** The most a question's name may be long, and what goes with it and its answer may weigh, in bytes of JSON. */
export const QUESTION_LIMITS = { name: 64, params: 4 * 1024, answer: 16 * 1024 } as const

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
 * A message the user wrote to a thread that can't take it yet (asleep, still starting, or behind one it refused), kept
 * here until it's sent, once. `prompt`: a start's first message, which goes with the start itself. `sending`: on its
 * way, so it can't be taken back until it's known whether it arrived. `failed`: the thread refused it, or is gone, and
 * why: those after it wait until it's taken back (`thread.withdraw`, its `submission` being `id`).
 */
export type HeldMessage = { id: string; at: number; text: string; attachments?: { name: string; mimeType: string; bytes: number }[]; prompt?: true; sending?: true; failed?: string }

/** The core value of every thread's held messages, oldest first: `Record<placeKey, HeldMessage[]>`. Watch one with its key as `scope`. */
export const HELD = 'held'

// ── Jobs ──────────────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * Something to pick in a job. `cancel`: the job is given up, the thread as it was (a start: not started, its messages kept).
 * `pick: 'model'`: the window opens its model menu on the job's catalogue (`Job.models`), and answers with what's picked
 * as `value`.
 */
export type JobChoice = { id: string; label: string; detail?: string; style?: 'primary' | 'danger'; cancel?: true; pick?: 'model' }

/**
 * Work done for a thread that the user follows at its transcript's end, kept on this daemon's disk: a thread's `start`
 * at a place, its `archive` with its machine, or what's left of that once it's archived, the machine's `delete`. `running`: `title` what ("Starting a cloud VM"), `detail` the step it's
 * at; `asking`: `title` the question, `detail` and `items` (files) what it's about, `choices` to pick from, over the
 * window as a dialog with `dialog`; `failed`: `title` what didn't work, `detail` why, `choices` what to do. `choices`
 * while it runs are what may be done meanwhile (Cancel), for a menu. `since`: when this try began (ms). `log`: it has
 * output (`job.log`). `kind`: the machine it's for, for its thread's icon. `token`: this asking, or this failure, given
 * back with the answer (`job.answer`): another window's answer to one before it is refused.
 */
export type Job = {
  id: string
  token: string
  what: 'start' | 'archive' | 'delete'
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
