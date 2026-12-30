// One connection's methods: the reads and watches a client calls (`thread.list`, `file.read`, `value.watch`, …), every
// action under its id, and extensions' methods, each looked up as it's called. Params are checked first: a malformed
// call is `invalid_params`, as an action's is. What it watches ends with it.
import { randomUUID } from 'node:crypto'
import {
  arr, bool, Channels, consentRefused, RELAY, EXTENSION_API, int, lit, num, obj, opt, paramsParser, PROTOCOL_VERSION, RpcError, str, union, unknown, type Caller, type ExtensionAbout, type JsonSchema, type KeepsRunning,
  type Json, type MachineInfo, type ThreadInfo, type Methods, type Notifications, type PageEvent, type PaneCheckpointResult, type RpcPeer,
} from '@superegotools/protocol'
import { serveSettings } from '@superegotools/settings'
import type { Clients, Via } from './clients.ts'
import type { Pages } from './pages.ts'
import { checkAnchor, checkpointsOf, writeCheckpoint } from './pane-resume.ts'
import { serveConnection, versionMismatch } from './connection.ts'
import type { ExtensionHost } from './extension-host.ts'
import type { threadFiles } from './files.ts'
import type { DaemonContext, Host } from './host.ts'
import { inProject } from './profile-writes.ts'
import type { ProfileHost } from './profile-host.ts'
import { askHome } from './away/asked.ts'
import { pipe, type Carry } from './away/carry.ts'
import type { createSynthetic } from './away/serve.ts'
import type { Relay } from './relay.ts'
import { isArchived } from './thread-archive.ts'
import type { Threads } from './threads.ts'
import type { WebUiAllowed } from './web-ui.ts'
import type { WindowImages } from './window-images.ts'

// Only the socket which started the current session can present a local editor watch.
const editorSessions = new WeakMap<Host, { owner: object; expiresAt: number; dir: string }>()
const thread = str()
const EXPOSURE = union([lit('ui'), lit('cli'), lit('outside')])
const PROFILE_REF = { scope: union([lit('user'), lit('project'), lit('app')]), name: str(), dir: str(), source: opt(str()) }
/** A UI a browser's window allows or puts off (`web.allowUi`): its machine, profile, and the hash of its sources. */
const WEB_UI = {
  machine: str(), profile: obj({ ...PROFILE_REF, extension: opt(lit(true)) }), hash: str(), files: arr(obj({ path: str(), size: int() })),
}
/** A browser's say over the UI its window runs: never passed on (`relay.as`). */
const WEB_UI_METHODS = new Set(['web.ui', 'web.allowUi', 'web.declineUi', 'web.revokeUi'])
/** A method's params, open to more: a newer client may send what an older daemon of its generation doesn't know yet. */
const params = (properties: Parameters<typeof obj>[0]) => obj(properties, { open: true })
/**
 * What each method takes. `hello` isn't checked: a client of another generation is told so (`version_mismatch`), not
 * that its hello is malformed.
 */
const PARAMS: Record<string, JsonSchema> = {
  'client.perform': params({ client: str(), action: str(), params: opt(unknown()) }),
  'relay.call': params({ machine: str(), method: str(), params: opt(unknown()) }),
  'relay.as': params({ caller: params({ from: opt(str()), extension: opt(str()) }), method: str(), params: opt(unknown()) }),
  'thread.list': params({ archived: opt(bool()), hidden: opt(bool()), snoozed: opt(bool()) }),
  'thread.archived': params({ limit: opt(int({ minimum: 0 })) }),
  'file.read': params({ thread, path: str(), base64: opt(bool()) }),
  'artifact.read': params({ thread, path: str() }),
  'file.stat': params({ thread, paths: arr(str()) }),
  'image.read': params({ thread, image: union([obj({ path: str() }), obj({ entry: num(), message: num(), block: num() })]), thumbnail: opt(bool()) }),
  'file.find': params({ thread, name: str() }),
  'file.locate': params({ thread, names: arr(str()) }),
  'file.saveEditor': params({ thread, path: str(), sub: str(), before: str(), content: str() }),
  'file.watch': params({ thread, path: str() }),
  'profile.ui': params(PROFILE_REF),
  'profile.requestAllow': params({ cwd: opt(str()), name: opt(str()) }),
  'profile.module': params({ ...PROFILE_REF, from: opt(str()), path: str() }),
  'thread.history': params({ thread, before: num(), limit: opt(num()) }),
  'thread.lastAnswer': params({ thread }),
  'home.ask': params({ name: str(), params: opt(unknown()) }),
  'thread.read': params({ thread, wait: opt(bool()) }),
  'thread.activity': params({ thread }),
  'thread.watch': params({ thread }),
  'pane.resume': params({ thread }),
  'pane.checkpoint': params({ thread, pane: str({ minLength: 1 }), anchor: unknown(), view: str({ minLength: 1, maxLength: 64 }), seq: int({ minimum: 0 }), base: opt(int({ minimum: 0 })), shows: opt(unknown()) }),
  'client.view': params({ window: opt(str({ minLength: 1, maxLength: 64 })), thread: opt(str()), drawn: opt(arr(str(), { maxItems: 64 })), visible: opt(arr(str(), { maxItems: 64 })), focused: opt(bool()) }),
  'threads.watch': params({ hidden: opt(bool()), snoozed: opt(bool()) }),
  'value.watch': params({ key: str(), scope: opt(str()) }),
  unwatch: params({ sub: str() }),
  'action.list': params({ exposure: opt(EXPOSURE) }),
  'action.run': params({ id: str(), params: opt(unknown()), exposure: opt(EXPOSURE) }),
  // Each extension is anyone's JSON, taken as far as it reads (see the extension host's declare).
  'extension.declare': params({ extensions: arr(unknown()) }),
  'extension.inspect': params({ thread: opt(str()) }),
  // Anyone's JSON too, taken as far as it reads (see the extension host's uiProblems).
  'extension.uiProblems': params({ extensions: unknown(), profiles: unknown() }),
  'web.ui': params({}),
  'web.allowUi': params(WEB_UI),
  'web.declineUi': params(WEB_UI),
  'web.revokeUi': params({ machine: str(), dir: opt(str()) }),
}
const parsers = new Map(Object.entries(PARAMS).map(([method, schema]) => [method, paramsParser(method, schema)]))

export type Served = {
  host: Host
  machine: MachineInfo
  /** Whether this daemon outlives a logout, for hello. */
  keepsRunning(): KeepsRunning
  clients: Clients
  pages: Pages
  relay: Relay
  extensions: ExtensionHost
  profiles: ProfileHost
  threads: Threads
  files: ReturnType<typeof threadFiles>
  images: WindowImages
  outsideMayStart(): boolean
  /** The threads only here: being started elsewhere, or kept once their machine was gone. Listed with this machine's own, and answered for. */
  away: ReturnType<typeof createSynthetic>
  /** The pages other machines' daemons drive in the apps connected here. */
  carry: Carry
  /** What each browser's window lets run of other machines' UI (web-ui.ts). */
  webUi: WebUiAllowed
}

/** Serve one connection: its methods registered on `peer`, until the returned cleanup, as it disconnects. */
export function serveClient(peer: RpcPeer, { via, hangUp }: { via?: Via; hangUp?: () => void }, served: Served): () => void {
  const { host, machine, clients, pages, relay, extensions, profiles, threads, files, images, webUi, away, carry } = served
  const { options, settings, router, values } = host
  const subs = new Map<string, () => unknown>()
  const connection = serveConnection(peer, { ...(hangUp ? { hangUp } : {}) })
  const notify = <N extends keyof Notifications>(event: N, params: Notifications[N]) => peer.notify(event, params)
  let client = 'client'
  const self = clients.add(peer, via)
  /** Who dispatched, for the action log: this connection, for `caller`. */
  const by = (caller: Caller) => { const info = clients.get(self); return info && { id: info.id, kind: info.kind, label: info.label, ...(caller.from ? { from: caller.from } : {}) } }
  /** The thread whose agent's shell this client runs in, as its hello said: what it does is that agent's, not the user's. */
  let from: string | undefined
  /** Who this connection's own calls are for. */
  const desktop = {}
  // A desktop hello is self-reported. Only the connection that actually passed native confirmation
  // may carry an editor save, and only for its own live file watch. Never through action.run/file.write.
  const editors = new Map<string, { thread: string; file: string }>()
  let local = false
  const own = (): Caller => from ? { from } : local ? desktop : {}
  const relayed = relay.connect((machine, method, params) => notify('relay.event', { machine, method, params }))
  /** A new watch's id: it lasts until unwatched, or the connection ends. */
  const sub = () => randomUUID()
  /**
   * The browser a `web.ui`, `web.allowUi`… call is from: its window's own say over what UI runs in it, as the device
   * it's paired as.
   * Never a thread's shell's or an extension's, nor anything but a web connection's.
   */
  const deviceOf = (caller: Caller): string => {
    const device = via?.device
    if (!device) throw new RpcError('unsupported', "Only a browser's window keeps the UI it allows here: the desktop app keeps its own")
    if (caller.from || caller.extension) throw consentRefused("Let a machine's profile UI run in this window")
    return device
  }
  /** One of the other machines this daemon reaches: only their UI is a window's to allow (its own profiles keep its rules). */
  const reached = (id: string) => {
    if (id === 'local' || !relay.entries().some((m) => m.id === id)) throw new RpcError('not_found', `No machine ${id}`)
  }
  // Its device's lists, as any of its windows changes them.
  const offWebUi = via?.device ? webUi.onChange((device, lists) => { if (device === via.device) notify('web.uiChanged', lists) }) : () => {}
  // Reads and watches; every intent is an action, served below under its id. Each call is for a caller: the
  // connection's own, or one another machine passes on (`relay.as`).
  const handlers: Record<string, (params: any, caller: Caller) => unknown> = {
    async hello({ version, client: name, label, from: thread, features }: Methods['hello']['params']) {
      if (editorSessions.get(host)?.owner === desktop) editorSessions.delete(host)
      if (version !== PROTOCOL_VERSION) throw versionMismatch(options.app, machine.hostname, version)
      if (typeof name === 'string') client = name
      from ??= typeof thread === 'string' && thread ? thread : undefined
      // What it offers back: an agent's own command line hosts nothing.
      const offers = !from && Array.isArray(features) ? features.filter((f): f is string => typeof f === 'string') : undefined
      clients.hello(self, client, typeof label === 'string' ? label : undefined, from, offers)
      pages.appeared(self)
      carry.appeared(self)
      // What runs this daemon (its paths) is for a client on this computer, to tell whose install it is: not another
      // computer's, nor a browser's.
      const info = clients.get(self)
      const { command, ...rest } = machine
      const here = info?.via === 'socket' && !info.elsewhere
      local = here && name === `${options.app.id}-app` && label === host.machine.hostname
      return {
        version: PROTOCOL_VERSION, ...extensions.offer(), api: EXTENSION_API, machine: { ...(here && command ? { ...rest, command } : rest), keepsRunning: served.keepsRunning() }, client: self,
        methods: [...new Set([...peer.methods, ...router.list().map((a) => a.id), ...extensions.methodIds()])],
      }
    },
    async 'clients.watch'() {
      const id = sub()
      subs.set(id, clients.watch((value) => notify('clients.changed', { sub: id, value })))
      return { sub: id, value: clients.list() }
    },
    async 'client.perform'({ client: target, action, params }: Methods['client.perform']['params']) {
      clients.perform(self, target, action, params)
      return null
    },
    async 'machines.watch'() {
      const id = sub()
      subs.set(id, relay.watch((value) => notify('machines.changed', { sub: id, value })))
      return { sub: id, value: relay.entries() }
    },
    // A process on this machine asks the computer whose machine this is: over the socket here, never for another machine,
    // a browser, or the daemon that has it.
    'home.ask': (question: Methods['home.ask']['params'], caller) => {
      const info = clients.get(self)
      const daemon = `${options.app.id}-daemon`
      if (caller.extension || info?.via !== 'socket' || info.elsewhere || info.kind === daemon) throw new RpcError('denied', 'Only a process on this machine asks the computer it belongs to')
      return askHome(clients, daemon, question)
    },
    'relay.call': ({ machine: target, method, params }: Methods['relay.call']['params'], caller) => relayed.call(target, method, params, caller),
    // A daemon passing its own client's call on: for that client, never more than this connection may.
    'relay.as': ({ caller: given, method, params }: Methods['relay.as']['params']) => {
      if (method === 'relay.as' || method === 'hello' || method === 'home.ask' || method === 'profile.requestAllow' || WEB_UI_METHODS.has(method) || method === 'ping' || method.startsWith('ch.')) throw new RpcError('invalid', `${method} isn't passed on`)
      const run = lookup(method)
      if (!run) throw new RpcError('unknown_method', `Unknown method ${method}`)
      const caller: Caller = { ...own(), ...(given.from && !from ? { from: given.from } : {}), ...(given.extension ? { extension: given.extension } : {}) }
      return run(params, caller)
    },
    'thread.list': async ({ archived, hidden, snoozed }: Methods['thread.list']['params']) => [
      ...(hidden || snoozed ? [] : away.list({ archived: Boolean(archived) })),
      ...await threads.list({ archived: Boolean(archived), hidden: Boolean(hidden), snoozed: Boolean(snoozed) }),
    ],
    async 'thread.archived'({ limit }: Methods['thread.archived']['params']) {
      const own = await threads.archived({ limit })
      const kept = away.list({ archived: true })
      if (!kept.length) return own
      const when = (thread: ThreadInfo) => thread.archivedAt ?? thread.activeAt
      return { threads: [...own.threads, ...kept].sort((a, b) => when(b) - when(a)).slice(0, limit), total: own.total + kept.length }
    },
    'agent.models': async () => {
      const agents = await extensions.agentMenus()
      return { ...host.agent.catalog(), ...(agents.length ? { agents } : {}) }
    },
    'setup.probe': () => host.agent.probe(),
    'model.test': ({ model }: Methods['model.test']['params']) => host.agent.test(model),
    'file.read': ({ thread: id, path, base64 }: Methods['file.read']['params']) => files.read(id, path, base64),
    'artifact.read': async ({ thread: id, path }: Methods['artifact.read']['params']) => ({ content: (await files.artifact(id, path)).toString('base64') }),
    // Which version of each file there is, without its bytes: what the window checks its images against.
    'image.read': ({ thread: id, image, thumbnail }: Methods['image.read']['params']) => images.read(id, image, Boolean(thumbnail)),
    'file.stat': async ({ thread: id, paths }: Methods['file.stat']['params']) => ({ files: await files.stat(id, paths) }),
    'file.find': ({ thread: id, name }: Methods['file.find']['params']) => files.find(id, name),
    'file.locate': async ({ thread: id, names }: Methods['file.locate']['params']) => ({ found: await files.locate(id, names) }),
    // A profile's UI is its code too: served only for a real profile folder, and only once it is allowed.
    'profile.ui': (ref: Methods['profile.ui']['params']) => profiles.ui(ref),
    'profile.module': ({ from, path, ...ref }: Methods['profile.module']['params']) => profiles.module(ref, from, path),
    // Its thread is this connection's to say (its hello), never a param; the request goes as the connection does.
    async 'profile.requestAllow'({ cwd, name }: Methods['profile.requestAllow']['params'], caller) {
      const info = clients.get(self)
      if (!caller.from || info?.via !== 'socket' || info.elsewhere) throw new RpcError('denied', "Only an agent's shell on this machine asks the user to allow a profile")
      const id = String(Number(caller.from))
      // Held before anything is awaited: a connection gone meanwhile leaves no card behind.
      const waiting = sub()
      const stop = new AbortController()
      subs.set(waiting, () => stop.abort())
      try {
        if (isArchived((await threads.get(id)).meta)) throw new RpcError('invalid', 'This thread is archived: nobody would see it ask')
        return await profiles.requestAllow(id, { ...(cwd ? { cwd } : {}), ...(name ? { name } : {}) }, stop.signal)
      } finally {
        subs.delete(waiting)
      }
    },
    'thread.history': ({ thread: id, before, limit }: Methods['thread.history']['params']) => threads.history(id, before, limit),
    'thread.lastAnswer': async ({ thread: id }: Methods['thread.lastAnswer']['params']) => ({ text: (await threads.lastAnswer(id)) ?? null }),
    // Where a thread's panes were left (pane-resume.ts): read as a window first shows them, written as the user's place
    // in one settles. The user's alone: an agent's shell or an extension doesn't move where they come back to.
    async 'pane.resume'({ thread: id }: Methods['pane.resume']['params'], caller) {
      // An agent's shell reads its own thread's at most: another's places (a saved line's text) aren't its.
      if (caller.from && caller.from !== id) throw new RpcError('denied', "Where another thread's panes were left is the user's, not this agent's")
      return checkpointsOf((await threads.get(id)).meta)
    },
    async 'pane.checkpoint'(write: Methods['pane.checkpoint']['params'], caller) {
      if (caller.from || caller.extension) throw new RpcError('denied', "Where a pane was left is the user's: written by their window, not an agent or an extension")
      checkAnchor(write.anchor as Json)
      const kind = (await threads.get(write.thread)).meta.panes?.find((p) => p.id === write.pane)?.kind
      const replaces = (kind ? extensions.panesOf(write.thread).find((k) => k.kind === kind)?.resume?.replaces : undefined) ?? []
      let result: PaneCheckpointResult = { taken: false, why: 'closed' }
      await threads.updateMeta(write.thread, (meta) => { result = writeCheckpoint(meta, { ...write, anchor: write.anchor as Json }, replaces) })
      return result
    },
    // What this window shows beside a thread of this machine's now, as it settles (clients.ts): where acts in panes go.
    'client.view'(view: Methods['client.view']['params'], caller) {
      // A window's alone: an agent's shell saying it has the user would be asked the user's panes.
      if (caller.from || caller.extension) throw new RpcError('denied', "What a window shows is the window's to say, not an agent's or an extension's")
      clients.view(self, view)
      return null
    },
    'thread.activity': async ({ thread: id }: Methods['thread.activity']['params']) => ({ activity: (await threads.activity(id)) ?? null }),
    // A wait ends with the connection: held as a watch is, so its close stops it.
    async 'thread.read'({ thread: id, wait }: Methods['thread.read']['params']) {
      const waiting = sub()
      const stop = new AbortController()
      subs.set(waiting, () => stop.abort())
      try {
        return await threads.read(id, { wait: Boolean(wait), signal: stop.signal })
      } finally {
        subs.delete(waiting)
      }
    },
    async 'thread.watch'({ thread: id }: Methods['thread.watch']['params']) {
      const watching = sub()
      // Held before the watch starts, so one that ends at once (its thread cleared meanwhile) still says so. Its end
      // is told on the next turn, never before the answer that tells the client its sub.
      let stop: (() => void) | undefined
      subs.set(watching, () => stop?.())
      try {
        const watch = await threads.watchTranscript(id, (ops) => notify('watch.ops', { sub: watching, ops }), (reason) => {
          if (subs.delete(watching)) setImmediate(() => notify('watch.end', { sub: watching, reason }))
        })
        stop = watch.stop
        // Stopped meanwhile (the connection closed): nobody will stop it later.
        if (!subs.has(watching)) watch.stop()
        return { sub: watching, value: watch.value }
      } catch (error) {
        subs.delete(watching)
        throw error
      }
    },
    async 'threads.watch'({ hidden = false, snoozed = false }: Methods['threads.watch']['params']) {
      const id = sub()
      const prefix = `{"jsonrpc":"2.0","method":"threads.changed","params":{"sub":${JSON.stringify(id)},"value":`
      // Those only here come before this machine's own: joined as text, as its own list is written once for every watcher.
      const only = () => hidden || snoozed ? [] : away.list({ archived: false })
      let own = '[]'
      const tell = () => {
        if (!subs.has(id)) return
        const more = only()
        peer.notifyRaw(`${prefix}${more.length ? `${JSON.stringify(more).slice(0, -1)}${own === '[]' ? '' : ','}${own.slice(1)}` : own}}}\n`)
      }
      const { value, stop } = await threads.watchList({ hidden: Boolean(hidden), snoozed: Boolean(snoozed) }, (_next, json) => { own = json; tell() })
      own = JSON.stringify(value)
      const off = hidden || snoozed ? undefined : away.onChange(tell)
      subs.set(id, () => { off?.(); return stop() })
      return { sub: id, value: [...only(), ...value] }
    },
    'settings.watch': serveSettings(settings, (params) => notify('settings.changed', params), subs)['settings.watch'],
    async 'file.saveEditor'({ thread, path, sub, before, content }: { thread: string; path: string; sub: string; before: string; content: string }, caller) {
      const watch = editors.get(sub)
      const session = editorSessions.get(host)
      if (caller !== desktop || session?.owner !== desktop || watch?.thread !== thread) return false
      const file = await files.resolve(thread, path)
      const active = host.allowances.development
      const cwd = host.mounted.get(thread)?.meta.cwd
      if (editorSessions.get(host) !== session || !active || session.dir !== active.dir || session.expiresAt !== active.expiresAt ||
          editors.get(sub) !== watch || watch.file !== file || !cwd || !inProject(active, cwd, file)) return false
      await host.allowances.verifiedWrite(file, before, content, () => files.write(thread, file, content))
      return true
    },
    async 'file.watch'({ thread: id, path }: Methods['file.watch']['params'], caller) {
      const watching = sub()
      const { file, content, stop } = await files.watch(id, path, (content) => notify('file.changed', { sub: watching, content }))
      const editor = caller === desktop && /[\\/]\.superego[\\/]profiles[\\/]/.test(file)
      if (editor) editors.set(watching, { thread: id, file })
      subs.set(watching, () => { editors.delete(watching); stop() })
      return { sub: watching, content, ...(editor ? { editor: true } : {}) }
    },
    'value.watch': ({ key, scope }: Methods['value.watch']['params']) => {
      const id = sub()
      const { value, stop } = values.watch(key, scope, (value) => notify('value.changed', { sub: id, key, value }))
      subs.set(id, stop)
      return { sub: id, value }
    },
    async unwatch({ sub }: Methods['unwatch']['params']) {
      const stop = subs.get(sub)
      subs.delete(sub)
      await stop?.()
      return null
    },
    /** Every action here, as data: id, title, params schema, who may run it; given `exposure`, those it may run now. */
    'action.list': async ({ exposure }: Methods['action.list']['params']) => router.list(exposure).filter((a) => exposure !== 'outside' || a.id !== 'thread.start' || served.outsideMayStart()),
    /** Run an action by id, as `exposure` (the command line passes `cli`); params may be strings to coerce. */
    'action.run': ({ id, params, exposure }: Methods['action.run']['params'], caller) =>
      router.dispatch(id, params, { ...ctx(caller), ...(exposure ? { exposure } : {}) }, { source: exposure ?? caller.extension ?? client, client: by(caller), ...(exposure ? { exposure } : {}), ...caller }),
    /** The newest dispatches on this machine, oldest first. */
    'action.log': async () => router.log(),
    /** The window's extensions, as each declares itself: those without a daemon half become known here (see declare). */
    'extension.declare': async ({ extensions: abouts }: { extensions: ExtensionAbout[] }) => { extensions.declare(abouts); return null },
    'extension.inspect': ({ thread }: Methods['extension.inspect']['params']) => extensions.inspect(thread),
    'web.ui': async (_params: Methods['web.ui']['params'], caller) => webUi.lists(deviceOf(caller)),
    async 'web.allowUi'(entry: Methods['web.allowUi']['params'], caller) { const device = deviceOf(caller); reached(entry.machine); await webUi.set(device, entry, 'allowed'); return null },
    async 'web.declineUi'(entry: Methods['web.declineUi']['params'], caller) { const device = deviceOf(caller); reached(entry.machine); await webUi.set(device, entry, 'declined'); return null },
    async 'web.revokeUi'({ machine: id, dir }: Methods['web.revokeUi']['params'], caller) { await webUi.revoke(deviceOf(caller), id, dir); return null },
    /** What this window's UI halves say is wrong with the extensions here, for `extension.inspect`, while it's connected. */
    'extension.uiProblems': async (said: Methods['extension.uiProblems']['params']) => { extensions.uiProblems(self, said); return null },
  }
  const ctx = (caller: Caller): DaemonContext => ({ ...(caller === desktop ? { localDesktop: true } : {}), notify: (event, params) => notify(event as keyof Notifications, params as never), source: caller.extension ?? client, ...(caller.extension ? { by: caller.extension } : {}), ...(caller.from ? { from: caller.from } : {}) })
  const open = (method: string, handler: (params: any, caller: Caller) => unknown) => {
    const parse = parsers.get(method)
    return (params: unknown, caller: Caller) => {
      if (host.state.restarting && method !== 'hello') throw new RpcError('restarting', 'The daemon is restarting. Try again in a moment.')
      clients.touch(self)
      const resolved = connection.resolve(method, params)
      const parsed = parse ? parse(resolved) : resolved
      const theirs = away.answer(method, parsed, caller)
      if (theirs) return router.has(theirs.id) ? router.track(theirs.id, theirs.params, caller.extension ?? client, theirs.answer, { client: by(caller) }) : theirs.answer()
      const result = handler(parsed, caller)
      if (caller === desktop && (method === 'profile.develop' || (method === 'action.run' && (parsed as { id: string }).id === 'profile.develop'))) {
        return Promise.resolve(result).then((session) => {
          if (session) {
            const { dir, expiresAt } = session as { dir: string; expiresAt: number }
            editorSessions.set(host, { owner: desktop, dir, expiresAt })
          } else editorSessions.delete(host)
          return session
        })
      }
      return result
    }
  }
  /**
   * A method by its name: a read or watch, an action under its id, or an extension's method, looked up as it's called,
   * so a profile's registered since this connection opened are there too.
   */
  function lookup(method: string): ((params: unknown, caller: Caller) => unknown) | undefined {
    if (Object.hasOwn(handlers, method)) return open(method, handlers[method]!)
    if (router.has(method)) return open(method, (params, caller) => router.dispatch(method, params, ctx(caller), { source: caller.extension ?? client, client: by(caller), ...caller }))
    const read = extensions.method(method)
    return read && open(method, read)
  }
  const disconnect = extensions.connect(peer)
  for (const method of Object.keys(handlers)) { const run = lookup(method)!; peer.handle(method, (params) => run(params, own())) }
  peer.handleOthers((method) => { const run = lookup(method); return run && ((params) => run(params, own())) })
  // What a page this client hosts did, for the session driving it.
  const offPageEvents = peer.on('page.event', (event: PageEvent) => { if (!carry.event(self, event)) pages.event(self, event) })
  // A stream to a machine this daemon reaches: a terminal there, a page's localhost.
  Channels.of(peer).accept(RELAY, async (channel, { machine: target, kind, params }: { machine?: unknown; kind?: unknown; params?: unknown }) => {
    // An agent's shell has its own machine's; another's terminal isn't its to type in.
    if (from) throw new RpcError('denied', "A stream to another machine is a window's to open, not an agent's")
    if (typeof target !== 'string' || typeof kind !== 'string') throw new RpcError('invalid', 'A relayed channel names its machine and kind')
    pipe(channel, await relay.channel(target, kind, params))
  })
  return () => {
    offWebUi()
    disconnect()
    connection.close()
    offPageEvents()
    pages.gone(self)
    carry.gone(self)
    extensions.uiProblems(self, undefined)
    clients.remove(self)
    relayed.close()
    for (const stop of subs.values()) void stop()
    subs.clear()
  }
}
