// The pages this app hosts for its daemons to drive: a Browser pane's page (a web view, web-views.ts), used by the agent
// through DevTools commands its daemon sends (`page.drive`, protocol/pages.ts), in the user's sight. The app holds the
// page, so the rules are kept here, whatever extension asks:
//
// - Which page: the one of the thread's pane on the machine asking, in a window, placed (shown, or covered but drawn): a
//   page hidden from its window doesn't answer input (the browser-driving plan's phase 0 findings), so it's refused.
// - Which commands: PAGE_COMMANDS; script only in worlds the session made (`Page.createIsolatedWorld`), on objects it
//   was handed there; never the page's own world, cookies, storage or targets.
// - Which sites: local pages only (`localPage`: this computer and its network) and the thread's HTML files. Phase 2
//   adds asking for others.
// - Who has it: the agent while its session holds the page; the user from the moment they click or type in it (input
//   the session dispatched itself doesn't count) or press Take over, until they hand it back (or send the thread a
//   message, which the daemon passes on as `handBack`). Taking over ends the session: the agent hears it at once.
//
// A page takes one DevTools attachment at a time (a second `attach` throws), so the one attachment is shared: the
// session's, and a still's (`hold` / `release`, for web-views.ts's screenshot fallback). DevTools itself coexists.
import type { WebContents } from 'electron'
import { localPage, PAGE_COMMANDS, PAGE_EVENTS, PAGE_SCRIPT_COMMANDS, RpcError, type Json, type PageDrive, type PageEvent, type PageInfo, type RpcPeer } from '@superego/protocol'
import type { Driving, WebViewEvent, WebViewPane } from '../shared/bridge.ts'

/** How long a page has to answer a command before it's given up on: a hidden or wedged page never answers input. */
export const COMMAND_TIMEOUT = 10_000
/** How long after a dispatched mouse event its echo may still come (`before-mouse-event`), not counted as the user's. */
const ECHO_MS = 100

/** A page as the broker sees it, registered by web-views.ts. */
export type HostedPage = {
  contents: WebContents
  pane: WebViewPane
  /** Whether it's in a window and placed (shown, or drawn out of sight): only then does it answer input. */
  placed(): boolean
  /** Whether a URL is one of the app's own HTML files' (an artifact's), which the agent may drive too. */
  artifact(url: string): boolean
  tell(event: WebViewEvent): void
}

/** What web-views.ts tells the broker of a page, and asks of it. */
export type PageHandle = {
  /** The user pressed a key (`key`) or a mouse button (`mouse`) in the page: theirs, unless the session sent it. */
  input(kind: 'key' | 'mouse'): void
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
}

type Entry = HostedPage & {
  session?: Session
  /** The user took it over: theirs until they hand it back. */
  taken?: boolean
  /** Mouse events the session is dispatching now, and when the last one answered: their echoes aren't the user's. */
  dispatching: number
  dispatchedAt: number
  /** Holders of its DevTools attachment: the session, a still being taken. */
  holds: number
  offMessage?: () => void
}

export type Pages = ReturnType<typeof createPages>

export function createPages() {
  const pages = new Set<Entry>()

  /** Hold the page's one DevTools attachment (attaching it if nobody does). */
  function hold(contents: WebContents) {
    const entry = [...pages].find((p) => p.contents === contents)
    if (entry) entry.holds++
    if (!contents.debugger.isAttached()) contents.debugger.attach('1.3')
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
  const notLocal = (url: string) => new RpcError('not_local', `Not yet: only pages on this computer or its network can be driven, and the page is at ${hostOf(url)}.`, { hint: 'Ask the user to use it, or go to a local page (browser_navigate).' })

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

  /** A command from `session`, checked against the rules, then sent. */
  async function send(session: Session, method: string, params: Record<string, unknown> | undefined): Promise<unknown> {
    const entry = session.page
    if (entry.taken) throw takenOver()
    if (!PAGE_COMMANDS.has(method)) throw new RpcError('not_allowed', `${method} isn't a command the app passes on.`)
    if (!entry.placed()) throw notShown()
    const url = entry.contents.getURL()
    if (method === 'Page.navigate') {
      const to = String(params?.url ?? '')
      if (!drivable(entry, to)) throw notLocal(to)
    } else if (method === 'Page.navigateToHistoryEntry') {
      const { entries } = await command(entry, 'Page.getNavigationHistory', {}) as { entries: { id: number; url: string }[] }
      const to = entries.find((e) => e.id === params?.entryId)?.url
      if (!to || !drivable(entry, to)) throw notLocal(to ?? 'another page')
    } else if (method !== 'Page.getNavigationHistory' && !drivable(entry, url)) throw notLocal(url)
    if (PAGE_SCRIPT_COMMANDS.has(method)) checkWorld(session, method, params)
    let args = params
    // A world of its own, never one with the page's powers beyond its origin.
    if (method === 'Page.createIsolatedWorld' && args) { const { grantUniveralAccess: _no, ...rest } = args; args = rest }
    // Its context is the one checked, not another named some other way.
    if (method === 'Runtime.evaluate' && args) { const { uniqueContextId: _other, ...rest } = args; args = rest }
    const mouse = method === 'Input.dispatchMouseEvent'
    if (mouse) entry.dispatching++
    try {
      const result = await command(entry, method, args) as Record<string, unknown> | undefined
      if (method === 'Page.createIsolatedWorld' && typeof result?.executionContextId === 'number') session.worlds.add(result.executionContextId)
      const object = (method === 'DOM.resolveNode' ? result?.object : method.startsWith('Runtime.') ? result?.result : undefined) as { objectId?: string } | undefined
      if (object?.objectId) session.objects.add(object.objectId)
      return result ?? null
    } finally {
      if (mouse) {
        entry.dispatching--
        entry.dispatchedAt = Date.now()
      }
    }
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

  /** Forward the page's DevTools events to the session: a request's what and where, never its headers or bodies. */
  function listen(entry: Entry, session: Session) {
    const onMessage = (_event: unknown, method: string, params: Record<string, unknown>) => {
      if (entry.session !== session) return
      // The page's documents went: the worlds the session made with them, and their objects.
      if (method === 'Runtime.executionContextsCleared') { session.worlds.clear(); session.objects.clear() }
      if (method === 'Runtime.executionContextDestroyed') session.worlds.delete(params.executionContextId as number)
      const told = method.startsWith('Network.') ? network(method, params) : params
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

  return {
    hold,
    release,

    /** A page that can be driven: its pane's page in a window. */
    add(page: HostedPage): PageHandle {
      const entry: Entry = { ...page, dispatching: 0, dispatchedAt: 0, holds: 0 }
      pages.add(entry)
      return {
        input(kind) {
          if (!entry.session || entry.taken) return
          // The session's own mouse events come back through the same door: theirs while one is under way, or just was.
          if (kind === 'mouse' && (entry.dispatching > 0 || Date.now() - entry.dispatchedAt < ECHO_MS)) return
          take(entry)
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
            const session: Session = { id: drive.session, page: entry, notify, worlds: new Set(), objects: new Set() }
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

const takenOver = () => new RpcError('taken_over', 'The user took over the page.', { hint: 'Wait for them (ask_user) before going on.' })
const notShown = () => new RpcError('not_shown', "The page isn't showing in a window now, so it can't be used.", { hint: 'Ask the user to open the thread in the app.' })
const hostOf = (url: string) => URL.parse(url)?.host || url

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
