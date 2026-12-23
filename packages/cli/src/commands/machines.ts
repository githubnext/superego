// `superego machines …` and `superego connect --update`: listing, probing, logging in, adding/removing, and updating
// remote machines.
import { spawn, spawnSync } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import {
  controlPath, loginArgs, masterAlive, routeOf, runUpdate, UiAllowStore, updateScript,
  type MachineConfig,
} from '@superegotools/client'
import {
  compareVersions, driftPhrase, machineConsent, RpcError, versionOf,
  type AppConfig, type Hello, type MachineEntry,
} from '@superegotools/protocol'
import { parsePositiveSeconds, PROBE, table, type CliRuntime, type Machine } from '../runtime.ts'

type MachineProbe =
  | (Machine & { state: 'disabled'; drift?: ReturnType<typeof compareVersions> })
  | (Machine & { state: 'answers'; hostname: string; features: Hello['features']; version: ReturnType<typeof versionOf>; keepsRunning: Hello['machine']['keepsRunning']; drift?: ReturnType<typeof compareVersions> })
  | (Machine & { state: 'needs login' | 'host key' | 'not answering' | 'error'; error: string; kind: string; drift?: ReturnType<typeof compareVersions> })

/** Whether a daemon's `keepsRunning` says it will go away. Unknown (a launchd agent) is not a warning. */
const stopsEarly = (keeps: Hello['machine']['keepsRunning']) => keeps.service === null || keeps.afterLogout === false

function formatMachineStatus(row: MachineProbe, app: AppConfig): string {
  let base: string
  if (row.state === 'disabled') {
    base = row.state
  } else if (row.state === 'answers') {
    const warning = row.config && stopsEarly(row.keepsRunning)
      ? ` - stops at logout or reboot: run ${app.id} daemon install there`
      : ''
    base = `${row.state} (${row.hostname})${warning}`
  } else if (row.kind === 'needs_login') {
    base = `needs login: ${app.id} machines login ${row.label}`
  } else if (row.kind === 'timeout') {
    base = 'not answering (timed out connecting)'
  } else {
    base = `${row.state}: ${row.error}`
  }
  const drift = row.drift ? driftPhrase(row.drift, app.name) : ''
  return drift ? `${base} · runs ${drift}` : base
}

/** How a machine an extension made stands, as this computer's daemon says: it alone reaches it. */
function formatOwnedStatus({ state, sleep, error, machine }: MachineEntry): string {
  if (state === 'connected') return `answers (${machine?.hostname ?? 'connected'})`
  if (state === 'asleep' || state === 'waking') return sleep?.problem ? `${state}: ${sleep.problem}` : sleep?.pausing ? `${state} (being stopped)` : state
  return `not answering: ${error ?? state}`
}

/** Each machine, and whether it answers within `seconds` (PROBE's, unless given). */
async function listMachines(rt: CliRuntime, seconds?: string) {
  const deadline = (parsePositiveSeconds(seconds) ?? PROBE / 1000) * 1000
  const all: Machine[] = [{ id: 'local', label: 'This computer' }, ...rt.machines.list().map((config) => ({ id: config.id, label: config.label, remote: true, config }))]
  // Known of by this computer's daemon alone; one that can't say is a row of its own already (This computer's).
  const owned = await rt.ownedMachines().catch((error: unknown) => { console.error(`The machines extensions made: ${error instanceof Error ? error.message : String(error)}`); return [] })
  const rows: MachineProbe[] = await Promise.all(all.map(async (machine): Promise<MachineProbe> => {
    if (machine.config && !machine.config.enabled) return { ...machine, state: 'disabled' }
    try {
      const { transport, hello } = await rt.connect(machine, undefined, { deadline })
      transport.close()
      return { ...machine, state: 'answers', hostname: hello.machine.hostname, features: hello.features, version: versionOf(hello), keepsRunning: hello.machine.keepsRunning }
    } catch (error) {
      const kind = error instanceof RpcError ? error.kind : 'error'
      const state = kind === 'needs_login' || kind === 'tailscale_auth' ? 'needs login'
        : kind.startsWith('host_key') ? 'host key'
        : kind === 'timeout' ? 'not answering'
        : 'error'
      return { ...machine, state, error: error instanceof Error ? error.message : String(error), kind }
    }
  }))
  // Each machine's Superego next to this computer's.
  const here = rows[0]?.state === 'answers' ? rows[0].version : undefined
  const described: MachineProbe[] = rows.map((row) => {
    const drift = row.config && row.state === 'answers' ? compareVersions(here, row.version) : undefined
    return drift ? { ...row, drift } : row
  })
  rt.print([...described, ...owned.map((machine) => ({ ...machine, state: machine.owned!.state === 'connected' ? 'answers' : machine.owned!.state }))], () => table([
    ...described.map((row) => [
      row.id === 'local' ? 'local' : row.id.slice(0, 8),
      row.label,
      row.config ? routeOf(row.config, rt.app) : 'this computer',
      formatMachineStatus(row, rt.app),
    ]),
    ...owned.map(({ id, label, owned: entry }) => [id.slice(0, 8), label, `${entry!.kind?.noun ?? 'machine'}${entry!.kind?.detail ? ` at ${entry!.kind.detail}` : ''} (${entry!.owner})`, formatOwnedStatus(entry!)]),
  ]))
}

/** Run ssh in this terminal, so it can ask, and leave a master behind that links and commands ride. */
async function loginCommand(rt: CliRuntime, machine: Machine) {
  const config = machine.config!
  if (config.via) throw new RpcError('invalid', `${machine.label} is reached with a command, not ssh: there is no login`)
  const control = controlPath(rt.dataDir, config.target)
  if (!(await masterAlive(control, config.target))) {
    mkdirSync(dirname(control), { recursive: true, mode: 0o700 })
    const result = spawnSync('ssh', [...loginArgs(control), '--', config.target], { stdio: 'inherit' })
    if (result.status !== 0) throw new RpcError('login_failed', `ssh did not log in to ${config.target}`)
  }
  // The master is what they ride now: check it gets to a daemon.
  try {
    const { transport, hello } = await rt.connect(machine)
    transport.close()
    if (!config.daemonId) await rt.machines.update(config.id, { daemonId: hello.machine.id })
    return rt.print({ ok: true, hostname: hello.machine.hostname }, () => console.log(`Logged in to ${machine.label} (${hello.machine.hostname}).`))
  } catch (error) {
    return rt.print({ ok: true, answers: false }, () => console.log(`Logged in to ${machine.label}, but ${rt.app.name} doesn't answer there yet: ${(error as Error).message}`))
  }
}

/**
 * Update the Superego on a machine: its own install script, reached as the machine is, its output passed on as it
 * goes. The script restarts the daemon there, which interrupts agents at work: only with `now`.
 */
async function updateMachine(rt: CliRuntime, machine: Machine & { config: MachineConfig }, now: boolean) {
  // One that doesn't answer may still update (a daemon that won't start, say): then there's no work to interrupt.
  const before = await rt.on(machine, async (call, hello) => ({ hello, threads: await call('thread.list', {}) }), { deadline: PROBE }).catch(() => undefined)
  const working = before?.threads.filter((t) => t.status.state === 'working') ?? []
  if (working.length && !now) {
    throw new RpcError('busy', `${working.length === 1 ? 'An agent is' : `${working.length} agents are`} working on ${machine.label}, and updating restarts its daemon.`, {
      hint: `Wait for them, or: ${rt.app.id} machines update ${machine.label} --now (they resume after the restart).`,
    })
  }
  await runUpdate(machine.config, rt.app, { dataDir: rt.dataDir, now, onOutput: (text) => process.stderr.write(text) })
  const after = await rt.on(machine, async (_call, hello) => hello)
  const short = (commit?: string) => commit?.slice(0, 7) ?? 'unknown'
  rt.print({ updated: true, from: before && versionOf(before.hello), to: versionOf(after) }, () =>
    console.log(`Updated ${machine.label}: ${short(before?.hello.machine.commit)} → ${short(after.machine.commit)}, daemon ${after.machine.pid}.`))
}

const MACHINE_ACTION_SAY: Record<string, string> = {
  rm: 'Removed',
  enable: 'Enabled',
  disable: 'Disabled',
  trust: 'Will trust whoever answers at',
}

/** What's done with a machine an extension made: woken, or removed with what's on it. Both the user's, and this computer's daemon's to do. */
async function ownedCommand(rt: CliRuntime, sub: string, machine: Machine & { owned: MachineEntry }) {
  const local: Machine = { id: 'local', label: 'This computer' }
  const noun = machine.owned.kind?.noun ?? 'machine'
  if (sub === 'wake') {
    rt.userOnly(`Wake ${machine.label}`)
    if (!rt.json) console.log(`Waking ${machine.label}…`)
    await rt.runAction(local, 'machine.wake', { id: machine.id })
    return rt.print({ ok: true }, () => console.log(`${machine.label} is up.`))
  }
  if (sub === 'rm') {
    rt.userOnly(`Delete ${machine.label}`)
    const thread = machine.owned.thread ?? null
    await rt.runAction(local, 'machine.delete', { id: machine.id, thread })
    return rt.print({ ok: true }, () => console.log(`${thread ? `Archiving “${machine.label}” with its ${noun}` : `Deleting ${machine.label}`}: its branches and conversations are brought here first, then the ${noun} is deleted. The app shows how it goes, and asks what it has to.`))
  }
  if (sub === 'disable' || sub === 'enable') throw new RpcError('owned', `${machine.label} is an extension's (${machine.owned.owner}): it sleeps when it isn't used, and isn't turned ${sub === 'enable' ? 'on' : 'off'}`, { hint: `Wake it: ${rt.app.id} machines wake ${machine.label}` })
  if (!['login', 'update', 'trust'].includes(sub)) throw new RpcError('usage', `Unknown: ${rt.app.id} machines ${sub}`)
  throw new RpcError('owned', `${machine.label} is an extension's (${machine.owned.owner}): only this computer's daemon reaches it`, { hint: "Its extension's page in the app has what can be done with it." })
}

export async function machinesCommand(
  rt: CliRuntime,
  sub: string | undefined,
  rest: string[],
  options: { name?: string; command?: string; via?: string; now?: boolean; timeout?: string },
) {
  if (!sub) return listMachines(rt, options.timeout)
  if (sub === 'add') {
    // One reached by a command runs it here: the user's to add, not an agent's.
    const consent = machineConsent(options)
    if (consent) rt.userOnly(consent)
    const added = await rt.machines.add({ target: rest[0], label: options.name, command: options.command, via: options.via })
    // Learn who answers there now, so a different machine later is refused.
    try {
      const { transport, hello } = await rt.connect({ id: added.id, label: added.label, config: added }, undefined, { deadline: PROBE })
      transport.close()
      await rt.machines.update(added.id, { daemonId: hello.machine.id })
      return rt.print(added, () => console.log(`Added ${added.label} (${hello.machine.hostname}).`))
    } catch (error) {
      return rt.print(added, () => console.log(`Added ${added.label}, but it doesn't answer yet: ${(error as Error).message}`))
    }
  }
  const machine = await rt.resolveMachine(rest[0])
  if (machine.owned) return ownedCommand(rt, sub, machine as Machine & { owned: MachineEntry })
  if (sub === 'wake' && machine.config) throw new RpcError('invalid', `${machine.label} is yours to start: only a machine an extension made sleeps`)
  if (sub === 'update' && rest[0] && !machine.config) {
    throw new RpcError('invalid', `This computer's ${rt.app.name} is updated by hand: pull its checkout, then ${rt.app.id} daemon restart.`)
  }
  if (!machine.config) throw new RpcError('invalid', rest[0] ? 'This computer is always there.' : `Which machine? ${rt.app.id} machines ${sub} <machine>`)
  if (sub === 'login') return loginCommand(rt, machine)
  if (sub === 'update') return updateMachine(rt, machine as Machine & { config: MachineConfig }, Boolean(options.now))
  // Its profiles' UI allowed here goes with it: a machine added again is asked again.
  if (sub === 'rm') { await rt.machines.remove(machine.id); await new UiAllowStore(rt.dataDir).revoke(machine.id) }
  else if (sub === 'enable' || sub === 'disable') await rt.machines.update(machine.id, { enabled: sub === 'enable' })
  else if (sub === 'trust') { rt.userOnly(`Trust whoever answers at ${machine.label}`); await rt.machines.forgetIdentity(machine.id) }
  else throw new RpcError('usage', `Unknown: ${rt.app.id} machines ${sub}`)
  rt.print({ ok: true }, () => console.log(`${MACHINE_ACTION_SAY[sub]} ${machine.label}.`))
}

/** Run this checkout's install script, as `<id> machines update` asks through a machine's `via` command. */
export function updateHere(rt: CliRuntime, now: boolean) {
  if (rt.options.executable || rt.options.appImage) throw new RpcError('invalid', `Update ${rt.app.name} from the app on that machine.`)
  const child = spawn('/bin/sh', ['-c', updateScript({ dir: resolve(rt.options.appDir, '..') }, now)], { stdio: 'inherit' })
  child.once('close', (code) => process.exit(code ?? 1))
}
