import { spawn } from 'node:child_process'
import { rmSync } from 'node:fs'
import { writeFile } from 'node:fs/promises'
import type { Server } from 'node:net'
import { basename } from 'node:path'
import { appImageCommand, leaveAppImage } from './appimage.ts'
import { readBuild } from './build.ts'
import { openDaemon } from './daemon.ts'
import { RESTART_EXIT, restartVia, saveRestartEnv, takeRestartEnv, takeService } from './service.ts'
import { isListening, listen } from './server.ts'
import { sweepSnapshots } from './snapshot.ts'
import { appEnv, defaultDataDir, namedPid, pidPath, socketPath } from './paths.ts'
import { claimOrLeave, leaveUnstarted } from './claim.ts'
import { readLoginEnv, resolvingMark } from './login-env.ts'
import { LOCAL_SERVERS } from './agent-settings.ts'
import { threadEnv, type AppConfig, type MachineInfo } from '@superegotools/protocol'
import type { DaemonExtension } from './extension.ts'
import type { MachineReach } from './relay.ts'

/** Run a daemon on `socket` until SIGINT/SIGTERM. Used by `superego daemon` and by the Electron app's daemon process. */
export async function serveDaemon({ app, dataDir = defaultDataDir(app), socket = socketPath(app, dataDir), defaultCwd, extensions = [], webRoot, appProfiles, reach, closeWithin = 30_000 }: {
  app: AppConfig; dataDir?: string; socket?: string; defaultCwd?: string; extensions?: DaemonExtension[]
  /** The window's build, for Web access. */
  webRoot?: string
  /** The profiles that ship with the app (see DaemonOptions). */
  appProfiles?: string
  /** The other machines this daemon reaches, from that same list (see relay.ts). */
  reach?: (dataDir: string, self: MachineInfo) => MachineReach
  /** How long closing may take (a stop, a restart) before the daemon leaves without it finishing: 30s. */
  closeWithin?: number
}) {
  // A promise something forgot to wait on, failing (a request a listener didn't answer, say): one mistake of the daemon's,
  // said in its log, not a reason to drop every thread and client it serves, as Node would by default.
  process.on('unhandledRejection', (reason) => console.error('Unhandled failure (the daemon carries on):', reason))
  const build = readBuild(import.meta.dirname)
  const pidFile = pidPath(dataDir)
  // The data folder is this daemon's alone, or it leaves it be, before it reads or opens anything there (see claim.ts):
  // claimed by the launcher already, for a built daemon (see snapshot.ts). Before the service is taken from the
  // environment: one that loses exits cleanly under a service, so it isn't started again and again.
  const claim = await claimOrLeave(app, dataDir, build)
  // Before anything it starts could inherit it.
  const service = takeService(app)
  // Started from an AppImage (appimage.ts): its environment isn't the agents', and its mount goes when this daemon does.
  const appImage = leaveAppImage()
  // What runs this daemon, run again for its successor (see restart below), and said in hello.
  const command = appImage
    ? [...appImageCommand(appImage, basename(process.argv[1]!)), ...process.argv.slice(2)]
    : [process.execPath, ...process.execArgv, ...process.argv.slice(1)]
  // A daemon from before the claim (an older build) doesn't take it, but listens.
  if (await isListening(socket)) {
    claim.release()
    leaveUnstarted(app, dataDir, `a daemon already listens on ${socket}`)
  }
  // Named as the daemon on its way, for clients that would otherwise start another meanwhile (see daemonStarting).
  await writeFile(pidFile, String(process.pid))
  // What the restart that started this daemon brought, when a service started it (see restart below).
  const carried = takeRestartEnv(dataDir)
  Object.assign(process.env, carried)
  let restart = async (_env: Record<string, string>) => {}
  const agentsDir = appEnv(app)('AGENTS')
  // <ID>_LOGIN_ENV=off: only the daemon's own environment (the app's tests, which start without keys). <ID>_OLLAMA and
  // <ID>_LMSTUDIO: where setup looks for them instead of their usual address.
  const loginEnv = appEnv(app)('LOGIN_ENV') === 'off' ? undefined : () => readLoginEnv({ mark: resolvingMark(app) })
  // As it was started, before the login shell's is taken in (`takeLoginEnv`): what a successor is started with, so it
  // reads the shell afresh, and what the shell no longer sets goes.
  // Less a thread's mark, which openDaemon takes from it as it does from the process's.
  const { [threadEnv(app)]: _thread, ...startedEnv } = process.env
  const localServers = LOCAL_SERVERS.map((server) => ({ ...server, baseUrl: appEnv(app)(server.id.toUpperCase()) ?? server.baseUrl }))
  const daemon = await openDaemon({ app, dataDir, service, command, localServers, ...(loginEnv ? { loginEnv, takeLoginEnv: true } : {}), defaultCwd: appEnv(app)('CWD') ?? defaultCwd ?? process.cwd(), build, extensions, ...(webRoot ? { webRoot } : {}), ...(appProfiles ? { appProfiles } : {}), ...(agentsDir ? { agentsDir } : {}), ...(reach ? { reach: (self: MachineInfo) => reach(dataDir, self) } : {}), onRestart: (env) => void restart(env) })
  let server: Server | undefined
  // Closed once, however many ask (a stop during a restart), and within `closeWithin`: one that fails closing, or never
  // finishes (an extension's teardown, say), is said and left. The daemon leaves either way: one that kept the folder
  // with nothing listening would have every daemon started after it leave too, naming it.
  let closing: Promise<void> | undefined
  const close = () => closing ??= new Promise<void>((resolve) => {
    const late = setTimeout(() => {
      console.error(`${app.id} daemon ${process.pid} didn't finish closing in ${closeWithin / 1000}s; leaving without it`)
      resolve()
    }, closeWithin)
    Promise.resolve().then(() => { server?.close(); return daemon.close() })
      .catch((error: unknown) => console.error(`${app.id} daemon ${process.pid} failed closing; leaving anyway:`, error))
      .finally(() => { clearTimeout(late); resolve() })
  })
  // Done with the data folder: its pid file gone, unless it names another daemon by now, and the folder let go.
  const leave = () => {
    try { if (namedPid(dataDir) === process.pid) rmSync(pidFile, { force: true }) } catch (error) { console.error('Could not remove the pid file:', error) }
    claim.release()
  }
  const stop = async () => {
    try { await close() } finally {
      leave()
      process.exit(0)
    }
  }
  // Stopped from before it listens: a client may stop it the moment it answers, and a signal with no handler yet would
  // kill it outright, closing nothing.
  process.on('SIGINT', stop)
  process.on('SIGTERM', stop)
  server = await listen(daemon, socket)
  await writeFile(pidFile, String(process.pid))
  console.error(`${app.id} daemon ${process.pid} on ${socket}, build ${build}`)
  // This data dir's daemon now: the snapshots of builds it doesn't run are no one's (see snapshot.ts). Housekeeping, so
  // one that can't be removed is said here and left for the next start.
  try { sweepSnapshots(dataDir, import.meta.dirname) } catch (error) { console.error(`Could not remove old snapshots of the build: ${error instanceof Error ? error.message : String(error)}`) }
  // The successor is this same command with this same environment, so whatever the daemon was started with (API keys
  // from `box run`, say) outlives restarts, plus what the restart brought: `box run superego daemon restart` adds keys
  // to a daemon started without them, and a restart from a plain shell takes none away. The code it runs is whatever
  // is installed now. Clients wait meanwhile (see daemonStarting). A service starts its successor with the unit's
  // environment, so what this one had beyond it (what earlier restarts carried, and this one's) is left for it to take.
  // Started from an AppImage, the successor is this entry of the AppImage file, whatever version an update made it:
  // the mount this one runs from goes with it (`command`, above).
  // The successor takes the folder once this daemon lets it go, before starting it (or the service does): it comes to
  // a folder no one holds. Meanwhile the pid file names this daemon, then the successor, so clients wait.
  // A step failing on the way (a full disk) is said, and the daemon still leaves: with no successor, the next client
  // starts one.
  restart = async (env) => {
    try {
      await writeFile(pidFile, String(process.pid))
      await close()
      const extra = { ...carried, ...env }
      await saveRestartEnv(dataDir, extra)
      if (service) { leave(); process.exit(RESTART_EXIT) }
      claim.release()
      const via = restartVia({ app }, service)
      if (via === 'service') { leave(); process.exit(0) }
      takeRestartEnv(dataDir)
      const successor = spawn(command[0]!, command.slice(1), { detached: true, stdio: ['ignore', 'inherit', 'inherit'], env: { ...startedEnv, ...env } })
      successor.unref()
      await writeFile(pidFile, String(successor.pid))
      process.exit(0)
    } catch (error) {
      console.error(`${app.id} daemon ${process.pid} failed restarting; leaving:`, error)
      await close()
      leave()
      process.exit(service ? RESTART_EXIT : 1)
    }
  }
}
