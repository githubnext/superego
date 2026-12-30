// The daemon half of an extension. An extension is a package with up to two halves, imported by the app at build time:
// `<pkg>/daemon` runs here, next to the agents; `<pkg>/ui` runs in the app's window. This half can give the agents
// tools, prompt sections and hooks (pi-durable extensions), register settings, define actions (intents) and methods
// (reads), publish live values for the UI to watch, describe pane kinds to the agent, add to a thread's status, add to
// what a message is sent with, take part in a thread's life (starting, turns, archiving), keep state with each thread
// and say things about it to clients, say what a run did, choose a thread's agent or add to it, and run sign-in flows
// of its own.
//
// Everything it registers is its own, named `<name>.<something>`, and undone when it's torn down: when the daemon
// stops, or (a profile's) when the profile's files change. Torn down, its `signal` aborts, what it registers after is
// refused, and its live values' `set` and `update` do nothing.
import type { AnyTask, Conversation, EntryRecord, Extension, SignalToken } from '@earendil-works/pi-durable'
import type { Teardown } from '@superegotools/protocol'
import type { GitFetched, GitMirror, GitPlaces } from './machine-git.ts'
import type { ActionDef, ActionInfo, AgentCapability, AgentKindMenu, AppConfig, Attachment, ChannelAcceptor, BlockedKind, DataView, Exposure, ExtensionAbout, Json, JsonSchema, MachineEntry, MessageOrigin, NewThread, NoticeAction, PageCapture, PageCaptureRequest, PageSite, Pane, PaneView, Project, ProjectSettingSpec, SettingsSnapshot, SettingType, Static, ThreadActivity, ThreadAt, ThreadInfo } from '@superegotools/protocol'
import type { SectionSpec } from '@superegotools/settings'
import type { AuthFlow } from './auth-flows.ts'
import type { MachineClaim, MachineOwner, PlaceSpec, Slept } from './away/extension.ts'
import type { Completion, CompletionModelRequest, CompletionRequest, CompletionTier } from './complete.ts'
import type { DaemonContext } from './host.ts'
import type { JsonFile, JsonFileOptions } from './json-file.ts'
import type { LoginEnv } from './login-env.ts'
import type { LoadedSpec, ProfileKey, ProfileRef } from './profiles.ts'
import type { RunRecord } from './recap.ts'
import type { MachineDraft, MachinePatch } from './relay.ts'
import type { PageSession, PageTaken } from './pages.ts'
import type { ParkedCall, ParkedCalls } from './parked.ts'

export type { AgentCapability } from '@superegotools/protocol'
export type { AuthFlow, Completion, CompletionModelRequest, CompletionRequest, CompletionTier, MachineDraft, MachinePatch, RunRecord }
export type { ParkedCall, ParkedCalls }

/**
 * (API ^5.40) The tool call a thread is in now (`threads.activity`; the protocol's, `thread.activity`, since ^5.65).
 * `command` (API ^5.61): the call's `command` argument whole.
 */
export type { ThreadActivity }
export type { GitFetched, GitMirror, GitPlaces } from './machine-git.ts'

/** A tool call that ended, as `toolCalls` hears it: its thread, what the agent asked, and how it went. */
export type ToolCallRecord = {
  thread: string
  call: { id: string; name: string; args: Json }
  /** `text`: what the model was told, an error's message included. */
  result: { isError: boolean; text?: string }
}
export type { AuthFlowEvent } from './auth-flows.ts'
export type { Brought, JobChoice, JobHandle, JobQuestion, MachineArchive, MachineClaim, MachineKind, MachineOwner, MachineQuestion, MachineStands, OwnerCall, PlaceDescription, PlaceOffer, PlaceOutline, PlaceQuery, PlaceSpec, PlaceStart, Slept, Stopped, ThreadCopy, ThreadEnded } from './away/extension.ts'

/**
 * A daemon half: what the extension is (`ExtensionAbout`: its name, title, description, whether it's required, and the
 * panes its UI half draws), and its setup. An extension whose work is all in the window has no setup: its `about` alone is
 * one, for a daemon that bundles it to know it from the start (its pane kinds, its switch in Settings, a profile doing
 * without it). A window also declares its extensions to each machine (`extension.declare`), for one that doesn't.
 */
export type DaemonExtension = ExtensionAbout & {
  /**
   * Called once when it's set up (the daemon starting, before interrupted work resumes; a profile loading). May return a
   * cleanup, run first at teardown. Given up on (and torn down) when it takes longer than 15s. A cleanup that returns a
   * promise is waited for (15s at most) before the daemon closes: return one for work of its own still finishing (a
   * write, a process stopping), so nothing touches the data folder once the daemon is closed.
   */
  setup?(superego: DaemonApi): void | (() => unknown) | Promise<void | (() => unknown)>
  /**
   * (API ^5.45) Its settings sections, as data, named as `settings.register`'s are (`<name>`, keys `<name>.<key>`), read
   * with `superego.settings.get`. Registered while it's set up; a profile's half also from the daemon's start, for
   * the profiles the user can pick (theirs, their sources', the app's), before any thread loads the profile, so
   * Settings shows them. `settings.register` is for sections that need code (a computed type, `data`).
   */
  settings?: SettingsSection[]
  /**
   * (API ^5.75) Providers of its own, whose API keys the user keeps in Settings → Models & Providers beside the model providers'
   * (auth.json), for it to read with `superego.providerKey(id)` without asking. Each id is its name, or `<name>.<what>`
   * for a second one, and no model provider's. Declared as its `settings` are: listed while it's set up, a profile's
   * from the daemon's start.
   */
  providers?: ExtensionProvider[]
  /**
   * (API ^5.75) The other providers whose API keys it reads (`'openai'`, `'openrouter'`, another extension's): each the
   * user allows once, on its row in Settings → Extensions & MCP, or as its first `providerKey` call asks in the window. A
   * bundled extension reads any without asking; declaring them still says so.
   */
  providerKeys?: string[]
}

/** (API ^5.75) A sign-in to make requests with (`providerSignIn`): the response as the provider gave it. */
export type ProviderSignIn = { fetch(path: string, init?: RequestInit): Promise<Response> }

/** (API ^5.75) A provider an extension declares (`providers`): a key the user gives it in Settings → Models & Providers. */
export type ExtensionProvider = {
  /** Its id, where its key is kept: the extension's name, or `<name>.<what>`. */
  id: string
  /** How Settings names it: `Replicate`. */
  name: string
  /** Where the user gets a key: `https://replicate.com/account/api-tokens`. */
  url?: string
  /** Where else its key may be, read from the user's login shell and then the daemon's environment: `REPLICATE_API_TOKEN`. */
  env?: string | string[]
}

/**
 * (API ^5.45) A settings section a daemon half declares (`settings`): as `settings.register` takes one, as plain data (no
 * computed types or defaults, no `data`, `hidden` said once).
 */
export type SettingsSection = Pick<SectionSpec, 'id' | 'title' | 'description' | 'order'> & {
  settings: { key: string; title: string; description?: string; type: SettingType; default?: Json; hidden?: boolean; consent?: true }[]
}

/** Identity for type inference: `export default defineDaemonExtension({ name, setup(superego) { … } })`. */
export const defineDaemonExtension = (extension: DaemonExtension) => extension

/**
 * An action of a daemon half (`superego.action`): it runs on its machine, so `runs` needn't be said. With a pi-schema
 * `params`, `run` gets them typed. Throw an `RpcError` for a clean error.
 */
export function defineAction<S extends JsonSchema | undefined, R>(
  def: Omit<ActionInfo, 'params' | 'expose' | 'runs'> & {
    runs?: 'machine'; params?: S; expose?: Exposure[]; quiet?: boolean; secretIn?(params: unknown): string[]
    consentIn?(params: S extends JsonSchema ? Static<S> : Record<string, never>): string | undefined
    run(params: S extends JsonSchema ? Static<S> : Record<string, never>, context: DaemonContext): R | Promise<R>
  },
): ActionDef<any, R, DaemonContext> {
  return { expose: ['ui'], runs: 'machine', ...def } as ActionDef<any, R, DaemonContext>
}

/** A value an extension publishes; clients watch it with `value.watch` and get every change. Kept in memory only. */
export type LiveValue<T extends Json> = {
  get(): T
  /** Its value now is `next`: every watcher hears it. */
  set(next: T): void
  /** Set it from what it is now. */
  update(edit: (current: T) => T): void
}

/**
 * A value an extension publishes in scopes (each thread's, by its id): a client watches one scope (`useValue(machine,
 * key, { scope })`) and hears only that scope's changes. Watched whole, it's every scope's by scope. Kept in memory only.
 */
export type ScopedValue<T extends Json> = {
  /** Its value in `scope`: `initial` until set there. */
  get(scope: string): T
  set(scope: string, next: T): void
  update(scope: string, edit: (current: T) => T): void
  /** Forget `scope`: it reads `initial` again (forget a thread's once it's done with, so memory doesn't grow). */
  delete(scope: string): void
  /** The scopes it holds something in now. */
  scopes(): string[]
}

/** What `status` says of a thread that needs the user: what it waits on, and a line (or a few, Markdown) saying it. */
/**
 * What an extension says of a thread's status: it needs the user (`kind`: it shows as blocked), or, while it works, it
 * waits on something that isn't the user (`working`: "Waiting: 3 Claude Agent threads are running").
 */
export type StatusContribution = { kind: BlockedKind; msg?: string } | { working: string }

/** A block of what a message gives the model: text, or an image (base64). */
export type MessageBlock = { type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string }

/**
 * A message on its way to a thread's agent, as send transforms see it: what was typed, the files sent with it, and
 * the blocks the model will be given so far (the text first, then each file as the core names it).
 */
export type OutgoingMessage = {
  thread: ThreadInfo; text: string; attachments: Attachment[]; content: MessageBlock[]
  /** The extension that sent it (`threads.send`, or `threads.start`'s prompt): absent for a client's, the user's. */
  by?: string
  /**
   * Whom it was sent for, when that's said: a client running as the command line (`cli`) or an outside agent
   * (`outside`, through `superego mcp`), as `DaemonContext.exposure`; or what an extension's `threads.send` passed on. Absent
   * for a window's.
   */
  exposure?: Exposure
  /**
   * The thread it was sent from, when that's said: what an extension's `threads.send` passed on (thread_send's), or, for
   * `threads.start`'s prompt, the parent starting it.
   */
  from?: string
  /** (API ^5.99) The id it was asked for under: the same when it's sent again, so what's prepared for it is prepared once. */
  requestId?: string
  /**
   * (API ^5.92) What the window it was sent from showed beside the thread (`thread.send`'s `view`): the pane the user
   * last worked in, those on screen, and lines selected in one. Absent for anything but a window's message.
   */
  view?: PaneView
}

/**
 * A mention of a thing of an extension's kind in a message sent (`@canvas:fox-and-rhino`), as its resolver sees it: as
 * written (`ref`), its kind and id (unquoted), and the thread it's sent to.
 */
export type MentionTarget = { ref: string; kind: string; id: string; thread: ThreadInfo }

/**
 * What a mention names, said to the agent in a line after `<ref> is a <kind>: `: what it is, and how to read it
 * (`'"Fox & Rhino". Read it with canvas_read (id: "fox-and-rhino").'`). Undefined: it names nothing, and stays as written.
 */
export type MentionResolve = (mention: MentionTarget) => string | undefined | Promise<string | undefined>

/**
 * (API ^5.17) What an extension tells the user in a thread, without a run (`threads.notice`): `text`, what it says
 * (Markdown, a line or a few), also the thread's status line and its notification; drawn by this extension's entry
 * component for `kind` (`entry(kind, …)` in its UI half, given `data`) when it has one there, else as `text`; with
 * `actions`, buttons under it (`NoticeAction`: send the agent a message, or dispatch an action). `agent`: what its agent
 * is told of it, else `text`; false, nothing. `wake` (API ^5.18): it also starts the agent's run on it (after the run
 * going, if one is), as a message would, without a message beside it: for what the agent should act on (a build that
 * failed). It counts in the thread's wake budget (`WakeBudget`): past it, the notice is shown without waking the agent,
 * saying why. `quiet` (API ^5.71): it's routine (a lane started from a queue, a machine back), for the agent and the
 * record: it never makes the thread unread, and a window folds it with the routine around it. `failed` (API ^5.74): it
 * says something failed (checks on a pull request, a process, a lane): never routine, so the thread is unread once the
 * run it wakes ends, though the agent says nothing, and a window never folds it away.
 */
export type ThreadNotice = { text: string; kind?: string; data?: Json; actions?: NoticeAction[]; agent?: string | false; wake?: boolean | WakeBudget; quiet?: boolean; failed?: boolean; /** (API ^5.99) Said once under it (`threads.sent`), restarts too. */ key?: string }

/**
 * (API ^5.21) A wake, as its thread's wake budget counts it: every extension's unattended wakes of a thread together,
 * `WAKES_PER_HOUR` an hour at most; and, with `most`, this extension's wakes about `source` (a pull request's key; none:
 * all of this extension's) `most` an hour at most within that. `true`: the thread's budget alone.
 */
export type WakeBudget = { source?: string; most?: number }

/**
 * (API ^5.21) Whether a notice or a send woke the agent: `held`, why not, when the thread's wake budget was spent (a
 * sentence: "The agent wasn't woken: …"). A held notice is shown without waking it, saying so; a held send isn't sent.
 */
export type Woken = { woke: boolean; held?: string }

/** Changes what a message gives the model: returns the blocks to send instead, or nothing to leave them. */
export type SendTransform = (message: OutgoingMessage) => MessageBlock[] | void | Promise<MessageBlock[] | void>

/** A thread about to be made, as `starting` hooks see it: where it would work, and what was asked for. */
export type ThreadDraft = {
  /** The folder it would work in: as asked, or as a hook before this one changed it. */
  cwd: string
  /** Its project: the repository it belongs to (by its main checkout), or the folder. */
  root: string
  /** The repository the asked-for folder is in: its checkout's top, and the main checkout. */
  checkout?: { top: string; root: string }
  /** (API ^5.41) The project `root` is a path of, if it's one's. */
  project?: Project
  title: string
  prompt?: string
  /** The thread starting it. */
  parent?: string
  /** (API ^5.65) The thread starting it from another machine (`NewThread.parentAt`). */
  parentAt?: ThreadAt
  /** The profile it starts with, as loaded. */
  profile?: { ref: ProfileRef; spec: LoadedSpec }
  /** (API ^5.86) The resolved external agent kind it will run on, if not Superego's own (from its profile, a flexible role, or a profile-free vendor start). Extensions supporting older hosts can fall back to `draft.profile?.spec.agent`. */
  agent?: string
  /** What extensions were asked for, by name: its profile's `options`, then `NewThread.options` over them. */
  options: Record<string, Json>
}

// Private to the bundled Thread reports extension. Its ownership edit must commit with the input,
// not with a transform that a later one can refuse. Not part of the profile SDK.
export const reportAdmission = Symbol('reportAdmission')

/**
 * Taking part in a thread's life. Hooks run in the order extensions were set up (the core's first, then the bundled,
 * then profiles'), one after another; not for threads that go without the extension, and a profile's only for its own
 * threads. The `-ing` hooks come first and may refuse by throwing (an `RpcError` for a clean message): the thread isn't
 * made, archived or unarchived, and the hooks after it don't run. The others are told after, and a throw there is only
 * logged: one extension's mistake never wedges a thread.
 */
export type ThreadHooks<S extends Json = Json> = {
  [reportAdmission]?(input: MessageOrigin & { id: string; parent?: string; parentAt?: ThreadAt; continues?: string; prompt: boolean; state?: S }):
    { state: S; accepted?: () => void } | void
  /**
   * Before a thread exists: may move where it works (`cwd`: a worktree, say) and give it this extension's state.
   * Each hook sees the draft as the ones before it left it.
   */
  starting?(draft: ThreadDraft): ThreadStarting<S> | void | Promise<ThreadStarting<S> | void>
  /**
   * The thread its `starting` took part in isn't made after all: a later hook refused, or making it failed. Undo what
   * `starting` did (remove the worktree it added); `state` is what it gave the thread. Told in reverse order.
   */
  abandoned?(draft: ThreadDraft, state: S | undefined): void | Promise<void>
  /** It exists, before its first message is sent. */
  started?(thread: ThreadInfo): void | Promise<void>
  /**
   * A run started: the thread went busy. Per run, not per message: one steered or queued into a run that's going is
   * part of it. Not for a run resumed after a restart (that one ends with a `turnEnd` alone).
   */
  turnStart?(thread: ThreadInfo): void | Promise<void>
  /** Its run ended: answered, failed or stopped. Not for one that ended while the daemon was down. */
  turnEnd?(thread: ThreadInfo): void | Promise<void>
  /**
   * It was stopped (`thread.stop`), withdrawing messages others had queued for it (another thread's `thread_send`, an
   * extension's), which `withdrawn` says the origins of, one each, in order. The user's own come back to them to write
   * again, and aren't here. Told in turn with its other hooks: the `turnEnd` of the run it stopped may be told before
   * or after it.
   */
  stopped?(thread: ThreadInfo, stop: ThreadStop): void | Promise<void>
  /**
   * It came to need the user (an extension's `status` says so: a question), mid-run: once each time, as the extension
   * whose status it is calls `invalidate()`.
   */
  blocked?(thread: ThreadInfo): void | Promise<void>
  /** About to be archived: may refuse. Nothing is done yet; do cleanup in `archived`. A `note` is said with it, as `archived`'s. */
  archiving?(thread: ThreadInfo): ArchiveNote | void | Promise<ArchiveNote | void>
  /**
   * Being archived, past refusing: clean up (remove a worktree, say). Done before clients see it archived. Not a
   * transaction: a throw is logged and archiving goes on, and archiving may be tried again (a restart between), so make
   * cleanup idempotent, and safe to find half done. A `note` says
   * what it did, in a line ("Removed its worktree; branch x kept"): `thread.archive` answers with each extension's.
   */
  archived?(thread: ThreadInfo): ArchiveNote | void | Promise<ArchiveNote | void>
  /** About to be brought back: may refuse, or put back what `archived` took away (a worktree). */
  unarchiving?(thread: ThreadInfo): void | Promise<void>
  /**
   * The unarchiving its `unarchiving` took part in isn't happening after all: a later hook refused, or bringing it back
   * failed. Undo what `unarchiving` put back. Told in reverse order; the thread stays archived.
   */
  unarchiveAbandoned?(thread: ThreadInfo): void | Promise<void>
  /** Brought back, taking messages again. */
  unarchived?(thread: ThreadInfo): void | Promise<void>
  /** A pane beside it closed: closed by someone, or gone as the thread was cleared. What the pane held can go. */
  paneClosed?(thread: ThreadInfo, pane: Pane): void | Promise<void>
}
/** What a thread's stop withdrew of others' messages, as `stopped` hears it. */
export type ThreadStop = { withdrawn: MessageOrigin[] }
/** What a `starting` hook gives a new thread: the folder it works in instead, and this extension's state with it. */
export type ThreadStarting<S extends Json = Json> = { cwd?: string; state?: S }
/** What archiving a thread did, in a line, from an extension's `archiving` or `archived`. */
export type ArchiveNote = { note?: string }
/** What archiving a thread did: each extension's note, by its name. */
export type ArchiveNotes = Record<string, string>

/** An extension's state kept with each thread: in its document, so it persists, forks and archives with it. */
export type ThreadState<T extends Json> = {
  get(thread: string): Promise<T | undefined>
  /** `undefined` forgets it. */
  set(thread: string, next: T | undefined): Promise<void>
  update(thread: string, edit: (current: T | undefined) => T | undefined): Promise<void>
}

/**
 * A thread's agent, as an extension chooses it. Unset parts are as they would be: the thread's own model and
 * thinking win over these, these over its profile's, and those over this machine's settings.
 */
export type AgentChoice = {
  model?: string
  thinking?: string
  /** Instead of its profile's prompt. */
  instructions?: string
  /** Agent parts to add: the extension's own, given with `agent(part, { always: false })`. */
  extensions?: Extension[]
  /** Optional extensions it goes without besides (its tools, panes, UI): `['coding-tools']`. */
  without?: string[]
  /**
   * An agent that sets this machine up (the Superego agent): other extensions' `agentParts` see `setup` on its threads, and may add
   * their own setup tools there.
   */
  setup?: boolean
}

/**
 * An agent part an extension gave (`agent(part)`), to change or take away before teardown. Called, it's taken away, as
 * `remove()` does: a setup that returns it (`setup: (s) => s.agent(part)`) returns its cleanup.
 */
export type AgentPart = (() => void) & {
  /**
   * Put `next` in its place, under the same name: threads that have it get the new one from their next request to the
   * model, a run that's going too (its tools, prompt sections and hooks as they are then), with nothing configured again.
   * Throws for another name, or once it's removed.
   */
  replace(next: Extension): void
  /** Take it away now, as teardown would. Again does nothing. */
  remove(): void
}

/** A thread as an `agentParts` sees it, at each send. */
export type AgentPartsThread = {
  id: string
  /** An extension's own thread, in no list (`threads.start({ hidden })`): the Superego agent's, say. */
  hidden: boolean
  /** The extension whose thread it is, for a hidden one. */
  owner?: string
  /** Its profile, as loaded now (`extends` merged): an edit to it shows from the next turn. */
  profile?: { ref: ProfileRef; spec: LoadedSpec }
  /** Its agent sets this machine up: an `agentFor` chose it with `setup` (the Superego agent's). */
  setup: boolean
  /** Its own model, as it was started with it (`NewThread.model`: another kind's `<kind>/<model>` too). */
  model?: string
  /**
   * Its own thinking, as it was started with it. On another kind's model, what it runs with: its own, else this
   * machine's (Settings → Models & Providers → Model → Thinking), moved to the nearest level the model has; none for a model with none.
   */
  thinking?: string
}

/**
 * A kind of agent of an extension's (`agentKind`): the task that runs its threads' turns, and what the model menus
 * offer of it.
 */
export type AgentKind = {
  name: string
  runner: AnyTask
  /**
   * Its group in the model menus (`ModelCatalog.agents`), as it is now (asked each time the models are listed, and
   * left out of that list when it takes over 3s: keep it quick), or, while it isn't offered, why not (`{ unavailable }`:
   * "Claude Code isn't installed here") or nothing. Its models are named `<name>/<model>`. Offered with a `profile`
   * only. A model of it made the machine's default runs new threads only while its menu lists it, available: else
   * they're refused with its `unavailable`.
   */
  menu?(): AgentKindOffer | Promise<AgentKindOffer>
  /**
   * The profile a thread started on one of its models runs with when it's given none of this kind (`name`), and what
   * makes it when it isn't there yet (`make`). Without it, such a thread needs a profile of this kind named.
   */
  profile?: { name: string; make(): Promise<void> }
  /**
   * What a thread of this kind runs on, where its model shows (the title bar's model card, its card in the sidebar):
   * asked as its info is made, so quick, from what's at hand (the thread's own choice, its profile's, this extension's
   * state with it). Nothing: it shows no model.
   */
  describe?(thread: AgentKindThread): AgentKindDescription | undefined
  /**
   * How its agent is asked to compact its conversation (`thread.compact`): the message that asks it, sent as the user's
   * (Claude Code's `/compact <instructions>`). Without it, its threads can't be compacted.
   */
  compact?(instructions: string | undefined): string
}

/** What an agent kind's `menu` says: its group in the model menus, or why it isn't offered here, if it says. */
export type AgentKindOffer = Omit<AgentKindMenu, 'kind' | 'profile'> | { unavailable: string } | undefined

/** A thread of an agent kind, as its `describe` sees it. */
export type AgentKindThread = {
  id: string
  /** Its own model, as picked (`<kind>/<model>`). */
  model?: string
  /** On its own model, the thinking it runs with: its own, else this machine's, moved to the nearest the model has. */
  thinking?: string
  /** Its profile's spec, once loaded. */
  profile?: Record<string, unknown>
  /** This extension's state with it. */
  state?: Json
  /** (API ^5.86) Optional extensions this thread goes without (switched off on the machine, or left out by its profile). */
  without?: string[]
}

/** What a thread of an agent kind runs on, as said: see `AgentKind.describe`. */
export type AgentKindDescription = {
  /** The model, as said ("Claude Opus"). */
  model: string
  /** Whose it is: a pi-ai provider id (`anthropic`), for its mark. */
  provider?: string
  /** How hard it thinks (`high`). */
  thinking?: string
  /** What the kind says of itself there, in a few words ("runs your Claude Code"). */
  about?: string
  /** How full its context is: the tokens in it, of how many fit. */
  context?: { tokens: number; max: number }
  /**
   * (API ^5.86) Capabilities of this agent on this thread, for quiet status labels and remedies in the title bar and details rail.
   * Report only ordinary thread capabilities; entries naming a disabled optional `extension` are omitted automatically.
   */
  capabilities?: AgentCapability[]
}

/** An extension of the app's here (the core's, a bundled one or a window's; not a profile's), as `extensions()` lists it. */
export type ExtensionEntry = {
  name: string; title?: string; description?: string; version?: string
  /** It has a switch in Settings → Extensions & MCP, and a profile can go without it. */
  optional: boolean
  /** Not switched off on this machine. */
  on: boolean
  /** Its files in the data folder that hold keys (`about.secrets`). */
  secrets?: string[]
}

/** What an `agentParts` answers: parts its extension gave with `agent(part, { always: false })`, or nothing. */
export type AgentPartsAnswer = Extension[] | undefined | void

/** What a daemon half's `setup` gets (`superego`): this machine, and ways to add to it, for as long as the extension is set up. */
export type DaemonApi = {
  /** The app this daemon belongs to: its name and id. */
  app: AppConfig
  /**
   * (API ^5.54) This machine: its daemon's id, stable (kept in the data folder), as every client and machine knows it
   * (`MachineInfo.id`, a project's `machineSettings` keys), and its hostname. (API ^5.66) `name`: what it calls itself to
   * the others, as it is now (Settings → Remote & Access → This machine → Name; unset, its hostname's first label).
   */
  machine: { id: string; hostname: string; readonly name: string }
  /** This machine's data folder (`~/.superego`): where the app keeps its own files. */
  dataDir: string
  /**
   * This extension's own folder on this machine, `<dataDir>/extensions/<name>`: made (0700, only the user's) the first
   * time it's read. For what it keeps that isn't a setting nor a thread's: JSON files, a `node:sqlite` database, a
   * cache. It stays when the extension is torn down (its profile reloaded or gone, switched off, the daemon stopping),
   * so the next set-up finds it; `superego extensions` lists those whose extension isn't here, for the user to delete.
   * The name's, not the profile's: two profiles' extensions of one name share it. The Superego agent lists it but never reads what's in
   * it, so credentials of the extension's own (an OAuth refresh token) may go there; one the user gives is a `secret`.
   */
  readonly dir: string
  /**
   * (API ^5.21) Its JSON state file, `name` in its folder (`dir`): `read()` what it holds (`empty` when there's none;
   * read from disk once, then the last save that landed; a copy each time, so change it and `save` it), and `save(data)`
   * whole, as often as it changes. Saved atomically, one save at a time, saves made meanwhile collapsing
   * into the newest. A file that doesn't read (or that `check` refuses) is kept aside as `<name>.bad-<time>` and never
   * written over (`bad` has its text); `trouble` is told what's wrong, for the user to see (a live value its Settings
   * section shows), and told again once it's right. Teardown waits for the last save, after the extension's cleanup.
   */
  jsonFile<T extends Json>(name: string, options: JsonFileOptions<T>): JsonFile<T>
  /**
   * This extension's secrets: the values of its `secret` settings (`settings.register({ settings: [{ key: '<name>.token',
   * title, type: { type: 'secret' } }] })`), which the user sets (in Settings, or `superego secrets set`), or this
   * extension with one it was given itself (`set`), and no client reads. Kept in the OS keychain where there is one, else encrypted in the data folder.
   */
  secrets: {
    /** A secret's value, by its key (`<name>.<key>`, this extension's only); undefined while it isn't set. */
    get(key: string): Promise<string | undefined>
    /** Hear `key` (`<name>.<key>`) set, replaced or cleared: reconnect with the new one. Settings' `onChange` hears it too. */
    onChange(key: string, listener: () => void): void
    /**
     * (API ^5.96) Move a secret of its own to another of its keys, one a section of its declares and that isn't set: the
     * user isn't asked for it again. False when there was none at `from`.
     */
    move(from: string, to: string): Promise<boolean>
    /**
     * (API ^5.97) Keep a secret this extension was given itself, not typed by the user (a key a sign-in ended with), under a
     * key a section of its declares (`hidden`, when it isn't one to type); `null` forgets it. Heard by `onChange` too.
     */
    set(key: string, value: string | null): Promise<void>
  }
  /** The folder agents share on this machine (`~/.agents`, or `<APPID>_AGENTS`): skills, `AGENTS.md`. */
  agentsDir: string
  /**
   * (API ^5.11) The environment of the user's login, interactive shell (`zsh -ilc`): the keys their `~/.zshrc` exports,
   * the PATH where mise, Homebrew and npm put their programs, which a daemon started from the Dock doesn't have.
   * `{ env }` (empty where there's no shell to ask), or `{ error }`: why it couldn't be read (the shell didn't answer
   * within 5s). Read once by the daemon, for everyone: what it found is kept; a read that failed is tried again by the
   * next to ask.
   */
  loginEnv(): Promise<LoginEnv>
  /**
   * (API ^5.75) A provider's API key, for calling its API yourself: the one the user keeps in Settings → Models & Providers, else
   * its variable in their login shell's environment, then the daemon's (`OPENAI_API_KEY`; a provider of yours, its
   * `env`). Undefined when there's none. An API key only: never an OAuth sign-in's token (a ChatGPT or Claude
   * subscription), but for a sign-in that mints a key (OpenRouter's).
   *
   * Your own providers' (`providers`) you read freely, a bundled extension any. Another's needs the user's say, once:
   * declare it in `providerKeys`, and the first call asks in the window, waiting for the answer (`ask: false`: fails at
   * once instead, for a check that mustn't wait). Refused, revoked or never answered, it throws, saying where to allow it.
   */
  providerKey(provider: string, options?: { ask?: boolean }): Promise<string | undefined>
  /**
   * (API ^5.75) Requests to a provider's API with the user's sign-in to it, for one that has no key to give: Codex
   * (ChatGPT plan), `'openai-codex'`, whose routes under `https://chatgpt.com/backend-api/codex/` make images on the
   * plan. Undefined when they aren't signed in. Its `fetch(path, init)` is made by the daemon: `path` under that base
   * (none outside it), the token, refreshed first when it's expired, and the headers the route takes added there, so
   * the token never reaches the extension. A sign-in that couldn't be renewed throws, saying to sign in again.
   * Bundled extensions only: an installed or a profile's one is refused.
   */
  providerSignIn(provider: string): Promise<ProviderSignIn | undefined>
  /**
   * (API ^5.12) Fit an image (base64) within `limits`, as the core fits every image it sends a model: as it is when it
   * fits, else scaled down and encoded again (PNG, then JPEG at falling qualities, whichever fits `maxBytes` first).
   * Undefined when it can't be made to fit, or isn't an image it can read. On a worker: call it freely from a hook.
   */
  images: { fit(image: { data: string; mimeType: string }, limits?: Partial<ImageFit>): Promise<FittedImage | undefined> }
  /**
   * Aborted when this extension is torn down, before its registrations go: for its own timers, watchers and fetches
   * (`fetch(url, { signal })`, `watch(path, { signal })`, `signal.addEventListener('abort', …)`; one that throws is logged, not fatal).
   * (API ^5.18) Its `reason` then says why: a `Teardown` (an `AbortError`) whose `why` is `'stopping'` (the daemon stops or
   * restarts: leave running what the next daemon takes back), `'reload'` (its profile changed or went) or `'failed'`
   * (its setup failed or took too long). Switching an extension off in Settings doesn't tear it down: its threads go
   * without it (`settings.onChange`, `extensions()` say so).
   */
  signal: AbortSignal & { readonly reason: Teardown | undefined }
  /**
   * (API ^5.60) Tell the user something went wrong in this extension after its setup, where its problems show: Settings
   * (its switch, or its profile's row) and `superego extensions`, with the last few, and the daemon's log. For work it
   * does on its own that has no thread or window to say it in (a migration, a listener's failure). The same words twice
   * are kept once. Gone when the daemon restarts.
   */
  problem(message: string): void
  /**
   * Give the agents tools, system prompt sections, hooks or tasks. `always: false`: to no thread but those an
   * `agentFor` or `agentParts` of this extension gives it to. Its handle replaces it (as its tools change, say) or takes
   * it away.
   */
  agent(extension: Extension, options?: { always?: boolean }): AgentPart
  /**
   * A kind of agent of this extension's: threads whose profile picks it (`agent: '<name>'`, this extension's name or
   * `<name>.<kind>`) have every turn run by `runner` instead of a model. The runner is a pi-durable task (pi-durable's
   * agent `runner`): it reads the thread's conversation, appends the turn's entries (assistant messages, tool results),
   * may publish its answer as it streams (`pi.live.generation.message`), and completes with its answer's entry
   * (`{ entryId }`), or fails with what went wrong. The thread's run, its status, Stop and messages sent meanwhile stay
   * the daemon's. A thread of a kind that isn't here (its extension off, or done without) can't be sent to. Its `menu`
   * offers it in the model menus, where picking one of its models starts a thread on it, with its `profile`.
   */
  agentKind(kind: AgentKind): void
  /**
   * Add to a thread's agent, whatever chose it: asked at every send (before the turn starts), and answering with parts
   * this extension gave with `agent(part, { always: false })` (others are left out, with a warning). They come after the
   * parts an `agentFor` chose, and before its profile's. Every extension's is asked at once; each may take up to 5s (a
   * server it has to start, say), and one that takes longer, or throws, adds nothing to that turn. Not for threads that
   * go without this extension; a profile's only for its own threads.
   */
  agentParts(add: (thread: AgentPartsThread) => AgentPartsAnswer | Promise<AgentPartsAnswer>): void
  /** Sign-in flows of this extension's own, carried as a provider's are. */
  auth: {
    /**
     * Run a sign-in flow for the client an action runs for (`to`: its context): the client hears it as `auth.event`
     * (and draws it with `SignInFlow`, from 'superego/ui'), answers its prompts with `auth.respond`, and stops it with
     * `auth.cancel`. It ends `done` when `run` resolves, `failed` with its error when it throws; cancelled, or this
     * extension torn down, `run`'s `flow.signal` aborts. Answers at once, with what the action answers (`{ flow }`).
     */
    flow(to: Pick<DaemonContext, 'notify'>, run: (flow: AuthFlow) => Promise<void>): { flow: string }
  }
  /**
   * This machine's settings, as an extension sees them: it reads any, and registers sections of its own. A section's
   * id is the extension's name (or `<name>.<more>`) and its keys are `<name>.<key>`.
   */
  settings: {
    register(section: SectionSpec): void
    get<T extends Json>(key: string): T
    /**
     * (API ^5.81) Take a setting of its own that no section declares any longer out of the settings: its value as it was
     * kept (undefined: none, or the default). For a setting moved elsewhere (a project setting, say), carried over once.
     */
    retire(key: string): Promise<Json | undefined>
    /**
     * Every section with its settings and values, as clients see them; a section drawn from a live value (`value`) with
     * that value, as it is now, as its `data`.
     */
    snapshot(): Promise<SettingsSnapshot>
    /** Something in the settings changed. */
    onChange(listener: () => void): void
  }
  /**
   * An action of this extension, named `<name>.<action>`: an intent clients dispatch by id, logged, offered in the
   * palette, and to the command line by its exposure. Define it with `defineAction`. Throw an `RpcError` for a clean error.
   */
  action(action: ActionDef<any, unknown, DaemonContext>): void
  /**
   * Run any action on this machine by id, as this extension (`settings.set`, another extension's): params checked first.
   * The user's consent isn't an extension's to give: a consent action (`secrets.set`, `profile.allow`, …), or setting
   * one that records consent, is refused (`consent`).
   */
  dispatch(id: string, params?: unknown): Promise<unknown>
  /** The actions on this machine, as data; `exposure`: only those offered to it (`cli`: what `superego do` runs). */
  actions(exposure?: Exposure): ActionInfo[]
  /**
   * Read a method on this machine by id, another extension's (`skills.list`), as a client calls it: params checked first.
   * Rejects when no extension set up here has it (one switched off, say).
   */
  call(id: string, params?: unknown): Promise<Json>
  /**
   * A read, named `<name>.<method>` (given whole, as actions are): a plain request clients `call`, for data a pane or list shows. Not logged, not in
   * the palette. `params`, when given, is checked (and coerced) first. `expose` (API ^5.109): `['cli']` lets `superego call`
   * run it, for one that only reads and spends nothing; left out, the command line refuses it.
   */
  method<S extends JsonSchema | undefined = undefined, R extends Json = Json>(
    name: string, run: (params: S extends JsonSchema ? Static<S> : Record<string, unknown>) => R | Promise<R>, options?: { params?: S; expose?: 'cli'[] },
  ): void
  /** A live value named `<name>.<key>`, starting at `initial`. Every watcher hears every change. `expose` as `method`'s, for `superego get`. */
  value<T extends Json>(key: string, initial: T, options?: { expose?: 'cli'[] }): LiveValue<T>
  /**
   * A live value named `<name>.<key>` kept in scopes (a thread's id, say), each `initial` until set: a watcher of one
   * scope hears only its changes. For anything per thread, rather than a value holding every thread's by its id.
   * A `thread` data view (`view`) reading it shows each thread its own scope. `expose` as `method`'s, for `superego get`.
   */
  scopedValue<T extends Json>(key: string, initial: T, options?: { expose?: 'cli'[] }): ScopedValue<T>
  /**
   * A key of this extension's own in profiles (`mcpServers`, say: a word in camelCase, not one of the core's), its
   * value any JSON: checked as a profile loads (`check`; a problem fails the load), merged over `extends` (`merge`), and
   * told where profiles are listed (`brings`: `ProfileInfo.brings`, by `title`). The extension reads it from a
   * thread's profile (`agentParts`' `profile.spec[key]`, a `starting` hook's `draft.profile`). A bundled extension's
   * only; for profiles loaded while it's set up.
   */
  profileKey(key: string, spec: ProfileKey): void
  /**
   * (API ^5.41) A project setting of this extension's own (`lead`, say: a word in camelCase, not the core's `profile`
   * or `worktrees`): what it's called (`title`, `description`) and the JSON schema its value takes, which
   * `project.update` checks it against. Read it from a project's `settings` (`projects.get`, a `starting` hook's
   * `draft.project`). Gone with the extension. (API ^5.54) `machine`: each machine has its own, kept in step with the
   * others as a project's settings are, so a machine knows every machine's: read from a project's
   * `machineSettings[<machine id>]`, set this machine's with `projects.update(id, { here })`. (API ^5.66) Declared
   * again, it replaces the one before (its choices as they change: an `anyOf` of constants, each shown by its `title`);
   * what it returns withdraws it. (API ^5.81) `profile` rather than `schema`: a profile, by name, picked from those
   * there are for the project's folder on the machine (unset shown as `nullLabel`); not checked against them, as
   * another machine's may differ.
   */
  projectSetting(setting: ProjectSettingSpec): () => void
  /**
   * (API ^5.41) This machine's projects: those the user made (New project, `superego project add`), repositories
   * with a committed `.superego/project.json`, and (API ^5.46) another machine's joined by an exact remote
   * (`Project.joined`). The same project (id) on several machines is kept in step: an `update` here reaches every
   * machine that has it. `get` refuses one that isn't (`not_found`); `of` finds the one a folder belongs to (its
   * repository's main checkout, else the folder, among a project's paths); `update` renames it, gives it an icon, or
   * sets its settings (null: unset), as `project.update` does, and (API ^5.54) this machine's own (`here`, those
   * declared with `machine`), which no other machine's change overrules; the core's `profile` setting (`PROJECT_PROFILE_SETTING`)
   * is the profile its new threads start with, a name or false for none. A project's conversation on each machine
   * (`Project.conversations`) is the core's: a top-level thread on its conversation profile becomes it as it starts or
   * runs while its machine names none that's live; `update`'s `conversation` names this machine's (null: none). `onCreated` hears each one made on this
   * machine (not one found by its project file or joined), for as long as the extension is set up.
   */
  projects: {
    list(): Project[]
    get(id: string): Project
    of(dir: string): Promise<Project | undefined>
    update(id: string, patch: { name?: string; icon?: string | null; settings?: Record<string, Json | null>; here?: Record<string, Json | null>; conversation?: string | null }): Promise<Project>
    onCreated(listener: (project: Project) => void | Promise<void>): void
    /** (API ^5.99) Hear every change to them (one made, renamed, joined, removed, a setting): read `list` again. */
    onChange(listener: () => void): void
  }
  /**
   * (API ^5.102) The tool calls parked on a signal of this extension's (`defineSignal`, named `<name>.<signal>`): a tool that waits for something
   * outside it returns `{ kind: 'sleep', signals: [signal.key(…)], checkpoint }` rather than waiting in `execute`, and
   * runs again once `signal` wakes its call, `api.readSignal` having the value. Parked, a call and its answer outlive
   * the daemon: those from before a restart are listed from the start. `changed` hears each call's checkpoint as it
   * parks and as it stops waiting (answered, or its run stopped). A call in another kind of agent's turn (Claude
   * Agent's) can't park: `canPark` tells.
   */
  parked<C extends Json, T>(signal: SignalToken<T>, changed: (checkpoint: C) => void): ParkedCalls<C, T>
  /** Say a thread needs the user (it shows as blocked) while `contribute` returns something for it. */
  status(contribute: (threadId: string) => StatusContribution | undefined): void
  /** Something `status` depends on changed: recompute and tell clients. */
  invalidate(): void
  /**
   * Add to (or change) what each message sent to a thread gives its agent, before the turn starts: the instructions of a
   * skill it names, say. Transforms run in the order they were registered, each given what the one before returned;
   * not for threads that go without this extension, and a profile's only for that profile's threads. Every message is
   * a user's or another thread's (thread tools); tool results aren't. A transform that throws fails the send.
   */
  beforeSend(transform: SendTransform): void
  /**
   * (API ^5.16) Say what a mention of `kind` names (`@<kind>:<id>`, as its UI half's `composer.mention` offers them):
   * the Mentions extension asks `resolve` for each one a message sends, and tells the agent what it said in the block
   * that goes with the message, a line each (`@canvas:x is a canvas: <what resolve said>`); the window draws those as
   * links. Answering nothing leaves the mention as written. Asked for threads that don't go without this extension (a
   * profile's: its own threads), and given 2s: a slower answer, or a throw, counts as nothing (logged). `kind` is
   * lowercase letters, digits and dashes; one resolver of each among the app's extensions and each profile's, and not
   * `thread`, `file` or `folder`. `options.noun` (API ^5.23): what one is called, in the agent's line in its place
   * (`'pull request'`: `@pr:acme/app#7 is a pull request: …`), a few words with no colon, comma or full stop; the kind
   * itself unless given.
   */
  mention(kind: string, resolve: MentionResolve, options?: { noun?: string }): void
  /**
   * (API ^5.16) The resolver of `kind` that `thread` has (its profile's first, else the app's): undefined where there's
   * none. Asked, it answers within 2s, a late or failing answer as undefined (logged). For an extension that reads
   * mentions (the Mentions extension's). Its `noun` (API ^5.23): what one is called, as `mention` was given it.
   */
  mentionResolver(kind: string, thread: ThreadInfo): (((mention: Omit<MentionTarget, 'kind' | 'thread'>) => Promise<string | undefined>) & { noun?: string }) | undefined
  /**
   * Byte streams of kind `<name>.<kind>` that clients open (the protocol's channels: base64 chunks within credit the
   * receiver grants, behind every control message): a terminal's output and keystrokes, say. `accept` gets each one and
   * the params it was opened with, and throws (an `RpcError`) to refuse it; read with `channel.onData` (set before it
   * returns), write with `channel.write`. A channel ends with its connection. The window opens one with `channel` from
   * 'superego/unstable'.
   */
  channel(kind: string, accept: ChannelAcceptor): void
  /**
   * A view drawn from data, named `<name>.<view>`: the window draws its blocks (`Block[]`, the schema agents draw with:
   * text, a list, a table, inputs, buttons that run this extension's actions on this machine) with its own components,
   * so no UI code ships, and a remote machine's or a project profile's needs no allowing. Its blocks come from a live
   * value of this extension's or a method of its (see `DataView`); every window checks them as they land and draws a
   * view that fails the check as its first error (`blockErrors(blocks, { by: 'extension', extension, thread })` says
   * what, for a test). A profile's fit only the places that show a thread, and only its own threads; but a `window` view
   * of the user's own profile's (not a project's) is the window's, a sidebar too, while the profile is loaded.
   */
  view(id: string, view: DataView): void
  /** Take part in threads' lives: see ThreadHooks. `S`: the state its `starting` gives a thread (`state<S>()`). */
  thread<S extends Json = Json>(hooks: ThreadHooks<S>): void
  /**
   * This extension's state with each thread, kept under its name (`starting` can give a new thread its first).
   * `publish`: also a scoped live value named `key` (`<name>.<something>`), each thread's state in its scope, for the UI
   * to watch (`useValue(machine, key, { scope: thread.id })`): read from the thread when a scope is first watched, told
   * every change made through this state, and let go of once nobody watches it. Asked for once. What a scope reads:
   * - null: not read yet, or nobody publishes it there (this extension is off on that machine, or isn't there; ask
   *   `has(machine, 'ext:<name>')` to tell);
   * - `empty`: read, and the thread has no state of this extension's (none yet, or it was set to undefined), or isn't
   *   a thread there;
   * - else the thread's state.
   * A read that fails is logged under the key, and the scope stays unread. Its `expose` as `method`'s, for `superego get`.
   */
  state<T extends Json = Json>(options?: { publish?: { key: string; empty: T; expose?: 'cli'[] } }): ThreadState<T>
  /**
   * What clients are told about each thread, as `ThreadInfo.facts[<name>]`: small, and worked out from the thread's
   * state (this extension's) whenever its info is (`invalidate()` when something else it reads changed). Not for
   * threads that go without this extension, as for hooks. Nothing for undefined; a throw is logged and counts as nothing.
   */
  facts<T extends Json = Json>(describe: (thread: { id: string; state: T | undefined }) => Json | undefined): void
  /**
   * Count what waits on the user in each thread besides its own status (a decision put to them, a stalled or failed
   * lane): the core sums every extension's count into the thread's `facts.waiting` (`WAITING_FACT`), which a row's word
   * reads with the thread's unread. Worked out from the thread's state (this extension's) whenever its info is, as
   * `facts` are (`invalidate()` when something else it reads changed). A whole number; undefined or 0 for none. Not for
   * threads that go without this extension. A throw is logged and counts as nothing.
   */
  waiting<T extends Json = Json>(count: (thread: { id: string; state: T | undefined }) => number | undefined): void
  /**
   * Say a thread is quiet (`ThreadInfo.quiet`): how its runs end isn't the user's to look at, as someone else hears it
   * (thread-reports' child working for its parent). Its finishing or failing isn't unread then, nor notified; its
   * needing the user still is. Worked out from the thread's state (this extension's) whenever its info is, as `facts`
   * are (`invalidate()` when something else it reads changed). Not for threads that go without this extension. A throw
   * is logged and counts as not quiet.
   */
  quiet<T extends Json = Json>(describe: (thread: { id: string; state: T | undefined }) => boolean): void
  /**
   * Say in a line what a thread's run did, once it ends: its `done` status carries it (`msg`), and a notification says
   * it. Given the run's tool calls and its answer (see `RunRecord`); answer nothing to leave it to others. The first to
   * answer wins, in the order extensions were set up, as plain text cut to about 100 characters; with none, the answer's
   * first sentence. Not for threads that go without this extension. Quick, without side effects.
   */
  recap(describe: (run: RunRecord) => string | undefined): void
  /**
   * Hear each tool call a thread's agent makes, once it ends (errors too: a refused or interrupted call). Read-only:
   * the run doesn't wait for it, and it can't change the result. A throw (or a rejection) is logged. Not for threads
   * that go without this extension; a profile's only for its own threads.
   */
  toolCalls(watch: (record: ToolCallRecord) => void | Promise<void>): void
  /**
   * An agent kind's (`agentKind`): tell `toolCalls` of a call its own agent made, once it ended, for the calls its runner
   * doesn't run through Superego's tool round (Claude Code's own Bash, Read…), so they're heard as a Superego thread's
   * are. Name and arguments as its transcript has them: Superego's own where the tool is the same (`bash` with its
   * `command`, `read` with its `path`). Throws for a thread that isn't of one of this extension's kinds.
   */
  reportToolCall(record: ToolCallRecord): void
  /**
   * Choose a thread's agent, from this extension's state with it (no `id` yet while it's made; the state its `starting`
   * gave). Its instructions hold only while it answers. The first chooser to answer wins, in the order extensions were
   * set up; a profile's only for its own threads. Called often, so quick and without side effects; a throw is logged
   * (once) and counts as no answer.
   */
  agentFor<T extends Json = Json>(choose: (thread: { id?: string; state: T | undefined; profile?: ProfileRef }) => AgentChoice | undefined): void
  /** The app's extensions on this machine (not profiles'), as Settings → Extensions & MCP has them: switched on or off, now. */
  extensions(): ExtensionEntry[]
  threads: {
    /**
     * The threads in use, newest first; `archived`: those put away instead; `hidden`: those no list shows instead.
     * `mine` (API ^5.40; a profile's half only): just those of the profiles that have it, its own and those that have
     * it through `extends`, rather than by a profile's name, which a profile extending it changes. Since ^5.47, told by
     * their profile.ts, loaded yet or not (archived threads' too); before, only profiles loaded. Snoozed threads run on,
     * and are listed with the rest; `snoozed` (API ^5.85): only those (true), or none of them (false).
     */
    list(options?: { archived?: boolean; hidden?: boolean; snoozed?: boolean; mine?: boolean }): Promise<ThreadInfo[]>
    /** One thread (archived ones too); `not_found` when there's none. */
    get(id: string): Promise<ThreadInfo>
    /** The thread's conversation, to submit, write entries, or watch. */
    conversation(id: string): Promise<Conversation>
    /** The thread a conversation belongs to: subagent conversations map to their top thread. */
    of(conversationId: number): string | undefined
    /**
     * The folder on this machine where a thread keeps its files (what was attached to its messages, images it showed):
     * every client reads a file in it with `file.read`, as it does one in the thread's own folder.
     */
    attachments(id: string): string
    /**
     * Start a thread, as `thread.start` does (its `starting` hooks too): `parent`, a thread's own child (a hidden
     * one's shows top-level, as no list has its parent); `hidden`, in no list, and this extension's (`owner`). A hidden
     * thread has no profile, and takes no messages while the extension that made it is off, or goes without it. Find
     * it again by its `owner` in `list({ hidden: true })`: its facts aren't there while the extension is off.
     */
    start(params: Omit<NewThread, 'conversation' | 'place' | 'requestId'> & { hidden?: boolean }): Promise<ThreadInfo>
    /**
     * Send a thread a message, as a user would; when it's working, `whenBusy` says how (default: after this run).
     * `exposure`: whom for, when an action of this extension's sends it on a client's behalf (its context's `exposure`).
     * `from`: the thread it's from, when one thread writes another: since ^5.47 the agent reads it signed with that
     * thread's name (`From [title](thread:<id>):`, before `text`), so pass the bare words; a window shows whose instead.
     * Both are kept with the message (`answering`), and send transforms see them. `context` (API ^5.21): what goes with the words for the agent alone (the user sees the
     * words), after send transforms. `wake` (API ^5.21): it's sent unattended (by a clock, not relaying anyone's words
     * now), so it counts in the thread's wake budget (`WakeBudget`): past it, it isn't sent, and it answers why
     * (`Woken.held`) for the extension to say. `attachments` (API ^5.49): files sent with it (base64), as a window's
     * are: each kept in the thread's folder (`attachments`), an image given to the model as an image too. `failed` (API
     * ^5.74): it says something failed (a child's report that it errored), as a notice's `failed` does.
     */
    send(id: string, text: string, options?: { whenBusy?: 'steer' | 'followUp'; exposure?: Exposure; from?: string; context?: string; wake?: boolean | WakeBudget; attachments?: Attachment[]; failed?: boolean; key?: string }): Promise<Woken>
    /**
     * (API ^5.99) Whether a message (or notice) went to a thread under this `key` of the extension's, or a message under a
     * request's id (`OutgoingMessage.requestId`). Given a `key`, `send` and `notice` say one thing once, restarts too.
     */
    sent(id: string, key: string): Promise<boolean>
    /**
     * (API ^5.99) What the message sent to a thread under a request's id (`OutgoingMessage.requestId`) says, all of it as the
     * agent has it: undefined until it's in the thread. For what's to happen only once a very message is.
     */
    message(id: string, requestId: string): Promise<string | undefined>
    /**
     * (API ^5.17) Tell the user something in a thread without starting a run (`ThreadNotice`): an entry in its transcript
     * from this extension (the window names it), which makes the thread unread and notifies as a finished run does, its
     * `text` saying why. Its agent is told it with the next turn (as context, not as the user's words): at once when
     * the thread is idle, else where its run can next take it, which is when the entry shows. `archived` for an
     * archived thread. `wake` (API ^5.18) starts its run on it too. Its words are framed as a notice (a tag in them
     * defused), but others' words (a pull request's title, a comment) are best left to a tool that quotes them. A wake
     * counts in the thread's wake budget (`WakeBudget`); past it, the notice is shown without waking the agent, saying
     * why, and it answers that (`Woken`).
     */
    notice(id: string, notice: ThreadNotice): Promise<Woken>
    /**
     * How the message a tool call answers came (`MessageOrigin`: `{}` for a window's user's), by the call's
     * conversation and id, as a tool's `execute` has them: the input before the model's message that made the call,
     * not whichever is newest (the user may write while another's turn runs). A user-role message nobody sent (a
     * compaction's summary, a reset's handoff, a continuation) is passed over. Undefined when the call or an input
     * before it isn't found in the thread's newest few hundred entries, or the conversation isn't a thread's own (a
     * subagent's): a guard refuses then.
     */
    answering(conversationId: number, callId: string): Promise<MessageOrigin | undefined>
    /**
     * `reader` read a thread as `read` says it stood (thread_read's info, taken before it read the answer): not looked
     * up again, so a run the thread finished since isn't counted read. Kept, in memory, only when `reader` is its
     * parent and it wasn't working: see `parentRead`.
     */
    noteRead(reader: string, read: Pick<ThreadInfo, 'id' | 'activeAt' | 'status'>): Promise<void>
    /** Whether its parent has read it (`noteRead`) as it stood at `thread.activeAt`, or later: a report of it can go unsaid. */
    parentRead(thread: Pick<ThreadInfo, 'id' | 'activeAt'>): boolean
    /** Its last answer, as text, if it has one. */
    lastAnswer(id: string): Promise<string | undefined>
    /**
     * Wait until it isn't working: its run ended, or it needs the user (`blocked`), whatever extensions it goes without.
     * At once if it isn't working now. Its info then; with `signal` aborted, as it is then.
     */
    idle(id: string, options?: { signal?: AbortSignal }): Promise<ThreadInfo>
    /**
     * (API ^5.40) The tool call it's in now, as its transcript shows it running: the tool's name, what it's on (a
     * command's first line, a path, a URL, an id or a title, when its arguments have one), and since when (ms, as this
     * daemon first saw it running). Undefined while it isn't running a tool (thinking, writing, idle). For any kind of
     * agent whose turn shows its calls running (Superego's own, Claude Agent's).
     */
    activity(id: string): Promise<ThreadActivity | undefined>
    /**
     * Its newest transcript entries, newest first (`limit`, default 20), none from before it was cleared: what it's doing
     * now, say. pi-durable's `EntryRecord`, which isn't part of the stable API: its shape may change with pi-durable.
     */
    entries(id: string, limit?: number): Promise<readonly EntryRecord[]>
    /**
     * Put it away (its `archiving` hooks may refuse); `whenIdle`: once its run ends, kept across restarts (a thread
     * archiving itself), its notes then said in the thread as Superego's own note (`superego.note`).
     */
    archive(id: string, options?: { whenIdle?: boolean }): Promise<{ notes: ArchiveNotes }>
    /**
     * Title it (`thread.rename`): a project's conversation after what it's on, say. Not one the user titled (renamed
     * from a window or the command line): theirs stays, and it answers false.
     */
    rename(id: string, title: string): Promise<boolean>
    /** Bring it back from the archive (its `unarchiving` hooks may refuse). */
    unarchive(id: string): Promise<void>
    /**
     * Start it over: its run stopped and a new context, its transcript starting after this (clients watching it watch
     * again), its panes closed. The thread, its title and its state stay.
     */
    clear(id: string): Promise<void>
  }
  /** The profiles on this machine, as threads start with them. */
  profiles: {
    /**
     * (API ^5.40) The profile a new thread in `cwd` starts with when it names none (`profile.default`: the project's
     * pick, else the user's, else one named `default`), or undefined for none. `mine`, for a profile's half only:
     * whether that profile has this half (it, or one it extends, lists it), so an orchestrator doesn't start another
     * of itself. Told by the profiles' profile.ts alone, nothing loaded (^5.47).
     */
    defaultFor(cwd: string): Promise<(ProfileRef & { mine?: boolean }) | undefined>
    /** (API ^5.47) The profile `name` a thread in `cwd` would start as (the project's before yours), with `mine` as `defaultFor` has it; undefined when there's none. */
    find(cwd: string, name: string): Promise<(ProfileRef & { mine?: boolean }) | undefined>
    /**
     * (API ^5.106) As `find`, but loads that one profile (running its code), for the `agents` its threads may run on and
     * the extensions it goes `without`, those of one it extends included. Throws when it isn't allowed or doesn't load.
     */
    resolve(cwd: string, name: string): Promise<(ProfileRef & { mine?: boolean; agents: string[]; without: string[] }) | undefined>
  }
  /**
   * (API ^5.96) Offer a place to start a thread, besides the machines there are: "New cloud VM" (`PlaceSpec`). Listed
   * where the user picks a machine for a thread; picking it is theirs alone. For as long as the extension is set up: a
   * start under way waits for it to be back.
   */
  place(spec: PlaceSpec): void
  /**
   * The other machines this daemon reaches (its `machines.json`, the list the app and `superego machines` keep), a call
   * to one of them (its methods and actions as a client calls them: `thread.list`, `thread.start`, …), and the list
   * itself to change. None when the daemon reaches no others; changing the list then is refused.
   */
  machines: {
    /** The machines it reaches, by id. */
    list(): MachineEntry[]
    /** Call a method or dispatch an action on `machine`, by its id. */
    call(machine: string, method: string, params?: unknown): Promise<unknown>
    /**
     * Add one: reached with ssh (`target`, `user@host` or a Host of `~/.ssh/config`; `command`, what runs there instead
     * of Superego's own), or `via` any command piping stdio to it. The daemon and the app link to it on their own.
     * With `via` or `command` it's refused (`consent`): running a command to reach one is the user's to allow.
     */
    add(machine: MachineDraft): Promise<MachineEntry>
    /** Change one, by id: its name (`label`), whether it's linked to (`enabled`), or how it's reached. */
    update(id: string, patch: MachinePatch): Promise<MachineEntry>
    /** Take one off the list, by id. */
    remove(id: string): Promise<void>
    /**
     * (API ^5.96) Own the machines this extension adds with a `kind`: how they're run (`MachineOwner`). Only this daemon
     * links to those, and `update` and `remove` refuse them (`owned`): the core changes and removes them, as the user asks.
     * Once per extension. `claim`: machines it added before it could say so, each by its id and the `target` it wrote
     * down as it added it, and its `kind`; one that isn't on the list with that target is left alone, and said.
     */
    own(owner: MachineOwner, options?: { claim?: MachineClaim[] }): void
    /**
     * (API ^5.96) Let one of its machines rest: its threads' copies here are brought up to date, every link to it is let go,
     * and it's stopped (`MachineOwner.stop`). Refused (`busy`) while a thread there works or waits on the user, or once the
     * user writes to one as it settles: it stays up. Resolves once nothing links to it; stopping it is seen to until it's done.
     */
    sleep(id: string): Promise<Slept>
    /** (API ^5.96) Start a sleeping one and stop it again at once, linked to by nothing: for a provider that deletes what's unused. */
    refresh(id: string): Promise<void>
    /**
     * (API ^5.65) git between a project's checkout here and its checkout on `machine` (by id), over that machine's ssh
     * (its link's login): refused for one reached `via` a command (`unsupported`) and one not connected now. The folder
     * there is one that machine says is the project's (`project.get` there; `not_found`, with how to add one, when it
     * has none); `here` and `there` pick among several. A failing git is `git_failed`, with what git said.
     */
    git: {
      /**
       * This machine's main branch of the project (the branch its checkout here is on: committed work, pushed or not)
       * copied into the checkout there as `refs/superego/mirrors/<this machine's daemon id>/main` (`ref`), forced, so
       * work there starts from it (a worktree's `base`) and rebases onto it. (API ^5.67) Named by the daemon's id, not
       * the machine's name: renaming this machine doesn't move it, and it's no remote's or other machine's. Nothing
       * there is checked out or moved.
       */
      mirror(machine: string, at: GitPlaces): Promise<GitMirror>
      /**
       * A branch of the checkout there, fetched (forced) into a ref of this fetch's own here (API ^5.67:
       * `refs/superego/lanes/<its daemon id>/<branch>@<attempt>`): to land it. Drop it once done; one a daemon ending
       * left behind is swept before its next one's first fetch.
       */
      fetch(machine: string, at: GitPlaces & { branch: string }): Promise<GitFetched>
    }
    /**
     * (API ^5.66) Follow `machine`'s threads (by its id), as a window's list does: `listener` gets them (hidden ones left
     * out) at once and as they change, and `null` while the machine can't be reached; they come again once it's back.
     * Until what this returns is called, or the extension is torn down. For what must hear another machine's change at
     * once (a lead's lanes there), rather than reading it now and then.
     */
    watchThreads(machine: string, listener: (threads: ThreadInfo[] | null) => void): () => void
  }
  /**
   * (API ^5.33) Ask a model once, outside any turn: `system` and `prompt` in, its answer's text out (`Completion`: the
   * text, trimmed; the model that wrote it, `provider/model`; whether it ran out of tokens). For a side task the
   * window or a hook wants done (suggestions, a summary, grouping a diff's changes), not for talking to the thread's
   * agent: the thread sees nothing of it.
   *
   * `tier` picks the model: `quick` (the default), the Quick model the user set in Settings → Models & Providers → Model, else a light model
   * (Haiku, Flash, mini) of the thread's provider, else the thread's own; `thread`, the thread's own model. `thread`:
   * the thread it's for, whose model the pick starts from; none, this machine's default. (API ^5.58) `fallback: false`:
   * a `quick` one never falls back to the thread's own model, rejecting `no_model` instead. A replayed model (a test's
   * script) is refused, as a side call would take the answer its script has for a turn.
   *
   * Cut off by `signal`, by this extension's teardown, or after `timeout` ms (60s quick, 180s thread). Rejects with an
   * `RpcError` whose `kind` says why: `cancelled`, `timeout`, `no_model` (nothing signed in), `scripted` (a replayed
   * model), `rejected` (the provider refused its credentials), `model_failed` (anything else the provider said).
   */
  complete(request: CompletionRequest): Promise<Completion>
  /**
   * (API ^5.101) The model `complete` would ask for the same `thread`, `tier` and `fallback` now, as `provider/model`,
   * asking it nothing: to say which before the user spends its tokens, or to keep an answer by it. Rejects `no_model`
   * as `complete` would, its message saying why.
   */
  completeModel(request: CompletionModelRequest): Promise<string>
  /**
   * (API ^5.24; any extension but a profile's) The page of a thread's Browser pane, in the app on this computer that shows it,
   * to drive with DevTools commands (`PAGE_COMMANDS`; script in worlds the session makes, or for a value in the page's
   * own, on a page on this computer or its network). The app holds the rules: local pages, and the sites the user let
   * the agent use (a page or frame of another is refused, `site_not_allowed` with `{ site }`: ask the user, then
   * `allow`); files for a file field only from the thread's folder, and beyond this computer only as the user says,
   * each time (`allowUpload`); and the user's take-over, which ends the session (its `signal` aborts, `reason.kind`
   * `taken_over`) until they hand the page back. Throws an `RpcError` saying why there's no page (`PageErrorKind`).
   * Sessions still held are let go of at teardown. `capture` (API ^5.49) is every extension's, a profile's too.
   */
  pages: {
    attach(pane: { thread: string; pane: string }): Promise<PageSession>
    /**
     * (API ^5.49; any extension, a profile's too) A still of a web page, as `thread`'s agent may see it: `url` (the
     * thread's machine's address: its `localhost` is its own) loaded on a page of its own that no window shows, laid out
     * at `width`×`height` CSS pixels (1280×800), in `scheme` (`prefers-color-scheme`; the page's own default unless
     * given), drawn at `scale` (1), once it has loaded and come to rest, or as it is after `timeout` ms (15s, at most 60s).
     * A PNG (base64), its size in pixels, and the address it ended at. Taken by one of the user's Superego apps (the most
     * recently used), in the session of the thread's Browser panes (their sign-ins), under the same rules: the page and
     * every frame in it local to the thread's machine, or of a site the user let the agent use in the thread (else
     * `site_not_allowed` with `{ site }`); `no_page` when no app is open, `failed` when the page didn't load.
     */
    capture(thread: string, request: { url: string } & Partial<Omit<PageCaptureRequest, 'url'>>): Promise<PageCapture>
    /**
     * End the user's take-over of `pane`'s page: they handed it back, or said to go on. True once the app where they have
     * it says they no longer do. False: no app here has it as theirs; one that isn't connected may. Rejects (`no_page`
     * with no app open, else the app's own failure) when that isn't known: they may still have it, so don't go on as if
     * they hadn't.
     */
    handBack(thread: string, pane: string): Promise<boolean>
    /**
     * (API ^5.104) Hear of the pages the user has, as the apps say (`PageTaken`), until teardown: asked now, and as each
     * connects, so one said by none isn't known to be theirs, nor to be free until its computer's app is back
     * (`known`).
     */
    onTaken(listener: (told: PageTaken) => void): void
    /** (API ^5.25) Whether the agent may use a page at `url` in `thread`, and the site to ask the user about if not. */
    site(thread: string, url: string): Promise<PageSite>
    /**
     * (API ^5.25) The user let the agent use `site` in `thread`. Only ever what the user answered, in a way only they
     * can (a question in the thread a window or phone answers). In that thread alone: "Always allow" is said to the app
     * in its window (kept in Settings → App & CLI → Site permissions, for that machine's threads), never by a daemon.
     */
    allow(thread: string, site: string): Promise<void>
    /**
     * (API ^5.27) The user let `files` go into a page on `site` in `thread`, once: a file field's files beyond this
     * computer are refused until then (`upload_not_allowed` with `{ site, files }`: ask the user, naming both). Only
     * ever what the user answered, in a way only they can.
     */
    allowUpload(thread: string, site: string, files: string[]): Promise<void>
  }
}

/** How an image is fitted (`images.fit`): at most this wide and tall, its base64 at most `maxBytes`, JPEG at `jpegQuality`. Unset: 2000×2000, 4.5 MB, 80. */
export type ImageFit = { maxWidth: number; maxHeight: number; maxBytes: number; jpegQuality: number }
/** An image fitted (`images.fit`): its base64 and type, and the size it was scaled from and to, when it was. */
export type FittedImage = { data: string; mimeType: string; resized?: { from: { width: number; height: number }; to: { width: number; height: number } } }
