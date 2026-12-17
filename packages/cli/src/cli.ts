// The command line of an app built on Superego (`superego` for Superego itself). With no command it starts a thread in the current
// directory and opens it in the app. Everything else (threads, machines, settings, sign-in, the daemon itself) works on
// this computer or, with `-m <machine>`, on any machine the app knows. `<id> connect` is what `ssh <host> <id> connect`
// runs on the far side. An app's bin calls `runCli(app, { appDir, bin })`.
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { createConnection } from 'node:net'
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import { renderUnicodeCompact } from 'uqr'
import { authorTypes, newExtension, testExtension } from './extensions.ts'
import { setUpProfileTypes, type ProfileTypes } from '@superegotools/client/author-types'
import { formatReport } from './inspect.ts'
import { readThread } from './read.ts'
import { createRuntime, parsePositiveSeconds, PROBE, readLine, readSecret, rejectedOn, stateOf, table, type CliOptions, type CliRuntime, type Machine } from './runtime.ts'
import { skill } from './skill.ts'
import { KIND_SAYS, starterKind } from './starter.ts'
import { ALIASES, commandHelp, commandNames, help } from './usage.ts'
import { parseWhen } from './when.ts'
import {
  collectProfileUi, controlPath, filesOf, hashProfileUi, loginArgs, machineHub, masterAlive, openLocal, routeOf, runUpdate, UiAllowStore, updateScript, within,
  type MachineConfig,
} from '@superegotools/client'
// The daemon itself only for `daemon run`: loading it costs every other command most of its start.
import {
  appSocketPath, connectSocket, daemonStarting, dataDirOwner, foreignParts, homePath, installOf, installService, isListening, ownerName, readBuild, serviceHealth,
  startService, takeOver, TAKE_OVER_WAIT, uninstallService, untilExited, type ForeignPart, type ServiceHealth, type ServiceInstall,
} from '@superegotools/daemon/client'
import {
  compareVersions, INSTALLED_UIS, DEFAULT_PROFILE_SETTING, machineConsent, offers, driftPhrase, RpcError, unreadThreads, versionOf, statusShape, STATUS_WORDS, type ActionInfo, type AppConfig, type AuthEvent, type AuthPrompt, type Hello, type Json, type MethodName, type ProviderAuthInfo,
  PROJECT_FILE, projectIconKind, type Project, type ProjectRecord, type ProfileDefault, type ProfileInfo, type ProfileRef, type ProfileSourceInfo, type ThreadInfo, type SettingInfo, type SettingsSnapshot,
} from '@superegotools/protocol'

export type { CliOptions }

// One CLI run serves one app; `runCli` sets `rt` before anything else runs.
let rt: CliRuntime
let app: AppConfig
let options: CliOptions
let dataDir: string
let socket: string
let machines: CliRuntime['machines']
const print = (value: unknown, human: () => void) => rt.print(value, human)
const sayRejected = (rejections: Parameters<CliRuntime['sayRejected']>[0], machine: Machine) => rt.sayRejected(rejections, machine)
const resolveMachine = (name: string | undefined) => rt.resolveMachine(name)
const agentThread = () => rt.agentThread()
const userOnly = (what: string) => rt.userOnly(what)
const connect: CliRuntime['connect'] = (...args) => rt.connect(...args)
const on: CliRuntime['on'] = (...args) => rt.on(...args)
const openInApp = (machine: string, thread: string) => rt.openInApp(machine, thread)
const appDir = () => rt.appDir()
const packaged = () => rt.packaged()
const appImage = () => rt.appImage()
const installedDaemon = () => rt.installedDaemon()
const startLocal = () => rt.startLocal()

// ── Commands ────────────────────────────────────────────────────────────────────────────────────────────────────────

async function startThread(args: { dir?: string; machine?: string; prompt?: string; profile?: string; worktree?: boolean; open: boolean }) {
  const machine = resolveMachine(args.machine)
  // A local directory is resolved here; on another machine it is passed as given, or left to that daemon's default.
  const cwd = machine.config ? args.dir : resolve(args.dir ?? '.')
  const thread = await on(machine, async (call) => {
    // Actions take their parameters by name; thread.start picks the folder's profile unless one is named.
    const created = await call('action.run', { id: 'thread.start', params: { ...(cwd ? { cwd } : {}), ...(args.profile ? { profile: args.profile } : {}), ...(args.prompt ? { prompt: args.prompt } : {}), ...(args.worktree ? { options: { worktrees: true } } : {}) }, exposure: 'cli' }) as ThreadInfo
    return created
  })
  if (args.open) openInApp(machine.id, thread.id)
  print({ machine: machine.id, ...thread }, () => {
    // Its worktree, as the worktrees extension says.
    const tree = thread.facts?.worktrees as { branch: string } | undefined
    const where = tree ? `its worktree ${thread.cwd} (branch ${tree.branch})` : thread.cwd
    if (args.open) console.log(`Opened thread ${thread.id} in ${where}${machine.config ? ` on ${machine.label}` : ''}`)
    else console.log(thread.id)
  })
}

async function threads(machineName?: string, { archived = false, snoozed = false } = {}) {
  if (archived && snoozed) throw new RpcError('usage', `${app.id} threads [--archived|--snoozed]: an archived thread isn't snoozed`)
  const machine = resolveMachine(machineName)
  const { list, rejected } = await on(machine, async (call, hello) => {
    if (snoozed) snoozes(hello, machine)
    return {
      list: await call('thread.list', archived ? { archived: true } : snoozed ? { snoozed: true } : {}),
      rejected: archived || snoozed ? [] : await rejectedOn(call),
    }
  })
  print(list, () => {
    if (!list.length) console.log(snoozed ? `No snoozed threads on ${machine.label}` : `No threads on ${machine.label}. Start one with: ${app.id}`)
    else table(list.map((s: ThreadInfo) => [s.id, snoozed ? snoozedFor(s) : stateOf(s), s.title, s.cwd]))
    sayRejected(rejected, machine)
  })
}

/** Refused where the machine's daemon can't snooze threads (`thread-snooze`): older than this command line. */
function snoozes(hello: Hello, machine: Machine) {
  if (!hello.features?.includes('thread-snooze')) throw new RpcError('unsupported', `${machine.label}'s ${app.name} can't snooze threads`, { hint: 'Update it first.' })
}
/** How long a thread is snoozed for, as the threads list says it: until when, or until it's needed. */
const snoozedFor = (thread: ThreadInfo) => thread.snoozed?.until === undefined ? 'Until needed' : `Until ${new Date(thread.snoozed.until).toLocaleString()}`

/** Snooze a thread (`thread.snooze`), until `until` (parseWhen's) or until it's needed. */
async function snoozeCommand(id: string | undefined, until: string | undefined, machineName?: string) {
  if (!id) throw new RpcError('usage', `${app.id} snooze <thread> [--until <when>]`)
  const at = until === undefined ? undefined : parseWhen(until)
  if (until !== undefined && at === undefined) throw new RpcError('usage', `--until ${until}: a while (30m, 2h, 3d), a time (9:00, 2pm), tomorrow [9:00], or a date to come`)
  const machine = resolveMachine(machineName)
  const snoozed = await on(machine, async (call, hello) => {
    snoozes(hello, machine)
    return await call('action.run', { id: 'thread.snooze', params: { thread: id, ...(at !== undefined ? { until: at } : {}) }, exposure: 'cli' }) as NonNullable<ThreadInfo['snoozed']>
  })
  print({ thread: id, ...snoozed }, () => console.log(`Snoozed thread ${id} ${snoozed.until === undefined ? 'until it needs you' : `until ${new Date(snoozed.until).toLocaleString()}`}`))
}

/** Bring a snoozed thread back (`thread.unsnooze`). */
async function unsnoozeCommand(id: string | undefined, machineName?: string) {
  if (!id) throw new RpcError('usage', `${app.id} unsnooze <thread>`)
  const machine = resolveMachine(machineName)
  const { unsnoozed } = await on(machine, async (call, hello) => {
    snoozes(hello, machine)
    return await call('action.run', { id: 'thread.unsnooze', params: { thread: id }, exposure: 'cli' }) as { unsnoozed: boolean }
  })
  print({ thread: id, unsnoozed }, () => console.log(unsnoozed ? `Thread ${id} is back` : `Thread ${id} wasn't snoozed`))
}

/**
 * The unread threads, the most pressing first (protocol's `unreadThreads`, the app icon's count): this computer's,
 * and those of every machine its daemon reaches and is connected to. Only a running daemon is asked: none is started,
 * so a status bar polling this gets nothing (0) while there's none. `-m`, one machine's only.
 */
async function unreadCommand(machineName: string | undefined, countOnly: boolean) {
  const heard: { machine: string; label: string; thread: ThreadInfo }[] = []
  const machine = resolveMachine(machineName)
  if (machine.config || await isListening(socket)) {
    await on(machine, async (call, hello) => {
      const add = (id: string, label: string, list: ThreadInfo[]) => { for (const thread of list) heard.push({ machine: id, label, thread }) }
      add(machine.id, machine.label, await call('thread.list', {}))
      if (machine.config) return
      const { value } = await call('machines.watch', {})
      await Promise.all(value.filter((m) => m.id !== 'local' && m.state === 'connected').map(async (m) => {
        // One that went away since it was listed counts as nothing, and says so: the rest still count.
        const list = await call('relay.call', { machine: m.id, method: 'thread.list', params: {} }).then((list) => list as ThreadInfo[], (error: Error) => {
          console.error(`${app.id}: ${m.label}: ${error.message}`)
          return []
        })
        add(m.id, m.label, list)
      }))
    }, { start: false })
  }
  const found = unreadThreads(heard)
  const threads = found.map(({ machine, thread }) => ({ machine, id: thread.id, title: thread.title, state: thread.status.state }))
  if (countOnly && !rt.json) return void console.log(String(threads.length))
  print({ count: threads.length, threads }, () => {
    if (!found.length) return void console.log('Nothing unread')
    const several = new Set(found.map((f) => f.machine)).size > 1
    table(found.map(({ label, thread }) => [thread.id, stateOf(thread), thread.title, ...(several ? [label] : [])]))
  })
}

/** Each machine, and whether it answers within `seconds` (PROBE's, unless given). */
async function listMachines(seconds?: string) {
  const deadline = (parsePositiveSeconds(seconds) ?? PROBE / 1000) * 1000
  const all: Machine[] = [{ id: 'local', label: 'This computer' }, ...machines.list().map((config) => ({ id: config.id, label: config.label, config }))]
  const rows = await Promise.all(all.map(async (machine) => {
    if (machine.config && !machine.config.enabled) return { ...machine, state: 'disabled' }
    try {
      const { transport, hello } = await connect(machine, undefined, { deadline })
      transport.close()
      return { ...machine, state: 'answers', hostname: hello.machine.hostname, features: hello.features, version: versionOf(hello), keepsRunning: hello.machine.keepsRunning }
    } catch (error) {
      const kind = error instanceof RpcError ? error.kind : 'error'
      const state = kind === 'needs_login' || kind === 'tailscale_auth' ? 'needs login' : kind.startsWith('host_key') ? 'host key' : kind === 'timeout' ? 'not answering' : 'error'
      return { ...machine, state, error: error instanceof Error ? error.message : String(error), kind }
    }
  }))
  // Each machine's Superego next to this computer's.
  const here = rows[0] && 'version' in rows[0] ? rows[0].version : undefined
  const described = rows.map((row) => {
    const drift = row.config && 'version' in row ? compareVersions(here, row.version) : undefined
    return { ...row, ...(drift ? { drift } : {}) }
  })
  print(described, () => table(described.map((row) => [
    row.id === 'local' ? 'local' : row.id.slice(0, 8), row.label, row.config ? routeOf(row.config, app) : 'this computer',
    ((row as { kind?: string }).kind === 'needs_login' ? `needs login: ${app.id} machines login ${row.label}`
      : (row as { kind?: string }).kind === 'timeout' ? 'not answering (timed out connecting)'
      : 'error' in row ? `${row.state === 'error' ? 'error' : row.state}: ${row.error}`
      : 'hostname' in row ? `${row.state} (${row.hostname})${row.config && stopsEarly(row.keepsRunning) ? ` - stops at logout or reboot: run ${app.id} daemon install there` : ''}` : row.state)
      + ('drift' in row && driftPhrase(row.drift, app.name) ? ` · runs ${driftPhrase(row.drift, app.name)}` : ''),
  ])))
}

/** Whether a daemon's `keepsRunning` says it will go away. Unknown (a launchd agent) is not a warning. */
const stopsEarly = (keeps: Hello['machine']['keepsRunning']) => keeps.service === null || keeps.afterLogout === false

/** Run ssh in this terminal, so it can ask, and leave a master behind that links and commands ride. */
async function loginCommand(machine: Machine) {
  const config = machine.config!
  if (config.via) throw new RpcError('invalid', `${machine.label} is reached with a command, not ssh: there is no login`)
  const control = controlPath(dataDir, config.target)
  if (!(await masterAlive(control, config.target))) {
    mkdirSync(dirname(control), { recursive: true, mode: 0o700 })
    const result = spawnSync('ssh', [...loginArgs(control), '--', config.target], { stdio: 'inherit' })
    if (result.status !== 0) throw new RpcError('login_failed', `ssh did not log in to ${config.target}`)
  }
  // The master is what they ride now: check it gets to a daemon.
  try {
    const { transport, hello } = await connect(machine)
    transport.close()
    if (!config.daemonId) await machines.update(config.id, { daemonId: hello.machine.id })
    return print({ ok: true, hostname: hello.machine.hostname }, () => console.log(`Logged in to ${machine.label} (${hello.machine.hostname}).`))
  } catch (error) {
    return print({ ok: true, answers: false }, () => console.log(`Logged in to ${machine.label}, but ${app.name} doesn't answer there yet: ${(error as Error).message}`))
  }
}

async function machinesCommand(sub: string | undefined, rest: string[], options: { name?: string; command?: string; via?: string; now?: boolean; timeout?: string }) {
  if (!sub) return listMachines(options.timeout)
  if (sub === 'add') {
    // One reached by a command runs it here: the user's to add, not an agent's.
    const consent = machineConsent(options)
    if (consent) userOnly(consent)
    const added = await machines.add({ target: rest[0], label: options.name, command: options.command, via: options.via })
    // Learn who answers there now, so a different machine later is refused.
    try {
      const { transport, hello } = await connect({ id: added.id, label: added.label, config: added }, undefined, { deadline: PROBE })
      transport.close()
      await machines.update(added.id, { daemonId: hello.machine.id })
      return print(added, () => console.log(`Added ${added.label} (${hello.machine.hostname}).`))
    } catch (error) {
      return print(added, () => console.log(`Added ${added.label}, but it doesn't answer yet: ${(error as Error).message}`))
    }
  }
  const machine = resolveMachine(rest[0])
  if (sub === 'update' && rest[0] && !machine.config) {
    throw new RpcError('invalid', `This computer's ${app.name} is updated by hand: pull its checkout, then ${app.id} daemon restart.`)
  }
  if (!machine.config) throw new RpcError('invalid', rest[0] ? 'This computer is always there.' : `Which machine? ${app.id} machines ${sub} <machine>`)
  if (sub === 'login') return loginCommand(machine)
  if (sub === 'update') return updateMachine(machine as Machine & { config: MachineConfig }, Boolean(options.now))
  // Its profiles' UI allowed here goes with it: a machine added again is asked again.
  if (sub === 'rm') { await machines.remove(machine.id); await new UiAllowStore(dataDir).revoke(machine.id) }
  else if (sub === 'enable' || sub === 'disable') await machines.update(machine.id, { enabled: sub === 'enable' })
  else if (sub === 'trust') { userOnly(`Trust whoever answers at ${machine.label}`); await machines.forgetIdentity(machine.id) }
  else throw new RpcError('usage', `Unknown: ${app.id} machines ${sub}`)
  print({ ok: true }, () => console.log(`${sub === 'rm' ? 'Removed' : sub === 'trust' ? 'Will trust whoever answers at' : `${sub[0]!.toUpperCase()}${sub.slice(1)}d`} ${machine.label}.`))
}

/**
 * Update the Superego on a machine: its own install script, reached as the machine is, its output passed on as it
 * goes. The script restarts the daemon there, which interrupts agents at work: only with `now`.
 */
async function updateMachine(machine: Machine & { config: MachineConfig }, now: boolean) {
  // One that doesn't answer may still update (a daemon that won't start, say): then there's no work to interrupt.
  const before = await on(machine, async (call, hello) => ({ hello, threads: await call('thread.list', {}) }), { deadline: PROBE }).catch(() => undefined)
  const working = before?.threads.filter((t) => t.status.state === 'working') ?? []
  if (working.length && !now) {
    throw new RpcError('busy', `${working.length === 1 ? 'An agent is' : `${working.length} agents are`} working on ${machine.label}, and updating restarts its daemon.`, {
      hint: `Wait for them, or: ${app.id} machines update ${machine.label} --now (they resume after the restart).`,
    })
  }
  await runUpdate(machine.config, app, { dataDir, now, onOutput: (text) => process.stderr.write(text) })
  const after = await on(machine, async (_call, hello) => hello)
  const short = (commit?: string) => commit?.slice(0, 7) ?? 'unknown'
  print({ updated: true, from: before && versionOf(before.hello), to: versionOf(after) }, () =>
    console.log(`Updated ${machine.label}: ${short(before?.hello.machine.commit)} → ${short(after.machine.commit)}, daemon ${after.machine.pid}.`))
}

/** Run this checkout's install script, as `<id> machines update` asks through a machine's `via` command. */
function updateHere(now: boolean) {
  if (options.executable || options.appImage) throw new RpcError('invalid', `Update ${app.name} from the app on that machine.`)
  const child = spawn('/bin/sh', ['-c', updateScript({ dir: resolve(options.appDir, '..') }, now)], { stdio: 'inherit' })
  child.once('close', (code) => process.exit(code ?? 1))
}

/** A value from the command line: JSON when it parses, else the text itself. */
const parseValue = (text: string): Json => { try { return JSON.parse(text) } catch { return text } }

async function settingsCommand(sub: string | undefined, rest: string[], options: { machine?: string; all?: boolean }) {
  const targets = options.all ? [{ id: 'local', label: 'This computer' }, ...machines.list().filter((m) => m.enabled).map((config) => ({ id: config.id, label: config.label, config }))]
    : [resolveMachine(options.machine)]
  if (!sub) {
    if (options.all) throw new RpcError('usage', '--all is for set and reset')
    const snapshot = await on(targets[0]!, (call) => call('settings.watch', {}).then((r) => r.value)) as SettingsSnapshot
    return print(snapshot, () => {
      for (const section of snapshot.sections) {
        const settings = section.settings.filter((s) => !s.hidden)
        if (!settings.length) continue
        console.log(`${section.title}`)
        table(settings.map((s) => ['  ' + s.key, shownValue(s, snapshot.values[s.key]), s.type === 'choice' && s.options.length <= 8 ? s.options.map((o) => o.value).join(' | ') : s.title]))
      }
    })
  }
  const [key, ...value] = rest
  if (!key || (sub === 'set' && !value.length)) throw new RpcError('usage', `${app.id} settings ${sub} <key>${sub === 'set' ? ' <value>' : ''}`)
  const next = sub === 'reset' ? undefined : parseValue(value.join(' '))
  for (const target of targets) {
    try {
      await on(target, async (call) => {
        const snapshot = (await call('settings.watch', {})).value
        const setting = snapshot.sections.flatMap((s) => s.settings).find((s) => s.key === key)
        if (!setting) throw new RpcError('unknown_setting', `No setting ${key}`)
        await call('settings.set', { key, value: next === undefined ? setting.default : next })
      })
      if (!rt.json) console.log(`${target.label}: ${key} = ${JSON.stringify(next ?? 'default')}`)
    } catch (error) {
      if (!options.all) throw error
      console.error(`${target.label}: ${(error as Error).message}`)
      process.exitCode = 1
    }
  }
}

/** A setting's value as `settings` lists it: a secret only as whether it's set (a snapshot has no more of it). */
const shownValue = (setting: SettingInfo, value: Json | undefined) => setting.type === 'secret' ? (value === true ? 'set' : 'not set') : JSON.stringify(value ?? null)

/**
 * `secrets`: extensions' secret settings, listed (whether each is set), set (asked for without echo, or from stdin) or
 * cleared. Setting and clearing are the user's consent: refused here before asking, when an agent runs this.
 */
async function secretsCommand(sub: string | undefined, rest: string[], machineName: string | undefined) {
  const machine = resolveMachine(machineName)
  const key = rest[0]
  if (sub !== undefined && ((sub !== 'set' && sub !== 'clear') || !key)) throw new RpcError('usage', `${app.id} secrets [set|clear] <key>`)
  if (sub) userOnly('Set a secret')
  const snapshot = await on(machine, async (call, hello) => {
    // A daemon from before secrets has none to list or set: said as what to do, not as an unknown action.
    if (!offers(hello, 'secrets')) throw new RpcError('not_supported', `${machine.label} runs a Superego without secrets`, { hint: `Update it: ${app.id} machines update ${machine.label}` })
    return (await call('settings.watch', {})).value
  })
  const settings = snapshot.sections.flatMap((section) => section.settings.map((setting) => ({ setting, section })))
  if (!sub) {
    const secrets = settings.filter(({ setting }) => setting.type === 'secret')
      .map(({ setting, section }) => ({ key: setting.key, title: setting.title, section: section.title, set: snapshot.values[setting.key] === true, ...(setting.problem ? { problem: setting.problem } : {}) }))
    // Set, and no extension asks for them now: kept until cleared.
    const report = await on(machine, (call) => call('extension.inspect', {}))
    const leftover = (report.secrets ?? []).map((key) => ({ key, set: true, leftover: true as const }))
    return print([...secrets, ...leftover], () => {
      if (!secrets.length) console.log(`No extension on ${machine.label} asks for a secret now.`)
      else table(secrets.map((s) => [s.key, s.set ? 'set' : 'not set', `${s.section}: ${s.title}`]))
      for (const s of secrets) if (s.problem) console.log(`${s.key}: ${s.problem}`)
      if (leftover.length) {
        console.log(`\nSet, but no extension asks for them now (a profile not loaded yet, or gone): clear one with ${app.id} secrets clear <key>`)
        for (const s of leftover) console.log(s.key)
      }
    })
  }
  let value: string | null = null
  if (sub === 'set') {
    // Known before asking for it: a typo, or an extension not set up yet, isn't found out after the secret is typed.
    const setting = settings.find(({ setting }) => setting.key === key)?.setting
    if (!setting) throw new RpcError('unknown_setting', `No secret ${key} on ${machine.label}`, { hint: `Its extension declares it once it's set up. See: ${app.id} secrets` })
    if (setting.type !== 'secret') throw new RpcError('invalid_setting', `${key} isn't a secret: ${app.id} settings set ${key} <value>`)
    value = await readSecret(`${setting.title} (${key}): `)
    if (!value) throw new RpcError('usage', 'Nothing given: no secret was set')
  }
  await on(machine, (call) => call('action.run', { id: 'secrets.set', params: { key, value }, exposure: 'cli' }))
  return print({ key, set: value !== null }, () => console.log(`${machine.label}: ${key} ${value === null ? 'cleared' : 'set'}`))
}

/** How a provider is signed in, in a few words. */
const signedIn = (p: ProviderAuthInfo) => p.auth ? `${p.auth.type === 'oauth' ? 'signed in' : 'api key'}${p.auth.source ? ` (${p.auth.source})` : ''}` : 'not signed in'

async function providersCommand(sub: string | undefined, rest: string[], machineName: string | undefined, values: { name?: string; 'base-url'?: string; key?: string; model?: string[] }) {
  const machine = resolveMachine(machineName)
  if (!sub) {
    const { snapshot, rejected } = await on(machine, async (call) => ({ snapshot: await call('settings.watch', {}).then((r) => r.value), rejected: await rejectedOn(call) }))
    const providers = (snapshot.sections.find((s) => s.id === 'providers')?.data ?? []) as ProviderAuthInfo[]
    // Signed in first, then the rest; each part by name.
    const sorted = [...providers].sort((a, b) => Number(!a.auth) - Number(!b.auth) || a.name.localeCompare(b.name))
    const listed = sorted.map((p) => ({ ...p, ...(rejected.some((r) => r.provider === p.id) ? { rejected: rejected.find((r) => r.provider === p.id) } : {}) }))
    return print(listed, () => {
      table(listed.map((p) => [p.id, signedIn(p) + (p.rejected ? ' · rejected' : ''), `${p.models} model${p.models === 1 ? '' : 's'}`]))
      sayRejected(rejected, machine)
    })
  }
  if (sub === 'retry') {
    const { retried } = await on(machine, (call) => call('action.run', { id: 'auth.retry', params: rest[0] ? { provider: rest[0] } : {}, exposure: 'cli' })) as { retried: number }
    return print({ retried }, () => console.log(retried ? `Retrying ${retried} thread${retried === 1 ? '' : 's'} on ${machine.label}.` : `Nothing waits for sign-in on ${machine.label}.`))
  }
  if (sub === 'add') {
    if (!values.name || !values['base-url']) throw new RpcError('usage', `${app.id} providers add --name <name> --base-url <url> [--key -] [--model <id>...]`)
    const key = values.key === undefined ? undefined : values.key === '-' ? await readSecret(`API key for ${values.name}: `) : values.key
    const { id } = await on(machine, (call) => call('providers.save', { name: values.name!, baseUrl: values['base-url']!, ...(key ? { key } : {}), ...(values.model?.length ? { models: values.model } : {}) }))
    const added = await on(machine, (call) => call('settings.watch', {})).then((r) => (r.value.sections.find((s) => s.id === 'providers')?.data as ProviderAuthInfo[] | undefined)?.find((p) => p.id === id))
    return print({ id, models: added?.custom?.models ?? [] }, () => console.log(`Added ${values.name} (${id}) on ${machine.label}, with ${added?.custom?.models.length ?? 0} models: ${added?.custom?.models.join(', ') ?? ''}`))
  }
  const provider = rest[0]
  if (!provider) throw new RpcError('usage', `${app.id} providers ${sub} <provider>`)
  if (sub === 'sign-out') {
    await on(machine, (call) => call('auth.signOut', { provider }))
    return print({ ok: true }, () => console.log(`Signed out of ${provider} on ${machine.label}.`))
  }
  if (sub === 'remove') {
    await on(machine, (call) => call('providers.remove', { provider }))
    return print({ ok: true }, () => console.log(`Removed ${provider} from ${machine.label}.`))
  }
  if (sub !== 'key') throw new RpcError('usage', `Unknown: ${app.id} providers ${sub}. Sign in with a browser from the app's Settings.`)
  const info = await on(machine, (call) => call('settings.watch', {})).then((r) => (r.value.sections.find((s) => s.id === 'providers')?.data as ProviderAuthInfo[] | undefined)?.find((p) => p.id === provider))
  if (!info) throw new RpcError('not_found', `No provider ${provider} on ${machine.label}`, { hint: `See: ${app.id} providers` })
  // A provider that asks for more than its key (Bedrock's way to sign in, Azure's resource) asks each thing as it goes.
  const key = info.keyFlow ? undefined : await readSecret(`API key for ${provider}: `)
  if (!info.keyFlow && !key) throw new RpcError('usage', 'No key given')
  if (info.keyFlow && !process.stdin.isTTY) throw new RpcError('usage', `${info.name} asks more than a key as it's signed in to: run this in a terminal, or sign in from the app's Settings → Models & Providers`)
  // Sign in on that machine and wait for it to say how it went.
  const { transport } = await connect(machine)
  try {
    const outcome = new Promise<AuthEvent>((done) => transport.peer.on('auth.event', ({ flow, event }: { flow: string; event: AuthEvent }) => {
      if (event.type === 'done' || event.type === 'failed') done(event)
      else if (event.type === 'info') console.log(event.message + (event.links?.length ? ` ${event.links.map((l) => l.url).join(' ')}` : ''))
      else if (event.type === 'prompt') void answer(event.prompt).then((value) => transport.peer.call('auth.respond', { flow, prompt: event.id, value }))
        .catch((error: Error) => { console.error(error.message); void transport.peer.call('auth.cancel', { flow }) })
    }))
    await transport.peer.call('auth.signIn', { provider, type: 'api_key', ...(key ? { key } : {}) })
    // A flow that asks waits on the user; one given just a key answers at once.
    const event = info.keyFlow ? await outcome : await within(outcome, 30_000, () => new RpcError('timeout', `${machine.label} did not say how signing in went in 30s`))
    if (event.type === 'failed') throw new RpcError('auth_failed', event.message)
  } finally {
    transport.close()
  }
  return print({ ok: true }, () => console.log(`Signed in to ${info.name} on ${machine.label}.`))
}

/** Ask what a sign-in flow asks, in the terminal: a choice by its number, else the text (a secret unechoed). */
async function answer(prompt: AuthPrompt): Promise<string> {
  if (prompt.type !== 'select') return prompt.type === 'secret' ? readSecret(`${prompt.message}: `) : readLine(`${prompt.message}${prompt.placeholder ? ` (${prompt.placeholder})` : ''}: `)
  prompt.options.forEach((option, i) => console.log(`  ${i + 1}. ${option.label}${option.description ? ` (${option.description})` : ''}`))
  for (;;) {
    const picked = prompt.options[Number(await readLine(`${prompt.message} [1-${prompt.options.length}]: `)) - 1]
    if (picked) return picked.id
  }
}

async function modelsCommand(sub: string | undefined, rest: string[], machineName?: string) {
  const machine = resolveMachine(machineName)
  const catalog = await on(machine, (call) => call('agent.models', {}))
  const favourites = catalog.favourites ?? []
  if (!sub) {
    const starred = new Set(favourites.map((f) => f.value))
    type Listed = { value: string; label: string; group: string; favourite: boolean; unavailable?: string }
    const listed: Listed[] = [
      ...favourites.map((f) => ({ ...f, favourite: true })),
      ...catalog.models.filter((m) => !starred.has(m.value)).map((m) => ({ value: m.value, label: m.label, group: m.group, favourite: false })),
    ]
    return print(listed, () => table(listed.map((m) => [
      `${m.favourite ? '★' : ' '} ${m.value}`, m.label, m.unavailable ?? (m.value === catalog.default.model ? 'default' : ''),
    ])))
  }
  const model = rest[0]
  if ((sub !== 'favourite' && sub !== 'unfavourite') || !model) throw new RpcError('usage', `${app.id} models favourite|unfavourite <provider/model>`)
  const values = favourites.map((f) => f.value)
  if (sub === 'favourite' && !values.includes(model) && !catalog.models.some((m) => m.value === model)) {
    throw new RpcError('not_found', `No model ${model} among ${machine.label}'s signed-in providers`, { hint: `See: ${app.id} models` })
  }
  const next = sub === 'favourite' ? [...values.filter((v) => v !== model), model] : values.filter((v) => v !== model)
  await on(machine, (call) => call('settings.set', { key: 'agent.favourites', value: next }))
  return print({ favourites: next }, () => console.log(sub === 'favourite' ? `Starred ${model} on ${machine.label}.` : `Unstarred ${model} on ${machine.label}.`))
}

/** A part of this computer's Superego another install has, with the command that makes it this install's. */
type Foreign = ForeignPart & { fix: string }

/**
 * Who has this computer's daemon, its service and its command line, against this install (the one this command runs
 * from): the parts another install has (see owner.ts), and how the service has done.
 */
function ownership(hello?: Hello): { install: string | undefined; foreign: Foreign[]; service?: ServiceHealth & { fix?: string } } {
  const ours = installedDaemon().command
  const parts = foreignParts({ app }, { ours, ...(hello?.machine.command ? { running: hello.machine.command } : {}) })
  const replace = `${app.id} daemon install --replace`
  const fixOf = (part: ForeignPart): string => {
    if (part.part === 'command-line') {
      return packaged() || appImage() ? `${app.name} → Settings → App & CLI → Command line → Install` : `${resolve(appDir(), '..')}/scripts/install-machine.sh --checkout`
    }
    // A daemon another install runs on demand too: stopped alone, that install's next client would start it again.
    return replace
  }
  // The command line first: until it's this install's, `<id>` runs the other's.
  const foreign = [...parts].sort((a, b) => Number(b.part === 'command-line') - Number(a.part === 'command-line')).map((part) => ({ ...part, fix: fixOf(part) }))
  const health = serviceHealth({ app }, hello?.machine.pid)
  const service = health && { ...health, ...(health.failing ? { fix: `${app.id} daemon install` } : {}) }
  return { install: installOf(ours), foreign, ...(service ? { service } : {}) }
}

/** `daemon status`'s lines on who has what, and the service failing: each with its fix. */
function sayOwnership({ install, foreign, service }: ReturnType<typeof ownership>) {
  const mine = install ? ` (${homePath(install)})` : ''
  for (const part of foreign) {
    const name = part.part === 'command-line' ? homePath(part.file) : part.part === 'daemon' ? 'The daemon' : 'The service'
    console.log(`${name} runs ${homePath(part.install)}, not this install${mine}. Switch: ${part.fix}`)
  }
  if (service?.failing && !foreign.some((part) => part.part === 'service')) {
    console.log(`The service's last run failed${service.lastExit ? ` (exit ${service.lastExit})` : ''}. See ${homePath(join(dataDir, 'daemon.log'))}; reinstall it: ${service.fix}`)
  }
}

async function restartDaemon(local: Machine, now: boolean) {
  const before = await on(local, async (call, hello) => {
    // This shell's environment goes along, as it would to a daemon this started: keys from `box run`, say. Only what is
    // set, so a restart adds and never takes away.
    const env = Object.fromEntries(Object.entries(process.env).filter((e): e is [string, string] => Boolean(e[1])))
    const result = await call('daemon.restart', { build: hello.machine.build, interrupt: now, env })
    if (!result.restarted) {
      throw new RpcError('busy', 'Agents are working, so the daemon was not restarted.', { hint: `Wait for them, or: ${app.id} daemon restart --now (they resume after the restart).` })
    }
    return hello
  })
  await gone(before.machine.pid)
  const after = await on(local, async (_call, hello) => hello)
  return { before, after }
}

function handoverOf(installed: ServiceInstall, { machine }: Hello, command: string[], replacing = false) {
  const running = machine.command && installOf(machine.command)
  if (running ? running !== installOf(command) : replacing) {
    const reason = running ? `Daemon ${machine.pid} runs ${homePath(running)}, not this install.` : `Could not verify daemon ${machine.pid}'s install.`
    throw new Error(`Takeover incomplete. ${reason} Check ${app.id} daemon status.`)
  }
  return machine.keepsRunning.service === installed.kind
    ? `Daemon ${machine.pid} runs under ${installed.kind}.`
    : `Daemon ${machine.pid} is not running under ${installed.kind}. Check ${homePath(join(dataDir, 'daemon.log'))}, then run ${app.id} daemon restart.`
}

async function daemonCommand(sub: string | undefined, now: boolean, replace = false) {
  // The app's own daemon entry (Superego's sets up its bundled extensions); without one, a plain daemon: the core only,
  // as this package knows no app's extensions.
  if (!sub) return options.daemon ? void await import(pathToFileURL(options.daemon).href) : (await import('@superegotools/daemon')).serveDaemon({ app, dataDir, socket, reach: (dir, self) => machineHub({ app, dataDir: dir, self }) })
  if (sub === 'uninstall') {
    const removed = uninstallService({ app })
    return print({ removed }, () => console.log(removed ? 'Removed the service.' : 'No service file to remove.'))
  }
  const local: Machine = { id: 'local', label: 'This computer' }
  const running = await isListening(socket)
  if (sub === 'status') {
    const installed = readBuild(installedDaemon().dir)
    if (!running) {
      const owners = ownership()
      // A daemon holding the data folder without listening: starting, or stuck stopping.
      const holder = dataDirOwner(dataDir)
      return print({ running: false, installed, ...(holder ? { holder } : {}), ...owners }, () => {
        console.log(holder ? `Not running: ${ownerName(holder)} holds ${homePath(dataDir)} but isn't listening.` : 'Not running.')
        sayOwnership(owners)
      })
    }
    const hello = await on(local, async (_call, hello) => hello)
    const owners = ownership(hello)
    // Another install's daemon runs its own code: this one's build says nothing of it.
    const theirs = owners.foreign.some((part) => part.part === 'daemon')
    const current = hello.machine.build === installed
    return print({ running: true, ...hello.machine, installed, current, ...owners }, () => {
      console.log(`Running: pid ${hello.machine.pid}, build ${hello.machine.build}, ${socket}`)
      if (!current && !theirs) console.log(`An update is installed (build ${installed}). Restart with: ${app.id} daemon restart`)
      sayOwnership(owners)
    })
  }
  if (sub === 'stop') {
    // One on its way (starting, or a restart's successor) is stopped once it listens, not left to start after this.
    if (!running && !(await startedByThen())) return print({ stopped: false }, () => console.log('Not running.'))
    const { pid } = (await on(local, async (_call, hello) => hello)).machine
    process.kill(pid, 'SIGTERM')
    await gone(pid)
    return print({ stopped: true, pid }, () => console.log(`Stopped daemon ${pid}. Running agents stop with it.`))
  }
  if (sub === 'restart') {
    if (!running) {
      // Connecting starts it.
      const hello = await on(local, async (_call, hello) => hello)
      return print({ restarted: true, build: hello.machine.build }, () => console.log(`Started daemon ${hello.machine.pid}, build ${hello.machine.build}.`))
    }
    const { before, after } = await restartDaemon(local, now)
    return print({ restarted: true, from: before.machine.build, build: after.machine.build }, () =>
      console.log(`Restarted: build ${before.machine.build} → ${after.machine.build}, pid ${after.machine.pid}.`))
  }
  if (sub === 'install') {
    const { command, env } = installedDaemon()
    // Another install's service or daemon is only replaced when asked: two installs fight over one daemon.
    const hello = running ? await on(local, async (_call, hello) => hello) : undefined
    const theirs = ownership(hello).foreign.filter((part) => part.part !== 'command-line')
    if (theirs.length && !replace) {
      const what = `${theirs.map((part) => part.part === 'service' ? 'service' : 'daemon').join(' and ')} ${theirs.length > 1 ? 'run' : 'runs'} ${homePath(theirs[0]!.install)}`
      const asked = !rt.json && process.stdin.isTTY && process.stdout.isTTY
      if (!asked || !/^y(es)?$/i.test(await readLine(`This computer's ${what}. Replace with this install's? [y/N] `))) {
        throw new RpcError('invalid', `This computer's ${what}.`, { hint: `Replace with this install's: ${app.id} daemon install --replace` })
      }
    }
    const service = { command, log: join(dataDir, 'daemon.log'), ...(env.ELECTRON_RUN_AS_NODE ? { env: { ELECTRON_RUN_AS_NODE: env.ELECTRON_RUN_AS_NODE } } : {}) }
    let installed: ServiceInstall
    let handover: string
    let replaced = ''
    if (theirs.length) {
      // This install's service written over theirs, their daemon stopped and waited on, ours started (takeOver).
      const working = hello ? (await on(local, (call) => call('thread.list', {}))).filter((t) => t.status.state === 'working').length : 0
      installed = (await takeOver({ app }, {
        dataDir, service, working, now, ...(hello ? { pid: hello.machine.pid } : {}),
        hint: `Wait for them, or: ${app.id} daemon install --replace --now (they resume after).`,
      })).installed!
      const after = await on(local, async (_call, hello) => hello)
      const what = theirs.some((part) => part.part === 'service') ? 'service' : 'daemon'
      replaced = ` Replaced ${homePath(theirs[0]!.install)}'s ${what}.`
      handover = handoverOf(installed, after, command, true)
    } else {
      installed = installService({ app }, service)
      // A daemon already running (started on demand) is handed over to the service, unless agents are working in it.
      if (running) {
        try {
          const { after } = await restartDaemon(local, false)
          handover = handoverOf(installed, after, command)
        } catch (error) {
          if (!(error instanceof RpcError && error.kind === 'busy')) throw error
          handover = `Agents are working. Restart when they finish: ${app.id} daemon restart`
        }
      } else handover = startService({ app }) ? `Asked ${installed.kind} to start the daemon.` : `Could not start it now. Retry with ${app.id} connect --start.`
    }
    return print({ ...installed, handover, ...(theirs.length ? { replaced: theirs[0]!.install } : {}) }, () => {
      console.log(`Installed the ${installed.kind} service ${installed.file}.${replaced} ${handover}`)
      if (installed.lingering === true) console.log('Lingering is on: it starts at boot and keeps running after you log out.')
      for (const note of installed.notes) console.log(note)
    })
  }
  throw new RpcError('usage', `Unknown: ${app.id} daemon ${sub}`)
}

/** Whether the daemon on its way (see `daemonStarting`), if one is, listens by the time it's started or given up on. */
async function startedByThen() {
  while (daemonStarting(dataDir)) {
    if (await isListening(socket)) return true
    await new Promise((done) => setTimeout(done, 100))
  }
  return isListening(socket)
}

/** Until the daemon `pid` has exited: one still running after a minute fails the command. */
async function gone(pid: number) {
  if ((await untilExited([pid], TAKE_OVER_WAIT)).length) {
    throw new RpcError('timeout', `Daemon ${pid} is still running after a minute.`, { hint: `See ${homePath(join(dataDir, 'daemon.log'))}` })
  }
}

/** Splice stdio to this computer's daemon without parsing anything: the transport stays dumb, ssh does auth. */
async function bridge(start: boolean) {
  if (start && !(await isListening(socket))) await openLocal(socket, startLocal, dataDir).then((t) => t.close())
  const conn = createConnection(socket)
  conn.on('error', (error) => { console.error(`${app.id} connect: ${error.message}`); process.exit(1) })
  process.stdin.pipe(conn)
  conn.pipe(process.stdout)
  conn.on('close', () => process.exit(0))
}

// ── Profiles ────────────────────────────────────────────────────────────────────────────────────────────────────

const PROFILE_TEMPLATE = (name: string) => `// The ${name} profile: what an agent started with it is. Threads in this folder (and below) can start with it;
// "default" is the one they get unless they ask for another. Edits apply from the next turn.
import { defineProfile } from 'superego'

export default defineProfile({
  description: '',
  // model: 'anthropic/claude-sonnet-4-5',
  // thinking: 'medium',
  // prompt: 'You work on this project. …',
  // extensions: ['./extensions/example.ts'],   // agent parts: tools, prompt sections, hooks
  // without: ['agent-ui'],                       // built-ins this profile does without
  // extends: 'user:default',                     // start from your own profile of that name
})
`

/**
 * Types for profiles that are there already: each of this project's (and with `--user`, yours), or the one named. A
 * project's profile allowed as it was is allowed again: what changed is only the tsconfig.json written here.
 */
async function profileTypesCommand(name: string | undefined, values: { machine?: string; user?: boolean }, run: (id: string, params: Record<string, unknown>) => Promise<unknown>) {
  if (resolveMachine(values.machine).config) throw new RpcError('usage', `${app.id} profile types sets up profiles here; on another machine, run it there`)
  const list = (await run('profile.list', { cwd: process.cwd(), ...(values.user ? { user: true } : {}) }) as ProfileInfo[])
    .filter((p) => (values.user ? p.scope === 'user' : p.scope === 'project') && (!name || p.name === name))
  if (!list.length) {
    const where = values.user ? `yours (${join(dataDir, 'profiles')}, or a profile source's)` : 'this project'
    throw new RpcError('not_found', name ? `No profile ${name} in ${where}` : `No profiles in ${where}. Make one: ${app.id} profile new${values.user ? ' --user' : ''}`)
  }
  const typesDir = await authorTypes(dataDir, options.types)
  const done: (ProfileTypes & { name: string; dir: string })[] = []
  for (const profile of list) {
    const types = setUpProfileTypes(profile.dir, typesDir)
    if (profile.scope === 'project' && profile.allowed && !agentThread() && types.written.some((file) => file.endsWith('tsconfig.json'))) await run('profile.allow', { cwd: process.cwd(), name: profile.name })
    done.push({ name: profile.name, dir: profile.dir, ...types })
  }
  return print(done, () => {
    for (const profile of done) {
      console.log(`${profile.name} (${profile.dir}): ${profile.written.length ? `wrote ${profile.written.map((file) => file.slice(profile.dir.length + 1)).join(', ')}` : 'had its types already'}`)
      for (const note of profile.notes) console.log(`  ${note}`)
    }
    console.log(`Types: ${typesDir}`)
  })
}

async function profileCommand(sub: string | undefined, rest: string[], values: { machine?: string; user?: boolean; none?: boolean; reset?: boolean }) {
  const machine = resolveMachine(values.machine)
  const run = (id: string, params: Record<string, unknown>) => on(machine, (call) => call('action.run', { id, params, exposure: 'cli' }))
  const cwd = machine.config ? undefined : process.cwd()
  if (!sub) {
    const list = await run('profile.list', cwd ? { cwd } : {}) as ProfileInfo[]
    return print(list, () => {
      if (!list.length) return console.log(`No profiles here. Make one: ${app.id} profile new`)
      table(list.map((p) => [p.name, whoseProfile(p), p.allowed ? '' : 'not allowed', p.dir]))
      for (const p of list) for (const problem of p.problems ?? []) console.log(`${p.name}: ${problem}`)
    })
  }
  if (sub === 'sources') {
    const sources = await run('profile.sources', {}) as ProfileSourceInfo[]
    return print(sources, () => {
      if (!sources.length) return console.log(`No profile sources. Add one: ${app.id} profile install git:<host>/<owner>/<repo>, or a folder`)
      for (const s of sources) {
        const state = s.state === 'ready' ? '' : s.state === 'not-cloned' ? `not cloned (${app.id} profile update)` : s.state === 'missing' ? 'missing' : 'no profiles/ folder'
        console.log([s.source, state, s.commit ?? '', s.dir].filter(Boolean).join('  '))
        for (const p of s.profiles) console.log(`  ${p.name}${p.shadowedBy ? `  shadowed by ${p.shadowedBy}` : ''}`)
      }
    })
  }
  if (sub === 'install' || sub === 'remove') {
    if (!rest[0]) throw new RpcError('usage', `${app.id} profile ${sub} <git:host/owner/repo[@ref] | folder>`)
    const source = machine.config ? rest[0] : sourceHere(rest[0])
    if (sub === 'remove') {
      const removed = await run('profile.remove', { source }) as { source: string; dir: string; deleted: boolean }
      return print(removed, () => console.log(`Removed ${removed.source}${removed.deleted ? `, and its clone (${removed.dir})` : ''}`))
    }
    const installed = await run('profile.install', { source }) as { source: ProfileSourceInfo; changed: boolean }
    return print(installed, () => {
      const { source: s } = installed
      console.log(`${installed.changed ? 'Installed' : 'Had'} ${s.source} (${s.dir})${s.profiles.length ? `: ${s.profiles.map((p) => p.name).join(', ')}` : ', with no profiles yet'}`)
      for (const p of s.profiles) if (p.shadowedBy) console.log(`  ${p.name} is shadowed by ${p.shadowedBy}, and isn't used`)
    })
  }
  if (sub === 'update') {
    const results = await run('profile.update', rest[0] ? { source: machine.config ? rest[0] : sourceHere(rest[0]) } : {}) as { source: string; result: string; from?: string; to?: string; error?: string }[]
    if (results.some((r) => r.result === 'failed')) process.exitCode = 1
    return print(results, () => {
      if (!results.length) return console.log('No profile sources to update')
      table(results.map((r) => [r.source, r.result === 'updated' ? `updated ${r.from}..${r.to}` : r.result === 'local' ? 'a folder: read in place' : r.result === 'pinned' ? 'pinned' : r.result === 'failed' ? `failed: ${r.error}` : r.result]))
    })
  }
  if (sub === 'new') {
    if (machine.config) throw new RpcError('usage', `${app.id} profile new makes a profile here; on ${machine.label}, run it there`)
    const name = rest[0] ?? 'default'
    if (!/^[a-z0-9][a-z0-9-]*$/.test(name)) throw new RpcError('usage', 'A profile name is lowercase letters, digits and dashes')
    const dir = values.user ? join(dataDir, 'profiles', name) : join(process.cwd(), '.superego', 'profiles', name)
    if (existsSync(join(dir, 'profile.ts'))) throw new RpcError('exists', `${join(dir, 'profile.ts')} is there already (types for it: ${app.id} profile types ${name}${values.user ? ' --user' : ''})`)
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'profile.ts'), PROFILE_TEMPLATE(name))
    const types = setUpProfileTypes(dir, await authorTypes(dataDir, options.types))
    // You wrote it, so it may run; an agent's waits for the user's Allow.
    const allowed = !values.user && !agentThread()
    if (allowed) await run('profile.allow', { cwd: process.cwd(), name })
    return print({ name, dir, ...types }, () => {
      console.log(`Made ${join(dir, 'profile.ts')}, with types for an editor (tsconfig.json; node_modules links to ${join(dataDir, 'types')})`)
      for (const note of types.notes) console.log(`  ${note}`)
      if (!values.user && !allowed) console.log(waitsForUser(name))
    })
  }
  if (sub === 'types') return profileTypesCommand(rest[0], values, run)
  if (sub === 'default') return defaultProfileCommand(rest[0], values, machine, cwd)
  if (sub === 'allow') {
    const allowed = await run('profile.allow', { ...(cwd ? { cwd } : {}), ...(rest[0] ? { name: rest[0] } : {}) }) as ProfileInfo
    return print(allowed, () => console.log(`Allowed ${allowed.name} (${allowed.dir}) as it is now`))
  }
  if (sub === 'allow-ui' || sub === 'revoke-ui') return profileUiCommand(sub, machine, rest[0])
  throw new RpcError('usage', `Unknown: ${app.id} profile ${sub}`)
}

/** What a default is, in words: the profile, and whose choice it is. */
const sayDefault = (d: Pick<ProfileDefault, 'profile' | 'from'>) => `${d.profile ?? 'no profile'}${d.from === 'project' ? " (this project's default)" : d.from === 'user' ? ' (your default)' : ''}`

/**
 * `profile default`: what new threads here start with, and whose choice it is; `<name>`, pick it for this project
 * (`--user`, as yours on the machine); `--none`, none for this project; `--reset`, unpick this project's (or yours).
 */
async function defaultProfileCommand(name: string | undefined, values: { user?: boolean; none?: boolean; reset?: boolean }, machine: Machine, cwd: string | undefined) {
  const run = (id: string, params: Record<string, unknown>) => on(machine, (call) => call('action.run', { id, params, exposure: 'cli' }))
  if (name && (values.none || values.reset)) throw new RpcError('usage', `${app.id} profile default <name> | --none | --reset`)
  if (values.user) {
    if (values.none) throw new RpcError('usage', `Yours is a profile, or none picked: ${app.id} profile default --reset --user`)
    if (name || values.reset) await on(machine, (call) => call('settings.set', { key: DEFAULT_PROFILE_SETTING, value: name ?? null }))
  } else if (name || values.none || values.reset) {
    if (!cwd) throw new RpcError('usage', `A project's default is set in it, on its machine; yours there: ${app.id} profile default <name> --user -m <machine>`)
    const project = await run('project.get', { path: cwd }) as Project | null
    if (!project) throw new RpcError('not_found', `${cwd} isn't in a project, so it has no default profile of its own`, { hint: `Make it one first: ${app.id} project add` })
    await run('profile.setDefault', { id: project.id, ...(name ? { profile: name } : {}), ...(values.none ? { noProfile: true } : {}) })
  }
  const now = await run('profile.default', cwd ? { cwd } : {}) as ProfileDefault
  return print(now, () => {
    console.log(`New threads${cwd ? ' here' : ''} start with ${sayDefault(now)}`)
    if (now.picked !== undefined) console.log(`Without this project's pick: ${sayDefault(now.fallback)}. Unpick it: ${app.id} profile default --reset`)
  })
}

/** What a project is, in a line: its icon and name, its id, its paths here. */
const sayProject = (p: Project) => `${p.icon && projectIconKind(p.icon) !== 'image' ? `${p.icon} ` : ''}${p.name} (${p.id})`

/**
 * `project …`: this machine's projects. One is named by id, name or (on this computer) a folder in it; unnamed, the
 * one you're in.
 */
async function projectCommand(sub: string | undefined, rest: string[], values: { machine?: string; name?: string; icon?: string; reset?: boolean }) {
  const machine = resolveMachine(values.machine)
  const run = (id: string, params: Record<string, unknown>) => on(machine, (call) => call('action.run', { id, params, exposure: 'cli' }))
  const here = !machine.config
  /** A folder as given: from here, on this computer; as it is, on another. */
  const folder = (dir: string) => here ? resolve(dir) : dir
  /** The project `ref` names (id, name, or a folder in it), else the one you're in; on `where` (default: the machine given). */
  async function project(ref: string | undefined, where = machine): Promise<Project> {
    const run = (id: string, params: Record<string, unknown>) => on(where, (call) => call('action.run', { id, params, exposure: 'cli' }))
    const here = !where.config
    if (!ref) {
      if (!here) throw new RpcError('usage', `Name the project (its id or name) on ${where.label}: ${app.id} project list -m ${where.label}`)
      const found = await run('project.get', { path: process.cwd() }) as Project | null
      if (!found) throw new RpcError('not_found', `${process.cwd()} isn't in a project`, { hint: `Make one: ${app.id} project add` })
      return found
    }
    const list = await run('project.list', {}) as Project[]
    const byId = list.find((p) => p.id === ref)
    if (byId) return byId
    const named = list.filter((p) => p.name.toLowerCase() === ref.toLowerCase())
    if (named.length === 1) return named[0]!
    if (named.length > 1) throw new RpcError('invalid', `${named.length} projects are called ${ref}: name one by its id (${named.map((p) => p.id).join(', ')})`)
    if (here && existsSync(ref)) {
      const at = await run('project.get', { path: resolve(ref) }) as Project | null
      if (at) return at
    }
    throw new RpcError('not_found', `No project ${ref}`, { hint: `See ${app.id} project list` })
  }
  /** One argument, or two: the project (optional) and what's said of it. */
  const pair = (what: string): [string | undefined, string] => {
    if (!rest.length || rest.length > 2) throw new RpcError('usage', `${app.id} project ${sub} [project] <${what}>`)
    return rest.length === 2 ? [rest[0], rest[1]!] : [undefined, rest[0]!]
  }
  const done = (p: Project, said: string) => print(p, () => console.log(said))
  if (!sub || sub === 'list') {
    const list = await run('project.list', {}) as Project[]
    return print(list, () => {
      if (!list.length) return console.log(`No projects${here ? '' : ` on ${machine.label}`}. Make one: ${app.id} project add [dir]`)
      table(list.map((p) => [p.icon && projectIconKind(p.icon) !== 'image' ? p.icon : '', p.name, p.id, p.paths.join(', '), p.remote ?? '']))
    })
  }
  if (sub === 'add') {
    if (rest.length > 1) throw new RpcError('usage', `${app.id} project add [dir] [--name <name>] [--icon <icon>]`)
    const path = rest[0] ? folder(rest[0]) : here ? process.cwd() : undefined
    if (!path) throw new RpcError('usage', `Name the folder on ${machine.label}: ${app.id} project add <dir> -m ${machine.label}`)
    const icon = values.icon && here && existsSync(values.icon) ? resolve(values.icon) : values.icon
    const made = await run('project.create', { path, ...(values.name ? { name: values.name } : {}), ...(icon ? { icon } : {}) }) as Project
    return done(made, `Made ${sayProject(made)}: ${made.paths.join(', ')}${made.repo ? ` (from its ${PROJECT_FILE})` : ''}`)
  }
  if (sub === 'rename') {
    const [ref, name] = pair('name')
    const p = await project(ref)
    return done(await run('project.update', { id: p.id, name }) as Project, `Renamed ${p.name} to ${name}`)
  }
  if (sub === 'icon') {
    if (values.reset) {
      if (rest.length > 1) throw new RpcError('usage', `${app.id} project icon [project] --reset`)
      const p = await project(rest[0])
      const now = await run('project.update', { id: p.id, icon: null }) as Project
      return done(now, now.icon ? `${now.name}'s icon is its ${PROJECT_FILE}'s again: ${now.icon}` : `${now.name} has no icon now`)
    }
    const [ref, given] = pair('emoji | icon name | image')
    const p = await project(ref)
    const icon = here && projectIconKind(given) === 'image' ? resolve(given) : given
    const now = await run('project.update', { id: p.id, icon }) as Project
    return done(now, `${now.name}'s icon: ${now.icon}`)
  }
  if (sub === 'path') {
    const [verb, ...args] = rest
    if (!verb || verb === 'list') {
      const p = await project(args[0])
      return print(p.paths, () => { for (const path of p.paths) console.log(`${path}${path === p.repo ? `  (${PROJECT_FILE})` : ''}`) })
    }
    if (verb !== 'add' && verb !== 'rm') throw new RpcError('usage', `${app.id} project path [add|rm] [project] <dir>`)
    if (!args.length || args.length > 2) throw new RpcError('usage', `${app.id} project path ${verb} [project] <dir>`)
    const [ref, dir] = args.length === 2 ? [args[0], args[1]!] : [undefined, args[0]!]
    const path = folder(dir)
    // On another machine that hasn't the project yet: this computer's joins it there, at that path.
    if (verb === 'add' && !here) {
      const there = ref ? await project(ref).catch((error: unknown) => { if (error instanceof RpcError && error.kind === 'not_found') return undefined; throw error }) : undefined
      if (!there) {
        const local = resolveMachine(undefined)
        const mine = await project(ref, local)
        const records = await on(local, (call) => call('action.run', { id: 'project.records', params: {}, exposure: 'cli' })) as ProjectRecord[]
        const record = records.find((r) => r.id === mine.id)
        if (!record) throw new RpcError('not_found', `No project ${mine.id} here`)
        const now = await run('project.join', { project: record, path }) as Project
        return done(now, `${now.name}'s paths on ${machine.label}: ${now.paths.join(', ')}`)
      }
    }
    const p = await project(ref)
    const now = await run(verb === 'add' ? 'project.addPath' : 'project.removePath', { id: p.id, path }) as Project
    return done(now, `${now.name}'s paths${here ? '' : ` on ${machine.label}`}: ${now.paths.join(', ')}`)
  }
  if (sub === 'unjoin') {
    if (rest.length > 1) throw new RpcError('usage', `${app.id} project unjoin [project]`)
    const p = await project(rest[0])
    const now = await run('project.unjoin', { id: p.id }) as Project | null
    return print(now ?? { unjoined: p.id }, () => console.log(now
      ? `${sayProject(now)} is its own again${here ? '' : ` on ${machine.label}`}, not ${p.name}`
      : `${p.paths.join(', ')}${here ? '' : ` on ${machine.label}`} left ${sayProject(p)}: in no project now, and not joined by its remote again`))
  }
  if (sub === 'rm' || sub === 'remove') {
    if (rest.length > 1) throw new RpcError('usage', `${app.id} project rm [project]`)
    const p = await project(rest[0])
    await run('project.remove', { id: p.id })
    return print({ removed: p.id }, () => console.log(`Removed ${sayProject(p)}${machine.config ? ` from ${machine.label}` : ''}. Its threads stay, outside any project`))
  }
  throw new RpcError('usage', `Unknown: ${app.id} project ${sub}`)
}

/** A source as given here: a folder as a path from here made absolute (the daemon has no "here"); git ones and `~/…` as they are. */
const sourceHere = (source: string) => /^(git:|https?:\/\/|~(\/|$))/.test(source) || isAbsolute(source) ? source : resolve(source)

/** Whose a profile is, in a word: the project's, the app's, yours, or yours from a profile source. */
const whoseProfile = (p: ProfileRef) => p.scope === 'project' ? 'project' : p.scope === 'app' ? `${app.name}'s` : p.source ? `yours, from ${p.source}` : 'yours'

/** What an agent that made or changed a project's profile tells the user: it runs once they allow it. */
const waitsForUser = (name: string) =>
  `${name} is a project's profile, so it runs only once the user allows it, as it is then: in the window (Settings → Agents & Profiles, or Allow where a thread asks), or with ${app.id} profile allow ${name} in their own terminal. Allowing is theirs to do, not an agent's.`

/** A profile `extension …` acts on, and why that one: named with -P, the one whose folder you're in, or the folder's default. */
type Chosen = ProfileRef & { by: 'name' | 'folder' | 'default' }

const realPath = (path: string) => { try { return realpathSync(path) } catch { return resolve(path) } }
/** The innermost folder from `dir` up that has a profile.ts: a profile's, wherever it is. */
function profileFolderAbove(dir: string): string | undefined {
  for (let at = dir; ; at = dirname(at)) {
    if (existsSync(join(at, 'profile.ts'))) return at
    if (dirname(at) === at) return undefined
  }
}
const scopeOf = (p: ProfileRef) => p.scope === 'project' ? "this project's" : whoseProfile(p)

/** Where `extension …` says which profile it acts on, and how to pick another. */
const sayProfile = (p: Chosen) => `Profile ${p.name} (${scopeOf(p)}, ${p.dir})${
  p.by === 'folder' ? ": the one you're in" : p.by === 'default' ? ": the folder's default" : ''}${p.by === 'name' ? '' : `. Another: -P <name>${p.scope === 'user' ? ' --user' : ''}`}`

/**
 * The profile `extension …` acts on: the one `-P` names (with `--user`, yours), else the one whose folder holds the
 * working directory, else the one a thread here starts with (profile.default: the project's before yours). `make`: one
 * to make an extension in, which may not be there yet (the project's default, else its profile named default, unless
 * named otherwise or you're in another).
 */
async function profileHere(values: { profile?: string; user?: boolean }, command: string, make = false): Promise<Chosen> {
  const chosen = await findProfileHere(values, command, make)
  // The app's own ship with it: read-only, made yours by a profile of yours extending it.
  if (make && chosen.scope === 'app') {
    throw new RpcError('invalid', `${chosen.name} is ${app.name}'s own profile, and read-only`, {
      hint: `Make it yours: ${app.id} profile new ${chosen.name} --user, with extends: 'app:${chosen.name}' in its profile.ts (yours then takes its place).`,
    })
  }
  return chosen
}

async function findProfileHere(values: { profile?: string; user?: boolean }, command: string, make = false): Promise<Chosen> {
  const here = realPath(process.cwd())
  const inside = (dir: string) => { const at = relative(realPath(dir), here); return !at.startsWith('..') && !isAbsolute(at) }
  const profiles = (params: Record<string, unknown>) => on(resolveMachine(undefined), (call) => call('action.run', { id: 'profile.list', params: { cwd: process.cwd(), ...params }, exposure: 'cli' })) as Promise<ProfileInfo[]>
  // Yours, wherever they are (~/.superego/profiles, or a profile source's), those shadowed by another of their name too,
  // and the app's.
  const mine = await profiles({ user: true })
  const chosen = (p: ProfileRef, by: Chosen['by']): Chosen => ({ scope: p.scope, name: p.name, dir: p.dir, ...(p.source ? { source: p.source } : {}), by })
  // Yours of that name (the one used; not the app's), else where a new one of yours goes.
  const yours = (name: string, by: Chosen['by']): Chosen => {
    const found = mine.find((p) => p.name === name && p.scope !== 'app')
    return found ? chosen(found, by) : { scope: 'user', name, dir: join(dataDir, 'profiles', name), by }
  }
  // Yours you're in, a project's of that name or not.
  const yoursHere = mine.filter((p) => inside(p.dir)).sort((a, b) => b.dir.length - a.dir.length)[0]
  const exists = (p: ProfileRef) => existsSync(join(p.dir, 'profile.ts'))
  // The folder's default, asked only where it's needed: of a machine without picks (`default-profile`), the one named default.
  const defaults = () => on(resolveMachine(undefined), async (call, hello): Promise<Pick<ProfileDefault, 'yours' | 'profile'>> =>
    offers(hello, 'default-profile') ? await call('action.run', { id: 'profile.default', params: { cwd: process.cwd() }, exposure: 'cli' }) as ProfileDefault : { yours: 'default', profile: 'default' })
  if (values.user || (yoursHere && !values.profile)) {
    const picked = values.profile ? yours(values.profile, 'name') : yoursHere ? chosen(yoursHere, 'folder') : yours((await defaults()).yours ?? 'default', 'default')
    if (make || exists(picked)) return picked
  }
  const list = await profiles({})
  if (!values.user) {
    if (values.profile) {
      const found = list.find((p) => p.name === values.profile && p.scope === 'project') ?? (make ? undefined : list.find((p) => p.name === values.profile))
      if (found) return chosen(found, 'name')
      if (make) return { scope: 'project', name: values.profile, dir: join(process.cwd(), '.superego', 'profiles', values.profile), by: 'name' }
    } else {
      // The innermost one you're in.
      const enclosing = list.filter((p) => inside(p.dir)).sort((a, b) => b.dir.length - a.dir.length)[0]
      if (enclosing) return chosen(enclosing, 'folder')
      // Testing a profile's folder no source lists (a worktree of a profile source's checkout, a copy): the one you're in,
      // as its files are, yours. Its tests run on its own files; nothing else here would load it.
      const unlisted = command === 'test' ? profileFolderAbove(here) : undefined
      if (unlisted) return { scope: 'user', name: basename(unlisted), dir: unlisted, by: 'folder' }
      const { profile: named } = await defaults()
      const fallback = named ? list.find((p) => p.name === named && (!make || p.scope === 'project')) : undefined
      if (fallback) return chosen(fallback, 'default')
      if (make) return { scope: 'project', name: 'default', dir: join(process.cwd(), '.superego', 'profiles', 'default'), by: 'default' }
    }
  }
  // Which, then? The ones there are, and how to pick one.
  const wanted = values.profile ?? 'default'
  const missing = values.user ? `You have no profile ${wanted} (in ${join(dataDir, 'profiles')}, or a profile source)`
    : values.profile ? `No profile ${wanted} here or of yours` : `${here} isn't in a profile's folder, and has no default profile`
  if (!list.length) throw new RpcError('not_found', `There are no profiles here or of yours.`, { hint: `Make one: ${app.id} extension new <name> --user` })
  const width = Math.max(...list.map((p) => p.name.length))
  const listed = list.map((p) => `  ${p.name.padEnd(width)}  ${p.scope === 'project' ? 'project' : p.scope === 'app' ? 'app    ' : 'yours  '}  ${p.dir}`).join('\n')
  throw new RpcError('not_found', `${missing}. The profiles here:\n${listed}`, {
    hint: `Pick one: ${app.id} extension ${command} -P <name> (yours: -P <name> --user), or run it in the profile's folder.`,
  })
}

/**
 * The installed extension `at` is in (its folder, or a file in it), if it's one: a folder with a daemon.ts or ui.tsx
 * in a profile source's `extensions/`, or in `<data dir>/user-extensions/`. With its root, the folder holding it.
 */
function installedExtensionAt(at: string): { dir: string; root: string } | undefined {
  if (!existsSync(at)) return undefined
  for (let dir = realPath(at); dir !== dirname(dir); dir = dirname(dir)) {
    const root = dirname(dir)
    const isRoot = basename(root) === 'extensions' || realPath(root) === realPath(join(dataDir, 'user-extensions'))
    if (isRoot && ['daemon.ts', 'daemon.js', 'ui.tsx', 'ui.ts', 'ui.jsx', 'ui.js'].some((file) => existsSync(join(dir, file)))) return { dir, root }
  }
  return undefined
}

/** `extensions`: what each extension on a machine is and does (inspect.ts), with `--thread`, what that thread goes without. */
async function extensionsCommand(values: { machine?: string; thread?: string }) {
  const machine = resolveMachine(values.machine)
  const report = await on(machine, (call) => call('extension.inspect', values.thread ? { thread: values.thread } : {}))
  return print(report, () => console.log(formatReport(report, machine.label, app.id)))
}

async function extensionCommand(sub: string | undefined, rest: string[], values: { profile?: string; user?: boolean; ui?: boolean; tool?: boolean; badge?: boolean; machine?: string; timeout?: string }) {
  if (sub === 'new') {
    const name = rest[0]
    if (!name) throw new RpcError('usage', `${app.id} extension new <name> [--tool] [--ui] [--badge] [-P profile] [--user]`)
    const kind = starterKind(values)
    const profile = await profileHere(values, 'new', true)
    const { dir } = profile
    const { written, madeProfile, missing, notes } = newExtension(dir, name, kind, await authorTypes(dataDir, options.types))
    // You wrote it, so it may run: a project's profile is allowed as it is now. An agent's waits for the user's Allow.
    const project = profile.scope === 'project'
    if (project && !agentThread()) await on(resolveMachine(undefined), (call) => call('action.run', { id: 'profile.allow', params: { cwd: dir, name: profile.name }, exposure: 'cli' }))
    return print({ dir, written, madeProfile, missing }, () => {
      console.log(`Made ${name} (${KIND_SAYS[kind]}) in ${dir}${madeProfile ? ', a new profile' : ''}:`)
      for (const file of written) console.log(`  ${file}`)
      if (missing.length) console.log(`Add to its profile.ts's defineProfile({ … }): ${missing.join(', ')}`)
      for (const note of notes) console.log(note)
      const pick = `${profile.by === 'name' || profile.name !== 'default' ? ` -P ${profile.name}` : ''}${project ? '' : ' --user'}`
      console.log(`\nNext: ${app.id} extension test ${name}${pick}, then send one of the profile's threads a message.`)
      if (project && agentThread()) console.log(waitsForUser(profile.name))
      else if (project) console.log(`After you edit it: ${app.id} profile allow ${profile.name} (a project's profile runs as it was allowed).`)
    })
  }
  if (sub === 'test') {
    if (resolveMachine(values.machine).config) throw new RpcError('usage', `${app.id} extension test runs here; on another machine, run it there`)
    const timeout = parsePositiveSeconds(values.timeout)
    // An installed extension's (its folder, a test file in it, or run in it): its tests, typed by its root's tsconfig.
    const installed = !values.profile && !values.user ? installedExtensionAt(rest[0] ? resolve(rest[0]) : process.cwd()) : undefined
    if (installed) {
      console.log(`Extension ${basename(installed.dir)} (installed, ${installed.dir})`)
      process.exitCode = await testExtension(installed.root, rest[0] ? resolve(rest[0]) : installed.dir, await authorTypes(dataDir, options.types), { built: options.authorTest, ...(timeout ? { timeout } : {}) })
      return
    }
    const profile = await profileHere(values, 'test')
    // An extension (its folder) or a test file: in the profile, or from here.
    const target = rest[0] ? [resolve(rest[0]), join(profile.dir, rest[0])].find((at) => existsSync(at) && !relative(realPath(profile.dir), realPath(at)).startsWith('..')) : undefined
    if (rest[0] && !target) throw new RpcError('not_found', `No extension or test file ${rest[0]} in ${profile.name} (${profile.dir})`)
    console.log(sayProfile(profile))
    process.exitCode = await testExtension(profile.dir, target, await authorTypes(dataDir, options.types), { built: options.authorTest, ...(timeout ? { timeout } : {}) })
    return
  }
  if (sub === 'reload') {
    const machine = resolveMachine(values.machine)
    // Here: the profile as `test` picks it, by its own folder. Elsewhere: by name, as a thread in its default folder would.
    const profile = machine.config ? undefined : await profileHere(values, 'reload')
    const params = profile ? { cwd: profile.dir, name: profile.name } : values.profile ? { name: values.profile } : {}
    const ref = await on(machine, (call) => call('action.run', { id: 'profile.reload', params, exposure: 'cli' })) as ProfileRef & { problems?: string[] }
    return print(ref, () => {
      if (profile) console.log(sayProfile(profile))
      console.log(`Daemon loaded ${ref.name} (${ref.dir})${ref.problems?.length ? ' with problems' : ''}. Check the open pane for UI errors.`)
      for (const problem of ref.problems ?? []) console.log(`  problem: ${problem}`)
    })
  }
  throw new RpcError('usage', sub ? `Unknown: ${app.id} extension ${sub}` : `${app.id} extension new|test|reload; the extensions there are: ${app.id} extensions`)
}

/**
 * Let another machine's profile UI (or an installed extension's) run in this computer's window, or stop it: allowed
 * for a hash of exactly the sources fetched here now, as the app does (ui-allowed.json, shared with it). This computer's own run on its daemon's say.
 */
async function profileUiCommand(sub: 'allow-ui' | 'revoke-ui', machine: Machine, which: string | undefined) {
  if (sub === 'allow-ui') userOnly(`Let a profile's or extension's UI from ${machine.label} run in this window`)
  if (!machine.config) throw new RpcError('usage', `This computer's profiles run on its daemon's say: ${app.id} profile allow. Name another machine: -m <machine>`)
  if (!which) throw new RpcError('usage', `${app.id} profile ${sub} <name|dir> -m <machine>`)
  const store = new UiAllowStore(dataDir)
  if (sub === 'revoke-ui') {
    const found = store.list().filter((a) => a.machine === machine.id && (a.profile.name === which || a.profile.dir === which))
    if (!found.length) throw new RpcError('not_found', `No UI of a profile or extension ${which} from ${machine.label} is allowed here`)
    for (const a of found) await store.revoke(machine.id, a.profile.dir)
    return print({ revoked: found.map((a) => a.profile) }, () => console.log(`${found.map((a) => a.profile.name).join(', ')}'s UI from ${machine.label} no longer runs here`))
  }
  const allowed = await on(machine, async (call) => {
    // Its profiles: yours there, and any its threads started with (a project's); and the extensions installed there
    // with a UI half (INSTALLED_UIS), whose UI a window loads as a profile's.
    const refs = new Map<string, ProfileRef>()
    for (const p of await call('action.run', { id: 'profile.list', params: {}, exposure: 'cli' }) as ProfileInfo[]) refs.set(p.dir, { scope: p.scope, name: p.name, dir: p.dir })
    for (const t of await call('thread.list', {})) if (t.profile) refs.set(t.profile.dir, t.profile)
    for (const e of (await call('value.watch', { key: INSTALLED_UIS })).value as ProfileRef[] | null ?? []) refs.set(e.dir, e)
    const matches = [...refs.values()].filter((p) => p.name === which || p.dir === which)
    if (matches.length > 1) throw new RpcError('ambiguous', `More than one profile or extension ${which} on ${machine.label}; name its folder:\n${matches.map((p) => `  ${p.dir}`).join('\n')}`)
    const profile = matches[0]
    if (!profile) throw new RpcError('not_found', `No profile or installed extension ${which} on ${machine.label}`)
    const { entries } = await call('profile.ui', profile)
    if (!entries.length) throw new RpcError('invalid', `${profile.name} on ${machine.label} has no UI`)
    const sources = await collectProfileUi(profile.dir, entries, (from, path) => call('profile.module', { ...profile, from, path }))
    return { allowed: { machine: machine.id, profile, hash: await hashProfileUi(sources), files: filesOf(sources) }, problems: sources.problems }
  })
  await store.allow(allowed.allowed)
  const { files } = allowed.allowed
  const size = files.reduce((sum, f) => sum + f.size, 0)
  print({ ...allowed.allowed, ...(allowed.problems.length ? { problems: allowed.problems } : {}) }, () => {
    console.log(`Allowed ${allowed.allowed.profile.name}'s UI from ${machine.label} (${files.length} file${files.length === 1 ? '' : 's'}, ${size} bytes) as it is now`)
    // What didn't come isn't allowed: a window runs the rest without it.
    for (const problem of allowed.problems) console.log(`  left out: ${problem}`)
  })
}

// ── Web access ──────────────────────────────────────────────────────────────────────────────────────────────────────

const ago = (time: number) => {
  const minutes = Math.floor((Date.now() - time) / 60_000)
  return minutes < 1 ? 'just now' : minutes < 60 ? `${minutes} min ago` : minutes < 48 * 60 ? `${Math.floor(minutes / 60)} h ago` : `${Math.floor(minutes / 1440)} days ago`
}

async function webCommand(sub: string | undefined, rest: string[], values: { machine?: string }) {
  const machine = resolveMachine(values.machine)
  const run = (id: string, params: Record<string, unknown> = {}) => on(machine, (call) => call('action.run', { id, params, exposure: 'cli' }))
  if (sub === 'pair') {
    const ticket = await run('web.pair') as { link: string; code: string; expires: number }
    return print(ticket, () => {
      if (process.stdout.isTTY) console.log(renderUnicodeCompact(ticket.link, { border: 2 }))
      console.log(`Open ${ticket.link}`)
      console.log(`or enter ${ticket.code} on the device. Works once, for 5 minutes.`)
    })
  }
  if (sub === 'devices') {
    const devices = await run('web.devices') as { id: string; name: string; lastSeen: number; address: string; tailscale?: true; waiting?: true }[]
    return print(devices, () => {
      if (!devices.length) return console.log(`No devices paired. Pair one: ${app.id} web pair`)
      table(devices.map((d) => [d.id, d.waiting ? `${d.name} (Tailscale, waiting: ${app.id} web approve ${d.id})` : d.tailscale ? `${d.name} (Tailscale)` : d.name, ago(d.lastSeen), d.address]))
    })
  }
  if (sub === 'approve') {
    if (!rest[0]) throw new RpcError('usage', `${app.id} web approve <device>`)
    const device = await run('web.approve', { id: rest[0] }) as { name: string }
    return print(device, () => console.log(`Approved ${device.name}`))
  }
  if (sub === 'revoke') {
    if (!rest[0]) throw new RpcError('usage', `${app.id} web revoke <device>`)
    await run('web.revoke', { id: rest[0] })
    return print({ ok: true }, () => console.log(`Unpaired ${rest[0]}`))
  }
  if (sub === 'rename') {
    if (!rest[0] || !rest[1]) throw new RpcError('usage', `${app.id} web rename <device> <name>`)
    const device = await run('web.rename', { id: rest[0], name: rest.slice(1).join(' ') })
    return print(device, () => console.log(`Renamed ${rest[0]}`))
  }
  throw new RpcError('usage', sub ? `Unknown: ${app.id} web ${sub}` : `${app.id} web pair|devices|approve|revoke|rename`)
}

// ── Actions ─────────────────────────────────────────────────────────────────────────────────────────────────────────

/** A one-line signature for an action's params: `id* text whenBusy?=steer|followUp`. */
function signature(schema: ActionInfo['params']): string {
  const props = (schema as { properties?: Record<string, { enum?: unknown[]; type?: unknown }> } | undefined)?.properties
  if (!props) return ''
  const required = new Set((schema as { required?: string[] }).required ?? [])
  return Object.entries(props).map(([key, p]) => `${key}${required.has(key) ? '' : '?'}${p.enum ? '=' + p.enum.join('|') : ''}`).join(' ')
}

async function actionsCommand(sub: string | undefined, values: { machine?: string; all?: boolean }) {
  const machine = resolveMachine(values.machine)
  if (sub === 'log') {
    const log = await on(machine, (call) => call('action.log', {}))
    return print(log, () => table(log.map((e) => [new Date(e.at).toLocaleTimeString(), e.ok ? '✓' : '✗', e.id, e.source, `${e.ms}ms`, e.error ?? JSON.stringify(e.params ?? {})])))
  }
  if (sub) throw new RpcError('usage', `Unknown: ${app.id} actions ${sub}`)
  const list = (await on(machine, (call) => call('action.list', {}))).filter((a) => values.all || a.expose.includes('cli'))
  print(list, () => table(list.map((a) => [a.id, signature(a.params), a.title])))
}

/** `do <id> [-m machine] [--json] [--params json] [--key value | --key=value | --flag]...`, parsed by hand: keys are the action's. */
export function parseDo(argv: string[]): { id?: string; machine?: string; json: boolean; params: Record<string, unknown> } {
  const out: { id?: string; machine?: string; json: boolean; params: Record<string, unknown> } = { json: false, params: {} }
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!
    if (arg === '-m' || arg === '--machine') { out.machine = argv[++i]; continue }
    if (arg === '--json') { out.json = true; continue }
    if (arg === '--params') {
      const parsed: unknown = JSON.parse(argv[++i] ?? '{}')
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new RpcError('usage', '--params takes a JSON object')
      Object.assign(out.params, parsed)
      continue
    }
    if (arg.startsWith('--')) {
      const eq = arg.indexOf('=')
      if (eq > 0) { out.params[arg.slice(2, eq)] = arg.slice(eq + 1); continue }
      const next = argv[i + 1]
      out.params[arg.slice(2)] = next === undefined || next.startsWith('--') ? true : (i++, next)
      continue
    }
    if (out.id) throw new RpcError('usage', `One action at a time; got "${out.id}" and "${arg}"`)
    out.id = arg
  }
  return out
}

async function doCommand(argv: string[]) {
  const parsed = parseDo(argv)
  rt.json = parsed.json
  if (!parsed.id) throw new RpcError('usage', `${app.id} do <action> [--<param> <value>...]; list them with: ${app.id} actions`)
  const result = await on(resolveMachine(parsed.machine), (call) => call('action.run', { id: parsed.id!, params: parsed.params, exposure: 'cli' }))
  print(result ?? { ok: true }, () => { if (result !== undefined && result !== null) console.log(typeof result === 'string' ? result : JSON.stringify(result, null, 2)) })
}

/** `read`: where a thread stands and its last answer (read.ts, as MCP's thread_read), with `--wait` once it's done working. */
async function readCommand(id: string | undefined, values: { machine?: string; wait?: boolean }) {
  if (!id) throw new RpcError('usage', `${app.id} read <thread> [--wait]`)
  const machine = resolveMachine(values.machine)
  const read = await on(machine, (call, hello) => readThread((method, params) => call(method as MethodName, params as never) as never, hello, id, { wait: Boolean(values.wait), label: machine.label }))
  print(read, () => {
    const { thread, answer } = read
    // Its status, but when it's done: that's the start of its answer.
    console.log(`${STATUS_WORDS[statusShape({ state: thread.state, ...(thread.kind ? { kind: thread.kind } : {}) })]}${thread.status && thread.state !== 'done' ? `: ${thread.status}` : ''} · ${thread.title || '(untitled)'}`)
    console.log(answer ? `\n${answer}` : '\n(No answer yet)')
  })
  // It stopped on an error: say so to a script.
  if (read.thread.state === 'error') process.exitCode = 1
}

/** `mcp`: an MCP server on stdio for one machine (mcp.ts), loaded only for this command. */
async function mcpCommand(name: string | undefined) {
  const machine = resolveMachine(name)
  const { serveMcp } = await import('./mcp.ts')
  await serveMcp({ app, label: machine.config ? machine.label : 'this computer', connect: (label) => connect(machine, { client: `${app.id}-outside`, label }) })
  process.exit(0)
}

/**
 * The app's layout as text (`layout.json`, which the desktop app keeps beside its settings): its path, then the file,
 * whose head lists the views the window declared and the places each fits.
 */
function layoutCommand() {
  const file = join(dataDir, 'layout.json')
  if (!existsSync(file)) throw new RpcError('not_found', `No ${file} yet: ${app.name}'s window writes it once it's open`)
  const content = readFileSync(file, 'utf8')
  print({ file, content }, () => console.log(`${file}\n\n${content.trimEnd()}`))
}

/** A renderer profile, as the app's `app.profileRenderer` returns it (the app's profile-renderer.ts). */
type RendererProfile = {
  dir: string; seconds: number; summary: string; trace?: string; traceError?: string
  processes: { pid: number; type: string; name: string; cpu: number; memoryMB: number }[]
  windows: {
    window: string; pid: number; error?: string; cpuprofile?: string
    shown?: { machine: string; thread: string }
    page?: { tabs?: { label: string; pane?: string; state: string }[]; nodes?: number; animations?: Record<string, number> }
    metrics?: Record<string, number>
    profile?: { busyPercent: number; functions: { name: string; where: string; percent: number }[]; components: { name: string; where: string; percent: number; inclusivePercent: number }[] }
  }[]
}

/** `app profile`: profile the running app's windows, through its own socket (the app's app-socket.ts). */
async function appCommand(sub: string | undefined, values: { machine?: string; seconds?: string; window?: string; 'no-trace'?: boolean }) {
  if (sub !== 'profile') throw new RpcError('usage', sub ? `Unknown: ${app.id} app ${sub}` : `${app.id} app profile [--seconds 10]`)
  if (resolveMachine(values.machine).config) throw new RpcError('usage', `${app.id} app profile profiles the app on this computer`)
  const seconds = values.seconds === undefined ? 10 : Number(values.seconds)
  if (!(seconds > 0 && seconds <= 300)) throw new RpcError('usage', '--seconds is a number above 0, at most 300')
  const path = appSocketPath(app, dataDir)
  if (!(await isListening(path))) throw new RpcError('no_app', `${app.name} isn't running here, or runs a build from before \`${app.id} app\`: restart it`)
  const { peer, socket } = await connectSocket(path)
  if (!rt.json) console.error(`Profiling for ${seconds} s…`)
  let result: RendererProfile
  try {
    result = await peer.call<RendererProfile>('app.profileRenderer', { seconds, ...(values.window ? { window: values.window } : {}), trace: !values['no-trace'] })
  } finally { socket.destroy() }
  print(result, () => {
    console.log(`Processes (CPU % of one core over ${result.seconds} s):`)
    table(result.processes.filter((p) => p.cpu >= 0.5 || p.type === 'Tab').map((p) => [String(p.pid), `${p.cpu}%`, `${p.memoryMB} MB`, `${p.type}: ${p.name}`]))
    for (const w of result.windows) {
      console.log(`\nWindow ${w.window} (pid ${w.pid})${w.shown ? `: thread ${w.shown.machine}/${w.shown.thread}` : ''}`)
      if (w.error) { console.log(`  Not profiled: ${w.error}`); continue }
      const tabs = w.page?.tabs ?? []
      if (tabs.length) console.log(`  Tabs: ${tabs.map((t) => `${t.label} (${t.state})`).join(', ')}`)
      const animations = Object.entries(w.page?.animations ?? {})
      if (animations.length) console.log(`  Animations: ${animations.map(([what, n]) => `${n}× ${what}`).join('; ')}`)
      const m = w.metrics
      if (m) console.log(`  Main thread busy ${m.taskPercent}% (script ${m.scriptPercent}%, layout ${m.layoutPercent}%, style ${m.stylePercent}%), ${m.layoutsPerSecond} layouts/s, ${m.nodes} nodes`)
      if (w.profile) {
        console.log(`  JS profile busy ${w.profile.busyPercent}%; top functions:`)
        for (const f of w.profile.functions.slice(0, 10)) console.log(`    ${String(f.percent).padStart(5)}%  ${f.name}  ${f.where}`)
        const components = w.profile.components.slice(0, 8)
        if (components.length) console.log('  Components (own % / inclusive %):')
        for (const c of components) console.log(`    ${String(c.percent).padStart(5)}% ${String(c.inclusivePercent).padStart(5)}%  ${c.name}  ${c.where}`)
      }
    }
    console.log(`\nSummary: ${result.summary}`)
    if (result.trace) console.log(`Trace:   ${result.trace}`)
    if (result.traceError) console.log(`No trace: ${result.traceError}`)
  })
}

async function openCommand(id: string | undefined, machineName?: string) {
  if (!id) throw new RpcError('usage', `${app.id} open <thread>`)
  const machine = resolveMachine(machineName)
  await on(machine, async (call, hello) => {
    // A snoozed one too: opening it brings it back (the window marks it seen).
    const lists = [await call('thread.list', {}), ...hello.features?.includes('thread-snooze') ? [await call('thread.list', { snoozed: true })] : []]
    if (!lists.flat().some((s) => s.id === id)) throw new RpcError('not_found', `No thread ${id} on ${machine.label}`)
  })
  return openInApp(machine.id, id)
}

async function sendCommand(rest: string[], machineName?: string) {
  const [id, ...text] = rest
  if (!id || !text.length) throw new RpcError('usage', `${app.id} send <thread> <text...>`)
  await on(resolveMachine(machineName), (call) => call('thread.send', { thread: id, text: text.join(' ') }))
  return print({ ok: true }, () => {})
}

// ── Dispatch ────────────────────────────────────────────────────────────────────────────────────────────────────────

const CORE_OPTIONS = {
  machine: { type: 'string', short: 'm' }, prompt: { type: 'string', short: 'p' }, json: { type: 'boolean' }, profile: { type: 'string', short: 'P' }, worktree: { type: 'boolean', short: 'w' },
  user: { type: 'boolean' }, archived: { type: 'boolean' }, snoozed: { type: 'boolean' }, until: { type: 'string' }, ui: { type: 'boolean' }, tool: { type: 'boolean' }, badge: { type: 'boolean' }, thread: { type: 'string' },
  all: { type: 'boolean' }, name: { type: 'string' }, command: { type: 'string' }, via: { type: 'string' }, none: { type: 'boolean' }, reset: { type: 'boolean' }, icon: { type: 'string' },
  start: { type: 'boolean' }, update: { type: 'boolean' }, now: { type: 'boolean' }, replace: { type: 'boolean' }, help: { type: 'boolean', short: 'h' }, skill: { type: 'boolean' },
  wait: { type: 'boolean' }, timeout: { type: 'string' }, count: { type: 'boolean' }, seconds: { type: 'string' }, window: { type: 'string' }, 'no-trace': { type: 'boolean' },
  'base-url': { type: 'string' }, key: { type: 'string' }, model: { type: 'string', multiple: true },
} as const

export type ParsedValues = ReturnType<typeof parseArgs<{ options: typeof CORE_OPTIONS; allowPositionals: true }>>['values']

type CoreHandler = (rest: string[], values: ParsedValues) => Promise<void> | void

const CORE_COMMANDS: Record<string, CoreHandler> = {
  open: (rest, values) => openCommand(rest[0], values.machine),
  threads: (_rest, values) => threads(values.machine, { archived: Boolean(values.archived), snoozed: Boolean(values.snoozed) }),
  snooze: (rest, values) => snoozeCommand(rest[0], values.until, values.machine),
  unsnooze: (rest, values) => unsnoozeCommand(rest[0], values.machine),
  unread: (_rest, values) => unreadCommand(values.machine, Boolean(values.count)),
  start: (rest, values) => startThread({ dir: rest[0], machine: values.machine, prompt: values.prompt, profile: values.profile, worktree: values.worktree, open: false }),
  profile: (rest, values) => profileCommand(rest[0], rest.slice(1), values),
  project: (rest, values) => projectCommand(rest[0], rest.slice(1), values),
  extensions: (_rest, values) => extensionsCommand(values),
  extension: (rest, values) => extensionCommand(rest[0], rest.slice(1), values),
  read: (rest, values) => readCommand(rest[0], values),
  send: (rest, values) => sendCommand(rest, values.machine),
  machines: (rest, values) => machinesCommand(rest[0], rest.slice(1), values),
  settings: (rest, values) => settingsCommand(rest[0], rest.slice(1), values),
  secrets: (rest, values) => secretsCommand(rest[0], rest.slice(1), values.machine),
  providers: (rest, values) => providersCommand(rest[0], rest.slice(1), values.machine, values),
  models: (rest, values) => modelsCommand(rest[0], rest.slice(1), values.machine),
  daemon: (rest, values) => daemonCommand(rest[0], Boolean(values.now), Boolean(values.replace)),
  connect: (_rest, values) => values.update ? updateHere(Boolean(values.now)) : bridge(Boolean(values.start)),
  actions: (rest, values) => actionsCommand(rest[0], values),
  web: (rest, values) => webCommand(rest[0], rest.slice(1), values),
  layout: () => layoutCommand(),
  app: (rest, values) => appCommand(rest[0], values),
  mcp: (_rest, values) => mcpCommand(values.machine),
}

/** Position of `do` in `argv` when preceded only by global flags (`--json`, `-m <name>`), or -1. */
function findDoCommand(argv: string[]): number {
  const at = argv.indexOf('do', 2)
  if (at < 0) return -1
  const before = argv.slice(2, at)
  const valid = before.every((a, i) => a === '--json' || a === '-m' || a === '--machine' || before[i - 1] === '-m' || before[i - 1] === '--machine')
  return valid ? at : -1
}

/** The commands by name, the app's own with the core's (and `help`): set up by `runCli`. */
let COMMANDS: Set<string>
const added = () => options.commands ?? []

async function main() {
  // `do` takes the action's own --params, which parseArgs would refuse.
  const doAt = findDoCommand(process.argv)
  if (doAt >= 0) {
    if (process.argv.slice(doAt + 1).some((a) => a === '--help' || a === '-h')) return void process.stdout.write(commandHelp(app, ['do'], added())!)
    return doCommand([...process.argv.slice(2, doAt), ...process.argv.slice(doAt + 1)])
  }
  // The arguments after the script's path, by name: run from an AppImage, Node runs the CLI from `-e` (appimage.ts),
  // where parseArgs would take them from one place earlier.
  const { values, positionals } = parseArgs({
    args: process.argv.slice(2),
    allowPositionals: true,
    options: Object.assign({}, ...added().map((command) => command.options ?? {}), CORE_OPTIONS) as typeof CORE_OPTIONS,
  })
  rt.json = Boolean(values.json)
  const [first, ...rest] = positionals
  // `<command> --help` and `help <command>`: that command's usage; else all of it.
  if (values.help || first === 'help') {
    const words = first === 'help' ? rest : positionals
    return void process.stdout.write((words[0] && COMMANDS.has(words[0]) && commandHelp(app, words, added())) || help(app, added()))
  }
  if (values.skill) return void process.stdout.write(skill(first))
  // No command, or a directory: start a thread there and open it.
  if (!first || !COMMANDS.has(first)) return startThread({ dir: first, machine: values.machine, prompt: values.prompt, profile: values.profile, worktree: values.worktree, open: true })
  const handler = CORE_COMMANDS[ALIASES[first] ?? first]
  if (handler) return handler(rest, values)
  const command = added().find((c) => c.name === first)
  if (command) return command.run(rt.contextFor(resolveMachine(values.machine)), rest[0], rest.slice(1), values as Record<string, string | boolean | undefined>)
}

/** Run the command line for `config`, with `process.argv`. */
export function runCli(config: AppConfig, cliOptions: CliOptions) {
  rt = createRuntime(config, cliOptions)
  ;({ app, options, dataDir, socket, machines } = rt)
  const core = commandNames([])
  for (const command of added()) if (core.has(command.name) || command.name === 'help') throw new Error(`${command.name} is a command of ${app.id}'s own`)
  COMMANDS = new Set([...commandNames(added()), 'help'])
  main().catch((error: unknown) => {
    // A command used wrong: where its usage is.
    const misused = (error instanceof RpcError && error.kind === 'usage') || String((error as { code?: unknown }).code).startsWith('ERR_PARSE_ARGS')
    const command = process.argv.slice(2).find((arg) => !arg.startsWith('-'))
    const see = misused ? `\nSee: ${app.id}${command && COMMANDS.has(command) && command !== 'help' ? ` ${command}` : ''} --help` : ''
    const hint = (error instanceof RpcError && error.hint ? `\n${error.hint}` : '') + see
    console.error(`${app.id}: ${error instanceof Error ? error.message : String(error)}${hint}`)
    process.exit(1)
  })
}
