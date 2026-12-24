// Shared runtime state and helpers for a CLI run: resolving machines, connecting to daemons, running actions,
// formatting output, prompting for input, and opening the app. Replaces module-level globals so command modules can
// take a `CliRuntime` directly.
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { hostname } from 'node:os'
import { resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import {
  checkIdentity, MachineStore, openLocal, openMachine, routeOf, within,
  type MachineConfig, type Transport,
} from '@superegotools/client'
import {
  appEnv, appImageCommand, defaultDataDir, socketPath, startDaemon, withoutInherited,
} from '@superegotools/daemon/client'
import {
  AUTH_REJECTED, consentRefused, PROTOCOL_VERSION, RpcError, statusWord, threadEnv,
  type AppConfig, type Hello, type MachineEntry, type Notifications, type ProviderRejection, type ThreadInfo,
} from '@superegotools/protocol'
import type { Call, CliCommand, CliContext } from './command.ts'
import { devApp } from './dev-app.ts'

export type CliOptions = {
  /** The app's directory: where its built Electron app (`out/`) and `package.json` are. */
  appDir: string
  /** The bin file itself, run with Node to start a daemon from source when the app isn't built. */
  bin: string
  /**
   * The app's daemon entry (its `src/daemon.ts`), run with Node when the app isn't built: the daemon with the app's
   * extensions and its web build. Without it, `<id> daemon` is the bare core.
   */
  daemon?: string
  /**
   * The app's own executable, when this CLI is the build inside a packaged app (run on it as Node): it runs the daemon
   * and opens the app. Without it, the checkout's development bundle (see dev-app.ts).
   */
  executable?: string
  /**
   * The AppImage this CLI came in (`executable` is in its mount, gone once this CLI exits): what opens the app and runs
   * the daemon, each mounting it again for as long as they run (see @superegotools/daemon's appimage.ts).
   */
  appImage?: string
  /** The types for profile authors this build carries (a packaged app's out/types); without, built from the checkout. */
  types?: string
  /** What `<id> extension test` checks and tests with (a packaged app's out/main/author-test.js); without, the checkout's. */
  authorTest?: string
  /** Commands of the app's own (its bundled extensions'), beside the core's: see command.ts. */
  commands?: CliCommand[]
}

/**
 * A machine to work on. `remote`: not this computer. `config`: its line of `machines.json`, reached from here; `owned`: one
 * an extension made, as this computer's daemon says it stands, reached through that daemon alone.
 */
export type Machine = { id: string; label: string; remote?: boolean; config?: MachineConfig; owned?: MachineEntry }

/**
 * How long a machine has to answer hello once its transport is open (ssh connecting, and `connect --start` starting a
 * daemon there, included); a check of several machines (the listing, before an update) gives each less.
 */
export const ANSWER = 30_000
export const PROBE = 15_000

export type How = {
  /** Start this computer's daemon if none is running (the default). */
  start?: boolean
  /** How long hello may take. In `on`, the work's too: given, that is bounded as well. */
  deadline?: number
}

/** A thread's state as a column of words, as the app says them (Working, Question, Permission, Sign in, Failed, Done); blank when idle. */
export const stateOf = (thread: ThreadInfo) => statusWord(thread.status, thread.quiet)

/** Rows in columns, the last left ragged. */
export function table(rows: string[][]) {
  const widths = rows[0]?.map((_, i) => Math.max(...rows.map((row) => (row[i] ?? '').length))) ?? []
  for (const row of rows) console.log(row.map((cell, i) => i === row.length - 1 ? cell : cell.padEnd(widths[i]!)).join('  ').trimEnd())
}

/** A secret, asked for without echoing it, or read from stdin when that isn't a terminal. */
export async function readSecret(prompt: string): Promise<string> {
  if (!process.stdin.isTTY) {
    let text = ''
    for await (const chunk of process.stdin) text += chunk
    return text.trim()
  }
  process.stdout.write(prompt)
  return new Promise((done) => {
    const rl = createInterface({ input: process.stdin, output: undefined, terminal: true })
    rl.question('', (answer) => { rl.close(); process.stdout.write('\n'); done(answer.trim()) })
  })
}

/** A line typed in the terminal, echoed. */
export function readLine(prompt: string): Promise<string> {
  const rl = createInterface({ input: process.stdin, output: process.stdout })
  return new Promise((done) => rl.question(prompt, (line) => { rl.close(); done(line.trim()) }))
}

/** The providers that rejected a machine's credentials. */
export const rejectedOn = (call: Call) =>
  call('value.watch', { key: AUTH_REJECTED }).then((r) => (r.value ?? []) as ProviderRejection[])

/** Parse a positive `--timeout` value in seconds, or undefined when omitted. */
export function parsePositiveSeconds(value: string | undefined, flag = '--timeout'): number | undefined {
  if (value === undefined) return undefined
  const seconds = Number(value)
  if (!(seconds > 0)) throw new RpcError('usage', `${flag} is in seconds: a number above 0`)
  return seconds
}

export type CliRuntime = ReturnType<typeof createRuntime>

export function createRuntime(app: AppConfig, options: CliOptions) {
  const dataDir = defaultDataDir(app)
  const socket = socketPath(app, dataDir)
  const machines = new MachineStore(dataDir)
  let json = false

  const print = (value: unknown, human: () => void) => {
    if (json) console.log(JSON.stringify(value, null, 2))
    else human()
  }

  /** What to say of each rejected provider: what happened, what waits, and how to sign in again. */
  function sayRejected(rejections: ProviderRejection[], machine: Machine) {
    const on = machine.remote ? ` -m ${/\s/.test(machine.label) ? JSON.stringify(machine.label) : machine.label}` : ''
    for (const r of rejections) {
      const since = new Date(r.since).toLocaleString(undefined, { dateStyle: 'short', timeStyle: 'short' })
      const waiting = r.threads.length === 0 ? 'New turns wait' : `${r.threads.length} thread${r.threads.length === 1 ? ' is' : 's are'} waiting`
      console.log(`\n${r.summary}${machine.remote ? ` on ${machine.label}` : ''} (since ${since}). ${waiting} for sign-in, and go on once it's done.`)
      console.log(`  Sign in again: ${app.id} providers key ${r.provider}${on}, or in the app's Settings → Models & Providers`)
      console.log(`  Retry now:     ${app.id} providers retry ${r.provider}${on}`)
    }
  }

  const appDir = () => appEnv(app)('APP') ?? options.appDir
  /** The packaged app's executable this CLI came in, unless `<ID>_APP` points elsewhere. */
  const packaged = () => appEnv(app)('APP') ? undefined : options.executable
  /** The packaged app's AppImage this CLI came in, unless `<ID>_APP` points elsewhere. */
  const appImage = () => appEnv(app)('APP') ? undefined : options.appImage
  /** What runs the app at `appDir()`: the packaged app itself (its AppImage), or the checkout's development bundle. */
  const appExecutable = () => appImage() ?? packaged() ?? devApp(appDir(), app)

  /**
   * The daemon code this computer would run: the app's build when there is one (so the app and `superego` agree on what is
   * current, and the app's restart notice means the same as ours), else this checkout's source.
   */
  function installedDaemon(): { dir: string; command: string[]; env: NodeJS.ProcessEnv } {
    const bundled = resolve(appDir(), 'out/main/daemon.js')
    if (existsSync(bundled)) {
      // The app's own (development) bundle, so the daemon is "Superego" in Activity Monitor, not "Electron".
      const from = appImage()
      return { dir: resolve(appDir(), 'out/main'), command: from ? appImageCommand(from, 'daemon.js') : [appExecutable(), bundled], env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' } }
    }
    const command = options.daemon ? [process.execPath, options.daemon] : [process.execPath, options.bin, 'daemon']
    return { dir: fileURLToPath(new URL('../../daemon/src/', import.meta.url)), command, env: process.env }
  }

  /**
   * Start this computer's daemon in the background: through its service when one is installed, which then names its
   * daemon in the pid file as that claims the data folder, else spawned from this install (see `startDaemon`).
   */
  function startLocal(): () => boolean {
    const { command, env } = installedDaemon()
    return startDaemon({ app }, dataDir, command, env)
  }

  /**
   * The machines extensions made, as this computer's daemon says (they're in no `machines.json`), started to say so if it
   * isn't running; where none ever ran, there are none.
   */
  async function ownedMachines(): Promise<Machine[]> {
    if (!existsSync(resolve(dataDir, 'away.sqlite'))) return []
    const { value } = await on({ id: 'local', label: 'This computer' }, (call) => call('machines.watch', {}))
    return value.filter((entry) => entry.owner !== undefined).map((entry) => ({ id: entry.id, label: entry.label, remote: true, owned: entry }))
  }

  async function resolveMachine(name: string | undefined): Promise<Machine> {
    if (!name || name === 'local' || name === 'this') return { id: 'local', label: 'This computer' }
    const config = machines.find(name)
    if (!config) {
      const owned = await ownedMachines()
      const byId = owned.find((m) => m.id === name || (name.length >= 6 && m.id.startsWith(name)))
      const named = byId ? [byId] : owned.filter((m) => m.label.toLowerCase() === name.toLowerCase())
      if (named.length > 1) throw new RpcError('ambiguous', `More than one machine is called ${name}; use its id`)
      if (named[0]) return named[0]
    }
    if (!config) throw new RpcError('not_found', `No machine called ${name}. See: ${app.id} machines`)
    return { id: config.id, label: config.label, remote: true, config }
  }

  /**
   * The thread whose agent's shell this command runs in (`<ID>_THREAD`, which the daemon sets there): an agent's command
   * line, not the user's. It says so in hello, so the daemon refuses it the user's consent; what only this command line
   * does (allow a machine's profile UI, trust a machine), it refuses itself.
   */
  const agentThread = () => process.env[threadEnv(app)] || undefined

  /** Refuse `what` when an agent runs this: it records the user's consent (see `ActionInfo.consent`). */
  function userOnly(what: string) {
    if (agentThread()) throw consentRefused(what)
  }

  const timedOut = (machine: Machine, ms: number) => new RpcError('timeout', `${machine.label} did not answer in ${ms / 1000}s`)

  /**
   * Connect to a machine, say hello, and check it is who it should be. One that doesn't answer in time (a peer that
   * accepts and never answers) is closed, its ssh with it, and fails as a `timeout`.
   */
  async function connect(
    machine: Machine,
    as: { client: string; label: string } = { client: `${app.id}-cli`, label: hostname() },
    { start = true, deadline = ANSWER }: How = {},
  ): Promise<{ transport: Transport; hello: Hello }> {
    if (machine.owned) return connectThrough(machine, machine.owned, as, { start, deadline })
    const transport = machine.config ? await openMachine(machine.config, app, dataDir) : await openLocal(socket, start ? startLocal : undefined, dataDir)
    let authUrl: string | undefined
    const offAuth = transport.onAuthUrl?.((url) => { authUrl = url })
    try {
      const from = agentThread()
      const hello = await within(transport.peer.call<Hello>('hello', { ...as, version: PROTOCOL_VERSION, ...(from ? { from } : {}) }), deadline, () =>
        authUrl ? new RpcError('tailscale_auth', `Tailscale SSH requires an additional check. Visit: ${authUrl}`) : timedOut(machine, deadline))
      if (machine.config) checkIdentity(hello, { target: routeOf(machine.config, app), ...(machine.config.daemonId ? { expected: machine.config.daemonId } : {}) }, [])
      return { transport, hello }
    } catch (error) {
      transport.close()
      if (authUrl && error instanceof RpcError && error.kind === 'tailscale_auth' && !error.message.includes(authUrl)) {
        throw new RpcError('tailscale_auth', `${error.message} Visit: ${authUrl}`)
      }
      throw error
    } finally {
      offAuth?.()
    }
  }

  /**
   * A machine this computer's daemon has alone: its calls and news go through that, on a connection of its own. Asleep,
   * its copies answer, and what's written to it wakes it.
   */
  async function connectThrough(machine: Machine, entry: MachineEntry, as: { client: string; label: string }, how: How): Promise<{ transport: Transport; hello: Hello }> {
    if (!entry.copied && (entry.state === 'disconnected' || entry.state === 'connecting')) throw new RpcError(entry.errorKind ?? 'disconnected', entry.error ?? `${machine.label} is not connected`)
    const { transport, hello } = await connect({ id: 'local', label: 'This computer' }, as, how)
    const { peer } = transport
    const through = {
      call: (method: string, params: unknown) => peer.call('relay.call', { machine: machine.id, method, params }),
      on: (method: string, listener: (params: unknown) => void) => peer.on('relay.event', (event: Notifications['relay.event']) => { if (event.machine === machine.id && event.method === method) listener(event.params) }),
    } as unknown as Transport['peer']
    return {
      transport: { ...transport, peer: through },
      hello: { ...hello, features: entry.features ?? [], extensions: entry.extensions ?? [], machine: { ...hello.machine, ...entry.machine, ...entry.version, ...(entry.keepsRunning ? { keepsRunning: entry.keepsRunning } : {}) } },
    }
  }

  /** Run `work` with typed calls on a machine, closing the connection after (and when a deadline passes). */
  async function on<T>(machine: Machine, work: (call: Call, hello: Hello) => Promise<T>, how: How = {}) {
    const { transport, hello } = await connect(machine, undefined, how)
    try {
      const done = work((method, params) => transport.peer.call(method, params), hello)
      return await (how.deadline ? within(done, how.deadline, () => timedOut(machine, how.deadline!)) : done)
    } finally {
      transport.close()
    }
  }

  /** Run a daemon action on `machine` with `exposure: 'cli'`. */
  function runAction<T = unknown>(machine: Machine, id: string, params: Record<string, unknown> = {}): Promise<T> {
    return on(machine, (call) => call('action.run', { id, params, exposure: 'cli' })) as Promise<T>
  }

  /**
   * Show a thread in the app, starting the app if it isn't running. The app is single-instance: a second launch hands
   * its arguments to the running one and exits. `<ID>_APP` overrides where the app is.
   */
  function openInApp(machine: string, thread: string) {
    const dir = appDir()
    if (!existsSync(resolve(dir, 'out/main/main.js'))) {
      throw new RpcError('no_app', `The app isn't built in ${dir}`, { hint: 'Build it: pnpm build in the app.' })
    }
    // A packaged app is its own app; a development bundle is Electron, told which app to run. Not as Node, as this may be.
    const args = packaged() ? [] : [dir]
    const { ELECTRON_RUN_AS_NODE: _, ...env } = process.env
    // From the AppImage, holding nothing of this command's mount, which would otherwise live as long as the app.
    const from = appImage()
    const [file, ...rest] = from ? withoutInherited([from, ...args]) : [appExecutable(), ...args]
    spawn(file!, [...rest, `--superego-open=${machine}/${thread}`], { detached: true, stdio: 'ignore', env }).unref()
  }

  /** What an app's own command works with (command.ts): the machine, and the ways the core's commands reach and print. */
  function contextFor(machine: Machine): CliContext {
    return {
      app, machine: { id: machine.id, label: machine.label, remote: Boolean(machine.remote) },
      on: (work) => on(machine, work), connect: () => connect(machine), print, table, readSecret,
    }
  }

  return {
    app,
    options,
    dataDir,
    socket,
    machines,
    get json() { return json },
    set json(value: boolean) { json = value },
    print,
    table,
    readSecret,
    readLine,
    sayRejected,
    appDir,
    packaged,
    appImage,
    installedDaemon,
    startLocal,
    resolveMachine,
    ownedMachines,
    agentThread,
    userOnly,
    connect,
    on,
    runAction,
    openInApp,
    contextFor,
  }
}
