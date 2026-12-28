// The machines, as the app's main process has them: a link to this computer's daemon (started if need be, and
// outliving the app) and to every enabled machine in `machines.json` (see @superegotools/client's links.ts), and those
// only that daemon links to, an extension's own, through it (RelayedLink); what they say,
// passed on; the threads each has, which the app follows whatever the windows show; updating another machine's
// Superego; the profile UIs from other machines this computer lets run in its windows; and the actions on all of it.
import { hostname } from 'node:os'
import { join } from 'node:path'
import type { BrowserWindow } from 'electron'
import { appImageCommand, socketPath, startDaemon, withoutOwnVariables } from '@superegotools/daemon/client'
import { forUser } from './outside.ts'
import { answers, installServiceOn, Link, loginInTerminal, type MachineLink, MachineLinks, MachineStore, openLocal, RelayedLink, runUpdate, UiAllowStore } from '@superegotools/client'
import {
  arr, AUTH_REJECTED, compareVersions, defineAction, int, lit, machineConsent, nullable, obj, opt, RpcError, str, union, bool,
  type AppConfig, type Notifications, type PageDrive, type PageEvent, type ProfileRef, type ProviderRejection, type Router, type RpcPeer, type ThreadInfo,
} from '@superegotools/protocol'
import type { MachineConfig, MachineEntry, MachineUpdate, SuperegoEvent } from '../shared/bridge.ts'
import { APP } from '../shared/app-settings.ts'
import type { AppActionContext } from './app-endpoint.ts'
import { agentsAre, confirm } from './dialogs.ts'
import { createSignInCatcher } from './sign-in-callback.ts'
import { waitUntil } from './wait.ts'

/**
 * Whether `method` + `params` is a subscription notification for one of the main process's own subscriptions (its
 * `threads.watch` or `value.watch` for `auth.rejected`). Main-only notifications are consumed in main and never
 * forwarded to renderer windows.
 */
export function isMainSubNotification(
  machine: string,
  method: string,
  params: unknown,
  watchSubs: Map<string, string>,
  rejectedSubs: Map<string, string>,
  ownedSubs = new Map<string, string>(),
): 'machines' | 'threads' | 'rejected' | 'end' | false {
  const sub = (params as { sub?: unknown } | null)?.sub
  if (typeof sub !== 'string') return false
  if (method === 'machines.changed' && ownedSubs.get(machine) === sub) return 'machines'
  if (method === 'threads.changed' && watchSubs.get(machine) === sub) return 'threads'
  if (method === 'value.changed' && rejectedSubs.get(machine) === sub) return 'rejected'
  if (method === 'watch.end') {
    if (watchSubs.get(machine) === sub) { watchSubs.delete(machine); return 'end' }
    if (rejectedSubs.get(machine) === sub) { rejectedSubs.delete(machine); return 'end' }
    if (ownedSubs.get(machine) === sub) { ownedSubs.delete(machine); return 'end' }
  }
  return false
}

/** Its callbacks are never called while it's being made: what they reach may be made after it. */
export type MachinesOptions = {
  app: AppConfig
  dataDir: string
  headless: boolean
  /** Run from this AppImage: the daemon starts from the file, mounted for as long as it runs (see @superegotools/daemon's appimage.ts). */
  appImage?: string
  /** Tell every window. */
  broadcast(event: SuperegoEvent): void
  /** A machine's notification for the windows (the ones followed here are handled here first). */
  onEvent(machine: string, method: string, params: unknown): void
  /** The machines changed: one came, went or changed state, or an update said more. */
  changed(): void
  /** A machine's link connected, or gave up, or dropped. */
  connection(machine: string): void
  /** A machine's threads, as the app now knows them: on (re)connecting, and as they change. */
  threads(machine: string, threads: ThreadInfo[]): void
  /** A machine's providers that rejected its credentials (`auth.rejected`), as for `threads`. */
  rejected(machine: string, rejections: ProviderRejection[]): void
  /**
   * Host pages for a machine's daemon to drive (`page.drive`), on each connection to it as it opens: this computer's,
   * and every other machine's (its `localhost` loaded here through a forward, pages.ts).
   */
  servePages?(machine: string, peer: RpcPeer): void
}

/** What this app says it does for every machine's daemon, hosting its pages. */
const PAGE_FEATURES = ['pages', 'page-capture', 'page-holds']

export type Machines = ReturnType<typeof createMachines>

export function createMachines({ app: appConfig, dataDir, headless, appImage, broadcast, onEvent, changed, connection, threads: tracked, rejected, servePages }: MachinesOptions) {
  const socket = socketPath(appConfig, dataDir)
  /** What this app runs its daemon with: from inside it, or its AppImage file. */
  const daemonCommand = appImage ? appImageCommand(appImage, 'daemon.js') : [process.execPath, join(import.meta.dirname, 'daemon.js')]
  /**
   * Start the local daemon, detached (quitting the app leaves agents running), unless one is on its way: through the
   * service when one is installed, as the command line does, so the daemon is always the one it keeps running. When
   * that's another install's, the app says so (owner.ts).
   */
  function startLocal(): () => boolean {
    // Not what Chromium set for the app's own process (own-env.ts), nor what the app set for itself under WSLg (fonts,
    // GTK's scale: outside.ts): the daemon passes its environment on to agents and terminals.
    return startDaemon({ app: appConfig }, dataDir, daemonCommand, { ...withoutOwnVariables(forUser(appConfig, process.env)), ELECTRON_RUN_AS_NODE: '1' })
  }

  /** This computer's daemon, and a link to every enabled machine in `machines.json`. */
  let local: Link | undefined
  const store = new MachineStore(dataDir)
  const remotes = new MachineLinks({
    app: appConfig, dataDir, store, client: `${appConfig.id}-app`, clientLabel: hostname(),
    onEvent: (machine, method, params) => heard(machine, method, params),
    // The local daemon is a machine connected already: a configured one that turns out to be it is refused.
    others: () => local?.state === 'connected' && local.hello ? [{ label: local.label, id: local.hello.machine.id }] : [],
    onChange() {
      for (const [id, watches] of connections) if (linkOf(id) !== watches.link) stopWatches(id)
      changed()
    },
    ...(servePages ? { features: PAGE_FEATURES, serve: servePages } : {}),
  })
  /** The machines only this computer's daemon links to, as it says they stand. */
  const owned = new Map<string, RelayedLink>()
  const linkOf = (id: string): MachineLink | undefined => id === 'local' ? local : owned.get(id) ?? remotes.get(id)
  const allLinks = (): MachineLink[] => [...(local ? [local] : []), ...remotes.list(), ...owned.values()]
  /** Each machine's last Update: running, or how it ended, with what it printed. */
  const updates = new Map<string, MachineUpdate>()

  /** This computer, then every configured machine; disabled ones have no link. */
  function entries(): MachineEntry[] {
    const here = local && { ...local.entry(), colour: store.hereColour() }
    const entries: MachineEntry[] = [
      ...(here ? [here] : []),
      // (A line the file still had for one that's owned by now is that one.)
      ...[...remotes.entries().filter(({ id }) => !owned.has(id)), ...[...owned.values()].map((link) => link.entry())].map((entry): MachineEntry => {
        // Said of a machine that answered once: one never reached runs nothing we know of.
        const drift = entry.version && compareVersions(here?.version, entry.version)
        const update = updates.get(entry.id)
        return { ...entry, ...(drift ? { drift } : {}), ...(update ? { update } : {}) }
      }),
    ]
    for (const entry of entries) {
      const problems = connections.get(entry.id)?.problems
      if (problems?.size) entry.problems = [...(entry.problems ?? []), ...problems.values()]
    }
    return entries
  }
  function restartLocal() {
    stopWatches('local')
    local?.stop()
    const link: Link = new Link({
      id: 'local', label: 'This computer', client: `${appConfig.id}-app`, clientLabel: hostname(), open: () => openLocal(socket, startLocal, dataDir),
      ...(servePages ? { features: [...PAGE_FEATURES, 'page-machines'], serve: (peer: RpcPeer) => servePagesFor(peer, servePages) } : {}),
      onEvent: (method, params) => { if (local === link) heard('local', method, params) },
    })
    local = link
    link.start()
  }
  /**
   * What this computer's daemon says of the machines it alone links to: each is one here for as long as it's listed.
   * None at all (it isn't connected now): each as it was, out of reach.
   */
  function heardOwned(list: MachineEntry[] | undefined) {
    const now = list?.filter((entry) => entry.owner !== undefined) ?? [...owned.values()].map((link): MachineEntry => ({ ...link.entry(), copied: undefined, state: 'disconnected', errorKind: 'disconnected', error: "This computer's daemon is not connected" }))
    for (const id of [...owned.keys()]) {
      if (now.some((entry) => entry.id === id)) continue
      stopWatches(id)
      owned.delete(id)
      threadsOf.delete(id)
      connection(id)
      // Gone for good, unlike one that's away: what was allowed of it goes with it.
      uiAllowed.revoke(id).catch((error: unknown) => console.error(`Forgetting what machine ${id}'s UI was allowed:`, error))
    }
    for (const entry of now) {
      const link = owned.get(entry.id)
      const before = link?.state
      if (link) link.update(entry)
      else owned.set(entry.id, new RelayedLink(() => local, entry))
      if (answers(entry)) startWatches(entry.id, owned.get(entry.id)!)
      else stopWatches(entry.id)
      if (before !== entry.state) connection(entry.id)
    }
    changed()
  }

  /** Reconnect a machine here, and the local daemon's own link there (it reaches the machines too), when it has one. */
  function restartLink(id: string) {
    if (!owned.has(id)) remotes.restart(id)
    if (local?.state === 'connected') void local.call('machine.reconnect', { id }).catch(() => {})
  }

  /**
   * The profile UIs from other machines this computer lets run in its windows, for the exact sources allowed. The
   * window hashes what a machine serves and asks; a machine has no say. The CLI allows too (`profile allow-ui`).
   */
  const uiAllowed = new UiAllowStore(dataDir)
  uiAllowed.onChange(() => {
    broadcast({ machine: APP, method: 'profileUi.allowed', params: uiAllowed.list() })
    broadcast({ machine: APP, method: 'profileUi.declined', params: uiAllowed.declinedList() })
  })
  uiAllowed.watch()

  /**
   * Each machine's threads, followed whatever the windows show: for the menu bar, the app icon and notifications; and
   * its rejected providers, for notifications.
   */
  const threadsOf = new Map<string, ThreadInfo[]>()
  const watchSubs = new Map<string, string>()
  const rejectedSubs = new Map<string, string>()
  const ownedSubs = new Map<string, string>()
  const track = (machine: string, threads: ThreadInfo[]) => {
    threadsOf.set(machine, threads)
    tracked(machine, threads)
  }
  type Watches = { link: MachineLink; client: string | undefined; timers: Set<NodeJS.Timeout>; problems: Map<string, string> }
  const connections = new Map<string, Watches>()
  function stopWatches(machine: string) {
    const watches = connections.get(machine)
    if (!watches) return
    for (const timer of watches.timers) clearTimeout(timer)
    connections.delete(machine)
    watchSubs.delete(machine)
    rejectedSubs.delete(machine)
    ownedSubs.delete(machine)
  }

  function startWatches(machine: string, link: MachineLink) {
    const client = link.hello?.client
    const previous = connections.get(machine)
    if (previous?.link === link && previous.client === client) return
    stopWatches(machine)
    const watches: Watches = { link, client, timers: new Set(), problems: new Map() }
    connections.set(machine, watches)
    const current = () => connections.get(machine) === watches && linkOf(machine) === link && answers(link.entry()) && link.hello?.client === client

    // An opening can fail while the link stays up. Retry just that RPC, never an already opened subscription.
    function follow<T>(what: string, method: string, params: unknown, subs: Map<string, string>, receive: (value: T) => void) {
      let delay = 1000
      async function open() {
        let reply: { sub: string; value: T }
        try {
          reply = await link.call(method, params) as typeof reply
        } catch (error) {
          if (!current()) return
          console.error(`${machine}: ${what} failed`, error)
          const problem = `${what} failed: ${error instanceof Error ? error.message : String(error)}. Retrying…`
          const timer = setTimeout(() => {
            watches.timers.delete(timer)
            if (current()) void open()
          }, delay)
          watches.timers.add(timer)
          delay = Math.min(delay * 2, 30_000)
          if (watches.problems.get(what) !== problem) {
            watches.problems.set(what, problem)
            changed()
          }
          return
        }
        if (!current()) return
        subs.set(machine, reply.sub)
        receive(reply.value)
        if (watches.problems.delete(what)) changed()
      }
      void open()
    }
    follow<ThreadInfo[]>('Watching threads', 'threads.watch', {}, watchSubs, (value) => track(machine, value))
    follow<ProviderRejection[] | null>('Watching sign-in failures', 'value.watch', { key: AUTH_REJECTED }, rejectedSubs, (value) => rejected(machine, value ?? []))
    if (machine === 'local') follow<MachineEntry[]>('Watching the machines of extensions', 'machines.watch', {}, ownedSubs, heardOwned)
  }
  const signIns = createSignInCatcher((machine, params) => linkOf(machine)?.call('auth.respond', params) ?? Promise.resolve())
  function heard(machine: string, method: string, params: unknown) {
    const link = linkOf(machine)
    if (!link) return
    if (method === '$machines') return changed()
    if (method === '$connection') {
      if ((params as { state: string }).state === 'connected') startWatches(machine, link)
      else stopWatches(machine)
      if (machine === 'local' && link.state !== 'connected') heardOwned(undefined)
      changed()
      connection(machine)
      return
    }
    // News of a machine only this computer's daemon links to.
    if (method === 'relay.event') {
      const relayed = params as Notifications['relay.event']
      if (owned.has(relayed.machine)) heard(relayed.machine, relayed.method, relayed.params)
      return
    }
    const own = isMainSubNotification(machine, method, params, watchSubs, rejectedSubs, ownedSubs)
    if (own === 'machines') { heardOwned((params as Notifications['machines.changed']).value); return }
    if (own === 'threads') { track(machine, (params as Notifications['threads.changed']).value); return }
    if (own === 'rejected') { rejected(machine, ((params as Notifications['value.changed']).value ?? []) as ProviderRejection[]); return }
    if (own === 'end') {
      // Answered from elsewhere from now (it fell asleep, or woke): asked again there.
      if (owned.has(machine) && answers(link.entry())) { stopWatches(machine); startWatches(machine, link) }
      return
    }
    // Another computer's sign-in: its browser redirect comes back here (sign-in-callback.ts).
    if (method === 'auth.event' && machine !== 'local') {
      const { flow, event } = params as Notifications['auth.event']
      signIns.heard(machine, flow, event)
    }
    onEvent(machine, method, params)
  }
  const threads = (machine: string) => threadsOf.get(machine) ?? []
  const working = (machine: string) => threads(machine).filter((t) => t.status.state === 'working')

  /** Tell windows how updates go, a few times a second at most: the install prints a lot. */
  let updatesQueued = false
  const publishUpdates = () => {
    if (updatesQueued) return
    updatesQueued = true
    setTimeout(() => { updatesQueued = false; changed() }, 150)
  }

  /**
   * Run a machine's own install script there (pull, install, build, restart its daemon), its output shown on the
   * machine's row as it goes, then reconnect to the new daemon. The restart interrupts agents at work there: asked
   * first, on `window` when given.
   */
  async function update(id: string, window?: BrowserWindow): Promise<{ updated: boolean }> {
    refuseOwned(id, 'updated')
    const config = store.get(id)
    if (!config) throw new RpcError(id === 'local' ? 'invalid' : 'not_found', id === 'local' ? `This computer's ${appConfig.name} is updated by hand.` : `No machine ${id}`)
    if (updates.get(id)?.state === 'running') throw new RpcError('busy', `${config.label} is updating already.`)
    const busy = working(id).length
    if (busy && !headless && !await confirm({
      type: 'warning', buttons: ['Update and Restart', 'Cancel'], defaultId: 1, cancelId: 1,
      message: `${agentsAre(busy)} working on ${config.label}`,
      detail: `Updating restarts ${appConfig.name} there: agents stop mid-turn and pick up again after. Threads and their history are kept.`,
    }, window)) return { updated: false }
    const pid = linkOf(id)?.hello?.machine.pid
    const update: MachineUpdate = { state: 'running', log: '' }
    const set = (patch: Partial<MachineUpdate>) => { updates.set(id, Object.assign(update, patch)); publishUpdates() }
    set({})
    try {
      await runUpdate(config, appConfig, { dataDir, now: busy > 0, onOutput: (text) => set({ log: (update.log + text).slice(-20_000) }) })
      // The daemon there restarted: reach the new one now, rather than when the old link notices.
      restartLink(id)
      await waitUntil(() => {
        const link = linkOf(id)
        return link?.state === 'connected' && link.hello && link.hello.machine.pid !== pid ? true : undefined
      }, 60_000, new RpcError('update_failed', `Updated, but ${config.label} did not answer again.`))
      set({ state: 'done' })
      return { updated: true }
    } catch (error) {
      set({ state: 'failed', error: error instanceof Error ? error.message : String(error) })
      throw error
    }
  }

  /** Of a machine only this computer's daemon reaches, what takes an ssh of this app's own. */
  function refuseOwned(id: string, what: string) {
    const link = owned.get(id)
    if (link) throw new RpcError('owned', `${link.label} is an extension's own: it isn't ${what} from here`, { hint: "Its extension's page has what can be done with it." })
  }

  /** The actions on machines, and on the profile UIs they serve. */
  function registerActions(router: Router<AppActionContext>) {
    router.register(defineAction({
      id: 'machine.add', title: 'Add a machine', runs: 'app', expose: ['ui', 'cli'],
      params: obj({ label: opt(str()), target: opt(str()), command: opt(str()), via: opt(str()) }),
      consentIn: machineConsent,
      run: (params) => store.add(params),
    }))
    router.register(defineAction({
      id: 'machine.edit', title: 'Change a machine', runs: 'app', expose: ['ui', 'cli'],
      params: obj({ id: str(), label: opt(str()), target: opt(str()), command: opt(str()), via: opt(str()), enabled: opt(bool()), colour: opt(int()) }),
      consentIn: machineConsent,
      async run({ id, ...patch }) {
        // This computer: only its colour is the list's.
        if (id === 'local') {
          if (Object.entries(patch).some(([key, value]) => key !== 'colour' && value !== undefined)) throw new RpcError('invalid', 'Only the colour of this computer can be changed here')
          if (patch.colour !== undefined) await store.setHereColour(patch.colour)
          return null
        }
        refuseOwned(id, 'changed')
        await store.update(id, patch as Partial<MachineConfig>)
        return null
      },
    }))
    router.register(defineAction({
      id: 'machine.remove', title: 'Remove a machine', runs: 'app', expose: ['ui', 'cli'],
      description: "One an extension made (`owner`) is deleted with what's on it, once that's brought here; `thread`: the one it belongs to, as you see it (null: none).",
      params: obj({ id: str(), thread: opt(nullable(str())) }),
      async run({ id, thread }) {
        const link = owned.get(id)
        if (link) { await local?.call('machine.delete', { id, thread: thread !== undefined ? thread : link.entry().thread ?? null }); return null }
        await store.remove(id); await uiAllowed.revoke(id); return null },
    }))
    const uiSource = obj({
      machine: str(), profile: obj({ scope: union([lit('user'), lit('project'), lit('app')]), name: str(), dir: str(), source: opt(str()), extension: opt(lit(true)) }), hash: str(),
      files: arr(obj({ path: str(), size: int() })),
    })
    router.register(defineAction({
      id: 'profile.allowUi', title: "Let a machine's profile UI run in this window", runs: 'app', expose: ['ui'],
      params: uiSource,
      async run({ machine, profile, hash, files }) {
        // This computer's own profiles are its daemon's to allow.
        if (!store.get(machine) && !owned.has(machine)) throw new RpcError('not_found', `No machine ${machine}`)
        await uiAllowed.allow({ machine, profile: profile as ProfileRef, hash, files })
        return null
      },
    }))
    router.register(defineAction({
      id: 'profile.declineUi', title: "Not now: don't ask about a machine's profile UI again until it changes", runs: 'app', expose: ['ui'],
      params: uiSource,
      async run({ machine, profile, hash, files }) {
        if (!store.get(machine) && !owned.has(machine)) throw new RpcError('not_found', `No machine ${machine}`)
        await uiAllowed.decline({ machine, profile: profile as ProfileRef, hash, files })
        return null
      },
    }))
    router.register(defineAction({
      id: 'profile.revokeUi', title: "Revoke a machine's profile UI in this app's windows", runs: 'app', expose: ['ui'],
      params: obj({ machine: str(), dir: str() }),
      async run({ machine, dir }) { await uiAllowed.revoke(machine, dir); return null },
    }))
    router.register(defineAction({
      id: 'machine.installService', title: "Keep a machine's daemon running past logout and reboot", runs: 'app', expose: ['ui', 'cli'],
      description: `Runs ${appConfig.id} daemon install there; answers what it said`,
      params: obj({ id: str() }),
      async run({ id }) {
        refuseOwned(id, 'set up')
        const config = store.get(id)
        if (!config) throw new RpcError('not_found', `No machine ${id}`)
        const said = await installServiceOn(config, appConfig, dataDir)
        // Its daemon may have been handed over to the service: reach that one, and hear whether it keeps running now.
        restartLink(id)
        return { said }
      },
    }))
    router.register(defineAction({
      id: 'machine.trust', title: 'Trust the machine answering now', runs: 'app', expose: ['ui', 'cli'],
      params: obj({ id: str() }),
      async run({ id }) { refuseOwned(id, 'trusted'); await store.forgetIdentity(id); restartLink(id); return null },
    }))
    router.register(defineAction({
      id: 'machine.reconnect', title: 'Reconnect a machine', runs: 'app', expose: ['ui', 'cli'],
      params: obj({ id: str() }),
      run({ id }) { if (id === 'local') restartLocal(); else restartLink(id); return null },
    }))
    router.register(defineAction({
      id: 'machine.login', title: 'Log in to a machine', runs: 'app', expose: ['ui', 'cli'],
      params: obj({ id: str() }),
      /** Opens a terminal where ssh may ask for what it needs, and reconnects once it has left a login behind. Headless: no terminal. */
      run({ id }) {
        refuseOwned(id, 'logged in to')
        const config = store.get(id)
        if (!config) throw new RpcError('not_found', `No machine ${id}`)
        if (headless) throw new RpcError('headless', 'No terminal is opened in headless mode')
        void loginInTerminal(config, { dataDir }).done.then((up) => { if (up) restartLink(id) })
        return null
      },
    }))
  }

  return {
    /** Link up: this computer's daemon, and every enabled machine. */
    start() { restartLocal(); remotes.follow() },
    /** The link to this computer's daemon. */
    local: () => local,
    /** What this app runs its daemon with (see `foreignParts`). */
    daemonCommand,
    linkOf, allLinks, entries, restartLocal, threads, working, update, registerActions, uiAllowed,
    /** Every machine's threads, of the machines there are links to. */
    allThreads: () => [...threadsOf].flatMap(([machine, list]) => linkOf(machine) ? list.map((thread) => ({ machine, thread })) : []),
    /** Let every link go, and stop catching sign-ins: the app is quitting. */
    stop() {
      signIns.close()
      for (const machine of connections.keys()) stopWatches(machine)
      for (const link of allLinks()) link.stop()
    },
  }
}

/**
 * Pages for this computer's daemon to drive on `peer`, its own threads' and those of the machines only it links to: each
 * `page.drive` that names a machine (`machine`) is answered as that machine's daemon's own link would have it.
 */
export function servePagesFor(peer: RpcPeer, serve: (machine: string, peer: RpcPeer) => void) {
  type Answer = (drive: PageDrive) => unknown
  const serving = new Map<string, Answer>()
  const answerOf = (machine: string): Answer => {
    const known = serving.get(machine)
    if (known) return known
    // Its half of the connection: what it's asked, what its pages tell, and when it ends.
    serve(machine, {
      handle: (_method: string, answer: Answer) => { serving.set(machine, answer) },
      notify: (method: string, event: PageEvent) => { peer.notify(method, event) },
      onClose: (listener: (reason: Error) => void) => peer.onClose(listener),
    } as unknown as RpcPeer)
    return serving.get(machine)!
  }
  peer.handle('page.drive', ({ machine = 'local', ...drive }: PageDrive & { machine?: string }) => answerOf(machine)(drive as PageDrive))
}
