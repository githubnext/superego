// What an extension that makes machines gives and is given (API ^5.96): a place to start a thread (`superego.place`),
// the machines it owns (`superego.machines.own`), and the job each has the user follow and answer (`JobHandle`).
import type { JobChoice, Json, MachineKind, MachineQuestion, PlaceDescription, PlaceQuery, ThreadEnded, ThreadInfo } from '@superegotools/protocol'

export type { JobChoice, MachineKind, MachineQuestion, PlaceDescription, PlaceQuery, ThreadCopy, ThreadEnded } from '@superegotools/protocol'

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

/**
 * (API ^5.96) A thread to be started at a place: `id`, the same each time it's tried (label what you make with it); what
 * it's called; the folder on this computer it starts from. `from`: the commit that folder was at as the user started it,
 * and the branch it had out: what the machine gets, whatever happens to the folder since. `branch`: the name of the
 * branch the thread is to work on, its own, made there at that commit. Neither, for a folder that's no repository.
 */
export type PlaceStart = PlaceQuery & { id: string; title: string; from?: { commit: string; branch?: string }; branch?: string }

/**
 * (API ^5.96) A place, picked, as its extension says it (`PlaceSpec.describe`): a `PlaceDescription`, or, for the models,
 * only the names of the variables a machine there has in its environment (`env`, never a value): the core works the models
 * out from them, those of every provider they sign in to, and the default. `about`: where the keys are from, a line under each provider in the menu.
 */
export type PlaceOutline = Omit<PlaceDescription, 'models'> & { models?: PlaceDescription['models'] | { env: string[]; about?: string } }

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
  describe(at: PlaceQuery): PlaceOutline | Promise<PlaceOutline>
  /**
   * Make a machine ready for the thread, `start.from` checked out there on `start.branch`, and answer its id
   * (`machines.list()`) and the folder there to work in. The machine is added with `kind` and `thread: start.id`, and
   * runs a Superego with `start-once`. Then the core waits for its link, checks the model picked is there (asking if
   * not), starts the thread and sends what was written meanwhile. A throw is the start's failure: name the step and its
   * exit code, never a command's output.
   */
  prepare(start: PlaceStart, job: JobHandle): Promise<{ machine: string; cwd: string }>
  /**
   * The start `id` is given up before its thread was (Cancel, Run on this computer): delete whatever was made for it,
   * found by its label too, not only by what `prepare` got to write down. Called once `prepare` has settled. Resolves
   * only when there's nothing left; a throw is said, and it's called again until it does.
   */
  discard(id: string): Promise<void>
}

/** (API ^5.96) How a machine stands at its provider (`MachineOwner.look`). `gone`: there is no such machine any more, and that's certain. */
export type MachineStands = 'running' | 'stopped' | 'gone'

/**
 * (API ^5.96) A machine to be put away with what's on it: the machine, and every thread there. `thread`: the one it
 * belongs to, archived with it (the others are its lanes); none, for a kept machine the user deletes. `pack` (API ^5.98):
 * it sleeps, and is as `MachineOwner.pack` left it: put it away by that, without starting it.
 */
export type MachineArchive = { machine: string; thread?: ThreadInfo; threads: ThreadInfo[]; pack?: Json }

/**
 * (API ^5.96) What `MachineOwner.archive` brought home. `print`: `MachineOwner.print` as it was after. `checkouts`: for each
 * repository there, the folder on this computer that must have its `commits` (the tip of every branch, tag and worktree of
 * it), each in a branch or tag of its own: the core checks, and deletes nothing otherwise. Commits with nowhere to go here
 * aren't in it: ask the user whether they may be deleted (`job.ask`), and they're in the `print` agreed to. `ended`: what
 * the archived thread ends with; that the machine is deleted is the core's to say.
 */
export type Brought = { print: string; checkouts: { checkout: string; commits: string[] }[]; ended: ThreadEnded }

/**
 * (API ^5.98) What `MachineOwner.stop` may answer, given a `pack`: that nothing there changed from when it was packed until it
 * stopped, for certain, and `sleep`, a sign of this very stop: `MachineOwner.slept` says the same for as long as it hasn't been
 * started since, by anyone.
 */
export type Stopped = { sleep: string }

/**
 * (API ^5.96) How the machines an extension owns are run (`superego.machines.own`). The core decides when, one thing at a
 * time for each machine, and never calls one while another is under way (`asked` alone comes at any time). All but `archive` ask the provider, never the
 * machine over its link; each may be called again after a restart, and does nothing where it's done already.
 *
 * Each has a time to answer in: 10 s for `look` and `slept`, 15 s for `asked`, 5 minutes to start, stop or delete one (and for `started`), 10 for a
 * `print`. Past it, it counts as having thrown: its `signal` aborts (as it does at teardown), and what came of it is found
 * by `look`. Give the signal to whatever it waits on.
 */
export type MachineOwner = {
  /** How it stands now. Asked before each time it's linked to, so nothing wakes it by reaching for it. A throw: not known, so it isn't linked to. */
  look(machine: string, call: OwnerCall): Promise<MachineStands>
  /** Start it: resolves once it runs, its Superego too. */
  start(machine: string, call: OwnerCall): Promise<void>
  /**
   * Stop it, what it has kept: resolves once it's certain it stopped. Nothing here is linked to it by then. `pack` (API ^5.98):
   * what `pack` just answered. Answer `Stopped` only if it's certain it still holds: look once more that all's as it was
   * packed, with nothing left running there that could change it. Nothing, and it sleeps all the same, to be started before
   * it's put away.
   */
  stop(machine: string, call: OwnerCall, pack?: Json): Promise<void | Stopped>
  /**
   * (API ^5.98) It's going to sleep: nothing there works or can begin to, and its threads are copied here. Bring here all
   * `archive` would, asking nothing and showing the user nothing of it (no branch of theirs), so that it can be put away
   * later without being started; and answer what that takes, as small JSON (`MachineArchive.pack`). The core keeps it with
   * this sleep alone. Nothing: not this one. It's given a minute and a half; a throw is logged, and it goes to sleep without.
   * `signal` aborts too as the user writes to it: it stays up. It sleeps often: bring nothing twice. Used with `slept`.
   */
  pack?(at: MachineArchive, call: OwnerCall): Promise<Json | undefined>
  /** (API ^5.98) Which sleep it's in, as `Stopped.sleep` named it; nothing, when it isn't in one or that can't be told for certain. Never starts it. */
  slept?(machine: string, call: OwnerCall): Promise<string | undefined>
  /** It's up and linked after a `start`, before anything's sent to it: what's to be done then (`.agents/resume`). A throw is said, not a stop. */
  started?(machine: string, call: OwnerCall): Promise<void>
  /**
   * The user archives the thread it belongs to, or deletes a kept one (no `at.thread`); nothing there works, it's up, and nothing here writes to it. Bring home
   * every commit there and ask about what isn't committed. A file or ref that can't be read is a throw, which keeps the
   * thread and the machine, saying why. Run again from its top if anything there changed since. With `at.pack` (API ^5.98) it
   * sleeps, and stays so: work by that alone, asking the same questions by the same ids, and answer `start` where it takes
   * the machine itself (something's to be committed there): it's started, and this run again without. Its `print` isn't looked at.
   */
  archive(at: MachineArchive, job: JobHandle, call: OwnerCall): Promise<Brought | 'start'>
  /**
   * A print of all there that isn't the conversations: every ref and worktree with its commit, and the contents of every
   * file not committed. `last`: stop what could still change it first (its Superego too), as it's deleted next if
   * it's as `archive` left it. It isn't, or home stopped meanwhile: `start` comes next, which puts back what this stopped.
   */
  print(machine: string, options: { last: boolean }, call: OwnerCall): Promise<string>
  /** Delete it, found by its label too. Resolves once it's certain it's gone. There's no way back from the first call. */
  delete(machine: string, call: OwnerCall): Promise<void>
  /**
   * (API ^5.97) A process on the machine asks something of this computer (`superego ask-home <name>` there): `question.name`,
   * of your naming, and small JSON with it, answered with small JSON. `machine` is the one that asks, told by the link it came
   * over: decide by what you know of it here, never by what `params` says it is. Anything there may ask (an agent's shell
   * too), and an agent there may show what it's answered. A throw is the refusal, its words (and an `RpcError`'s `hint`) said
   * there: put no secret in them. Neither the question's params nor the answer is logged by the core: don't either. `signal`
   * aborts as its time is up, or the machine's link goes: undo then what the answer was made of. Left out, everything is refused.
   */
  asked?(machine: string, question: MachineQuestion, call: OwnerCall): Promise<Json>
}

/** (API ^5.96) What every question to a `MachineOwner` comes with, last: `signal`, aborted once nobody waits for its answer. */
export type OwnerCall = { signal: AbortSignal }

/**
 * (API ^5.96) A machine the extension added before it could own any (`machines.own`'s `claim`): its id, the `target` it
 * wrote down as it added it, and what sort of machine it is.
 */
export type MachineClaim = { id: string; target: string; kind: MachineKind }

/** (API ^5.96) What `machines.sleep` answers: the threads whose copy here may miss their newest messages, and why. */
export type Slept = { behind: { thread: string; why: string }[] }

