// Pages the app hosts, for this daemon's extensions to drive (`superego.pages`, bundled extensions only): a thread's
// Browser pane's page, in the app that shows it. The daemon finds an app that offers `pages` (its hello says so), asks
// it to attach to the pane's page (`page.drive`), and passes DevTools commands on to it; what the page does comes back
// as `page.event`s. The app holds the page and its rules (protocol/pages.ts): which commands pass, which sites (local
// pages, and those the user allowed: `site`, `allow`), and the user's take-over, which ends a session (its signal
// aborts) until they hand the page back. The daemon keeps one rule itself, as only it knows the thread's folder: files
// go into a page's file field only from there (`DOM.setFileInputFiles`).
//
// Which pages the user has is each app's to say (`held`): as it connects, and from then on. One whose app went isn't
// known to be free: its take-over is only no longer known (`away`), until the app is back to say.
//
// Which app: the user's apps on any computer offer pages (an agent's shell doesn't), and an app on another computer
// loads this machine's `localhost` through a forward, saying every address back in this machine's terms. The one that
// shows the pane is used (`find`: in the user's sight, then drawn, then kept); none showing it, the most recently
// active app opens the pane's page where no window shows it (`attach`'s `open`), and its session says so (`unseen`).
import { randomUUID } from 'node:crypto'
import { realpath, stat } from 'node:fs/promises'
import { isAbsolute, relative, resolve, sep } from 'node:path'
import { PAGE_EVENTS, RpcError, type ClientInfo, type Json, type Pane, type PageCapture, type PageCaptureRequest, type PageDrive, type PageEvent, type PageFound, type PageFrame, type PageHeld, type PageInfo, type PageOpen, type PageSite } from '@superegotools/protocol'
import type { Clients } from './clients.ts'

/** How long the app has to answer a command: past it, the call fails (`timeout`), the page possibly wedged. */
export const DRIVE_TIMEOUT = 20_000
/** How long an app has to say whether it has a pane's page (`find`): past it, it's taken not to. */
export const FIND_TIMEOUT = 3_000
/** How much each `PageFound` counts for, choosing an app: the one showing the page first. */
export const FOUND_RANK: Record<PageFound['page'], number> = { shown: 3, drawn: 2, kept: 1, none: 0 }

/** A thread's pane's page, attached to (`superego.pages.attach`). */
export type PageSession = {
  /** The computer whose app holds the page (its client label: the hostname). */
  host: string
  /** The page as it was found. */
  page: PageInfo
  /**
   * (API ^5.39) Whether no window shows the page now (none is open, or none draws its pane): the agent uses it out of
   * the user's sight. Changes as a window comes to show it (`PAGE_EVENTS.seen`).
   */
  readonly unseen: boolean
  /**
   * A DevTools command (one the app passes on: `PAGE_COMMANDS`), answered with its result. (API ^5.38) `frame`: to a
   * frame of the page run apart from it (another site's, in a process of its own: `frames`), not the page.
   */
  send<T = Json>(method: string, params?: Json, options?: { frame?: string }): Promise<T>
  /**
   * Hear a DevTools event of a domain enabled (`Page.enable`…), or the app's own (`PAGE_EVENTS`); (API ^5.38) `frame`,
   * the frame run apart it came from (its domains enabled there), if not the page.
   */
  on(method: string, listener: (params: Json | undefined, frame?: string) => void): () => void
  /** (API ^5.38) The page's frames run apart from it (`PageFrame`), to read and act in with `send`'s `frame`. */
  frames(): Promise<PageFrame[]>
  /**
   * (API ^5.25) Answer the dialog the page's pane shows (`PAGE_EVENTS.dialog`): `dialog`, its id, if it must be that
   * one. Refused for another site's frame's: that's the user's.
   */
  answer(answer: { accept: boolean; value?: string; dialog?: number }): Promise<void>
  /** Let go of the page. Again does nothing. */
  detach(): Promise<void>
  /**
   * Aborted as the session ends without `detach`: the user took the page over (`reason.kind` `taken_over`), its pane
   * closed or its page went, the app quit (`detached`).
   */
  signal: AbortSignal
}

/**
 * What's heard of the pages the user has (`superego.pages.onTaken`), on computer `host`: one they took over (said again
 * whenever its app is asked), handed back, or that closed; `away`, its app went, so it isn't known. `known`: an app there
 * has said every one they have (`pages`).
 */
export type PageTaken =
  | { state: 'taken' | 'handedBack' | 'closed' | 'away'; host: string; thread: string; pane: string }
  | { state: 'known'; host: string; pages: { thread: string; pane: string }[] }

/** A page the user has, in `client`'s app. */
type Taken = { client: string; host: string; thread: string; pane: string }

type Session = Taken & {
  id: string
  unseen: boolean
  listeners: Map<string, Set<(params: Json | undefined, frame?: string) => void>>
  abort: AbortController
}

export class Pages {
  #clients: Clients
  #folderOf: (thread: string) => Promise<string | undefined>
  #paneOf: (thread: string, pane: string) => Promise<Pane | undefined>
  #sessions = new Map<string, Session>()
  /** The pages the user has, by the session they're told in. */
  #taken = new Map<string, Taken>()
  /** The clients that said every page the user has there, and say so as that changes. */
  #known = new Set<string>()
  #listeners = new Set<(told: PageTaken) => void>()

  /**
   * `folderOf`: a thread's folder, what files may be put into a page from. `paneOf`: a thread's pane, where an app
   * without its page opens it.
   */
  constructor(clients: Clients, { folderOf = async () => undefined, paneOf = async () => undefined }: {
    folderOf?(thread: string): Promise<string | undefined>
    paneOf?(thread: string, pane: string): Promise<Pane | undefined>
  } = {}) {
    this.#clients = clients
    this.#folderOf = folderOf
    this.#paneOf = paneOf
  }

  /** The user's apps that show pages, on any computer, the most recently active first: never an agent's shell. */
  #hosts() {
    return this.#clients.offering('pages').filter(({ info }) => !info.from)
  }

  /**
   * The apps to try for `pane`'s page, best first: the one showing it, then one drawing it, then one keeping it, then
   * the rest (the most recently active first within each). An app that doesn't say in time is taken not to have it.
   */
  async #ranked(thread: string, pane: string) {
    const hosts = this.#hosts()
    if (hosts.length < 2) return hosts
    const found = await Promise.all(hosts.map((host) => within(host.call<PageFound>('page.drive', { op: 'find', thread, pane } satisfies PageDrive), FIND_TIMEOUT)
      .then((answer) => FOUND_RANK[answer?.page] ?? 0, (error: unknown) => {
        // An app from before `find` doesn't know it: tried after those that say they have the page, as it may.
        if (!(error instanceof RpcError && error.kind === 'invalid_params')) console.error(`Asking ${host.info.label} for ${thread}'s page:`, error)
        return 0
      })))
    return hosts.map((host, i) => ({ host, rank: found[i]!, i })).sort((a, b) => b.rank - a.rank || a.i - b.i).map(({ host }) => host)
  }

  /**
   * Whether the agent may use a page at `url` in `thread`, as the apps showing pages here say: the site to ask the user
   * about, if any; allowed only where every app says so (whichever attaches). No app: the site isn't known, and isn't
   * allowed.
   */
  async site(thread: string, url: string): Promise<PageSite> {
    const hosts = this.#hosts()
    if (!hosts.length) throw new RpcError('no_page', 'No Superego app is open to show the page.', { hint: 'Open the app, then try again.' })
    // Each app keeps its own "always" (its user's word there): allowed only if every one that may be used says so.
    const answers = await Promise.all(hosts.map((host) => within(host.call<PageSite>('page.drive', { op: 'site', thread, url } satisfies PageDrive))))
    const site = answers.find((a) => a.site)?.site
    return { ...(site ? { site } : {}), allowed: answers.every((a) => a.allowed) }
  }

  /**
   * The user let the agent use `site` in `thread`, answering its ask: every app showing pages here is told. Only ever
   * what the user answered (a thread's question): the caller's to make sure of. For that thread alone: letting it use
   * a site in every thread is the user's to say to an app, in its window (no daemon can).
   */
  async allow(thread: string, site: string): Promise<void> {
    const hosts = this.#hosts()
    if (!hosts.length) throw new RpcError('no_page', 'No Superego app is open to show the page.', { hint: 'Open the app, then try again.' })
    await Promise.all(hosts.map((host) => within(host.call('page.drive', { op: 'allow', thread, site } satisfies PageDrive))))
  }

  /**
   * The user let these files go into a page on `site` in `thread`, answering the ask for them (`upload_not_allowed`):
   * once, each app showing pages here told. `files` as the refusal named them. Only ever what the user answered (a
   * thread's question): the caller's to make sure of.
   */
  async allowUpload(thread: string, site: string, files: string[]): Promise<void> {
    const hosts = this.#hosts()
    if (!hosts.length) throw new RpcError('no_page', 'No Superego app is open to show the page.', { hint: 'Open the app, then try again.' })
    await Promise.all(hosts.map((host) => within(host.call('page.drive', { op: 'upload', thread, site, files } satisfies PageDrive))))
  }

  /**
   * Attach to the page of `pane` (a Browser pane of `thread`): in the app that shows it, on any computer; none showing
   * it, the most recently active app opens it where no window shows it (`unseen`). Throws an `RpcError` saying why
   * there's none (`PageErrorKind`).
   */
  async attach({ thread, pane }: { thread: string; pane: string }): Promise<PageSession> {
    const hosts = await this.#ranked(thread, pane)
    if (!hosts.length) throw new RpcError('no_page', 'No Superego app is open to show the page.', { hint: 'Open the app, then try again.' })
    const params = (await this.#paneOf(thread, pane))?.params as { url?: unknown; path?: unknown; thread?: unknown } | undefined
    const open: PageOpen = typeof params?.url === 'string' ? { url: params.url }
      : typeof params?.path === 'string' ? { path: params.path, ...(typeof params.thread === 'string' && params.thread ? { thread: params.thread } : {}) } : {}
    let refused: RpcError | undefined
    for (const host of hosts) {
      const id = randomUUID()
      const session: Session = { id, client: host.info.id, host: host.info.label, thread, pane, unseen: false, listeners: new Map(), abort: new AbortController() }
      this.#sessions.set(id, session)
      const attaching = host.call<PageInfo>('page.drive', { op: 'attach', session: id, thread, pane, open } satisfies PageDrive)
      try {
        const page = await within(attaching)
        session.unseen = page.unseen === true
        session.host = page.host ?? session.host
        return this.#session(session, host, page, thread)
      } catch (error) {
        this.#sessions.delete(id)
        const rpc = error instanceof RpcError ? error : new RpcError('error', error instanceof Error ? error.message : String(error))
        // Given up on, and attached to after all: let go of, or the app would say the agent has it.
        if (rpc.kind === 'timeout') attaching.then(() => host.call('page.drive', { op: 'detach', session: id } satisfies PageDrive)).catch((late: unknown) => console.error(`${host.info.label}, attaching late:`, late))
        // The user has it, which wasn't known here: asked, so it's heard as they hand it back.
        if (rpc.kind === 'taken_over') askHeld(host, { op: 'held' })
        // Another app may have it: only "not here" is worth asking the next.
        if (rpc.kind !== 'no_page') throw rpc
        refused ??= rpc
      }
    }
    throw refused ?? new RpcError('no_page', 'No app shows that page.')
  }

  /**
   * A still of a web page (`PageCaptureRequest`), in `thread`'s terms: taken by the most recently active of the user's
   * apps that offer it, on a page of its own no window shows, under the rules of the agent's use of a page there. A PNG.
   */
  async capture(thread: string, request: PageCaptureRequest): Promise<PageCapture> {
    const [host] = this.#clients.offering('page-capture').filter(({ info }) => !info.from)
    if (!host) throw new RpcError('no_page', 'No Superego app is open to take a still of the page.', { hint: 'Open the app, then try again.' })
    // As long as the app gives the page, and a little for the still.
    const ms = Math.min(request.timeout ?? CAPTURE_MS, CAPTURE_MS_MAX) + DRIVE_TIMEOUT
    return within(host.call<PageCapture>('page.drive', { op: 'capture', thread, ...request } satisfies PageDrive), ms)
  }

  /**
   * The user's take-over of `pane`'s page ends: they handed it back, or a message they sent says go on. Done once the app
   * where they have it says they no longer do, whatever the others here say (`letGo`): else it throws, as they may still.
   * False: no app here has it as theirs, so one that isn't connected may.
   */
  async handBack(thread: string, pane: string): Promise<boolean> {
    const hosts = this.#hosts()
    if (!hosts.length) throw new RpcError('no_page', 'No Superego app is open to hand the page back.', { hint: 'Open the app, then try again.' })
    const holders = new Set([...this.#taken.values()].filter((t) => t.thread === thread && t.pane === pane).map((t) => t.client))
    return letGo(hosts, holders, this.#known, (host) => within(host.call('page.drive', { op: 'handBack', thread, pane } satisfies PageDrive)))
  }

  /** Hear of the pages the user has (`PageTaken`): those now, as each app is asked, and as that changes. */
  onTaken(listener: (told: PageTaken) => void): () => void {
    this.#listeners.add(listener)
    for (const host of this.#hosts()) askHeld(host, { op: 'held' })
    return () => { this.#listeners.delete(listener) }
  }

  /** A client said what it is: one showing pages is asked which the user has. */
  appeared(client: string) {
    const host = this.#hosts().find(({ info }) => info.id === client)
    if (host) askHeld(host, { op: 'held' })
  }

  #tell(told: PageTaken) {
    for (const listener of this.#listeners) {
      try { listener(told) } catch (error) { console.error('A listener of the pages the user has:', error) }
    }
  }

  /** The user has the page `taken` is of; or no more, or not as far as is known. */
  #took(id: string, taken: Taken) {
    this.#taken.set(id, taken)
    this.#tell({ state: 'taken', host: taken.host, thread: taken.thread, pane: taken.pane })
  }
  #untook(id: string, { host, thread, pane }: Taken, state: 'handedBack' | 'closed' | 'away') {
    this.#taken.delete(id)
    this.#tell({ state, host, thread, pane })
  }

  /** A client told what a page did: to its session's listeners; a session's end aborts it. Or of a page the user has. */
  event(client: string, event: PageEvent) {
    const held = event?.params as Partial<PageHeld> | undefined
    const host = () => held?.host ?? this.#clients.get(client)?.label ?? 'another computer'
    if (event?.method === PAGE_EVENTS.held) {
      // A daemon passing pages on says so of one app of several.
      if (!held?.host) this.#known.add(client)
      const pages = [...this.#taken.values()].filter((t) => t.client === client && t.host === host()).map(({ thread, pane }) => ({ thread, pane }))
      return this.#tell({ state: 'known', host: host(), pages })
    }
    const session = this.#sessions.get(event?.session)
    if (!session) {
      if (event?.method === PAGE_EVENTS.takenOver && held?.thread && held.pane) return this.#took(event.session, { client, host: host(), thread: held.thread, pane: held.pane })
      const taken = this.#taken.get(event?.session)
      const ended = ({ [PAGE_EVENTS.handedBack]: 'handedBack', [PAGE_EVENTS.detached]: 'closed', [PAGE_EVENTS.away]: 'away' } as const)[event?.method as string]
      if (taken?.client === client && ended) this.#untook(event.session, taken, ended)
      return
    }
    if (session.client !== client) return
    // Said before its listeners hear it: they read it.
    if (event.method === PAGE_EVENTS.seen) session.unseen = (event.params as { unseen?: unknown } | undefined)?.unseen === true
    for (const listener of session.listeners.get(event.method) ?? []) {
      try { listener(event.params, event.frame) } catch (error) { console.error(`A listener of ${event.method}:`, error) }
    }
    if (event.method === PAGE_EVENTS.takenOver) {
      this.#end(session, new RpcError('taken_over', 'The user took over the page.', { hint: 'Wait for them (ask_user) before going on.' }))
      this.#took(session.id, { client, host: session.host, thread: session.thread, pane: session.pane })
    } else if (event.method === PAGE_EVENTS.detached) {
      const reason = (event.params as { reason?: string } | undefined)?.reason
      this.#end(session, new RpcError('detached', reason ?? 'The page went away.'))
    }
  }

  /** A client went: its sessions end, and what the user has there isn't known any more. */
  gone(client: string) {
    this.#known.delete(client)
    for (const session of this.#sessions.values()) if (session.client === client) this.#end(session, new RpcError('detached', 'The app showing the page closed.'))
    for (const [id, taken] of this.#taken) if (taken.client === client) this.#untook(id, taken, 'away')
  }

  #end(session: Session, reason: RpcError) {
    this.#sessions.delete(session.id)
    session.abort.abort(reason)
  }

  /** Files to put into a page's file field: each a file in the thread's folder (symbolic links followed), as real paths. */
  async #files(thread: string, params: Json | undefined): Promise<Json> {
    const given = (params as { files?: unknown } | undefined)?.files
    if (!Array.isArray(given) || !given.length || given.some((f) => typeof f !== 'string')) throw new RpcError('invalid_params', 'Files are a list of paths.')
    const folder = await this.#folderOf(thread)
    if (!folder) throw new RpcError('not_allowed', 'The thread has no folder to take files from.')
    const root = await realpath(folder)
    const files = await Promise.all((given as string[]).map(async (file) => {
      const real = await realpath(resolve(folder, file)).catch(() => { throw new RpcError('not_found', `No file ${file} in the thread's folder.`) })
      const inside = relative(root, real)
      if (!inside || inside === '..' || inside.startsWith(`..${sep}`) || isAbsolute(inside)) throw new RpcError('not_allowed', `${file} isn't in the thread's folder: only files there go into a page.`, { hint: 'Let the user choose it: click the file field so their file picker opens.' })
      if (!(await stat(real)).isFile()) throw new RpcError('not_allowed', `${file} isn't a file: only files go into a page.`)
      return real
    }))
    return { ...(params as Record<string, Json>), files }
  }

  #session(session: Session, host: ReturnType<Clients['offering']>[number], page: PageInfo, thread: string): PageSession {
    const files = (params: Json | undefined) => this.#files(thread, params)
    const ended = () => {
      const reason = session.abort.signal.reason
      return reason instanceof RpcError ? reason : new RpcError('detached', 'The page was let go of.')
    }
    return {
      host: session.host,
      page,
      get unseen() { return session.unseen },
      signal: session.abort.signal,
      async send<T>(method: string, params?: Json, options?: { frame?: string }): Promise<T> {
        if (session.abort.signal.aborted) throw ended()
        if (method === 'DOM.setFileInputFiles') params = await files(params)
        // The session ending meanwhile (the user took over) answers at once, whatever the app does with the command.
        let onAbort: (() => void) | undefined
        try {
          return await Promise.race([
            within(host.call<T>('page.drive', { op: 'send', session: session.id, method, ...(params !== undefined ? { params } : {}), ...(options?.frame !== undefined ? { frame: options.frame } : {}) } satisfies PageDrive)),
            new Promise<never>((_, reject) => {
              onAbort = () => reject(ended())
              session.abort.signal.addEventListener('abort', onAbort, { once: true })
            }),
          ])
        } finally { if (onAbort) session.abort.signal.removeEventListener('abort', onAbort) }
      },
      async frames() {
        if (session.abort.signal.aborted) throw ended()
        return within(host.call<PageFrame[]>('page.drive', { op: 'frames', session: session.id } satisfies PageDrive))
      },
      async answer({ accept, value, dialog }) {
        if (session.abort.signal.aborted) throw ended()
        await within(host.call('page.drive', { op: 'answer', session: session.id, accept, ...(value !== undefined ? { value } : {}), ...(dialog !== undefined ? { dialog } : {}) } satisfies PageDrive))
      },
      on(method, listener) {
        let set = session.listeners.get(method)
        if (!set) session.listeners.set(method, (set = new Set()))
        set.add(listener)
        return () => { set.delete(listener) }
      },
      detach: async () => {
        if (!this.#sessions.has(session.id)) return
        this.#end(session, new RpcError('detached', 'The page was let go of.'))
        await within(host.call('page.drive', { op: 'detach', session: session.id } satisfies PageDrive)).catch((error: Error) => {
          // Gone already (the app closed): nothing to let go of.
          if (!(error instanceof RpcError && (error.kind === 'closed' || error.kind === 'no_page'))) console.error('Letting go of a page:', error)
        })
      },
    }
  }
}

/** An app here that shows pages, or a daemon passing them on. */
type App = { info: Pick<ClientInfo, 'id' | 'label' | 'features'>; call<T>(method: string, params: unknown): Promise<T> }

/**
 * Ask `app` which pages the user has, if it can say (`page-holds`): told as events (`takenOver`, `held`), so in turn with
 * what it says of them after.
 */
export function askHeld(app: App, drive: { op: 'held'; machine?: string }) {
  if (!app.info.features?.includes('page-holds')) return
  app.call('page.drive', drive).catch((error: unknown) => {
    // Gone meanwhile: asked as it's back.
    if (!(error instanceof RpcError && error.kind === 'closed')) console.error(`Asking ${app.info.label} which pages the user has:`, error)
  })
}

/**
 * Hand a page back (`ask`, of each app that's asked): where the user has it (`holders`), once each says so. None known to:
 * by the apps that haven't said what the user has (`known`: those that have don't have this), once one says they had it
 * there, else once all have answered. False if none did. Another app, asleep or stuck, is never waited on for one that
 * has it.
 */
export async function letGo<A extends App>(apps: A[], holders: ReadonlySet<string>, known: ReadonlySet<string>, ask: (app: A) => Promise<unknown>): Promise<boolean> {
  const holding = apps.filter(({ info }) => holders.has(info.id))
  if (holding.length) return (await Promise.all(holding.map(ask))).every((had) => had !== false)
  const asked = apps.filter(({ info }) => !known.has(info.id)).map(ask)
  try {
    await Promise.any(asked.map(async (answer) => { if (await answer !== true) throw new Error('Not there') }))
    return true
  } catch {
    // Any that failed may have it.
    await Promise.all(asked)
    return false
  }
}

/** How long a page has to load for a still, unless asked for less (the app's own); and at most. */
const CAPTURE_MS = 15_000
const CAPTURE_MS_MAX = 60_000

/** A call to the app, failing (`timeout`) if it doesn't answer in DRIVE_TIMEOUT. */
function within<T>(call: Promise<T>, ms = DRIVE_TIMEOUT): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  return Promise.race([
    call,
    new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new RpcError('timeout', "The app didn't answer in time.")), ms) }),
  ]).finally(() => clearTimeout(timer))
}
