// A daemon that reaches the other machines: it keeps a link to each one in `machines.json` on its computer (see
// @superegotools/client's hub.ts, which the host gives it), and passes calls on to them for its own clients (a browser on
// Web access, an agent's thread tools). A client sees the machines with `machines.watch`, calls one with `relay.call`,
// and hears back from it in `relay.event`: a notification for a watch it opened goes to it alone, anything else to
// every connection that has called that machine. Watches a connection opened elsewhere end when it goes.
//
// A call goes with who it's for (a thread's shell, an extension: `Caller`), as `relay.as`, so the machine there refuses
// it the user's consent as this one would. One whose daemon is older and doesn't know `relay.as` would take a plain call
// as the user's: what could be consent isn't passed on to it for a caller at all (see `older`).
import { randomUUID } from 'node:crypto'
import { RELAY, RpcError, type Caller, type Channel, type MachineEntry, type MachineKind, type Router, type RpcPeer, type ThreadInfo } from '@superegotools/protocol'
import { RESERVED } from './extension-host.ts'

/**
 * A machine to add: reached with ssh (`target`, running `command` there if not Superego's own), or `via` any command piping
 * stdio to it. (API ^5.96) `kind`: it's the extension's own (`machines.own`), of this sort; `thread`, with it, the one
 * thread it's for (a start's id).
 */
export type MachineDraft = { label?: string; target?: string; command?: string; via?: string; kind?: MachineKind; thread?: string }
/** What can change of a machine. */
export type MachinePatch = { label?: string; enabled?: boolean; target?: string; command?: string }

/** The machines this daemon reaches, as the host keeps them. Without one, it reaches none. */
export type MachineReach = {
  /** The configured machines, as entries (not this one). */
  list(): MachineEntry[]
  /** This one's colour, as the list keeps it. */
  hereColour?(): number
  /** Call one through its link. */
  call(machine: string, method: string, params: unknown): Promise<unknown>
  /** Whether one offers `feature`, as its daemon last said (see `offers`): nothing while it never has. */
  offers(machine: string, feature: string): boolean
  /** Add one to the list (`machines.json`): by ssh target, or `via` a command; linked to on its own. */
  add(machine: MachineDraft): Promise<MachineEntry>
  /** Change one: its name, whether it's linked to, or how it's reached. */
  update(id: string, patch: MachinePatch): Promise<MachineEntry>
  /** Take one off the list. */
  remove(id: string): Promise<void>
  /** Their notifications; `$connection` when a link's state changes, `$machines` when the list does. */
  onEvent(listener: (machine: string, method: string, params: unknown) => void): () => void
  reconnect(id: string): void
  /**
   * How git here reaches one (`superego.machines.git`): over ssh, riding its link's login (its ControlMaster), or
   * undefined for one reached `via` a command, which git can't use.
   */
  git?(machine: string): GitTransport | undefined
  /** Open a channel of `kind` on one, over its link. */
  channel?(machine: string, kind: string, params: unknown): Promise<Channel>
  /** What's answered here of a call to a machine for `caller`: an owned one's messages, and all of it while it sleeps (away/). */
  take?(machine: string, method: string, params: unknown, caller: Caller): Promise<unknown> | undefined
  /** Run git there while nothing else is done with the machine and it's up: an owned one's (away/link.ts), any other as it is. */
  whileUp?<T>(machine: string, work: () => Promise<T>): Promise<T>
  /** Link to the machines of the list, once the daemon has said which are an extension's (`own.take`): none is linked to before. */
  start?(): void
  /** What the daemon needs to have an extension's machines itself (away/): links of its own to them. */
  own?: OwnReach
  /** Resolves once what it writes in the data folder (the machines' colours) has landed. */
  close(): Promise<void>
}

/** How an owned machine is reached: `target` over ssh (running `command` there, if not Superego's own), or `via` a command. */
export type OwnRoute = { target: string; command?: string; via?: string }

/** A link of the daemon's own to an owned machine: opened only as its `gate` lets it. */
export type OwnLink = {
  /** As the link stands: its state, why it isn't connected, and who answered. */
  entry(): MachineEntry
  /** A call: `undecided` when it was sent and its answer never came. */
  call(method: string, params: unknown): Promise<unknown>
  channel(kind: string, params: unknown): Promise<Channel>
  has(feature: string): boolean
  /** Try now, if it's waiting to try again. */
  nudge(): void
  /** Let it go: resolves once its ssh has ended. */
  stop(): Promise<void>
}

/** What owning machines asks of whoever keeps `machines.json` and makes links (@superegotools/client's hub.ts). */
export type OwnReach = {
  link(options: {
    id: string; label: string; route: OwnRoute
    /** The daemon first reached there: another one answering is refused. */
    daemon?: string
    /** Asked before each time it's opened: a throw, and it isn't (see the client's Link). */
    gate(): Promise<void>
    gateRetry?: readonly number[]
    onEvent(method: string, params: unknown): void
    /** What the link offers the daemon there, and serves it, on each connection as it opens. */
    features?: string[]
    serve?(peer: RpcPeer): void
  }): OwnLink
  /** The line of `machines.json` with this id, if there is one. */
  line(id: string): (OwnRoute & { label: string; colour?: number; daemon?: string }) | undefined
  /**
   * From now a machine of an extension's: not listed or linked to from `machines.json`, at once; and its line there,
   * if it has one, switched off, then removed. Resolves once it's gone, rejects when it couldn't be. A save that brings
   * it back (an app or command line that had read the file before) has it removed again: said to `back`, with why if it
   * couldn't be.
   */
  take(id: string, back: (error?: unknown) => void): Promise<void>
  route(route: OwnRoute): string
  /** As its link, with nothing of this computer's forwarded there: not the user's ssh agent, whatever their ssh config says. */
  git(route: OwnRoute): GitTransport | undefined
  /** The next colour of the palette, beside those of the list and `taken`. */
  colour(taken: readonly (number | undefined)[]): number
}

/**
 * How git here reaches a repository on another machine: its address for a folder there (`url(path)`, as `git push`
 * and `git fetch` take it), and what git's environment needs for it (`GIT_SSH_COMMAND`).
 */
export type GitTransport = { url(path: string): string; env: Record<string, string> }

/** How long a watch of another machine's threads that failed to open waits before each try again, the last repeated. */
const RETRY = [5_000, 30_000, 120_000]

/** What only the link's own connection may say: its hello, its heartbeat, its channels, who its calls are for; and what only a process there may ask. */
const UNRELAYED = new Set(['hello', 'ping', 'ch.open', 'relay.as', 'machine.quiesce', 'home.ask'])
/** Whether a call isn't to be passed on, bare or as `action.run`. */
const unrelayed = (method: unknown, params: unknown): boolean =>
  typeof method !== 'string' || UNRELAYED.has(method) || method.startsWith('ch.') || (method === 'action.run' && UNRELAYED.has(String((params as { id?: unknown } | null)?.id)))

type Peer = {
  /** The machines it called: their news is its news. */
  used: Set<string>
  /** The watches it opened elsewhere, by machine and sub. */
  subs: Set<string>
  /** What it said its windows show there (`client.view`), by machine and window: said to be gone as it goes. */
  views?: Set<string>
  notify(machine: string, method: string, params: unknown): void
  closed: boolean
}

const key = (machine: string, sub: string) => `${machine}\n${sub}`

/** The links to the other machines, as createRelay keeps them. */
export type Relay = ReturnType<typeof createRelay>

/**
 * `router`: this machine's actions, to judge by what a call to an older machine could record the user's consent to: the
 * core's are the same there.
 */
export function createRelay(reach: MachineReach | undefined, self: () => MachineEntry, router: Pick<Router<never>, 'consentOf'>) {
  const peers = new Set<Peer>()
  /** The daemon is closing: connections still going on their way ask nothing of the other machines. */
  let ending = false
  const owners = new Map<string, Peer>()
  const watchers = new Set<(entries: MachineEntry[]) => void>()
  const here = (): MachineEntry => { const colour = reach?.hereColour?.(); return { ...self(), ...(colour ? { colour } : {}) } }
  const entries = (): MachineEntry[] => [here(), ...(reach?.list() ?? [])]
  let queued = false
  const changed = () => {
    if (queued) return
    queued = true
    queueMicrotask(() => { queued = false; const list = entries(); for (const watcher of watchers) watcher(list) })
  }
  /** Watches on a machine whose link dropped are gone there; nothing to unwatch later. */
  const forget = (machine: string) => {
    for (const [k, peer] of owners) {
      if (!k.startsWith(`${machine}\n`)) continue
      owners.delete(k)
      peer.subs.delete(k)
    }
  }

  const off = reach?.onEvent((machine, method, params) => {
    // Answered from elsewhere from now (it sleeps, or is back up): what was watched there ends, for each watcher to ask again.
    if (method === '$away') {
      const ended = [...owners].filter(([k]) => k.startsWith(`${machine}\n`))
      forget(machine)
      for (const [k, peer] of ended) peer.notify(machine, 'watch.end', { sub: k.slice(machine.length + 1), reason: 'stopped' })
      return changed()
    }
    if (method === '$connection' || method === '$machines') {
      if (method === '$connection' && (params as MachineEntry).state !== 'connected') forget(machine)
      return changed()
    }
    const sub = (params as { sub?: unknown } | null)?.sub
    const owner = typeof sub === 'string' ? owners.get(key(machine, sub)) : undefined
    if (owner) {
      owner.notify(machine, method, params)
      if (method === 'watch.end') { owners.delete(key(machine, sub as string)); owner.subs.delete(key(machine, sub as string)) }
      return
    }
    // Not a watch anyone here opened (or its answer is still on the way): to whoever uses that machine.
    for (const peer of peers) if (peer.used.has(machine)) peer.notify(machine, method, params)
  })

  // A watch may finish opening after end(), when the link itself takes its watches down
  // and the store used to route calls may already be closed.
  async function unwatch(machine: string, sub: string) {
    if (ending) return
    try { await reach!.call(machine, 'unwatch', { sub }) }
    catch (error) { console.error(`Ending watch ${sub} on ${machine} failed:`, error) }
  }

  const linked = (machine: string) => {
    if (machine === 'local') throw new RpcError('invalid', 'This machine is called directly, not through relay.call')
    if (!reach?.list().some((m) => m.id === machine)) throw new RpcError('not_found', `No machine ${machine} here`)
  }
  /**
   * Why a caller's call isn't passed on to an older machine, which would take it as the user's: one that may record
   * the user's consent there (a core action that does, by this machine's router), one this machine can't judge (an
   * extension's, `action.run` of one), or one that goes on elsewhere (`relay.call`).
   */
  const older = (method: string, params: unknown): string | undefined => {
    if (method === 'relay.call') return 'passing a call on again'
    const run = params as { id?: unknown; params?: unknown } | null
    const [id, args] = method === 'action.run' ? [typeof run?.id === 'string' ? run.id : '', run?.params] : [method, params]
    if (!RESERVED.has(id.split('.')[0]!)) return id || method
    return router.consentOf(id, args)
  }
  /** Send a call to `machine` for `caller` (nothing: the user's own). */
  const send = async (machine: string, method: string, params: unknown, caller: Caller) => {
    if (unrelayed(method, params)) throw new RpcError('invalid', `${String(method)} isn't passed on`)
    const taken = reach!.take?.(machine, method, params, caller)
    if (taken) return taken
    if (!caller.from && !caller.extension) return reach!.call(machine, method, params)
    if (reach!.offers(machine, 'relay-as')) return reach!.call(machine, 'relay.as', { caller, method, params })
    const what = older(method, params)
    if (what) {
      const label = reach!.list().find((m) => m.id === machine)?.label ?? machine
      throw new RpcError('consent', `${what}: ${label} runs an older Superego, which would take it as the user's`, { hint: `Update it (superego machines update ${label}), or ask the user to do it there themselves.` })
    }
    return reach!.call(machine, method, params)
  }

  reach?.start?.()

  return {
    entries,
    /** Whether a linked machine offers `feature`, as its daemon said. */
    offers: (machine: string, feature: string) => reach?.offers(machine, feature) ?? false,
    /** This machine's own entry changed (its name): the list's watchers are told. */
    changedHere: changed,
    /** Follow the list; returns how to stop. */
    watch(listener: (entries: MachineEntry[]) => void) { watchers.add(listener); return () => { watchers.delete(listener) } },
    /** Call a machine for `caller` (an extension, for an agent's tools): no events come back. */
    async call(machine: string, method: string, params: unknown, caller: Caller) {
      linked(machine)
      return send(machine, method, params, caller)
    },
    /** The list itself (`machines.json`), as an extension edits it: refused when this daemon keeps none. */
    get list(): Pick<MachineReach, 'add' | 'update' | 'remove'> {
      if (!reach) throw new RpcError('invalid', "This daemon reaches no other machines: the app keeps them, and this one wasn't given them")
      return reach
    },
    /**
     * Watch a live value on another machine for this daemon itself (project-sync.ts): its value as it changes, each to
     * `listener`, until the link drops (its `$connection` says so) or what this returns is called.
     */
    async watchValue(machine: string, name: string, listener: (value: unknown) => void): Promise<() => void> {
      linked(machine)
      const own: Peer = {
        used: new Set(), subs: new Set(), closed: false,
        notify: (_machine, method, params) => { if (method === 'value.changed') listener((params as { value: unknown }).value) },
      }
      const { sub, value } = await reach!.call(machine, 'value.watch', { key: name }) as { sub: string; value: unknown }
      owners.set(key(machine, sub), own)
      listener(value)
      return () => {
        if (owners.get(key(machine, sub)) !== own) return
        owners.delete(key(machine, sub))
        void unwatch(machine, sub)
      }
    },
    /**
     * Follow another machine's threads for this daemon itself (a lead's lanes there): its list (`threads.watch` there,
     * hidden ones left out) to `listener` as it changes, `null` while the machine can't be reached (its link down, or
     * the watch refused), watched again as it's back. As `watchValue`, but it outlives the link: until what this
     * returns is called. A watch that fails to open while the link stays up (a daemon there too old, a passing error) is
     * said (`failed`) and opened again after each of `retry`'s waits in turn, the last repeated, until it opens.
     */
    watchThreads(machine: string, listener: (threads: ThreadInfo[] | null) => void, { failed, retry = RETRY }: { failed?: (error: unknown) => void; retry?: readonly number[] } = {}): () => void {
      linked(machine)
      let stopped = false
      let opening = false
      /** Asked to look again while a watch was opening: it looks once that's settled. */
      let again = false
      /** The watch there now, if any. */
      let sub: string | undefined
      /** What the listener was last told: the list, or that the machine is away. */
      let told: 'threads' | 'away' | undefined
      /** The next try after a failed one, and how many failed in a row (each waits the next of `retry`). */
      let retrying: ReturnType<typeof setTimeout> | undefined
      let failures = 0
      /** Whether its link was up when last looked: a change starts the tries over. */
      let up: boolean | undefined
      const away = () => {
        sub = undefined
        if (told === 'away' || stopped) return
        told = 'away'
        listener(null)
      }
      const own: Peer = {
        used: new Set(), subs: new Set(), closed: false,
        notify: (_machine, method, params) => {
          if (method === 'threads.changed') { told = 'threads'; listener((params as { value: ThreadInfo[] }).value) }
          // Ended there (its daemon closing): watched again as its link is back.
          else if (method === 'watch.end') away()
        },
      }
      const open = async () => {
        opening = true
        try {
          const { sub: opened, value } = await reach!.call(machine, 'threads.watch', {}) as { sub: string; value: ThreadInfo[] }
          // Stopped meanwhile: nothing to follow.
          if (stopped) { void unwatch(machine, opened); return }
          sub = opened
          failures = 0
          owners.set(key(machine, opened), own)
          told = 'threads'
          listener(value)
        } catch (error) {
          if (stopped) return
          console.error(`Watching ${reach!.list().find((m) => m.id === machine)?.label ?? machine}'s threads failed:`, error)
          failed?.(error)
          away()
          retrying = setTimeout(() => { retrying = undefined; follow() }, retry[Math.min(failures++, retry.length - 1)])
          retrying.unref?.()
        } finally {
          opening = false
          if (again) { again = false; follow() }
        }
      }
      /** As the machine comes and goes: watched while it's connected, away while it isn't (or its watch went with its link). */
      function follow() {
        if (stopped) return
        if (opening) { again = true; return }
        const connected = reach!.list().find((m) => m.id === machine)?.state === 'connected'
        // The link dropped (and its watch with it, `forget`), maybe back already: watched anew.
        if (sub !== undefined && owners.get(key(machine, sub)) !== own) away()
        if (connected !== up) { clearTimeout(retrying); retrying = undefined; failures = 0; up = connected }
        if (!connected) away()
        else if (sub === undefined && !retrying) void open()
      }
      watchers.add(follow)
      follow()
      return () => {
        stopped = true
        clearTimeout(retrying)
        watchers.delete(follow)
        if (sub === undefined || owners.get(key(machine, sub)) !== own) return
        owners.delete(key(machine, sub))
        void unwatch(machine, sub)
      }
    },
    /**
     * How git reaches `machine`, connected now (so it's the machine its link checked it is): refused for one reached
     * through a command (`via`), which has no ssh of its own for git to use.
     */
    git(machine: string): GitTransport {
      linked(machine)
      const entry = reach!.list().find((m) => m.id === machine)!
      if (entry.state === 'asleep' || entry.state === 'waking') throw new RpcError('asleep', `${entry.label} is asleep`, { hint: 'Ask the user to wake it.' })
      if (entry.state !== 'connected') throw new RpcError('disconnected', `${entry.label} isn't connected`, { hint: 'Try again once it is (Settings → Manage machines…).' })
      const transport = reach!.git?.(machine)
      if (!transport) {
        throw new RpcError('unsupported', `${entry.label} is reached through a command, not ssh: git can't reach it from here yet`, { hint: 'Reach it with an ssh target (superego machines add <user@host>).' })
      }
      return transport
    },
    /** `work` with git there, the machine up meanwhile: nothing puts an owned one to sleep in the middle. */
    whileUp: <T,>(machine: string, work: () => Promise<T>): Promise<T> => reach?.whileUp ? reach.whileUp(machine, work) : work(),
    /** A channel of `kind` on `machine`, for a client here (`RELAY`). */
    async channel(machine: string, kind: string, params: unknown): Promise<Channel> {
      linked(machine)
      // An upload is to this daemon, and goes on with the call that names it.
      if (kind === 'upload' || kind === RELAY || !reach!.channel) throw new RpcError('unknown_channel', `A ${kind} channel isn't passed on`)
      return reach!.channel(machine, kind, params)
    },
    reconnect(id: string) {
      if (id === 'local') throw new RpcError('invalid', 'This machine has no link to itself')
      linked(id)
      reach!.reconnect(id)
    },
    /** One connection's relay: what it calls, and the events that come back for it. */
    connect(notify: Peer['notify']) {
      const peer: Peer = { used: new Set(), subs: new Set(), views: new Set(), notify, closed: false }
      const own = randomUUID()
      peers.add(peer)
      return {
        /** `caller`: who it's for (nothing: the user's own), as this connection says it. */
        async call(machine: string, method: string, params: unknown, caller: Caller): Promise<unknown> {
          linked(machine)
          peer.used.add(machine)
          if (method === 'client.view') {
            // Its connection there is this daemon's, shared by every window here: each by a name of its own.
            const view = { window: own, ...(params as { window?: string } | null) }
            params = view
            peer.views!.add(key(machine, view.window))
          }
          const result = await send(machine, method, params, caller)
          const sub = (result as { sub?: unknown } | null)?.sub
          if (method === 'unwatch') {
            const k = key(machine, String((params as { sub?: unknown } | null)?.sub))
            if (owners.get(k) === peer) { owners.delete(k); peer.subs.delete(k) }
          } else if (typeof sub === 'string') {
            // Gone while the watch was opened: it ends at once.
            if (peer.closed) void unwatch(machine, sub)
            else { owners.set(key(machine, sub), peer); peer.subs.add(key(machine, sub)) }
          }
          return result
        },
        /** It went: end the watches it opened elsewhere. */
        close() {
          peer.closed = true
          peers.delete(peer)
          if (ending) return
          for (const k of peer.subs) {
            owners.delete(k)
            const [machine, sub] = k.split('\n') as [string, string]
            void unwatch(machine, sub)
          }
          peer.subs.clear()
          for (const k of peer.views!) {
            const [machine, window] = k.split('\n') as [string, string]
            // Not connected now: what its windows show went with the link.
            void reach!.call(machine, 'client.view', { window }).catch(() => {})
          }
        },
      }
    },
    /** The daemon is closing: called before what the machines are kept in is. */
    end() { ending = true },
    async close() { ending = true; off?.(); await reach?.close() },
  }
}
