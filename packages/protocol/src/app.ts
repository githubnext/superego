// An app built on Superego: its identity. Everything that names the app on disk, on the command line or on screen comes
// from here, so two apps (and two copies of one, in tests) never share a data dir, socket or lock.
import type { PaneActAbout } from './pane-acts.ts'
import type { PaneResumeAbout } from './pane-resume.ts'

export type AppConfig = {
  /** The display name: window titles, menus, notifications. */
  name: string
  /**
   * A lowercase slug: the data dir (`~/.<id>`), its socket and database, the command (`<id>`), the command a remote
   * machine runs (`<id> connect --start`), and the prefix of environment variables (`<ID>_HOME`, `<ID>_MODEL`, …).
   */
  id: string
  /** What the menu bar shows; a character or two. */
  glyph?: string
  /** What the app's own agent, the one that helps set the app up (`superego-agent.ask`), is called. Else it's the app's own. */
  agent?: string
  /** Where the app lives; sent to model providers as attribution. */
  url?: string
  /** macOS bundle identifier, reverse-DNS (`com.githubnext.superego`). Running from source it gets `.dev.<checkout hash>` added. */
  bundleId?: string
  /**
   * The loopback port sign-in pages send the browser back to, `http://127.0.0.1:<port>/…`: MCP servers' OAuth
   * (`/mcp/callback`). Fixed per app, since an authorization server registers the address. Unset: 1456.
   */
  callbackPort?: number
  /**
   * Where the released app looks for updates: a Squirrel.Mac JSON feed (`{ currentRelease, releases }`) naming the newest
   * release and its zip, which `pnpm release` writes. Only a release's build carries it. Unset: it doesn't update itself.
   */
  updateFeed?: string
}

export function defineApp(config: AppConfig): AppConfig {
  if (!/^[a-z][a-z0-9-]*$/.test(config.id)) throw new Error(`App id "${config.id}" must be lowercase letters, digits and dashes`)
  return config
}

/** The environment variable for `key` in this app: `SUPEREGO_HOME` for Superego, `MY_AGENT_HOME` for my-agent. */
export const envName = (app: AppConfig, key: string) => `${app.id.toUpperCase().replace(/-/g, '_')}_${key}`

/**
 * What tells a command it runs in a thread's shell, and whose (`SUPEREGO_THREAD=<thread id>`): set in the shell of every
 * agent's command, so the command line says so in `hello` (`from`) and the user's consent isn't an agent's to give.
 * It marks; it doesn't wall off: an agent runs as the user, and could run anything the user can.
 */
export const threadEnv = (app: AppConfig) => envName(app, 'THREAD')

/** The name of the app's own agent. */
export const agentName = (app: AppConfig) => app.agent ?? app.name

/** What `ssh <host>` runs to reach this app's daemon there, unless a machine says otherwise. */
export const remoteCommand = (app: AppConfig) => `${app.id} connect --start`

/**
 * (API ^5.92) A pane kind as an extension describes it (`ExtensionAbout.panes`): `about`, what it shows and its params,
 * told to the agent. An open pane of the kind is told to the agent by its id and kind alone (it's metadata, not leave to
 * read it), and `shares`: the params of it that are safe to say too (`['base']`: no secrets, nothing the user typed).
 * `private`: what it shows is the user's (a terminal's output), and the agent is told nothing of an open one but that.
 */
export type PaneKindAbout = {
  about: string; shares?: string[]; private?: boolean
  /**
   * (API ^5.93) The params that name what an open one shows (an editor's `path`): opening the kind with the same ones
   * keeps the pane open already (its other params taken in), never a second. `[]`: none do, so a thread has one of the
   * kind at most, whatever its params (Processes, a board). Unset: only the very same params do.
   */
  key?: string[]
  /**
   * (API ^5.93) What `pane_read` tells of an open one, in words (where it is, what's on screen, its version): the pane
   * kind answers it in the window (`usePaneActs`' `read`). Unset: it's not read.
   */
  read?: string
  /**
   * (API ^5.93) What the agent may do in an open one (`pane_act`), by name: an editor's `reveal`. Its UI half does each
   * (`usePaneActs`), the user's keys through the same handler.
   */
  acts?: Record<string, PaneActAbout>
  /**
   * (API ^5.94) Where `pane_read` and `pane_act` don't reach an open one (no `read`, or `private`): what does instead,
   * or why nothing does, in words for the agent ("browser_snapshot reads its page"; "what it prints is the user's").
   * Told with the kind, and with a refusal of either.
   */
  instead?: string
  /**
   * (API ^5.95) Where an open one comes back to, on any device (`PaneResumeAbout`): its UI half keeps it
   * (`usePaneResume`). Unset: it comes back as it opens.
   */
  resume?: PaneResumeAbout
  /** (API ^5.100) Never named in <panes_open>: open as a matter of course, so it says nothing about what "this" is. Still listed by pane_list, and still in a <selection> block. */
  quiet?: boolean
}

/** A pane kind's description, whichever way it's given. */
export const paneKindAbout = (about: string | PaneKindAbout): PaneKindAbout => typeof about === 'string' ? { about } : about

/**
 * What an optional extension is for, as Settings → Extensions & MCP groups it: `beside` a thread (panes and what fills them),
 * `agent` (what the agent can do and is told), `thread` (what the transcript and the composer show), `around` (getting
 * around the app: help, what's unread, focus).
 */
export type ExtensionGroup = 'beside' | 'agent' | 'thread' | 'around'

/**
 * Which optional extensions a machine turns on, before the user's own changes: `core`, the few a newcomer starts with
 * (an extension's `core: true`), or `full`, every one but the experimental.
 */
export type ExtensionPreset = 'core' | 'full'
/** The setting a machine keeps its preset in. */
export const EXTENSIONS_PRESET = 'extensions.preset'
/** The setting that turns an optional extension on or off on a machine. */
export const extensionSwitch = (name: string) => `extensions.${name}`
/** Whether `preset` turns an optional extension on: never an experimental one, which is in no preset. */
export const inPreset = (about: Pick<ExtensionAbout, 'core' | 'experimental'>, preset: ExtensionPreset) =>
  !about.experimental && (preset === 'full' || Boolean(about.core))
/**
 * Whether an optional extension is on until the user says otherwise: an experimental one by its own word (on, unless
 * `experimental: 'off'`), any other as `preset` has it.
 */
export const onByDefault = (about: Pick<ExtensionAbout, 'core' | 'experimental'>, preset: ExtensionPreset) =>
  about.experimental ? about.experimental !== 'off' : inPreset(about, preset)

/**
 * What an extension is, as both its halves declare it (spread into `defineDaemonExtension` and `defineUiExtension`).
 * `required`: part of what the app is. It can't be turned off on a machine (Settings → Extensions & MCP lists only the
 * others), a profile can't do without it, and nothing else decides that. Unset: optional.
 */
export type ExtensionAbout = {
  /** Lowercase, unique in the app: `agent-ui`, `files`. Everything it registers is named `<name>.<something>`. */
  name: string
  /** How Settings names it, and what it does there; the name, and nothing, when unset. */
  title?: string
  description?: string
  required?: boolean
  /** (API ^5.22) What it's for: where Settings → Extensions & MCP lists it. Unset: after the groups, on its own. */
  group?: ExtensionGroup
  /** (API ^5.22) In the Core preset, the few a newcomer starts with, as well as Full. Unset: Full only. */
  core?: boolean
  /**
   * (API ^5.22) Experimental: listed as such, apart from the presets. Its switch is its own: on until the user turns it
   * off (`true`), or off until they turn it on (`'off'`); picking Core or Full leaves it as it is.
   */
  experimental?: boolean | 'off'
  /**
   * (API ^5.70) Whether its agent parts' tools and prompt sections are in a thread from its first turn (`'always'`),
   * for one whose instructions shape every turn (task reporting) rather than a capability fetched when needed. Unset:
   * a core one (`core`) is always too; any other is loaded on request: the agent is told it in a line (its title and
   * description) and loads it with `load_extension` once the work calls for it. Its hooks, wraps and tasks apply
   * either way.
   */
  load?: 'always'
  /**
   * Its own version, semver: a major for a change its other half, a profile or a script relying on its methods,
   * actions, values or data can't follow; a minor for something added. Machines announce it. The window draws a UI
   * half for a machine's threads only where that machine runs it at the same major; a minor it relies on, the UI half
   * checks with `has(machine, 'ext:<name>@^1.2')`. Unset: 0.0.0.
   */
  version?: string
  /** The extension API it needs of the host, a semver range (`^1`, `^1.2`): a host it doesn't satisfy refuses it. Unset: any. */
  api?: string
  /**
   * The kinds of pane its UI half draws (`superego.pane(kind, …)` there), each with what it shows and the params it
   * takes: told to the agent, so pane_open can open them. Declared here, the window tells each machine, so an
   * extension whose work is all in the window needs no daemon half for its panes. A profile's are for its threads.
   * (API ^5.92) Or a `PaneKindAbout`: with what of an open one's params the agent may be told, or that it's private.
   */
  panes?: Record<string, string | PaneKindAbout>
  /**
   * Files of its own in the data folder that hold keys, or values that may be (`mcp-auth.json`), by name: an agent that
   * reads the data folder (the Superego agent) never reads them.
   */
  secrets?: string[]
}
