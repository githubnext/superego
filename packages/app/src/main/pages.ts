// The pages this app hosts for its daemons to drive: a Browser pane's page (a web view, web-views.ts), used by the agent
// through DevTools commands its daemon sends (`page.drive`, protocol/pages.ts), in the user's sight. The app holds the
// page, so the rules are kept here, whatever extension asks:
//
// - Which page: the one of the thread's pane on the machine asking, in a window, placed. Acting in it or taking it
//   somewhere also needs it in the user's sight (nothing of the window's over it, not scrolled partly away): asked to
//   be brought into view first (its pane brought forward and scrolled to, in the thread shown), refused if it isn't.
// - Which commands: PAGE_COMMANDS. Script only in worlds the session made (`Page.createIsolatedWorld`), on objects it
//   was handed there: never the page's own world. A world of the session's own still reads what script in the page
//   can (its DOM, field values, storage of its origin, cookies without HttpOnly): the site rule below is what bounds
//   that. `Page.reload` takes no script to run (`scriptToEvaluateOnLoad` would, in the page's world).
// - Which sites: local pages only (`localPage`: this computer and its network) and the thread's HTML files, and that
//   for each frame a command reaches, not only the page's: a click lands, a key types, a screenshot shows only in
//   frames of local pages (a local page can frame a site the user is signed in to). While the agent has the page it
//   doesn't leave them (a link, a redirect, a script), nor opens windows in the user's browser; it's told so instead.
//   What the page does elsewhere (a request's address, a frame's, a dialog's or the console's words from another site)
//   reaches the session as the address's origin at most.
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
  attributesOf, clipboardKey, KEY_COMMANDS, localPage, PAGE_COMMANDS, PAGE_EVENTS, PAGE_SCRIPT_COMMANDS, RpcError, secretField,
  type Json, type PageBlocked, type PageDrive, type PageEvent, type PageInfo, type RpcPeer,
} from '@superego/protocol'
import type { Driving, WebViewEvent, WebViewPane } from '../shared/bridge.ts'

/** How long a page has to answer a command before it's given up on: a hidden or wedged page never answers input. */
export const COMMAND_TIMEOUT = 10_000
/** How long after a dispatched mouse event its echo may still come (`before-mouse-event`), not counted as the user's. */
const ECHO_MS = 100
/** How long a page out of the user's sight has to come into it, asked to, before acting in it is refused. */
export const REVEAL_MS = 1_500
/** The world the app reads the page from itself (where the focus is): never a session's. */
const APP_WORLD = 'superego-pages'
/** The commands that act in the page or take it somewhere: only in the user's sight. */
const IN_SIGHT = new Set(['Input.dispatchMouseEvent', 'Input.dispatchKeyEvent', 'Input.insertText', 'Page.navigate', 'Page.reload', 'Page.navigateToHistoryEntry'])
/** The key events that do something (an up only ends one). */
const KEY_DOWNS = new Set(['keyDown', 'rawKeyDown', 'char'])
/** The fields of an event or result that are addresses: said as their origin when they're beyond the local pages. */
const URL_FIELDS = new Set(['url', 'documentURL', 'baseURL', 'unreachableUrl', 'userTypedURL'])

/** A frame as Electron has it (the parts read here). */
type FrameLike = { url: string; frames: FrameLike[] }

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
  /** The page's execution contexts, by id: their origin, to tell what the console says from where. */
  contexts: Map<number, string>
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
type FrameInfo = { id: string; url: string; ok: boolean }
type FrameTree = { frame: { id: string; url: string }; childFrames?: FrameTree[] }
/** A DOM node as DevTools describes it (the parts read here). */
type DomNode = {
  backendNodeId: number; nodeName: string; attributes?: string[]; frameId?: string; documentURL?: string
  children?: DomNode[]; shadowRoots?: (DomNode & { shadowRootType?: string })[]; contentDocument?: DomNode
}
type Box = { x: number; y: number; width: number; height: number }

export type Pages = ReturnType<typeof createPages>

export type PagesOptions = {
  /** The platform the pages run on: a middle click pastes the selection on Linux. */
  platform?: NodeJS.Platform
  /** How long a page out of sight has to come into it (REVEAL_MS). */
  revealMs?: number
}

export function createPages({ platform = process.platform, revealMs = REVEAL_MS }: PagesOptions = {}) {
  const pages = new Set<Entry>()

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

  /** End `entry`'s session, telling its daemon why (`PAGE_EVENTS`). */
  function end(entry: Entry, method: string, params?: Json) {
    const session = entry.session
    if (!session) return
    entry.session = undefined
    entry.pressed = undefined
    entry.offMessage?.()
    entry.offMessage = undefined
    if (!entry.contents.isDestroyed()) release(entry.contents)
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

  /** Whether the page at `url` is one the agent may drive. */
  const drivable = (entry: Entry, url: string) => localPage(url) || entry.artifact(url)
  /** Whether a frame at `url` may be: a local page's, or one its parent made (blank, `srcdoc`, `data:`) in one. */
  const frameOk = (entry: Entry, url: string, parentOk: boolean) => {
    const scheme = URL.parse(url)?.protocol ?? ''
    if (!url || scheme === 'about:' || scheme === 'data:') return parentOk
    if (scheme === 'blob:') return drivable(entry, url.slice('blob:'.length))
    return drivable(entry, url)
  }
  /** An address as the session may hear it: whole if it's a local page's, else only its origin. */
  const said = (entry: Entry, url: string) => !url || frameOk(entry, url, true) ? url : originOf(url)
  const notLocal = (url: string) => new RpcError('not_local', `Not yet: only pages on this computer or its network can be driven, and the page is at ${hostOf(url)}.`, { hint: 'Ask the user to use it, or go to a local page (browser_navigate).' })
  const notLocalFrame = (url: string | undefined, what: string) => new RpcError('not_local', `${what} a frame of another site's${url ? ` (${hostOf(url)})` : ''}, which can't be driven: only pages on this computer or its network can.`, { hint: 'Ask the user to use it.' })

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
    const walk = (tree: FrameTree, parentOk: boolean | undefined) => {
      const url = tree.frame.url ?? ''
      const ok = parentOk === undefined ? drivable(entry, url) : frameOk(entry, url, parentOk)
      out.set(tree.frame.id, { id: tree.frame.id, url, ok })
      for (const child of tree.childFrames ?? []) walk(child, ok)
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
      const ok = frameOk(entry, frame.url, parentOk)
      if (!ok) out.push(frame.url)
      for (const child of frame.frames) walk(child, ok)
    }
    const mainOk = drivable(entry, entry.contents.getURL())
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
    if (!frame?.ok) throw notLocalFrame(frame?.url, 'That point is in')
    const { node } = await command(entry, 'DOM.describeNode', { backendNodeId }) as { node: DomNode }
    // A frame itself, run apart from the page (another site's), or of a site not to drive.
    if (node.frameId && !frames.get(node.frameId)?.ok) throw notLocalFrame(frames.get(node.frameId)?.url, 'That point is in')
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
          if (!frame?.ok) throw notLocalFrame(frame?.url, 'The focus is in')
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
        if (box.width > 0 && box.height > 0 && overlaps(box, area)) throw notLocalFrame(owner.url || undefined, 'The screenshot would show')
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
    const url = entry.contents.getURL()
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
    if (PAGE_SCRIPT_COMMANDS.has(method)) checkWorld(session, method, params)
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
      if ((method.startsWith('Input.') || method === 'Page.captureScreenshot') && !drivable(entry, entry.contents.getURL())) throw notLocal(entry.contents.getURL())
      if (method === 'Page.captureScreenshot' && foreignFrames(entry).length > before) throw notLocalFrame(undefined, 'The screenshot may show')
      if (method === 'Page.createIsolatedWorld' && typeof result?.executionContextId === 'number') session.worlds.add(result.executionContextId)
      const object = (method === 'DOM.resolveNode' ? result?.object : method.startsWith('Runtime.') ? result?.result : undefined) as { objectId?: string } | undefined
      if (object?.objectId) session.objects.add(object.objectId)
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

  /** Script runs only in the session's own worlds, on objects it was handed there. */
  function checkWorld(session: Session, method: string, params: Record<string, unknown> | undefined) {
    const context = method === 'Runtime.evaluate' ? params?.contextId : method === 'DOM.resolveNode' ? params?.executionContextId : params?.executionContextId
    const object = method === 'Runtime.callFunctionOn' ? params?.objectId : undefined
    const args = method === 'Runtime.callFunctionOn' ? (params?.arguments as { objectId?: string }[] | undefined) ?? [] : []
    const ours = (typeof context === 'number' && session.worlds.has(context)) || (typeof object === 'string' && session.objects.has(object) && context === undefined)
    if (!ours || args.some((a) => a.objectId !== undefined && !session.objects.has(a.objectId))) {
      throw new RpcError('not_allowed', `${method} runs only in a world the session made (Page.createIsolatedWorld).`)
    }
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
      const context = params.context as { id?: number; origin?: string; name?: string } | undefined
      if (typeof context?.id === 'number') session.contexts.set(context.id, context.origin ?? '')
      // The app's own world isn't the session's to know of.
      if (context?.name === APP_WORLD) return undefined
    }
    if (method === 'Runtime.executionContextDestroyed') session.contexts.delete(params.executionContextId as number)
    if (method === 'Runtime.executionContextsCleared') session.contexts.clear()
    // The page itself is elsewhere (it can't go there while the session has it, but went before the rule held): only
    // that it loads.
    if (!drivable(entry, entry.contents.getURL()) && !ELSEWHERE.has(method)) return undefined
    if (method === 'Runtime.consoleAPICalled' || method === 'Runtime.exceptionThrown') {
      const context = (method === 'Runtime.consoleAPICalled' ? params.executionContextId : (params.exceptionDetails as { executionContextId?: number } | undefined)?.executionContextId) as number | undefined
      const origin = context === undefined ? undefined : session.contexts.get(context)
      if (origin && origin !== 'null' && !frameOk(entry, origin, true)) return undefined
    }
    if (method === 'Log.entryAdded') {
      const url = (params.entry as { url?: string } | undefined)?.url
      if (url && !frameOk(entry, url, true)) return undefined
    }
    if (method === 'Page.javascriptDialogOpening' && typeof params.url === 'string' && !frameOk(entry, params.url, true)) {
      return redact(entry, { ...params, message: '', defaultPrompt: '' }) as Record<string, unknown>
    }
    if (method.startsWith('Network.')) {
      const told = network(method, params)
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

  /** Tell the session what the page tried and wasn't let. */
  function blocked(entry: Entry, what: PageBlocked['what'], url: string) {
    const session = entry.session
    if (!session) return
    session.notify({ session: session.id, method: PAGE_EVENTS.blocked, params: { what, url: said(entry, url) } satisfies PageBlocked })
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
            if (url && !drivable(entry, url)) throw notLocal(url)
            // Another session (the agent's from before its daemon restarted) gives way.
            end(entry, PAGE_EVENTS.detached, { reason: 'Another session took the page.' })
            hold(entry.contents)
            const session: Session = { id: drive.session, page: entry, notify, worlds: new Set(), objects: new Set(), contexts: new Map() }
            entry.session = session
            sessions.set(session.id, session)
            listen(entry, session)
            telling(entry)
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
              session.page.session = undefined
              session.page.pressed = undefined
              session.page.offMessage?.()
              session.page.offMessage = undefined
              if (!session.page.contents.isDestroyed()) release(session.page.contents)
              telling(session.page)
            }
            return null
          }
          case 'handBack': {
            for (const entry of pages) if (entry.pane.machine === machine && entry.pane.thread === drive.thread && (!drive.pane || entry.pane.pane === drive.pane)) handBack(entry)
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

const takenOver = () => new RpcError('taken_over', 'The user took over the page.', { hint: 'Wait for them (ask_user) before going on.' })
const notShown = () => new RpcError('not_shown', "The page isn't showing in a window now, so it can't be used.", { hint: 'Ask the user to open the thread in the app.' })
const hostOf = (url: string) => URL.parse(url)?.host || url
/** An address's origin (`https://github.com`), or nothing for one without (a `mailto:`). */
const originOf = (url: string) => { const origin = URL.parse(url)?.origin; return origin && origin !== 'null' ? origin : '' }
const overlaps = (a: Box, b: Box) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height

/** A network event as a session hears it: which request, where to, how it went; no headers, cookies or bodies. */
function network(method: string, params: Record<string, unknown>): Record<string, unknown> | undefined {
  const request = params.request as { url?: string; method?: string } | undefined
  const response = params.response as { url?: string; status?: number; mimeType?: string } | undefined
  switch (method) {
    case 'Network.requestWillBeSent': return { requestId: params.requestId, type: params.type, timestamp: params.timestamp, request: { url: request?.url, method: request?.method } }
    case 'Network.responseReceived': return { requestId: params.requestId, type: params.type, timestamp: params.timestamp, response: { url: response?.url, status: response?.status, mimeType: response?.mimeType } }
    case 'Network.loadingFinished': return { requestId: params.requestId, timestamp: params.timestamp }
    case 'Network.loadingFailed': return { requestId: params.requestId, timestamp: params.timestamp, errorText: params.errorText, canceled: params.canceled }
    default: return undefined
  }
}
