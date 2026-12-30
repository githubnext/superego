// The contract between the main process and the renderer, exposed as `window.superego` by the preload.
import type { ConnectionState, MachineConfig, MachineEntry as Base, MachineId } from '@superegotools/client/shared'
import type { AllowedUi } from '@superegotools/client'
import type { ActionInfo, ActionLogEntry, DeclaredSection, Methods, PageSite, VersionDrift } from '@superegotools/protocol'
import type { OwnerState } from './owner.ts'
import type { ServiceState } from './service.ts'
import type { DesktopRuntime, UpdateState } from './updates.ts'
import type { DrivingControlsLook } from './driving-controls.ts'

export type { ConnectionState, MachineConfig, MachineId }

/** A machine as the window shows it: what its link to it says, and what this computer adds. */
export type MachineEntry = Base & {
  /** A remote machine's Superego next to this computer's; absent when this computer can't tell. */
  drift?: VersionDrift
  /** Its Superego being updated (Update), or how that last went: the script's output so far. */
  update?: MachineUpdate
}

export type MachineUpdate = { state: 'running' | 'done' | 'failed'; log: string; error?: string }

/** The app's command on the PATH, as Settings → App & CLI → Command line shows it (see main/command-line.ts). */
export type CommandLineInfo = {
  /** Where it goes. */
  path: string
  /** Packaged, a script is installed; from a checkout, the bin is linked. Null: neither is there to offer. */
  kind: 'script' | 'link' | null
  /** Whether `path` is this app's (`installed`), something else's (`other`), or not there. */
  state: 'installed' | 'other' | 'missing'
  /** What a login shell runs for `<id>`, when it's installed but the shell finds something else, or nothing. */
  shadowed?: string | null
  /** Why the login shell couldn't be asked what it runs for `<id>` (it timed out, say): whether it's found is unknown. */
  lookupError?: string
  /** The app runs from a temporary copy (macOS App Translocation): it can't install until it's moved to Applications. */
  translocated?: boolean
}

/** A notification from a machine's daemon, `$connection` when a link's state changes, or `$machines` with the whole list. */
export type SuperegoEvent = { machine: MachineId; method: string; params: unknown }

export type CallResult = { ok: true; result: unknown } | { ok: false; error: { kind: string; message: string; data?: Record<string, unknown> } }

/** Status of the iOS app's bundled on-device speech model (Parakeet). */
export type IosDictationStatus = { ready: boolean; downloading: boolean; progress?: number }

/** Events pushed by the iOS app while preparing or recording bundled dictation (`superego-ios-dictation`). */
export type IosDictationEvent =
  | { type: 'level'; level: number; duration: number }
  | { type: 'download'; progress: number }
  | { type: 'stopped'; reason?: string }
  | { type: 'error'; message: string }

/** Native bundled dictation operations exposed on `window.superego.ios.dictation`. */
export type IosDictationBridge = {
  status(): Promise<IosDictationStatus>
  prepare(): Promise<{ ready: boolean }>
  start(): Promise<{ started: boolean }>
  stop(): Promise<{ text: string; duration: number }>
  cancel(): Promise<{ cancelled: boolean }>
  onEvent(listener: (event: IosDictationEvent) => void): () => void
}

export type SuperegoBridge = {
  call(machine: MachineId, method: string, params: unknown): Promise<unknown>
  machines(): Promise<MachineEntry[]>
  onEvent(listener: (event: SuperegoEvent) => void): () => void
  /** Set in a browser (the daemon's Web access), where there is no desktop: no machines to add, no folders to pick. */
  web?: boolean
  /**
   * Only inside the iOS app's window (iPhone and iPad): what its native side offers that a page can't do itself
   * (`capabilities`, and bundled on-device `dictation`). External links use normal browser navigation, and the page
   * closes the keyboard by `blur()`, as in a browser.
   */
  ios?: {
    capabilities(): Promise<string[]>
    dictation?: IosDictationBridge
  }
  /** Where an artifact (an HTML file in a thread's folder) is served from, sandboxed, with its relative files beside it. */
  artifactUrl?(machine: MachineId, thread: string, path: string): string
  /**
   * Where a web page on `machine` loads from on this computer: a `localhost` address on another machine is forwarded
   * from there (main/forwards.ts), at the same port when it's free here; anything else is as it is. Absent where it
   * can't (a browser).
   */
  forward?(machine: MachineId, url: string): Promise<string>
  /**
   * A web page in a view of its own laid over the window (main/web-views.ts): a top-level page, as a browser tab has it,
   * so its cookies are first-party and a page that refuses to be framed loads. Absent in a browser, where a pane frames it.
   * `pane`: the pane whose page it is (the agent can drive it); `machine`: whose thread it shows (`pane`'s, else this
   * computer's): another machine's pages have a session of their own (cookies, storage), kept off this computer.
   */
  webView?(options: { url: string; partition: WebViewPartition; pane?: WebViewPane; machine?: MachineId }): BridgeWebView
  /**
   * Open a channel of `kind` on a machine's daemon: a byte stream both ways (a terminal's). Absent from a bridge
   * that can't; in a browser, another machine's goes through the daemon that served the page.
   */
  channel?(machine: MachineId, kind: string, params: unknown): Promise<BridgeChannel>
  /**
   * Where a dropped or picked file is on this computer (Electron's `webUtils.getPathForFile`): a file's or a folder's
   * path, or `''` for one that isn't on disk (dragged from a web page). Absent in a browser, where there's no path.
   */
  pathForFile?(file: File): string
}

/**
 * One of the protocol's channels (a byte stream), as the window holds it. What the daemon sends comes to `onData` a
 * chunk at a time, the next once the listener's promise settles, so a slow reader slows the sender; `write` sends,
 * `close` gives up. `onClose` hears it end: closed from either side, or with the link (a reason then).
 */
export type BridgeChannel = {
  write(bytes: Uint8Array): void
  onData(listener: (bytes: Uint8Array) => void | Promise<void>): void
  onClose(listener: (reason?: string) => void): void
  close(): void
}

/**
 * Whose page a web view is: a pane of a thread on a machine (as the window names the machine). The agent drives a
 * pane's page by it (main/pages.ts); a view without one (a pane's second drawing) isn't driven.
 */
export type WebViewPane = { machine: string; thread: string; pane: string }

/**
 * Who is using a page the agent drives (main/pages.ts): the agent (it holds the page now, from its first step to its
 * run's end), or the user, who took it over and has it until they hand it back. None: nobody is driving it.
 */
export type Driving = { by: 'agent' | 'user' }

/**
 * Whose cookies and storage a web view has: web pages share theirs, kept between launches (`persist:browser`), as a
 * browser keeps a profile's; an artifact's (an HTML file of a thread's) are its own, gone as the app quits. Each other
 * machine's threads' pages have their own of each (main/web-views.ts).
 */
export type WebViewPartition = 'browser' | 'artifact'

/**
 * A box in the window's page, in its CSS pixels. With a `layout` (a page at a set size), the page in it is laid out at
 * that size whatever the window's zoom (what its media queries see), and drawn to fill the box (smaller, when the box is
 * shrunk by a CSS transform). With a `radius`, its corners are rounded by that much, all four (the box's own corners: a
 * view can't be cut by the page, so it's rounded itself). The host's release shortcut travels with its placement,
 * so a kept page takes the policy of the window showing it, including when handed over from another window. So do the
 * controls over it while the agent drives it (`controls`: how they look there; none, the host draws its own).
 */
export type WebViewRect = { x: number; y: number; width: number; height: number; radius?: number; releaseOnShiftEscape?: boolean; layout?: { width: number; height: number }; controls?: DrivingControlsLook }

/** Where a web view's page is, as its window's main process tells it. */
export type WebViewState = {
  url: string
  title: string
  loading: boolean
  /**
   * How far its load has come while `loading`, 0–1, from the milestones Chromium tells of (the navigation started, its
   * response came, the document parsed); none when it's not loading. A page doesn't say more than that.
   */
  progress?: number
  canGoBack: boolean
  canGoForward: boolean
  /** Why the page last asked for didn't load (it isn't there, a certificate refused), or that it crashed. */
  error?: { code: number; description: string; url: string }
  /** What the page asks the user for now (a web page's), until they answer (`BridgeWebView.answer`). */
  ask?: PermissionAsk
  /** A link the page asks to open in an app of this computer's, until the user answers (`BridgeWebView.answerOpen`). */
  open?: OpenAsk
  /** A dialog of the page's open now (the first, if several frames have one), until it's answered (`BridgeWebView.answerDialog`). */
  dialog?: PageDialog
}

/**
 * A page's dialog, drawn by its pane over the page in place of a native one: `alert`, `confirm`, `prompt` (its
 * `value` the answer so far), or `beforeunload` (the page asks to stay as it's left: answered yes, it's left). `origin`
 * is the frame's that opened it, as the pane says who asks. Answered by the user, or the agent driving the page.
 */
export type PageDialog = { id: number; type: 'alert' | 'confirm' | 'prompt' | 'beforeunload'; message: string; value?: string; origin: string }
/** A dialog's answer: OK (`accept`) or Cancel, and a prompt's text. */
export type PageDialogAnswer = { accept: boolean; value?: string }

/**
 * What a web page in a Browser pane may ask the user for: to reach apps on this computer (its loopback addresses) or devices on
 * its network, the camera, the microphone, to show notifications. Anything else is refused.
 */
export type SitePermission = 'loopback-network' | 'local-network' | 'camera' | 'microphone' | 'notifications'
/**
 * The sites (`github.com`, not an origin) the agent may use in every thread of a machine, by machine id (`local`: this
 * computer's): the user's "Always allow", answering the agent's browser tools in a window of this app.
 */
export type AgentSites = Record<string, string[]>
/** A site asking for one or more permissions at once (the camera and the microphone, say). */
export type PermissionAsk = { origin: string; kinds: SitePermission[] }
export type SiteAnswer = 'granted' | 'denied'
/** What the user said, by site (origin) and permission. */
export type SitePermissions = Record<string, Partial<Record<SitePermission, SiteAnswer>>>
/**
 * A web page sending the user to a link of a scheme that isn't the web's (`com-okta-authenticator:`, `zoommtg:`,
 * `mailto:`), to open in the app here that opens those (`app`, by name, when the system says): `origin`, the page's, if it's
 * a web page's (only then can it be let open them always). `error`: opening it failed, and why.
 */
export type OpenAsk = { url: string; scheme: string; origin?: string; app?: string; error?: string }
/** The user's answer to an `OpenAsk`: open it this once, open such links from that site without asking from now, or not. */
export type OpenAnswer = 'open' | 'always' | 'cancel'
/** The schemes (`zoommtg:`) each site (origin) opens in their app without asking, as the user said. */
export type SiteApps = Record<string, string[]>

/**
 * What a web view tells its pane: where it is now; that it took the keyboard (Return, a click into it); a file it saved (to the
 * Downloads folder, as a browser does); something it asked for that was refused (geolocation, or anything an artifact
 * asks for), or that the system keeps from the app.
 */
export type WebViewEvent =
  | { type: 'state'; state: WebViewState }
  | { type: 'focus' }
  /** Actual keyboard ownership, including loss of window focus. */
  | { type: 'keyboard'; active: boolean; canRelease?: boolean }
  | { type: 'release' }
  | { type: 'download'; name: string; path: string; state: 'progressing' | 'completed' | 'cancelled' | 'interrupted' }
  | { type: 'denied'; permission: string }
  /** It opens a window at `url`, a web page (a `target="_blank"` link, `window.open`): not opened, its pane's to open. */
  | { type: 'openWindow'; url: string }
  /** The user allowed the site the camera or microphone, but the system doesn't let the app use it. */
  | { type: 'blocked'; permission: 'camera' | 'microphone' }
  /**
   * The page wasn't let open a link of `scheme` in an app: one no page opens (`unsafe`), or the page is another
   * machine's thread's, whose apps are that machine's (`elsewhere`).
   */
  | { type: 'refusedOpen'; scheme: string; why: 'unsafe' | 'elsewhere' }
  /** It changed (loaded, was scrolled or typed in) and has been left alone a moment since: a still of it now is up to date. */
  | { type: 'settled' }
  /** Who is using it now, as the agent drives it (`Driving`); null as nobody is. */
  | { type: 'driving'; driving: Driving | null }
  /** The site it's on now, and whether the agent may use it there, as either changes. */
  | { type: 'access'; access: PageSite }
  /** The user pressed Stop over the page (`WebViewRect.controls`): the agent's run is the host's to stop. */
  | { type: 'stopAgent' }
  /** The controls over the page can't be drawn: the window shows its own, over a still of it. */
  | { type: 'controlsFailed' }
  /** The agent is to act in it, and it isn't in the user's sight: its pane, brought forward and scrolled into view. */
  | { type: 'reveal' }
  /**
   * The pane's page is another window's now (`elsewhere`; the app has one page for a pane): this window shows a still
   * of it, and Show here (`claim`), until it comes here. It comes by itself once the other window stops drawing it.
   */
  | { type: 'elsewhere'; elsewhere: boolean }

/**
 * A web page over a pane, held by the main process (main/web-views.ts). It draws above the window's page, wherever it's
 * placed: `place` puts it at `rect`, or (not `shown`) keeps it that size out of sight, for a still of it (`snapshot`)
 * to show in its place while something of the window's is over it (see renderer/web-view.tsx); null hides it.
 */
export type BridgeWebView = {
  place(rect: WebViewRect | null, shown: boolean): void
  load(url: string): void
  /** Back or forward: the user's, from the pane's toolbar (it takes the page from the agent driving it). */
  go(by: -1 | 1): void
  /** The pane's page, shown in another window (`elsewhere`), brought here: the user's Show here. */
  claim(): void
  /** Load it again: the user's (`user`, from the toolbar: it takes the page from the agent), or the pane's own, as what it shows changed. */
  reload(by?: 'user'): void
  /** Stop loading what it's loading: the user's, from the toolbar. */
  stop(): void
  /** Give it the keyboard (`true`), or, if it has it, give it back to the window. */
  focus(on: boolean): void
  /** A still of the page as it is now, as an image's bytes (JPEG); none while it has nothing drawn. */
  snapshot(): Promise<Uint8Array | null>
  /**
   * Run `code` (a script's source) in the page, in a world of the app's own beside the page's (its DOM, not its
   * scripts' globals): what it ends with, awaited if it's a promise, as structured data.
   */
  run(code: string): Promise<unknown>
  /** A part of the page as it's drawn now (`rect`, in the page's CSS pixels), as an image's bytes (PNG); none when nothing is. */
  capture(rect: { x: number; y: number; width: number; height: number }): Promise<Uint8Array | null>
  /** Show a file it saved in the Finder (or the system's file manager). */
  reveal(path: string): void
  /** The user's answer to what the page asks now (its state's `ask`). */
  answer(allow: boolean): void
  /** The user's answer to the link it asks to open in an app (its state's `open`). */
  answerOpen(answer: OpenAnswer): void
  /** The user's answer to the page's dialog `id` (its state's `dialog`): it takes the page from the agent driving it. */
  answerDialog(id: number, answer: PageDialogAnswer): void
  /** The user takes the page from the agent driving it (`take`), or hands it back (`handBack`). */
  drive(op: 'take' | 'handBack'): void
  onEvent(listener: (event: WebViewEvent) => void): void
  close(): void
}

/** An artifact's address on the desktop: superego-artifact://<machine>/<thread>/<path>, served by the main process. */
export const artifactUrl = (machine: MachineId, thread: string, path: string) =>
  `superego-artifact://${encodeURIComponent(machine)}/${encodeURIComponent(thread)}/${path.split('/').map(encodeURIComponent).join('/')}`

export const CHANNEL = {
  call: 'superego:call', machines: 'superego:machines', event: 'superego:event', forward: 'superego:forward',
  // A window's web views (main/web-views.ts): opened, told what to do, a still of one, and what they tell their pane.
  viewOpen: 'superego:view-open', view: 'superego:view', viewSnapshot: 'superego:view-snapshot', viewEvent: 'superego:view-event',
  viewRun: 'superego:view-run', viewCapture: 'superego:view-capture',
  // A window's protocol channels, held for it by the main process: opened, ready for data (once the window knows its
  // id), their data, written, read and closed; the main process drops all of a window's as its page (re)loads.
  open: 'superego:ch-open', start: 'superego:ch-start', data: 'superego:ch-data', write: 'superego:ch-write', ack: 'superego:ch-ack', close: 'superego:ch-close',
} as const
/** What the main process tells a window of one of its channels: a chunk, or that it closed (and why, when it failed). */
export type ChannelEvent = { id: string; data: Uint8Array } | { id: string; closed: true; reason?: string }

/** A thread in a window: the one it shows, or one to show. */
export type ThreadRef = { machine: MachineId; thread: string }

/**
 * The methods the app answers as the machine `APP` (shared/app-settings.ts), besides its actions (`action.list`): the
 * desktop's main process answers all of them (main/app-endpoint.ts), a browser's page those it can (web-bridge.ts).
 */
export type AppHandlers = {
  'settings.watch'(params: Methods['settings.watch']['params']): Promise<Methods['settings.watch']['result']>
  unwatch(params: { sub: string }): Promise<null>
  /** A window's UI halves declare their settings; the app keeps them with its own. */
  'settings.register'(params: { section: DeclaredSection }): Promise<null>
  'action.list'(): Promise<ActionInfo[]>
  'action.log'(): Promise<ActionLogEntry[]>
  /** How Superego sits on the desktop now. */
  'service.get'(): Promise<ServiceState>
  /** Whether another install has this computer's daemon, service or command line (main/owner.ts). */
  'owner.get'(): Promise<OwnerState>
  /** Where updating the app itself stands (main/updates.ts). */
  'update.get'(): Promise<UpdateState & { runtime?: DesktopRuntime | undefined }>
  /**
   * The page is listening for app events: answer with what it was asked to show before it was, and whether the window
   * is full screen (then `app.fullScreen` as that changes).
   */
  'app.ready'(): Promise<{ open?: ThreadRef; settings?: boolean; fullScreen?: boolean }>
  /**
   * Whether the window's build (the hash of the main process's sources as the window was loaded) differs from the one
   * the main process runs: then the window calls what the main process may not know, until the app restarts.
   */
  'app.build'(params: { build?: string }): Promise<{ differs: boolean }>
  /** The profile UIs from other machines allowed to run in this computer's windows (see profile-ui.ts). */
  'profileUi.allowed'(): Promise<AllowedUi[]>
  /** The ones put off ("Not now"), for the sources they were then: the window doesn't ask about those again. */
  'profileUi.declined'(): Promise<AllowedUi[]>
  /** A folder on this computer, chosen in the system's dialog; null when cancelled. */
  'app.pickFolder'(params: { defaultPath?: string }): Promise<string | null>
  /**
   * A file saved on this computer where the user picks in the system's dialog (`name` suggested): `data`, base64, as
   * its bytes. Its path; null when cancelled.
   */
  'app.saveFile'(params: { name: string; data: string }): Promise<string | null>
  /**
   * Another window, beside the one asking, starting as a copy of it: `state` is its own state, as its storage keeps it
   * (see local-state.ts), which the new one takes as its own.
   */
  'app.newWindow'(params: { state?: unknown }): Promise<null>
  /** Every window's id, open or kept to reopen: a window's storage keeps the state of these alone. */
  'app.windows'(): Promise<string[]>
  /**
   * The shortcuts that run actions in this window now. While a page in one of its panes has the keyboard, the page gets
   * key presses and the window never sees them: these are taken first and sent on (`app.key`).
   */
  'app.boundKeys'(params: { keys: string[] }): Promise<null>
  /**
   * The files edited in this window and not yet saved (auto-save off), by path: asked about before the window closes or
   * the app quits. Asking for them saved, the app sends `app.saveUnsaved`; the window says what's left after.
   */
  'app.unsaved'(params: { files: string[] }): Promise<null>
  /**
   * The thread the window shows now (none: null): while the window has the focus, the app icon's count leaves it out.
   * A browser's page counts for itself (renderer/notifications.tsx).
   */
  'app.shown'(params: { selection: ThreadRef | null }): Promise<null>
  /** Update another machine's Superego (the window's `machine.update` action): its output shows on the machine's row in Settings. */
  'app.updateMachine'(params: { machine: string }): Promise<{ updated: boolean }>
  /** How the app sits on the desktop now: for the smoke test. */
  'app.desktop'(): Promise<{ menuBar: boolean; dockHidden: boolean }>
  /**
   * Where the system draws the window's buttons over the title bar (main/app-windows.ts's `overlay` chrome): the colour
   * of their symbols, the bar's text, as the page's theme has it now; and the bar's height in the page's CSS pixels.
   */
  'app.titleBar'(params: { symbolColor: string; height: number }): Promise<null>
  /** The app menu, where the window has no menu bar: popped up at `x`, `y` (the page's CSS pixels). */
  'app.menu'(params: { x: number; y: number }): Promise<null>
}
/**
 * The ones a page in a browser answers too (web-bridge.ts): the rest are the desktop's alone (its windows, folders,
 * shortcuts over a pane's page, the Dock), and answer `unsupported` there.
 */
export type BrowserAppHandlers = Pick<AppHandlers,
  'settings.watch' | 'unwatch' | 'settings.register' | 'action.list' | 'action.log' | 'service.get' | 'app.ready' |
  'profileUi.allowed' | 'profileUi.declined'>
