// Who is connected to this daemon: every connection, what it said it is in `hello`, and a name for people. Clients
// watch the list (`clients.watch`), the action log names who dispatched, and one client can ask another to run a
// window action (`client.perform`): the daemon passes on only the navigation in PERFORMABLE; the target checks again
// and dispatches it.
import { randomBytes } from 'node:crypto'
import { PERFORMABLE, RpcError, type ClientInfo, type Json, type RpcPeer, type WindowView } from '@superegotools/protocol'

/**
 * What the transport knows about a connection before it says hello: a browser's device (or tailnet device), and whether
 * it's on another computer (`elsewhere`: a browser through Tailscale; the socket's clients are told by their hello).
 */
export type Via = {
  via: ClientInfo['via']; label?: string; device?: string; elsewhere?: boolean
  /** Through Tailscale serve: this machine's MagicDNS name on the tailnet a browser came in through. */
  tailnet?: string
}

/**
 * Where the user's windows are, as this machine sees them: whether one is on this computer, the other computers the app
 * is on (by hostname), and whether a browser on another computer is one, and this machine's names on the tailnets such
 * browsers came in through.
 */
export type Windows = { here: boolean; elsewhere: string[]; browser: boolean; reached: string[] }

export class Clients {
  #entries = new Map<string, { info: ClientInfo; peer: RpcPeer; tailnet?: string; view?: WindowView & { at: number } }>()
  #listeners = new Set<(list: ClientInfo[]) => void>()
  #timer: ReturnType<typeof setTimeout> | undefined
  #hostname: string
  #windowKinds: Set<string>
  #windows: Windows = { here: false, elsewhere: [], browser: false, reached: [] }

  /** `hostname`: this machine's, to tell a client on another computer by its hello. `windowKinds`: the kinds that are a window (the app's, a browser's). */
  constructor({ hostname, windowKinds }: { hostname: string; windowKinds: string[] }) {
    this.#hostname = hostname.toLowerCase()
    this.#windowKinds = new Set(windowKinds)
  }

  add(peer: RpcPeer, via: Via = { via: 'socket' }): string {
    const id = `c${randomBytes(4).toString('hex')}`
    const now = Date.now()
    this.#entries.set(id, { peer, ...(via.tailnet ? { tailnet: via.tailnet } : {}), info: {
      id, kind: 'client', label: via.label ?? 'client', connectedAt: now, activeAt: now, via: via.via,
      ...(via.device ? { device: via.device } : {}), ...(via.elsewhere ? { elsewhere: true } : {}),
    } })
    this.#changed(true)
    return id
  }

  /**
   * What `hello` said. A label the transport gave (a device's name, a login) is kept over the client's own. `from`: the
   * thread whose agent's shell it runs in.
   */
  hello(id: string, kind: string, label: string | undefined, from?: string, features?: string[]) {
    const entry = this.#entries.get(id)
    if (!entry) return
    entry.info.kind = kind
    if (features?.length) entry.info.features = [...features]
    else delete entry.info.features
    if (from) entry.info.from = from
    else delete entry.info.from
    const named = label?.trim()
    if (entry.info.via === 'socket' || entry.info.label === 'client') entry.info.label = named || kind
    // Over the socket, a client names its computer in hello (the app and the command line send its hostname): another
    // computer's came over ssh.
    if (entry.info.via === 'socket') {
      if (named && named.toLowerCase() !== this.#hostname) entry.info.elsewhere = true
      else delete entry.info.elsewhere
    }
    this.#changed(true)
  }

  /**
   * Where the user's windows are: the app's and browsers', not an agent's command line, nor another daemon reaching this
   * one. With none connected, where they last were: a window that went to sleep hasn't moved.
   */
  windows(): Windows {
    const entries = [...this.#entries.values()].filter(({ info }) => !info.from && this.#windowKinds.has(info.kind))
    if (entries.length) {
      const windows = entries.map((e) => e.info)
      const browsers = entries.filter(({ info }) => info.elsewhere && info.via !== 'socket')
      this.#windows = {
        here: windows.some((w) => !w.elsewhere),
        elsewhere: [...new Set(windows.filter((w) => w.elsewhere && w.via === 'socket').map((w) => w.label))],
        browser: browsers.length > 0,
        reached: [...new Set(browsers.flatMap((b) => b.tailnet ? [b.tailnet] : []))],
      }
    }
    return this.#windows
  }

  /** It called something. Told to watchers at most once a second: activity alone isn't worth a stream of updates. */
  touch(id: string) {
    const entry = this.#entries.get(id)
    if (!entry) return
    entry.info.activeAt = Date.now()
    this.#changed(false)
  }

  /** A paired browser's new name, on its live connections too. */
  relabel(device: string, label: string) {
    for (const { info } of this.#entries.values()) if (info.device === device) info.label = label
    this.#changed(true)
  }

  remove(id: string) {
    if (this.#entries.delete(id)) this.#changed(true)
  }

  get(id: string): ClientInfo | undefined {
    const entry = this.#entries.get(id)
    return entry && { ...entry.info }
  }

  list(): ClientInfo[] {
    return [...this.#entries.values()].map(({ info }) => ({ ...info })).sort((a, b) => a.connectedAt - b.connectedAt)
  }

  watch(listener: (list: ClientInfo[]) => void): () => void {
    this.#listeners.add(listener)
    return () => { this.#listeners.delete(listener) }
  }

  /**
   * The clients that offer `feature` back (`ClientInfo.features`: `pages`), the most recently active first, with a way
   * to call each.
   */
  offering(feature: string): { info: ClientInfo; call<T>(method: string, params: unknown): Promise<T> }[] {
    return [...this.#entries.values()]
      .filter(({ info }) => info.features?.includes(feature))
      .sort((a, b) => b.info.activeAt - a.info.activeAt)
      .map(({ info, peer }) => ({ info: { ...info }, call: <T>(method: string, params: unknown) => peer.call<T>(method, params) }))
  }

  /**
   * The user's windows connected now (the app's, browsers'; not an agent's command line), the most recently active
   * first, with a way to tell each something, and what each said it shows (`view`: none from a window that doesn't say).
   */
  windowPeers(): { info: ClientInfo; view?: WindowView & { at: number }; notify(method: string, params: unknown): void }[] {
    return [...this.#entries.values()]
      .filter(({ info }) => !info.from && this.#windowKinds.has(info.kind))
      .sort((a, b) => b.info.activeAt - a.info.activeAt)
      .map(({ info, peer, view }) => ({ info: { ...info }, ...(view ? { view } : {}), notify: (method: string, params: unknown) => peer.notify(method, params) }))
  }

  /**
   * What a window shows beside a thread of this machine's now (`client.view`), as it settled: held until it says
   * otherwise, or goes. Not activity: told as the window settles, not as the user types.
   */
  view(id: string, view: WindowView) {
    const entry = this.#entries.get(id)
    if (!entry) return
    entry.view = { ...view, at: Date.now() }
  }

  /** Pass a window action to another client. It runs there, if that client has it; this only says it was sent. */
  perform(from: string, target: string, action: string, params?: Json) {
    if (!PERFORMABLE.has(action)) throw new RpcError('not_exposed', `${action} isn't one another client may ask a window to run`)
    const source = this.#entries.get(from)
    const entry = this.#entries.get(target)
    if (!source || !entry) throw new RpcError('not_found', `No client ${target} here`)
    entry.peer.notify('client.perform', { from: { ...source.info }, action, ...(params !== undefined ? { params } : {}) })
  }

  #changed(now: boolean) {
    if (now) clearTimeout(this.#timer)
    else if (this.#timer) return
    const emit = () => {
      this.#timer = undefined
      const list = this.list()
      for (const listener of this.#listeners) listener(list)
    }
    if (now) emit()
    else { this.#timer = setTimeout(emit, 1000); this.#timer.unref?.() }
  }
}
