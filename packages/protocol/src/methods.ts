// The daemon's public method table. One place names every method, its params and its result; the daemon's dispatch,
// the typed client and (later) the CLI and schema are derived from it.
import type { ConversationView } from '@earendil-works/pi-durable'
import type { ActionInfo, ActionLogEntry, Exposure } from './actions.ts'
import type { ExtensionAbout } from './app.ts'
import type { ExtensionManifest } from './contract.ts'
import type { AuthEvent, CustomProviderInput, Json, SettingsSnapshot } from './settings.ts'
import type { Status } from './status.ts'
import type { MachineVersion } from './version.ts'
import type { PaneActRequest } from './pane-acts.ts'
import type { MachineKind, MachineQuestion, MachineSleep, PlaceDescription, PlaceInfo, PlaceQuery, ThreadCopy, ThreadPlace } from './away.ts'
import type { PaneCheckpoint, PaneCheckpointResult, PaneCheckpointWrite, WindowView } from './pane-resume.ts'

/**
 * The protocol's generation. It changes only for a break no feature flag can bridge; a daemon and client of different
 * generations refuse each other. Within one, the core's methods and features only grow (`RELEASED` in released.ts holds
 * what was released, and a test keeps it there), each feature added since the generation began announced in `FEATURES`. Not the extension API
 * (`EXTENSION_API`) nor the release (`MachineVersion`): see the skill's lifecycle topic (packages/cli/skill/lifecycle.md),
 * "Versions and compatibility".
 */
export const PROTOCOL_VERSION = 2

/**
 * A line in a thread's transcript that isn't the conversation's: an entry of this kind, its data a `Note`. Superego's
 * own (`{ text }`) are for the user, not the model; an extension's (a notice, `threads.notice`) say whose they are
 * (`by`), and carry what the agent is told of them, as a user-role message nobody sent (`model`), unless the extension
 * said not to.
 */
export const NOTE_ENTRY = 'superego.note'

/**
 * A note's data (`NOTE_ENTRY`): what it says (Markdown, a line or a few). A notice, an extension's (`threads.notice`),
 * also says whose it is (`by`, the extension's name), may be drawn by that extension's entry component for `kind` (given
 * `data`) instead of as text, and has buttons (`actions`). `wake`: it started the agent's run on it, as a message does;
 * `held`: it would have, but the thread's wake budget was spent (`WAKES_PER_HOUR`): why, in a sentence the window shows
 * under it. `quiet`: routine (a lane started from a queue, a machine back): it never makes the thread unread. `failed`:
 * it says something failed (a lane, a check, a process): never routine, so the thread is unread once its run ends,
 * whatever the agent said, and the window never folds it away.
 */
export type Note = { text: string; by?: string; kind?: string; data?: Json; actions?: NoticeAction[]; wake?: boolean; held?: string; quiet?: boolean; failed?: boolean }

/**
 * A thread's wake budget: extensions wake its agent unattended (a notice with `wake`, a `threads.send` with `wake`) this
 * many times an hour at most, all of them together; past it, a notice is shown without waking it (`Note.held`), and a
 * send isn't sent. An extension may hold one source of its wakes (a pull request) to fewer, within it.
 */
export const WAKES_PER_HOUR = 20

/**
 * A notice's button: what it says, and what pressing it does. `send`, sends the thread that message, as the user
 * ("Fix the failing checks"); `action`, dispatches that action (an extension's: `processes.restart`) with `params`, on
 * the thread's machine. `style`: `primary` for the one to press, `danger` for one that destroys.
 */
export type NoticeAction = { label: string; style?: 'primary' | 'danger' } & ({ send: string } | { action: string; params?: Record<string, Json> })

/**
 * An input to a thread's agent: an entry of this kind, with the model's user message as a plain one has it and `data`
 * saying how it came (`MessageOrigin`; `{}` for a window's user's). Every input is one: a user-role message of any
 * other kind (a compaction's summary, a reset's handoff, a continuation) wasn't sent by anyone.
 */
export const MESSAGE_ENTRY = 'superego.message'

/**
 * A `MESSAGE_ENTRY`'s `data`: how it came, and `context`, how many of its last blocks the agent alone was told (what
 * `threads.send`'s `context` gave it), which a window leaves out. `failed`: it says something failed (a child's report
 * that it errored; `threads.send`'s `failed`), as a `Note`'s does.
 */
export type MessageData = MessageOrigin & { context?: number; failed?: true }

/**
 * How a message to a thread came: `by` the extension that sent it (`threads.send`, `threads.start`'s prompt), `from`
 * the thread it was sent from (`thread_send`'s, a child's first message from its parent), `exposure` whom for when a
 * client ran it as the command line (`cli`) or an outside agent (`outside`). Empty for a window's user's.
 */
export type MessageOrigin = { by?: string; from?: ThreadId; exposure?: Exposure }

/**
 * Who a call is for, beyond the connection it came on: the thread whose agent's shell asks (`from`, as `hello` says it),
 * or the extension asking (its `dispatch`, `superego.machines.call`). Neither may give the user's consent.
 */
export type Caller = { from?: ThreadId; extension?: string }

/** A thread as a link in a message, `[its title](thread:<id>)`: what a window shows as one, and what agents are told to write. */
export const linkTo = (thread: Pick<ThreadInfo, 'id' | 'title'>) => `[${thread.title.replace(/[[\]]/g, '')}](thread:${thread.id})`

/**
 * What a message from another thread starts with, for the agent reading it: "From [its title](thread:<id>):". Sent with
 * `from` (`MessageOrigin`), a window says who it's from itself, and leaves this out (`unsigned`).
 */
export const signedBy = (thread: Pick<ThreadInfo, 'id' | 'title'>) => `From ${linkTo(thread)}:`

/** `text` without the `signedBy` line of thread `from` it starts with, if it does. */
export function unsigned(text: string, from: ThreadId): string {
  const start = text.trimStart()
  const mark = `](thread:${from}):`
  if (!start.startsWith('From [')) return text
  const end = start.indexOf(mark)
  // The title has no brackets (`linkTo`), so the sign ends at the first `]`.
  if (end < 0 || start.indexOf(']') !== end) return text
  return start.slice(end + mark.length).trimStart()
}

/**
 * What a daemon of this build offers beyond what its generation began with, announced in `hello`. Clients check a
 * feature before using it, so an older daemon of the generation keeps working with a newer app (and the other way
 * round) for whatever both know. `thread-read`: the `thread.read` method. `forward`: `forward` channels, a TCP
 * connection to a port on its loopback (forward.ts). `image-read`: the `image.read` method, and transcripts whose images
 * come without their pixels (`ImageStub`). `file-locate`: the `file.locate` method. `pane-move`: the `pane.move` action.
 * `artifact-read`: the `artifact.read` method. `model-setup`: the `setup.probe` and `model.test` methods, and
 * `auth.signIn`'s `check`. `secrets`: the `secrets.set` action, and settings of type `secret`. `pane-resize`: the
 * `pane.resize` action, and the column widths kept with a thread (`ThreadInfo.width`, `Pane.width`). `relay-as`: the
 * `relay.as` method, so a call passed on from another machine is refused the user's consent as its caller is there. `file-create`: the
 * `file.create` action. `default-profile`: the `profile.default` and `profile.setDefault` actions, the
 * `profile.default` setting, and `noProfile` on `thread.start` and `thread.setProfile`. `pages`: it reads a client's `hello.features`, and may call a client that offers `pages` back
 * (`page.drive`, pages.ts), hearing its `page.event`s. `projects`: the `project.*` actions, the PROJECTS and
 * PROJECT_SETTINGS values, and `ThreadInfo.project`'s `id` and `icon`. `project-sync`: `project.records`, `project.join`
 * and `project.unjoin`, so a daemon reaching it keeps their projects in step (project-sync.ts), and a project's default
 * profile is its `profile` setting. `profile-ui-extends`: `profile.ui`'s entries are `ProfileUiEntry`s (a profile's UI
 * with that of the profiles it extends), and `profile.module` takes `from`. `project-icon`: the `project.icon` action, and
 * `image` on `project.create` and `project.update`. `thread-archived`: the `thread.archived` method, and
 * `ThreadInfo.archivedAt`. `project-machine`: each machine's own project settings (`Project.machineSettings`,
 * `project.update`'s `here`), `project.folder`, and `apart` on `project.create`. `parent-at`: `thread.start`'s `parentAt`
 * (a parent on another machine), kept as `ThreadInfo.parentAt`. `thread-activity`: the `thread.activity` method.
 * `project-folder-create`: `create` on `project.create` (the folder made first), and `project.folder` saying
 * `not_found` for a folder that isn't there but could be made, `invalid` with why for one that couldn't. `thread-fork`:
 * the `thread.fork` action. `withdraw-returned`: `thread.withdraw` answers what became of the message, and gives the
 * user's own back (`returned`). `project-clone`: the `project.clone` and `project.cloneTarget` actions, `originUrl` on
 * `project.folder`, and the `machine.projectsDir` setting. `project-delete-folders`: `deleteFolders` on `project.remove`
 * (also permanently delete the project's folder(s) on disk). `ui-problems`: the `extension.uiProblems` method, what a window says is wrong with
 * the extensions' UI, in `extension.inspect`. `thread-replace`: the `thread.replace` action for `/clear`.
 * `thread-snooze`: the `thread.snooze` and `thread.unsnooze` actions, `ThreadInfo.snoozed` and `unsnoozed`, and
 * `snoozed` on `thread.list` and `threads.watch`. `thread-model`: the `thread.setModel` action for changing a thread's
 * model and thinking within its agent kind. `thread-handoff-draft`: the `thread.handoffDraft` action for building an
 * editable sibling handoff without inference. `pane-layout`: the `pane.setLayout` action, and the pane layout kept with
 * a thread (`ThreadInfo.paneLayout`). `file-folders`: the `file.folders` action, the folders in a folder. `pane-view`:
 * `thread.send`'s `view`, what the sending window showed beside the thread (`PaneView`). `pane-acts`: it asks a window
 * drawing a pane to read or act in it (`pane.act`), answered by the `pane.answer` action (pane-acts.ts). `pane-resume`:
 * the `pane.resume` and `pane.checkpoint` methods, where a thread's panes were left (pane-resume.ts). `client-view`: the
 * `client.view` method, what a window shows beside a thread, by which acts in a pane go to the window the user is in.
 * `pane-claim`: a window takes an act (`pane.answer`'s `claim`) before doing it, and is asked by its own id
 * (`PaneActRequest.window`, `WindowView.window`); a checkpoint says what the pane showed (`PaneCheckpointWrite.shows`).
 * `start-once`: `requestId` on `thread.start`, `thread.replace` and `thread.handoff`, `thread.start`'s
 * `conversation: false` and `refused`, and `machine.quiesce`. `places`: `thread.start`'s `place`, the `place.*`, `job.*`,
 * `thread.where` and `thread.forget` actions, and the JOBS value (away.ts). `away`: machines an
 * extension owns (`MachineEntry.owner`), reached through this daemon alone, which may sleep: `machine.wake`,
 * `machine.keep` and `machine.delete`, copies of their threads (`ThreadInfo.copy`), the HELD value, and `relay` channels
 * to any machine it reaches. `home-ask`: the `home.ask` method, a process here asking the computer whose machine this is.
 * `superego-agent-model`: the `agent.superego` setting, the Superego agent's own model, and `ModelCatalog.superegoAgent`.
 * `cli-reads`: `extension.inspect` says what the command line may read (`ExtensionReport.reads`).
 */
export const FEATURES = ['thread-read', 'forward', 'image-read', 'file-locate', 'pane-move', 'artifact-read', 'model-setup', 'secrets', 'pane-resize', 'relay-as', 'file-create', 'pages', 'default-profile', 'projects', 'project-sync', 'profile-ui-extends', 'project-icon', 'thread-archived', 'project-machine', 'parent-at', 'thread-activity', 'project-folder-create', 'thread-fork', 'withdraw-returned', 'project-clone', 'project-delete-folders', 'ui-problems', 'thread-replace', 'thread-snooze', 'thread-model', 'thread-handoff-draft', 'pane-layout', 'file-folders', 'pane-view', 'pane-acts', 'pane-resume', 'client-view', 'pane-claim', 'start-once', 'places', 'away', 'home-ask', 'superego-agent-model', 'cli-reads'] as const
export type Feature = (typeof FEATURES)[number]

/** How a thread's panes are laid out beside it: `scroll`, side by side; `stack`, one tabbed column. */
export type PaneLayout = 'scroll' | 'stack'

export type ThreadId = string

/**
 * Deterministic, editable sibling handoff draft prepared from a thread's committed transcript (`thread.handoffDraft`).
 * Read-only: never mutates the source thread, never calls a model, and never transfers attachments, panes, browser
 * state, or vendor sessions.
 */
export type HandoffDraftResult = {
  /** Suggested title for the sibling thread. */
  title: string
  /** The source thread's working folder. */
  cwd: string
  /** Editable plain-text handoff message ready for the draft composer. */
  prompt: string
  /** Source thread metadata for the draft's disclosure banner. */
  source: {
    thread: ThreadId
    title: string
    /** Runtime label of the source thread ("Claude Agent", "Antigravity", "Superego"). */
    runtime: string
    /** Entry boundary when handing off from a specific message. */
    at?: number
  }
  /** Counts of items intentionally left out of the plain-text handoff. */
  omitted: {
    attachments: number
    images: number
    truncated: boolean
  }
}

/**
 * The thread fact the core keeps of what waits on the user in a thread besides its own status (`ThreadInfo.facts`):
 * a number, the sum of what extensions count (`superego.waiting`). A row's word reads it with the thread's unread.
 */
export const WAITING_FACT = 'waiting'

/**
 * A thread on a machine: `machine`, the daemon's own id (its hello's `machine.id`, stable across routes and restarts, as
 * projects and windows name machines), not a link's id in some `machines.json`.
 */
export type ThreadAt = { machine: string; thread: ThreadId }

/**
 * The tool call a thread is in now (`thread.activity`, an extension's `threads.activity`). `since`: ms, when its daemon
 * first saw it running: a call still running across a restart counts from the restart. `subject`: what it's on (a
 * command's first line, a path, a URL…), cut short; `command`: the call's `command` argument whole, every line of it,
 * when it has one (a shell's, a process's).
 */
export type ThreadActivity = { tool: string; subject?: string; command?: string; since: number }

/** A file's version, as the daemon sees it: when it last changed, and its size in bytes. */
export type FileVersion = { mtimeMs: number; size: number }

/**
 * An image as a transcript gives it to clients (`thread.watch`, `thread.history`): its kind and size, without its
 * pixels, which are read with `image.read` by where it is (`ImageRef`'s entry). Its size in pixels when its header says.
 */
export type ImageStub = { type: 'image'; mimeType: string; bytes: number; width?: number; height?: number }

/**
 * An image of a thread's, for `image.read`: a file it may read (`file.read`'s), or an image block of an entry of its
 * transcript, by the entry's id, the index of the message in its `model`, and the block's in that message's content.
 */
export type ImageRef = { path: string } | { entry: number; message: number; block: number }

/**
 * Why a snooze ended (`ThreadInfo.unsnoozed`): `needed`, the thread needed the user (a question, a failure, something new
 * to read); `time`, its `until` came; `user`, the user ended it (`thread.unsnooze`, a message, looking at it).
 */
export type SnoozeWoke = 'needed' | 'time' | 'user'

/** A thread, as its machine tells clients about it (`thread.list`, `useThreads`). */
export type ThreadInfo = {
  id: ThreadId
  title: string
  /** The folder it works in. */
  cwd: string
  /** When it was made, ms since the epoch. */
  createdAt: number
  /** When anything last happened in it: a message, or work going on. */
  activeAt: number
  /** The model its next turn runs with, by its id (`claude-opus-4-5`). */
  model?: string
  /** Whose `model` is: pi-ai's provider id (`anthropic`, `openai`). */
  provider?: string
  /** How hard `model` thinks (`low`, `high`): absent, it doesn't. */
  thinking?: string
  /** The model (`provider/model`) and thinking it chose itself, rather than following its profile or the machine's settings. */
  chosen?: { model?: string; thinking?: string }
  /**
   * Whose choice its model is: its own (`chosen`), an extension's that runs it (the Superego agent's), its profile's, or this machine's
   * settings. Absent while its profile hasn't loaded.
   */
  modelFrom?: 'thread' | 'extension' | 'profile' | 'machine'
  /**
   * For a thread of another kind of agent than Superego's own (an extension's: Claude Agent, Antigravity): which kind,
   * its title, what it says of itself where the model shows ("runs your Claude Code"), and its capabilities on this
   * thread (`capabilities`, for quiet status labels and remedies). Its `model`, `provider` and `thinking` are then as
   * that kind says them ("Claude Opus").
   */
  agent?: { kind: string; title: string; about?: string; capabilities?: AgentCapability[] }
  /** How full its context is, as its agent last said: the tokens in it, of how many fit. */
  context?: { tokens: number; max: number }
  /** What it has spent so far, in dollars, as the providers price it. */
  cost?: number
  /** The panes open beside it, and the one in front (none: the thread itself). */
  panes?: Pane[]
  /**
   * The id of the pane in front: where the user last was, in any window. A window takes it as it first shows the thread;
   * after that it follows only `paneAsked`.
   */
  pane?: string
  /**
   * (`pane-resume`) Counts the times a pane was brought forward on purpose (`pane.focus` from a command or an extension,
   * not a window's own: `quiet`): a window showing the thread brings it forward as this changes, and not as `pane` does.
   */
  paneAsked?: number
  /**
   * How wide its own column is, as the user left it (`pane.resize`): a factor of the window's width (0.42), so it's the
   * same proportion in any window. `width` beside its panes (or the mat), `lastWidth` alone (which, left as it is,
   * takes the row). Unset: the default.
   */
  width?: number; lastWidth?: number
  /** How its panes are laid out beside it (`pane.setLayout`): `scroll` or `stack`. Unset: follows the app default. */
  paneLayout?: PaneLayout
  /** The profile it runs with: one of the project's, or one of the user's. Absent: plain Superego. */
  profile?: ProfileRef
  /**
   * Where it belongs, on its machine: `root`, its repository's main checkout (worktrees included) or its folder; `id`
   * and `icon`, the project (`Project`) whose path that is, if one is. `name`: the project's, else the folder's.
   */
  project: { root: string; name: string; id?: string; icon?: string }
  /**
   * The thread that started it, if one did (an agent's thread_start, say): it hears from it (its reports), and it shows
   * nested under that one, where that one is listed. A hidden one's child (the Superego agent's) shows top-level.
   */
  parent?: ThreadId
  /**
   * The thread that started it from another machine (`NewThread.parentAt`): a lead's lane there, say. Never in `parent`,
   * which names a thread of this machine's; it hears from it as that machine pulls (thread-reports keeps it quiet here).
   */
  parentAt?: ThreadAt
  /** Put away: listed only with `archived`, readable, and taking no messages until unarchived. */
  archived?: boolean
  /** When it was put away, if it is (and was by a daemon that kept it: `thread-archived`). */
  archivedAt?: number
  /**
   * Snoozed (`thread.snooze`, `thread-snooze`): out of the list, listed only with `snoozed`, yet it runs on as ever (its
   * schedules, processes and watches with it), and takes messages. `at`, when; `until`, when it comes back by itself
   * (ms since the epoch), absent for one snoozed until it's needed. It comes back sooner the moment it needs the user (it
   * asks something, fails, or finishes with something new to read), when the user sends it a message or looks at it
   * (`thread.seen`), or with `thread.unsnooze`; never for a routine wake that ends without a word. Archiving it ends it.
   */
  snoozed?: { at: number; until?: number }
  /**
   * How its last snooze ended, until the user looks at it (`thread.seen`), writes to it, or it's snoozed or archived
   * again: `woke`, why (`SnoozeWoke`), and `at`, when.
   */
  unsnoozed?: { at: number; woke: SnoozeWoke }
  /**
   * The optional extensions it goes without: turned off on its machine, or left out by its profile. The window draws
   * none of their UI for it either. Absent: it has them all.
   */
  without?: string[]
  /** Left out of every list: an extension's own thread (an agent of its own), opened by id. */
  hidden?: boolean
  /** For a hidden thread, the extension whose it is: there whether that extension is on or off, unlike its facts. */
  owner?: string
  /**
   * What extensions say about it (their facts), by extension name: `facts.worktrees`, say. And the core's
   * `facts.waiting` (`WAITING_FACT`): how many things wait on the user in it besides its own status (a decision put to
   * them, a stalled or failed lane), as extensions count them (`superego.waiting`); a number over 0, else absent.
   * Absent: nothing.
   */
  facts?: Record<string, Json>
  /**
   * How its runs end isn't the user's to look at: someone else hears it (a child working for its parent, which gets
   * its report). It's never unread for finishing or failing; it still is when it needs the user. An extension says so
   * (`superego.quiet`).
   */
  quiet?: true
  /**
   * How its last run failed, while it stands so (looked at or not; not while it runs again): `too_large` when the request
   * was too large for its provider, which more of the same can't fix, else `error`; `times`, how many runs in a row
   * failed the same way (counted since the daemon started). Either, once stuck (`stuck`), is recovered from with
   * `thread.retry` (lean, or compacted first) or `thread.handoff`. Absent: its last run didn't fail.
   */
  failure?: ThreadFailure
  /** Sent lean (`thread.retry` with `lean`): only its newest images, and its old tool output cut short. */
  lean?: true
  /** The thread it continues (`thread.handoff`), and the one that continues it. */
  continues?: ThreadId
  continuedIn?: ThreadId
  /**
   * (`away`) It's shown from a copy on this computer: its machine sleeps, or is gone (`copy.ended`: an archived thread
   * that can't be unarchived). Absent, it's told by its own machine.
   */
  copy?: ThreadCopy
  /**
   * (`places`) A start that became a real thread, still listed for a window to go on to it once it lists that one:
   * where it is now. Such a one is in no count or menu.
   */
  movedTo?: ThreadPlace
  /** What it's doing: `idle`, `working`, `done`, `blocked` (on the user) or `error`, with a line saying more. */
  status: Status
}

/** How a thread's last run failed (`ThreadInfo.failure`). */
export type ThreadFailure = { kind: 'too_large' | 'error'; detail?: string; times: number }

/** Whether a thread's failure is one more of the same won't fix: its request too large, or the same failure again. */
export const stuck = (thread: Pick<ThreadInfo, 'failure'>) => Boolean(thread.failure && (thread.failure.kind === 'too_large' || thread.failure.times >= 2))

/**
 * What a machine has for running models, as its first-run setup shows it (`setup.probe`): whether a model works here
 * now (`usable`: the default model's provider is signed in), the providers signed in by a key in the environment (the
 * daemon's own, or its user's login shell's: `shell`), and the local model servers answering at their usual address,
 * with the models they list (`provider`: the provider already added for it).
 */
export type SetupProbe = {
  usable: boolean
  fromEnv: { provider: string; name: string; variable: string; shell: boolean }[]
  local: { id: string; name: string; baseUrl: string; models: string[]; provider?: string }[]
}

/** A model's answer to "Say hi" (`model.test`): which it was (`provider/model`, and its name), what it said, how long it took. */
export type ModelTest = { model: string; label: string; text: string; ms: number }

/** The models a machine can run, and the default a new thread gets there. */
export type ModelCatalog = {
  /** Every model that can be used here; `recommended`: one of the few its provider is best started on (setup lists them first). */
  models: { value: string; label: string; group: string; thinking: string[]; recommended?: boolean }[]
  default: { model?: string; thinking: string | null }
  /** The Superego agent's own model (the `agent.superego` setting); unset, it runs on the default. */
  superegoAgent?: string
  /**
   * The models shown first in a model menu, in the user's order (the `agent.favourites` setting; until it's set, the
   * default and each signed-in provider's preferred model). One that can't be used here says why (`unavailable`).
   */
  favourites?: { value: string; label: string; group: string; unavailable?: string }[]
  /**
   * Other kinds of agent a thread can run on here, an extension's each (Claude Agent), with the models each offers
   * (`<kind>/<model>`, as `thread.start` takes them). A thread started on one runs with a profile that picks that kind
   * (`profile`: the one it starts with when it's given none of that kind) for its whole life. `unavailable`: why its
   * models can't be picked now (not signed in, say).
   */
  agents?: AgentKindMenu[]
}

/**
 * How a capability of another kind of agent stands, for a thread (`ThreadInfo.agent.capabilities`) or before starting
 * (`AgentKindMenu.capabilities`).
 * - `supported`: verified or known to work here.
 * - `unsupported`: this agent kind or version doesn't have it (a structural gap → Limited).
 * - `offline`: expected to work, but its bridge or tool connection dropped or didn't connect (a live failure → Tools offline).
 * - `checking`: still being verified on this session.
 * - `permission_required`: blocked on a user permission or approval.
 * - `signed_out`: blocked because the vendor CLI isn't signed in.
 */
export type AgentCapabilityStatus = 'supported' | 'unsupported' | 'offline' | 'checking' | 'permission_required' | 'signed_out'

/** A remedy button offered for an agent capability gap. */
export type AgentCapabilityAction =
  | { label: string; kind: 'new-thread' }
  | { label: string; kind: 'details' }
  | { label: string; kind: 'action'; action: string; params?: Record<string, Json> }

/**
 * One capability reported by an agent kind (`ThreadInfo.agent.capabilities`, `AgentKindMenu.capabilities`).
 * Only features expected on an ordinary thread belong here (never separate surfaces like Home). When `extension` names
 * an optional extension, the daemon omits this capability for threads (or machines) where the user switched it off.
 */
export type AgentCapability = {
  id: string
  label: string
  status: AgentCapabilityStatus
  /** Optional extension this capability belongs to; omitted when the user disabled that extension. */
  extension?: string
  /** Plain explanation of what isn't available or why it's offline. */
  reason?: string
  /** Plain next step for the user. */
  remedy?: string
  /** Optional interactive remedy button. */
  action?: AgentCapabilityAction
}

/** Overall capability status derived from an agent's reported `AgentCapability[]`. */
export type AgentCapabilityState = 'healthy' | 'checking' | 'limited' | 'tools-offline' | 'signed-out'

export type AgentCapabilitySummary = {
  state: AgentCapabilityState
  /** Short quiet status word ("Limited", "Tools offline", "Checking…", "Signed out"); absent when healthy. */
  badge?: string
  /** Non-supported capabilities, ordered most urgent first (signed-out, offline, permission, unsupported, checking). */
  gaps: AgentCapability[]
}

const CAPABILITY_PRIORITY: Record<Exclude<AgentCapabilityStatus, 'supported'>, number> = {
  signed_out: 0,
  offline: 1,
  permission_required: 2,
  unsupported: 3,
  checking: 4,
}

/**
 * Derive the quiet label state and ordered gaps from an agent's reported capabilities.
 * Driven strictly by real capability gaps — never by `thread.agent` truthiness. An empty list or all `supported`
 * capabilities is `healthy` with no badge.
 */
export function summarizeAgentCapabilities(capabilities?: readonly AgentCapability[]): AgentCapabilitySummary {
  const gaps = (capabilities ?? [])
    .filter((c) => c.status !== 'supported')
    .sort((a, b) => CAPABILITY_PRIORITY[a.status as Exclude<AgentCapabilityStatus, 'supported'>] - CAPABILITY_PRIORITY[b.status as Exclude<AgentCapabilityStatus, 'supported'>])
  if (!gaps.length) return { state: 'healthy', gaps: [] }
  if (gaps.some((c) => c.status === 'signed_out')) return { state: 'signed-out', badge: 'Signed out', gaps }
  if (gaps.some((c) => c.status === 'offline')) return { state: 'tools-offline', badge: 'Tools offline', gaps }
  if (gaps.some((c) => c.status === 'unsupported' || c.status === 'permission_required')) return { state: 'limited', badge: 'Limited', gaps }
  return { state: 'checking', badge: 'Checking…', gaps }
}

/** A kind of agent as a model menu offers it: its group's title and description, its models, and the profile it starts with. */
export type AgentKindMenu = {
  kind: string
  title: string
  description?: string
  profile: string
  models: { value: string; label: string; thinking: string[] }[]
  unavailable?: string
  /** Known capabilities of this agent kind before starting a thread, for quiet status labels in model menus. */
  capabilities?: AgentCapability[]
}

/**
 * A pane: a view beside a thread (a diff, an editor, a web page, a profile's graph, another thread). `kind` names what
 * draws it; `params` are its own. Kept with the thread, so it follows the thread to every client. `by: 'agent'`: what
 * it shows is its agent's choice (`pane_open`), until the user opens or changes it themselves. What would load from
 * the web on it (a page anywhere) waits for the user to say so: its address could carry what the agent read.
 */
export type Pane = {
  id: string; kind: string; title?: string; params?: Json; by?: 'agent'
  /**
   * How wide its column is, as the user left it (`pane.resize`), a factor of the window's width (0.42). Unset: its
   * kind's default.
   */
  width?: number
}

/**
 * Lines selected in a pane (an editor's, or a diff's) as the window showed them when a message was sent from it: what
 * "this" is in "why this?". `path`: the file, as the pane names it. `lines`: first and last, 1-based; in a diff, of
 * `side` (`old`: the lines as they were, `new`: as they are). `text`: those lines as shown (a diff's with their `+`, `-`
 * or space), cut short past `PANE_SELECTION_MAX` characters (`cut`). `stale`: why the window saw it no longer hold (its
 * pane closed, the diff changed under it).
 */
export type PaneSelection = { pane: string; path: string; lines: [number, number]; side?: 'old' | 'new'; text: string; cut?: boolean; stale?: string }

/** How much of a selection's text goes with a message. */
export const PANE_SELECTION_MAX = 4000

/**
 * What a window showed beside a thread as a message was sent from it (`thread.send`'s `view`): its own, never another
 * window's. `last`: the pane the user last worked in before writing (the keyboard is in the composer by then). `visible`:
 * the panes on screen there. `selection`: lines selected in a pane, the message's reference, unless the user took it off.
 */
export type PaneView = { last?: string; visible?: string[]; selection?: PaneSelection }

/**
 * A profile: the user's (`~/.superego/profiles/<name>`, or a profile source's `profiles/<name>`), a project's
 * (`.superego/profiles/<name>`), or the app's own (`app`: one that ships with it, read-only, which one of the user's of
 * its name hides), and its folder. `source`: the profile source a user's profile comes from, as it was installed
 * (`git:github.com/mikker/superego-profiles`, `~/dev/superego-profiles`); unset, `~/.superego/profiles`.
 */
/**
 * A profile: its name, whose it is, its folder, and (one of the user's from a profile source) that source. `extension`:
 * not a profile but an extension the user installed (installed.ts, INSTALLED_UIS), whose UI a window loads as a
 * profile's is, through `profile.ui` and `profile.module`, and installs as the app's.
 */
export type ProfileRef = { name: string; scope: 'user' | 'project' | 'app'; dir: string; source?: string; extension?: true }

/** Whether a profile is the app's own (`scope: 'app'`): one that ships with it, read-only. */
export const shipsWithApp = (ref: Pick<ProfileRef, 'scope'>) => ref.scope === 'app'

/**
 * An entry module of a profile's UI (`profile.ui`): its path in the folder of the profile that lists it, `dir`. A profile
 * that `extends` another has the other's UI too, each module served from its own profile's folder (`profile.module`'s
 * `from`). `scope`: of an app's own profile, its scope and name (`app:lead`), which a client names its modules by: its
 * folder moves with every update of the app. A daemon without the `profile-ui-extends` feature sends each entry as its
 * path alone, in the profile's own folder.
 */
export type ProfileUiEntry = { dir: string; path: string; scope?: string }
/** Superego's own agent, among the kinds a profile runs on (its `agent`, `ProfileInfo.agents`). */
export const NATIVE_AGENT = 'superego'

/**
 * A profile as `profile.list` tells it: once loaded, what it brings (its extensions, and what extensions' keys in it
 * bring, by their titles) and its problems: what's wrong with it that doesn't stop it loading (a key nothing reads).
 */
export type ProfileInfo = ProfileRef & {
  /** Project revision for profile.allow, paired with dir. */
  hash?: string
  description?: string; allowed: boolean; extensions?: string[]; brings?: Record<string, string[]>; problems?: string[]
  /** The kind of agent its threads run on (an extension's: `claude-agent`), where it's one; unset, Superego's own or one of several. */
  agent?: string
  /** What its threads may run on, `NATIVE_AGENT` and other kinds. Unset where it isn't known: not loaded as its files are now (`thread.resolve` loads it, and says), or an older daemon's. */
  agents?: string[]
}

/**
 * What a new thread in a folder starts with where it names no profile (`profile.default`): the profile's name (none:
 * Superego's own agent, on the machine's default model), and whose choice it is: the project's (picked for it here, or
 * its repository's own profile named `default`), the user's (picked in Settings, or theirs named `default`), or nobody's
 * (`none`). `root`: the project, by its folder. `project`: the id of the project the folder is in, if it's in one.
 * `picked`: the project's `profile` setting, a name or null for none (unset: nothing is); `fallback`, what it'd be
 * without that. `yours`: the user's default, wherever (picked, or theirs named `default`).
 */
export type ProfileDefault = {
  root: string; project?: string; profile?: string; from: 'project' | 'user' | 'none'
  picked?: string | null; fallback: { profile?: string; from: 'project' | 'user' | 'none' }
  yours?: string
}

/** What `thread.resolve` asks the daemon to predict for a new thread, draft, or project conversation. */
export type ThreadResolveParams = {
  cwd?: string
  profile?: string
  noProfile?: boolean
  model?: string
  thinking?: string
  without?: string[]
  /** Predict the project's conversation (using its `conversationProfile` when `profile` and `noProfile` are unset). */
  conversation?: boolean
}

/**
 * The resolved role, runtime, and model a new thread (or draft / project conversation) would run on, using the exact
 * same daemon resolution as `thread.start`, without mutating disk state or silently falling back to another provider.
 */
export type ThreadResolution = {
  /** The profile that will run (`dir` omitted only when a vendor kind's profile has not been created on disk yet). */
  profile?: { name: string; scope: 'user' | 'project' | 'app'; dir?: string; source?: string }
  profileFrom: 'explicit' | 'conversation' | 'project' | 'user' | 'kind' | 'none'
  /** The external agent kind that will run the thread (`claude-agent`, `antigravity-agent`, …); absent for native. */
  agent?: string
  /** Human-readable name of the runtime that will run the thread. */
  agentTitle: string
  /** The model that will run (`<kind>/<model>` or `<provider>/<model>`), when known. */
  model?: string
  modelFrom: 'explicit' | 'profile' | 'machine' | 'none'
  /** The effective thinking level, if any. */
  thinking?: string
  /** What the profile may run on (`ProfileInfo.agents`), once it's loaded, whether or not it's available. */
  agents?: string[]
  /** The resolved profile runs on several kinds of agent (`ProfileInfo.agents`), its model picking which. */
  flexibleRole?: true
  /** Whether a thread started with these inputs can run now. */
  available: boolean
  /** Why it can't run now, matching the error `thread.start` would raise. */
  unavailable?: { kind: string; message: string; hint?: string }
}

/**
 * A profile source as `profile.sources` tells it: where the user's profiles beyond `~/.superego/profiles` come from, a
 * git repo (`git:<host>/<owner>/<repo>[@ref]`, cloned to `~/.superego/sources/<host>/<owner>/<repo>`) or a folder, read
 * in place. Its profiles are its `profiles/<name>/profile.ts`; one whose name an earlier source (or
 * `~/.superego/profiles`) has already is `shadowedBy` that one's folder, and not used. `state`: `ready`; `missing` (a
 * folder that isn't there); `not-cloned` (`profile update` clones it); `no-profiles` (no `profiles/` in it).
 */
export type ProfileSourceInfo = {
  source: string
  kind: 'git' | 'local'
  dir: string
  state: 'ready' | 'missing' | 'not-cloned' | 'no-profiles'
  /** A git source's pinned ref, and the commit it's at. */
  ref?: string
  commit?: string
  profiles: { name: string; dir: string; shadowedBy?: string }[]
}

/** A file sent with a message: images go to the model as images; any file is saved on the thread's machine. */
export type Attachment = { name: string; mimeType: string; /** Base64. */ data: string }
/** An attachment as a message carries it: inline, or by an upload on the same connection. */
export type AttachmentRef = Attachment | { name: string; mimeType: string; upload: string }

/**
 * A message of yours that was waiting its turn when its thread was stopped, to write again: as the agent would have
 * had it (`content`: its words, what extensions put in, its files' tags; images without their pixels), and its files,
 * read back (`gone`: those that couldn't be, by name).
 */
export type ReturnedMessage = { content: string | { type: string; text?: string; mimeType?: string }[]; attachments: Attachment[]; gone?: string[] }

/** What a new thread starts with. Unset: this machine's defaults. */
export type NewThread = {
  cwd?: string
  title?: string
  /**
   * `provider/model`, for this thread's turns from now on; or another kind of agent's model (`<kind>/<model>`, from
   * `ModelCatalog.agents`), which starts it with a profile of that kind.
   */
  model?: string
  /** A thinking level, or `off`. */
  thinking?: string
  /** A first message, sent right away. */
  prompt?: string
  /** Files sent with the first message. */
  attachments?: AttachmentRef[]
  /** The profile to run with; unset, the folder's default (`profile.default`: the project's, else the user's). */
  profile?: string
  /** None, whatever the default: Superego's own agent, on the machine's default model. With the `default-profile` feature. */
  noProfile?: boolean
  /** The thread starting it, on the same machine. */
  parent?: string
  /**
   * The thread starting it from another machine, by that machine's daemon id (with the `parent-at` feature): kept as
   * `ThreadInfo.parentAt`, not checked (it isn't here). Not with `parent`, nor naming this machine.
   */
  parentAt?: ThreadAt
  /**
   * What extensions are asked for, by name, as their `starting` hooks read it, over its profile's `options`:
   * `{ worktrees: true }`, a git worktree of its own.
   */
  options?: Record<string, Json>
  /**
   * Optional extensions it goes without for its whole life, by name, besides those its profile goes without (as a
   * profile's `without`): `['thread-tools']`. A required extension, or a name that's no extension here, is refused.
   */
  without?: string[]
  /**
   * Its project's conversation here, as the window's empty one for it starts it (the sidebar's row, New project): it's
   * the project's (`Project.conversations`) when it's at the project's top level, on its conversation profile, and none
   * live is named. Only a window's start: an extension's, the command line's or an agent's is a thread like any.
   * (`start-once`) `false`: it never becomes that, however it runs; kept with the thread.
   */
  conversation?: boolean
  /**
   * (`places`) Start it at a place an extension offers (`place.list`'s `id`) instead of on this machine: `cwd` is this
   * machine's folder it starts from. Or on an owned machine that sleeps, by its id (`away`): `cwd` is then its own.
   * Answers at once with the start (`isStart`), a thread of this daemon's that becomes the real one. The user's alone
   * (consent). Not with `conversation`, `parent` or `parentAt`.
   */
  place?: string
  /**
   * (`start-once`) Asked again with the same one (an answer lost with its link, a daemon restarted, twice at once), the
   * thread made the first time is answered, its first message sent once. `conflict` with anything else asked under it.
   */
  requestId?: string
}

/**
 * (`start-once`) What `thread.start` with a `requestId` answers for a thread that was made, but whose first message was
 * refused (`refused`, why): not a failure, as there is one. The message wasn't sent; asked again, it's tried again.
 */
export type StartRefused = { thread: ThreadInfo; refused: string }

/**
 * Whether a daemon will still be there after the user logs out or the machine reboots: the service that runs it (systemd
 * or launchd; null when it is only a process the first connection started), and whether that service survives a logout
 * (lingering on Linux; null when not known, as for a launchd agent, which lasts as long as the login session).
 */
export type KeepsRunning = { service: 'systemd' | 'launchd' | null; afterLogout: boolean | null }

/** `id` is the machine's identity: stable across restarts and routes, so a client can tell it is the same machine. */
export type MachineInfo = {
  id: string; hostname: string; platform: string; pid: number; dataDir: string
  /** The build of the code this daemon runs (see `readBuild`); clients compare it with what is on disk now. */
  build: string
  /** The git commit of the checkout it runs from, and when it was made (ms); absent outside git. */
  commit?: string
  committedAt?: number
  /**
   * What runs it: its program and arguments, as its successor would be run (see `foreignParts`, which tells this app's
   * install from another's by it). Absent from older daemons.
   */
  command?: string[]
  /** What's wrong with the daemon that doesn't stop it working (its login shell's environment couldn't be read), for Settings. */
  problems?: string[]
}

export type Hello = {
  version: number; methods: string[]
  /** The protocol features it offers (`FEATURES`). */
  features: string[]
  /** Who answered, and whether its daemon will outlive a logout and a reboot. */
  machine: MachineInfo & { keepsRunning: KeepsRunning }
  /** The extensions set up and on there, each at its version. */
  extensions: ExtensionManifest[]
  /** The extension API it gives extensions (`EXTENSION_API`). */
  api: string
  /** The id this connection has in the daemon's client list (see `clients.watch`). */
  client: string
}

/**
 * A connection to a daemon, as its client list shows it. `kind` is what the client said it is in `hello` (`superego-app`,
 * `web`, `superego-cli`, `superego-outside`); `label` names it for people: the computer it runs on, a browser's device name, a tailnet device's.
 */
export type ClientInfo = {
  id: string; kind: string; label: string; connectedAt: number; activeAt: number
  /** How it came in: the unix socket (or ssh to it), a paired browser, or Tailscale. */
  via: 'socket' | 'web' | 'tailscale'
  /** The device it is: a paired browser's id, for `web`; `tailscale:<node>`, for `tailscale`. */
  device?: string
  /** The thread whose agent's shell it runs in, as it said in `hello`: an agent's command line, not the user's. */
  from?: ThreadId
  /**
   * On another computer than this machine, so its `localhost` isn't this one's: a browser through Tailscale, or over the
   * socket (ssh to it), a client whose hello named a computer (its hostname) other than this one.
   */
  elsewhere?: boolean
  /** What it offers back, as its hello said (`CLIENT_FEATURES`): `pages`, it hosts pages the daemon may drive. */
  features?: string[]
}

/**
 * How a client's connection to a machine stands. `needs-login`: ssh wants a password, a code or a key it doesn't have,
 * so the link waits for a login instead of retrying. `host-key`: the host key is unknown or changed (the error says
 * which), and it waits for that to be put right.
 */
export type ConnectionState = 'connecting' | 'connected' | 'disconnected' | 'needs-login' | 'host-key'

/** A machine as a client shows it: its link's state, and what the last hello said. */
export type MachineEntry = {
  id: string; label: string
  /**
   * `asleep`: an owned machine at rest, linked to by nothing; its threads are shown from the copy here, and writing to
   * one wakes it. `waking`: on its way up, what was written not sent yet. Neither is `disabled`
   * (switched off by the user) nor out of reach: calls to it are answered (`relay.call`).
   */
  state: ConnectionState | 'disabled' | 'asleep' | 'waking'; error?: string; errorKind?: string
  /** A browser sign-in URL ssh asked for before the connection can finish (Tailscale SSH check mode). */
  authUrl?: string
  /** Who answered, from the last hello: the daemon's identity and hostname, and what it offers. */
  machine?: { id: string; hostname: string }
  /** Whether its daemon will outlive a logout and a reboot, from the last hello. */
  keepsRunning?: KeepsRunning
  /** What's wrong with its daemon that doesn't stop it working, from the last hello (`MachineInfo.problems`). */
  problems?: string[]
  features?: string[]
  /** The extensions it offers, each at its version (see `Hello.extensions`). */
  extensions?: ExtensionManifest[]
  /** What it runs, to tell it from what this computer runs (see `compareVersions`). */
  version?: MachineVersion
  /** Absent for this computer, which can't be removed. */
  remote?: { route: string; enabled: boolean; /** Reached with ssh, so it can log in. */ ssh: boolean }
  /** Its colour, as the client's list of machines keeps it: a slot of the palette, 1 to MACHINE_COLOURS (`--superego-machine-<n>`). */
  colour?: number
  /**
   * The extension on this computer whose it is: it made it, starts, stops and deletes it. Only this daemon links to it, so
   * it's in no `machines.json`: a client calls it with `relay.call`. Absent: the user added it.
   */
  owner?: string
  /** What sort of machine it is, as its owner says. */
  kind?: MachineKind
  /**
   * It belongs to this one thread there (and those that thread starts), and goes when it's archived: shown by its `kind`'s
   * icon (a moon asleep) instead of a colour and initials, and offered to no other thread. A start's id (`isStart`)
   * until it has become a thread. Absent: a machine like any.
   */
  thread?: ThreadId
  /** Not up (`asleep`, `waking`): since when, and what's wrong. */
  sleep?: MachineSleep
  /**
   * Out of reach (`connecting`, `disconnected`), and this computer's daemon answers for its threads from its copies all the
   * same, as while it sleeps, and holds what's written to them until it's back.
   */
  copied?: true
}

/** Whether a machine is offered where any thread may start or go: not one that belongs to another thread. */
export const isShared = (machine: Pick<MachineEntry, 'thread'>) => machine.thread === undefined

/** How many colours the machines' palette has (`--superego-machine-1` to `-8`). */
export const MACHINE_COLOURS = 8

/**
 * What a "thread" pane on machine `host` takes to show thread `id` on machine `on` (both as a client calls them): a
 * thread on another machine by that machine's own id (its hello's), as every client knows it, not this one's name for
 * it. Undefined when that isn't known: a machine that never answered.
 */
export function threadPaneParams(machines: readonly Pick<MachineEntry, 'id' | 'machine'>[], host: string, on: string, id: string): { thread: string; machine?: string } | undefined {
  if (on === host) return { thread: id }
  const machine = machines.find((m) => m.id === on)?.machine?.id
  return machine ? { thread: id, machine } : undefined
}

/** The machine `name` names among `machines`: by its id, else by its name or hostname, in any case. */
export function machineNamed<M extends Pick<MachineEntry, 'id' | 'label' | 'machine'>>(machines: readonly M[], name: string): M | undefined {
  const wanted = name.toLowerCase()
  return machines.find((m) => m.id === name) ?? machines.find((m) => m.label.toLowerCase() === wanted || m.machine?.hostname.toLowerCase() === wanted)
}

export type Methods = {
  /**
   * `label` names this client in others' client lists: the app and CLI send their computer's hostname. `from`: the thread
   * whose agent's shell it runs in (the command line sees `<ID>_THREAD`): what it dispatches is that agent's, so actions
   * that record the user's consent refuse it, and what it sends a thread comes from that thread.
   */
  hello: { params: { client: string; version: number; label?: string; from?: ThreadId; /** What it offers back (`CLIENT_FEATURES`). */ features?: string[] }; result: Hello }
  /** Nothing, answered at once: a client pinging every few seconds notices a dead link in seconds. */
  ping: { params: {}; result: null }
  /**
   * Open a channel (a byte stream). The daemon accepts `upload` {name, mimeType, size}, its id naming the upload; and
   * `forward` {port, host?}, a TCP connection to that port on its loopback (forward.ts).
   */
  'ch.open': { params: { ch: string; kind: string; params?: unknown; window: number }; result: { window: number } }
  /**
   * The threads, newest first; `archived` lists the ones put away instead, `hidden` those in no list (extensions' own),
   * `snoozed` the snoozed ones (`ThreadInfo.snoozed`), which aren't listed otherwise (`thread-snooze`).
   */
  'thread.list': { params: { archived?: boolean; hidden?: boolean; snoozed?: boolean }; result: ThreadInfo[] }
  /**
   * The archived threads, the most recently put away first (by `archivedAt`, else last active): the first `limit` of
   * them (all, without), and how many there are in all.
   */
  'thread.archived': { params: { limit?: number }; result: { threads: ThreadInfo[]; total: number } }
  /** The thread started. (`start-once`) Asked for with a `requestId`, it may be a `StartRefused` instead. */
  'thread.start': { params: NewThread; result: ThreadInfo }
  /** Predict the resolved profile, runtime and model for a new thread, draft, or project conversation. */
  'thread.resolve': { params: ThreadResolveParams; result: ThreadResolution }
  'agent.models': { params: {}; result: ModelCatalog }
  /**
   * A file on a thread's machine (a path relative to its folder, absolute, or `~/…`), as text (refused for a binary
   * file: `binary`; one over 16 MB: `too_large`) or base64, with its version as `file.stat` says it.
   */
  'file.read': { params: { thread: ThreadId; path: string; base64?: boolean }; result: { path: string; content: string } & FileVersion }
  /**
   * A file an artifact (an HTML page of a thread's, shown sandboxed) asks for, as base64: only one really in the thread's
   * folder (a relative path that doesn't leave it, nor a symlink on the way), unlike `file.read`. With the
   * `artifact-read` feature.
   */
  'artifact.read': { params: { thread: ThreadId; path: string }; result: { content: string } }
  /**
   * An image of a thread's, as base64: whole, or as a `thumbnail` (at most 1600×4800, as small as a window shows it
   * in a transcript; the image itself when it's that small already), made on this machine and kept. A file's `version`
   * is the one read, as `file.stat` says it. With the `image-read` feature.
   */
  'image.read': { params: { thread: ThreadId; image: ImageRef; thumbnail?: boolean }; result: { data: string; mimeType: string; width?: number; height?: number; version?: FileVersion } }
  /** Which version of each file there is, without reading them (null: none). */
  'file.stat': { params: { thread: ThreadId; paths: string[] }; result: { files: (FileVersion | null)[] } }
  /** A file of a thread's (as `file.read` takes it), then `file.changed` whenever it changes on disk (by anyone), until unwatched. */
  'file.watch': { params: { thread: ThreadId; path: string }; result: { sub: string; content: string | null } }
  /**
   * What a path a message names points at: a file (or a note in the thread's folder by its name), or a `folder` (`''`
   * the thread's own), with the `line` it names. `path` is relative to the thread's folder when it's in it, else
   * absolute; null when there's nothing.
   */
  'file.find': { params: { thread: ThreadId; name: string }; result: { path: string | null; folder?: boolean; line?: number } }
  /**
   * The file or folder each path names (relative to a thread's folder, absolute or `~/…`), exactly as given (no search
   * by name, a `:line` or `#L` kept apart): what a window draws as a link in a message's code. Its `path` as
   * `file.find` gives it; null for nothing there. With the `file-locate` feature.
   */
  'file.locate': { params: { thread: ThreadId; names: string[] }; result: { found: ({ path: string; folder?: boolean; line?: number } | null)[] } }
  /**
   * A profile's UI halves: their entry modules, those of the profiles it extends first, and a hash that changes when any
   * of their files do.
   */
  'profile.ui': { params: ProfileRef; result: { hash: string; entries: ProfileUiEntry[]; failed?: (ProfileUiEntry & { error: string })[] } }
  /**
   * One module of a profile's UI, as JavaScript (types stripped), from `from`: the profile's folder (unset, as a daemon
   * without `profile-ui-extends` takes it) or that of one it extends (an entry's `dir`); `path` is in that folder. Its
   * own imports are left for the window to load.
   */
  'profile.module': { params: ProfileRef & { from?: string; path: string }; result: { path: string; code: string } }
  /**
   * Ask the user to allow the profile `profile.allow` would, as its files are now, on a card in the thread whose shell
   * this connection is (`hello`'s `from`): for an agent's command line on this machine alone, which can't allow it itself.
   * Answers once they do, at once for one allowed already; `denied` if they don't, `timeout` unanswered, `cancelled` as
   * the thread stops. Withdrawn as the connection closes.
   */
  'profile.requestAllow': { params: { cwd?: string; name?: string }; result: ProfileRef & { hash: string } }
  'thread.rename': { params: { thread: ThreadId; title: string }; result: null }
  /**
   * Run a thread with another profile from its next turn: by name, as `profile.list` gives them for its folder; unset,
   * the default there (`profile.default`); `noProfile`, none. The one it runs now, or null.
   */
  'thread.setProfile': { params: { thread: ThreadId; profile?: string; noProfile?: boolean }; result: ProfileRef | null }
  /**
   * Run a thread with another model or thinking level from its next turn, within its current agent kind
   * (`thread-model`). `null` clears the thread's own choice (falling back to its profile or the machine's settings);
   * omitted leaves it as it is. Refused while the thread is working, for archived or extension-owned threads, for
   * models of another agent kind, or for unsupported models/thinking levels.
   */
  'thread.setModel': { params: { thread: ThreadId; model?: string | null; thinking?: string | null }; result: ThreadInfo }
  /** `view` (`pane-view`): what the sending window showed beside the thread, and what was selected there (`PaneView`). */
  'thread.send': { params: { thread: ThreadId; text: string; attachments?: AttachmentRef[]; requestId?: string; whenBusy?: 'steer' | 'followUp'; view?: PaneView }; result: { submission: string } }
  /**
   * Stop a thread: its run, and the messages waiting their turn. Yours (a window's, the command line's: no `by` or
   * `from`) come back, in order, to be written again; others' (another thread's `thread_send`, an extension's) are
   * withdrawn, and the thread's transcript says so.
   */
  'thread.stop': { params: { thread: ThreadId }; result: { returned: ReturnedMessage[] } }
  /**
   * Take back a message sent while the agent was busy, still waiting its turn (an item of the thread's `pi.inbox`).
   * `withdrawn`, or what became of it first: `placed` (gone in already, it stays), `settled` (taken back, or done).
   * Withdrawn, the user's own message (no `by` or `from`) comes back to write again (`returned`), as a stop gives it.
   * A daemon without `withdraw-returned` answers null.
   *
   * (`away`) One held (HELD, by its id) is out of it from then, and never sent; asked for again, it's answered the same,
   * files too, until `done: true` says it's safe with who took it: say so once it's kept. It says nothing of any other.
   */
  'thread.withdraw': { params: { thread: ThreadId; submission: string; done?: boolean }; result: { status: 'withdrawn' | 'placed' | 'settled'; returned?: ReturnedMessage } | null }
  /**
   * Branch a thread at an entry of its transcript (`thread-fork`): a new thread with its conversation up to `at` (with
   * it), or up to just `before` it. The new thread's id.
   */
  'thread.fork': { params: { thread: ThreadId; before?: number; at?: number }; result: { thread: ThreadId } }
  /**
   * Build an editable sibling handoff draft from a thread's committed transcript (`thread-handoff-draft`). Read-only:
   * never mutates the source thread, never calls a model, and never transfers attachments, panes, browser state, or
   * vendor sessions.
   */
  'thread.handoffDraft': { params: { thread: ThreadId; at?: number }; result: HandoffDraftResult }
  /**
   * Send a follow-up waiting for the agent to finish now: the same item becomes a steer, going in after the current
   * step. `steers`, or what became of it first: `placed` (gone in already), `settled` (taken back, or done).
   */
  'thread.steer': { params: { thread: ThreadId; submission: string }; result: { status: 'steers' | 'placed' | 'settled' } }
  /** The user looked at the thread: its done/error status clears. */
  'thread.seen': { params: { thread: ThreadId }; result: null }
  /** Entries older than `before` (an entry id), oldest first: scrolling back past a watch's window. Images as `ImageStub`s. */
  'thread.history': { params: { thread: ThreadId; before: number; limit?: number }; result: { entries: unknown[]; more: boolean } }
  /** Its last answer, as text (the newest assistant message that says something), if it has one. */
  'thread.lastAnswer': { params: { thread: ThreadId }; result: { text: string | null } }
  /**
   * A thread (listed, archived or hidden) and its last answer, as `thread.lastAnswer` says it. `wait`: once it isn't
   * working, and has answered a message just sent (unless its run doesn't start within ten seconds); a connection
   * that closes stops the wait. With the `thread-read` feature.
   */
  'thread.read': { params: { thread: ThreadId; wait?: boolean }; result: { thread: ThreadInfo; answer: string | null } }
  /**
   * The tool call a thread is in now, as its transcript shows it running (`ThreadActivity`); null while it isn't running
   * a tool (thinking, writing, idle). With the `thread-activity` feature.
   */
  'thread.activity': { params: { thread: ThreadId }; result: { activity: ThreadActivity | null } }
  /** Snapshot of the conversation view, then `watch.ops` notifications with Chord delta ops against it. Images as `ImageStub`s. */
  'thread.watch': { params: { thread: ThreadId }; result: { sub: string; value: ConversationView } }
  /** (`pane-resume`) Where a thread's open panes were left: each one's checkpoint, by pane id (pane-resume.ts). */
  'pane.resume': { params: { thread: ThreadId }; result: Record<string, PaneCheckpoint> }
  /** (`pane-resume`) Keep where a pane was left, the user's place in it (`PaneCheckpointWrite`). */
  'pane.checkpoint': { params: PaneCheckpointWrite; result: PaneCheckpointResult }
  /**
   * (`client-view`) What this window shows beside a thread of this machine's now (`WindowView`), as it settles: the
   * last said holds until the next, or the connection ends.
   */
  'client.view': { params: WindowView; result: null }
  /**
   * Snapshot of the thread list, then `threads.changed` notifications with the whole list. `hidden`: the threads no list
   * shows instead (extensions' own), for a window showing one; `snoozed`, the snoozed ones instead (`thread-snooze`).
   */
  'threads.watch': { params: { hidden?: boolean; snoozed?: boolean }; result: { sub: string; value: ThreadInfo[] } }
  unwatch: { params: { sub: string }; result: null }

  /** Snapshot of every section and value, then `settings.changed` with the whole snapshot. */
  'settings.watch': { params: {}; result: { sub: string; value: SettingsSnapshot } }
  'settings.set': { params: { key: string; value: Json }; result: null }
  /**
   * Start a sign-in. It reports through `auth.event`; prompts are answered with `auth.respond`. `check` (with the
   * `model-setup` feature): a key is tried on one of the provider's models before the flow is done, and taken back
   * if the provider refuses it. `domain`: GitHub Copilot's GitHub Enterprise domain, `''` for github.com, so the flow
   * doesn't ask.
   */
  'auth.signIn': { params: { provider: string; type: 'api_key' | 'oauth'; key?: string; check?: boolean; domain?: string }; result: { flow: string } }
  'auth.respond': { params: { flow: string; prompt: string; value: string }; result: null }
  'auth.cancel': { params: { flow: string }; result: null }
  'auth.signOut': { params: { provider: string }; result: null }
  /** Add an OpenAI-compatible provider, or change one added before (see `CustomProviderInput`). */
  'providers.save': { params: CustomProviderInput; result: { id: string } }
  'providers.remove': { params: { provider: string }; result: null }
  /** The models an OpenAI-compatible endpoint lists (`provider`: with that provider's stored key, without `key`). */
  'providers.models': { params: { baseUrl: string; key?: string; provider?: string }; result: { models: string[] } }
  /** What this machine has for running models: for its first-run setup. With the `model-setup` feature. */
  'setup.probe': { params: {}; result: SetupProbe }
  /**
   * Ask a model (`provider/model`; the default unset) to say hi, once: proof it works. Fails with what its provider
   * said (`rejected` when it refused the credentials). With the `model-setup` feature.
   */
  'model.test': { params: { model?: string }; result: ModelTest }

  /**
   * Snapshot of an extension's live value, then `value.changed` with each new one. Watched by name: null until an
   * extension publishes it, then its value. `scope`: only that part of it, told only when
   * that part changes: a scoped value's (`superego.scopedValue`) value in that scope (a thread's, by its id); a plain
   * value's entry of that key, if it's an object (else null). Unscoped, a scoped value is every scope's, by scope.
   */
  'value.watch': { params: { key: string; scope?: string }; result: { sub: string; value: Json } }
  /** Every action on this machine, as data; given `exposure`, only those it may run now. */
  'action.list': { params: { exposure?: Exposure }; result: ActionInfo[] }
  /** Run any action by id; `exposure` says who is asking (the command line passes `cli`), and params are coerced. */
  'action.run': { params: { id: string; params?: unknown; exposure?: Exposure }; result: unknown }
  /** This machine's newest dispatches. */
  'action.log': { params: {}; result: ActionLogEntry[] }
  /** The window's extensions, as each declares itself: those without a daemon half become known to the machine too. */
  'extension.declare': { params: { extensions: ExtensionAbout[] }; result: null }
  /**
   * What the window's UI halves say is wrong with this machine's extensions (an API that's gone called, a view refused,
   * a setup thrown), as Settings shows it: by extension (its name), and a profile's own UI's by its profile (its
   * folder). Replaces what this connection said before; kept while it lasts, for `extension.inspect`.
   */
  'extension.uiProblems': { params: { extensions: Record<string, string[]>; profiles: Record<string, string[]> }; result: null }
  /**
   * What each extension here is and does, for an author finding out why theirs doesn't show (`superego extensions`):
   * where it's from, how it stands, what it registered, who watches its values; its profiles' loads; and, given a
   * thread, which extensions that thread goes without, and why.
   */
  'extension.inspect': { params: { thread?: string }; result: ExtensionsReport }
  /**
   * Restart onto newer code: the daemon exits and the client starts the new one. Refused (`restarted: false`) while a
   * thread is working, unless `interrupt`; interrupted runs resume after the restart. `build` must be the running
   * build, so a client never restarts a daemon it didn't inspect. `env` is laid over the daemon's own environment for
   * its successor: `box run superego daemon restart` adds its keys.
   */
  'daemon.restart': { params: { build: string; interrupt?: boolean; env?: Record<string, string> }; result: { restarted: boolean; busy: boolean } }

  /** Who is connected to this machine, then `clients.changed` with the whole list. */
  'clients.watch': { params: {}; result: { sub: string; value: ClientInfo[] } }
  /**
   * Ask another client (by id) to run one of its window actions: it gets `client.perform` and dispatches it itself.
   * Only the navigation in PERFORMABLE; anything else is refused here and ignored there.
   */
  'client.perform': { params: { client: string; action: string; params?: Json }; result: null }

  /**
   * The machines this daemon reaches: itself as `local`, then those in `machines.json` on its computer, with
   * their links' states; then `machines.changed` with the whole list.
   */
  'machines.watch': { params: {}; result: { sub: string; value: MachineEntry[] } }
  /**
   * Call a method on a machine this daemon reaches, through its link there. Its notifications come back to this
   * connection as `relay.event`, and watches it opened there end when this connection does.
   */
  'relay.call': { params: { machine: string; method: string; params?: unknown }; result: unknown }
  /**
   * Call a method of this daemon for `caller`, as a daemon passing on its own client's call (`relay.call`) says it:
   * what the call does is refused the user's consent when its caller is a thread's shell (`from`) or an extension, as
   * it would be on the caller's own machine. The connection's own `from` stays: a caller only ever takes away.
   */
  'relay.as': { params: { caller: Caller; method: string; params?: unknown }; result: unknown }
  /**
   * (`home-ask`) Ask the computer whose machine this is (`MachineQuestion`), and what its owner there answers: for a
   * process on this machine alone, over the socket. Refused (`no_home`) while none is linked to it: it sleeps, or this is
   * nobody's machine; whatever its owner refuses with comes as `owner`, its words with it.
   */
  'home.ask': { params: MachineQuestion; result: Json }
  /** Drop a link and connect again, as after a login or a reinstall there. */
  'machine.reconnect': { params: { id: string }; result: null }

  /**
   * (`start-once`) Put this machine to rest, for the daemon that puts it away: no run, message, start or note begins in any
   * thread, all of which can be read, until `off` or a restart. `busy`, its data's `threads` naming them, if any works.
   * That daemon's own link alone.
   */
  'machine.quiesce': { params: { off?: boolean }; result: null }
  /** (`away`) Wake a sleeping machine: answered once it's linked and what was held for it is sent. The user's alone (consent). */
  'machine.wake': { params: { id: string }; result: null }
  /**
   * (`away`) Keep a machine that belongs to one thread as an ordinary one, called `name`: it gets a colour, is offered
   * everywhere, and stays when its thread is archived. No way back. The user's alone (consent).
   */
  'machine.keep': { params: { id: string; name: string }; result: null }
  /**
   * (`away`) Remove an owned machine, with the thread it belongs to archived, or a kept one: a job either way (what's
   * there is brought home first, and asked about), answered at once. `thread`: the one the asker saw it belong to, null
   * for a kept one; `stale` if that's no longer so. The user's alone (consent).
   */
  'machine.delete': { params: { id: string; thread: ThreadId | null }; result: null }
  /**
   * (`away`) Where a thread that isn't where it was is now: a start's real thread, or the copy of one whose machine is
   * gone, however many moves on. `machine`: a link's id, or a daemon's. Null: it isn't anywhere else.
   */
  'thread.where': { params: ThreadPlace; result: ThreadPlace | null }
  /** (`away`) Delete a thread kept here alone, for good: the copy of one whose machine is gone (`isKept`), a start that was cancelled. The user's alone (consent). */
  'thread.forget': { params: { thread: ThreadId }; result: null }

  /** (`places`) The places extensions here offer to start a thread from a folder of this machine's, besides the machines. Quick. */
  'place.list': { params: PlaceQuery; result: PlaceInfo[] }
  /** (`places`) One of them, picked: what it starts from, and the models there'll be. */
  'place.describe': { params: PlaceQuery & { place: string }; result: PlaceDescription }
  /**
   * (`places`) Pick one of a job's choices, by its id, with the job's `token` (`value`: the model, for one that picks
   * it). `stale`, when that asking is over (answered in another window). The user's alone (consent).
   */
  'job.answer': { params: { job: string; token: string; choice: string; value?: string }; result: null }
  /** (`places`) The user's alone, as it may say what a project's scripts said: a job's output from character `from` on (its newest 400,000 at most), and where to go on from. */
  'job.log': { params: { job: string; from?: number }; result: { text: string; next: number } }

  /**
   * A browser's window (Web access): the other machines' profile and extension UIs it lets run, and those it put off
   * ("Not now"), kept here for the device it's paired as (the desktop app keeps its own windows'). Then `web.uiChanged`
   * to that device's connections as they change. Only a web connection's own calls: refused to a thread's shell, an
   * extension, or a call passed on (`relay.as`).
   */
  'web.ui': { params: {}; result: WebUiLists }
  /** Let these sources of a machine's profile UI run in this device's window, in place of any allowed or declined before. */
  'web.allowUi': { params: Omit<AllowedUi, 'at'>; result: null }
  /** Not now: don't ask in this device's window again until its sources change. */
  'web.declineUi': { params: Omit<AllowedUi, 'at'>; result: null }
  /** No UI of that machine's profile (without `dir`, none of the machine's) runs in this device's window any more. */
  'web.revokeUi': { params: { machine: string; dir?: string }; result: null }
}

/**
 * A profile's (or installed extension's) UI from another machine allowed to run in a window: from that machine, that
 * profile, exactly those sources (`hash`, the window's own SHA-256 of what it received, never the machine's word).
 */
export type AllowedUi = {
  /** The machine as the window's computer knows it (its id in machines.json). */
  machine: string
  profile: ProfileRef
  hash: string
  files: { path: string; size: number }[]
  /** When it was allowed (ms). */
  at: number
}
/** What a window allows (`web.ui`), and what it put off. */
export type WebUiLists = { allowed: AllowedUi[]; declined: AllowedUi[] }

/**
 * What of an extension's the command line may read, as it said (`expose: ['cli']`): methods, and live values, kept `by`
 * scope or in each thread's state, or else one for the whole machine.
 */
export type ExtensionReads = { methods: string[]; values: { name: string; by?: 'scope' | 'thread' }[] }

/** An extension as `extension.inspect` reports it. */
export type ExtensionReport = {
  name: string
  version?: string
  api?: string
  title?: string
  required?: boolean
  /**
   * Where it's from: the core's, the app's own (bundled), one the user installed (its file), a profile's (its file, and
   * the profiles that have it), or a window's (no daemon half).
   */
  source: 'core' | 'bundled' | 'installed' | 'profile' | 'window'
  file?: string
  profiles?: string[]
  /** `set up` and running; `off` (switched off here); or why it isn't: it threw (`failed`), was refused before it ran, or its setup took too long. */
  state: 'set up' | 'off' | 'failed' | 'refused' | 'timed out'
  error?: string
  /** What it registered, by kind (`methods`, `actions`, `values`, `views`, `thread hooks`, …): names, or how many. */
  registered: Record<string, string[]>
  /** (`cli-reads`) What `superego get` and `superego call` may read of it, if anything. */
  reads?: ExtensionReads
  /** Its live values being watched now: by how many, whole, and in how many scopes. */
  watches: { value: string; whole: number; scopes: number }[]
  /** Its folder in the data folder (`superego.dir`), once it has used one. */
  dir?: string
  /** What went wrong in its code since it was set up (a listener it gave the core threw), the last few. */
  problems?: string[]
}

/** What `extension.inspect` says. */
export type ExtensionsReport = {
  api: string
  extensions: ExtensionReport[]
  /**
   * The profiles loaded or tried here, and how each stands. `problems`: what's wrong with one that loads anyway (a UI
   * file it lists that can't load, a key no extension reads).
   */
  profiles: { name: string; scope: ProfileRef['scope']; dir: string; state: 'loaded' | 'failed'; error?: string; problems?: string[] }[]
  /** Given a thread: its profile, and each extension that doesn't take part in it, with why. */
  thread?: { id: string; profile?: string; without: { extension: string; why: string }[] }
  /**
   * Extensions' folders in the data folder (`superego.dir`, `<dataDir>/extensions/<name>`) whose extension isn't set up
   * here now: a profile's not loaded yet, or one gone. Kept until the user deletes them.
   */
  folders?: { name: string; dir: string }[]
  /**
   * Secrets set here whose setting no extension registers now (a profile's not loaded yet, or one gone), by key: kept
   * until the user clears them (`superego secrets clear <key>`).
   */
  secrets?: string[]
}

export type Notifications = {
  'watch.ops': { sub: string; ops: unknown[] }
  'watch.end': { sub: string; reason: string }
  'threads.changed': { sub: string; value: ThreadInfo[] }
  'settings.changed': { sub: string; value: SettingsSnapshot }
  'auth.event': { flow: string; event: AuthEvent }
  'value.changed': { sub: string; key: string; value: Json }
  /** A watched file, as it is on disk now (`content: null`: gone). */
  'file.changed': { sub: string; content: string | null }
  /** What the daemon offers now, as `hello` said it: sent to every client whenever it changes (an extension set up, torn down, switched off). */
  'features.changed': { features: string[]; extensions: ExtensionManifest[] }
  /** Channels: byte streams a client and the daemon open. */
  'ch.data': { ch: string; data: string }
  'ch.ack': { ch: string; bytes: number }
  'ch.end': { ch: string }
  'ch.abort': { ch: string; message: string }
  'clients.changed': { sub: string; value: ClientInfo[] }
  /** Another client asks this one to run a window action. A client that has no such action ignores it. */
  'client.perform': { from: ClientInfo; action: string; params?: Json }
  /**
   * (`pane-acts`) Read or act in a pane this window may draw (pane-acts.ts): taken (`pane-claim`) and answered by
   * `pane.answer` with its `request` only where it's drawn, by the window asked (`window`); elsewhere, nothing.
   */
  'pane.act': PaneActRequest
  'machines.changed': { sub: string; value: MachineEntry[] }
  /** A notification from a machine reached through this daemon, for a connection that has called it. */
  'relay.event': { machine: string; method: string; params: unknown }
  /** A web connection's device's allowed and declined UIs changed (`web.allowUi`, from any of its windows). */
  'web.uiChanged': WebUiLists
}

export type MethodName = keyof Methods
export type Params<M extends MethodName> = Methods[M]['params']
export type Result<M extends MethodName> = Methods[M]['result']

/** A typed view over anything that can make calls and listen for notifications. */
export type Client = {
  call<M extends MethodName>(method: M, params: Params<M>): Promise<Result<M>>
  on<N extends keyof Notifications>(event: N, listener: (params: Notifications[N]) => void): () => void
}

/**
 * The window actions another client may ask a window to run (`client.perform`): moving around, nothing that changes,
 * sends, opens or shows anything beyond the threads and panes already there. A window takes them only from its own
 * machine's daemon (see the app's perform.ts).
 */
export const PERFORMABLE: ReadonlySet<string> = new Set([
  'thread.select', 'thread.next', 'thread.previous', 'unread.next', 'project.next', 'project.previous', 'pane.next', 'pane.previous', 'project.goto',
])
