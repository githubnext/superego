// The pages this app hosts for its daemons to drive: a Browser pane's page (a web view, web-views.ts), used by the agent
// through DevTools commands its daemon sends (`page.drive`, protocol/pages.ts), in the user's sight. The app holds the
// page, so the rules are kept here, whatever extension asks:
//
// - Which page: the one of the thread's pane on the machine asking, wherever it is. Acting in it or taking it somewhere
//   asks for it in the user's sight first (its pane brought forward and scrolled to, in the thread shown), once; not
//   coming, it's used out of sight, as one no window has is, and the app says so (`inSight`, `sight`).
// - Which commands: PAGE_COMMANDS. Script in worlds the session made (`Page.createIsolatedWorld`), on objects it was
//   handed there; and, deliberately, `Runtime.evaluate` in a page's own world (its default context, in a frame on
//   this computer or its network: `localTo`) for a value alone, with nothing beyond the page's own powers
//   (PAGE_WORLD_PARAMS: no command line API, no user gesture, no CSP bypass). Not on another site: the agent's script
//   there could read what the user typed into a password field, or fill one in. A world of the session's reads what
//   the page's can too (its DOM, field values, storage of its origin, cookies without HttpOnly), but runs the
//   extension's script, not the agent's. `Page.reload` takes no script to run (`scriptToEvaluateOnLoad` would, in the
//   page's world). Files go into a file field only (`DOM.setFileInputFiles`; the daemon keeps them to the thread's
//   folder), and into a page beyond this computer (or a frame of one in it) only as the user said for those files
//   there, each time (`upload`). A response's body only of a request to a page the agent may use, its JSON's secrets
//   masked, capped (BODY_CAP); never a request's (a sign-in's carries the password).
// - Which sites: local pages (`localPage`: this computer and its network), the thread's HTML files, a blank page (one
//   the page went to itself is its maker's site: `addressOf`), and the sites
//   (`siteOf`) the user let the agent use, in that thread (`allow`) or always (Settings → App & CLI → Site permissions, `sites`);
//   and that for each frame a command reaches, not only the page's: a click lands, a key types, a screenshot shows only
//   in frames of those (a page can frame a site the user is signed in to; a frame of another site is its own). One
//   not allowed is refused saying which (`site_not_allowed`, `{ site }`), for the daemon to ask the user. While the
//   agent has the page it doesn't leave them (a link, a redirect, a script), nor opens windows in the user's browser;
//   it's told so instead. What the page does elsewhere (a request's address, a frame's, a dialog's or the console's
//   words from another site) reaches the session as the address's origin at most, and a request's headers never
//   carry its cookies or credentials (SECRET_HEADER).
// - Dialogs: the page's are drawn by its pane (page-dialogs.ts), not answered through DevTools. The session hears of
//   the one shown (PAGE_EVENTS.dialog; another site's frame's without its words) and answers it (`answer`), unless it's
//   another site's frame's: that's the user's. A frame is judged by its address (`frameAddress`): a blank one by the
//   origin it runs as, its maker's. A page asking to stay as the agent takes it elsewhere is left (told).
// - Never the user's secrets or clipboard: no typing (a key, inserted text) while the focus is in a password, one-time
//   code or card field (`secretField`), looked for where the focus really is (through frames and shadow roots), nor in
//   a frame of another site's; no key that copies, cuts or pastes on any platform (`clipboardKey`), no editing command
//   beyond KEY_COMMANDS.
// - Who has it: the agent while its session holds the page; the user from the moment they click or type in it (the
//   session's own mouse events, at the point it sent them, don't count), use its toolbar or its keys (reload, back),
//   or press Take over, until they hand it back (or send the thread a message, which the daemon passes on as
//   `handBack`). Taking over ends the session: the agent hears it at once.
//
// - Frames run apart: a frame of another site runs in a process of its own (site isolation), a DevTools target of its
//   own. While a session holds the page, each is attached to (`Target.setAutoAttach`, flat sessions on the one
//   attachment, those in them too) and offered to it (`frames`, `send`'s `frame`), under the same rules as the page:
//   its commands only while it's of a site the agent may use (a process keeps to its site, so a frame's target does
//   too), its worlds, objects and requests its own; input, navigation and screenshots only to the page, a point there
//   followed into the frames it lands in (each frame's view placed at its `<iframe>`'s content box), the focus followed
//   into them, a screenshot looked into them for another site's.
//
// A page takes one DevTools attachment at a time (a second `attach` throws), so the one attachment is shared: the
// session's, and a still's (`hold` / `release`, for web-views.ts's screenshot fallback). DevTools itself coexists.
import type { WebContents } from 'electron'
import {
  AGENT_MARKS, attributesOf, grantableSite, clipboardKey, KEY_COMMANDS, localPage, loopbackOf, PAGE_COMMANDS, PAGE_EVENTS, PAGE_SCRIPT_COMMANDS, PAGE_WORLD_PARAMS, RpcError, secretField, siteOf,
  type Json, type PageBlocked, type UploadRefusal, type PageCapture, type PageDialogInfo, type PageDrive, type PageEvent, type PageFound, type PageFrame, type PageInfo, type PageOpen, type PageSite, type RpcPeer,
} from '@superegotools/protocol'
import { artifactUrl, type Driving, type PageDialog, type PageDialogAnswer, type WebViewEvent, type WebViewPane, type WebViewPartition } from '../shared/bridge.ts'

/** How long a page has to answer a command before it's given up on: a hidden or wedged page never answers input. */
export const COMMAND_TIMEOUT = 10_000
/** How long after a dispatched mouse event its echo may still come (`before-mouse-event`), not counted as the user's. */
const ECHO_MS = 100
/** How long a page out of the user's sight has to come into it, asked to, before it's used out of sight. */
export const REVEAL_MS = 1_500
/** The world the app reads the page from itself (where the focus is): never a session's. */
const APP_WORLD = 'superego-pages'
/** The isolated world (Electron's numbering) the app clears a session's marks from. */
const MARKS_WORLD = 1002
/** The isolated world a still (`capture`) waits for its page to come to rest in. */
const CAPTURE_WORLD = 1003
/** How long a page has to load and come to rest for a still, unless asked for less; and at most. */
const CAPTURE_MS = 15_000
const CAPTURE_MS_MAX = 60_000
/** A still's largest side, in CSS pixels. */
const CAPTURE_MAX = 4096
/**
 * In a page: once its fonts are ready, its images decoded (a second each, at most) and two frames drawn, so a still
 * shows it at rest.
 */
const AT_REST = `(async () => {
  await document.fonts?.ready
  await Promise.race([Promise.all([...document.images].filter((img) => !img.complete).map((img) => img.decode().catch(() => {}))), new Promise((r) => setTimeout(r, 1000))])
  // Two frames drawn; a page no window shows may draw none, so not past a moment.
  await Promise.race([new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))), new Promise((r) => setTimeout(r, 200))])
  return true
})()`
/** The commands that act in the page or take it somewhere: the page asked into the user's sight first. */
const IN_SIGHT = new Set(['Input.dispatchMouseEvent', 'Input.dispatchKeyEvent', 'Input.insertText', 'Page.navigate', 'Page.reload', 'Page.navigateToHistoryEntry', 'DOM.setFileInputFiles'])
/** How long the user's yes to an upload holds, for the step to try it again. */
const UPLOAD_GRANT_MS = 60_000
/** How much of a request's body a session is given (characters): past it, cut, and said to be. */
export const BODY_CAP = 64_000
/** A request's or response's header that carries the user's sign-in or other secrets: never told. */
const SECRET_HEADER = /cookie|authori[sz]ation|auth|token|secret|session|api-?key|csrf|xsrf|signature|password|credential/i
/** The key events that do something (an up only ends one). */
const KEY_DOWNS = new Set(['keyDown', 'rawKeyDown', 'char'])
/** The fields of an event or result that are addresses: said as their origin when they're beyond the local pages. */
const URL_FIELDS = new Set(['url', 'documentURL', 'baseURL', 'unreachableUrl', 'userTypedURL'])
/** The commands that go to the page itself, never a frame run apart: input lands in frames from a point in the page. */
const PAGE_ONLY = new Set(['Input.dispatchMouseEvent', 'Input.dispatchKeyEvent', 'Input.insertText', 'Page.navigate', 'Page.reload', 'Page.getNavigationHistory', 'Page.navigateToHistoryEntry', 'Page.captureScreenshot'])
/** How the page's frames run apart are attached to: flat sessions on its one attachment, frames only, running on. */
const AUTO_ATTACH = { autoAttach: true, waitForDebuggerOnStart: false, flatten: true, filter: [{ type: 'iframe' }] }
/** How deep frames run apart are followed into one another (a point, the focus, a screenshot). */
const NESTED_MAX = 8
/** How far a frame's view may differ from its `<iframe>`'s content box (its scroll bars) before it's taken as drawn scaled. */
const SCROLLBARS = 24

/** A frame as Electron has it (the parts read here). */
type FrameLike = { url: string; origin?: string; frames: FrameLike[]; parent?: FrameLike | null }

/** A page as the broker sees it, registered by web-views.ts. */
export type HostedPage = {
  contents: WebContents
  pane: WebViewPane
  /** Whether its pane draws it in a window (shown, or drawn out of sight while something's over it). */
  placed(): boolean
  /** Whether it's in the user's sight: placed at its pane, whole, nothing of the window's over it. */
  shown(): boolean
  /** Whether it's in a window of the user's (drawn there by its pane or not), which may bring its pane forward. */
  windowed(): boolean
  /**
   * Draw it for the agent where no pane does (`on`), so it answers input and draws for screenshots: in a window that
   * doesn't draw its pane now, out of the window's sight; in none, as a page of no window, kept awake. Off as the
   * session ends.
   */
  unseen(on: boolean): void
  /** Whether a URL is one of the app's own HTML files' (an artifact's), which the agent may drive too. */
  artifact(url: string): boolean
  tell(event: WebViewEvent): void
  /** The dialog its pane shows now, and the address of the frame that asked it. */
  dialog(): { dialog: PageDialog; url: string } | undefined
  /** Answer dialog `id`: false if it isn't waiting. */
  answerDialog(id: number, answer: PageDialogAnswer): boolean
}

/** What web-views.ts tells the broker of a page, and asks of it. */
export type PageHandle = {
  /**
   * The user pressed a key (`key`), a mouse button (`mouse`, at a point in the view of the page, or of the frame run
   * apart it landed in), or used its pane's toolbar on it (`toolbar`): theirs, unless it's the session's own mouse
   * event coming back.
   */
  input(kind: 'key' | 'mouse' | 'toolbar', at?: { x: number; y: number }): void
  /** Whether the page may go to `url` (its own navigation: a link, a redirect, a script). Not, it's told why. */
  mayGo(url: string): boolean
  /** Whether a window the page opens (at `url`) may open in the user's browser. Not, it's told why. */
  mayOpen(url: string): boolean
  /** The user's Take over and Hand back, from the pane. */
  take(): void
  handBack(): void
  /** The dialog its pane shows changed (one opened, or was answered): the session hears it. */
  dialogChanged(): void
  /** The page asks to stay as it's left: whether it's left, as the agent has it (told so). */
  mayLeave(): boolean
  /** Its pane came to draw it in a window, or stopped (`HostedPage.placed`). */
  placedChanged(): void
  /** Whether the agent's session holds it: then it stays, in no window if need be, when its window lets go of it. */
  inUse(): boolean
  /** The page is gone: its session ends. */
  close(): void
}

/**
 * Open a pane's page at `url` (`partition`'s), in no window, for the agent to use where nobody sees it; registered
 * (`Pages.add`) before it settles, which is once it has loaded (or failed to).
 */
export type PageOpener = (pane: WebViewPane, url: string, partition: WebViewPartition) => Promise<void>

/**
 * A page of no pane, for a still (`capture`): in `machine`'s threads' browser session, laid out at `size` where no
 * window shows it, never going where `mayGo` refuses. `close` lets it go.
 */
export type PageCapturer = (machine: string, size: { width: number; height: number }, mayGo: (url: string) => boolean) => { contents: WebContents; close(): void }

/**
 * Addresses on the threads' machines, and here: another machine's `localhost` loads here through a forward (forwards.ts),
 * and the agent there hears its own.
 */
export type PageAddresses = {
  /** Where an address on `machine` loads from here (`Forwards.urlFor`). */
  here(machine: string, url: string): Promise<string>
  /** What a page here is on `machine` (`Forwards.back`): none for this computer's own loopback, not the machine's. */
  back(machine: string, url: string): string | undefined
  /** The machine's forwards listening here at another port than its own: here, to the machine's. */
  ports(machine: string): ReadonlyMap<number, number>
}

type Session = {
  id: string
  page: Entry
  notify(event: PageEvent): void
  /**
   * The execution contexts it made (`Page.createIsolatedWorld`), and the remote objects it was handed in them, each by
   * `keyIn` (ids are a process's own: a frame run apart numbers its own).
   */
  worlds: Set<string>
  objects: Set<string>
  /** The page's execution contexts (`keyIn`): their origin (to tell what the console says from where), their frame, whether it's the frame's own world. */
  contexts: Map<string, { origin: string; frameId?: string; page: boolean }>
  /** The requests the page made (`keyIn`): where to (whether their bodies may be read). */
  requests: Map<string, string>
}

/** An id of the page's (`frame` none) or of a frame run apart: as the session's state keeps it. */
const keyIn = (frame: string | undefined, id: string | number) => `${frame ?? ''}\n${id}`

/**
 * A frame of the page run apart from it (another site's, in a process of its own), attached to as a DevTools session
 * of its own (`session`): its frame id (its target's), its parent frame's (the one with its `<iframe>`), its address.
 */
type FrameTarget = { session: string; frame: string; parent: string; url: string }

/**
 * The session's last mouse button press: where (in the page's view; `points`, there and in the view of each frame run
 * apart it lands in, where its echo says it is), whether it's under way, when it last answered. Its echo isn't the
 * user's.
 */
type Pressed = { x: number; y: number; points: { x: number; y: number }[]; pending: number; at: number }

/**
 * Who controls a hosted page now:
 * - `idle`: free (neither agent nor user takeover).
 * - `user`: the user took it over; theirs until they hand it back.
 * - `agent`: an agent session holds it, with its sight/reveal state, in-flight mouse press echo, and DevTools listener.
 */
type Control =
  | { kind: 'idle' }
  | { kind: 'user' }
  | { kind: 'agent'; session: Session; unseen: boolean; unrevealed: boolean; pressed?: Pressed; offMessage: () => void }

type Entry = HostedPage & {
  control: Control
  /** Holders of its DevTools attachment: the session, a still being taken. */
  holds: number
  /** Its frames run apart, attached to while a session holds it, by frame id; their attaching under way (those in them). */
  targets: Map<string, FrameTarget>
  attaching: Set<Promise<unknown>>
}

/**
 * A frame of the page's (DevTools' `Page.getFrameTree`, the page's and each frame run apart's) as the rules see it: where
 * it is, whether it's one to act in, and the frame run apart whose process it's in (`target`; none: the page's).
 */
type FrameInfo = { id: string; url: string; ok: boolean; local: boolean; target?: string }
type FrameTree = { frame: { id: string; url: string; securityOrigin?: string }; childFrames?: FrameTree[] }
/** A DOM node as DevTools describes it (the parts read here). */
type DomNode = {
  backendNodeId: number; nodeName: string; attributes?: string[]; frameId?: string; documentURL?: string
  children?: DomNode[]; shadowRoots?: (DomNode & { shadowRootType?: string })[]; contentDocument?: DomNode
}
type Box = { x: number; y: number; width: number; height: number }

export type Pages = ReturnType<typeof createPages>

/**
 * The sites the user let the agent use in every thread of a machine (Settings → App & CLI → Site permissions), kept with the app's:
 * made only by their "Always allow" in a window here (`app.sites.allowAgent`), never by a daemon.
 */
export type AlwaysSites = { always(machine: string, site: string): boolean }

export type PagesOptions = {
  /** The platform the pages run on: a middle click pastes the selection on Linux. */
  platform?: NodeJS.Platform
  /** How long a page out of sight has to come into it (REVEAL_MS). */
  revealMs?: number
  /** The sites the agent may use always, by machine. None: none. */
  sites?: AlwaysSites
  /** Other machines' addresses (forwards.ts). None: only this computer's threads' pages, its own loopback theirs. */
  addresses?: PageAddresses
  /** The pages driven where no window draws them changed (`unseen()`): the menu bar says so. */
  changed?(): void
}

export function createPages({ platform = process.platform, revealMs = REVEAL_MS, sites, addresses, changed }: PagesOptions = {}) {
  const pages = new Set<Entry>()
  /** How a pane's page is opened where the app has none (web-views.ts): set once there's a way. */
  let opener: PageOpener | undefined
  /** How a page of no pane is opened for a still (web-views.ts): set once there's a way. */
  let capturer: PageCapturer | undefined
  /** The sites the user let the agent use in a thread (`allow`), by machine and thread: until the app quits. */
  const grants = new Map<string, Set<string>>()
  const threadKey = (machine: string, thread: string) => `${machine}\n${thread}`
  /** Files the user let go into a page beyond this computer (`upload`), by machine and thread: each once, for a while. */
  const uploads = new Map<string, { site: string; files: string; until: number }[]>()
  const fileList = (files: readonly string[]) => [...files].sort().join('\n')
  /**
   * Whether a page here at `url` is local to `machine` (the thread's): on this computer or its network for this
   * computer's threads; for another machine's, its own `localhost` (forwarded here) or a network's, but never this
   * computer itself (its loopback however spelt, its names, its addresses: `Forwards.back`'s rule), which isn't that
   * machine's.
   */
  const localFor = (machine: string, url: string) => localPage(url) && (!addresses || addresses.back(machine, url) !== undefined)
  /**
   * `localFor` of an address as `machine` says it (`site`'s): its loopback, however spelt, is its own (forwarded here as
   * it's used); anything else is said alike here and there.
   */
  const localThere = (machine: string, url: string) => localPage(url) && (loopbackOf(URL.parse(url)?.hostname ?? '') !== undefined || localFor(machine, url))
  /** Why the agent of `machine`'s thread can't use a page here at `url`: this computer's own, not the machine's; else `refusal`'s. */
  const notLocalTo = (machine: string, url: string) => localPage(url) && !localFor(machine, url)
    ? new RpcError('not_allowed', `The page is at ${hostOf(url)} on the computer showing it, not on the thread's machine, so the agent can't use it.`, { hint: 'Go to the address on the thread\'s own machine (its localhost) instead.' })
    : refusal(url, 'The page is')
  /** Whether the user let the agent use the site of `url` in `machine`'s `thread`, or always. */
  const granted = (machine: string, thread: string, url: string) => {
    const site = siteOf(url)
    return Boolean(site && (grants.get(threadKey(machine, thread))?.has(site) || sites?.always(machine, site)))
  }
  /**
   * Whether the agent may use a page here at `url` in `machine`'s `thread`, without asking: local to it, or of a site
   * allowed; never this computer itself for another machine's (a site allowed or not).
   */
  const allowedIn = (machine: string, thread: string, url: string) =>
    localFor(machine, url) || (granted(machine, thread, url) && (!addresses || addresses.back(machine, url) !== undefined))

  /** Hold the page's one DevTools attachment (attaching it if nobody does). */
  function hold(contents: WebContents) {
    if (!contents.debugger.isAttached()) contents.debugger.attach('1.3')
    const entry = [...pages].find((p) => p.contents === contents)
    if (entry) entry.holds++
  }
  /** Let go of it: detached once nobody holds it. */
  function release(contents: WebContents) {
    const entry = [...pages].find((p) => p.contents === contents)
    if (entry) entry.holds = Math.max(0, entry.holds - 1)
    if ((!entry || !entry.holds) && !contents.isDestroyed() && contents.debugger.isAttached()) contents.debugger.detach()
  }

  const telling = (entry: Entry) => {
    const driving: Driving | null = entry.control.kind === 'idle' ? null : { by: entry.control.kind }
    entry.tell({ type: 'driving', driving })
  }

  /**
   * Whether `entry` is driven where no window draws it, told as that changes: to its session, and to the app (the menu
   * bar's list). Driven so, it's drawn for the agent there (`unseen`).
   */
  function sight(entry: Entry) {
    if (entry.control.kind !== 'agent') return
    if (entry.shown()) entry.control.unrevealed = false
    const unseen = !entry.placed()
    if (unseen) entry.unseen(true)
    if (unseen === entry.control.unseen) return
    entry.control.unseen = unseen
    changed?.()
    entry.control.session.notify({ session: entry.control.session.id, method: PAGE_EVENTS.seen, params: { unseen } })
  }

  /** Let go of `entry`'s session: what it drew in the page goes with it (AGENT_MARKS). */
  function letGo(entry: Entry, next: 'idle' | 'user' = 'idle') {
    if (entry.control.kind !== 'agent') return
    const wasUnseen = entry.control.unseen
    const off = entry.control.offMessage
    entry.control = { kind: next }
    if (wasUnseen) changed?.()
    entry.unseen(false)
    off()
    entry.targets.clear()
    entry.attaching.clear()
    if (entry.contents.isDestroyed()) return
    // Its frames run apart let go of with it, unless the attachment stays (a still holds it): then said so.
    if (entry.holds > 1) {
      command(entry, 'Target.setAutoAttach', { autoAttach: false, waitForDebuggerOnStart: false }).catch((error: unknown) => {
        if (!contentsGone(entry.contents, error)) console.error('Letting go of the page\'s frames:', error)
      })
    }
    release(entry.contents)
    entry.contents.executeJavaScriptInIsolatedWorld(MARKS_WORLD, [{ code: `document.querySelectorAll(${JSON.stringify(AGENT_MARKS)}).forEach((mark) => mark.remove())` }])
      .catch((error: unknown) => {
        // A page going elsewhere (or gone) meanwhile takes them with it: nothing left to clear.
        if (contentsGone(entry.contents, error)) return
        console.error('Clearing the agent\'s pointer from the page:', error)
      })
  }

  /** End `entry`'s session, telling its daemon why (`PAGE_EVENTS`). */
  function end(entry: Entry, method: string, params?: Json, next: 'idle' | 'user' = 'idle') {
    if (entry.control.kind !== 'agent') return
    const { session } = entry.control
    letGo(entry, next)
    session.notify({ session: session.id, method, ...(params !== undefined ? { params } : {}) })
    telling(entry)
  }

  function take(entry: Entry) {
    if (entry.control.kind === 'user') return
    if (entry.control.kind === 'agent') {
      end(entry, PAGE_EVENTS.takenOver, undefined, 'user')
      return
    }
    entry.control = { kind: 'user' }
    telling(entry)
  }
  function handBack(entry: Entry) {
    if (entry.control.kind !== 'user') return
    entry.control = { kind: 'idle' }
    telling(entry)
  }

  /** Whether the page at `url` is one the agent may drive: local, the thread's file, a site allowed, or blank. */
  const drivable = (entry: Entry, url: string) => url === 'about:blank' || entry.artifact(url) || allowedIn(entry.pane.machine, entry.pane.thread, url)
  /**
   * Whether a page at `url` is on this computer or its network (or the thread's file, or blank): where the page's own
   * world is the agent's to run script in. Elsewhere that script could read what the user typed (a password field's
   * value) or fill one in, which nothing else the agent does can.
   */
  const localTo = (entry: Entry, url: string) => url === 'about:blank' || entry.artifact(url) || localFor(entry.pane.machine, url.startsWith('blob:') ? url.slice('blob:'.length) : url)
  /** The page's address as the rules judge it (`addressOf`): a blank page it went to itself is its maker's site. */
  const here = (entry: Entry) => addressOf(entry.contents.getURL(), (entry.contents.mainFrame as unknown as FrameLike | null)?.origin)
  /** Whether a frame at `url` may be: a local page's, or one its parent made (blank, `srcdoc`, `data:`) in one. */
  const frameOk = (entry: Entry, url: string, parentOk: boolean) => frameAllowed((at) => drivable(entry, at), url, parentOk)
  /** An address as the session may hear it: whole if it's a local page's, else only its origin. */
  const said = (entry: Entry, url: string) => !url || frameOk(entry, url, true) ? url : originOf(url)
  const notLocal = (url: string, entry?: Entry) => entry ? notLocalTo(entry.pane.machine, url) : refusal(url, 'The page is')
  /**
   * A frame the agent may not use, said by its address; one whose address the page's process doesn't know (another
   * site's, run apart) by the only such frame's, if there's one, so the user can be asked about its site.
   */
  const notLocalFrame = (url: string | undefined, what: string, entry?: Entry) => {
    const foreign = entry && !url ? foreignFrames(entry) : []
    return refusal(url || (foreign.length === 1 ? foreign[0] : undefined), `${what} a frame`)
  }

  /**
   * A command to the page (or to its frame run apart `frame`), as the app sends it: no rules (the app's own), within
   * COMMAND_TIMEOUT.
   */
  async function command(entry: Entry, method: string, params: Record<string, unknown> | undefined, frame?: string): Promise<unknown> {
    const contents = entry.contents
    const target = frame === undefined ? undefined : entry.targets.get(frame)
    // DevTools' own failure, as for a node gone: the extension reads the page again.
    if (frame !== undefined && !target) throw new RpcError('command_failed', `${method}: no frame of the page's run apart is ${frame} now (it went, or loads in the page's own process): read the page again.`)
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      return await Promise.race([
        target ? contents.debugger.sendCommand(method, params ?? {}, target.session) : contents.debugger.sendCommand(method, params ?? {}),
        new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new RpcError('timeout', `The page didn't answer ${method} in ${COMMAND_TIMEOUT / 1000}s.`)), COMMAND_TIMEOUT) }),
      ])
    } catch (error) {
      if (error instanceof RpcError) throw error
      // DevTools' own refusal (no node with that id, a bad argument): the extension's to read.
      throw new RpcError('command_failed', `${method}: ${error instanceof Error ? error.message : String(error)}`)
    } finally { clearTimeout(timer) }
  }

  /**
   * Attach to the page's frames run apart, and to those in them, as they come (`track`): settled once every one there
   * now is attached to.
   */
  async function attachFrames(entry: Entry) {
    await command(entry, 'Target.setAutoAttach', AUTO_ATTACH)
    // Each frame attached to looks for those in it: until none is left looking.
    while (entry.attaching.size) await Promise.allSettled([...entry.attaching])
  }

  /** A DevTools `Target.*` event on the page's attachment: its frames run apart kept as they come, change and go. */
  function track(entry: Entry, method: string, params: Record<string, any>, parentSession: string | undefined) {
    if (method === 'Target.attachedToTarget') {
      const info = params.targetInfo as { type?: string; targetId?: string; parentFrameId?: string; url?: string } | undefined
      const session = String(params.sessionId ?? '')
      if (info?.type !== 'iframe' || !info.targetId || !session) {
        // Not a frame (the filter lets none else through): nothing of the session's.
        const parent = parentSession ? [...entry.targets.values()].find((t) => t.session === parentSession)?.frame : undefined
        command(entry, 'Target.detachFromTarget', { sessionId: session }, parent).catch((error: unknown) => console.error('Letting go of a target of the page\'s:', error))
        return
      }
      const target: FrameTarget = { session, frame: info.targetId, parent: info.parentFrameId ?? '', url: info.url ?? '' }
      entry.targets.set(target.frame, target)
      const nested: Promise<unknown> = command(entry, 'Target.setAutoAttach', AUTO_ATTACH, target.frame).catch((error: unknown) => {
        // Gone meanwhile (navigated into the page's process, or away): nothing in it to attach to.
        if (entry.targets.get(target.frame) !== target || contentsGone(entry.contents, error)) return
        console.error(`Attaching to the frames in ${hostOf(target.url)}:`, error)
      }).finally(() => entry.attaching.delete(nested))
      entry.attaching.add(nested)
    } else if (method === 'Target.detachedFromTarget') {
      const gone = [...entry.targets.values()].find((t) => t.session === params.sessionId)
      if (!gone) return
      entry.targets.delete(gone.frame)
      // What the session knew of it went with it.
      if (entry.control.kind === 'agent') {
        const { session } = entry.control
        for (const kept of [session.worlds, session.objects, session.contexts, session.requests]) forget(kept, gone.frame)
      }
    } else if (method === 'Target.targetInfoChanged') {
      const info = params.targetInfo as { targetId?: string; url?: string } | undefined
      const target = info?.targetId ? entry.targets.get(info.targetId) : undefined
      if (target && typeof info?.url === 'string') target.url = info.url
    }
  }

  /** The frame run apart that DevTools session `session` (an event's) is of: none, the page's own. */
  const targetOf = (entry: Entry, session: string) => [...entry.targets.values()].find((t) => t.session === session)

  /**
   * Whether frame run apart `target` may be used: by its address (its process keeps to its site, so a frame of another
   * site is a target of its own). One blank, of no address of its own, isn't.
   */
  const targetOk = (entry: Entry, target: FrameTarget) => frameOk(entry, target.url, false)

  /**
   * The page's frames (its own process's, and each frame run apart's), and whether each may be driven, by frame id.
   */
  async function framesOf(entry: Entry): Promise<Map<string, FrameInfo>> {
    const targets = [...entry.targets.values()]
    const [main, ...apart] = await Promise.all([
      command(entry, 'Page.getFrameTree', {}) as Promise<{ frameTree: FrameTree }>,
      ...targets.map((t) => (command(entry, 'Page.getFrameTree', {}, t.frame) as Promise<{ frameTree: FrameTree }>).catch((error: unknown) => {
        // Gone meanwhile: its frames aren't the page's now.
        if (error instanceof RpcError && error.kind === 'command_failed') return undefined
        throw error
      })),
    ])
    const out = new Map<string, FrameInfo>()
    // A frame made blank (`about:blank`, `srcdoc`) is its maker's origin's; one of no origin of its own (`data:`, a
    // sandboxed one) is judged and said by its parent's.
    const walk = (tree: FrameTree, parent: FrameInfo | undefined, target: string | undefined) => {
      const address = addressOf(tree.frame.url ?? '', tree.frame.securityOrigin)
      const inherits = parent !== undefined && (!address || /^(about|data):/.test(address))
      const ok = parent === undefined ? drivable(entry, address) : frameOk(entry, address, parent.ok)
      const local = inherits ? parent.local : localTo(entry, address)
      const info: FrameInfo = { id: tree.frame.id, url: inherits ? parent.url : address, ok, local, ...(target ? { target } : {}) }
      out.set(tree.frame.id, info)
      for (const child of tree.childFrames ?? []) walk(child, info, target)
    }
    walk(main!.frameTree, undefined, undefined)
    // Each frame run apart under its parent, once that's known (one can hold another); one whose parent isn't, as a
    // frame of a parent not to drive.
    let left = targets.flatMap((t, i) => apart[i] ? [{ target: t, tree: apart[i]!.frameTree }] : [])
    while (left.length) {
      const ready = left.filter((l) => out.has(l.target.parent))
      const batch = ready.length ? ready : left
      for (const { target, tree } of batch) walk(tree, out.get(target.parent) ?? { id: target.parent, url: '', ok: false, local: false }, target.frame)
      left = left.filter((l) => !batch.includes(l))
    }
    return out
  }

  /** The frames in the page that aren't to be driven (their addresses), as Electron knows them: those apart included. */
  function foreignFrames(entry: Entry): string[] {
    return foreignIn(entry.contents, (url) => drivable(entry, url))
  }

  /** How far the view of the page (`frame` none) or of a frame run apart is scrolled, and how big it is. */
  async function viewOf(entry: Entry, frame: string | undefined) {
    const metrics = await command(entry, 'Page.getLayoutMetrics', {}, frame) as Record<'cssVisualViewport' | 'cssLayoutViewport', { pageX: number; pageY: number; clientWidth: number; clientHeight: number }>
    // A frame's own is its layout viewport (its visual one is the page's).
    return frame === undefined ? metrics.cssVisualViewport : metrics.cssLayoutViewport
  }

  /**
   * Where frame run apart `frame` is drawn in the view of `parent` (the page, or the frame run apart it's in), its
   * `<iframe>` being `owner` there: its content box's corner. None if it's drawn scaled or turned (a CSS transform):
   * not one a point can be followed into.
   */
  async function frameOrigin(entry: Entry, parent: string | undefined, owner: number, frame: string): Promise<{ x: number; y: number } | undefined> {
    const { model } = await command(entry, 'DOM.getBoxModel', { backendNodeId: owner }, parent) as { model: { content: number[] } }
    const [x1, y1, x2, y2, x3, y3, x4, y4] = model.content as [number, number, number, number, number, number, number, number]
    const view = await viewOf(entry, frame)
    const square = Math.abs(y1 - y2) < 0.5 && Math.abs(x2 - x3) < 0.5 && Math.abs(y3 - y4) < 0.5 && Math.abs(x4 - x1) < 0.5
    const sized = Math.abs(x2 - x1 - view.clientWidth) <= SCROLLBARS && Math.abs(y4 - y1 - view.clientHeight) <= SCROLLBARS
    return square && sized ? { x: x1, y: y1 } : undefined
  }

  /**
   * A mouse event at (x, y) in the view lands in a frame to drive: the element there, and the frame inside it if it's a
   * frame's, followed into frames run apart (another site's, in a process of their own) and what's there in them.
   * DevTools looks at a point in a document, so its view's scroll is added.
   */
  async function checkPoint(entry: Entry, x: number, y: number): Promise<{ x: number; y: number }[]> {
    const frames = await framesOf(entry)
    let frame: string | undefined
    let at = { x, y }
    const points = [at]
    for (let depth = 0; depth < NESTED_MAX; depth++) {
      const view = await viewOf(entry, frame)
      const point = { x: Math.round(at.x + view.pageX), y: Math.round(at.y + view.pageY) }
      const { backendNodeId, frameId } = await command(entry, 'DOM.getNodeForLocation', { ...point, includeUserAgentShadowDOM: true }, frame).catch((error: unknown) => {
        // Nothing there (off the page): nowhere to land, nothing to refuse.
        if (error instanceof RpcError && error.kind === 'command_failed' && /No node found/.test(error.message)) return { backendNodeId: undefined, frameId: undefined }
        throw error
      }) as { backendNodeId?: number; frameId?: string }
      if (backendNodeId === undefined) return points
      const where = frameId ? frames.get(frameId) : undefined
      if (!where?.ok) throw notLocalFrame(where?.url, 'That point is in', entry)
      const { node } = await command(entry, 'DOM.describeNode', { backendNodeId }, frame) as { node: DomNode }
      if (!node.frameId) return points
      // A frame itself: of a site not to drive, or run apart from the page (one unknown is another site's).
      const inner = frames.get(node.frameId)
      if (!inner?.ok) throw notLocalFrame(inner?.url, 'That point is in', entry)
      // One run apart: the point followed into it, to what's there.
      if (inner.target !== node.frameId || inner.target === frame) return points
      const origin = await frameOrigin(entry, frame, backendNodeId, node.frameId)
      if (!origin) throw new RpcError('not_allowed', 'That point is in a frame drawn scaled or turned, which the agent can\'t aim into.', { hint: 'Ask the user to use it.' })
      at = { x: at.x - origin.x, y: at.y - origin.y }
      points.push(at)
      frame = node.frameId
    }
    throw new RpcError('not_allowed', 'That point is in frames within frames too deep to check.')
  }

  /**
   * Where the page's focus is, followed into frames (those run apart too) and shadow roots (closed ones too, and a
   * `delegatesFocus` host's): refused if it's in a frame of another site's, or in a secret field. Read from a world of
   * the app's own.
   */
  async function checkFocus(entry: Entry) {
    const frames = await framesOf(entry)
    const main = [...frames.values()][0]
    if (!main) return
    const group = { objectGroup: APP_WORLD }
    const read = new Set<string | undefined>()
    let frame: string | undefined
    const worldOf = async (frameId: string) => {
      read.add(frame)
      return (await command(entry, 'Page.createIsolatedWorld', { frameId, worldName: APP_WORLD }, frame) as { executionContextId: number }).executionContextId
    }
    const focused = async (context: number) => (await command(entry, 'Runtime.evaluate', { expression: 'document.activeElement', contextId: context, ...group }, frame) as { result?: { objectId?: string } }).result
    try {
      let context = await worldOf(main.id)
      let result = await focused(context)
      for (let depth = 0; depth < 32 && result?.objectId; depth++) {
        const { node } = await command(entry, 'DOM.describeNode', { objectId: result.objectId, depth: 1, pierce: true }, frame) as { node: DomNode }
        if (secretField(attributesOf(node.attributes))) {
          throw new RpcError('not_allowed', 'The focus is in a password, one-time code or card field, which the agent doesn\'t type into.', { hint: 'Ask the user to fill it in: they can take over the page (ask_user). Or click another field first.' })
        }
        if (node.frameId) {
          const inner = frames.get(node.frameId)
          if (!inner?.ok) throw notLocalFrame(inner?.url, 'The focus is in', entry)
          // In the process the frame is in: the page's, or its own (run apart).
          frame = inner.target
          context = await worldOf(inner.id)
          result = await focused(context)
          continue
        }
        const shadow = node.shadowRoots?.find((root) => root.shadowRootType !== 'user-agent')
        if (!shadow) return
        const { object } = await command(entry, 'DOM.resolveNode', { backendNodeId: shadow.backendNodeId, executionContextId: context, ...group }, frame) as { object: { objectId: string } }
        ;({ result } = await command(entry, 'Runtime.callFunctionOn', { objectId: object.objectId, functionDeclaration: 'function () { return this.activeElement }', ...group }, frame) as { result?: { objectId?: string } })
      }
    } finally {
      for (const where of read) {
        await command(entry, 'Runtime.releaseObjectGroup', group, where).catch((error: unknown) => {
          // A frame run apart gone meanwhile took its objects with it.
          if (!(error instanceof RpcError && error.kind === 'command_failed' && where !== undefined)) console.error('Letting go of the focus read:', error)
        })
      }
    }
  }

  /**
   * A screenshot of `params`'s area shows no frame of another site's: else it's refused. Looked for in the page, and in
   * the frames run apart drawn there (where each is drawn in the page).
   */
  async function checkShot(entry: Entry, params: Record<string, unknown> | undefined) {
    if (!foreignFrames(entry).length) return
    const frames = await framesOf(entry)
    const clip = params?.clip as Box | undefined
    const view = await viewOf(entry, undefined)
    const area: Box = clip ? { x: clip.x - view.pageX, y: clip.y - view.pageY, width: clip.width, height: clip.height }
      : params?.captureBeyondViewport ? { x: -Infinity, y: -Infinity, width: Infinity, height: Infinity }
      : { x: 0, y: 0, width: view.clientWidth, height: view.clientHeight }
    /** Whether a frame run apart holds a frame not to drive, however deep. */
    const holdsForeign = (frame: string) => [...frames.values()].some((info) => {
      if (info.ok) return false
      for (let at = info.target; at; at = frames.get(entry.targets.get(at)?.parent ?? '')?.target) if (at === frame) return true
      return false
    })
    const boxesOf = async (backendNodeId: number, frame: string | undefined, offset: { x: number; y: number }): Promise<Box[]> => {
      const quads = await command(entry, 'DOM.getContentQuads', { backendNodeId }, frame).then((r) => (r as { quads: number[][] }).quads, (error: unknown) => {
        if (error instanceof RpcError && error.kind === 'timeout') throw error
        // Not drawn (hidden, of no size): nothing of it shows.
        return [] as number[][]
      })
      return quads.map((quad) => {
        const xs = [quad[0]!, quad[2]!, quad[4]!, quad[6]!], ys = [quad[1]!, quad[3]!, quad[5]!, quad[7]!]
        return { x: Math.min(...xs) + offset.x, y: Math.min(...ys) + offset.y, width: Math.max(...xs) - Math.min(...xs), height: Math.max(...ys) - Math.min(...ys) }
      }).filter((box) => box.width > 0 && box.height > 0)
    }
    // Where each frame not to drive is drawn, in the page's view. (Reading the whole document anew drops the node ids
    // DevTools handed out before; a session goes by backend ids.)
    const look = async (frame: string | undefined, offset: { x: number; y: number }, depth: number): Promise<void> => {
      const { root } = await command(entry, 'DOM.getDocument', { depth: -1, pierce: true }, frame) as { root: DomNode }
      const owners: { id: number; url: string }[] = []
      const apart: { id: number; frame: string }[] = []
      const walk = (node: DomNode) => {
        if (node.frameId && node.nodeName !== '#document') {
          const info = frames.get(node.frameId)
          if (!info?.ok) return void owners.push({ id: node.backendNodeId, url: info?.url ?? node.contentDocument?.documentURL ?? '' })
          if (info.target === node.frameId && info.target !== frame) apart.push({ id: node.backendNodeId, frame: node.frameId })
          else if (node.contentDocument) walk(node.contentDocument)
        }
        for (const child of [...node.children ?? [], ...node.shadowRoots ?? []]) walk(child)
      }
      walk(root)
      for (const owner of owners) {
        if ((await boxesOf(owner.id, frame, offset)).some((box) => overlaps(box, area))) throw notLocalFrame(owner.url || undefined, 'The screenshot would show', entry)
      }
      for (const inner of apart) {
        if (!holdsForeign(inner.frame) || !(await boxesOf(inner.id, frame, offset)).some((box) => overlaps(box, area))) continue
        const origin = depth < NESTED_MAX ? await frameOrigin(entry, frame, inner.id, inner.frame) : undefined
        // Drawn scaled or turned (or too deep to follow): what's in it may show anywhere in it.
        if (!origin) throw notLocalFrame(undefined, 'The screenshot would show', entry)
        await look(inner.frame, { x: offset.x + origin.x, y: offset.y + origin.y }, depth + 1)
      }
    }
    await look(undefined, { x: 0, y: 0 }, 0)
  }

  /**
   * The page in the user's sight, brought there if it can be: one a window of the user's has but doesn't show (something
   * of the window's over it, its pane behind another, under a maximized one or scrolled away, its thread not shown) is
   * asked once to come into sight (its pane forward and scrolled to, in the thread shown); if it doesn't, it's used out
   * of sight, not asked again until it comes into sight. One in no window of the user's is used out of sight at once.
   * One rule however it's hidden: the user can't take over a page they can't see, so showing it is what they do
   * instead, from where the app says it's used (the thread's header, the menu bar).
   */
  async function inSight(entry: Entry) {
    if (entry.control.kind !== 'agent' || entry.shown() || entry.control.unrevealed || !entry.windowed()) return
    entry.tell({ type: 'reveal' })
    const until = Date.now() + revealMs
    while (entry.control.kind === 'agent' && !entry.shown() && Date.now() < until) await new Promise((resolve) => setTimeout(resolve, 50))
    if (entry.control.kind === 'agent' && !entry.shown()) entry.control.unrevealed = true
  }

  /** A command from `session` (to the page, or to its frame run apart `frame`), checked against the rules, then sent. */
  async function send(session: Session, method: string, params: Record<string, unknown> | undefined, frame?: string): Promise<unknown> {
    const entry = session.page
    if (entry.control.kind === 'user') throw takenOver()
    if (!PAGE_COMMANDS.has(method)) throw new RpcError('not_allowed', `${method} isn't a command the app passes on.`)
    const target = frame === undefined ? undefined : entry.targets.get(frame)
    if (frame !== undefined && !target) throw new RpcError('command_failed', `${method}: no frame of the page's run apart is ${frame} now (it went, or loads in the page's own process): read the page again.`)
    if (target && PAGE_ONLY.has(method)) throw new RpcError('not_allowed', `${method} goes to the page, not a frame in it: a point in the page lands in the frame there.`)
    const url = here(entry)
    let args = params
    if (method === 'Page.navigate') {
      const to = String(params?.url ?? '')
      if (!drivable(entry, to)) throw notLocal(to, entry)
      // The page itself, nowhere else (a frame of it is reached by its own links).
      args = { url: to }
    } else if (method === 'Page.navigateToHistoryEntry') {
      const { entries } = await command(entry, 'Page.getNavigationHistory', {}) as { entries: { id: number; url: string }[] }
      const to = entries.find((e) => e.id === params?.entryId)?.url
      if (!to || !drivable(entry, to)) throw notLocal(to ?? 'another page', entry)
    } else if (method !== 'Page.getNavigationHistory' && !drivable(entry, url)) throw notLocal(url, entry)
    // A frame run apart: one of a site the agent may use, as the page must be.
    if (target && !targetOk(entry, target)) throw refusal(target.url || undefined, 'That frame is')
    let pageWorld = false
    if (PAGE_SCRIPT_COMMANDS.has(method)) {
      const world = await checkWorld(session, method, params, frame)
      pageWorld = world === 'page'
      // The page's own world: the script and how to wait for it, answered by value.
      if (world === 'page') args = { ...Object.fromEntries(Object.entries(params ?? {}).filter(([key]) => PAGE_WORLD_PARAMS.has(key))), returnByValue: true }
    }
    if (method === 'DOM.setFileInputFiles') {
      args = await checkFiles(entry, params, frame)
      checkUpload(entry, args.files as string[])
    }
    if (method === 'Network.getResponseBody') {
      const to = session.requests.get(keyIn(frame, String(params?.requestId ?? '')))
      if (!to) throw new RpcError('not_allowed', 'No request of the page\'s by that id (or it was another site\'s).')
      if (!frameOk(entry, to, true)) throw refusal(to, 'That request went to')
      args = { requestId: params?.requestId }
    }
    // Loaded again as it is: no script of the session's in the page's own world (`scriptToEvaluateOnLoad`).
    if (method === 'Page.reload') args = params?.ignoreCache === true ? { ignoreCache: true } : {}
    if (method === 'Page.createIsolatedWorld') {
      // A world of its own, never one with the page's powers beyond its origin, nor the app's, in a frame to drive.
      const { grantUniveralAccess: _no, ...rest } = params ?? {}
      args = rest
      if (rest.worldName === APP_WORLD) throw new RpcError('not_allowed', `The world ${APP_WORLD} is the app's.`)
      await checkFrame(entry, rest.frameId, frame, 'That world would be in')
    }
    // Its context is the one checked, not another named some other way.
    if (method === 'Runtime.evaluate' && args) { const { uniqueContextId: _other, ...rest } = args; args = rest }
    if (method === 'Accessibility.getFullAXTree' && params?.frameId !== undefined) await checkFrame(entry, params.frameId, frame, 'That tree is in')
    if (method === 'Input.dispatchKeyEvent') checkKey(params)
    if (IN_SIGHT.has(method)) await inSight(entry)
    const mouse = method === 'Input.dispatchMouseEvent'
    let points: { x: number; y: number }[] = []
    if (mouse) {
      const x = Number(params?.x), y = Number(params?.y)
      if (!Number.isFinite(x) || !Number.isFinite(y)) throw new RpcError('invalid_params', 'A mouse event needs its x and y.')
      // A middle click pastes the selection there.
      if (platform === 'linux' && params?.button === 'middle' && params?.type === 'mousePressed') throw new RpcError('not_allowed', 'A middle click pastes the user\'s selection here, so it isn\'t sent.')
      points = await checkPoint(entry, x, y)
    }
    if (method === 'Input.insertText' || (method === 'Input.dispatchKeyEvent' && KEY_DOWNS.has(String(params?.type)))) await checkFocus(entry)
    if (method === 'Page.captureScreenshot') await checkShot(entry, params)
    const before = method === 'Page.captureScreenshot' ? foreignFrames(entry).length : 0
    const press = mouse && params?.type === 'mousePressed'
    if (press && entry.control.kind === 'agent') {
      const point = { x: Number(params?.x), y: Number(params?.y) }
      const prev = entry.control.pressed
      entry.control.pressed = prev && prev.x === point.x && prev.y === point.y ? { ...prev, pending: prev.pending + 1 } : { ...point, points, pending: 1, at: 0 }
    }
    try {
      const result = await command(entry, method, args, frame) as Record<string, unknown> | undefined
      // What it did, it did on the page as it was: one that went elsewhere meanwhile (a click just sent, a redirect)
      // isn't answered for.
      if ((method.startsWith('Input.') || method === 'Page.captureScreenshot') && !drivable(entry, here(entry))) throw notLocal(here(entry), entry)
      if (method === 'Page.captureScreenshot' && foreignFrames(entry).length > before) throw notLocalFrame(undefined, 'The screenshot may show', entry)
      if (method === 'Page.createIsolatedWorld' && typeof result?.executionContextId === 'number') session.worlds.add(keyIn(frame, result.executionContextId))
      const object = (method === 'DOM.resolveNode' ? result?.object : method.startsWith('Runtime.') ? result?.result : undefined) as { objectId?: string } | undefined
      // An object of the page's own world is never the session's to call on.
      if (object?.objectId && !pageWorld) session.objects.add(keyIn(frame, object.objectId))
      if (method === 'Network.getResponseBody') return capBody(result)
      // The page's own answers that say where it's been (its history, its frames): beyond the local pages, an origin.
      return result ? method.startsWith('Page.') ? redact(entry, result) : result : null
    } finally {
      if (press && entry.control.kind === 'agent' && entry.control.pressed) {
        entry.control.pressed.pending = Math.max(0, entry.control.pressed.pending - 1)
        entry.control.pressed.at = Date.now()
      }
    }
  }

  /**
   * Frame `frameId` (a command's) is one to drive, in the process the command goes to (the page's, or frame run apart
   * `frame`'s): else refused, saying its site.
   */
  async function checkFrame(entry: Entry, frameId: unknown, frame: string | undefined, what: string) {
    const info = (await framesOf(entry)).get(String(frameId ?? ''))
    if (!info?.ok) throw notLocalFrame(info?.url, what, entry)
    if (info.target !== frame) throw new RpcError('not_allowed', `${what} a frame of another process than the one the command went to: send it to ${info.target ? `frame ${info.target}` : 'the page'}.`)
  }

  /** A key event: no editing command beyond KEY_COMMANDS, and none of the clipboard's keys. */
  function checkKey(params: Record<string, unknown> | undefined) {
    const commands = Array.isArray(params?.commands) ? params.commands : params?.commands === undefined ? [] : [params.commands]
    const other = commands.find((c) => !KEY_COMMANDS.has(String(c)))
    if (other !== undefined) throw new RpcError('not_allowed', `The editing command ${String(other)} isn't sent: only ${[...KEY_COMMANDS].join(', ')}.`)
    if (clipboardKey(params ?? {})) throw new RpcError('not_allowed', 'Keys that copy, cut or paste aren\'t sent: the clipboard is the user\'s.', { hint: 'Type the text itself (browser_type).' })
  }

  /**
   * Script runs in the session's own worlds, on objects it was handed there (`'own'`); or, `Runtime.evaluate` alone, in
   * the page's own world of a frame the agent may use (`'page'`), answered by value.
   */
  async function checkWorld(session: Session, method: string, params: Record<string, unknown> | undefined, where: string | undefined): Promise<'own' | 'page'> {
    const context = method === 'Runtime.evaluate' ? params?.contextId : method === 'DOM.resolveNode' ? params?.executionContextId : params?.executionContextId
    const object = method === 'Runtime.callFunctionOn' ? params?.objectId : undefined
    const args = method === 'Runtime.callFunctionOn' ? (params?.arguments as { objectId?: string }[] | undefined) ?? [] : []
    // Each process's own: a context or object of the page's isn't one of a frame run apart's.
    const handed = (id: string) => session.objects.has(keyIn(where, id))
    const ours = (typeof context === 'number' && session.worlds.has(keyIn(where, context))) || (typeof object === 'string' && handed(object) && context === undefined)
    if (ours && !args.some((a) => a.objectId !== undefined && !handed(a.objectId))) return 'own'
    const page = method === 'Runtime.evaluate' && typeof context === 'number' ? session.contexts.get(keyIn(where, context)) : undefined
    if (page?.page && page.frameId) {
      const frame = (await framesOf(session.page)).get(page.frameId)
      if (!frame?.ok) throw notLocalFrame(frame?.url, 'That world is in')
      if (frame.target !== where) throw new RpcError('not_allowed', 'That world is in another process than the one the command went to.')
      if (!frame.local) {
        throw new RpcError('not_allowed', `Script runs in a page's own world only on pages on this computer or its network, not on ${siteOf(frame.url) ?? hostOf(frame.url)}: there it could read or fill in what the user types into a password field.`, {
          hint: 'Read the page and act in it as the user would instead.',
        })
      }
      return 'page'
    }
    throw new RpcError('not_allowed', `${method} runs only in a world the session made (Page.createIsolatedWorld), or for a value in a page's own world (its frame's default context).`)
  }

  /** Files for a file field (`DOM.setFileInputFiles`): only an `<input type=file>`, named by its backend id; the files as given. */
  async function checkFiles(entry: Entry, params: Record<string, unknown> | undefined, frame: string | undefined): Promise<Record<string, unknown>> {
    const files = params?.files
    if (!Array.isArray(files) || !files.length || files.some((f) => typeof f !== 'string')) throw new RpcError('invalid_params', 'Files are a list of paths.')
    if (typeof params?.backendNodeId !== 'number') throw new RpcError('invalid_params', 'A file field is named by its backendNodeId.')
    const { node } = await command(entry, 'DOM.describeNode', { backendNodeId: params.backendNodeId }, frame) as { node: DomNode }
    if (node.nodeName !== 'INPUT' || attributesOf(node.attributes).type?.toLowerCase() !== 'file') throw new RpcError('not_allowed', 'Files go only into a file field (<input type=file>).')
    return { files, backendNodeId: params.backendNodeId }
  }

  /**
   * Where files put into the page would go beyond this computer and its network: the page's address, or a frame's in
   * it (wherever the field is, its page's script could hand them on). None: a local page, all of it.
   */
  function beyond(entry: Entry): string | undefined {
    const page = here(entry)
    if (!localTo(entry, page)) return page
    let found: string | undefined
    const walk = (frame: FrameLike, parentLocal: boolean) => {
      const address = addressOf(frame.url, frame.origin)
      const local = !address || /^(about|data):/.test(address) ? parentLocal : localTo(entry, address)
      if (!local) found ??= address
      for (const child of frame.frames) walk(child, local)
    }
    for (const child of (entry.contents.mainFrame as unknown as FrameLike | null)?.frames ?? []) walk(child, true)
    return found
  }

  /**
   * Files go into a page beyond this computer only as the user said, each time (`upload`, their answer to the thread's
   * question naming the files and the site): else refused (`upload_not_allowed`, `UploadRefusal`), for the daemon to ask.
   */
  function checkUpload(entry: Entry, files: string[]) {
    const to = beyond(entry)
    if (!to) return
    const site = siteOf(to) ?? hostOf(to)
    const key = threadKey(entry.pane.machine, entry.pane.thread)
    const now = Date.now()
    const granted = (uploads.get(key) ?? []).filter((u) => u.until > now)
    const index = granted.findIndex((u) => u.site === site && u.files === fileList(files))
    if (index < 0) {
      uploads.set(key, granted)
      throw new RpcError('upload_not_allowed', `Files go into a page on ${site} only once the user says so, each time.`, { hint: 'Ask them.', data: { site, files } satisfies UploadRefusal })
    }
    granted.splice(index, 1)
    uploads.set(key, granted)
  }

  /** `value` with every address beyond the local pages said as its origin (and a history entry's title left out). */
  function redact(entry: Entry, value: unknown): unknown {
    if (Array.isArray(value)) return value.map((v) => redact(entry, v))
    if (!value || typeof value !== 'object') return value
    const out: Record<string, unknown> = {}
    let hidden = false
    for (const [key, v] of Object.entries(value)) {
      if (URL_FIELDS.has(key) && typeof v === 'string') {
        out[key] = said(entry, v)
        if (out[key] !== v) hidden = true
      } else out[key] = redact(entry, v)
    }
    if (hidden) {
      if ('title' in out) out.title = ''
      if ('urlFragment' in out) delete out.urlFragment
    }
    return out
  }

  /**
   * A DevTools event as the session hears it, or not at all: nothing from another site's page or frame beyond where it
   * is (an origin); a request's what and where, never its headers or bodies.
   */
  function heard(entry: Entry, session: Session, method: string, params: Record<string, unknown>, target?: FrameTarget): Record<string, unknown> | undefined {
    const frame = target?.frame
    if (method === 'Runtime.executionContextCreated') {
      const context = params.context as { id?: number; origin?: string; name?: string; auxData?: { frameId?: string; isDefault?: boolean } } | undefined
      if (typeof context?.id === 'number') {
        session.contexts.set(keyIn(frame, context.id), { origin: context.origin ?? '', page: context.auxData?.isDefault === true, ...(context.auxData?.frameId ? { frameId: context.auxData.frameId } : {}) })
      }
      // The app's own world isn't the session's to know of.
      if (context?.name === APP_WORLD) return undefined
    }
    if (method === 'Network.requestWillBeSent') {
      const to = (params.request as { url?: string } | undefined)?.url
      if (typeof params.requestId === 'string' && to) {
        session.requests.set(keyIn(frame, params.requestId), to)
        // The newest only: a page polling for hours doesn't grow it without end.
        if (session.requests.size > 2000) session.requests.delete(session.requests.keys().next().value!)
      }
    }
    if (method === 'Runtime.executionContextDestroyed') session.contexts.delete(keyIn(frame, params.executionContextId as number))
    if (method === 'Runtime.executionContextsCleared') forget(session.contexts, frame)
    // The page itself is elsewhere (it can't go there while the session has it, but went before the rule held), or
    // the frame run apart is another site's: only that it loads.
    if ((!drivable(entry, here(entry)) || (target && !targetOk(entry, target))) && !ELSEWHERE.has(method)) return undefined
    if (method === 'Runtime.consoleAPICalled' || method === 'Runtime.exceptionThrown') {
      const context = (method === 'Runtime.consoleAPICalled' ? params.executionContextId : (params.exceptionDetails as { executionContextId?: number } | undefined)?.executionContextId) as number | undefined
      const origin = context === undefined ? undefined : session.contexts.get(keyIn(frame, context))?.origin
      if (origin && origin !== 'null' && !frameOk(entry, origin, true)) return undefined
    }
    if (method === 'Log.entryAdded') {
      const url = (params.entry as { url?: string } | undefined)?.url
      if (url && !frameOk(entry, url, true)) return undefined
    }
    // The page's dialogs are its pane's (PAGE_EVENTS.dialog), never DevTools' to answer.
    if (method.startsWith('Page.javascriptDialog')) return undefined
    if (method.startsWith('Network.')) {
      const to = typeof params.requestId === 'string' ? session.requests.get(keyIn(frame, params.requestId)) : undefined
      const told = network(method, params, Boolean(to && frameOk(entry, to, true)))
      return told && redact(entry, told) as Record<string, unknown>
    }
    return redact(entry, params) as Record<string, unknown>
  }

  /**
   * Forward the page's DevTools events to the session (`heard`), its frames' run apart (each said to be the frame's);
   * keep those frames as they come and go (`track`).
   */
  function listen(entry: Entry, session: Session): () => void {
    const onMessage = (_event: unknown, method: string, params: Record<string, unknown>, from?: string) => {
      if (entry.control.kind !== 'agent' || entry.control.session !== session) return
      if (method.startsWith('Target.')) return track(entry, method, params ?? {}, from || undefined)
      const target = from ? targetOf(entry, from) : undefined
      // Of a target the page doesn't have as a frame now: nothing of the session's.
      if (from && !target) return
      const frame = target?.frame
      // The page's documents went: the worlds the session made with them, and their objects.
      if (method === 'Runtime.executionContextsCleared') { forget(session.worlds, frame); forget(session.objects, frame) }
      if (method === 'Runtime.executionContextDestroyed') session.worlds.delete(keyIn(frame, params.executionContextId as number))
      const told = heard(entry, session, method, params ?? {}, target)
      if (told) session.notify({ session: session.id, method, params: told as Json, ...(frame ? { frame } : {}) })
    }
    const onDetach = (_event: unknown, reason: string) => end(entry, PAGE_EVENTS.detached, { reason: `The page's DevTools connection closed (${reason}).` })
    entry.contents.debugger.on('message', onMessage)
    entry.contents.debugger.on('detach', onDetach)
    return () => {
      entry.contents.debugger.off('message', onMessage)
      entry.contents.debugger.off('detach', onDetach)
    }
  }

  /** Forget what `kept` holds of the page's process (`frame` none) or of a frame run apart's. */
  function forget(kept: Set<string> | Map<string, unknown>, frame: string | undefined) {
    const prefix = keyIn(frame, '')
    for (const key of kept.keys()) if (key.startsWith(prefix)) kept.delete(key)
  }

  /** The dialog its pane shows now, as the session hears of it: another site's frame's without its words. */
  function dialogInfo(entry: Entry): PageDialogInfo | null {
    const shown = entry.dialog()
    if (!shown) return null
    const { dialog, url } = shown
    const ok = frameOk(entry, url, true)
    return { id: dialog.id, type: dialog.type, message: ok ? dialog.message : '', ...(ok && dialog.value !== undefined ? { value: dialog.value } : {}), url: said(entry, url) }
  }

  /** Tell the session what the page tried and wasn't let. */
  function blocked(entry: Entry, what: PageBlocked['what'], url: string) {
    if (entry.control.kind !== 'agent') return
    const site = what === 'navigation' ? siteOf(url) : undefined
    entry.control.session.notify({ session: entry.control.session.id, method: PAGE_EVENTS.blocked, params: { what, url: said(entry, url), ...(site ? { site } : {}) } satisfies PageBlocked })
  }

  return {
    hold,
    release,

    /** A page that can be driven: its pane's page in a window. */
    add(page: HostedPage): PageHandle {
      const entry: Entry = { ...page, control: { kind: 'idle' }, holds: 0, targets: new Map(), attaching: new Set() }
      pages.add(entry)
      return {
        input(kind, at) {
          if (entry.control.kind !== 'agent') return
          // The session's own mouse press comes back through the same door, at the point it sent (in the view's
          // pixels: the page's, at its zoom; or the frame run apart's it landed in, in that frame's view): theirs
          // while it's under way, or just was.
          const pressed = entry.control.pressed
          if (kind === 'mouse' && at && pressed && (pressed.pending > 0 || Date.now() - pressed.at < ECHO_MS)) {
            const zoom = entry.contents.getZoomFactor?.() ?? 1
            const near = (px: number, py: number) => Math.abs(at.x - px) <= 1.5 && Math.abs(at.y - py) <= 1.5
            if ([pressed, ...pressed.points].some((p) => near(p.x, p.y) || near(p.x * zoom, p.y * zoom))) return
          }
          take(entry)
        },
        mayGo(url) {
          if (entry.control.kind !== 'agent' || drivable(entry, url)) return true
          blocked(entry, 'navigation', url)
          return false
        },
        mayOpen(url) {
          if (entry.control.kind !== 'agent') return true
          blocked(entry, 'window', url)
          return false
        },
        take: () => take(entry),
        handBack: () => handBack(entry),
        dialogChanged() {
          if (entry.control.kind === 'agent') entry.control.session.notify({ session: entry.control.session.id, method: PAGE_EVENTS.dialog, params: { dialog: dialogInfo(entry) } as Json })
        },
        mayLeave() {
          if (entry.control.kind !== 'agent') return false
          entry.control.session.notify({ session: entry.control.session.id, method: PAGE_EVENTS.left, params: { url: said(entry, entry.contents.getURL()) } })
          return true
        },
        placedChanged: () => sight(entry),
        inUse: () => entry.control.kind === 'agent',
        close() {
          end(entry, PAGE_EVENTS.detached, { reason: 'The page closed.' })
          pages.delete(entry)
        },
      }
    },

    /** Open a pane's page where the app has none (web-views.ts's way), for `attach`'s `open`. */
    opener(open: PageOpener) { opener = open },

    /** Open a page of no pane for a still (web-views.ts's way), for `capture`. */
    capturer(make: PageCapturer) { capturer = make },

    /**
     * The app quits: every session ends saying so, before its links close (which would say the daemon went, though it
     * was the app).
     */
    quitting() {
      for (const entry of pages) end(entry, PAGE_EVENTS.detached, { reason: 'The app quit.' })
    },

    /** The panes whose pages are driven where no window draws them: the menu bar says so, and shows them. */
    unseen(): WebViewPane[] {
      return [...pages].filter((entry) => entry.control.kind === 'agent' && entry.control.unseen).map((entry) => entry.pane)
    },

    /**
     * Answer `machine`'s daemon's `page.drive` on `peer` (a link's connection to it). Another machine's addresses are
     * said in its own terms both ways: its `localhost` loads here through a forward (`addresses`), and every address
     * the session hears (results, events, refusals) is said back as the machine's.
     */
    serve(machine: string, peer: RpcPeer) {
      const sessions = new Map<string, Session>()
      /** What the session hears, its addresses the machine's own. */
      const out = <T>(value: T): T => addresses ? toMachine(value, addresses.ports(machine)) : value
      const notify = (event: PageEvent) => peer.notify('page.event', out(event))
      /** An address of the machine's, where it loads from here. */
      const inward = async (url: string) => addresses && URL.parse(url) ? addresses.here(machine, url) : url
      const pageOf = (thread: string, pane: string) => {
        const mine = [...pages].filter((p) => p.pane.machine === machine && p.pane.thread === thread && p.pane.pane === pane && !p.contents.isDestroyed())
        return mine.find((p) => p.shown()) ?? mine.find((p) => p.placed()) ?? mine[0]
      }
      /** Open the pane's page where nobody sees it, at `open` (the machine's address): one the agent may use, only. */
      const openUnseen = async (thread: string, pane: string, open: PageOpen) => {
        if (!opener) throw new RpcError('no_page', 'The app can\'t open pages here.')
        const url = open.url !== undefined ? await inward(open.url) : open.path !== undefined ? artifactUrl(machine, open.thread ?? thread, open.path) : 'about:blank'
        const partition: WebViewPartition = open.url === undefined && open.path !== undefined ? 'artifact' : 'browser'
        if (partition === 'browser' && url !== 'about:blank' && !allowedIn(machine, thread, url)) {
          throw notLocalTo(machine, url)
        }
        await opener({ machine, thread, pane }, url, partition)
        return pageOf(thread, pane)
      }
      /**
       * A still of `url` (the machine's address), on a page of its own: under the rules of the agent's use of a page in
       * the thread, its address and every frame's (`PageCaptureRequest`). Captured once it has loaded and come to rest,
       * or as it is when `timeout` runs out; the page goes either way.
       */
      async function capture({ thread, url: asked, width, height, scheme, scale = 1, timeout = CAPTURE_MS }: Extract<PageDrive, { op: 'capture' }>): Promise<PageCapture> {
        if (!capturer) throw new RpcError('no_page', 'The app can\'t open pages here.')
        const size = (n: unknown) => Number.isInteger(n) && (n as number) >= 1 && (n as number) <= CAPTURE_MAX
        if (!size(width) || !size(height)) throw new RpcError('invalid_params', `A still is 1 to ${CAPTURE_MAX} pixels a side.`)
        if (!(typeof scale === 'number' && scale > 0 && scale <= 4)) throw new RpcError('invalid_params', 'A still\'s scale is more than 0 and at most 4.')
        if (scheme !== undefined && scheme !== 'light' && scheme !== 'dark') throw new RpcError('invalid_params', 'A still\'s scheme is light or dark.')
        if (!/^https?:/i.test(String(asked ?? ''))) throw new RpcError('invalid_params', `Only a web page (http or https) can be captured, not ${String(asked)}.`)
        const url = await inward(String(asked))
        const ok = (at: string) => at === 'about:blank' || allowedIn(machine, thread, at)
        if (!ok(url)) throw notLocalTo(machine, url)
        const { contents, close } = capturer(machine, { width, height }, ok)
        try {
          // A page first: DevTools' emulation, asked of a view that has never loaded one, never answers.
          await contents.loadURL('about:blank')
          contents.debugger.attach('1.3')
          const cdp = (method: string, params?: Record<string, unknown>) => contents.debugger.sendCommand(method, params)
          await cdp('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: scale, mobile: false })
          if (scheme) await cdp('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: scheme }] })
          const until = Date.now() + Math.max(1000, Math.min(timeout, CAPTURE_MS_MAX))
          await loadedFor(contents, url, until - Date.now())
          // At rest (its fonts and images, two frames drawn); still moving when time's up, it's taken as it is.
          await Promise.race([
            contents.executeJavaScriptInIsolatedWorld(CAPTURE_WORLD, [{ code: AT_REST }]),
            new Promise((resolve) => setTimeout(resolve, Math.max(0, until - Date.now()))),
          ])
          const at = addressOf(contents.getURL(), (contents.mainFrame as unknown as FrameLike | null)?.origin)
          if (!ok(at)) throw notLocalTo(machine, at)
          const foreign = foreignIn(contents, ok)
          if (foreign.length) throw refusal(foreign[0], 'The page shows a frame')
          const { data } = await cdp('Page.captureScreenshot', { format: 'png' }) as { data: string }
          return { data, mimeType: 'image/png', width: Math.round(width * scale), height: Math.round(height * scale), url: at }
        } finally {
          close()
        }
      }
      peer.onClose(() => {
        for (const session of sessions.values()) {
          if (session.page.control.kind === 'agent' && session.page.control.session === session) end(session.page, PAGE_EVENTS.detached, { reason: 'The daemon went.' })
        }
        sessions.clear()
        // Unused one-shot upload grants belonged to an in-flight step of that daemon connection: never carried across a restart.
        for (const key of uploads.keys()) if (key.startsWith(`${machine}\n`)) uploads.delete(key)
      })
      peer.handle('page.drive', async (drive: PageDrive) => {
        try {
          return out(await answer(drive))
        } catch (error) {
          throw error instanceof RpcError ? new RpcError(error.kind, out(error.message), { ...(error.hint ? { hint: out(error.hint) } : {}), ...(error.data ? { data: out(error.data) } : {}) }) : error
        }
      })
      const requireSession = (id: string) => {
        const session = sessions.get(id)
        if (!session || session.page.control.kind !== 'agent' || session.page.control.session !== session) {
          throw new RpcError('detached', 'That page session is over.', { hint: 'Attach again.' })
        }
        return session
      }
      async function answer(drive: PageDrive): Promise<PageInfo | PageFound | unknown> {
        switch (drive?.op) {
          case 'find': {
            const entry = pageOf(drive.thread, drive.pane)
            return { page: !entry ? 'none' : entry.shown() ? 'shown' : entry.placed() ? 'drawn' : 'kept' } satisfies PageFound
          }
          case 'attach': {
            const entry = pageOf(drive.thread, drive.pane) ?? (drive.open ? await openUnseen(drive.thread, drive.pane, drive.open) : undefined)
            if (!entry) throw new RpcError('no_page', 'The Browser pane isn\'t open in a window here.', { hint: 'Open the thread in the app to show its page, or open a page (browser_navigate).' })
            if (entry.control.kind === 'user') throw takenOver()
            const url = entry.contents.getURL()
            if (url && !drivable(entry, here(entry))) throw notLocal(here(entry), entry)
            // Another session (the agent's from before its daemon restarted) gives way.
            end(entry, PAGE_EVENTS.detached, { reason: 'Another session took the page.' })
            hold(entry.contents)
            const session: Session = { id: drive.session, page: entry, notify, worlds: new Set(), objects: new Set(), contexts: new Map(), requests: new Map() }
            const offMessage = listen(entry, session)
            entry.control = { kind: 'agent', session, unseen: false, unrevealed: false, offMessage }
            sessions.set(session.id, session)
            // Drawn for the agent where no window draws it, before anything's asked of it.
            sight(entry)
            try {
              await attachFrames(entry)
            } catch (error) {
              sessions.delete(session.id)
              if (entry.control.kind === 'agent' && entry.control.session === session) letGo(entry)
              throw error
            }
            telling(entry)
            // A dialog already open: the session hears of it at once.
            const open = dialogInfo(entry)
            if (open) notify({ session: session.id, method: PAGE_EVENTS.dialog, params: { dialog: open } as Json })
            return { url, title: entry.contents.getTitle(), ...(entry.control.kind === 'agent' && entry.control.unseen ? { unseen: true } : {}) } satisfies PageInfo
          }
          case 'send': {
            const session = requireSession(drive.session)
            let params = drive.params as Record<string, unknown> | undefined
            // Where the machine's agent sends it: its own address, as it loads here.
            if (drive.method === 'Page.navigate' && typeof params?.url === 'string') params = { ...params, url: await inward(params.url) }
            return send(session, drive.method, params, drive.frame)
          }
          case 'frames': {
            const session = requireSession(drive.session)
            const entry = session.page
            if (!drivable(entry, here(entry))) throw notLocal(here(entry), entry)
            return [...entry.targets.values()].map((t) => ({ frame: t.frame, parent: t.parent, url: said(entry, t.url), allowed: targetOk(entry, t) }) satisfies PageFrame)
          }
          case 'detach': {
            const session = sessions.get(drive.session)
            sessions.delete(drive.session)
            if (session && session.page.control.kind === 'agent' && session.page.control.session === session) {
              letGo(session.page)
              telling(session.page)
            }
            return null
          }
          case 'answer': {
            const session = requireSession(drive.session)
            const entry = session.page
            const shown = entry.dialog()
            if (!shown) throw new RpcError('no_dialog', 'No dialog is open on the page.')
            if (!frameOk(entry, shown.url, true)) throw refusal(shown.url, 'That dialog is from a frame')
            if (drive.dialog !== undefined && drive.dialog !== shown.dialog.id) throw new RpcError('no_dialog', 'That dialog was answered already.')
            entry.answerDialog(shown.dialog.id, { accept: drive.accept === true, ...(typeof drive.value === 'string' ? { value: drive.value } : {}) })
            return null
          }
          case 'handBack': {
            for (const entry of pages) if (entry.pane.machine === machine && entry.pane.thread === drive.thread && (!drive.pane || entry.pane.pane === drive.pane)) handBack(entry)
            return null
          }
          case 'site': {
            const site = siteOf(String(drive.url ?? ''))
            // The machine's own address: its `localhost` is its own.
            const url = String(drive.url ?? '')
            return { ...(site ? { site } : {}), allowed: localThere(machine, url) || granted(machine, drive.thread, url) } satisfies PageSite
          }
          case 'allow': {
            // The user's answer to the daemon's ask (the thread's question), for that thread alone: a daemon's word
            // reaches no further. "Always" is the user's to say in a window here (`AlwaysSites`), not a daemon's.
            const site = String(drive.site ?? '')
            if (!grantableSite(site)) throw new RpcError('invalid_params', `Not a site the agent can be let use: ${site}`)
            const key = threadKey(machine, drive.thread)
            grants.set(key, new Set([...grants.get(key) ?? [], site]))
            return null
          }
          case 'upload': {
            // The user's answer to the daemon's ask (the thread's question naming these files and the site): for one
            // upload of exactly them there, soon.
            const files = drive.files
            if (!drive.site || !Array.isArray(files) || !files.length || files.some((f) => typeof f !== 'string')) throw new RpcError('invalid_params', 'An upload is a site and its files.')
            const key = threadKey(machine, drive.thread)
            uploads.set(key, [...(uploads.get(key) ?? []).filter((u) => u.until > Date.now()), { site: drive.site, files: fileList(files), until: Date.now() + UPLOAD_GRANT_MS }])
            return null
          }
          case 'capture': return capture(drive)
          default: throw new RpcError('invalid_params', `No page.drive op ${String((drive as { op?: unknown })?.op)}`)
        }
      }
    },
  }
}

/** A loopback address with its port: `//localhost:5174`, as a URL or an origin has it. */
const LOOPBACK_PORT = /(\/\/(?:(?:[a-z0-9-]+\.)*localhost\.?|127\.0\.0\.1|\[::1\]):)(\d+)/gi

/**
 * `value` (a result, an event, a refusal) with each address of a forward here (`ports`: here, to the machine's) said
 * as the machine's own: `localhost:5174` here is the machine's `localhost:5173`. Everything else as it is.
 */
export function toMachine<T>(value: T, ports: ReadonlyMap<number, number>): T {
  if (!ports.size) return value
  const walk = (v: unknown): unknown => {
    if (typeof v === 'string') return v.includes('//') ? v.replace(LOOPBACK_PORT, (whole, start: string, port: string) => ports.has(Number(port)) ? `${start}${ports.get(Number(port))}` : whole) : v
    if (Array.isArray(v)) return v.map(walk)
    if (v && typeof v === 'object' && !(v instanceof Uint8Array)) return Object.fromEntries(Object.entries(v).map(([key, inner]) => [key, walk(inner)]))
    return v
  }
  return walk(value) as T
}

/** What a session hears while the page itself is elsewhere: that it loads, and where to (an origin). */
const ELSEWHERE = new Set(['Page.frameNavigated', 'Page.frameStartedLoading', 'Page.frameStoppedLoading', 'Page.loadEventFired', 'Page.domContentEventFired', 'Runtime.executionContextsCleared'])

/** Whether `error` is the page's document (or the page) going while the app ran script in it. */
const contentsGone = (contents: WebContents, error: unknown) => contents.isDestroyed() || /disposed|destroyed|navigat/i.test(error instanceof Error ? error.message : String(error))
const takenOver = () => new RpcError('taken_over', 'The user took over the page.', { hint: 'Wait for them (ask_user) before going on.' })
/**
 * Why the agent can't use what's at `url` (`what` it is: "The page is"): a site the user hasn't let it use, said so
 * the daemon can ask them (`site_not_allowed`, `{ site }`); or what isn't a web page at all.
 */
function refusal(url: string | undefined, what: string): RpcError {
  const site = url ? siteOf(url) : undefined
  if (site) return new RpcError('site_not_allowed', `${what} on ${site}, which the user hasn't let the agent use in this thread.`, { hint: 'Ask them to allow it.', data: { site } })
  return new RpcError('not_allowed', `${what} ${url ? `at ${hostOf(url)}` : 'of another site'}, which the agent can't use.`, { hint: 'Ask the user to use it.' })
}
/** A response's body as a session is given it: JSON without its secrets (`masked`), within BODY_CAP. */
function capBody(result: Record<string, unknown> | undefined) {
  const base64Encoded = result?.base64Encoded === true
  const raw = typeof result?.body === 'string' ? result.body : ''
  const body = base64Encoded ? raw : masked(raw)
  return { body: body.length > BODY_CAP ? body.slice(0, BODY_CAP) : body, base64Encoded, ...(body.length > BODY_CAP ? { truncated: body.length } : {}) }
}
/** A JSON key whose value is a sign-in or other secret (a session's token, a password): never told. */
const SECRET_KEY = /token|secret|passw(or)?d|session|cookie|credential|api[-_]?key|authori[sz]ation|csrf|xsrf|signature|private[-_]?key/i
/** A body that's JSON with every secret key's value (SECRET_KEY) as `•••`, laid out as it was; any other as it is. */
export function masked(body: string): string {
  if (!/^\s*[[{]/.test(body)) return body
  let found = false
  let parsed: unknown
  try { parsed = JSON.parse(body) } catch {
    // Not JSON after all (a page's own format): nothing to read keys from.
    return body
  }
  const walk = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(walk)
    if (!value || typeof value !== 'object') return value
    return Object.fromEntries(Object.entries(value).map(([key, v]) => {
      if (SECRET_KEY.test(key) && v !== null && v !== '' && typeof v !== 'boolean') { found = true; return [key, '•••'] }
      return [key, walk(v)]
    }))
  }
  const out = walk(parsed)
  return found ? JSON.stringify(out, null, /\n\s/.test(body) ? 2 : undefined) : body
}
/** Headers as a session hears them: none that carry the user's sign-in or other secrets. */
function safeHeaders(headers: unknown): Record<string, string> | undefined {
  if (!headers || typeof headers !== 'object') return undefined
  return Object.fromEntries(Object.entries(headers as Record<string, unknown>).filter(([name, value]) => typeof value === 'string' && !SECRET_HEADER.test(name)).map(([name, value]) => [name, String(value).slice(0, 500)]))
}
/**
 * The address a page or frame is judged by: its URL, or for a document made blank (`about:blank`, `srcdoc`) or from
 * data, the origin it runs as (`origin`: a blank one is its maker's, so script there reaches that site), unless that's
 * opaque (`null`): then the URL, judged as its parent's.
 */
export function addressOf(url: string, origin: string | undefined): string {
  return /^(about|data):/.test(url) && origin && origin !== 'null' && /^https?:/.test(origin) ? origin : url
}

/** Whether a frame at `url` may be, by `ok` (a page's rule): one `ok` takes, or one its parent made (blank, `srcdoc`, `data:`) in one. */
export function frameAllowed(ok: (url: string) => boolean, url: string, parentOk: boolean): boolean {
  const scheme = URL.parse(url)?.protocol ?? ''
  if (!url || scheme === 'about:' || scheme === 'data:') return parentOk
  if (scheme === 'blob:') return ok(url.slice('blob:'.length))
  return ok(url)
}

/** The addresses of the frames in `contents` that `ok` doesn't take (`frameAllowed`), however deep. */
export function foreignIn(contents: WebContents, ok: (url: string) => boolean): string[] {
  const main = contents.mainFrame as unknown as FrameLike | null
  if (!main) return []
  const out: string[] = []
  const walk = (frame: FrameLike, parentOk: boolean) => {
    const address = addressOf(frame.url, frame.origin)
    const allowed = frameAllowed(ok, address, parentOk)
    if (!allowed) out.push(address)
    for (const child of frame.frames) walk(child, allowed)
  }
  const mainOk = ok(addressOf(contents.getURL(), main.origin))
  for (const child of main.frames) walk(child, mainOk)
  return out
}

/**
 * Wait for `contents`, loading `url`, to have loaded: it stopped loading, or `ms` went (then as it is). Its page not
 * loading (no server there, a certificate refused) throws, saying why; a load stopped by the page's own going elsewhere
 * (`ERR_ABORTED`) doesn't.
 */
function loadedFor(contents: WebContents, url: string, ms: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(done, ms)
    function done() { clear(); resolve() }
    function failed(_event: unknown, code: number, description: string, at: string, isMainFrame: boolean) {
      if (!isMainFrame || code === -3) return
      clear()
      reject(new RpcError('failed', `${at || url} didn't load: ${description}.`))
    }
    function clear() {
      clearTimeout(timer)
      contents.off('did-stop-loading', done)
      contents.off('did-fail-load', failed)
    }
    contents.on('did-stop-loading', done)
    contents.on('did-fail-load', failed)
    // A load that fails says so through did-fail-load, above.
    contents.loadURL(url).catch(() => {})
  })
}

/**
 * The address a frame that asks something (a dialog) is judged by: `addressOf`, going up to its parent while it has
 * none of its own (a `data:` or sandboxed frame), so a blank frame inside another site's isn't taken as the page's.
 */
export function frameAddress(frame: FrameLike | null | undefined): string {
  for (let at = frame; at; at = at.parent ?? undefined) {
    const address = addressOf(at.url, at.origin)
    if (address && !/^(about|data):/.test(address)) return address
    if (!at.parent) return address || 'about:blank'
  }
  return 'about:blank'
}

const hostOf = (url: string) => URL.parse(url)?.host || url
/** An address's origin (`https://github.com`), or nothing for one without (a `mailto:`). */
const originOf = (url: string) => { const origin = URL.parse(url)?.origin; return origin && origin !== 'null' ? origin : '' }
const overlaps = (a: Box, b: Box) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height

/**
 * A network event as a session hears it: which request, where to, how it went; its headers (`ok`: to a page the agent
 * may use) but none with a secret (`safeHeaders`), never a body.
 */
function network(method: string, params: Record<string, unknown>, ok: boolean): Record<string, unknown> | undefined {
  const request = params.request as { url?: string; method?: string; headers?: unknown } | undefined
  const response = params.response as { url?: string; status?: number; statusText?: string; mimeType?: string; headers?: unknown } | undefined
  const headers = (given: unknown) => { const safe = ok ? safeHeaders(given) : undefined; return safe && Object.keys(safe).length ? { headers: safe } : {} }
  switch (method) {
    case 'Network.requestWillBeSent': return { requestId: params.requestId, frameId: params.frameId, type: params.type, timestamp: params.timestamp, request: { url: request?.url, method: request?.method, ...headers(request?.headers) } }
    case 'Network.responseReceived': return { requestId: params.requestId, type: params.type, timestamp: params.timestamp, response: { url: response?.url, status: response?.status, statusText: response?.statusText, mimeType: response?.mimeType, ...headers(response?.headers) } }
    case 'Network.loadingFinished': return { requestId: params.requestId, timestamp: params.timestamp }
    case 'Network.loadingFailed': return { requestId: params.requestId, timestamp: params.timestamp, errorText: params.errorText, canceled: params.canceled }
    default: return undefined
  }
}
