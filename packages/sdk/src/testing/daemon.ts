// A real daemon for a test, in a folder of its own: your extensions set up as the app's, or your profile copied in as
// this machine's user profile, and a scripted model that answers each turn as you wrote it. Close it after.
import { cp, mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import type { Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { applyImmutable, type Op } from '@earendil-works/chord/delta'
import { machineHub, MachineStore } from '@superegotools/client'
import { connectSocket, listen, openDaemon, type DaemonExtension, type LoginEnv, type MachineReach } from '@superegotools/daemon'
import { defineApp, envName, extensionSwitch, PROTOCOL_VERSION, RpcError, type AppConfig, type ExtensionManifest, type ExtensionsReport, type Hello, type Json, type MachineEntry, type Methods, type MachineInfo, type Notifications, type PageCapture, type PageCaptureRequest, type PageDrive, type ProfileRef, type RpcPeer, type ThreadInfo } from '@superegotools/protocol'
import { APP_PROFILES_DIR } from '@superegotools/profiles'
import type { Turn } from './model.ts'

/** What `testDaemon` sets up: your extensions or your profile, and the model's script. */
export type TestDaemonOptions = {
  /** Extensions set up as the app's own (bundled), for the daemon's life: on, an experimental one too. */
  extensions?: DaemonExtension[]
  /**
   * A profile: its folder (copied, so edits in the test don't touch yours), or its files by path (`{ 'profile.ts': … }`).
   * It's this machine's user profile `profileName`, and threads start with it.
   */
  profile?: string | Record<string, string>
  /** Its name: `default` unless given. */
  profileName?: string
  /**
   * The model's turns, one per request, in order; after the last, it says it ran out. `'echo'`: a model that answers
   * every request with the last user message, for as many turns as it's asked (a side call to the thread's model too).
   */
  model?: Turn[] | 'echo'
  /** The daemon's data folder: a new one in tmp unless given (made if it isn't there; `restart` keeps it). */
  dataDir?: string
  /** How long a setup may take (15s in the app): shorter, to test one that hangs. */
  setupTimeout?: number
  /** The port sign-in pages send the browser back to (the app's `callbackPort`): a free one, to test a sign-in. */
  callbackPort?: number
  /** How long each extension's `agentParts` may take at a send (5s in the app): longer, for a slow one under test. */
  agentPartsLimit?: number
  /** How long a mention resolver may take at a send (2s in the app): shorter, to test one that hangs. */
  mentionLimit?: number
  /**
   * A Superego app connected to it that takes stills of pages (`superego.pages.capture`): `capture` answers each, given
   * the thread and what was asked (its size filled in), as the app would after its rules. Without it, no app is open,
   * and a still can't be taken (`no_page`).
   *
   *   testDaemon({ profile, pages: { capture: (thread, { width, height }) => ({ data: PNG, mimeType: 'image/png', width, height, url }) } })
   */
  pages?: { capture(thread: string, request: PageCaptureRequest): PageCapture | Promise<PageCapture> }
  /**
   * Other test daemons it reaches, as the Mac's daemon reaches workbox: each a machine in its `machines.json` (named
   * `label`), linked before `testDaemon` answers, its link id from `reached(label)`. Its extensions' `superego.machines`
   * call them; git reaches their folders directly (`machines.git`: on this computer, no ssh). Followed across either's
   * `restart`.
   *
   *   const box = await testDaemon({ extensions: [threadReports] })
   *   const mac = await testDaemon({ extensions: [lead], reaches: [{ label: 'box', daemon: box }] })
   *   await mac.call('relay.call', { machine: mac.reached('box'), method: 'thread.list', params: {} })
   */
  reaches?: { label: string; daemon: TestDaemon }[]
  /**
   * The test daemon that is the machine at an ssh target your extension adds with a `kind` (`superego.machines.add`): it's
   * linked to there as over ssh, when your extension says it runs (`machines.own`'s `look`), and git reaches its folders.
   * `linked`, each target as it's reached for: nothing may be while the machine is stopped (that daemon `close`d).
   *
   *   const vm = await testDaemon()
   *   const mac = await testDaemon({ extensions: [vms], owned: (target) => target === 'me@vm-1' ? vm : undefined })
   */
  owned?(target: string): TestDaemon | undefined
  linked?(target: string): void
  /**
   * Extensions loaded on request, as the app has them (ExtensionAbout.load): a thread's agent gets a non-core one's
   * tools and instructions once it calls `load_extension`. Unset, every one is loaded from a thread's start, as for
   * any scripted model, so turns can call any tool.
   */
  onRequest?: boolean
  /**
   * What reading the user's login shell finds (`superego.loginEnv()`): `{ env }`, or `{ error }` for a shell that
   * didn't answer. Unset, an empty environment.
   */
  loginEnv?: () => Promise<LoginEnv>
}

/**
 * A live value as a test follows it: what it is now, every value it took, and a wait for one. It follows the value
 * across `restart`: what the restarted daemon says goes on into `value` and `seen`.
 *
 *   const queue = await daemon.watch<Build[]>('builds.queue', { scope: thread.id })
 *   await queue.until((builds) => builds.length === 2, 'two builds queued')
 *   expect(queue.seen[0]).toEqual([])
 */
export type Watched<T> = {
  readonly value: T
  readonly seen: T[]
  /**
   * Wait until `check` holds for the value: tried now, then as each value comes in (`check` reads only the value it's
   * given). The value then; `timeout` (15s unless given) without one fails with `what` and the value last seen.
   */
  until(check: (value: T) => boolean, what?: string, timeout?: number): Promise<T>
  stop(): Promise<void>
}

/** A thread, by its id or as the daemon gave it (`ThreadInfo`). */
export type ThreadRef = string | { id: string }

/** A tool call a thread made, as its transcript has it: what the agent asked, and how it went (no `result`: still running). */
export type ToolCall = {
  id: string
  name: string
  args: Record<string, unknown>
  /** `text`: what the model was told (an error's message, when `isError`), its text parts joined. */
  result?: { isError: boolean; text: string }
}

/**
 * A daemon running for a test, and a client of it: start threads, send them messages, watch values, run actions. The
 * handle stays good across `restart`: its connection, `peer` and watches follow the new daemon.
 */
export type TestDaemon = {
  /** The app it runs as: its own id, so its environment, and the names it gives (branches, `.<id>` folders), are its own. */
  app: AppConfig
  /** Its data folder: a temporary one unless given, so each extension's `superego.dir` (`<dataDir>/extensions/<name>`) is the test's own. */
  dataDir: string
  /** The folder agents share (`<dataDir>/agents`): skills in `skills/`. */
  agentsDir: string
  /** The profile's folder there (the copy), if it was given one. */
  profileDir: string | undefined
  /** The profile its threads start with, as a thread's `profile` says it: what `mountUi` takes it as, unless given another. */
  profile: ProfileRef | undefined
  /** What it said at `hello`, kept current: its protocol features. */
  readonly features: string[]
  /** The extensions set up there, each at its version. */
  readonly extensions: ExtensionManifest[]
  /** The socket it listens on (a new one after `restart`): for a `superego` command line to reach it (`<APPID>_SOCKET`). */
  readonly socket: string
  /** The connection, to call anything a client can (open a channel: `Channels.of(daemon.peer)`): the new one after `restart`. */
  readonly peer: RpcPeer
  /** Another client's connection (said hello), as a second window's: closed with the daemon (or a restart), or by `close()` before. */
  connect(): Promise<{ peer: RpcPeer; close(): void }>
  /** Call a method, as a client would (`thread.list`, an extension's `<name>.<method>`). */
  call<T = unknown>(method: string, params?: unknown): Promise<T>
  /** The link id it knows a daemon it reaches by (`reaches`' `label`): for `relay.call`, `superego.machines.call`. */
  reached(label: string): string
  /**
   * Run an action by id, as the window would. It goes as an `action.run` call (so a `fakeMachine`'s `calls` list it as
   * `{ method: 'action.run', params: { id, params } }`).
   *
   *   await daemon.dispatch('builds.cancel', { thread: thread.id })
   */
  dispatch<T = unknown>(id: string, params?: Record<string, unknown>): Promise<T>
  /**
   * Set one of an extension's secrets (a `secret` setting, by its key), as the user does in Settings; `null` clears it.
   * Its extension reads it with `superego.secrets.get(key)`. A test daemon keeps secrets in its data folder (encrypted),
   * never in your keychain.
   *
   *   await daemon.setSecret('email.token', 'fmu1-test')
   */
  setSecret(key: string, value: string | null): Promise<void>
  /**
   * Start a thread (with the profile, if there is one); with a prompt, sent and waited out.
   *
   *   const thread = await daemon.thread('Queue a lint')   // the model's script ran; its info once idle
   *   const empty = await daemon.thread()                 // started, nothing sent
   */
  thread(prompt?: string, options?: { cwd?: string; profile?: string; title?: string }): Promise<ThreadInfo>
  /** Send a thread a message and wait for its run to end. */
  send(thread: ThreadRef, text: string): Promise<ThreadInfo>
  /**
   * Wait until a thread's run ended and no message waits its turn (or it's waiting on the user): its info then. It
   * follows the thread's own notifications (its run and queue as one), so a message just sent is never missed. A run
   * is given a minute: one that starts an agent's own program (Claude Code) or a few processes takes that long on a busy
   * machine. The test's own timeout (20s unless given) still bounds it.
   */
  idle(thread: ThreadRef): Promise<ThreadInfo>
  /** A thread as the daemon lists it now (snoozed, archived or hidden too). */
  info(thread: ThreadRef): Promise<ThreadInfo>
  /**
   * Wait until `check` holds for a thread as the daemon lists it (`info`), tried now and again as the thread changes:
   * its run, its queue, its transcript, what it's called, snoozed or archived, and what's said of it (blocked, facts).
   * Its info then. A timeout (15s unless given) fails with `what` and the info last seen. `check` may read more than
   * the info (its transcript, say): it's tried with each change to the thread.
   *
   *   await daemon.waitFor(thread, (info) => info.snoozed?.until === when, 'snoozed till then')
   *   await daemon.waitFor(lead, async () => (await daemon.transcript(lead)).includes('Noted.'), 'the lead told')
   */
  waitFor(thread: ThreadRef, check: (info: ThreadInfo) => boolean | Promise<boolean>, what?: string, timeout?: number): Promise<ThreadInfo>
  /**
   * What extensions say about a thread (`superego.facts`), by extension name: `{}` when none say anything.
   *
   *   expect((await daemon.facts(thread)).worktrees).toEqual({ branch: 'superego/fix-it' })
   */
  facts(thread: ThreadRef): Promise<Record<string, Json>>
  /**
   * The tool calls a thread made, in order, each with its args and how it went: what the agent asked, without
   * digging in the transcript.
   *
   *   const [call] = await daemon.toolCalls(thread)
   *   expect(call).toMatchObject({ name: 'enqueue', args: { what: 'lint' }, result: { isError: false, text: 'Queued lint' } })
   */
  toolCalls(thread: ThreadRef): Promise<ToolCall[]>
  /** A thread's transcript, its entries as JSON text: to look for what was said and what tools answered (`toolCalls` for its calls). */
  transcript(thread: ThreadRef): Promise<string>
  /**
   * Follow a live value (`scope`: one thread's, by its id). It goes on across `restart`.
   *
   *   const queue = await daemon.watch<Build[]>('builds.queue', { scope: thread.id })
   *   await queue.until((builds) => builds[0]?.state === 'done')
   */
  watch<T = Json>(key: string, options?: { scope?: string }): Promise<Watched<T>>
  /** Change a file of the profile's copy (`''` removes it). The daemon loads it with the next turn, or `reload()`. */
  edit(path: string, content: string): Promise<void>
  /** Load the profile again now, as the next turn would; resolves once it's set up (or failed: rejects with why). */
  reload(): Promise<void>
  /**
   * Wait until `check` holds (true, or a promise of true), trying every 25ms; a timeout fails with `what`. For a thread,
   * `waitFor` (tried as it changes); for a live value, its `watch`'s `until`.
   *
   *   await daemon.until(async () => (await daemon.toolCalls(thread)).length === 2, 'both calls', 5_000)
   */
  until(check: () => boolean | Promise<boolean>, what?: string, timeout?: number): Promise<void>
  /**
   * Stop it and start it again on the same folder (threads, state and the profile kept), with a new script (the echo
   * model stays). `whileStopped` runs between: what changes while no daemon runs (a branch merged by hand). This handle
   * goes on working (it's the one returned): its calls, watches and a window over it (`mountUi`) reach the new daemon.
   *
   *   await daemon.restart({ model: [say('Back.')] })
   *   expect((await daemon.send(thread, 'Still there?')).status.msg).toBe('Back.')
   */
  restart(options?: { model?: Turn[] | 'echo'; whileStopped?: () => unknown }): Promise<TestDaemon>
  /** Stop it, and remove its folder (unless it was given one). */
  close(): Promise<void>
}

let opened = 0
/** How long a thread's run may take (`idle`, `send`). */
const RUN_LIMIT = 60_000

/** A daemon closing or restarting: it's `stopping`; restarted, then `started` again (on a new connection). */
type Restarting = (phase: 'stopping' | 'started') => unknown
/** Who's told of each daemon's stops and starts: a window over it, which follows it as the app follows a daemon reconnecting. */
const restarted = new WeakMap<TestDaemon, Set<Restarting>>()
/** Be told as `daemon` closes or restarts (awaited), until the function returned is called. */
export function onRestart(daemon: TestDaemon, tell: Restarting): () => void {
  const set = restarted.get(daemon)
  if (!set) return () => {}
  set.add(tell)
  return () => { set.delete(tell) }
}

/** The id of a thread given either way. */
const idOf = (thread: ThreadRef) => typeof thread === 'string' ? thread : thread.id

/** One daemon process's worth: what a restart replaces. */
type Running = {
  peer: RpcPeer
  hello: Hello
  socket: string
  others: Set<{ destroy(): void }>
  stop(): Promise<void>
}

/**
 * A real daemon for a test, in a folder of its own: your extensions set up as the app's, or your profile copied in as
 * this machine's user profile, and a scripted model that answers each turn as you wrote it. Close it after.
 *
 *   const daemon = await testDaemon({ profile: here, model: [callTool('enqueue', { what: 'lint' }), say('Queued.')] })
 *   const thread = await daemon.thread('Queue a lint')
 *   expect(await daemon.toolCalls(thread)).toMatchObject([{ name: 'enqueue', result: { text: 'Queued lint' } }])
 *   await daemon.close()
 */
export async function testDaemon(options: TestDaemonOptions = {}): Promise<TestDaemon> {
  const given = Boolean(options.dataDir)
  const dataDir = options.dataDir ?? await mkdtemp(join(tmpdir(), 'superego-test-'))
  await mkdir(dataDir, { recursive: true })
  const name = options.profileName ?? 'default'
  let profileDir: string | undefined
  if (options.profile !== undefined) {
    profileDir = join(dataDir, 'profiles', name)
    // On a folder given again (a test's own restart): the copy (and any edits to it) stays.
    const there = await readdir(profileDir).then(() => true, () => false)
    if (!there) {
      await mkdir(profileDir, { recursive: true })
      if (typeof options.profile === 'string') {
        await cp(resolve(options.profile), profileDir, { recursive: true, filter: (src) => !/(^|\/)(node_modules|\.git)(\/|$)/.test(src.slice(resolve(options.profile as string).length)) })
      } else {
        for (const [path, content] of Object.entries(options.profile)) {
          await mkdir(join(profileDir, path, '..'), { recursive: true })
          await writeFile(join(profileDir, path), content)
        }
      }
    }
  }
  // An app of its own: its environment (the model) is this daemon's alone; restarted, the same (its database is named for it).
  const app = defineApp({
    // `appId`: the repo's own tests', for one that needs the app's own id (its environment's names).
    name: 'Superego test', id: (options as { appId?: string }).appId ?? `superego-test-${process.pid}-${++opened}`,
    ...(options.callbackPort ? { callbackPort: options.callbackPort } : {}),
  })
  const echo = options.model === 'echo'

  /** Start a daemon on the folder, answering with `model`, and connect to it. */
  async function start(model: Turn[] | 'echo'): Promise<Running> {
    const turns = join(dataDir, `turns-${++opened}.jsonl`)
    if (model !== 'echo') await writeFile(turns, model.map((turn) => JSON.stringify(turn)).join('\n') + '\n')
    // The echo model is pi-durable's faux provider.
    process.env[envName(app, 'MODEL')] = model === 'echo' ? 'faux' : `replay:${turns}`
    process.env[envName(app, 'REPLAY_SPEED')] = '0'
    const work = join(dataDir, 'work')
    await mkdir(work, { recursive: true })
    const daemon = await openDaemon({
      ...(options.reaches?.length || options.owned ? { reach: await reachFor(dataDir, app, options.reaches ?? [], options) } : {}),
      app, dataDir, defaultCwd: work, agentsDir: join(dataDir, 'agents'), extensions: options.extensions ?? [], secrets: 'file',
      ...(options.onRequest ? { loadAll: false } : {}),
      ...(options.loginEnv ? { loginEnv: options.loginEnv } : {}),
      // The app's own profiles, as the app's daemon has them: a profile extending one (`extends: 'app:lead'`) loads.
      appProfiles: APP_PROFILES_DIR,
      // Setup finds no model server of the machine's (an Ollama running there): what a test sees is its own.
      localServers: [],
      ...(options.setupTimeout ? { setupTimeout: options.setupTimeout } : {}),
      ...(options.agentPartsLimit ? { agentPartsLimit: options.agentPartsLimit } : {}),
      ...(options.mentionLimit ? { mentionLimit: options.mentionLimit } : {}),
    })
    // Its threads' profiles loaded first, as a window reconnecting finds them once the app's daemon is up a moment: what
    // the test checks right after a start or `restart` (its extensions, a profile's values) is there, not on its way.
    await daemon.profilesLoaded
    // The extensions given are what's tested: an experimental one that's off until turned on (`'off'`) is turned on.
    // Once: a test that turns it off again finds it off after a restart.
    for (const extension of options.extensions ?? []) {
      const key = extensionSwitch(extension.name)
      if (extension.experimental === 'off' && !extension.required && !daemon.settings.isSet(key)) await daemon.settings.set(key, true)
    }
    const socket = join(dataDir, `d${opened}.sock`)
    const server = await listen(daemon, socket)
    const accepted = new Set<Socket>()
    server.on('connection', (served) => { accepted.add(served); served.once('close', () => accepted.delete(served)) })
    // Where a daemon reaching it finds it now (`reaches`): a restart listens on another socket.
    await writeFile(join(dataDir, SOCKET_FILE), socket)
    const { peer, socket: connection } = await connectSocket(socket)
    // Heard from before hello answers: what changes right after is told as the answer arrives, and would be missed by a
    // listener added once it's read.
    let offered: Pick<Hello, 'features' | 'extensions'> | undefined
    let ready: Running | undefined
    peer.on('features.changed', ({ features, extensions }: Notifications['features.changed']) => {
      offered = { features, extensions }
      if (ready) ready.hello = { ...ready.hello, ...offered }
    })
    const hello = await peer.call<Hello>('hello', { client: 'superego/testing', version: PROTOCOL_VERSION })
    // The app's daemon carries on without an extension that fails to set up; a test of one wants to hear it at once.
    const { extensions: reports } = await peer.call<ExtensionsReport>('extension.inspect', {})
    const failed = reports.find((e) => e.source === 'bundled' && e.state !== 'set up' && e.state !== 'off')
    if (failed) {
      connection.destroy()
      server.close()
      await daemon.close()
      throw new Error(`Extension ${failed.name} failed to start: ${failed.error ?? failed.state}`)
    }
    // The machines it reaches, linked before anything is asked of them.
    if (options.reaches?.length) await linked(peer, options.reaches.length)
    const others = new Set<{ destroy(): void }>()
    // The app taking stills: a client of its own, as the app is, offering `page-capture`.
    if (options.pages) {
      const { capture } = options.pages
      const app = await connectSocket(socket)
      others.add(app.socket)
      app.peer.handle('page.drive', async (drive: PageDrive) => {
        if (drive?.op !== 'capture') throw new RpcError('invalid_params', `The test's app takes stills only, not page.drive ${String(drive?.op)}`)
        const { op: _op, thread, ...request } = drive
        return capture(thread, request)
      })
      await app.peer.call<Hello>('hello', { client: 'superego/testing app', version: PROTOCOL_VERSION, features: ['page-capture'] })
    }
    const running: Running = {
      peer, socket, others,
      hello: { ...hello, ...offered },
      async stop() {
        for (const other of running.others) other.destroy()
        connection.destroy()
        server.close()
        // Every connection it served goes with it, as with a daemon's process ending: a daemon reaching it sees its link drop.
        for (const served of accepted) served.destroy()
        await daemon.close()
        delete process.env[envName(app, 'MODEL')]
        delete process.env[envName(app, 'REPLAY_SPEED')]
      },
    }
    ready = running
    return running
  }

  let running: Running | undefined = await start(options.model ?? [])
  const now = () => {
    if (!running) throw new Error('This test daemon is closed')
    return running
  }
  const peer = () => now().peer

  const until = async (check: () => boolean | Promise<boolean>, what = 'the condition', timeout = 15_000) => {
    const end = Date.now() + timeout
    while (!(await check())) {
      if (Date.now() > end) throw new Error(`Timed out waiting for ${what}`)
      await new Promise((r) => setTimeout(r, 25))
    }
  }
  // Any thread: archived, or hidden (an extension's own), too.
  const find = async (id: string) => {
    for (const list of [{}, { snoozed: true }, { archived: true }, { hidden: true }, { hidden: true, archived: true }]) {
      const found = (await peer().call<ThreadInfo[]>('thread.list', list)).find((t) => t.id === id)
      if (found) return found
    }
    return undefined
  }
  /**
   * Follow a thread by its own notifications, as a window does: its transcript watch (its run and queue, `pi.live` and
   * `pi.inbox`, and its metadata: title, snooze, archive), and the thread lists it can be in (`threads.watch`: what's
   * said of it, blocked or its facts). `changed` is called once they're up and with each change but a reply streaming
   * in; they go on across `restart` (`failed`, if they can't). `stop` lets go of them.
   */
  const follow = async (id: string, changed: () => void, failed: (error: unknown) => void) => {
    let view: ConversationView | undefined
    // It as the list last told of it says, and which list that was: gone from that one (archived, say), it's unknown.
    let listed: ThreadInfo | undefined
    let listedIn: string | undefined
    const heard = (sub: string, value: ThreadInfo[]) => {
      const found = value.find((t) => t.id === id)
      if (found) { listed = found; listedIn = sub } else if (listedIn === sub) { listed = undefined; listedIn = undefined }
    }
    let watching: string | undefined
    const lists = new Set<string>()
    let offs: (() => void)[] = []
    let stopped = false
    const watchThread = async (at: RpcPeer) => {
      const answer = await at.call<{ sub: string; value: ConversationView }>('thread.watch', { thread: id })
      watching = answer.sub
      view = answer.value
    }
    const subscribe = async () => {
      const at = peer()
      watching = undefined
      lists.clear()
      listed = undefined
      listedIn = undefined
      // Heard from before the watches answer: what changes as they start is told before their subs are known.
      const early: [keyof Notifications, unknown][] = []
      let hear = (method: keyof Notifications, params: unknown) => { early.push([method, params]) }
      offs = (['watch.ops', 'watch.end', 'threads.changed'] as const).map((method) => at.on(method, (params) => hear(method, params)))
      try {
        await watchThread(at)
        for (const filter of THREAD_LISTS) {
          const { sub, value } = await at.call<{ sub: string; value: ThreadInfo[] }>('threads.watch', filter)
          lists.add(sub)
          heard(sub, value)
        }
      } catch (error) {
        for (const off of offs) off()
        throw error
      }
      hear = (method, params) => {
        if (stopped) return
        if (method === 'watch.ops') {
          const { sub, ops } = params as Notifications['watch.ops']
          if (sub !== watching || !view) return
          view = applyImmutable(view, ops as Op[])
          if (!(ops as Op[]).every(streaming)) changed()
        } else if (method === 'watch.end') {
          // Its transcript watch ended (the thread cleared): watched again, from where it starts now.
          if ((params as Notifications['watch.end']).sub !== watching) return
          watching = undefined
          watchThread(at).then(changed, failed)
        } else {
          const { sub, value } = params as Notifications['threads.changed']
          if (!lists.has(sub)) return
          heard(sub, value)
          changed()
        }
      }
      for (const [method, params] of early) hear(method, params)
      changed()
    }
    const restarted = async (phase: 'stopping' | 'started') => {
      if (phase === 'stopping') { for (const off of offs) off(); return }
      if (!stopped) await subscribe().catch(failed)
    }
    tellRestarted.add(restarted)
    await subscribe()
    return {
      /** Its run and queue as its transcript watch has them now: whether it runs, and whether a message waits its turn. */
      get busy() {
        const docs = view?.docs as Docs | undefined
        return { running: Boolean(docs?.['pi.live']?.run), queued: Boolean(docs?.['pi.inbox']?.items.some((item) => item.mode !== 'write')) }
      },
      /** It as the thread lists last told of it (none for an archived one). */
      get listed() { return listed },
      async stop() {
        stopped = true
        tellRestarted.delete(restarted)
        for (const off of offs) off()
        if (!running) return
        const at = running.peer
        // A watch the daemon dropped already (the thread gone, a restart under way): nothing left to stop there.
        await Promise.all([...(watching ? [watching] : []), ...lists].map((sub) => at.call('unwatch', { sub }).catch(() => {})))
      },
    }
  }
  /**
   * Wait on a thread as it changes: `check` is tried once its watches are up and after each change (one at a time, the
   * changes meanwhile taken together by the next try); it resolves with what it gives that isn't `undefined`. A
   * timeout fails with `what` and what `seen` says it last saw.
   */
  const awaitThread = <T>(id: string, check: (followed: Followed) => Promise<T | undefined>, what: string, timeout: number, seen: () => string) =>
    new Promise<T>((resolve, reject) => {
      let followed: Followed | undefined
      let trying = false
      let again = false
      let over = false
      const end = (settle: () => void) => {
        if (over) return
        over = true
        clearTimeout(timer)
        void followed?.stop()
        settle()
      }
      const timer = setTimeout(() => end(() => reject(new Error(`Timed out waiting for ${what}: last saw ${seen()}`))), timeout)
      const tryIt = async () => {
        if (!followed || over) return
        if (trying) { again = true; return }
        trying = true
        try {
          do {
            again = false
            const found = await check(followed)
            if (found !== undefined) { end(() => resolve(found)); return }
          } while (again && !over)
        } catch (error) {
          end(() => reject(error))
        } finally {
          trying = false
        }
      }
      follow(id, () => void tryIt(), (error) => end(() => reject(error))).then((f) => {
        followed = f
        if (over) void f.stop()
        else void tryIt()
      }, (error) => end(() => reject(error)))
    })
  /** A thread's info in a line, for a wait that timed out. */
  const described = (id: string, info: ThreadInfo | undefined, followed?: Followed) => {
    if (!info) return `no thread ${id}`
    const { running: run, queued: waiting } = followed?.busy ?? {}
    const status = `${info.status.state}${'msg' in info.status && info.status.msg ? ` (${info.status.msg})` : ''}`
    return [
      `status ${status}`, ...(run ? ['a run going'] : []), ...(waiting ? ['a message queued'] : []),
      ...(info.archived ? ['archived'] : []), ...(info.snoozed ? ['snoozed'] : []), ...(info.hidden ? ['hidden'] : []),
      JSON.stringify(info).slice(0, 400),
    ].join(', ')
  }
  /**
   * Wait until a thread's run ended and no message waits its turn, or it waits on the user. Its run and queue are read
   * together from its transcript watch (one commit takes a message from the queue and starts its run), so a status read
   * before a run took its message can't pass for idle; then its info, read afresh, to say how it ended (and to wait out
   * the daemon's own status catching up).
   */
  const idle = async (thread: ThreadRef) => {
    const id = idOf(thread)
    let last: ThreadInfo | undefined
    let watched: Followed | undefined
    return awaitThread<ThreadInfo>(id, async (followed) => {
      watched = followed
      const { running: run, queued: waiting } = followed.busy
      if (run || waiting) {
        last = followed.listed
        return last?.status.state === 'blocked' ? last : undefined
      }
      last = await find(id)
      return last && last.status.state !== 'working' ? last : undefined
    }, `thread ${id} to finish its run`, RUN_LIMIT, () => described(id, last ?? watched?.listed, watched))
  }
  const waitFor = (thread: ThreadRef, check: (info: ThreadInfo) => boolean | Promise<boolean>, what?: string, timeout = 15_000) => {
    const id = idOf(thread)
    let last: ThreadInfo | undefined
    return awaitThread<ThreadInfo>(id, async () => {
      last = await find(id)
      return last && await check(last) ? last : undefined
    }, `${what ?? 'the condition'} on thread ${id}`, timeout, () => described(id, last))
  }
  /** Every entry of a thread's transcript, oldest first: the watch's window, and what's before it. */
  const entries = async (thread: ThreadRef): Promise<Entry[]> => {
    const id = idOf(thread)
    const { sub, value } = await peer().call<{ sub: string; value: { entries: Entry[]; before?: number } }>('thread.watch', { thread: id })
    await peer().call('unwatch', { sub })
    let all = [...value.entries]
    let before = all[0]?.id ?? (value.before !== undefined ? value.before + 1 : undefined)
    while (value.before !== undefined && before !== undefined) {
      const page = await peer().call<{ entries: Entry[]; more: boolean }>('thread.history', { thread: id, before, limit: 200 })
      all = [...page.entries, ...all]
      if (!page.more || !page.entries.length) break
      before = page.entries[0]!.id
    }
    return all
  }

  /** The values followed: each subscribes again on a restarted daemon. */
  const watches = new Set<{ subscribe(): Promise<void> }>()
  const tellRestarted = new Set<Restarting>()

  const test: TestDaemon = {
    app, dataDir, agentsDir: join(dataDir, 'agents'), profileDir,
    profile: profileDir ? { scope: 'user', name, dir: profileDir } : undefined,
    get socket() { return now().socket },
    get peer() { return peer() },
    get features() { return now().hello.features },
    get extensions() { return now().hello.extensions },
    async connect() {
      const at = now()
      const { peer: other, socket: connection } = await connectSocket(at.socket)
      at.others.add(connection)
      await other.call<Hello>('hello', { client: 'superego/testing', version: PROTOCOL_VERSION })
      return { peer: other, close: () => { at.others.delete(connection); connection.destroy() } }
    },
    call: (method, params = {}) => peer().call(method, params),
    reached(label) {
      const machine = new MachineStore(dataDir).list().find((m) => m.label === label)
      if (!machine) throw new Error(`This test daemon reaches no machine ${label}: give testDaemon reaches`)
      return machine.id
    },
    dispatch: (id, params = {}) => peer().call('action.run', { id, params }),
    async setSecret(key, value) { await peer().call('action.run', { id: 'secrets.set', params: { key, value } }) },
    async thread(prompt, { cwd, profile, title } = {}) {
      const which = profile ?? (profileDir ? name : undefined)
      const thread = await peer().call<ThreadInfo>('thread.start', { ...(cwd ? { cwd } : {}), ...(which ? { profile: which } : {}), ...(title ? { title } : {}) })
      if (prompt === undefined) return thread
      return test.send(thread.id, prompt)
    },
    async send(thread, text) {
      const id = idOf(thread)
      const before = (await find(id))?.activeAt ?? 0
      await peer().call('thread.send', { thread: id, text })
      // Its run started (or already ended) before waiting it out.
      await waitFor(id, (info) => info.status.state === 'working' || (info.activeAt ?? 0) > before, 'it to take the message')
      return idle(id)
    },
    idle,
    waitFor,
    async info(thread) {
      const found = await find(idOf(thread))
      if (!found) throw new Error(`No thread ${idOf(thread)} on this test daemon`)
      return found
    },
    async facts(thread) {
      return (await test.info(thread)).facts ?? {}
    },
    async toolCalls(thread) {
      const calls: ToolCall[] = []
      for (const entry of await entries(thread)) {
        for (const message of entry.model ?? []) {
          if (message.role === 'assistant' && Array.isArray(message.content)) {
            for (const part of message.content as { type: string; id: string; name: string; arguments?: Record<string, unknown> }[]) {
              if (part.type === 'toolCall') calls.push({ id: part.id, name: part.name, args: part.arguments ?? {} })
            }
          } else if (message.role === 'toolResult') {
            const call = calls.findLast((c) => c.id === message.toolCallId)
            if (!call) continue
            const text = Array.isArray(message.content)
              ? (message.content as { type: string; text?: string }[]).filter((part) => part.type === 'text').map((part) => part.text ?? '').join('\n')
              : String(message.content ?? '')
            call.result = { isError: Boolean(message.isError), text }
          }
        }
      }
      return calls
    },
    async transcript(thread) {
      return JSON.stringify(await entries(thread))
    },
    async watch<T>(key: string, { scope }: { scope?: string } = {}) {
      let now: T | undefined
      const seen: T[] = []
      let sub: string | undefined
      let off = () => {}
      /** The waits on it (`until`), each tried as a value comes in. */
      const waits = new Set<() => void>()
      const take = (value: T) => { now = value; seen.push(value); for (const wait of [...waits]) wait() }
      const watch = {
        async subscribe() {
          const at = peer()
          // Heard from before the watch answers: a value read as it's first watched may be told before the answer comes.
          const early: Notifications['value.changed'][] = []
          let hear = (params: Notifications['value.changed']) => { early.push(params) }
          off = at.on('value.changed', (params: Notifications['value.changed']) => hear(params))
          const answer = await at.call<{ sub: string; value: T }>('value.watch', { key, ...(scope !== undefined ? { scope } : {}) })
          sub = answer.sub
          take(answer.value)
          hear = (params) => { if (params.sub === sub) take(params.value as T) }
          for (const params of early) hear(params)
        },
      }
      await watch.subscribe()
      watches.add(watch)
      return {
        get value() { return now as T },
        seen,
        until(check, what = `${key} to change`, timeout = 15_000) {
          return new Promise<T>((resolve, reject) => {
            const done = () => { clearTimeout(timer); waits.delete(wait) }
            const timer = setTimeout(() => { done(); reject(new Error(`Timed out waiting for ${what}: last saw ${JSON.stringify(now)?.slice(0, 400)}`)) }, timeout)
            const wait = () => {
              try {
                if (check(now as T)) { done(); resolve(now as T) }
              } catch (error) { done(); reject(error) }
            }
            waits.add(wait)
            wait()
          })
        },
        async stop() {
          watches.delete(watch)
          waits.clear()
          off()
          // The daemon closed already (the test closing it first): nothing left to stop watching there.
          if (running && sub) await running.peer.call('unwatch', { sub }).catch(() => {})
        },
      } satisfies Watched<T>
    },
    async edit(path, content) {
      if (!profileDir) throw new Error('This test daemon has no profile to edit: give testDaemon a profile')
      const file = join(profileDir, path)
      if (content === '') { await rm(file, { force: true }); return }
      await mkdir(join(file, '..'), { recursive: true })
      await writeFile(file, content)
    },
    async reload() {
      if (!profileDir) throw new Error('This test daemon has no profile to reload: give testDaemon a profile')
      await peer().call('action.run', { id: 'profile.reload', params: { name } })
    },
    until,
    async restart({ model, whileStopped } = {}) {
      for (const tell of [...tellRestarted]) await tell('stopping')
      // Closed already, it starts again all the same: on its folder, if it was given one (else a new, empty one).
      const was = running
      running = undefined
      await was?.stop()
      await mkdir(dataDir, { recursive: true })
      await whileStopped?.()
      running = await start(model ?? (echo ? 'echo' : []))
      for (const watch of watches) await watch.subscribe()
      for (const tell of [...tellRestarted]) await tell('started')
      return test
    },
    async close() {
      try {
        if (running) for (const tell of [...tellRestarted]) await tell('stopping')
      } finally {
        const was = running
        running = undefined
        watches.clear()
        await was?.stop()
      }
      if (!given) await rm(dataDir, { recursive: true, force: true })
    },
  }
  restarted.set(test, tellRestarted)
  return test
}

/** The file in a test daemon's folder naming the socket it listens on now, for the daemons reaching it. */
const SOCKET_FILE = 'test-socket'

/**
 * The other test daemons a daemon reaches (`reaches`): each in its `machines.json`, linked through a command that pipes
 * stdio to the socket it listens on now, as `ssh <host> superego connect` would, and said to be reached over ssh. git
 * reaches their folders as they are, on this computer.
 */
async function reachFor(dataDir: string, app: AppConfig, reaches: NonNullable<TestDaemonOptions['reaches']>, { owned, linked: told }: Pick<TestDaemonOptions, 'owned' | 'linked'>) {
  const store = new MachineStore(dataDir)
  const splice = join(dataDir, 'splice.cjs')
  await writeFile(splice, [
      "const { readFileSync } = require('fs')",
      "const s = require('net').connect(readFileSync(process.argv[2], 'utf8'))",
      "process.stdin.pipe(s); s.pipe(process.stdout); s.on('close', () => process.exit(0)); s.on('error', () => process.exit(1))",
    '',
  ].join('\n'))
  const viaTo = (daemon: TestDaemon) => [process.execPath, splice, join(daemon.dataDir, SOCKET_FILE)].map((word) => `'${word}'`).join(' ')
  // Kept in its folder: a restart finds them there already.
  for (const { label, daemon } of reaches) {
    if (store.list().some((m) => m.label === label)) continue
    await store.add({ label, via: viaTo(daemon) })
  }
  await store.close()
  // As if over ssh, which git reaches: linked through a command, but git takes their folders as they are.
  return (self: MachineInfo): MachineReach => {
    const hub = machineHub({ app, dataDir, self })
    const git = () => ({ url: (path: string) => path, env: {} })
    return {
      ...hub, git, list: () => hub.list().map((m) => m.remote ? { ...m, remote: { ...m.remote, ssh: true } } : m),
      // Those an extension of its owns: added at a target (`owned`), or claimed from its list.
      own: hub.own && {
        ...hub.own, git,
        link(options) {
          const { target, via: given } = options.route
          const daemon = owned?.(target) ?? reaches.find((reached) => viaTo(reached.daemon) === given)?.daemon
          // None there: as an address nothing answers at.
          const via = daemon ? viaTo(daemon) : given ?? 'exit 1'
          // As the app its daemon is: only that may put it to rest, as it's one app at both ends for a user.
          const { own } = daemon ? machineHub({ app: daemon.app, dataDir, self }) : hub
          return own!.link({ ...options, route: { target, via }, async gate() { await options.gate(); told?.(target) } })
        },
      },
    }
  }
}

/** Wait until the `count` machines a daemon reaches are linked. */
async function linked(peer: RpcPeer, count: number) {
  const end = Date.now() + 15_000
  for (;;) {
    const { sub, value } = await peer.call<{ sub: string; value: MachineEntry[] }>('machines.watch', {})
    await peer.call('unwatch', { sub })
    const others = value.filter((m) => m.id !== 'local')
    if (others.length >= count && others.every((m) => m.state === 'connected')) return
    if (Date.now() > end) throw new Error(`Timed out linking the machines it reaches: ${others.map((m) => `${m.label} ${m.state}${m.error ? ` (${m.error})` : ''}`).join(', ')}`)
    await new Promise((r) => setTimeout(r, 25))
  }
}

/** The thread lists a thread can be in (`threads.watch`): an archived one is in none. */
const THREAD_LISTS = [{}, { snoozed: true }, { hidden: true }, { hidden: true, snoozed: true }]

/** A thread's run and queue, as its transcript watch has them. */
type Docs = { 'pi.live'?: { run?: unknown }; 'pi.inbox'?: { items: { mode: string }[] } }

/** A thread followed by its notifications, as `follow` gives it. */
type Followed = { readonly busy: { running: boolean; queued: boolean }; readonly listed: ThreadInfo | undefined; stop(): Promise<void> }

/** An op of a reply streaming in (`pi.live.generation`): nothing a wait on a thread reads changes with it. */
const streaming = (op: Op) => op[0] !== 'r' && op[1][0] === 'docs' && op[1][1] === 'pi.live' && op[1][2] === 'generation'

/** A thread's transcript as `thread.watch` gives it. */
type ConversationView = Methods['thread.watch']['result']['value']

/** A transcript entry, as far as `toolCalls` reads it. */
type Entry = { id: number; kind: string; model?: { role: string; content?: unknown; toolCallId?: string; isError?: boolean }[] }
