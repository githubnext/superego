// The pages this app hosts for its daemons to drive: a Browser pane's page (a web view, web-views.ts), used by the agent
// through DevTools commands its daemon sends (`page.drive`, protocol/pages.ts), in the user's sight. The app holds the
// page, so the rules are kept here, whatever extension asks:
//
// - Which page: the one of the thread's pane on the machine asking, in a window, placed. Acting in it or taking it
//   somewhere also needs it in the user's sight (nothing of the window's over it, not scrolled partly away): asked to
//   be brought into view first (its pane brought forward and scrolled to, in the thread shown), refused if it isn't.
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
//   (`siteOf`) the user let the agent use, in that thread (`allow`) or always (Settings → Site permissions, `sites`);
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
// A page takes one DevTools attachment at a time (a second `attach` throws), so the one attachment is shared: the
// session's, and a still's (`hold` / `release`, for web-views.ts's screenshot fallback). DevTools itself coexists.
import type { WebContents } from 'electron'
import {
  AGENT_MARKS, attributesOf, grantableSite, clipboardKey, KEY_COMMANDS, localPage, PAGE_COMMANDS, PAGE_EVENTS, PAGE_SCRIPT_COMMANDS, PAGE_WORLD_PARAMS, RpcError, secretField, siteOf,
  type Json, type PageBlocked, type UploadRefusal, type PageDialogInfo, type PageDrive, type PageEvent, type PageInfo, type PageSite, type RpcPeer,
} from '@superego/protocol'
import type { Driving, PageDialog, PageDialogAnswer, WebViewEvent, WebViewPane } from '../shared/bridge.ts'

/** How long a page has to answer a command before it's given up on: a hidden or wedged page never answers input. */
export const COMMAND_TIMEOUT = 10_000
/** How long after a dispatched mouse event its echo may still come (`before-mouse-event`), not counted as the user's. */
const ECHO_MS = 100
/** How long a page out of the user's sight has to come into it, asked to, before acting in it is refused. */
export const REVEAL_MS = 1_500
/** The world the app reads the page from itself (where the focus is): never a session's. */
const APP_WORLD = 'superego-pages'
/** The isolated world (Electron's numbering) the app clears a session's marks from. */
const MARKS_WORLD = 1002
/** The commands that act in the page or take it somewhere: only in the user's sight. */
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

/** A frame as Electron has it (the parts read here). */
type FrameLike = { url: string; origin?: string; frames: FrameLike[]; parent?: FrameLike | null }

/** A page as the broker sees it, registered by web-views.ts. */
export type HostedPage = {
  contents: WebContents
  pane: WebViewPane
  /** Whether it's in a window and placed (shown, or drawn out of sight): only then does it answer input. */
  placed(): boolean
  /** Whether it's in the user's sight: placed at its pane, whole, nothing of the window's over it. */
  shown(): boolean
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
   * The user pressed a key (`key`), a mouse button (`mouse`, at a point in the page's view), or used its pane's
   * toolbar on it (`toolbar`): theirs, unless it's the session's own mouse event coming back.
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
  /** The page is gone: its session ends. */
  close(): void
}

type Session = {
  id: string
  page: Entry
  notify(event: PageEvent): void
  /** The execution contexts it made (`Page.createIsolatedWorld`), and the remote objects it was handed in them. */
  worlds: Set<number>
  objects: Set<string>
  /** The page's execution contexts, by id: their origin (to tell what the console says from where), their frame, whether it's the frame's own world. */
  contexts: Map<number, { origin: string; frameId?: string; page: boolean }>
  /** The requests the page made, by id: where to (whether their bodies may be read). */
  requests: Map<string, string>
}

type Entry = HostedPage & {
  session?: Session
  /** The user took it over: theirs until they hand it back. */
  taken?: boolean
  /** The session's last mouse button press: where, whether it's under way, when it last answered. Its echo isn't the user's. */
  pressed?: { x: number; y: number; pending: number; at: number }
  /** Holders of its DevTools attachment: the session, a still being taken. */
  holds: number
  offMessage?: () => void
}

/** A frame of the page's (DevTools' `Page.getFrameTree`) as the rules see it: where it is, and whether it's one to act in. */
type FrameInfo = { id: string; url: string; ok: boolean; local: boolean }
type FrameTree = { frame: { id: string; url: string; securityOrigin?: string }; childFrames?: FrameTree[] }
/** A DOM node as DevTools describes it (the parts read here). */
type DomNode = {
  backendNodeId: number; nodeName: string; attributes?: string[]; frameId?: string; documentURL?: string
  children?: DomNode[]; shadowRoots?: (DomNode & { shadowRootType?: string })[]; contentDocument?: DomNode
}
type Box = { x: number; y: number; width: number; height: number }

export type Pages = ReturnType<typeof createPages>

/** The sites the user let the agent use in every thread (Settings → Site permissions), kept with the app's. */
export type AgentSites = {
  always(site: string): boolean
  /** "Always allow": kept. */
  allowAlways(site: string): void
}

export type PagesOptions = {
  /** The platform the pages run on: a middle click pastes the selection on Linux. */
  platform?: NodeJS.Platform
  /** How long a page out of sight has to come into it (REVEAL_MS). */
  revealMs?: number
  /** The sites the agent may use always. None: none. */
  sites?: AgentSites
}

export function createPages({ platform = process.platform, revealMs = REVEAL_MS, sites }: PagesOptions = {}) {
  const pages = new Set<Entry>()
  /** The sites the user let the agent use in a thread (`allow`), by machine and thread: until the app quits. */
  const grants = new Map<string, Set<string>>()
  const threadKey = (machine: string, thread: string) => `${machine}\n${thread}`
  /** Files the user let go into a page beyond this computer (`upload`), by machine and thread: each once, for a while. */
  const uploads = new Map<string, { site: string; files: string; until: number }[]>()
  const fileList = (files: readonly string[]) => [...files].sort().join('\n')
  /** Whether the agent may use a page at `url` in `machine`'s `thread`, without asking: local, or of a site allowed. */
  const allowedIn = (machine: string, thread: string, url: string) => {
    if (localPage(url)) return true
    const site = siteOf(url)
    return Boolean(site && (grants.get(threadKey(machine, thread))?.has(site) || sites?.always(site)))
  }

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
    const driving: Driving | null = entry.taken ? { by: 'user' } : entry.session ? { by: 'agent' } : null
    entry.tell({ type: 'driving', driving })
  }

  /** Let go of `entry`'s session: what it drew in the page goes with it (AGENT_MARKS). */
  function letGo(entry: Entry) {
    entry.session = undefined
    entry.pressed = undefined
    entry.offMessage?.()
    entry.offMessage = undefined
    if (entry.contents.isDestroyed()) return
    release(entry.contents)
    entry.contents.executeJavaScriptInIsolatedWorld(MARKS_WORLD, [{ code: `document.querySelectorAll(${JSON.stringify(AGENT_MARKS)}).forEach((mark) => mark.remove())` }])
      .catch((error: unknown) => {
        // A page going elsewhere (or gone) meanwhile takes them with it: nothing left to clear.
        if (contentsGone(entry.contents, error)) return
        console.error('Clearing the agent\'s pointer from the page:', error)
      })
  }

  /** End `entry`'s session, telling its daemon why (`PAGE_EVENTS`). */
  function end(entry: Entry, method: string, params?: Json) {
    const session = entry.session
    if (!session) return
    letGo(entry)
    session.notify({ session: session.id, method, ...(params !== undefined ? { params } : {}) })
    telling(entry)
  }

  function take(entry: Entry) {
    if (entry.taken) return
    entry.taken = true
    end(entry, PAGE_EVENTS.takenOver)
    telling(entry)
  }
  function handBack(entry: Entry) {
    if (!entry.taken) return
    entry.taken = false
    telling(entry)
  }

  /** Whether the page at `url` is one the agent may drive: local, the thread's file, a site allowed, or blank. */
  const drivable = (entry: Entry, url: string) => url === 'about:blank' || entry.artifact(url) || allowedIn(entry.pane.machine, entry.pane.thread, url)
  /**
   * Whether a page at `url` is on this computer or its network (or the thread's file, or blank): where the page's own
   * world is the agent's to run script in. Elsewhere that script could read what the user typed (a password field's
   * value) or fill one in, which nothing else the agent does can.
   */
  const localTo = (entry: Entry, url: string) => url === 'about:blank' || entry.artifact(url) || localPage(url.startsWith('blob:') ? url.slice('blob:'.length) : url)
  /** The page's address as the rules judge it (`addressOf`): a blank page it went to itself is its maker's site. */
  const here = (entry: Entry) => addressOf(entry.contents.getURL(), (entry.contents.mainFrame as unknown as FrameLike | null)?.origin)
  /** Whether a frame at `url` may be: a local page's, or one its parent made (blank, `srcdoc`, `data:`) in one. */
  const frameOk = (entry: Entry, url: string, parentOk: boolean) => {
    const scheme = URL.parse(url)?.protocol ?? ''
    if (!url || scheme === 'about:' || scheme === 'data:') return parentOk
    if (scheme === 'blob:') return drivable(entry, url.slice('blob:'.length))
    return drivable(entry, url)
  }
  /** An address as the session may hear it: whole if it's a local page's, else only its origin. */
  const said = (entry: Entry, url: string) => !url || frameOk(entry, url, true) ? url : originOf(url)
  const notLocal = (url: string) => refusal(url, 'The page is')
  /**
   * A frame the agent may not use, said by its address; one whose address the page's process doesn't know (another
   * site's, run apart) by the only such frame's, if there's one, so the user can be asked about its site.
   */
  const notLocalFrame = (url: string | undefined, what: string, entry?: Entry) => {
    const foreign = entry && !url ? foreignFrames(entry) : []
    return refusal(url || (foreign.length === 1 ? foreign[0] : undefined), `${what} a frame`)
  }

  /** A command to the page, as the app sends it: no rules (the app's own), within COMMAND_TIMEOUT. */
  async function command(entry: Entry, method: string, params: Record<string, unknown> | undefined): Promise<unknown> {
    const contents = entry.contents
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      return await Promise.race([
        contents.debugger.sendCommand(method, params ?? {}),
        new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new RpcError('timeout', `The page didn't answer ${method} in ${COMMAND_TIMEOUT / 1000}s.`)), COMMAND_TIMEOUT) }),
      ])
    } catch (error) {
      if (error instanceof RpcError) throw error
      // DevTools' own refusal (no node with that id, a bad argument): the extension's to read.
      throw new RpcError('command_failed', `${method}: ${error instanceof Error ? error.message : String(error)}`)
    } finally { clearTimeout(timer) }
  }

  /** The page's frames in its own process (all of a local page's: another site's run apart), and whether each may be driven. */
  async function framesOf(entry: Entry): Promise<Map<string, FrameInfo>> {
    const { frameTree } = await command(entry, 'Page.getFrameTree', {}) as { frameTree: FrameTree }
    const out = new Map<string, FrameInfo>()
    // A frame made blank (`about:blank`, `srcdoc`) is its maker's origin's; one of no origin of its own (`data:`, a
    // sandboxed one) is judged and said by its parent's.
    const walk = (tree: FrameTree, parent: FrameInfo | undefined) => {
      const address = addressOf(tree.frame.url ?? '', tree.frame.securityOrigin)
      const inherits = parent !== undefined && (!address || /^(about|data):/.test(address))
      const ok = parent === undefined ? drivable(entry, address) : frameOk(entry, address, parent.ok)
      const local = inherits ? parent.local : localTo(entry, address)
      const info = { id: tree.frame.id, url: inherits ? parent.url : address, ok, local }
      out.set(tree.frame.id, info)
      for (const child of tree.childFrames ?? []) walk(child, info)
    }
    walk(frameTree, undefined)
    return out
  }

  /** The frames in the page that aren't to be driven (their addresses), as Electron knows them: those apart included. */
  function foreignFrames(entry: Entry): string[] {
    const main = entry.contents.mainFrame as unknown as FrameLike | null
    if (!main) return []
    const out: string[] = []
    const walk = (frame: FrameLike, parentOk: boolean) => {
      const address = addressOf(frame.url, frame.origin)
      const ok = frameOk(entry, address, parentOk)
      if (!ok) out.push(address)
      for (const child of frame.frames) walk(child, ok)
    }
    const mainOk = drivable(entry, here(entry))
    for (const child of main.frames) walk(child, mainOk)
    return out
  }

  /**
   * A mouse event at (x, y) in the view lands in a frame to drive: the element there, and the frame inside it if it's a
   * frame's. DevTools looks at a point in the document, so the view's scroll is added.
   */
  async function checkPoint(entry: Entry, x: number, y: number) {
    const { cssVisualViewport: view } = await command(entry, 'Page.getLayoutMetrics', {}) as { cssVisualViewport: { pageX: number; pageY: number } }
    const at = { x: Math.round(x + view.pageX), y: Math.round(y + view.pageY) }
    const { backendNodeId, frameId } = await command(entry, 'DOM.getNodeForLocation', { ...at, includeUserAgentShadowDOM: true }).catch((error: unknown) => {
      // Nothing there (off the page): nowhere to land, nothing to refuse.
      if (error instanceof RpcError && error.kind === 'command_failed' && /No node found/.test(error.message)) return { backendNodeId: undefined, frameId: undefined }
      throw error
    }) as { backendNodeId?: number; frameId?: string }
    if (backendNodeId === undefined) return
    const frames = await framesOf(entry)
    const frame = frameId ? frames.get(frameId) : undefined
    if (!frame?.ok) throw notLocalFrame(frame?.url, 'That point is in', entry)
    const { node } = await command(entry, 'DOM.describeNode', { backendNodeId }) as { node: DomNode }
    // A frame itself, run apart from the page (another site's), or of a site not to drive.
    if (node.frameId && !frames.get(node.frameId)?.ok) throw notLocalFrame(frames.get(node.frameId)?.url, 'That point is in', entry)
  }

  /**
   * Where the page's focus is, followed into frames and shadow roots (closed ones too, and a `delegatesFocus` host's):
   * refused if it's in a frame of another site's, or in a secret field. Read from a world of the app's own.
   */
  async function checkFocus(entry: Entry) {
    const frames = await framesOf(entry)
    const main = [...frames.values()][0]
    if (!main) return
    const group = { objectGroup: APP_WORLD }
    const worldOf = async (frameId: string) => (await command(entry, 'Page.createIsolatedWorld', { frameId, worldName: APP_WORLD }) as { executionContextId: number }).executionContextId
    try {
      let context = await worldOf(main.id)
      let { result } = await command(entry, 'Runtime.evaluate', { expression: 'document.activeElement', contextId: context, ...group }) as { result?: { objectId?: string } }
      for (let depth = 0; depth < 32 && result?.objectId; depth++) {
        const { node } = await command(entry, 'DOM.describeNode', { objectId: result.objectId, depth: 1, pierce: true }) as { node: DomNode }
        if (secretField(attributesOf(node.attributes))) {
          throw new RpcError('not_allowed', 'The focus is in a password, one-time code or card field, which the agent doesn\'t type into.', { hint: 'Ask the user to fill it in: they can take over the page (ask_user). Or click another field first.' })
        }
        if (node.frameId) {
          const frame = frames.get(node.frameId)
          if (!frame?.ok) throw notLocalFrame(frame?.url, 'The focus is in', entry)
          context = await worldOf(frame.id)
          ;({ result } = await command(entry, 'Runtime.evaluate', { expression: 'document.activeElement', contextId: context, ...group }) as { result?: { objectId?: string } })
          continue
        }
        const shadow = node.shadowRoots?.find((root) => root.shadowRootType !== 'user-agent')
        if (!shadow) return
        const { object } = await command(entry, 'DOM.resolveNode', { backendNodeId: shadow.backendNodeId, executionContextId: context, ...group }) as { object: { objectId: string } }
        ;({ result } = await command(entry, 'Runtime.callFunctionOn', { objectId: object.objectId, functionDeclaration: 'function () { return this.activeElement }', ...group }) as { result?: { objectId?: string } })
      }
    } finally {
      await command(entry, 'Runtime.releaseObjectGroup', group).catch((error: unknown) => console.error('Letting go of the focus read:', error))
    }
  }

  /** A screenshot of `params`'s area shows no frame of another site's: else it's refused. */
  async function checkShot(entry: Entry, params: Record<string, unknown> | undefined) {
    if (!foreignFrames(entry).length) return
    // Where each is drawn. (Reading the whole document anew drops the node ids DevTools handed out before; a session
    // goes by backend ids.)
    const { root } = await command(entry, 'DOM.getDocument', { depth: -1, pierce: true }) as { root: DomNode }
    const owners: { id: number; url: string }[] = []
    const walk = (node: DomNode, ok: boolean) => {
      if (node.frameId && node.nodeName !== '#document') {
        const inner = node.contentDocument
        const childOk = inner ? frameOk(entry, inner.documentURL ?? '', ok) : false
        if (!childOk) return void owners.push({ id: node.backendNodeId, url: inner?.documentURL ?? '' })
        if (inner) walk(inner, childOk)
      }
      for (const child of [...node.children ?? [], ...node.shadowRoots ?? []]) walk(child, ok)
    }
    walk(root, true)
    if (!owners.length) return
    const clip = params?.clip as Box | undefined
    const { cssVisualViewport: view } = await command(entry, 'Page.getLayoutMetrics', {}) as { cssVisualViewport: { pageX: number; pageY: number; clientWidth: number; clientHeight: number } }
    const area: Box = clip ? { x: clip.x - view.pageX, y: clip.y - view.pageY, width: clip.width, height: clip.height }
      : params?.captureBeyondViewport ? { x: -Infinity, y: -Infinity, width: Infinity, height: Infinity }
      : { x: 0, y: 0, width: view.clientWidth, height: view.clientHeight }
    for (const owner of owners) {
      const quads = await command(entry, 'DOM.getContentQuads', { backendNodeId: owner.id }).then((r) => (r as { quads: number[][] }).quads, () => {
        // Not drawn (hidden, of no size): nothing of it shows.
        return [] as number[][]
      })
      for (const quad of quads) {
        const xs = [quad[0]!, quad[2]!, quad[4]!, quad[6]!], ys = [quad[1]!, quad[3]!, quad[5]!, quad[7]!]
        const box = { x: Math.min(...xs), y: Math.min(...ys), width: Math.max(...xs) - Math.min(...xs), height: Math.max(...ys) - Math.min(...ys) }
        if (box.width > 0 && box.height > 0 && overlaps(box, area)) throw notLocalFrame(owner.url || undefined, 'The screenshot would show', entry)
      }
    }
  }

  /** The page in the user's sight, brought there if it can be (its pane forward and scrolled to, in the thread shown). */
  async function inSight(entry: Entry) {
    if (entry.shown()) return
    entry.tell({ type: 'reveal' })
    const until = Date.now() + revealMs
    while (Date.now() < until) {
      await new Promise((resolve) => setTimeout(resolve, 50))
      if (entry.shown()) return
    }
    throw new RpcError('not_shown', 'The page isn\'t in the user\'s sight (something of the window\'s is over it, or its pane is behind another or scrolled away), so it isn\'t used.', { hint: 'Ask the user to show the Browser pane.' })
  }

  /** A command from `session`, checked against the rules, then sent. */
  async function send(session: Session, method: string, params: Record<string, unknown> | undefined): Promise<unknown> {
    const entry = session.page
    if (entry.taken) throw takenOver()
    if (!PAGE_COMMANDS.has(method)) throw new RpcError('not_allowed', `${method} isn't a command the app passes on.`)
    if (!entry.placed()) throw notShown()
    const url = here(entry)
    let args = params
    if (method === 'Page.navigate') {
      const to = String(params?.url ?? '')
      if (!drivable(entry, to)) throw notLocal(to)
      // The page itself, nowhere else (a frame of it is reached by its own links).
      args = { url: to }
    } else if (method === 'Page.navigateToHistoryEntry') {
      const { entries } = await command(entry, 'Page.getNavigationHistory', {}) as { entries: { id: number; url: string }[] }
      const to = entries.find((e) => e.id === params?.entryId)?.url
      if (!to || !drivable(entry, to)) throw notLocal(to ?? 'another page')
    } else if (method !== 'Page.getNavigationHistory' && !drivable(entry, url)) throw notLocal(url)
    let pageWorld = false
    if (PAGE_SCRIPT_COMMANDS.has(method)) {
      const world = await checkWorld(session, method, params)
      pageWorld = world === 'page'
      // The page's own world: the script and how to wait for it, answered by value.
      if (world === 'page') args = { ...Object.fromEntries(Object.entries(params ?? {}).filter(([key]) => PAGE_WORLD_PARAMS.has(key))), returnByValue: true }
    }
    if (method === 'DOM.setFileInputFiles') {
      args = await checkFiles(entry, params)
      checkUpload(entry, args.files as string[])
    }
    if (method === 'Network.getResponseBody') {
      const to = session.requests.get(String(params?.requestId ?? ''))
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
      const frame = (await framesOf(entry)).get(String(rest.frameId ?? ''))
      if (!frame?.ok) throw notLocalFrame(frame?.url, 'That world would be in')
    }
    // Its context is the one checked, not another named some other way.
    if (method === 'Runtime.evaluate' && args) { const { uniqueContextId: _other, ...rest } = args; args = rest }
    if (method === 'Accessibility.getFullAXTree' && params?.frameId !== undefined && !(await framesOf(entry)).get(String(params.frameId))?.ok) throw notLocalFrame(undefined, 'That tree is')
    if (method === 'Input.dispatchKeyEvent') checkKey(params)
    if (IN_SIGHT.has(method)) await inSight(entry)
    const mouse = method === 'Input.dispatchMouseEvent'
    if (mouse) {
      const x = Number(params?.x), y = Number(params?.y)
      if (!Number.isFinite(x) || !Number.isFinite(y)) throw new RpcError('invalid_params', 'A mouse event needs its x and y.')
      // A middle click pastes the selection there.
      if (platform === 'linux' && params?.button === 'middle' && params?.type === 'mousePressed') throw new RpcError('not_allowed', 'A middle click pastes the user\'s selection here, so it isn\'t sent.')
      await checkPoint(entry, x, y)
    }
    if (method === 'Input.insertText' || (method === 'Input.dispatchKeyEvent' && KEY_DOWNS.has(String(params?.type)))) await checkFocus(entry)
    if (method === 'Page.captureScreenshot') await checkShot(entry, params)
    const before = method === 'Page.captureScreenshot' ? foreignFrames(entry).length : 0
    const press = mouse && params?.type === 'mousePressed'
    if (press) {
      const point = { x: Number(params?.x), y: Number(params?.y) }
      entry.pressed = entry.pressed && entry.pressed.x === point.x && entry.pressed.y === point.y ? { ...entry.pressed, pending: entry.pressed.pending + 1 } : { ...point, pending: 1, at: 0 }
    }
    try {
      const result = await command(entry, method, args) as Record<string, unknown> | undefined
      // What it did, it did on the page as it was: one that went elsewhere meanwhile (a click just sent, a redirect)
      // isn't answered for.
      if ((method.startsWith('Input.') || method === 'Page.captureScreenshot') && !drivable(entry, here(entry))) throw notLocal(here(entry))
      if (method === 'Page.captureScreenshot' && foreignFrames(entry).length > before) throw notLocalFrame(undefined, 'The screenshot may show', entry)
      if (method === 'Page.createIsolatedWorld' && typeof result?.executionContextId === 'number') session.worlds.add(result.executionContextId)
      const object = (method === 'DOM.resolveNode' ? result?.object : method.startsWith('Runtime.') ? result?.result : undefined) as { objectId?: string } | undefined
      // An object of the page's own world is never the session's to call on.
      if (object?.objectId && !pageWorld) session.objects.add(object.objectId)
      if (method === 'Network.getResponseBody') return capBody(result)
      // The page's own answers that say where it's been (its history, its frames): beyond the local pages, an origin.
      return result ? method.startsWith('Page.') ? redact(entry, result) : result : null
    } finally {
      if (press && entry.pressed) {
        entry.pressed.pending = Math.max(0, entry.pressed.pending - 1)
        entry.pressed.at = Date.now()
      }
    }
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
  async function checkWorld(session: Session, method: string, params: Record<string, unknown> | undefined): Promise<'own' | 'page'> {
    const context = method === 'Runtime.evaluate' ? params?.contextId : method === 'DOM.resolveNode' ? params?.executionContextId : params?.executionContextId
    const object = method === 'Runtime.callFunctionOn' ? params?.objectId : undefined
    const args = method === 'Runtime.callFunctionOn' ? (params?.arguments as { objectId?: string }[] | undefined) ?? [] : []
    const ours = (typeof context === 'number' && session.worlds.has(context)) || (typeof object === 'string' && session.objects.has(object) && context === undefined)
    if (ours && !args.some((a) => a.objectId !== undefined && !session.objects.has(a.objectId))) return 'own'
    const page = method === 'Runtime.evaluate' && typeof context === 'number' ? session.contexts.get(context) : undefined
    if (page?.page && page.frameId) {
      const frame = (await framesOf(session.page)).get(page.frameId)
      if (!frame?.ok) throw notLocalFrame(frame?.url, 'That world is in')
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
  async function checkFiles(entry: Entry, params: Record<string, unknown> | undefined): Promise<Record<string, unknown>> {
    const files = params?.files
    if (!Array.isArray(files) || !files.length || files.some((f) => typeof f !== 'string')) throw new RpcError('invalid_params', 'Files are a list of paths.')
    if (typeof params?.backendNodeId !== 'number') throw new RpcError('invalid_params', 'A file field is named by its backendNodeId.')
    const { node } = await command(entry, 'DOM.describeNode', { backendNodeId: params.backendNodeId }) as { node: DomNode }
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
  function heard(entry: Entry, session: Session, method: string, params: Record<string, unknown>): Record<string, unknown> | undefined {
    if (method === 'Runtime.executionContextCreated') {
      const context = params.context as { id?: number; origin?: string; name?: string; auxData?: { frameId?: string; isDefault?: boolean } } | undefined
      if (typeof context?.id === 'number') {
        session.contexts.set(context.id, { origin: context.origin ?? '', page: context.auxData?.isDefault === true, ...(context.auxData?.frameId ? { frameId: context.auxData.frameId } : {}) })
      }
      // The app's own world isn't the session's to know of.
      if (context?.name === APP_WORLD) return undefined
    }
    if (method === 'Network.requestWillBeSent') {
      const to = (params.request as { url?: string } | undefined)?.url
      if (typeof params.requestId === 'string' && to) {
        session.requests.set(params.requestId, to)
        // The newest only: a page polling for hours doesn't grow it without end.
        if (session.requests.size > 2000) session.requests.delete(session.requests.keys().next().value!)
      }
    }
    if (method === 'Runtime.executionContextDestroyed') session.contexts.delete(params.executionContextId as number)
    if (method === 'Runtime.executionContextsCleared') session.contexts.clear()
    // The page itself is elsewhere (it can't go there while the session has it, but went before the rule held): only
    // that it loads.
    if (!drivable(entry, here(entry)) && !ELSEWHERE.has(method)) return undefined
    if (method === 'Runtime.consoleAPICalled' || method === 'Runtime.exceptionThrown') {
      const context = (method === 'Runtime.consoleAPICalled' ? params.executionContextId : (params.exceptionDetails as { executionContextId?: number } | undefined)?.executionContextId) as number | undefined
      const origin = context === undefined ? undefined : session.contexts.get(context)?.origin
      if (origin && origin !== 'null' && !frameOk(entry, origin, true)) return undefined
    }
    if (method === 'Log.entryAdded') {
      const url = (params.entry as { url?: string } | undefined)?.url
      if (url && !frameOk(entry, url, true)) return undefined
    }
    // The page's dialogs are its pane's (PAGE_EVENTS.dialog), never DevTools' to answer.
    if (method.startsWith('Page.javascriptDialog')) return undefined
    if (method.startsWith('Network.')) {
      const to = typeof params.requestId === 'string' ? session.requests.get(params.requestId) : undefined
      const told = network(method, params, Boolean(to && frameOk(entry, to, true)))
      return told && redact(entry, told) as Record<string, unknown>
    }
    return redact(entry, params) as Record<string, unknown>
  }

  /** Forward the page's DevTools events to the session (`heard`). */
  function listen(entry: Entry, session: Session) {
    const onMessage = (_event: unknown, method: string, params: Record<string, unknown>) => {
      if (entry.session !== session) return
      // The page's documents went: the worlds the session made with them, and their objects.
      if (method === 'Runtime.executionContextsCleared') { session.worlds.clear(); session.objects.clear() }
      if (method === 'Runtime.executionContextDestroyed') session.worlds.delete(params.executionContextId as number)
      const told = heard(entry, session, method, params ?? {})
      if (told) session.notify({ session: session.id, method, params: told as Json })
    }
    const onDetach = (_event: unknown, reason: string) => end(entry, PAGE_EVENTS.detached, { reason: `The page's DevTools connection closed (${reason}).` })
    entry.contents.debugger.on('message', onMessage)
    entry.contents.debugger.on('detach', onDetach)
    entry.offMessage = () => {
      entry.contents.debugger.off('message', onMessage)
      entry.contents.debugger.off('detach', onDetach)
    }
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
    const session = entry.session
    if (!session) return
    const site = what === 'navigation' ? siteOf(url) : undefined
    session.notify({ session: session.id, method: PAGE_EVENTS.blocked, params: { what, url: said(entry, url), ...(site ? { site } : {}) } satisfies PageBlocked })
  }

  return {
    hold,
    release,

    /** A page that can be driven: its pane's page in a window. */
    add(page: HostedPage): PageHandle {
      const entry: Entry = { ...page, holds: 0 }
      pages.add(entry)
      return {
        input(kind, at) {
          if (!entry.session || entry.taken) return
          // The session's own mouse press comes back through the same door, at the point it sent (in the view's
          // pixels: the page's, at its zoom): theirs while it's under way, or just was.
          if (kind === 'mouse' && at && entry.pressed && (entry.pressed.pending > 0 || Date.now() - entry.pressed.at < ECHO_MS)) {
            const zoom = entry.contents.getZoomFactor?.() ?? 1
            const near = (px: number, py: number) => Math.abs(at.x - px) <= 1.5 && Math.abs(at.y - py) <= 1.5
            if (near(entry.pressed.x, entry.pressed.y) || near(entry.pressed.x * zoom, entry.pressed.y * zoom)) return
          }
          take(entry)
        },
        mayGo(url) {
          if (!entry.session || entry.taken || drivable(entry, url)) return true
          blocked(entry, 'navigation', url)
          return false
        },
        mayOpen(url) {
          if (!entry.session || entry.taken) return true
          blocked(entry, 'window', url)
          return false
        },
        take: () => take(entry),
        handBack: () => handBack(entry),
        dialogChanged() {
          const session = entry.session
          if (session) session.notify({ session: session.id, method: PAGE_EVENTS.dialog, params: { dialog: dialogInfo(entry) } as Json })
        },
        mayLeave() {
          const session = entry.session
          if (!session || entry.taken) return false
          session.notify({ session: session.id, method: PAGE_EVENTS.left, params: { url: said(entry, entry.contents.getURL()) } })
          return true
        },
        close() {
          end(entry, PAGE_EVENTS.detached, { reason: 'The page closed.' })
          pages.delete(entry)
        },
      }
    },

    /** Answer `machine`'s daemon's `page.drive` on `peer` (a link's connection to it). */
    serve(machine: string, peer: RpcPeer) {
      const sessions = new Map<string, Session>()
      const notify = (event: PageEvent) => peer.notify('page.event', event)
      peer.onClose(() => {
        for (const session of sessions.values()) if (session.page.session === session) end(session.page, PAGE_EVENTS.detached, { reason: 'The daemon went.' })
        sessions.clear()
      })
      peer.handle('page.drive', async (drive: PageDrive): Promise<PageInfo | unknown> => {
        switch (drive?.op) {
          case 'attach': {
            const mine = [...pages].filter((p) => p.pane.machine === machine && p.pane.thread === drive.thread && p.pane.pane === drive.pane && !p.contents.isDestroyed())
            if (!mine.length) throw new RpcError('no_page', 'The Browser pane isn\'t open in a window here.', { hint: 'Open the thread in the app to show its page, or open a page (browser_navigate).' })
            // Several windows show it: the one placed.
            const entry = mine.find((p) => p.placed()) ?? mine[0]!
            if (entry.taken) throw takenOver()
            if (!entry.placed()) throw notShown()
            const url = entry.contents.getURL()
            if (url && !drivable(entry, here(entry))) throw notLocal(here(entry))
            // Another session (the agent's from before its daemon restarted) gives way.
            end(entry, PAGE_EVENTS.detached, { reason: 'Another session took the page.' })
            hold(entry.contents)
            const session: Session = { id: drive.session, page: entry, notify, worlds: new Set(), objects: new Set(), contexts: new Map(), requests: new Map() }
            entry.session = session
            sessions.set(session.id, session)
            listen(entry, session)
            telling(entry)
            // A dialog already open: the session hears of it at once.
            const open = dialogInfo(entry)
            if (open) notify({ session: session.id, method: PAGE_EVENTS.dialog, params: { dialog: open } as Json })
            return { url, title: entry.contents.getTitle() } satisfies PageInfo
          }
          case 'send': {
            const session = sessions.get(drive.session)
            if (!session || session.page.session !== session) throw new RpcError('detached', 'That page session is over.', { hint: 'Attach again.' })
            return send(session, drive.method, drive.params as Record<string, unknown> | undefined)
          }
          case 'detach': {
            const session = sessions.get(drive.session)
            sessions.delete(drive.session)
            if (session && session.page.session === session) {
              letGo(session.page)
              telling(session.page)
            }
            return null
          }
          case 'answer': {
            const session = sessions.get(drive.session)
            if (!session || session.page.session !== session) throw new RpcError('detached', 'That page session is over.', { hint: 'Attach again.' })
            const entry = session.page
            if (entry.taken) throw takenOver()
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
            return { ...(site ? { site } : {}), allowed: allowedIn(machine, drive.thread, String(drive.url ?? '')) } satisfies PageSite
          }
          case 'allow': {
            // The user's answer to the daemon's ask (the thread's question): theirs to give, never an extension's.
            const site = String(drive.site ?? '')
            if (!grantableSite(site)) throw new RpcError('invalid_params', `Not a site the agent can be let use: ${site}`)
            if (drive.always) {
              if (!sites) throw new RpcError('not_allowed', 'Sites can\'t be allowed always here.')
              sites.allowAlways(site)
            } else {
              const key = threadKey(machine, drive.thread)
              grants.set(key, new Set([...grants.get(key) ?? [], site]))
            }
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
          default: throw new RpcError('invalid_params', `No page.drive op ${String((drive as { op?: unknown })?.op)}`)
        }
      })
    },
  }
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

const notShown = () => new RpcError('not_shown', "The page isn't showing in a window now, so it can't be used.", { hint: 'Ask the user to open the thread in the app.' })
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
    case 'Network.requestWillBeSent': return { requestId: params.requestId, type: params.type, timestamp: params.timestamp, request: { url: request?.url, method: request?.method, ...headers(request?.headers) } }
    case 'Network.responseReceived': return { requestId: params.requestId, type: params.type, timestamp: params.timestamp, response: { url: response?.url, status: response?.status, statusText: response?.statusText, mimeType: response?.mimeType, ...headers(response?.headers) } }
    case 'Network.loadingFinished': return { requestId: params.requestId, timestamp: params.timestamp }
    case 'Network.loadingFailed': return { requestId: params.requestId, timestamp: params.timestamp, errorText: params.errorText, canceled: params.canceled }
    default: return undefined
  }
}
