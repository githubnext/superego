// What an extension that makes machines gives and is given (API ^5.96): a place to start a thread (`superego.place`),
// the machines it owns (`superego.machines.own`), and the job each has the user follow and answer (`JobHandle`).
import type { JobChoice, MachineKind, PlaceDescription, PlaceQuery, ThreadEnded, ThreadInfo } from '@superegotools/protocol'

export type { JobChoice, MachineKind, PlaceDescription, PlaceQuery, ThreadCopy, ThreadEnded } from '@superegotools/protocol'

/**
 * (API ^5.96) A question of a job's: `title` asks it, `detail` and `items` (files) say what it's about, `choices` answer
 * it. `dialog`: asked over the window. `failed`: it's what's left to do after something didn't work, drawn as a failure
 * ("Not archived: …"). `id` names it for as long as the job lasts: name in it what the answer holds for (the files), so
 * another set is asked about again.
 */
export type JobQuestion = { id: string; title: string; detail?: string; items?: string[]; choices: Omit<JobChoice, 'pick'>[]; dialog?: true; failed?: true }

/**
 * (API ^5.96) A job as its handler has it (`PlaceSpec.prepare`, `MachineOwner.archive`): what it says shows in its
 * thread. Kept on disk: a handler cut short by the daemon stopping, or by this extension reloading, is run again from its top
 * with the same `id`, as is one the user tries again, so it takes up what's done already.
 */
export type JobHandle = {
  readonly id: string
  /** Aborted when the user gives it up, and at teardown. What the handler does after is ignored. */
  readonly signal: AbortSignal
  /** What it's doing now, in a few words: "Running .agents/setup". */
  step(text: string): void
  /** Add to its output (Show log): never a secret. The newest 2 MB are kept, until the job is over. */
  log(text: string): void
  /**
   * Ask the user, and wait, however long: the id of the choice picked. One asked before in this job, by its `id`,
   * answers at once as it was answered. A `cancel` choice never answers: `signal` aborts.
   */
  ask(question: JobQuestion): Promise<string>
}

/** (API ^5.96) A thread to be started at a place: `id`, the same each time it's tried; what it's called; the folder on this computer it starts from. */
export type PlaceStart = PlaceQuery & { id: string; title: string }

/** (API ^5.96) What a place offers in a folder (`PlaceSpec.offer`): itself, or why it can't now (listed, not to be picked). */
export type PlaceOffer = true | { unavailable: string }

/**
 * (API ^5.96) A place to start a thread, besides the machines there are (`superego.place`). The user picks it where a
 * thread starts; the thread is there at once, and becomes the real one on the machine `prepare` makes ready. An agent or
 * an extension can't start one.
 */
export type PlaceSpec = {
  /** Its id: `<name>`, or `<name>.<place>` for one of several. */
  id: string
  /** What the menu lists: "New cloud VM", with `kind`'s icon and `detail` ("Cubicle"). */
  label: string
  kind: MachineKind
  /** Said in its thread: "Starting a cloud VM", "Couldn't start a cloud VM". */
  starting: string
  failed: string
  /** Whether it's offered for a thread in this folder: nothing, it isn't listed. Quick (given 2s): a menu waits on it. */
  offer(at: PlaceQuery): PlaceOffer | undefined | Promise<PlaceOffer | undefined>
  /** What a thread there would start from, and the models there'll be, as it's picked. Never makes or wakes anything. */
  describe(at: PlaceQuery): PlaceDescription | Promise<PlaceDescription>
  /**
   * Make a machine ready for the thread and answer its id (`machines.list()`) and the folder there to work in. The
   * machine is added with `thread: start.id`, so it's this thread's alone. Then the core waits for its link, checks the
   * model picked is there (asking if not), starts the thread and sends what was written meanwhile. A throw is the
   * start's failure, its message said in the thread: the machine stays as it is, for Try again.
   */
  prepare(start: PlaceStart, job: JobHandle): Promise<{ machine: string; cwd: string }>
  /**
   * The start `id` is given up (Cancel, Run on this computer): delete whatever `prepare` made for it, the machine off the
   * list too. Again if it's gone already: nothing. A throw is said among the extension's problems, and it's called again
   * later until it doesn't.
   */
  discard(id: string): Promise<void>
}

/** (API ^5.96) A machine as it's woken (`MachineOwner.wake`). */
export type MachineWake = {
  readonly signal: AbortSignal
  /** Once it's started: link to it, and resolve when its daemon answers (reject after 3 minutes). */
  connected(): Promise<void>
}

/** (API ^5.96) A thread to be archived with its machine: the machine, the thread, and every thread there (its lanes). */
export type MachineArchive = { machine: string; thread: ThreadInfo; threads: ThreadInfo[] }

/** (API ^5.96) What the extension does with the machines it owns (`superego.machines.own`), as the user asks. */
export type MachineOwner = {
  /**
   * Start a sleeping machine: the user wrote to a thread there, or pressed Wake. Start it, await `wake.connected()`, do
   * what's to be done as it's up. A throw leaves it asleep, saying why; put it back to rest first.
   */
  wake(machine: string, wake: MachineWake): Promise<void>
  /**
   * The user archives the thread a machine belongs to; nothing there works, and it's awake. Bring home what must
   * outlive it, asking what's the user's to say. Its answer is what the archived thread ends with (`ThreadEnded`). Then
   * the core copies its threads here for good, and calls `discard`. A throw keeps the thread and the machine, saying why.
   */
  archive(at: MachineArchive, job: JobHandle): Promise<ThreadEnded>
  /** Delete a machine: its thread's archived, everything's home. As `PlaceSpec.discard`: again, nothing. The core then takes it off the list. */
  discard(machine: string): Promise<void>
}

/** (API ^5.96) What `machines.sleep` answers: the threads whose copy here may miss their newest messages, and why. */
export type Slept = { behind: { thread: string; why: string }[] }

