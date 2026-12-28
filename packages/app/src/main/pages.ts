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
//   agent has the page it doesn't leave them (a link, a redirect, a script), nor opens windows;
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
//   `handBack`). Taking over ends the session: the agent hears it at once; its daemon hears them hand it back too, on
//   the connection it last asked which pages they have on (`held`: as it, or the link to it, is back).
// - What the pane may say of it: whether the agent may use the page as it is now (`access`), told as it goes to another
//   page, or what the user allowed changes (in the thread, or always: `sitesChanged`).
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
import { randomUUID } from 'node:crypto'
import type { WebContents } from 'electron'
import {
  AGENT_MARKS, attributesOf, grantableSite, clipboardKey, KEY_COMMANDS, localPage, loopbackOf, PAGE_COMMANDS, PAGE_EVENTS, PAGE_SCRIPT_COMMANDS, PAGE_WORLD_PARAMS, RpcError, siteOf,
  type Json, type PageBlocked, type UploadRefusal, type PageCapture, type PageDialogInfo, type PageDrive, type PageEvent, type PageFound, type PageFrame, type PageHeld, type PageInfo, type PageOpen, type PageSite, type RpcPeer,
} from '@superegotools/protocol'
import { artifactUrl, type Driving, type PageDialog, type PageDialogAnswer, type WebViewEvent, type WebViewPane, type WebViewPartition } from '../shared/bridge.ts'
import {
  addressOf, BODY_CAP, capBody, ELSEWHERE, foreignIn, frameAddress, frameAllowed, hostOf, masked, network, originOf, refusal, toMachine, URL_FIELDS,
  type FrameLike,
} from './pages-rules.ts'
import { APP_WORLD, checkFocus, checkPoint, checkShot, type DomNode, type FrameInfo, type FramedPage } from './pages-geometry.ts'
export { addressOf, BODY_CAP, foreignIn, frameAddress, frameAllowed, masked, toMachine }

/** How long a page has to answer a command before it's given up on: a hidden or wedged page never answers input. */
export const COMMAND_TIMEOUT = 10_000
/** How long after a dispatched mouse event its echo may still come (`before-mouse-event`), not counted as the user's. */
const ECHO_MS = 100
/** How long a page out of the user's sight has to come into it, asked to, before it's used out of sight. */
export const REVEAL_MS = 1_500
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
/** How long the user's yes to an upload holds, for the step to try it again. */
const UPLOAD_GRANT_MS = 60_000
/** The key events that do something (an up only ends one). */
const KEY_DOWNS = new Set(['keyDown', 'rawKeyDown', 'char'])
/** How the page's frames run apart are attached to: flat sessions on its one attachment, frames only, running on. */
const AUTO_ATTACH = { autoAttach: true, waitForDebuggerOnStart: false, flatten: true, filter: [{ type: 'iframe' }] }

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
  /** DevTools' screenshot of it, on the attachment held: the page stays at the size its window has it at. */
  screenshot(params: Record<string, unknown>): Promise<unknown>
  /** Whether a URL is one of the app's own HTML files' (an artifact's), which the agent may drive too. */
  artifact(url: string): boolean
  tell(event: WebViewEvent): void
  /** Whether the agent may use the page where it is now, as that changes (`PageHandle.access`), for its pane to say. */
  access?(access: PageSite): void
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
  /** Whether a window the page opens (at `url`) may open, for the user. Not, it's told why. */
  mayOpen(url: string): boolean
  /** The user's Take over and Hand back, from the pane. */
  take(): void
  handBack(): void
  /** The site the page is of now, and whether the agent may use it there: none allowed before it has loaded anything. */
  access(): PageSite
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
 * - `user`: the user took it over (told in `session`, which hears them hand it back); theirs until they do.
 * - `agent`: an agent session holds it, with its sight/reveal state, in-flight mouse press echo, and DevTools listener.
 */
type Control =
  | { kind: 'idle' }
  | { kind: 'user'; session?: Pick<Session, 'id' | 'notify'> }
  | { kind: 'agent'; session: Session; unseen: boolean; unrevealed: boolean; pressed?: Pressed; offMessage: () => void }

type Params = Record<string, unknown> | undefined

/**
 * A session's command on its way to the page (or to its frame run apart `frame`): what it sent, what's sent instead
 * (`args`), and what's learned checking it (where a mouse event lands, the page's view and each frame's it's followed
 * into; how many frames not to drive a screenshot's page had).
 */
type Call = { session: Session; entry: Entry; method: string; params: Params; frame?: string; args: Params; points: { x: number; y: number }[]; foreign: number }

/** What a command keeps to beyond the rules every one does, in the order `send` asks. */
type CommandRule = {
  /** It goes to the page itself, never a frame run apart: input lands in frames from a point in the page. */
  pageOnly?: true
  /** Where it takes the page checked, instead of the page being one to drive. */
  goes?(call: Call): Promise<void> | void
  /** Its arguments checked, and what's sent instead of them (`call.args`). */
  args?(call: Call): Promise<void> | void
  /** It acts in the page or takes it somewhere: the page asked into the user's sight first. */
  inSight?: true
  /** Where it lands checked, the page in sight: a point, the focus, a screenshot's area. */
  lands?(call: Call): Promise<void>
  /** As it's sent: what's to do once it's answered. */
  sending?(call: Call): (() => void) | undefined
  /** What the session is given of its answer (none: `answerOf`). */
  answer?(call: Call, result: Record<string, unknown> | undefined): unknown
}

type Entry = HostedPage & {
  control: Control
  /** Its `access` as last told, to tell only a change. */
  toldAccess: string
  /** Holders of its DevTools attachment: the session, a still being taken. */
  holds: number
  /** Its frames run apart, attached to while a session holds it, by frame id; their attaching under way (those in them). */
  targets: Map<string, FrameTarget>
  attaching: Set<Promise<unknown>>
}

type FrameTree = { frame: { id: string; url: string; securityOrigin?: string }; childFrames?: FrameTree[] }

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
  /** Where each machine's daemon last asked which pages the user has (`held`): it's told of them there. */
  const asked = new Map<string, Session['notify']>()
  const fileList = (files: readonly string[]) => [...files].sort().join('\n')
  /**
   * Whether `url` here is this computer itself (its loopback however spelt, its names, its addresses: `Forwards.back`'s
   * rule), not `machine`'s, another one: never its agent's to use, whether or not it reads as local or as a site.
   */
  const notTheirs = (machine: string, url: string) => addresses !== undefined && addresses.back(machine, url) === undefined
  /**
   * Whether a page here at `url` is local to `machine` (the thread's): on this computer or its network for this
   * computer's threads; for another machine's, its own `localhost` (forwarded here) or a network's.
   */
  const localFor = (machine: string, url: string) => localPage(url) && !notTheirs(machine, url)
  /** Why the agent of `machine`'s thread can't use what's here at `url` (`what` it is): this computer's own, not the machine's; else `refusal`'s. */
  const refusalFor = (machine: string, url: string | undefined, what: string) => url && notTheirs(machine, url)
    ? new RpcError('not_allowed', `${what} at ${hostOf(url)} on the computer showing it, not on the thread's machine, so the agent can't use it.`, { hint: 'Go to the address on the thread\'s own machine (its localhost) instead.' })
    : refusal(url, what)
  /** The site to ask the user about for `url`: none for this computer's own, as their yes wouldn't make it `machine`'s. */
  const siteToAsk = (machine: string, url: string) => notTheirs(machine, url) ? undefined : siteOf(url)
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
    !notTheirs(machine, url) && (localPage(url) || granted(machine, thread, url))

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
    const { session, unseen: wasUnseen, offMessage: off } = entry.control
    entry.control = next === 'user' ? { kind: next, session } : { kind: next }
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

  /** The page is going: whoever has it is told, the user's daemon too, so it doesn't go on saying it's theirs. */
  function over(entry: Entry, reason: string) {
    const { control } = entry
    end(entry, PAGE_EVENTS.detached, { reason })
    if (control.kind === 'user') control.session?.notify({ session: control.session.id, method: PAGE_EVENTS.detached, params: { reason } })
  }

  /** Tell the page's daemon the user has it, and of their handing it back, where it asked. */
  function tellHeld(entry: Entry) {
    const { machine, thread, pane } = entry.pane
    const notify = asked.get(machine)
    if (entry.control.kind !== 'user' || !notify) return
    const id = entry.control.session?.id ?? randomUUID()
    entry.control.session = { id, notify }
    notify({ session: id, method: PAGE_EVENTS.takenOver, params: { machine, thread, pane } satisfies PageHeld })
  }

  function take(entry: Entry) {
    if (entry.control.kind === 'user') return
    if (entry.control.kind === 'agent') {
      end(entry, PAGE_EVENTS.takenOver, undefined, 'user')
      return
    }
    entry.control = { kind: 'user' }
    tellHeld(entry)
    telling(entry)
  }
  /** Whether it was the user's. */
  function handBack(entry: Entry): boolean {
    if (entry.control.kind !== 'user') return false
    const { session } = entry.control
    entry.control = { kind: 'idle' }
    session?.notify({ session: session.id, method: PAGE_EVENTS.handedBack })
    telling(entry)
    return true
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
  /** The site the page is of, and whether the agent may use it there. */
  const accessOf = (entry: Entry): PageSite => {
    const url = here(entry)
    const site = siteOf(url)
    return { ...(site ? { site } : {}), allowed: drivable(entry, url) }
  }
  /** Tell each page's pane whether the agent may use it now, where that changed. */
  function tellAccess(entries: Iterable<Entry> = pages) {
    for (const entry of entries) {
      if (entry.contents.isDestroyed()) continue
      const access = accessOf(entry)
      const now = JSON.stringify(access)
      if (entry.toldAccess === now) continue
      entry.toldAccess = now
      entry.access?.(access)
    }
  }
  /** Whether a frame at `url` may be: a local page's, or one its parent made (blank, `srcdoc`, `data:`) in one. */
  const frameOk = (entry: Entry, url: string, parentOk: boolean) => frameAllowed((at) => drivable(entry, at), url, parentOk)
  /** An address as the session may hear it: whole if it's a local page's, else only its origin. */
  const said = (entry: Entry, url: string) => !url || frameOk(entry, url, true) ? url : originOf(url)
  const notLocal = (url: string, entry: Entry) => refusalFor(entry.pane.machine, url, 'The page is')
  /**
   * A frame the agent may not use, said by its address; one whose address the page's process doesn't know (another
   * site's, run apart) by the only such frame's, if there's one, so the user can be asked about its site.
   */
  const notLocalFrame = (url: string | undefined, what: string, entry: Entry) => {
    const foreign = !url ? foreignFrames(entry) : []
    return refusalFor(entry.pane.machine, url || (foreign.length === 1 ? foreign[0] : undefined), `${what} a frame`)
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
        target ? contents.debugger.sendCommand(method, params ?? {}, target.session)
          : method === 'Page.captureScreenshot' ? entry.screenshot(params ?? {}) : contents.debugger.sendCommand(method, params ?? {}),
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

  /** The page as the frame geometry checks reach it (pages-geometry.ts). */
  const framed = (entry: Entry): FramedPage => ({
    command: (method, params, frame) => command(entry, method, params, frame),
    frames: () => framesOf(entry),
    refused: (url, what) => notLocalFrame(url, what, entry),
    foreign: () => foreignFrames(entry).length,
    parentOf: (target) => entry.targets.get(target)?.parent,
  })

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
  async function send(session: Session, method: string, params: Params, frame?: string): Promise<unknown> {
    const entry = session.page
    if (entry.control.kind === 'user') throw takenOver()
    if (!PAGE_COMMANDS.has(method)) throw new RpcError('not_allowed', `${method} isn't a command the app passes on.`)
    const rule = COMMAND_RULES[method] ?? {}
    const target = frame === undefined ? undefined : entry.targets.get(frame)
    if (frame !== undefined && !target) throw new RpcError('command_failed', `${method}: no frame of the page's run apart is ${frame} now (it went, or loads in the page's own process): read the page again.`)
    if (target && rule.pageOnly) throw new RpcError('not_allowed', `${method} goes to the page, not a frame in it: a point in the page lands in the frame there.`)
    const call: Call = { session, entry, method, params, frame, args: params, points: [], foreign: 0 }
    if (rule.goes) await rule.goes(call)
    else if (!drivable(entry, here(entry))) throw notLocal(here(entry), entry)
    // A frame run apart: one of a site the agent may use, as the page must be.
    if (target && !targetOk(entry, target)) throw refusalFor(entry.pane.machine, target.url || undefined, 'That frame is')
    let pageWorld = false
    if (PAGE_SCRIPT_COMMANDS.has(method)) {
      const world = await checkWorld(session, method, params, frame)
      pageWorld = world === 'page'
      // The page's own world: the script and how to wait for it, answered by value.
      if (pageWorld) call.args = { ...Object.fromEntries(Object.entries(params ?? {}).filter(([key]) => PAGE_WORLD_PARAMS.has(key))), returnByValue: true }
    }
    await rule.args?.(call)
    if (rule.inSight) await inSight(entry)
    await rule.lands?.(call)
    const answered = rule.sending?.(call)
    try {
      const result = await command(entry, method, call.args, frame) as Record<string, unknown> | undefined
      const object = (method === 'DOM.resolveNode' ? result?.object : PAGE_SCRIPT_COMMANDS.has(method) ? result?.result : undefined) as { objectId?: string } | undefined
      // An object of the page's own world is never the session's to call on.
      if (object?.objectId && !pageWorld) session.objects.add(keyIn(frame, object.objectId))
      return (rule.answer ?? answerOf)(call, result)
    } finally { answered?.() }
  }

  /** What the session is given of a command's answer: the page's own answers that say where it's been (its history, its frames) redacted. */
  const answerOf = (call: Call, result: Record<string, unknown> | undefined) => result ? call.method.startsWith('Page.') ? redact(call.entry, result) : result : null

  /**
   * What it did, it did on the page as it was: one that went elsewhere meanwhile (a click just sent, a redirect) isn't
   * answered for.
   */
  const stillThere = (call: Call) => { if (!drivable(call.entry, here(call.entry))) throw notLocal(here(call.entry), call.entry) }

  /** Input: the page's still one to drive once it's done; its answer as any. */
  const inputAnswer = (call: Call, result: Record<string, unknown> | undefined) => { stillThere(call); return answerOf(call, result) }

  /**
   * What each command keeps to beyond the rules every one does (`send`: the page the agent's, a command passed on, a
   * frame run apart sent only its own, the page and the frame of a site to drive, script only in the session's worlds).
   */
  const COMMAND_RULES: Partial<Record<string, CommandRule>> = {
    'Input.dispatchMouseEvent': {
      pageOnly: true,
      inSight: true,
      async lands(call) {
        const { params } = call
        const x = Number(params?.x), y = Number(params?.y)
        if (!Number.isFinite(x) || !Number.isFinite(y)) throw new RpcError('invalid_params', 'A mouse event needs its x and y.')
        // A middle click pastes the selection there.
        if (platform === 'linux' && params?.button === 'middle' && params?.type === 'mousePressed') throw new RpcError('not_allowed', 'A middle click pastes the user\'s selection here, so it isn\'t sent.')
        call.points = await checkPoint(framed(call.entry), x, y)
      },
      // A press is the session's own until it's answered: its echo isn't the user's.
      sending({ entry, params, points }) {
        if (params?.type !== 'mousePressed') return undefined
        if (entry.control.kind === 'agent') {
          const point = { x: Number(params?.x), y: Number(params?.y) }
          const prev = entry.control.pressed
          entry.control.pressed = prev && prev.x === point.x && prev.y === point.y ? { ...prev, pending: prev.pending + 1 } : { ...point, points, pending: 1, at: 0 }
        }
        return () => {
          if (entry.control.kind !== 'agent' || !entry.control.pressed) return
          entry.control.pressed.pending = Math.max(0, entry.control.pressed.pending - 1)
          entry.control.pressed.at = Date.now()
        }
      },
      answer: inputAnswer,
    },
    'Input.dispatchKeyEvent': {
      pageOnly: true,
      inSight: true,
      args: ({ params }) => checkKey(params),
      async lands({ entry, params }) { if (KEY_DOWNS.has(String(params?.type))) await checkFocus(framed(entry)) },
      answer: inputAnswer,
    },
    'Input.insertText': {
      pageOnly: true,
      inSight: true,
      lands: ({ entry }) => checkFocus(framed(entry)),
      answer: inputAnswer,
    },
    'Page.navigate': {
      pageOnly: true,
      inSight: true,
      goes({ entry, params }) {
        const to = String(params?.url ?? '')
        if (!drivable(entry, to)) throw notLocal(to, entry)
      },
      // The page itself, nowhere else (a frame of it is reached by its own links).
      args(call) { call.args = { url: String(call.params?.url ?? '') } },
    },
    'Page.navigateToHistoryEntry': {
      pageOnly: true,
      inSight: true,
      async goes({ entry, params }) {
        const { entries } = await command(entry, 'Page.getNavigationHistory', {}) as { entries: { id: number; url: string }[] }
        const to = entries.find((e) => e.id === params?.entryId)?.url
        if (!to || !drivable(entry, to)) throw notLocal(to ?? 'another page', entry)
      },
    },
    // Where it's been, wherever it is now (each beyond the local pages as an origin).
    'Page.getNavigationHistory': { pageOnly: true, goes() {} },
    'Page.reload': {
      pageOnly: true,
      inSight: true,
      // Loaded again as it is: no script of the session's in the page's own world (`scriptToEvaluateOnLoad`).
      args(call) { call.args = call.params?.ignoreCache === true ? { ignoreCache: true } : {} },
    },
    'Page.captureScreenshot': {
      pageOnly: true,
      async lands(call) {
        await checkShot(framed(call.entry), call.params)
        call.foreign = foreignFrames(call.entry).length
      },
      answer(call, result) {
        stillThere(call)
        if (foreignFrames(call.entry).length > call.foreign) throw notLocalFrame(undefined, 'The screenshot may show', call.entry)
        return answerOf(call, result)
      },
    },
    'Page.createIsolatedWorld': {
      // A world of its own, never one with the page's powers beyond its origin, nor the app's, in a frame to drive.
      async args(call) {
        const { grantUniveralAccess: _no, ...rest } = call.params ?? {}
        call.args = rest
        if (rest.worldName === APP_WORLD) throw new RpcError('not_allowed', `The world ${APP_WORLD} is the app's.`)
        await checkFrame(call.entry, rest.frameId, call.frame, 'That world would be in')
      },
      answer(call, result) {
        if (typeof result?.executionContextId === 'number') call.session.worlds.add(keyIn(call.frame, result.executionContextId))
        return answerOf(call, result)
      },
    },
    'Runtime.evaluate': {
      // Its context is the one checked, not another named some other way.
      args(call) { if (call.args) { const { uniqueContextId: _other, ...rest } = call.args; call.args = rest } },
    },
    'Accessibility.getFullAXTree': {
      async args({ entry, params, frame }) { if (params?.frameId !== undefined) await checkFrame(entry, params.frameId, frame, 'That tree is in') },
    },
    'DOM.setFileInputFiles': {
      inSight: true,
      async args(call) {
        call.args = await checkFiles(call.entry, call.params, call.frame)
        checkUpload(call.entry, call.args.files as string[])
      },
    },
    'Network.getResponseBody': {
      args(call) {
        const { session, entry, params, frame } = call
        const to = session.requests.get(keyIn(frame, String(params?.requestId ?? '')))
        if (!to) throw new RpcError('not_allowed', 'No request of the page\'s by that id (or it was another site\'s).')
        if (!frameOk(entry, to, true)) throw refusalFor(entry.pane.machine, to, 'That request went to')
        call.args = { requestId: params?.requestId }
      },
      answer: (_call, result) => capBody(result),
    },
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
      if (!frame?.ok) throw refusalFor(session.page.pane.machine, frame?.url, 'That world is in a frame')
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
    const site = what === 'navigation' ? siteToAsk(entry.pane.machine, url) : undefined
    entry.control.session.notify({ session: entry.control.session.id, method: PAGE_EVENTS.blocked, params: { what, url: said(entry, url), ...(site ? { site } : {}) } satisfies PageBlocked })
  }

  return {
    hold,
    release,

    /** A page that can be driven: its pane's page in a window. */
    add(page: HostedPage): PageHandle {
      const entry: Entry = { ...page, control: { kind: 'idle' }, toldAccess: '', holds: 0, targets: new Map(), attaching: new Set() }
      pages.add(entry)
      page.contents.on('did-navigate', () => tellAccess([entry]))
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
        handBack() { handBack(entry) },
        access: () => accessOf(entry),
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
          over(entry, 'The page closed.')
          pages.delete(entry)
        },
      }
    },

    /** Open a pane's page where the app has none (web-views.ts's way), for `attach`'s `open`. */
    opener(open: PageOpener) { opener = open },

    /** Open a page of no pane for a still (web-views.ts's way), for `capture`. */
    capturer(make: PageCapturer) { capturer = make },

    /** What the user always lets the agent use (`AlwaysSites`) changed: each pane is told what it may use now. */
    sitesChanged: () => tellAccess(),

    /**
     * The app quits: every session ends saying so, before its links close (which would say the daemon went, though it
     * was the app).
     */
    quitting() {
      for (const entry of pages) over(entry, 'The app quit.')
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
      /** The sessions whose page is still opening, or being attached to; one given up meanwhile isn't in it any more. */
      const attaching = new Set<string>()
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
          throw refusalFor(machine, url, 'The page is')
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
        if (!ok(url)) throw refusalFor(machine, url, 'The page is')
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
          if (!ok(at)) throw refusalFor(machine, at, 'The page is')
          const foreign = foreignIn(contents, ok)
          if (foreign.length) throw refusalFor(machine, foreign[0], 'The page shows a frame')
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
        attaching.clear()
        if (asked.get(machine) === notify) asked.delete(machine)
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
            attaching.add(drive.session)
            const wanted = () => { if (!attaching.has(drive.session)) throw new RpcError('detached', 'It was let go of while it opened.') }
            try {
              const entry = pageOf(drive.thread, drive.pane) ?? (drive.open ? await openUnseen(drive.thread, drive.pane, drive.open) : undefined)
              wanted()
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
                wanted()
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
            } finally { attaching.delete(drive.session) }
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
            attaching.delete(drive.session)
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
            if (!frameOk(entry, shown.url, true)) throw refusalFor(machine, shown.url, 'That dialog is from a frame')
            if (drive.dialog !== undefined && drive.dialog !== shown.dialog.id) throw new RpcError('no_dialog', 'That dialog was answered already.')
            entry.answerDialog(shown.dialog.id, { accept: drive.accept === true, ...(typeof drive.value === 'string' ? { value: drive.value } : {}) })
            return null
          }
          case 'handBack': {
            const mine = [...pages].filter(({ pane }) => pane.machine === machine && pane.thread === drive.thread && (!drive.pane || pane.pane === drive.pane))
            return mine.map(handBack).some(Boolean)
          }
          case 'held': {
            asked.set(machine, notify)
            for (const entry of pages) if (entry.pane.machine === machine) tellHeld(entry)
            notify({ session: '', method: PAGE_EVENTS.held, params: { machine } })
            return null
          }
          case 'site': {
            const url = String(drive.url ?? '')
            const site = siteToAsk(machine, url)
            // As the machine says it: its loopback, however spelt, is its own (forwarded here as it's used); anything
            // else is said alike here and there.
            const itsLoopback = localPage(url) && loopbackOf(URL.parse(url)?.hostname ?? '') !== undefined
            return { ...(site ? { site } : {}), allowed: itsLoopback || allowedIn(machine, drive.thread, url) } satisfies PageSite
          }
          case 'allow': {
            // The user's answer to the daemon's ask (the thread's question), for that thread alone: a daemon's word
            // reaches no further. "Always" is the user's to say in a window here (`AlwaysSites`), not a daemon's.
            const site = String(drive.site ?? '')
            if (!grantableSite(site)) throw new RpcError('invalid_params', `Not a site the agent can be let use: ${site}`)
            const key = threadKey(machine, drive.thread)
            grants.set(key, new Set([...grants.get(key) ?? [], site]))
            tellAccess()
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

/** Whether `error` is the page's document (or the page) going while the app ran script in it. */
const contentsGone = (contents: WebContents, error: unknown) => contents.isDestroyed() || /disposed|destroyed|navigat/i.test(error instanceof Error ? error.message : String(error))
const takenOver = () => new RpcError('taken_over', 'The user took over the page.', { hint: 'Wait for them (ask_user) before going on.' })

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
