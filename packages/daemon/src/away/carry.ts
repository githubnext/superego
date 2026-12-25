// What `relay.call` can't carry to a machine only this daemon links to: byte streams (a terminal, a page's `localhost`),
// each a `relay` channel here piped to one of the kind asked for there; and the other way, the pages that machine's
// extensions drive. This daemon offers it `pages` as an app would, and passes each `page.drive` on to an app of its own
// that shows pages, saying which machine's it is; what a page does goes back to the machine whose session it is.
import { PAGE_EVENTS, RpcError, type Channel, type ClientInfo, type PageDrive, type PageEvent, type PageFound, type PageSite, type RpcPeer } from '@superegotools/protocol'
import { HOME } from './asked.ts'
import { FIND_TIMEOUT, FOUND_RANK } from '../pages.ts'

const DETACHED = PAGE_EVENTS.detached
/** What ends a session, as the app tells it. */
const ENDS = new Set<string>([DETACHED, PAGE_EVENTS.takenOver])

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
  /** Each page driven for another machine, by the session's id: the app that has it, and who it's for. */
  const sessions = new Map<string, { client: string; peer: RpcPeer; drop(): void }>()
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
          const session = { client: app.info.id, peer, drop: () => { app.call('page.drive', { op: 'detach', session: asked.session, machine }).catch((error: unknown) => console.error('Letting go of a page:', error)) } }
          sessions.set(asked.session, session)
          try {
            const page = await to(app)
            // Or while the app opened it: what was let go of then wasn't its yet.
            if (peer.closed) { session.drop(); throw left() }
            return page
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
      case 'allow': case 'upload': await Promise.all(some().map((app) => to(app))); return null
      case 'handBack': await Promise.all(apps().map((app) => to(app))); return null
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
    features: ['pages', 'page-capture', HOME],
    /** Answer a machine's daemon on `peer`, this daemon's link to it. */
    serve(machine: string, peer: RpcPeer) {
      peer.handle('page.drive', (asked: PageDrive) => drive(machine, peer, asked))
      peer.onClose(() => {
        for (const [id, session] of sessions) if (session.peer === peer) { sessions.delete(id); session.drop() }
      })
    },
    /** What a page did, as the app that has it tells: whether it's one of another machine's. */
    event(client: string, event: PageEvent): boolean {
      const session = sessions.get(event?.session)
      if (!session || session.client !== client) return false
      session.peer.notify('page.event', event)
      // Over there from then: it's let go of by nobody else.
      if (ENDS.has(event.method)) sessions.delete(event.session)
      return true
    },
    /** An app went: the pages it had are gone with it. */
    gone(client: string) {
      for (const [id, session] of sessions) {
        if (session.client !== client) continue
        sessions.delete(id)
        session.peer.notify('page.event', { session: id, method: DETACHED, params: { reason: 'The app showing the page closed.' } } satisfies PageEvent)
      }
    },
  }
}
