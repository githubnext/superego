// What the daemon's parts share: the extension host (extension-host.ts), the profile host (profile-host.ts), the threads
// (threads.ts), the core's actions (actions.ts) and each connection's methods (handlers.ts). openDaemon (daemon.ts)
// makes one `Host` and hands it to each; what one part needs of another it's given by name.
import { homedir } from 'node:os'
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context'
import { type Conversation, type createRegistry, defineDoc, type LiveState } from '@earendil-works/pi-durable'
import type { Exposure, Json, Pane, PaneLayout, Router, SnoozeWoke, ThreadAt } from '@superegotools/protocol'
import type { SettingsRegistry } from '@superegotools/settings'
import type { AgentSettings } from './agent-settings.ts'
import type { AuthFlows } from './auth-flows.ts'
import type { DaemonOptions } from './daemon.ts'
import type { LoginEnv } from './login-env.ts'
import type { Allowances, ProfileKeys, ProfileRef } from './profiles.ts'
import type { ProfileSources } from './profile-sources.ts'
import type { Projects } from './projects.ts'
import type { Values } from './values.ts'
import type { KeptCheckpoint } from './pane-resume.ts'

/** The context the daemon's own work runs in: none of it is cancelled from outside. */
export const context = BACKGROUND_CONTEXT

/**
 * What a daemon action gets besides its params: who called, and a way to tell that connection something; `exposure`,
 * when a client ran it as the command line or an outside agent (`action.run`); `from`, when that client runs in a
 * thread's shell (its hello said so): an agent asked, not the user.
 */
export type DaemonContext = {
  /** Direct desktop connection here, not proof of user consent. */
  localDesktop?: true
  source: string; notify(event: string, params: unknown): void; exposure?: Exposure; from?: string
  /** (API ^5.21) The extension that dispatched it (`superego.dispatch`, `machines.call`); absent for a client's. */
  by?: string
}

/** Lightweight index entry kept in `Catalog` so archived/hidden threads don't need mounting to be filtered out. */
export type CatalogEntry = { archived?: boolean; hidden?: boolean; archivedAt?: number }
/**
 * Which conversations are threads, oldest first; child conversations (subagents) aren't. `requests`: the thread made under
 * each `requestId`, what was asked, hashed, and when (thread-requests.ts), for as long as it may be asked again.
 */
export const Catalog = defineDoc<{ ids: number[]; index?: Record<string, CatalogEntry>; requests?: Record<string, { thread: number; asked: string; at?: number }> }>({
  kind: 'superego.catalog', version: 1, scope: 'session', initial: () => ({ ids: [] }), checkpointWhen: () => true,
})

/**
 * A thread's archive state, as kept: to be archived once its run ends (`whenDone`, asked by the thread itself mid-turn:
 * thread_archive), or archived: put away, left out of the thread list until unarchived. `at`: when (unset for one archived
 * before that was kept); `activeAt` and `ended` (`error` / `done`): its last activity and how it ended then, so it reads
 * the same unmounted.
 */
export type ArchiveMeta =
  | { state: 'whenDone' }
  | { state: 'archived'; at?: number; activeAt?: number; ended?: { state: 'error' | 'done'; msg?: string } }

/** A thread's own metadata, next to its transcript. */
export type ThreadMeta = {
  title: string; cwd: string; createdAt: number; seen?: { entryId?: number; failureTaskId?: number }
  /** Titled by the user (`thread.rename` from a window, the command line or an outside agent): an extension's `threads.rename` leaves it. */
  named?: true
  /** The thread's own model and thinking; unset follows its profile, else this machine's settings. */
  model?: string; thinking?: string
  /** The kind of agent it runs on for its whole life (an extension's `agentKind`), as its profile picked it; unset, Superego's own. */
  agent?: string
  /** The profile it started with (see profiles.ts); unset runs plain Superego. */
  profile?: ProfileRef
  /** Optional extensions it goes without for its life, as it was started (`NewThread.without`), besides its profile's. */
  without?: string[]
  /**
   * Where it is in its archive lifecycle (thread-archive.ts, its only reader and writer); unset, in use. Older daemons
   * kept flags instead (`LegacyArchive`), read into this as the thread is read.
   */
  archive?: ArchiveMeta
  /**
   * Snoozed (`ThreadInfo.snoozed`): when, and until when (none: until it's needed). `needs`: what needed the user in it
   * as it was snoozed (`snoozeNeeds`), which doesn't wake it; anything new that does.
   */
  snoozed?: { at: number; until?: number; needs?: string[] }
  /** How its last snooze ended, until the user looks at it or writes to it (`ThreadInfo.unsnoozed`). */
  unsnoozed?: { at: number; woke: SnoozeWoke }
  /** The panes open beside it, and the one in front. */
  panes?: Pane[]
  pane?: string
  /** `pane.focus` not a window's own, counted: what live windows follow (ThreadInfo's `paneAsked`). */
  paneAsked?: number
  /** Where each open pane was left, by its id (pane-resume.ts): not told in `ThreadInfo`, read as a window shows it. */
  checkpoints?: Record<string, KeptCheckpoint>
  /** Its own column's width, a factor of the window's: beside its panes, and with none (see ThreadInfo's). */
  width?: number; lastWidth?: number
  /** How its panes are laid out beside it (`pane.setLayout`): `scroll` or `stack`; unset follows the app default. */
  paneLayout?: PaneLayout
  /** Its project: the folder it belongs to (a repository's main checkout, or where it started). */
  root?: string
  /** In no list: an extension's own thread, opened by id. */
  hidden?: boolean
  /** The extension that made it, for a hidden thread: it takes no messages while that one is off. */
  owner?: string
  /** Extensions' state with it, by extension name (see `superego.state`). */
  ext?: Record<string, Json>
  /** `false`: never its project's conversation, however it runs (`NewThread.conversation`); its successors neither. */
  conversation?: false
  /** Where its transcript starts now: the entry after the reset that last cleared it (`threads.clear`). */
  cleared?: number
  /** The thread that started it (by thread_start, or thread.start's `parent`). */
  parent?: string
  /** The thread that started it from another machine (`NewThread.parentAt`): never in `parent`. */
  parentAt?: ThreadAt
  /** Sent lean (request-budget.ts's `leaner`): only its newest images, its old tool output cut short. Chosen once it got stuck. */
  lean?: boolean
  /** The thread it continues (`thread.handoff`), and the one that continues it. */
  continues?: string; continuedIn?: string
  /** When extensions woke its agent unattended in the past hour, which, and about what: its wake budget (`threads.ts`). */
  woke?: { at: number; by: string; source?: string }[]
}
export const ThreadDoc = defineDoc<ThreadMeta>({
  kind: 'superego.session', version: 1, scope: 'conversation', history: 'latest', fork: 'current',
  initial: () => ({ title: '', cwd: '', createdAt: 0 }), checkpointWhen: () => true,
})

/**
 * Drop from `meta` what older daemons kept that nothing reads now: a pane's `lastWidth`, from when a pane had a width of
 * its own while it was last. True when there was some.
 */
export function dropStale(meta: ThreadMeta): boolean {
  let dropped = false
  for (const pane of meta.panes ?? []) {
    if (!Object.hasOwn(pane, 'lastWidth')) continue
    delete (pane as Pane & { lastWidth?: unknown }).lastWidth
    dropped = true
  }
  return dropped
}

/** An extension's state with a thread. */
export const stateOf = (meta: ThreadMeta, name: string): Json | undefined =>
  meta.ext && Object.hasOwn(meta.ext, name) ? meta.ext[name] : undefined

/** One mounted thread: its conversation and a small watch that keeps its status current. */
export type Mounted = {
  conversation: Conversation; meta: ThreadMeta; live?: LiveState; lastEntryId?: number
  /** What the thread runs with (whose model it is, how hard it thinks) and has spent, and when anything last happened in it. */
  model?: string; provider?: string; thinking?: string; cost?: number; activeAt?: number
  /** The task of the last failed run it heard of (null: none), so each failure is looked at once. */
  failure?: number | null
  /** Its last failure, and how many runs in a row failed the same way (in memory: one after a restart). */
  failed?: { taskId: number; detail: string; times: number }
  /** The credentials (a hash) its provider had as its run started: a rejection is for those, not any stored since. */
  ranWith?: string
  /** What its last run did, in a line (see recap.ts): its done status says it. */
  recap?: string
  /**
   * Its newest entry worth the user's look (`newsWalk`), as last worked out, and the newest entry walked back from then
   * (`walked`): the next walk stops there. Done (unread) while it's newer than what they've seen.
   */
  news?: number; walked?: number
  /** Its tool calls running now (`pi.live`'s tool round), by call id: when each was first seen running (`threads.activity`). */
  calls?: Map<string, number>
  stop(): Promise<unknown>
}

/** A plain copy of JSON. */
export const clone = <T>(value: T): T => value === undefined ? value : JSON.parse(JSON.stringify(value)) as T

/** A path as told to the user: under their home folder, from `~`. */
export const shortPath = (path: string) => path === homedir() || path.startsWith(`${homedir()}/`) ? `~${path.slice(homedir().length)}` : path

export type Host = {
  options: DaemonOptions
  /** This machine, as other machines and clients know it: its daemon's id (kept in the data dir) and its hostname. */
  machine: { id: string; hostname: string }
  /** What this machine calls itself (Settings → Remote & Access → This machine → Name; else its hostname's first label). */
  machineName(): string
  settings: SettingsRegistry
  /** Every intent this daemon answers, its own and its extensions'. Reads and watches are plain methods. */
  router: Router<DaemonContext>
  /** The agent parts installed, which each turn selects from. */
  registry: ReturnType<typeof createRegistry>
  agent: AgentSettings
  flows: AuthFlows
  values: Values
  /** The threads mounted now, by id (see threads.ts). */
  mounted: Map<string, Mounted>
  /** Something clients see of the threads changed: those watching hear it once it settles. */
  changed(): void
  /** Hear `changed`, until the returned stop. */
  onChanged(listener: () => void): () => void
  /** Set once a restart is accepted (no new work starts), and as it closes. */
  state: { restarting: boolean; closing: boolean }
  /** Where threads work when created without a cwd, and a folder as a client gives it (`~` its home), or that one. */
  defaultCwd: string
  folderOf(cwd: string | undefined): string
  /** The folder agents share: skills, `AGENTS.md`. */
  agentsDir: string
  /** The user's login shell's environment, read once (login-env.ts). */
  loginEnv: () => Promise<LoginEnv>
  /** Where the user's own profiles are (`~/.superego/profiles`, then the profile sources'), and which projects' may run. */
  profileSources: ProfileSources
  allowances: Allowances
  /** The keys extensions own in profiles (`superego.profileKey`). */
  profileKeys: ProfileKeys
  /** This machine's projects (projects.ts). */
  projects: Projects
  /** How long an extension's setup (or a profile's modules loading) may take, in ms, and that said in words. */
  setupTimeout: number
  inTime: string
}
