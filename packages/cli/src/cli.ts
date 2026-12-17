// The command line of an app built on Superego (`superego` for Superego itself). With no command it starts a thread in the current
// directory and opens it in the app. Everything else (threads, machines, settings, sign-in, the daemon itself) works on
// this computer or, with `-m <machine>`, on any machine the app knows. `<id> connect` is what `ssh <host> <id> connect`
// runs on the far side. An app's bin calls `runCli(app, { appDir, bin })`.
import { existsSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { renderUnicodeCompact } from 'uqr'
import { bridge, daemonCommand } from './commands/daemon.ts'
import { machinesCommand, updateHere } from './commands/machines.ts'
import { extensionCommand, extensionsCommand, profileCommand } from './commands/profiles.ts'
import { projectCommand } from './commands/projects.ts'
import { readThread } from './read.ts'
import { createRuntime, readLine, readSecret, rejectedOn, stateOf, table, type CliOptions, type CliRuntime, type Machine } from './runtime.ts'
import { skill } from './skill.ts'
import { ALIASES, commandHelp, commandNames, help } from './usage.ts'
import { parseWhen } from './when.ts'
import { within } from '@superegotools/client'
import { appSocketPath, connectSocket, isListening } from '@superegotools/daemon/client'
import {
  offers, RpcError, unreadThreads, statusShape, STATUS_WORDS, type ActionInfo, type AppConfig, type AuthEvent, type AuthPrompt, type Hello, type Json, type MethodName, type ProviderAuthInfo,
  type ThreadInfo, type SettingInfo, type SettingsSnapshot,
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
  profile: (rest, values) => profileCommand(rt, rest[0], rest.slice(1), values),
  project: (rest, values) => projectCommand(rt, rest[0], rest.slice(1), values),
  extensions: (_rest, values) => extensionsCommand(rt, values),
  extension: (rest, values) => extensionCommand(rt, rest[0], rest.slice(1), values),
  read: (rest, values) => readCommand(rest[0], values),
  send: (rest, values) => sendCommand(rest, values.machine),
  machines: (rest, values) => machinesCommand(rt, rest[0], rest.slice(1), values),
  settings: (rest, values) => settingsCommand(rest[0], rest.slice(1), values),
  secrets: (rest, values) => secretsCommand(rest[0], rest.slice(1), values.machine),
  providers: (rest, values) => providersCommand(rest[0], rest.slice(1), values.machine, values),
  models: (rest, values) => modelsCommand(rest[0], rest.slice(1), values.machine),
  daemon: (rest, values) => daemonCommand(rt, rest[0], Boolean(values.now), Boolean(values.replace)),
  connect: (_rest, values) => values.update ? updateHere(rt, Boolean(values.now)) : bridge(rt, Boolean(values.start)),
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
