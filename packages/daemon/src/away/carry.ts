// What `relay.call` can't carry to a machine only this daemon links to: byte streams (a terminal, a page's `localhost`),
// each a `relay` channel here piped to one of the kind asked for there; and the other way, the pages that machine's
// extensions drive. This daemon offers it `pages` as an app would, and passes each `page.drive` on to an app of its own
// that shows pages, saying which machine's it is; what a page does goes back to the machine whose session it is, and so
// does which pages the user has there, each app's to say (`held`): one that went leaves its own not known (`away`).
import { PAGE_EVENTS, RpcError, type Channel, type ClientInfo, type PageDrive, type PageEvent, type PageFound, type PageHeld, type PageInfo, type PageSite, type RpcPeer } from '@superegotools/protocol'
import { HOME } from './asked.ts'
import { askHeld, FIND_TIMEOUT, FOUND_RANK, letGo } from '../pages.ts'

const { detached: DETACHED, takenOver: TAKEN_OVER, held: HELD, away: AWAY } = PAGE_EVENTS
/** What a session hears last, as the app tells it: taken over, it still hears the user hand the page back. */
const ENDS = new Set<string>([DETACHED, PAGE_EVENTS.handedBack])

/** Join two channels, each end's data handed on at the other's pace: read here is only what was written there. */
export function pipe(a: Channel, b: Channel) {
  for (const [from, to] of [[a, b], [b, a]] as const) {
    from.onData((bytes) => to.write(bytes))
    from.ended.then(() => to.end(), () => {}) // Aborted: below, its half ended already or not.
    from.closed.catch((error: Error) => to.abort(error.message))
  }
}

type App = { info: ClientInfo; call<T>(method: string, params: unknown): Promise<T> }
/** The clients that offer something back, the most recently active first (clients.ts). */
export type Offering = { offering(feature: string): App[] }

export type Carry = ReturnType<typeof createCarry>

export function createCarry(clients: Offering) {
  /** Each page driven for another machine, or the user's (`taken`), by the session's id: the app that has it, and whose it is. */
  const sessions = new Map<string, { client: string; peer: RpcPeer; machine: string; thread: string; pane: string; taken?: true }>()
  /** The link to each machine served. */
  const links = new Map<string, RpcPeer>()
  /** The apps that said every page the user has of a machine's. */
  const known = new Map<string, Set<string>>()
  // One that knows nothing of `machine` would take a page of another machine's for this one's.
  const apps = (feature = 'pages') => clients.offering(feature).filter(({ info }) => !info.from && info.features?.includes('page-machines'))
  const left = () => new RpcError('detached', 'The machine that asked is gone.')
  const none = () => new RpcError('no_page', 'No Superego app is open to show the page.', { hint: 'Open the app, then try again.' })

  /** The apps to try for a pane's page, the one showing it first. */
  async function ranked(machine: string, thread: string, pane: string) {
    const all = apps()
    const found = await Promise.all(all.map((app) => {
      let timer: ReturnType<typeof setTimeout> | undefined
      return Promise.race([
        app.call<PageFound>('page.drive', { op: 'find', thread, pane, machine }).then((answer) => FOUND_RANK[answer?.page] ?? 0),
        new Promise<number>((resolve) => { timer = setTimeout(() => resolve(0), FIND_TIMEOUT) }),
      ]).catch((error: unknown) => { console.error(`Asking ${app.info.label} for ${thread}'s page:`, error); return 0 }).finally(() => clearTimeout(timer))
    }))
    return all.map((app, i) => ({ app, rank: found[i]!, i })).sort((a, b) => b.rank - a.rank || a.i - b.i)
  }

  /** Let go of a session's page, in the app that has it. */
  function drop(id: string, { client, machine }: { client: string; machine: string }) {
    apps().find(({ info }) => info.id === client)?.call('page.drive', { op: 'detach', session: id, machine }).catch((error: unknown) => console.error('Letting go of a page:', error))
  }

  async function drive(machine: string, peer: RpcPeer, asked: PageDrive): Promise<unknown> {
    const to = <T>(app: App) => app.call<T>('page.drive', { ...asked, machine })
    switch (asked.op) {
      case 'find': {
        const [first] = await ranked(machine, asked.thread, asked.pane)
        return { page: (Object.keys(FOUND_RANK) as PageFound['page'][]).find((page) => FOUND_RANK[page] === (first?.rank ?? 0))! } satisfies PageFound
      }
      case 'attach': {
        let refused: unknown
        for (const { app } of await ranked(machine, asked.thread, asked.pane)) {
          // Its machine went while the apps were asked: nobody's to attach for.
          if (peer.closed) throw left()
          const session = { client: app.info.id, peer, machine, thread: asked.thread, pane: asked.pane }
          sessions.set(asked.session, session)
          try {
            const page = await to<PageInfo>(app)
            // Or while the app opened it: what was let go of then wasn't its yet.
            if (peer.closed) { drop(asked.session, session); throw left() }
            return { ...page, host: app.info.label } satisfies PageInfo
          } catch (error) {
            sessions.delete(asked.session)
            if (!(error instanceof RpcError && error.kind === 'no_page')) throw error
            refused ??= error
          }
        }
        throw refused ?? none()
      }
      case 'send': case 'frames': case 'answer': case 'detach': {
        const session = sessions.get(asked.session)
        const app = session && apps().find(({ info }) => info.id === session.client)
        if (asked.op === 'detach') sessions.delete(asked.session)
        if (!app) {
          if (asked.op === 'detach') return null
          throw new RpcError('detached', 'That page session is over.', { hint: 'Attach again.' })
        }
        return to(app)
      }
      case 'site': {
        // Allowed only where every app that may be used says so, as this daemon asks for its own.
        const answers = await Promise.all(some().map((app) => to<PageSite>(app)))
        const site = answers.find((answer) => answer.site)?.site
        return { ...(site ? { site } : {}), allowed: answers.every((answer) => answer.allowed) }
      }
      case 'handBack': {
        const holders = [...sessions.values()].filter((s) => s.taken && s.machine === machine && s.thread === asked.thread && s.pane === asked.pane)
        return letGo(some(), new Set(holders.map((s) => s.client)), known.get(machine) ?? new Set(), to)
      }
      case 'held': for (const app of apps()) askHeld(app, { op: 'held', machine }); return null
      case 'allow': case 'upload': await Promise.all(some().map((app) => to(app))); return null
      case 'capture': {
        const [app] = apps('page-capture')
        if (!app) throw none()
        return to(app)
      }
      default: throw new RpcError('invalid_params', `No page.drive op ${String((asked as { op?: unknown })?.op)}`)
    }
  }
  const some = () => { const all = apps(); if (!all.length) throw none(); return all }

  return {
    /** What this daemon says it does for the machines it owns, in its links' hello: with that it answers what they ask it (asked.ts). */
    features: ['pages', 'page-capture', 'page-holds', HOME],
    /** Answer a machine's daemon on `peer`, this daemon's link to it. */
    serve(machine: string, peer: RpcPeer) {
      links.set(machine, peer)
      peer.handle('page.drive', (asked: PageDrive) => drive(machine, peer, asked))
      peer.onClose(() => {
        if (links.get(machine) === peer) { links.delete(machine); known.delete(machine) }
        for (const [id, session] of sessions) if (session.peer === peer) { sessions.delete(id); if (!session.taken) drop(id, session) }
      })
    },
    /** What a page did, as the app that has it tells: whether it's one of another machine's. */
    event(client: string, event: PageEvent): boolean {
      const { machine, thread, pane } = (event?.params ?? {}) as Partial<PageHeld>
      // Of the pages the user has there: whose, said by the event, and the computer it's on, said on.
      const link = machine === undefined ? undefined : links.get(machine)
      if (machine !== undefined && link && (event.method === TAKEN_OVER || event.method === HELD)) {
        const app = apps().find(({ info }) => info.id === client)
        if (!app) return true
        if (event.method === HELD) known.set(machine, (known.get(machine) ?? new Set()).add(client))
        else sessions.set(event.session, { client, peer: link, machine, thread: thread!, pane: pane!, taken: true })
        link.notify('page.event', { ...event, params: { ...event.params as PageHeld, host: app.info.label } } satisfies PageEvent)
        return true
      }
      const session = sessions.get(event?.session)
      if (!session || session.client !== client) return false
      if (event.method === TAKEN_OVER) session.taken = true
      session.peer.notify('page.event', event)
      // Over there from then: it's let go of by nobody else.
      if (ENDS.has(event.method)) sessions.delete(event.session)
      return true
    },
    /** A client said what it is: an app is asked which pages of each machine's the user has. */
    appeared(client: string) {
      const app = apps().find(({ info }) => info.id === client)
      if (app) for (const machine of links.keys()) askHeld(app, { op: 'held', machine })
    },
    /** An app went: the pages it had are gone with it, and whether the user has those they had isn't known. */
    gone(client: string) {
      for (const clients of known.values()) clients.delete(client)
      for (const [id, session] of sessions) {
        if (session.client !== client) continue
        sessions.delete(id)
        session.peer.notify('page.event', (session.taken ? { session: id, method: AWAY } : { session: id, method: DETACHED, params: { reason: 'The app showing the page closed.' } }) satisfies PageEvent)
      }
    },
  }
}
