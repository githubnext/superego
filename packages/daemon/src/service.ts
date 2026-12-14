// Keeping the daemon alive: a systemd user unit (Linux) or a launchd agent (macOS) that starts it, restarts it if it dies, and,
// with lingering on Linux, starts it at boot and keeps it through a logout. Without one the daemon is only a detached
// process that the first connection started: it ends with a reboot. Every command that touches the system goes through
// `run`, so tests write into a temp home and record the commands instead of installing anything.
import { execFile, spawnSync } from 'node:child_process'
import { existsSync, lstatSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, userInfo } from 'node:os'
import { dirname, join } from 'node:path'
import { envName, type AppConfig, type KeepsRunning } from '@superegotools/protocol'
import { daemonStarting, spawnDaemon, STARTING } from './paths.ts'
import { writeAtomic } from './write-atomic.ts'

export type RunResult = { code: number; stdout: string; stderr: string }
export type Run = (command: string, args: string[]) => RunResult
export type RunAsync = (command: string, args: string[]) => Promise<RunResult>

const syncRunner = (timeout: number): Run => (command, args) => {
  const result = spawnSync(command, args, { encoding: 'utf8', timeout })
  return { code: result.status ?? 1, stdout: result.stdout ?? '', stderr: [result.stderr?.trim(), result.error?.message ?? result.signal].filter(Boolean).join(': ') }
}

export const realRun = syncRunner(15_000)
const STOP_TIMEOUT = 90_000

/** The same, without blocking: for what a running daemon, or the app's main process, asks. */
const realRunAsync = (timeout = 15_000): RunAsync => (command, args) => new Promise<RunResult>((resolve) => {
  execFile(command, args, { encoding: 'utf8', timeout }, (error, stdout, stderr) =>
    resolve({ code: error ? (typeof error.code === 'number' ? error.code : 1) : 0, stdout: stdout ?? '', stderr: stderr || (error?.message ?? '') }))
})

/** `<ID>_SERVICE_RUNNER`: a program that is run in place of systemctl, loginctl and launchctl (`runner systemctl --user …`), for tests. */
function runnerFor<R>(app: AppConfig, run: (command: string, args: string[]) => R): (command: string, args: string[]) => R {
  const runner = process.env[envName(app, 'SERVICE_RUNNER')]
  return runner ? (command, args) => run(runner, [command, ...args]) : run
}

export type ServiceContext = {
  app: AppConfig
  platform?: NodeJS.Platform
  home?: string
  user?: string
  uid?: number
  run?: Run
}

type Resolved = Required<ServiceContext> & { kind: 'systemd' | 'launchd' }

/** `context`'s commands without blocking: its `run` when given (tests), else the real ones, each given `timeout`. */
export function runAsyncOf(context: ServiceContext, timeout?: number): RunAsync {
  const { run } = context
  return run ? async (command, args) => run(command, args) : runnerFor(context.app, realRunAsync(timeout))
}

/**
 * What talks to the service manager, written once for both ways of running it: each step yields a command and is given
 * what it printed. `drive` runs them blocking (the command line, a daemon starting), `driveAsync` not (the app's main
 * process, which a blocked launchctl or systemctl would freeze).
 */
type Steps<T> = Generator<[string, string[]], T, RunResult>
function drive<T>(steps: Steps<T>, run: Run): T {
  for (let next = steps.next(); ; ) {
    if (next.done) return next.value
    next = steps.next(run(...next.value))
  }
}
async function driveAsync<T>(steps: Steps<T>, run: RunAsync): Promise<T> {
  for (let next = steps.next(); ; ) {
    if (next.done) return next.value
    next = steps.next(await run(...next.value))
  }
}

export const serviceKind = (platform: NodeJS.Platform = process.platform) => platform === 'darwin' ? 'launchd' : platform === 'linux' ? 'systemd' : undefined

function resolve(context: ServiceContext): Resolved {
  const platform = context.platform ?? process.platform
  const kind = serviceKind(platform)
  if (!kind) throw new Error(`No service manager known for ${platform}: run the daemon yourself, or leave it to be started on demand`)
  return {
    app: context.app, platform, kind, home: context.home ?? homedir(), user: context.user ?? userInfo().username,
    uid: context.uid ?? process.getuid?.() ?? 0, run: context.run ?? runnerFor(context.app, realRun),
  }
}

export const unitName = (app: AppConfig) => `${app.id}.service`
export const launchdLabel = (app: AppConfig) => `${app.bundleId ?? `dev.superego.${app.id}`}.daemon`

/** Where the unit or plist lives. */
export function servicePath(context: ServiceContext): string {
  const { app, kind, home } = resolve(context)
  return kind === 'systemd' ? join(home, '.config/systemd/user', unitName(app)) : join(home, 'Library/LaunchAgents', `${launchdLabel(app)}.plist`)
}

/**
 * A service runs the default instance: the one in `~/.<id>`. A copy with its own data dir or socket (tests, a second
 * instance) is never started or restarted by it.
 */
export const isDefaultInstance = (app: AppConfig, env: NodeJS.ProcessEnv = process.env) => !env[envName(app, 'HOME')] && !env[envName(app, 'SOCKET')]

/** Whether a service is installed for this app on this computer. False where there is no service manager. */
export function serviceInstalled(context: ServiceContext): boolean {
  if (!serviceKind(context.platform) || !isDefaultInstance(context.app)) return false
  return existsSync(servicePath(context))
}

/**
 * The command the installed service runs the daemon with, as its unit's ExecStart or its plist's ProgramArguments says.
 * Undefined when none is installed, or it can't be read.
 */
export function serviceCommand(context: ServiceContext): string[] | undefined {
  if (!serviceInstalled(context)) return undefined
  let text
  try { text = readFileSync(servicePath(context), 'utf8') } catch { return undefined }
  if (resolve(context).kind === 'launchd') {
    const array = text.match(/<key>ProgramArguments<\/key>\s*<array>([\s\S]*?)<\/array>/)?.[1]
    return array === undefined ? undefined : [...array.matchAll(/<string>([\s\S]*?)<\/string>/g)].map((m) => unxml(m[1]!))
  }
  const line = text.match(/^ExecStart=(.*)$/m)?.[1]
  return line === undefined ? undefined : [...line.matchAll(/"((?:[^"\\]|\\.)*)"|(\S+)/g)].map(([, quoted, bare]) =>
    (quoted !== undefined ? quoted.replace(/\\(.)/g, '$1') : bare!).replace(/%%/g, '%').replace(/\$\$/g, '$'))
}

const unxml = (text: string) => text.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&')

/**
 * Start this computer's daemon in the background, unless one is on its way: through its service when one is installed,
 * so it lives and restarts as the service says (and no daemon of another command takes the socket from the one the
 * service keeps starting), else with `command` and `env`. Answers whether it still is on its way (see `openLocal`). A
 * service's daemon names itself in the pid file as it claims the data folder (serve.ts), after loading its modules:
 * until then it's given as long as a daemon may take to start; once named, as long as it's on its way (one that lost
 * the folder to another names that one, and exits).
 */
export function startDaemon(context: ServiceContext, dataDir: string, command: string[], env: NodeJS.ProcessEnv): () => boolean {
  const starting = () => daemonStarting(dataDir)
  if (starting()) return starting
  const before = serviceInstalled(context) ? serviceJob(context) : undefined
  if (startService(context)) {
    const until = Date.now() + STARTING
    let named = false
    const job = watchJob(context, before, join(dataDir, 'daemon.log'))
    return () => {
      // Named: it's started, and is waited on as long as it's on its way. Not before the service failed it, though.
      if (!job.failed() && starting()) {
        job.stop()
        return named = true
      }
      const coming = !named && !job.failed() && Date.now() < until
      if (!coming) job.stop()
      return coming
    }
  }
  return spawnDaemon(dataDir, command, env)
}

/**
 * Watch the service's job, started after it was `before`, until it fails or `stop`: a broken service (its install gone,
 * its Node missing) fails as it starts, and is said, rather than waited on for as long as a daemon may take to start.
 */
function watchJob(context: ServiceContext, before: Job | undefined, log: string): { failed(): boolean; stop(): void } {
  const c = resolve(context)
  const run = runAsyncOf(context)
  let failed = false
  let stopped = false
  const until = Date.now() + STARTING
  const look = async () => {
    const job = parseJob(c.kind, await run(...jobQuery(c)))
    // A run since it was started (not the one that failed before) that ended badly, and nothing running now.
    if (job && job.attempt !== before?.attempt && (job.failed || (job.bad && !job.pid))) {
      failed = true
      console.error(`The ${c.kind} service's daemon failed to start${job.lastExit ? ` (exit ${job.lastExit})` : ''}. See ${log}.`)
    } else if (!stopped && Date.now() < until) setTimeout(() => void look().catch(lookFailed), 500).unref()
  }
  const lookFailed = (error: unknown) => console.error(`Couldn't ask the ${c.kind} service how its daemon is:`, error)
  void look().catch(lookFailed)
  return { failed: () => failed, stop: () => { stopped = true } }
}

/**
 * The service's job, as launchd or systemd says: the daemon it runs (`pid`), which run it's on (`attempt`: launchd's
 * runs, systemd's invocation), how its last run ended (`lastExit`, and whether that was `bad`: not a clean stop, nor a
 * restart's own exit), and whether systemd gave up on it (`failed`). Undefined when it isn't loaded.
 */
type Job = { pid?: number; runs?: number; attempt?: string; lastExit?: string; bad: boolean; failed: boolean }

const jobQuery = (c: Resolved): [string, string[]] => c.kind === 'launchd'
  ? ['launchctl', ['print', `gui/${c.uid}/${launchdLabel(c.app)}`]]
  : ['systemctl', ['--user', 'show', unitName(c.app), '--property=MainPID,NRestarts,Result,ExecMainStatus,ActiveState,InvocationID']]

function parseJob(kind: Resolved['kind'], result: RunResult): Job | undefined {
  if (result.code !== 0) return undefined
  const said = (pattern: RegExp) => result.stdout.match(pattern)?.[1]?.trim()
  if (kind === 'launchd') {
    const pid = Number(said(/^\s*pid = (\d+)/m)) || undefined
    const runs = Number(said(/^\s*runs = (\d+)/m)) || undefined
    const code = said(/^\s*last exit code = (.+)$/m)
    const signal = said(/^\s*last terminating signal = (.+)$/m)
    const exit = code && /^-?\d+/.test(code) ? Number.parseInt(code, 10) : undefined
    const bad = (exit !== undefined && exit !== 0 && exit !== RESTART_EXIT) || (signal !== undefined && !/\b15$/.test(signal))
    const lastExit = signal ?? (exit !== undefined ? String(exit) : undefined)
    return { bad, failed: false, ...(pid ? { pid } : {}), ...(runs ? { runs, attempt: String(runs) } : {}), ...(lastExit !== undefined ? { lastExit } : {}) }
  }
  const property = (name: string) => said(new RegExp(`^${name}=(.*)$`, 'm'))
  const pid = Number(property('MainPID')) || undefined
  const restarts = property('NRestarts')
  const outcome = property('Result')
  const status = property('ExecMainStatus')
  const attempt = property('InvocationID')
  const lastExit = outcome === 'signal' ? `signal ${status}` : status
  return {
    bad: outcome !== undefined && outcome !== 'success', failed: property('ActiveState') === 'failed',
    ...(pid ? { pid } : {}), ...(restarts !== undefined && /^\d+$/.test(restarts) ? { runs: Number(restarts) + 1 } : {}),
    ...(attempt ? { attempt } : {}), ...(lastExit !== undefined && lastExit !== '' ? { lastExit } : {}),
  }
}

function* jobSteps(context: ServiceContext): Steps<Job | undefined> {
  const c = resolve(context)
  return parseJob(c.kind, yield jobQuery(c))
}
const serviceJob = (context: ServiceContext) => drive(jobSteps(context), resolve(context).run)
/** The installed service's job (see `Job`), without blocking. Undefined with none installed, or not loaded. */
export const serviceJobAsync = async (context: ServiceContext) => serviceInstalled(context) ? driveAsync(jobSteps(context), runAsyncOf(context)) : undefined

/**
 * How the installed service has done: whether its last run failed, how many times it ran, and how that run ended. Runs
 * count restarts (an update's, `daemon restart`) as well as failures, so they say nothing of how often it failed.
 */
export type ServiceHealth = { failing: boolean; runs?: number; lastExit?: string }

/**
 * How the installed service has done, as launchd (`launchctl print`'s runs and last exit code) or systemd (`systemctl
 * show`'s restarts and result) says; undefined with none installed. It's failing when its last run ended badly (not a
 * restart's own exit) and it isn't running the daemon now (`daemonPid`, the one that answers, if any).
 */
export function serviceHealth(context: ServiceContext, daemonPid?: number): ServiceHealth | undefined {
  return serviceInstalled(context) ? healthOf(serviceJob(context), daemonPid) : undefined
}

/** The same, without blocking: for the app's main process. */
export async function serviceHealthAsync(context: ServiceContext, daemonPid?: number): Promise<ServiceHealth | undefined> {
  return serviceInstalled(context) ? healthOf(await driveAsync(jobSteps(context), runAsyncOf(context)), daemonPid) : undefined
}

function healthOf(job: Job | undefined, daemonPid: number | undefined): ServiceHealth {
  // Not loaded: it isn't running anything, nor failing to.
  if (!job) return { failing: false }
  return {
    failing: job.bad && !(job.pid && job.pid === daemonPid),
    ...(job.runs ? { runs: job.runs } : {}), ...(job.lastExit !== undefined ? { lastExit: job.lastExit } : {}),
  }
}

// A word of an ExecStart line: systemd expands % and $ there. Environment= expands only %: a $ in it is itself.
const systemdWord = (word: string, dollars = true) => /^[\w@+=:,./-]+$/.test(word) ? word
  : `"${word.replace(/[\\"]/g, '\\$&').replace(/%/g, '%%').replace(/\$/g, dollars ? '$$$$' : '$')}"`

/**
 * The exit code of a daemon that restarts itself under a service: the service starts it again. Any other clean exit
 * (`daemon stop`, a SIGTERM) leaves it stopped, and a crash brings it back.
 */
export const RESTART_EXIT = 75

export function systemdUnit(app: AppConfig, { command, env }: { command: string[]; env: Record<string, string> }): string {
  return [
    '[Unit]',
    `Description=${app.name} daemon`,
    '',
    '[Service]',
    `ExecStart=${command.map((word) => systemdWord(word)).join(' ')}`,
    ...Object.entries(env).map(([key, value]) => `Environment=${systemdWord(`${key}=${value}`, false)}`),
    // Back after a crash, and after a restart (an update, `daemon restart`), which exits RESTART_EXIT; a stop stays one.
    'Restart=on-failure',
    `RestartForceExitStatus=${RESTART_EXIT}`,
    `SuccessExitStatus=${RESTART_EXIT}`,
    'RestartSec=1',
    '',
    '[Install]',
    'WantedBy=default.target',
    '',
  ].join('\n')
}

const xml = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

export function launchdPlist(app: AppConfig, { command, env, log }: { command: string[]; env: Record<string, string>; log: string }): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${xml(launchdLabel(app))}</string>
  <key>ProgramArguments</key>
  <array>
${command.map((word) => `    <string>${xml(word)}</string>`).join('\n')}
  </array>
  <key>EnvironmentVariables</key>
  <dict>
${Object.entries(env).map(([key, value]) => `    <key>${xml(key)}</key><string>${xml(value)}</string>`).join('\n')}
  </dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key>
  <dict>
    <key>SuccessfulExit</key><false/>
  </dict>
  <key>ThrottleInterval</key><integer>2</integer>
  <key>StandardOutPath</key><string>${xml(log)}</string>
  <key>StandardErrorPath</key><string>${xml(log)}</string>
</dict>
</plist>
`
}

export type ServiceInstall = {
  kind: 'systemd' | 'launchd'; file: string
  /** Linux: whether lingering is on now, so the service starts at boot and survives a logout. Null: not applicable or unknown. */
  lingering: boolean | null
  /** Things that did not work and what to do about them. */
  notes: string[]
}

/**
 * Write the unit or plist and enable it (it starts at login, and at boot when lingering). It does not start it: the
 * caller hands over from a running daemon with `startService`. `command` runs the daemon; the service's environment is
 * this one's PATH (a service gets almost none) and which service it is, so the daemon can say so in `hello`.
 */
export function installService(context: ServiceContext, options: ServiceOptions): ServiceInstall {
  return drive(installSteps(context, options), resolve(context).run)
}

/** The same, without blocking: for the app's main process. */
export function installServiceAsync(context: ServiceContext, options: ServiceOptions): Promise<ServiceInstall> {
  return driveAsync(installSteps(context, options), runAsyncOf(context))
}

export type ServiceOptions = { command: string[]; env?: Record<string, string>; log: string }

function defaultService(context: ServiceContext) {
  const c = resolve(context)
  if (!isDefaultInstance(c.app)) throw new Error(`A service runs the default instance; unset ${envName(c.app, 'HOME')} and ${envName(c.app, 'SOCKET')} to change it`)
  return c
}

function* installSteps(context: ServiceContext, options: ServiceOptions): Steps<ServiceInstall> {
  const c = defaultService(context)
  const file = servicePath(context)
  const env: Record<string, string> = {
    PATH: process.env.PATH ?? '/usr/local/bin:/usr/bin:/bin',
    ...options.env, [envName(c.app, 'SERVICE')]: c.kind,
  }
  mkdirSync(dirname(file), { recursive: true })
  const notes: string[] = []
  if (c.kind === 'systemd') {
    writeFileSync(file, systemdUnit(c.app, { command: options.command, env }))
    const reload = yield ['systemctl', ['--user', 'daemon-reload']]
    if (reload.code !== 0) throw new Error(`systemctl --user is not available here: ${reload.stderr.trim() || 'no user service manager'}`)
    const enable = yield ['systemctl', ['--user', 'enable', unitName(c.app)]]
    if (enable.code !== 0) notes.push(`Could not enable the service: ${enable.stderr.trim()}`)
    const linger = yield ['loginctl', ['enable-linger', c.user]]
    let lingering: boolean | null = true
    if (linger.code !== 0) {
      const shown = yield ['loginctl', ['show-user', c.user, '--property=Linger']]
      lingering = shown.code !== 0 ? null : /^Linger=yes/m.test(shown.stdout)
    }
    if (lingering !== true) notes.push(`Lingering is off, so the daemon stops when ${c.user} logs out and does not start at boot. Ask an admin to run: loginctl enable-linger ${c.user}`)
    return { kind: c.kind, file, lingering, notes }
  }
  writeFileSync(file, launchdPlist(c.app, { command: options.command, env, log: options.log }))
  return { kind: c.kind, file, lingering: null, notes }
}

const diagnostic = (result: RunResult) => result.stderr.trim() || result.stdout.trim() || `exit ${result.code}`

/** Remove our service file. Without one we have no claim on a job of the same name. */
export function uninstallService(context: ServiceContext): boolean {
  const c = defaultService(context)
  const file = servicePath(c)
  let stat
  try { stat = lstatSync(file) } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false
    throw error
  }
  if (!stat.isFile()) throw new Error(`Cannot remove ${file}: not a regular file.`)
  drive(stopSteps(c), context.run ?? runnerFor(c.app, syncRunner(STOP_TIMEOUT)))
  if (c.kind === 'systemd') {
    const disabled = c.run('systemctl', ['--user', 'disable', unitName(c.app)])
    if (disabled.code !== 0) throw new Error(`Could not disable the service; kept ${file}: ${diagnostic(disabled)}`)
  }
  try { rmSync(file) } catch (error) { throw new Error(`Could not remove ${file}: ${error}`) }
  if (c.kind === 'systemd') {
    const reload = c.run('systemctl', ['--user', 'daemon-reload'])
    if (reload.code !== 0) throw new Error(`${file} removed, but systemctl --user daemon-reload failed. Retry that command: ${diagnostic(reload)}`)
  }
  return true
}

const stopCommand = (c: Resolved): [string, string[]] => c.kind === 'systemd'
  ? ['systemctl', ['--user', 'stop', unitName(c.app)]]
  : ['launchctl', ['bootout', `gui/${c.uid}/${launchdLabel(c.app)}`]]

// A failed bootout can mean the agent was never loaded. A loaded but idle job
// still owns the old definition: starting it would kickstart the wrong install.
function* stopSteps(c: Resolved): Steps<void> {
  const stop = yield stopCommand(c)
  if (stop.code === 0) return
  const check = yield c.kind === 'launchd' ? jobQuery(c)
    : ['systemctl', ['--user', 'show', unitName(c.app), '--property=ActiveState,MainPID']]
  const absent = c.kind === 'launchd' ? check.code === 113
    : check.code === 0 && /^ActiveState=inactive$/m.test(check.stdout) && /^MainPID=0$/m.test(check.stdout)
  if (!absent) throw new Error(`Could not confirm the ${c.kind} service stopped; kept ${servicePath(c)}. Stop: ${diagnostic(stop)}. Status: ${diagnostic(check)}`)
}

/** Stop without removing the service. Allow time for the daemon to close. */
export async function stopServiceAsync(context: ServiceContext): Promise<void> {
  await driveAsync(stopSteps(defaultService(context)), runAsyncOf(context, STOP_TIMEOUT))
}

/** Start the daemon through its service (a no-op when it is running). False when that did not work: start it yourself. */
export function startService(context: ServiceContext): boolean {
  return serviceInstalled(context) && drive(startSteps(context), resolve(context).run)
}

/** The same, without blocking: for the app's main process. */
export async function startServiceAsync(context: ServiceContext): Promise<boolean> {
  return serviceInstalled(context) && driveAsync(startSteps(context), runAsyncOf(context))
}

function* startSteps(context: ServiceContext): Steps<boolean> {
  const c = resolve(context)
  if (c.kind === 'systemd') {
    return (yield ['systemctl', ['--user', 'start', unitName(c.app)]]).code === 0
  }
  const target = `gui/${c.uid}/${launchdLabel(c.app)}`
  if ((yield ['launchctl', ['print', target]]).code === 0) return (yield ['launchctl', ['kickstart', target]]).code === 0
  return (yield ['launchctl', ['bootstrap', `gui/${c.uid}`, servicePath(context)]]).code === 0
}

/**
 * How a restarting daemon hands over to its successor. Under a service it exits RESTART_EXIT and the service starts it
 * again (`manager`). Not under one but with one installed (`daemon install` handing over a daemon started on demand),
 * it starts the service and exits (`service`). Else, or when starting the service failed, it spawns the successor
 * itself (`self`).
 */
export function restartVia(context: ServiceContext, under: Service | null): 'manager' | 'service' | 'self' {
  if (under) return 'manager'
  return startService(context) ? 'service' : 'self'
}

const restartEnvPath = (dataDir: string) => join(dataDir, 'restart-env.json')

/**
 * What a restart adds to the environment, for a successor the service starts: the service gives it only the unit's
 * own, so the daemon leaves the rest here (0600) and the successor takes it when it starts (see `takeRestartEnv`).
 */
export const saveRestartEnv = (dataDir: string, env: Record<string, string>) => writeAtomic(restartEnvPath(dataDir), JSON.stringify(env))

/** What a restart left for this daemon, read once and removed. */
export function takeRestartEnv(dataDir: string): Record<string, string> {
  const path = restartEnvPath(dataDir)
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>
    return Object.fromEntries(Object.entries(parsed).filter((e): e is [string, string] => typeof e[1] === 'string'))
  } catch { return {} } finally { rmSync(path, { force: true }) }
}

export type Service = 'systemd' | 'launchd'

/**
 * The service that started this daemon, if any: what its unit or agent put in its environment (`<ID>_SERVICE`), taken
 * out of it as the daemon starts. It says so of this process alone: what the daemon runs (agents, processes, a daemon
 * one of them starts, the tests of one) wasn't started by the service, and would otherwise hand its restarts to a
 * service that isn't running it. Nor is a copy with a data dir or socket of its own, whatever it inherited.
 */
export function takeService(app: AppConfig, env: NodeJS.ProcessEnv = process.env): Service | null {
  const name = envName(app, 'SERVICE')
  const value = env[name]
  delete env[name]
  return isDefaultInstance(app, env) && (value === 'systemd' || value === 'launchd') ? value : null
}

/**
 * Whether this daemon will outlive a logout and a reboot. Under a systemd unit that depends on lingering; under a launchd
 * agent on the login session (a Mac that stays logged in keeps it), so that is not known; with no service nothing
 * brings it back. Asking systemd takes a moment, so this doesn't block: the daemon asks once a minute at most.
 */
export async function keepsRunning(app: AppConfig, service: Service | null, options: { run?: (command: string, args: string[]) => RunResult | Promise<RunResult>; user?: string } = {}): Promise<KeepsRunning> {
  if (service !== 'systemd') return { service, afterLogout: service === 'launchd' ? null : false }
  const run = options.run ?? runnerFor(app, realRunAsync())
  const result = await run('loginctl', ['show-user', options.user ?? userInfo().username, '--property=Linger'])
  return { service, afterLogout: result.code !== 0 ? null : /^Linger=yes/m.test(result.stdout) }
}
