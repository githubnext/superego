// Pages the app hosts, for this daemon's extensions to drive (`superego.pages`, bundled extensions only): a thread's
// Browser pane's page, in the app that shows it. The daemon finds an app that offers `pages` (its hello says so), asks
// it to attach to the pane's page (`page.drive`), and passes DevTools commands on to it; what the page does comes back
// as `page.event`s. The app holds the page and its rules (protocol/pages.ts): which commands pass, local pages only, and
// the user's take-over, which ends a session (its signal aborts) until they hand the page back.
//
// Phase 1 of the browser-driving plan: an app on this computer only (not one reaching this daemon from elsewhere, whose
// `localhost` isn't this machine's).
import { randomUUID } from 'node:crypto'
import { PAGE_EVENTS, RpcError, type Json, type PageDrive, type PageEvent, type PageInfo } from '@superego/protocol'
import type { Clients } from './clients.ts'

/** How long the app has to answer a command: past it, the call fails (`timeout`), the page possibly wedged. */
export const DRIVE_TIMEOUT = 20_000

/** A thread's pane's page, attached to (`superego.pages.attach`). */
export type PageSession = {
  /** The computer whose app holds the page (its client label: the hostname). */
  host: string
  /** The page as it was found. */
  page: PageInfo
  /** A DevTools command (one the app passes on: `PAGE_COMMANDS`), answered with its result. */
  send<T = Json>(method: string, params?: Json): Promise<T>
  /** Hear a DevTools event of a domain enabled (`Page.enable`…), or the app's own (`PAGE_EVENTS`). */
  on(method: string, listener: (params: Json | undefined) => void): () => void
  /** Let go of the page. Again does nothing. */
  detach(): Promise<void>
  /**
   * Aborted as the session ends without `detach`: the user took the page over (`reason.kind` `taken_over`), its pane
   * closed or its page went, the app quit (`detached`).
   */
  signal: AbortSignal
}

type Session = {
  id: string
  client: string
  listeners: Map<string, Set<(params: Json | undefined) => void>>
  abort: AbortController
}

export class Pages {
  #clients: Clients
  #sessions = new Map<string, Session>()

  constructor(clients: Clients) {
    this.#clients = clients
  }

  /**
   * Attach to the page of `pane` (a Browser pane of `thread`): in the most recently active app on this computer that
   * shows it. Throws an `RpcError` saying why there's none (`PageErrorKind`).
   */
  async attach({ thread, pane }: { thread: string; pane: string }): Promise<PageSession> {
    const hosts = this.#clients.offering('pages').filter(({ info }) => !info.elsewhere && !info.from)
    if (!hosts.length) throw new RpcError('no_page', 'No Superego app is open on this computer to show the page.', { hint: 'Open the app, then try again.' })
    let refused: RpcError | undefined
    for (const host of hosts) {
      const id = randomUUID()
      const session: Session = { id, client: host.info.id, listeners: new Map(), abort: new AbortController() }
      this.#sessions.set(id, session)
      try {
        const page = await within(host.call<PageInfo>('page.drive', { op: 'attach', session: id, thread, pane } satisfies PageDrive))
        return this.#session(session, host, page)
      } catch (error) {
        this.#sessions.delete(id)
        const rpc = error instanceof RpcError ? error : new RpcError('error', error instanceof Error ? error.message : String(error))
        // Another app may have it: only "not here" is worth asking the next.
        if (rpc.kind !== 'no_page') throw rpc
        refused ??= rpc
      }
    }
    throw refused ?? new RpcError('no_page', 'No app shows that page.')
  }

  /** The user's take-over of `thread`'s pages (or `pane`'s) ends: a message they sent says go on. */
  async handBack(thread: string, pane?: string): Promise<void> {
    await Promise.all(this.#clients.offering('pages').filter(({ info }) => !info.elsewhere && !info.from).map((host) =>
      within(host.call('page.drive', { op: 'handBack', thread, ...(pane ? { pane } : {}) } satisfies PageDrive)).catch((error: Error) => {
        console.error(`Handing ${thread}'s page back on ${host.info.label}:`, error)
      })))
  }

  /** A client told what a page did: to its session's listeners; a session's end aborts it. */
  event(client: string, event: PageEvent) {
    const session = this.#sessions.get(event?.session)
    if (!session || session.client !== client) return
    for (const listener of session.listeners.get(event.method) ?? []) {
      try { listener(event.params) } catch (error) { console.error(`A listener of ${event.method}:`, error) }
    }
    if (event.method === PAGE_EVENTS.takenOver) this.#end(session, new RpcError('taken_over', 'The user took over the page.', { hint: 'Wait for them (ask_user) before going on.' }))
    else if (event.method === PAGE_EVENTS.detached) {
      const reason = (event.params as { reason?: string } | undefined)?.reason
      this.#end(session, new RpcError('detached', reason ?? 'The page went away.'))
    }
  }

  /** A client went: its sessions end. */
  gone(client: string) {
    for (const session of this.#sessions.values()) if (session.client === client) this.#end(session, new RpcError('detached', 'The app showing the page closed.'))
  }

  #end(session: Session, reason: RpcError) {
    this.#sessions.delete(session.id)
    session.abort.abort(reason)
  }

  #session(session: Session, host: ReturnType<Clients['offering']>[number], page: PageInfo): PageSession {
    const ended = () => {
      const reason = session.abort.signal.reason
      return reason instanceof RpcError ? reason : new RpcError('detached', 'The page was let go of.')
    }
    return {
      host: host.info.label,
      page,
      signal: session.abort.signal,
      async send<T>(method: string, params?: Json): Promise<T> {
        if (session.abort.signal.aborted) throw ended()
        // The session ending meanwhile (the user took over) answers at once, whatever the app does with the command.
        let onAbort: (() => void) | undefined
        try {
          return await Promise.race([
            within(host.call<T>('page.drive', { op: 'send', session: session.id, method, ...(params !== undefined ? { params } : {}) } satisfies PageDrive)),
            new Promise<never>((_, reject) => {
              onAbort = () => reject(ended())
              session.abort.signal.addEventListener('abort', onAbort, { once: true })
            }),
          ])
        } finally { if (onAbort) session.abort.signal.removeEventListener('abort', onAbort) }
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

/** A call to the app, failing (`timeout`) if it doesn't answer in DRIVE_TIMEOUT. */
function within<T>(call: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  return Promise.race([
    call,
    new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new RpcError('timeout', "The app didn't answer in time.")), DRIVE_TIMEOUT) }),
  ]).finally(() => clearTimeout(timer))
}
