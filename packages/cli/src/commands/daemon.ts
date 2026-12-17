// `superego daemon …` and `superego connect`: running, inspecting, stopping, restarting, installing/uninstalling this
// computer's daemon service, and bridging stdio to it.
import { createConnection } from 'node:net'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { machineHub, openLocal } from '@superegotools/client'
import {
  daemonStarting, dataDirOwner, foreignParts, homePath, installOf, installService, isListening, ownerName, readBuild,
  serviceHealth, startService, takeOver, TAKE_OVER_WAIT, uninstallService, untilExited,
  type ForeignPart, type ServiceHealth, type ServiceInstall,
} from '@superegotools/daemon/client'
import { RpcError, type Hello } from '@superegotools/protocol'
import { readLine, type CliRuntime, type Machine } from '../runtime.ts'

/** A part of this computer's Superego another install has, with the command that makes it this install's. */
type Foreign = ForeignPart & { fix: string }

/**
 * Who has this computer's daemon, its service and its command line, against this install (the one this command runs
 * from): the parts another install has (see owner.ts), and how the service has done.
 */
function ownership(rt: CliRuntime, hello?: Hello): { install: string | undefined; foreign: Foreign[]; service?: ServiceHealth & { fix?: string } } {
  const ours = rt.installedDaemon().command
  const parts = foreignParts({ app: rt.app }, { ours, ...(hello?.machine.command ? { running: hello.machine.command } : {}) })
  const replace = `${rt.app.id} daemon install --replace`
  const fixOf = (part: ForeignPart): string => {
    if (part.part === 'command-line') {
      return rt.packaged() || rt.appImage() ? `${rt.app.name} → Settings → App & CLI → Command line → Install` : `${resolve(rt.appDir(), '..')}/scripts/install-machine.sh --checkout`
    }
    // A daemon another install runs on demand too: stopped alone, that install's next client would start it again.
    return replace
  }
  // The command line first: until it's this install's, `<id>` runs the other's.
  const foreign = [...parts].sort((a, b) => Number(b.part === 'command-line') - Number(a.part === 'command-line')).map((part) => ({ ...part, fix: fixOf(part) }))
  const health = serviceHealth({ app: rt.app }, hello?.machine.pid)
  const service = health && { ...health, ...(health.failing ? { fix: `${rt.app.id} daemon install` } : {}) }
  return { install: installOf(ours), foreign, ...(service ? { service } : {}) }
}

/** `daemon status`'s lines on who has what, and the service failing: each with its fix. */
function sayOwnership(rt: CliRuntime, { install, foreign, service }: ReturnType<typeof ownership>) {
  const mine = install ? ` (${homePath(install)})` : ''
  for (const part of foreign) {
    const name = part.part === 'command-line' ? homePath(part.file) : part.part === 'daemon' ? 'The daemon' : 'The service'
    console.log(`${name} runs ${homePath(part.install)}, not this install${mine}. Switch: ${part.fix}`)
  }
  if (service?.failing && !foreign.some((part) => part.part === 'service')) {
    console.log(`The service's last run failed${service.lastExit ? ` (exit ${service.lastExit})` : ''}. See ${homePath(join(rt.dataDir, 'daemon.log'))}; reinstall it: ${service.fix}`)
  }
}

/** Whether the daemon on its way (see `daemonStarting`), if one is, listens by the time it's started or given up on. */
async function startedByThen(rt: CliRuntime) {
  while (daemonStarting(rt.dataDir)) {
    if (await isListening(rt.socket)) return true
    await new Promise((done) => setTimeout(done, 100))
  }
  return isListening(rt.socket)
}

/** Until the daemon `pid` has exited: one still running after a minute fails the command. */
async function gone(rt: CliRuntime, pid: number) {
  if ((await untilExited([pid], TAKE_OVER_WAIT)).length) {
    throw new RpcError('timeout', `Daemon ${pid} is still running after a minute.`, { hint: `See ${homePath(join(rt.dataDir, 'daemon.log'))}` })
  }
}

async function restartDaemon(rt: CliRuntime, local: Machine, now: boolean) {
  const before = await rt.on(local, async (call, hello) => {
    // This shell's environment goes along, as it would to a daemon this started: keys from `box run`, say. Only what is
    // set, so a restart adds and never takes away.
    const env = Object.fromEntries(Object.entries(process.env).filter((e): e is [string, string] => Boolean(e[1])))
    const result = await call('daemon.restart', { build: hello.machine.build, interrupt: now, env })
    if (!result.restarted) {
      throw new RpcError('busy', 'Agents are working, so the daemon was not restarted.', { hint: `Wait for them, or: ${rt.app.id} daemon restart --now (they resume after the restart).` })
    }
    return hello
  })
  await gone(rt, before.machine.pid)
  const after = await rt.on(local, async (_call, hello) => hello)
  return { before, after }
}

function handoverOf(rt: CliRuntime, installed: ServiceInstall, { machine }: Hello, command: string[], replacing = false) {
  const running = machine.command && installOf(machine.command)
  if (running ? running !== installOf(command) : replacing) {
    const reason = running ? `Daemon ${machine.pid} runs ${homePath(running)}, not this install.` : `Could not verify daemon ${machine.pid}'s install.`
    throw new Error(`Takeover incomplete. ${reason} Check ${rt.app.id} daemon status.`)
  }
  return machine.keepsRunning.service === installed.kind
    ? `Daemon ${machine.pid} runs under ${installed.kind}.`
    : `Daemon ${machine.pid} is not running under ${installed.kind}. Check ${homePath(join(rt.dataDir, 'daemon.log'))}, then run ${rt.app.id} daemon restart.`
}

async function daemonStatus(rt: CliRuntime, local: Machine, running: boolean) {
  const installed = readBuild(rt.installedDaemon().dir)
  if (!running) {
    const owners = ownership(rt)
    // A daemon holding the data folder without listening: starting, or stuck stopping.
    const holder = dataDirOwner(rt.dataDir)
    return rt.print({ running: false, installed, ...(holder ? { holder } : {}), ...owners }, () => {
      console.log(holder ? `Not running: ${ownerName(holder)} holds ${homePath(rt.dataDir)} but isn't listening.` : 'Not running.')
      sayOwnership(rt, owners)
    })
  }
  const hello = await rt.on(local, async (_call, hello) => hello)
  const owners = ownership(rt, hello)
  // Another install's daemon runs its own code: this one's build says nothing of it.
  const theirs = owners.foreign.some((part) => part.part === 'daemon')
  const current = hello.machine.build === installed
  return rt.print({ running: true, ...hello.machine, installed, current, ...owners }, () => {
    console.log(`Running: pid ${hello.machine.pid}, build ${hello.machine.build}, ${rt.socket}`)
    if (!current && !theirs) console.log(`An update is installed (build ${installed}). Restart with: ${rt.app.id} daemon restart`)
    sayOwnership(rt, owners)
  })
}

async function daemonStop(rt: CliRuntime, local: Machine, running: boolean) {
  // One on its way (starting, or a restart's successor) is stopped once it listens, not left to start after this.
  if (!running && !(await startedByThen(rt))) return rt.print({ stopped: false }, () => console.log('Not running.'))
  const { pid } = (await rt.on(local, async (_call, hello) => hello)).machine
  process.kill(pid, 'SIGTERM')
  await gone(rt, pid)
  return rt.print({ stopped: true, pid }, () => console.log(`Stopped daemon ${pid}. Running agents stop with it.`))
}

async function daemonRestart(rt: CliRuntime, local: Machine, running: boolean, now: boolean) {
  if (!running) {
    // Connecting starts it.
    const hello = await rt.on(local, async (_call, hello) => hello)
    return rt.print({ restarted: true, build: hello.machine.build }, () => console.log(`Started daemon ${hello.machine.pid}, build ${hello.machine.build}.`))
  }
  const { before, after } = await restartDaemon(rt, local, now)
  return rt.print({ restarted: true, from: before.machine.build, build: after.machine.build }, () =>
    console.log(`Restarted: build ${before.machine.build} → ${after.machine.build}, pid ${after.machine.pid}.`))
}

async function daemonInstall(rt: CliRuntime, local: Machine, running: boolean, now: boolean, replace: boolean) {
  const { command, env } = rt.installedDaemon()
  // Another install's service or daemon is only replaced when asked: two installs fight over one daemon.
  const hello = running ? await rt.on(local, async (_call, hello) => hello) : undefined
  const theirs = ownership(rt, hello).foreign.filter((part) => part.part !== 'command-line')
  if (theirs.length && !replace) {
    const what = `${theirs.map((part) => part.part === 'service' ? 'service' : 'daemon').join(' and ')} ${theirs.length > 1 ? 'run' : 'runs'} ${homePath(theirs[0]!.install)}`
    const asked = !rt.json && process.stdin.isTTY && process.stdout.isTTY
    if (!asked || !/^y(es)?$/i.test(await readLine(`This computer's ${what}. Replace with this install's? [y/N] `))) {
      throw new RpcError('invalid', `This computer's ${what}.`, { hint: `Replace with this install's: ${rt.app.id} daemon install --replace` })
    }
  }
  const service = { command, log: join(rt.dataDir, 'daemon.log'), ...(env.ELECTRON_RUN_AS_NODE ? { env: { ELECTRON_RUN_AS_NODE: env.ELECTRON_RUN_AS_NODE } } : {}) }
  let installed: ServiceInstall
  let handover: string
  let replaced = ''
  if (theirs.length) {
    // This install's service written over theirs, their daemon stopped and waited on, ours started (takeOver).
    const working = hello ? (await rt.on(local, (call) => call('thread.list', {}))).filter((t) => t.status.state === 'working').length : 0
    installed = (await takeOver({ app: rt.app }, {
      dataDir: rt.dataDir, service, working, now, ...(hello ? { pid: hello.machine.pid } : {}),
      hint: `Wait for them, or: ${rt.app.id} daemon install --replace --now (they resume after).`,
    })).installed!
    const after = await rt.on(local, async (_call, hello) => hello)
    const what = theirs.some((part) => part.part === 'service') ? 'service' : 'daemon'
    replaced = ` Replaced ${homePath(theirs[0]!.install)}'s ${what}.`
    handover = handoverOf(rt, installed, after, command, true)
  } else {
    installed = installService({ app: rt.app }, service)
    // A daemon already running (started on demand) is handed over to the service, unless agents are working in it.
    if (running) {
      try {
        const { after } = await restartDaemon(rt, local, false)
        handover = handoverOf(rt, installed, after, command)
      } catch (error) {
        if (!(error instanceof RpcError && error.kind === 'busy')) throw error
        handover = `Agents are working. Restart when they finish: ${rt.app.id} daemon restart`
      }
    } else handover = startService({ app: rt.app }) ? `Asked ${installed.kind} to start the daemon.` : `Could not start it now. Retry with ${rt.app.id} connect --start.`
  }
  return rt.print({ ...installed, handover, ...(theirs.length ? { replaced: theirs[0]!.install } : {}) }, () => {
    console.log(`Installed the ${installed.kind} service ${installed.file}.${replaced} ${handover}`)
    if (installed.lingering === true) console.log('Lingering is on: it starts at boot and keeps running after you log out.')
    for (const note of installed.notes) console.log(note)
  })
}

export async function daemonCommand(rt: CliRuntime, sub: string | undefined, now: boolean, replace = false) {
  // The app's own daemon entry (Superego's sets up its bundled extensions); without one, a plain daemon: the core only,
  // as this package knows no app's extensions.
  if (!sub) return rt.options.daemon
    ? void await import(pathToFileURL(rt.options.daemon).href)
    : (await import('@superegotools/daemon')).serveDaemon({ app: rt.app, dataDir: rt.dataDir, socket: rt.socket, reach: (dir, self) => machineHub({ app: rt.app, dataDir: dir, self }) })
  if (sub === 'uninstall') {
    const removed = uninstallService({ app: rt.app })
    return rt.print({ removed }, () => console.log(removed ? 'Removed the service.' : 'No service file to remove.'))
  }
  const local: Machine = { id: 'local', label: 'This computer' }
  const running = await isListening(rt.socket)
  if (sub === 'status') return daemonStatus(rt, local, running)
  if (sub === 'stop') return daemonStop(rt, local, running)
  if (sub === 'restart') return daemonRestart(rt, local, running, now)
  if (sub === 'install') return daemonInstall(rt, local, running, now, replace)
  throw new RpcError('usage', `Unknown: ${rt.app.id} daemon ${sub}`)
}

/** Splice stdio to this computer's daemon without parsing anything: the transport stays dumb, ssh does auth. */
export async function bridge(rt: CliRuntime, start: boolean) {
  if (start && !(await isListening(rt.socket))) await openLocal(rt.socket, rt.startLocal, rt.dataDir).then((t) => t.close())
  const conn = createConnection(rt.socket)
  conn.on('error', (error) => { console.error(`${rt.app.id} connect: ${error.message}`); process.exit(1) })
  process.stdin.pipe(conn)
  conn.pipe(process.stdout)
  conn.on('close', () => process.exit(0))
}
