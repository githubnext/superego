// The windows' IPC: their calls (on a machine's daemon, or the app's own endpoint) and the machines list, answered as
// CallResults; and their protocol channels (a terminal's bytes, say), held on the machine's link, each chunk passed to
// its window and read there before the next, and every one of a window's aborted when its page loads again or it goes
// (AppWindow.pageLoaded).
// The preload is the other half (preload.ts).
import { randomUUID } from 'node:crypto'
import { ipcMain, type IpcMainEvent, type IpcMainInvokeEvent, type WebContents } from 'electron'
import { RpcError } from '@superegotools/protocol'
import type { MachineLink } from '@superegotools/client'
import { CHANNEL, type CallResult, type ChannelEvent, type MachineEntry } from '../shared/bridge.ts'
import { APP } from '../shared/app-settings.ts'
import type { AppWindow, HeldChannel } from './app-windows.ts'

/** A failure as a window's call answers it: an RPC error keeps its kind. */
export const toCallResult = (error: unknown): CallResult =>
  ({ ok: false, error: { kind: error instanceof RpcError ? error.kind : 'error', message: error instanceof Error ? error.message : String(error), ...(error instanceof RpcError && error.data ? { data: error.data } : {}) } })

const subKey = (machine: string, sub: string) => `${machine}\n${sub}`

/**
 * Subscription routing between daemon notifications and renderer windows: each window's `*.watch` call records
 * `(machine, sub) -> window`, so subscription notifications (`watch.ops`, `threads.changed`, `value.changed`,
 * `file.changed`, `watch.end`, …) go only to the owning window instead of broadcasting to every window. Reloading or
 * closing a window cleans up its ownership and unwatches on the daemon; dropping a machine's link forgets its subs.
 */
export type SubRouter = ReturnType<typeof createSubRouter>

export function createSubRouter(linkOf: (machine: string) => MachineLink | undefined) {
  const owners = new Map<string, AppWindow>()

  const drop = (window: AppWindow) => {
    for (const key of window.machineSubs) {
      if (owners.get(key) === window) owners.delete(key)
      const [machine, sub] = key.split('\n') as [string, string]
      // The window is closing or reloading: best-effort unwatch if the daemon link is still up.
      void linkOf(machine)?.call('unwatch', { sub }).catch(() => {})
    }
    window.machineSubs.clear()
  }

  return {
    /** Record that `window` opened `sub` on `machine`. */
    own(window: AppWindow, machine: string, sub: string) {
      const key = subKey(machine, sub)
      owners.set(key, window)
      window.machineSubs.add(key)
      window.onPageLoaded = drop
    },
    /** `window` explicitly unwatched `sub` on `machine`. */
    unown(window: AppWindow, machine: string, sub: string) {
      const key = subKey(machine, sub)
      if (owners.get(key) === window) owners.delete(key)
      window.machineSubs.delete(key)
    },
    /** A window reloaded or closed: drop and unwatch all daemon subs it owned. */
    releaseWindow: drop,
    /** A machine's link disconnected: its subs are gone on the daemon, nothing to unwatch. */
    forgetMachine(machine: string) {
      const prefix = `${machine}\n`
      for (const [key, window] of owners) {
        if (!key.startsWith(prefix)) continue
        owners.delete(key)
        window.machineSubs.delete(key)
      }
    },
    /**
     * Route a daemon notification if it belongs to a subscription owned by a window.
     * Returns `true` if routed (delivered to the owning window only), `false` if no window owns it.
     */
    route(machine: string, method: string, params: unknown): boolean {
      const sub = (params as { sub?: unknown } | null)?.sub
      if (typeof sub !== 'string') return false
      const key = subKey(machine, sub)
      const owner = owners.get(key)
      if (!owner) return false
      owner.send({ machine, method, params })
      if (method === 'watch.end') {
        owners.delete(key)
        owner.machineSubs.delete(key)
      }
      return true
    },
  }
}

export type IpcOptions = {
  machines(): MachineEntry[]
  linkOf(machine: string): MachineLink | undefined
  /** The open window whose page this is. */
  windowOf(contents: WebContents): AppWindow | undefined
  /** A call on the app's own endpoint, from `window`. */
  callApp(window: AppWindow, method: string, params: unknown): Promise<unknown>
  /** Where a machine's web page loads from here (forwards.ts). */
  forwardUrl(machine: string, url: string): Promise<string>
  /** Tracks `(machine, sub) -> window` ownership for targeted notification routing. */
  subs?: SubRouter
}

export function serveIpc({ machines, linkOf, windowOf, callApp, forwardUrl, subs }: IpcOptions) {
  const windowFor = (event: IpcMainInvokeEvent | IpcMainEvent) => {
    const window = windowOf(event.sender)
    if (!window) throw new RpcError('unknown_window', 'Not one of the app\'s windows')
    return window
  }
  const answer = async (run: () => Promise<unknown>): Promise<CallResult> => {
    try { return { ok: true, result: await run() } } catch (error) { return toCallResult(error) }
  }

  ipcMain.handle(CHANNEL.machines, () => machines())
  ipcMain.handle(CHANNEL.forward, (_event, machine: string, url: string) => answer(() => forwardUrl(machine, url)))
  ipcMain.handle(CHANNEL.call, (event, machine: string, method: string, params: unknown) => answer(async () => {
    const window = windowFor(event)
    if (machine === APP) return callApp(window, method, params ?? {})
    const link = linkOf(machine)
    if (!link) throw new RpcError('unknown_machine', `No machine ${machine}`)
    const page = window.page
    if (method === 'unwatch') {
      const sub = (params as { sub?: unknown } | null)?.sub
      if (typeof sub === 'string') subs?.unown(window, machine, sub)
    }
    const result = await link.call(method, params)
    const sub = (result as { sub?: unknown } | null)?.sub
    if (typeof sub === 'string') {
      if (window.page !== page || window.contents.isDestroyed()) {
        // The page navigated away or closed while the watch opened: end it on the daemon immediately.
        void link.call('unwatch', { sub }).catch(() => {})
      } else {
        subs?.own(window, machine, sub)
      }
    }
    return result
  }))

  ipcMain.handle(CHANNEL.open, (event, machine: string, kind: string, params: unknown) => answer(async () => {
    const window = windowFor(event)
    const page = window.page
    const link = machine === APP ? undefined : linkOf(machine)
    if (!link) throw new RpcError('unknown_machine', `No machine ${machine}`)
    const channel = await link.channel(kind, params)
    // The page that asked went while it opened (reloaded, or its window closed): nobody's to read it.
    if (window.page !== page) {
      channel.abort('The page that opened it is gone')
      throw new RpcError('unknown_window', 'The page that opened it is gone')
    }
    const id = randomUUID()
    const held: HeldChannel = { channel, reads: [], start: () => {} }
    window.channels.set(id, held)
    const send = (message: ChannelEvent) => { if (!window.contents.isDestroyed()) window.contents.send(CHANNEL.data, message) }
    // Read once the window is ready for it (`start`): it knows the channel's id only once this has answered.
    held.start = () => channel.onData((data) => new Promise<void>((read) => {
      if (window.contents.isDestroyed()) return read()
      held.reads.push(read)
      send({ id, data })
    }))
    const closed = (reason?: string) => {
      if (!window.channels.delete(id)) return
      channel.end()
      for (const read of held.reads.splice(0)) read()
      send({ id, closed: true, ...(reason ? { reason } : {}) })
    }
    channel.ended.then(() => closed(), (error: Error) => closed(error.message))
    return id
  }))
  const heldBy = (event: IpcMainEvent, id: string) => windowOf(event.sender)?.channels.get(id)
  ipcMain.on(CHANNEL.write, (event, id: string, bytes: Uint8Array) => { heldBy(event, id)?.channel.write(bytes).catch(() => {}) })
  ipcMain.on(CHANNEL.start, (event, id: string) => { heldBy(event, id)?.start() })
  ipcMain.on(CHANNEL.ack, (event, id: string) => { heldBy(event, id)?.reads.shift()?.() })
  ipcMain.on(CHANNEL.close, (event, id: string) => { heldBy(event, id)?.channel.abort('Closed') })
}
