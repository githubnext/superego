// Web views: a Browser pane's page (a web page, or an artifact: an HTML file of a thread's) as a page of its own, laid over the pane in its window: a
// top-level page, as a browser tab has it, so its cookies are first-party (a sign-in through another port, or another
// site, holds), and a page that refuses to be framed loads. Each is a WebContentsView in the window, held for its page
// (AppWindow.views) and closed as that page loads again or the window closes. The page places it (renderer/web-view.tsx):
// it draws above the window's page, so the page hides it, and shows a still of it instead, while something of its own is
// over it. The page is told when a view has come to rest after changing (`settled`), to keep a still of it on hand.
//
// A pane's page is the app's, one for the pane (`byPane`): in one window at a time (another window showing the pane has
// a handle on it, told it's `elsewhere`, and takes it once the first stops drawing it, or on Show here), and while the
// agent uses it where no window of the user's has it, in the attic (a window of the app's own, never shown), until a
// window shows its pane.
//
// What a page in one may do: what a browser tab may, short of the app's powers (no Node, sandboxed, isolated; its
// preload, preload/page.ts, only takes its dialogs). Its dialogs (alert, confirm, prompt, and asking to stay as it's
// left) are drawn by its pane over it, in place of Electron's native sheets, which nothing closes once the agent has
// answered (page-dialogs.ts): the user answers there, or the agent driving the page (pages.ts). A page asking to stay
// is left at once when the agent takes it elsewhere; the user's own leaving waits on their answer and, if they leave
// after all, is done again. A web page asks the user, in its pane, for the local network, the camera, the microphone and to
// show notifications, as a browser does, and has them once they allow it (site-permissions.ts); anything else is
// refused, and its pane says so. An artifact is the agent's file, not a website: it's refused everything.
// A link that opens a window is its pane's to open, in a pane of its own (not while the agent uses the page: pages.ts); one to an
// app (a scheme not the web's: Okta Verify, `mailto:`), however the page goes there, is asked about in its pane
// (outside-apps.ts); a file it saves goes to the Downloads folder. Web pages share
// cookies and storage, kept between launches (`persist:browser`); an artifact's are its own, gone as the app quits.
import { existsSync } from 'node:fs'
import { join, parse } from 'node:path'
import { app, BaseWindow, ipcMain, session, shell, systemPreferences, WebContentsView, type Input, type IpcMainEvent, type IpcMainInvokeEvent, type Session, type WebContents } from 'electron'
import { CHANNEL, type OpenAnswer, type OpenAsk, type PageDialogAnswer, type PermissionAsk, type SitePermission, type WebViewEvent, type WebViewPane, type WebViewPartition, type WebViewRect, type WebViewState } from '../shared/bridge.ts'
import { PAGE_DIALOG } from '../shared/page-dialog.ts'
import { createPageDialogs, type PageDialogs } from './page-dialogs.ts'
import { reachesHere } from './own-hosts.ts'
import type { AppWindow } from './app-windows.ts'
import { attachContextMenu } from './context-menu.ts'
import { SCHEME as ARTIFACT_SCHEME, serveArtifacts } from './artifacts.ts'
import { frameAddress, type PageHandle, type Pages } from './pages.ts'
import { controlsLook, serveDrivingControls, type DrivingControls } from './driving-controls.ts'
import type { DrivingControlsLook } from '../shared/driving-controls.ts'
import { asked, checkAsks, originOf, type SitePermissionsHandle } from './site-permissions.ts'
import type { OpenRefusal, OutsideAppsHandle } from './outside-apps.ts'
import type { MachineLink } from '@superegotools/client'

/** The sessions' partitions: web pages' kept on disk, an artifact's in memory. */
export const PARTITIONS: Record<WebViewPartition, string> = { browser: 'persist:browser', artifact: 'superego-artifact' }

/**
 * The partition of `machine`'s threads' pages of a kind: this computer's are PARTITIONS'; each other machine's are its
 * own, so its pages share no cookies or storage with this computer's (its `localhost` isn't this computer's, though a
 * cookie's host is the same) nor with another machine's.
 */
export function partitionOf(partition: WebViewPartition, machine: string | undefined): string {
  return !machine || machine === HERE ? PARTITIONS[partition] : `${PARTITIONS[partition]}:${encodeURIComponent(machine)}`
}
/** This computer's threads' machine id. */
const HERE = 'local'

/** The world the window's scripts run in, in a page (`BridgeWebView.run`): its own, apart from the page's (0) and Electron's (999). */
const APP_WORLD = 1001
/** A pane's page's preload: its dialogs are its pane's (preload/page.ts). */
const PAGE_PRELOAD = join(import.meta.dirname, '../preload/page.cjs')
/** How long after the user (or the pane) sends a page somewhere that a page asking to stay can have that done again. */
const INTENT_MS = 3_000
/** How long after the user says to leave a page that asked them to stay it may be left without asking again. */
const LEAVE_MS = 10_000
/** What the pane says when a page asks to stay as it's left: browsers word it so, the page's own words being ignored. */
const STAY_MESSAGE = 'This page asks you to stay. Changes you made may not be saved.'

/**
 * How long a page is left alone (loaded, scrolled, typed in) before it's said to have settled: a still taken then is of
 * what it shows, and the user has moved on.
 */
export const SETTLE_MS = 500

/** What a page may have without asking anyone: putting text on the clipboard (a page's Copy button). */
const GRANTED = new Set(['clipboard-sanitized-write'])

/** Where a page in a view of `partition` may go itself: the web; an artifact, its own files too. */
export function mayNavigate(partition: WebViewPartition, url: string): boolean {
  const scheme = url.slice(0, url.indexOf(':') + 1).toLowerCase()
  return scheme === 'http:' || scheme === 'https:' || scheme === 'about:' || (partition === 'artifact' && scheme === `${ARTIFACT_SCHEME}:`)
}

/** Opened in a pane of its own, when a page opens a window there (a link to a new window). */
export const opensInPane = (url: string) => /^https?:/i.test(url)

/** A file saved as `name` in `dir`: the name itself, unless that's taken, then `name (1)`, `name (2)`… as a browser does. */
export function savePath(dir: string, name: string, exists: (path: string) => boolean = existsSync): string {
  const { name: base, ext } = parse(name.replace(/[/\\]/g, '_') || 'download')
  for (let n = 0; ; n++) {
    const path = join(dir, n ? `${base} (${n})${ext}` : `${base}${ext}`)
    if (!exists(path)) return path
  }
}

/** A browser's own keys in a page: ⌘R reloads it, ⌘[ and ⌘] go back and forward (Ctrl elsewhere). */
export function browserKey(input: Pick<Input, 'type' | 'key' | 'meta' | 'control' | 'alt' | 'shift'>, mac: boolean): 'reload' | 'back' | 'forward' | undefined {
  if (input.type !== 'keyDown' || input.alt || input.shift || !(mac ? input.meta && !input.control : input.control && !input.meta)) return undefined
  return ({ r: 'reload', '[': 'back', ']': 'forward' } as const)[input.key.toLowerCase() as 'r' | '[' | ']']
}

/** A view as web pages' permissions know it: told what its page asks the user now. */
export type AskingView = { asking(ask: PermissionAsk | undefined): void }
/** A view as pages opening apps know it (outside-apps.ts): told what its page asks to open now, or that it wasn't let. */
export type OpeningView = { opening(ask: OpenAsk | undefined): void; refusedOpen(scheme: string, why: OpenRefusal): void }

/**
 * Where a view lives now:
 * - `detached`: in no window (newly created, or kept briefly after the agent let go before closing).
 * - `attic`: in the app's hidden attic window (driven by the agent where no user window has it).
 * - `window`: attached to a user window under handle `id`, either `unplaced` (pane not drawing it),
 *   `hidden` (placed off-screen for stills), or `shown` (visible in its pane).
 */
type Placement = 'unplaced' | 'hidden' | 'shown'
type Host =
  | { kind: 'detached' }
  | { kind: 'attic' }
  | { kind: 'window'; window: AppWindow; id: string; placement: Placement }

const hostWindow = (entry: Held) => entry.host.kind === 'window' ? entry.host.window : undefined
const isPlaced = (entry: Held) => entry.host.kind === 'window' && entry.host.placement !== 'unplaced'
const isShown = (entry: Held) => entry.host.kind === 'window' && entry.host.placement === 'shown'

type Held = AskingView & OpeningView & {
  /** Where the view is hosted and how its pane places it. */
  host: Host
  partition: WebViewPartition; view: WebContentsView; error?: WebViewState['error']; ask?: PermissionAsk; open?: OpenAsk; stillFailed?: boolean
  /** A page of this computer's threads (not another machine's): only those open apps here. */
  here: boolean
  /** Its pane, by `paneKey`: it's the app's one page for that pane (`byPane`). */
  key?: string
  /** Its size where it was last placed, in the window's pixels: drawn at that where no pane draws it. */
  size?: { width: number; height: number }
  /** Drawn for the agent where no pane draws it (pages.ts's `unseen`). */
  driven?: boolean
  /** Its closing, in no window once the agent let go of it, unless a window or the agent takes it again first. */
  closing?: ReturnType<typeof setTimeout>
  /** Who's using it, as last told: told again to a window it goes to. */
  driving?: Extract<WebViewEvent, { type: 'driving' }>
  /** How its window has the controls over it while the agent drives it (`WebViewRect.controls`), and they, while it does (`failed`: they can't be drawn). */
  look?: DrivingControlsLook | undefined
  controls?: DrivingControls | 'failed' | undefined
  /** How far the load under way has come (`WebViewState.progress`). */
  progress?: number
  /** The device emulation it's under (a page at a set size, `WebViewRect.layout`); none when it isn't. */
  emulated?: Electron.Parameters
  /** Settled as the last screenshot asked for of it ends: the next waits for that (`screenshot`). */
  shot: Promise<unknown>
  /** Until it's said to have settled, after it last changed. */
  settling?: ReturnType<typeof setTimeout>
  /** Its pane's page, as the agent may drive it (pages.ts); none for a view that isn't a pane's page. */
  page?: PageHandle
  /** Its dialogs, drawn by its pane (page-dialogs.ts). */
  dialogs: PageDialogs
  /** What the user (or the pane) last sent it to do, to do again once a page that asked to stay is left after all. */
  intent?: { at: number; redo(): void }
  /** Until when it may be left without asking: the user said to leave. */
  leaving?: number
  /**
   * Who had the window's keyboard focus as a cross-document navigation began in this unfocused view: Electron 45's
   * WebContentsView takes native focus on commit (firing `focus` twice before `did-navigate`), so it's given back here
   * instead of pulling the pane's focus away from what the user is typing in.
   */
  restoreFocus?: WebContents
  /** The page has the keyboard, as its window's page last had it: given it (Return, a click into it), until the pane's focus moves on. */
  inPage?: boolean
  keyboard?: boolean
  releaseOnShiftEscape?: boolean
}

/** Shared sandboxed WebPreferences for a hosted page or capture view (dialogs drawn by its pane, no Node). */
const viewPreferences = (partition: string): Electron.WebPreferences => ({
  partition, sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true,
  // Its dialogs its pane's, in every frame (no Node in any: the name's older than sandboxing). One made before
  // the preload ran (a fresh blank frame's own) would reach Electron's native sheet, over the window and never
  // closed by an answer from elsewhere: answered no at once instead. Asking to stay (`will-prevent-unload`) isn't
  // a dialog of these, and still comes.
  preload: PAGE_PRELOAD, nodeIntegrationInSubFrames: true, disableDialogs: true,
})

/**
 * Where the pages the agent uses go while no window of the user's has them: a window of the app's own, never shown.
 * A page in no window at all draws once and then never again, so its screenshots would hang (seen on Electron 45);
 * in a window, even one never shown, it draws on (on Linux, only as `drawing` has it). Made as the first comes,
 * closed with the last.
 */
function createAttic() {
  let window: BaseWindow | undefined
  const members = new Set<WebContentsView>()
  return {
    add(view: WebContentsView) {
      if (members.has(view)) return
      window ??= new BaseWindow({ show: false, width: UNSEEN_SIZE.width, height: UNSEEN_SIZE.height, skipTaskbar: true, focusable: false })
      window.contentView.addChildView(view)
      members.add(view)
    },
    remove(view: WebContentsView) {
      if (!members.delete(view)) return
      if (window && !window.isDestroyed()) window.contentView.removeChildView(view)
      if (window && (window.isDestroyed() || !window.contentView.children.length)) {
        if (!window.isDestroyed()) window.destroy()
        window = undefined
      }
    },
  }
}

/** A window's handle on a pane's page that another window has: where its pane would draw it, to take it there. */
type Stub = { window: AppWindow; id: string; key: string; rect?: WebViewRect | null; shown?: boolean }

/** A pane, as the app keeps its one page. */
const paneKey = ({ machine, thread, pane }: WebViewPane) => JSON.stringify([machine, thread, pane])
/** A window's handle, by its window and id. */
const stubKey = (window: AppWindow, id: string) => `${window.contents.id}\n${id}`

/** How long a page in no window is kept once the agent let go of it: for its next run, or a window to show it. */
const UNSEEN_KEPT_MS = 10 * 60_000
/** The size of a page the agent uses where no pane has ever drawn it. */
const UNSEEN_SIZE = { width: 1280, height: 800 }
/** How long a page opened for the agent in no window has to load before it's used as it is. */
const OPEN_LOAD_MS = 10_000

/** How often a page is drawn anew while a screenshot of it isn't answered (`drawing`). */
const REDRAW_MS = 100

/** A load's milestones, as its progress: started, its response in (the page committed), its document parsed. */
export const PROGRESS = { started: 0.1, committed: 0.4, parsed: 0.7 } as const

export type WebViewsOptions = {
  /** The open window whose page this is. */
  windowOf(contents: WebContents): AppWindow | undefined
  linkOf(machine: string): MachineLink | undefined
  /** What web pages may use, as the user said. */
  sites: SitePermissionsHandle<AskingView>
  /** Pages opening links in apps, as the user said (outside-apps.ts). */
  apps: OutsideAppsHandle<OpeningView>
  /** The pages the agent may drive: each pane's page is one, and their DevTools attachment is shared through it. */
  pages: Pages
  /**
   * What a page here at `url` is on `machine` (forwards.ts's `back`): none for this computer itself, which isn't that
   * machine's. Another machine's pages reach none of it: not this computer's loopback (but its forwards), names or
   * addresses, nor a name resolving to them.
   */
  back(machine: string, url: string): string | undefined
}

/** Answer the windows' web views (shared/bridge.ts's `webView`; the preload is the other half). Once the app is ready. */
export function serveWebViews({ windowOf, linkOf, sites, apps, pages, back }: WebViewsOptions) {
  /** Every view open, by its page's id. */
  const held = new Map<number, Held>()
  /** Each pane's page, by `paneKey`: one for the app, in one window at a time, or in none. */
  const byPane = new Map<string, Held>()
  /** The handles windows have on a pane's page another window has (`elsewhere`), by `stubKey`. */
  const stubs = new Map<string, Stub>()
  /** The hidden window holding views driven where no user window has them. */
  const attic = createAttic()
  const drivingControls = serveDrivingControls()
  /** The files the views saved: the only ones a window may show in the Finder this way. */
  const saved = new Set<string>()

  const tellAt = (window: AppWindow, id: string, event: WebViewEvent) => {
    if (!window.contents.isDestroyed()) window.contents.send(CHANNEL.viewEvent, { id, event })
  }
  /** Tell the window `view` is in of `event`; where it is and who uses it, the windows with a handle on it too. */
  const tell = (view: Held, event: WebViewEvent) => {
    if (event.type === 'driving') view.driving = event
    if (view.host.kind === 'window') tellAt(view.host.window, view.host.id, event)
    if (view.key && (event.type === 'state' || event.type === 'driving' || event.type === 'access')) for (const stub of stubs.values()) if (stub.key === view.key) tellAt(stub.window, stub.id, event)
    if (event.type === 'driving') control(view)
  }
  /** The controls over `entry` as it is now: there while the agent drives it where a pane places it, seen while it is. */
  function control(entry: Held) {
    const window = hostWindow(entry)
    if (!window || window.browser.isDestroyed() || !isPlaced(entry) || !entry.look || entry.driving?.driving?.by !== 'agent') {
      if (entry.controls !== 'failed') entry.controls?.close()
      entry.controls = undefined
      return
    }
    if (entry.controls === 'failed') return
    entry.controls ??= drivingControls({
      press: (pressed) => pressed === 'take' ? entry.page?.take() : tell(entry, { type: 'stopAgent' }),
      // Pressed, they take the keyboard natively: back where it was, once they've taken it (asked for meanwhile, it's lost).
      refocus: () => setImmediate(() => {
        const to = entry.inPage ? entry.view.webContents : hostWindow(entry)?.contents
        if (to && !to.isDestroyed()) to.focus()
      }),
      failed() {
        entry.controls = 'failed'
        tell(entry, { type: 'controlsFailed' })
      },
    })
    entry.controls.place({ content: window.browser.contentView, page: entry.view.getBounds(), zoom: window.contents.getZoomFactor(), look: entry.look, shown: isShown(entry) })
  }
  // A guest can remain the window's first responder while another window is frontmost.
  // Report ownership separately from 'focus', which also moves the app's pane selection.
  function keyboard(entry: Held, focused = entry.view.webContents.isFocused()) {
    const active = Boolean(focused && isShown(entry) && hostWindow(entry)?.browser.isFocused())
    if (active === Boolean(entry.keyboard)) return
    entry.keyboard = active
    tell(entry, { type: 'keyboard', active, canRelease: Boolean(entry.releaseOnShiftEscape) })
  }
  app.on('browser-window-blur', (_, browser) => {
    for (const entry of held.values()) if (hostWindow(entry)?.browser === browser) keyboard(entry, false)
  })
  app.on('browser-window-focus', (_, browser) => {
    for (const entry of held.values()) if (hostWindow(entry)?.browser === browser) keyboard(entry)
  })
  const stateOf = (view: Held): WebViewState => {
    const contents = view.view.webContents
    return {
      url: contents.getURL(), title: contents.getTitle(), loading: contents.isLoading(),
      ...(contents.isLoading() && view.progress !== undefined ? { progress: view.progress } : {}),
      canGoBack: contents.navigationHistory.canGoBack(), canGoForward: contents.navigationHistory.canGoForward(),
      ...(view.error ? { error: view.error } : {}),
      ...(view.ask ? { ask: view.ask } : {}),
      ...(view.open ? { open: view.open } : {}),
      ...(view.dialogs.first() ? { dialog: view.dialogs.first()!.dialog } : {}),
    }
  }

  /** How `view` is now, for a window that comes to have it or a handle on it: where it is, who uses it, whether the agent may. */
  const nowOf = (view: Held): WebViewEvent[] => [
    { type: 'state', state: stateOf(view) },
    ...(view.driving ? [view.driving] : []),
    ...(view.page ? [{ type: 'access' as const, access: view.page.access() }] : []),
  ]

  // A page's dialog (preload/page.ts): the page waits on the answer, drawn by its pane. Not a pane's page's: no.
  ipcMain.on(PAGE_DIALOG, (event: IpcMainEvent, asked: { type?: unknown; message?: unknown; value?: unknown } | undefined) => {
    const entry = held.get(event.sender.id)
    const type = asked?.type
    if (!entry || (type !== 'alert' && type !== 'confirm' && type !== 'prompt')) { event.returnValue = { accept: false }; return }
    // A blank frame (`about:blank`, `srcdoc`) by the origin it runs as: inside another site's frame, it's that site's.
    const url = event.senderFrame ? frameAddress(event.senderFrame) : event.sender.getURL()
    entry.dialogs.open({ type, message: String(asked?.message ?? ''), ...(type === 'prompt' ? { value: String(asked?.value ?? '') } : {}), origin: originOf(url) ?? url }, url, (answer) => {
      // The page that asked gone (crashed, closed) has nobody to hear it: said, as it shouldn't happen otherwise.
      try { event.returnValue = answer } catch (error) { console.error('Answering a page\'s dialog:', error) }
    })
  })

  /** The sessions set up, by partition name: this computer's at once, each other machine's as its first page opens. */
  const ready = new Set<string>()
  /** The session of `machine`'s pages of a kind, set up the first time. */
  function sessionOf(partition: WebViewPartition, machine: string | undefined): string {
    const name = partitionOf(partition, machine)
    if (ready.has(name)) return name
    ready.add(name)
    const ses = session.fromPartition(name)
    setUpSession(ses, partition)
    if (partition === 'artifact') serveArtifacts(ses, linkOf)
    if (machine && machine !== HERE) keepOffHere(ses, machine)
    return name
  }
  for (const partition of Object.keys(PARTITIONS) as WebViewPartition[]) sessionOf(partition, HERE)

  /**
   * Another machine's pages reach nothing of this computer's (`back`): a request there (the page's script fetching
   * another port here, a link, a redirect, a name resolving here) is cancelled, as the agent's own use of it is refused
   * (pages.ts). Its own `localhost`, forwarded here, is its own. Said once per address it tried.
   */
  function keepOffHere(ses: Session, machine: string) {
    const said = new Set<string>()
    const refuse = (url: string, callback: (response: Electron.CallbackResponse) => void) => {
      const origin = URL.parse(url)?.origin ?? url
      if (!said.has(origin)) {
        said.add(origin)
        console.error(`A page of ${machine}'s thread tried to reach this computer at ${origin}: refused (it isn't ${machine}'s).`)
      }
      callback({ cancel: true })
    }
    ses.webRequest.onBeforeRequest((details, callback) => {
      reachesHere(machine, details.url, back).then((here) => here ? refuse(details.url, callback) : callback({}), (error: unknown) => {
        console.error(`Judging ${details.url} for ${machine}'s page:`, error)
        refuse(details.url, callback)
      })
    })
  }

  /**
   * Whether the system lets the app use what the user allowed a site: the camera and microphone need macOS's say too,
   * asked for the first time one is used. Refused, the pane says so.
   */
  async function systemAllows(view: Held, kinds: SitePermission[]): Promise<boolean> {
    if (process.platform !== 'darwin') return true
    for (const kind of kinds) {
      if (kind !== 'camera' && kind !== 'microphone') continue
      let allowed = false
      try {
        const status = systemPreferences.getMediaAccessStatus(kind)
        allowed = status === 'granted' || (status === 'not-determined' && await systemPreferences.askForMediaAccess(kind))
      } catch (error) { console.error(`Asking macOS for the ${kind}:`, error) }
      if (!allowed) {
        tell(view, { type: 'blocked', permission: kind })
        return false
      }
    }
    return true
  }

  /**
   * The page in `view` (a frame of it at `from`) sends the user to `to`, outside the pane: asked about in its pane
   * (outside-apps.ts), unless the agent has the page (it's told).
   */
  function openOutsideApp(view: Held, to: string, from: string | undefined) {
    if (view.page?.mayOpen(to) ?? true) apps.request(view, to, originOf(from), view.here)
  }

  /**
   * A link to an app (Electron's `openExternal` permission, asked as a frame goes to a scheme it doesn't load):
   * refused to Electron, which would open it unasked, and asked about in the page's pane.
   */
  function openExternal(contents: WebContents, details: Electron.PermissionRequest | Electron.FilesystemPermissionRequest | Electron.MediaAccessPermissionRequest | Electron.OpenExternalPermissionRequest) {
    const view = held.get(contents.id)
    const to = 'externalURL' in details ? details.externalURL : undefined
    if (!view || !to) return console.error(`A page asked to open ${to ?? 'a link'} outside the app, with no pane to ask in: refused`)
    openOutsideApp(view, to, details.requestingUrl)
  }

  function setUpSession(ses: Session, partition: WebViewPartition) {
    ses.setDevicePermissionHandler(() => false)
    if (partition === 'browser') {
      // What the user is asked for (site-permissions.ts), asked in the page's pane; anything else is refused, and said.
      ses.setPermissionRequestHandler((contents, permission, callback, details) => {
        if (GRANTED.has(permission)) return callback(true)
        if (permission === 'openExternal') {
          callback(false)
          return openExternal(contents, details)
        }
        const view = held.get(contents.id)
        const origin = originOf(('securityOrigin' in details && details.securityOrigin) || details.requestingUrl)
        const kinds = asked(permission, 'mediaTypes' in details ? details.mediaTypes : undefined)
        if (!view || !origin || !kinds?.length) {
          callback(false)
          if (view) tell(view, { type: 'denied', permission })
          return
        }
        sites.request(view, origin, kinds, (granted) => {
          if (!granted) return callback(false)
          void systemAllows(view, kinds).then(callback)
        })
      })
      ses.setPermissionCheckHandler((contents, permission, requestingOrigin, details) => {
        if (GRANTED.has(permission)) return true
        const origin = originOf(requestingOrigin || details.requestingUrl)
        const kinds = asked(permission, details.mediaType ? [details.mediaType] : undefined)
        if (!origin || !kinds?.length) return false
        const view = contents ? held.get(contents.id) : undefined
        // The local network, checked by a page in a view: asked for, and the page loaded again once it's allowed.
        return sites.check(origin, kinds, view && checkAsks(permission) ? { view, allowed: () => reload(view) } : undefined)
      })
    } else {
      ses.setPermissionRequestHandler((contents, permission, callback, details) => {
        if (permission === 'openExternal') {
          callback(false)
          return openExternal(contents, details)
        }
        const granted = GRANTED.has(permission)
        callback(granted)
        const view = held.get(contents.id)
        if (!granted && view) tell(view, { type: 'denied', permission })
      })
      ses.setPermissionCheckHandler((_contents, permission) => GRANTED.has(permission))
    }
    ses.on('will-download', (_event, item, contents) => {
      // A page opened for a still (`capture`) saves nothing: it's nobody's to save from.
      if (contents && capturing.has(contents.id)) {
        console.error(`A page being captured tried to download ${item.getURL()}: cancelled.`)
        item.cancel()
        return
      }
      const view = contents && held.get(contents.id)
      const path = savePath(app.getPath('downloads'), item.getFilename())
      item.setSavePath(path)
      const name = parse(path).base
      saved.add(path)
      if (view) tell(view, { type: 'download', name, path, state: 'progressing' })
      item.once('done', (_e, state) => {
        if (state === 'completed' && process.platform === 'darwin') app.dock?.downloadFinished(path)
        if (state !== 'completed') console.error(`${partition} download of ${item.getURL()}: ${state}`)
        if (view) tell(view, { type: 'download', name, path, state })
      })
    })
  }

  /**
   * A page at `url`, in no window yet (`give` puts it in one); a pane's (`pane`) is the app's one page for that pane,
   * the agent's to drive.
   */
  function create(url: string, partition: WebViewPartition, pane: WebViewPane | undefined, machine = pane?.machine): Held {
    if (!PARTITIONS[partition] || !mayNavigate(partition, url)) throw new Error(`No web view for ${url}`)
    const view = new WebContentsView({ webPreferences: viewPreferences(sessionOf(partition, machine)) })
    const contents = view.webContents
    const entry: Held = {
      host: { kind: 'detached' },
      partition, view, here: !machine || machine === HERE, shot: Promise.resolve(),
      asking(ask) {
        entry.ask = ask
        changed()
      },
      opening(ask) {
        entry.open = ask
        changed()
      },
      refusedOpen: (scheme, why) => tell(entry, { type: 'refusedOpen', scheme, why }),
      dialogs: createPageDialogs({
        changed() {
          changed()
          entry.page?.dialogChanged()
        },
      }),
    }
    const changed = () => tell(entry, { type: 'state', state: stateOf(entry) })
    view.setVisible(false)
    view.setBackgroundColor('#ffffff')
    held.set(contents.id, entry)
    if (pane) {
      entry.key = paneKey(pane)
      byPane.set(entry.key, entry)
      entry.page = pages.add({
        contents, pane,
        placed: () => isPlaced(entry) && !hostWindow(entry)!.browser.isDestroyed(),
        shown: () => isShown(entry) && !hostWindow(entry)!.browser.isDestroyed(),
        windowed: () => Boolean(hostWindow(entry) && !hostWindow(entry)!.browser.isDestroyed()),
        unseen(on) {
          entry.driven = on
          clearTimeout(entry.closing)
          entry.closing = undefined
          draw(entry)
          // Let go of in no window: kept a while, for the agent's next run or a window to show it, then closed.
          if (!on && entry.host.kind !== 'window') entry.closing = setTimeout(() => destroy(entry), UNSEEN_KEPT_MS)
        },
        screenshot: (params) => screenshot(entry, params),
        artifact: (at) => at.toLowerCase().startsWith(`${ARTIFACT_SCHEME}:`), tell: (event) => tell(entry, event),
        access: (access) => tell(entry, { type: 'access', access }),
        dialog: () => entry.dialogs.first(),
        answerDialog: (dialog, answer) => entry.dialogs.answer(dialog, answer),
      })
    }

    wireViewEvents(entry, changed)
    load(entry, url)
    return entry
  }

  /** Wire navigation guards, keyboard/focus handoff, load progress, and unload dialogs for a new view. */
  function wireViewEvents(entry: Held, changed: () => void) {
    const { partition } = entry
    const contents = entry.view.webContents

    // Inspect Element always: what's previewed is most often what's being made.
    attachContextMenu(contents, { dev: true, window: () => hostWindow(entry)?.browser })
    // A new window (a link to another tab, window.open) is its pane's to open; an artifact's own file, in its place; a
    // link to an app, asked about. Not while the agent has the page: it's the agent's click, and a page opened for the
    // user loads unasked (it's told).
    contents.setWindowOpenHandler(({ url: to }) => {
      if (partition === 'artifact' && to.startsWith(`${ARTIFACT_SCHEME}:`)) void contents.loadURL(to)
      else if (!opensInPane(to)) openOutsideApp(entry, to, contents.getURL())
      else if (entry.page?.mayOpen(to) ?? true) {
        if (hostWindow(entry)) tell(entry, { type: 'openWindow', url: to })
        else console.error(`A page in no window tried to open ${to} in a new one: not opened`)
      }
      return { action: 'deny' }
    })
    // Where the page goes itself (a link, a script, a redirect): the web; while the agent has it, only local pages. A
    // link to an app, asked about.
    contents.on('will-navigate', (event, to) => {
      if (mayNavigate(partition, to)) {
        if (!(entry.page?.mayGo(to) ?? true)) event.preventDefault()
        return
      }
      event.preventDefault()
      openOutsideApp(entry, to, contents.getURL())
    })
    contents.on('will-redirect', (event) => {
      if (!event.isMainFrame) return
      if (!mayNavigate(partition, event.url) || !(entry.page?.mayGo(event.url) ?? true)) event.preventDefault()
    })
    // The window's shortcuts first (⌘W closes the pane, from inside it too), then a browser's own.
    contents.on('before-input-event', (event, input) => {
      const window = hostWindow(entry)
      if (window?.takeKey(input)) return event.preventDefault()
      if (entry.releaseOnShiftEscape && window && isShown(entry) && input.type === 'keyDown' && input.key === 'Escape'
        && input.shift && !input.meta && !input.control && !input.alt && !input.isComposing) {
        event.preventDefault()
        entry.inPage = false
        // A sibling already navigating must undo Electron's focus steal back to the window, not this page.
        for (const sibling of held.values()) {
          if (hostWindow(sibling) === window && sibling.restoreFocus === contents) sibling.restoreFocus = window.contents
        }
        window.contents.focus()
        tell(entry, { type: 'release' })
        return
      }
      const key = browserKey(input, process.platform === 'darwin')
      // A key the user pressed in the page, a browser's own too (the agent's typing never comes this way): theirs from
      // then, if it's driven.
      if (input.type === 'keyDown') entry.page?.input('key')
      if (!key) return
      event.preventDefault()
      if (key === 'reload') reload(entry)
      else go(entry, key === 'back' ? -1 : 1)
    })
    /** It may look different: once it's been left alone a moment, its page is told (for a still of it). */
    const touched = () => {
      clearTimeout(entry.settling)
      entry.settling = setTimeout(() => tell(entry, { type: 'settled' }), SETTLE_MS)
    }
    // What changes it: loading, going elsewhere in it, the user's input (not the pointer passing over it: hovering
    // alone would take a still each time it stops).
    for (const name of ['did-stop-loading', 'did-navigate-in-page'] as const) contents.on(name as 'did-stop-loading', touched)
    contents.on('input-event', (_event, input) => { if (input.type !== 'mouseMove' && input.type !== 'mouseEnter' && input.type !== 'mouseLeave') touched() })
    /** The load under way reached `progress` (a milestone of it: PROGRESS). */
    const reached = (progress: number) => {
      if (contents.isLoading()) entry.progress = Math.max(entry.progress ?? 0, progress)
      changed()
    }
    contents.on('did-start-navigation', (details) => {
      if (!details.isMainFrame || details.isSameDocument) return
      // The page going where the agent may not take it, while it has the page, by a way `will-navigate` doesn't hear
      // (its script moving through its history): stopped, and the agent told. Only the page's own (a frame began it):
      // the pane's loads are the user's, and the agent's own are checked as it asks for them.
      if (details.initiator && !(entry.page?.mayGo(details.url) ?? true)) {
        contents.stop()
        return
      }
      // Remember who holds focus in the window before this unfocused view commits and Electron steals native focus.
      // Keep the first holder across redirects until the navigation ends or the user explicitly focuses this view.
      const window = hostWindow(entry)
      if (window && !contents.isFocused() && !entry.restoreFocus) {
        const others = [...held.values()].filter((v) => v !== entry && hostWindow(v) === window && !v.view.webContents.isDestroyed())
        const holder = window.contents.isFocused()
          ? window.contents
          : others.find((v) => v.view.webContents.isFocused())?.view.webContents
            // None of the window's contents focused (it's hidden or minimised): whoever its page last gave the keyboard.
            ?? (entry.inPage ? undefined : others.find((v) => v.inPage)?.view.webContents ?? window.contents)
        if (holder) entry.restoreFocus = holder
      }
      // The page goes: what it asked goes unanswered (no).
      entry.dialogs.clear()
      entry.error = undefined
      // A new load, in place of any under way.
      entry.progress = PROGRESS.started
      // What the page leaving asked for goes with it, unanswered (not for its going to an app, which is what it asks).
      sites.drop(entry, false)
      if (mayNavigate(partition, details.url)) apps.drop(entry)
      changed()
    })
    contents.on('did-start-loading', () => reached(PROGRESS.started))
    contents.on('did-navigate', () => {
      entry.restoreFocus = undefined
      reached(PROGRESS.committed)
      // A new document isn't under the last one's emulation: it's put under it again.
      if (entry.emulated) contents.enableDeviceEmulation(entry.emulated)
    })
    contents.on('dom-ready', () => reached(PROGRESS.parsed))
    contents.on('did-stop-loading', () => {
      entry.restoreFocus = undefined
      entry.progress = undefined
      changed()
    })
    for (const name of ['did-navigate-in-page', 'page-title-updated'] as const) contents.on(name as 'did-navigate-in-page', changed)
    contents.on('did-fail-load', (_event, code, description, failed, isMainFrame) => {
      // -3: aborted, by another load taking its place (a click before the last one finished), not failed.
      if (!isMainFrame || code === -3) return
      entry.restoreFocus = undefined
      entry.error = { code, description, url: failed }
      changed()
    })
    // The page asks to stay as it's left (`beforeunload`). Left at once when the agent takes it elsewhere, or the user
    // just said to; else it stays (Electron's way), and its pane asks the user whether to leave after all: if so, what
    // they did is done again (one of the pane's: going somewhere, back, reloading), or, for the page's own (a link),
    // done again by them without asking.
    contents.on('will-prevent-unload', (event) => {
      if (entry.page?.mayLeave() || (entry.leaving ?? 0) > Date.now()) {
        entry.leaving = undefined
        return event.preventDefault()
      }
      if (entry.dialogs.has('beforeunload')) return
      const intent = entry.intent && Date.now() - entry.intent.at < INTENT_MS ? entry.intent : undefined
      const url = contents.getURL()
      entry.dialogs.open({ type: 'beforeunload', message: STAY_MESSAGE, origin: originOf(url) ?? url }, url, (answer: PageDialogAnswer) => {
        if (!answer.accept) return
        entry.leaving = Date.now() + LEAVE_MS
        intent?.redo()
      })
    })
    contents.on('render-process-gone', (_event, details) => {
      entry.restoreFocus = undefined
      entry.dialogs.clear()
      console.error(`Web view ${contents.getURL()} gone: ${details.reason}`)
      entry.error = { code: details.exitCode, description: `The page ${details.reason === 'oom' ? 'ran out of memory' : 'crashed'}`, url: contents.getURL() }
      changed()
    })
    contents.on('focus', () => {
      if (entry.restoreFocus) {
        const window = hostWindow(entry)
        if (!entry.restoreFocus.isDestroyed() && window && !window.browser.isDestroyed()) entry.restoreFocus.focus()
        return
      }
      entry.inPage = true
      tell(entry, { type: 'focus' })
      keyboard(entry, true)
    })
    contents.on('blur', () => keyboard(entry, false))
    // A click in the page takes it from the agent driving it (pages.ts tells the agent's own clicks apart).
    contents.on('before-mouse-event', (_event, mouse) => {
      if (mouse.type === 'mouseDown') {
        entry.restoreFocus = undefined
        entry.page?.input('mouse', { x: mouse.x, y: mouse.y })
      }
    })
  }

  /** Close `entry` for good: its session ends, its window lets go of it, and any other window's handle on it. */
  function destroy(entry: Held) {
    const contents = entry.view.webContents
    entry.restoreFocus = undefined
    clearTimeout(entry.settling)
    clearTimeout(entry.closing)
    entry.dialogs.clear()
    entry.page?.close()
    if (entry.host.kind === 'window') {
      entry.host.window.views.delete(entry.host.id)
      if (!entry.host.window.browser.isDestroyed()) entry.host.window.browser.contentView.removeChildView(entry.view)
    }
    attic.remove(entry.view)
    entry.host = { kind: 'detached' }
    control(entry)
    held.delete(contents.id)
    if (entry.key && byPane.get(entry.key) === entry) byPane.delete(entry.key)
    for (const [at, stub] of stubs) {
      if (stub.key !== entry.key) continue
      stubs.delete(at)
      stub.window.views.delete(stub.id)
    }
    sites.drop(entry, true)
    apps.drop(entry, true)
    if (!contents.isDestroyed()) contents.close()
  }

  /**
   * Put `entry` in `window`, as its handle `id` there, out of any it was in: a window that had it keeps a handle on it
   * (a stub, told it's `elsewhere`) for as long as it holds it, to show it there again. Told where it is, and who's
   * using it.
   */
  function give(entry: Held, window: AppWindow, id: string) {
    keyboard(entry, false)
    const prev = entry.host.kind === 'window' ? entry.host : undefined
    entry.restoreFocus = undefined
    entry.inPage = false
    clearTimeout(entry.closing)
    entry.closing = undefined
    stubs.delete(stubKey(window, id))
    if (prev) {
      if (!prev.window.browser.isDestroyed()) prev.window.browser.contentView.removeChildView(entry.view)
      if (prev.window.views.has(prev.id)) {
        stubs.set(stubKey(prev.window, prev.id), { window: prev.window, id: prev.id, key: entry.key! })
        prev.window.views.set(prev.id, { close: () => letGoOf(prev.window, prev.id) })
        tellAt(prev.window, prev.id, { type: 'elsewhere', elsewhere: true })
      }
    }
    attic.remove(entry.view)
    entry.host = { kind: 'window', window, id, placement: 'unplaced' }
    control(entry)
    window.browser.contentView.addChildView(entry.view)
    window.views.set(id, { close: () => letGoOf(window, id) })
    draw(entry)
    tell(entry, { type: 'elsewhere', elsewhere: false })
    for (const event of nowOf(entry)) tellAt(window, id, event)
    entry.page?.placedChanged()
  }

  /**
   * A window lets go of its handle `id` (its pane closed, its page reloaded, the window closed): a stub just goes; a
   * page goes to another window holding it, else, while the agent uses it, on in no window, else it closes.
   */
  function letGoOf(window: AppWindow, id: string) {
    window.views.delete(id)
    if (stubs.delete(stubKey(window, id))) return
    const entry = [...held.values()].find((v) => v.host.kind === 'window' && v.host.window === window && v.host.id === id)
    if (!entry) return
    const other = [...stubs.values()].find((stub) => stub.key === entry.key)
    if (other) {
      give(entry, other.window, other.id)
      if (other.rect) placeAt(entry, other.rect, Boolean(other.shown))
      return
    }
    if (entry.page?.inUse()) {
      if (!window.browser.isDestroyed()) window.browser.contentView.removeChildView(entry.view)
      entry.restoreFocus = undefined
      entry.host = { kind: 'detached' }
      control(entry)
      entry.page.placedChanged()
      draw(entry)
      return
    }
    destroy(entry)
  }

  /**
   * Where `entry` is drawn while its pane doesn't place it: driven by the agent (`driven`), out of the window's sight at
   * its last size (in a window), or in the attic, kept awake (in none of the user's), so it answers input and draws for
   * screenshots; else hidden.
   */
  function draw(entry: Held) {
    const native = entry.view
    if (native.webContents.isDestroyed()) return
    // A page nobody draws is hidden to itself, and never answers input: awake while the agent drives it.
    native.webContents.setBackgroundThrottling(!entry.driven)
    if (isPlaced(entry)) return
    const { width, height } = entry.size ?? UNSEEN_SIZE
    if (!entry.driven) {
      native.setVisible(false)
      if (entry.host.kind === 'attic') {
        attic.remove(native)
        entry.host = { kind: 'detached' }
      }
      return
    }
    if (entry.host.kind !== 'window') {
      attic.add(native)
      entry.host = { kind: 'attic' }
    }
    native.setBounds(entry.host.kind === 'window' ? { x: 1 - width, y: 1 - height, width, height } : { x: 0, y: 0, width, height })
    native.setVisible(true)
  }

  /** The pages opened for a still (pages.ts's `capturer`), by their contents' ids. */
  const capturing = new Set<number>()
  /**
   * A page of no pane for a still (pages.ts's `capturer`): in `machine`'s threads' browser session, at `size`, awake in
   * the attic, its dialogs answered no (the preload, as no pane draws them), opening no windows, going nowhere `mayGo`
   * refuses, saving nothing. Closed by `close`.
   */
  pages.capturer((machine, { width, height }, mayGo) => {
    const view = new WebContentsView({ webPreferences: viewPreferences(sessionOf('browser', machine)) })
    const contents = view.webContents
    capturing.add(contents.id)
    contents.setAudioMuted(true)
    contents.setBackgroundThrottling(false)
    contents.setWindowOpenHandler(() => ({ action: 'deny' }))
    const go = (to: string) => mayNavigate('browser', to) && mayGo(to)
    contents.on('will-navigate', (event, to) => { if (!go(to)) event.preventDefault() })
    contents.on('will-redirect', (event) => { if (event.isMainFrame && !go(event.url)) event.preventDefault() })
    view.setBackgroundColor('#ffffff')
    attic.add(view)
    view.setBounds({ x: 0, y: 0, width, height })
    view.setVisible(true)
    return {
      contents,
      close() {
        capturing.delete(contents.id)
        attic.remove(view)
        if (!contents.isDestroyed()) contents.close()
      },
    }
  })

  /** Open a pane's page in no window (pages.ts's `opener`), for the agent: settled once it has loaded, or failed to. */
  pages.opener(async (pane, url, partition) => {
    if (byPane.has(paneKey(pane))) return
    const entry = create(url, partition, pane)
    // Awake from the start; closed in a while unless the agent's session takes it (or a window does).
    entry.driven = true
    draw(entry)
    entry.closing = setTimeout(() => destroy(entry), UNSEEN_KEPT_MS)
    const contents = entry.view.webContents
    await new Promise<void>((resolve) => {
      const timer = setTimeout(done, OPEN_LOAD_MS)
      function done() {
        clearTimeout(timer)
        contents.off('did-stop-loading', done)
        contents.off('did-fail-load', failed)
        resolve()
      }
      function failed(_event: unknown, _code: number, _description: string, _url: string, isMainFrame: boolean) { if (isMainFrame) done() }
      contents.on('did-stop-loading', done)
      contents.on('did-fail-load', failed)
    })
  })

  function load(view: Held, url: string) {
    if (!mayNavigate(view.partition, url)) throw new Error(`Not a page to show: ${url}`)
    view.intent = { at: Date.now(), redo: () => load(view, url) }
    // A load that fails says so through did-fail-load, to the pane; this only repeats it.
    view.view.webContents.loadURL(url).catch(() => {})
  }
  const reload = (view: Held) => {
    if (view.error) return load(view, view.error.url)
    view.intent = { at: Date.now(), redo: () => reload(view) }
    view.view.webContents.reload()
  }
  const go = (view: Held, by: -1 | 1) => {
    view.intent = { at: Date.now(), redo: () => go(view, by) }
    const history = view.view.webContents.navigationHistory
    if (by < 0 ? history.canGoBack() : history.canGoForward()) by < 0 ? history.goBack() : history.goForward()
  }

  /** The view `id` of the window whose page this is. */
  const viewOf = (event: IpcMainEvent | IpcMainInvokeEvent, id: string) => {
    const window = windowOf(event.sender)
    return window && [...held.values()].find((v) => v.host.kind === 'window' && v.host.window === window && v.host.id === id)
  }
  /** The window's handle `id` on a pane's page another window has: a stub. */
  const stubOf = (event: IpcMainEvent | IpcMainInvokeEvent, id: string) => {
    const window = windowOf(event.sender)
    return window && stubs.get(stubKey(window, id))
  }

  /**
   * A window's pane asks for its page: the app's one for that pane, wherever it is. In no window (the agent's, unseen),
   * or in a window that doesn't draw it now, it comes here; another window drawing it keeps it, and this one has a
   * handle on it (a stub: `elsewhere`), which takes it once that one stops drawing it, or the user says Show here
   * (`claim`). A page without a pane (a pane's second drawing in a window) is its own.
   */
  function open(window: AppWindow, id: string, url: string, partition: WebViewPartition, pane: WebViewPane | undefined, machine: string | undefined) {
    if (window.views.has(id)) throw new Error(`No web view for ${url}`)
    let existing = pane && byPane.get(paneKey(pane))
    // Another kind of page now (a file's, where it was a web page): the old one goes.
    if (existing && existing.partition !== partition) {
      destroy(existing)
      existing = undefined
    }
    if (existing && hostWindow(existing) === window) existing = undefined
    if (existing && isPlaced(existing)) {
      stubs.set(stubKey(window, id), { window, id, key: existing.key! })
      window.views.set(id, { close: () => letGoOf(window, id) })
      tellAt(window, id, { type: 'elsewhere', elsewhere: true })
      for (const event of nowOf(existing)) tellAt(window, id, event)
      return
    }
    // A pane's page held by this window already (a second drawing of it here): a page of its own, not the pane's.
    give(existing ?? create(url, partition, pane && !byPane.has(paneKey(pane)) ? pane : undefined, pane?.machine ?? machine), window, id)
  }

  /**
   * Place `entry` at `rect` in its window, `shown` there or out of sight at that size (for a still of it); null: its
   * pane doesn't draw it.
   */
  function placeAt(entry: Held, rect: WebViewRect | null, shown: boolean) {
    if (entry.host.kind !== 'window') return
    const { window } = entry.host
    entry.releaseOnShiftEscape = rect?.releaseOnShiftEscape === true
    entry.look = controlsLook(rect?.controls)
    const native = entry.view
    const wasPlaced = entry.host.placement !== 'unplaced'
    if (!rect) {
      entry.host.placement = 'unplaced'
      entry.inPage = false
      if (!native.webContents.isDestroyed() && native.webContents.isFocused() && !window.browser.isDestroyed() && !window.contents.isDestroyed()) window.contents.focus()
      draw(entry)
    } else {
      // The page's CSS pixels, at its zoom, in the window's. Not shown, it's put off the window's top left corner at
      // its size, all but its last pixel, which the window's rounded corner hides: a page wholly off the window, or
      // hidden, isn't drawn, and a still of it would be of nothing, or of what it was.
      const zoom = window.contents.getZoomFactor()
      const width = Math.round(rect.width * zoom), height = Math.round(rect.height * zoom)
      native.setBounds(shown ? { x: Math.round(rect.x * zoom), y: Math.round(rect.y * zoom), width, height } : { x: 1 - width, y: 1 - height, width, height })
      // A view can't be cut by the page: rounded itself, as its box is.
      native.setBorderRadius(Math.round((rect.radius ?? 0) * zoom))
      emulate(entry, rect)
      native.setVisible(true)
      entry.host.placement = shown ? 'shown' : 'hidden'
      entry.size = { width, height }
    }
    control(entry)
    keyboard(entry)
    const nowPlaced = entry.host.placement !== 'unplaced'
    if (wasPlaced === nowPlaced) return
    entry.page?.placedChanged()
    // No longer drawn here: a window waiting to draw it (a stub placed) takes it.
    if (!nowPlaced) {
      const waiting = [...stubs.values()].find((stub) => stub.key === entry.key && stub.rect)
      if (waiting) {
        give(entry, waiting.window, waiting.id)
        placeAt(entry, waiting.rect!, Boolean(waiting.shown))
      }
    }
  }

  function handleStubOp(stub: Stub, id: string, op: string, args: unknown[]) {
    const entry = byPane.get(stub.key)
    // Where its pane would draw it: the page comes once the window that has it doesn't draw it.
    if (op === 'place') {
      stub.rect = args[0] as WebViewRect | null
      stub.shown = args[1] === true
      if (entry && stub.rect && !isPlaced(entry)) {
        give(entry, stub.window, stub.id)
        placeAt(entry, stub.rect, stub.shown)
      }
    } else if (op === 'claim' && entry) {
      // The user's Show here: the page comes here, from the window that drew it.
      give(entry, stub.window, stub.id)
      if (stub.rect) placeAt(entry, stub.rect, Boolean(stub.shown))
    } else if (op === 'drive' && entry) drive(entry, args[0])
    else if (op === 'close') stub.window.views.get(id)?.close()
  }

  /** The user's Take over and Hand back, from any window with their pane: the page is one, whichever window shows it. */
  function drive(entry: Held, op: unknown) {
    if (op === 'take') entry.page?.take()
    else if (op === 'handBack') entry.page?.handBack()
    else console.error(`Web view drive: no ${String(op)}`)
  }

  function handleViewOp(view: Held, window: AppWindow, id: string, op: string, args: unknown[]) {
    const contents = view.view.webContents
    switch (op) {
      case 'place': placeAt(view, args[0] as WebViewRect | null, args[1] === true); break
      // Shown here already.
      case 'claim': break
      case 'load': load(view, args[0] as string); break
      // The toolbar's: the user's hand on the page, which takes it from the agent.
      case 'go': view.page?.input('toolbar'); go(view, args[0] === -1 ? -1 : 1); break
      case 'reload':
        // The user's (the toolbar), or the pane's as its file changed (`revision`): only the user's takes the page.
        if (args[0] === 'user') view.page?.input('toolbar')
        reload(view)
        break
      case 'stop': view.page?.input('toolbar'); contents.stop(); break
      case 'focus':
        view.inPage = Boolean(args[0])
        if (args[0]) {
          view.restoreFocus = undefined
          contents.focus()
        } else if (contents.isFocused()) window.contents.focus()
        break
      case 'reveal': if (saved.has(args[0] as string)) shell.showItemInFolder(args[0] as string); break
      // The user's click in the pane's ask: only a window's page gets here, never an agent.
      case 'answer': sites.answer(view, args[0] === true); break
      // The user's click in the pane's bar asking to open a link in an app: theirs alone, as above.
      case 'answerOpen':
        if (args[0] === 'open' || args[0] === 'always' || args[0] === 'cancel') apps.answer(view, args[0] satisfies OpenAnswer)
        else console.error(`Web view answerOpen: no ${String(args[0])}`)
        break
      // The user's answer to the page's dialog, in its pane: their hand on the page, which takes it from the agent.
      case 'answerDialog': {
        const answer = args[1] as Partial<PageDialogAnswer> | undefined
        view.page?.input('toolbar')
        view.dialogs.answer(Number(args[0]), { accept: answer?.accept === true, ...(typeof answer?.value === 'string' ? { value: answer.value } : {}) })
        break
      }
      case 'drive': drive(view, args[0]); break
      case 'close': window.views.get(id)?.close(); break
      default: console.error(`Web view: no ${op}`)
    }
  }

  ipcMain.on(CHANNEL.viewOpen, (event, id: string, url: string, partition: WebViewPartition, pane: WebViewPane | null, machine: string | null) => {
    const window = windowOf(event.sender)
    if (!window) return
    const page = pane && typeof pane.machine === 'string' && typeof pane.thread === 'string' && typeof pane.pane === 'string' ? { machine: pane.machine, thread: pane.thread, pane: pane.pane } : undefined
    try { open(window, id, url, partition, page, typeof machine === 'string' ? machine : undefined) } catch (error) {
      console.error(error)
      event.sender.send(CHANNEL.viewEvent, { id, event: { type: 'state', state: { url, title: '', loading: false, canGoBack: false, canGoForward: false, error: { code: 0, description: (error as Error).message, url } } } })
    }
  })
  ipcMain.on(CHANNEL.view, (event, id: string, op: string, ...args: unknown[]) => {
    const stub = stubOf(event, id)
    if (stub) {
      try { handleStubOp(stub, id, op, args) } catch (error) { console.error(`Web view ${op}:`, error) }
      return
    }
    const view = viewOf(event, id)
    if (!view || view.host.kind !== 'window') return
    try { handleViewOp(view, view.host.window, id, op, args) } catch (error) { console.error(`Web view ${op}:`, error) }
  })
  /**
   * A page at a set size (`rect.layout`): laid out at that size, so it sees the width it was given, and drawn to fill its
   * bounds (smaller, scaled to fit its pane). Emulated by Chromium as DevTools' device mode does, for this view alone
   * (a zoom factor would be its origin's, in every view of it).
   */
  function emulate(view: Held, rect: WebViewRect) {
    const contents = view.view.webContents
    const bounds = view.view.getBounds()
    const size = rect.layout && { width: Math.round(rect.layout.width), height: Math.round(rect.layout.height) }
    const next = size && { screenPosition: 'desktop' as const, screenSize: size, viewPosition: { x: 0, y: 0 }, deviceScaleFactor: 0, viewSize: size, scale: bounds.width / size.width }
    if (JSON.stringify(next) === JSON.stringify(view.emulated)) return
    view.emulated = next
    if (next) contents.enableDeviceEmulation(next)
    else contents.disableDeviceEmulation()
  }
  /**
   * Have `contents`'s page drawn until what's returned is called, on Linux: a screenshot waits for the page's next frame
   * to be drawn, and X11 has nothing draw what isn't on the screen (the attic, a page put out of sight, a minimized
   * window), so one of a page at rest was never answered. Capturing its frames has the last one drawn, wherever it is, as
   * the capture starts: one that started before the screenshot's own frame came misses it, so it's started again.
   */
  function drawing(contents: WebContents): () => void {
    if (process.platform !== 'linux') return () => {}
    const draw = () => { if (!contents.isDestroyed()) contents.beginFrameSubscription(() => {}) }
    draw()
    const redraw = setInterval(draw, REDRAW_MS)
    return () => {
      clearInterval(redraw)
      if (!contents.isDestroyed()) contents.endFrameSubscription()
    }
  }
  /**
   * DevTools' screenshot of `view`'s page, once those asked for before it are done: Chromium puts back what it found as
   * one began, so of two at once the second would put back the first's size, for good. One whose attachment is let go of
   * as it waits its turn isn't taken on the next.
   */
  function screenshot(view: Held, params: Record<string, unknown>): Promise<unknown> {
    const { debugger: devTools } = view.view.webContents
    let letGo = false
    const detached = () => { letGo = true }
    devTools.once('detach', detached)
    const shot = view.shot.then(() => {
      devTools.off('detach', detached)
      if (letGo) throw new Error('The page was let go of before its screenshot')
      return takeScreenshot(view, params)
    })
    // The caller gets the failure through shot. Only the queue must recover so the next screenshot can run.
    view.shot = shot.catch(() => {})
    return shot
  }
  /**
   * Take it (`screenshot`), the page left at the app's size. For a clip, Chromium sizes the page to it, then puts back the
   * size it had as the screenshot began, unknown to its native view: a resize meanwhile is undone, a set size's emulation
   * is dropped, and a screenshot cut short puts nothing back: one whose attachment is let go of, or whose page goes
   * elsewhere or crashes meanwhile, which Chromium never answers.
   */
  async function takeScreenshot(view: Held, params: Record<string, unknown>): Promise<unknown> {
    const native = view.view, contents = native.webContents
    const before = native.getBounds()
    let resized = false
    const moved = () => {
      const { width, height } = native.getBounds()
      if (width !== before.width || height !== before.height) resized = true
    }
    let left = () => {}
    const gone = new Promise<never>((_, reject) => { left = () => reject(new Error('The page went before its screenshot was taken')) })
    native.on('bounds-changed', moved)
    contents.on('did-navigate', left)
    contents.on('render-process-gone', left)
    const drawn = drawing(contents)
    let answered = false
    try {
      const shot = await Promise.race([contents.debugger.sendCommand('Page.captureScreenshot', params), gone])
      answered = true
      return shot
    } finally {
      drawn()
      native.off('bounds-changed', moved)
      contents.off('did-navigate', left)
      contents.off('render-process-gone', left)
      if (!contents.isDestroyed() && (resized || !answered || view.emulated)) {
        // Still attached, the clip's size is still held to. Not waited for: a page that crashed doesn't answer.
        if (!answered && contents.debugger.isAttached()) {
          contents.debugger.sendCommand('Emulation.clearDeviceMetricsOverride').catch((error: unknown) => {
            if (!contents.isDestroyed() && contents.debugger.isAttached()) console.error('Putting back the size of a page after its screenshot:', error)
          })
        }
        if (view.emulated) contents.enableDeviceEmulation(view.emulated)
        // The view has the right bounds already, and passes on only a change of them.
        const bounds = native.getBounds()
        native.setBounds({ ...bounds, height: bounds.height + 1 })
        native.setBounds(bounds)
      }
    }
  }
  // A script of the window's in the page (a Browser pane's element picker): in a world of the app's own, so the page's
  // scripts neither see its globals nor change what it calls.
  ipcMain.handle(CHANNEL.viewRun, async (event, id: string, code: string) => {
    const view = viewOf(event, id)
    if (!view || view.view.webContents.isDestroyed()) throw new Error('The page is gone')
    return view.view.webContents.executeJavaScriptInIsolatedWorld(APP_WORLD, [{ code }], true)
  })
  // A part of the page as it's drawn now. Its CSS pixels are the view's, but for a page at a set size, drawn scaled.
  ipcMain.handle(CHANNEL.viewCapture, async (event, id: string, rect: { x: number; y: number; width: number; height: number }) => {
    const view = viewOf(event, id)
    if (!view || view.view.webContents.isDestroyed()) return null
    const contents = view.view.webContents
    const scale = view.emulated?.scale ?? 1
    const area = { x: Math.floor(rect.x * scale), y: Math.floor(rect.y * scale), width: Math.ceil(rect.width * scale), height: Math.ceil(rect.height * scale) }
    if (area.width < 1 || area.height < 1) return null
    try {
      const image = await contents.capturePage(area)
      if (!image.isEmpty()) return new Uint8Array(image.toPNG())
    } catch {
      // A window never on the screen (the app's own checks) has nothing drawn to capture: expected there, and the way
      // below says why if it fails too.
    }
    // Nothing drawn to capture: DevTools' screenshot of it, which draws the page anew. Through the page's one DevTools
    // attachment, which the agent may be holding (pages.ts).
    let holding = false
    try {
      pages.hold(contents)
      holding = true
      const { data } = await screenshot(view, { format: 'png', clip: { ...rect, scale: 1 } }) as { data: string }
      return new Uint8Array(Buffer.from(data, 'base64'))
    } catch (error) {
      console.error(`A part of ${contents.getURL()}, by DevTools' screenshot:`, error)
      return null
    } finally { if (holding) pages.release(contents) }
  })
  // A still of the whole page, to show in its place: a JPEG, as a PNG of a large pane with pictures in it takes a fifth
  // of a second to make.
  ipcMain.handle(CHANNEL.viewSnapshot, async (event, id: string) => {
    const stub = stubOf(event, id)
    // Another window's: a still of it there, for this one to show under Show here.
    const view = stub ? byPane.get(stub.key) : viewOf(event, id)
    if (stub && (!view || !isPlaced(view))) return null
    if (!view || view.view.webContents.isDestroyed()) return null
    try {
      const image = await view.view.webContents.capturePage()
      return image.isEmpty() ? null : new Uint8Array(image.toJPEG(90))
    } catch (error) {
      // A window that's never been on the screen (headless) has nothing to capture: the pane goes without a still.
      // Said once for each view, not with each try.
      if (!view.stillFailed) console.error(`A still of ${view.view.webContents.getURL()}:`, error)
      view.stillFailed = true
      return null
    }
  })
}
