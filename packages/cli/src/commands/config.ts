// Configuration commands: settings, secrets, providers, models.
import { within } from '@superegotools/client'
import {
  offers, RpcError,
  type AuthEvent, type AuthPrompt, type Json, type ProviderAuthInfo, type SettingInfo, type SettingsSnapshot,
} from '@superegotools/protocol'
import { readLine, readSecret, rejectedOn, table, type CliRuntime, type Machine } from '../runtime.ts'

/** A value from the command line: JSON when it parses, else the text itself. */
const parseValue = (text: string): Json => { try { return JSON.parse(text) } catch { return text } }

/** A setting's value as `settings` lists it: a secret only as whether it's set (a snapshot has no more of it). */
const shownValue = (setting: SettingInfo, value: Json | undefined) =>
  setting.type === 'secret' ? (value === true ? 'set' : 'not set') : JSON.stringify(value ?? null)

/** Extract the provider auth entries from a settings snapshot. */
const providersIn = (snapshot: SettingsSnapshot) =>
  (snapshot.sections.find((s) => s.id === 'providers')?.data ?? []) as ProviderAuthInfo[]

export async function settingsCommand(rt: CliRuntime, sub: string | undefined, rest: string[], options: { machine?: string; all?: boolean }) {
  const targets: Machine[] = options.all
    ? [{ id: 'local', label: 'This computer' }, ...rt.machines.list().filter((m) => m.enabled).map((config) => ({ id: config.id, label: config.label, remote: true, config }))]
    : [await rt.resolveMachine(options.machine)]
  if (!sub) {
    if (options.all) throw new RpcError('usage', '--all is for set and reset')
    const snapshot = await rt.on(targets[0]!, (call) => call('settings.watch', {}).then((r) => r.value)) as SettingsSnapshot
    return rt.print(snapshot, () => {
      for (const section of snapshot.sections) {
        const settings = section.settings.filter((s) => !s.hidden)
        if (!settings.length) continue
        console.log(`${section.title}`)
        table(settings.map((s) => ['  ' + s.key, shownValue(s, snapshot.values[s.key]), s.type === 'choice' && s.options.length <= 8 ? s.options.map((o) => o.value).join(' | ') : s.title]))
      }
    })
  }
  const [key, ...value] = rest
  if (!key || (sub === 'set' && !value.length)) throw new RpcError('usage', `${rt.app.id} settings ${sub} <key>${sub === 'set' ? ' <value>' : ''}`)
  const next = sub === 'reset' ? undefined : parseValue(value.join(' '))
  for (const target of targets) {
    try {
      await rt.on(target, async (call) => {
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

/**
 * `secrets`: extensions' secret settings, listed (whether each is set), set (asked for without echo, or from stdin) or
 * cleared. Setting and clearing are the user's consent: refused here before asking, when an agent runs this.
 */
export async function secretsCommand(rt: CliRuntime, sub: string | undefined, rest: string[], machineName: string | undefined) {
  const machine = await rt.resolveMachine(machineName)
  const key = rest[0]
  if (sub !== undefined && ((sub !== 'set' && sub !== 'clear') || !key)) throw new RpcError('usage', `${rt.app.id} secrets [set|clear] <key>`)
  if (sub) rt.userOnly('Set a secret')
  const { snapshot, kept } = await rt.on(machine, async (call, hello) => {
    // A daemon from before secrets has none to list or set: said as what to do, not as an unknown action.
    if (!offers(hello, 'secrets')) throw new RpcError('not_supported', `${machine.label} runs a Superego without secrets`, { hint: `Update it: ${rt.app.id} machines update ${machine.label}` })
    const snapshot = (await call('settings.watch', {})).value
    // To list: those set that no extension asks for now, kept until cleared.
    return { snapshot, kept: sub ? [] : (await call('extension.inspect', {})).secrets ?? [] }
  })
  const settings = snapshot.sections.flatMap((section) => section.settings.map((setting) => ({ setting, section })))
  if (!sub) {
    const secrets = settings.filter(({ setting }) => setting.type === 'secret')
      .map(({ setting, section }) => ({ key: setting.key, title: setting.title, section: section.title, set: snapshot.values[setting.key] === true, ...(setting.problem ? { problem: setting.problem } : {}) }))
    const leftover = kept.map((key) => ({ key, set: true, leftover: true as const }))
    return rt.print([...secrets, ...leftover], () => {
      if (!secrets.length) console.log(`No extension on ${machine.label} asks for a secret now.`)
      else table(secrets.map((s) => [s.key, s.set ? 'set' : 'not set', `${s.section}: ${s.title}`]))
      for (const s of secrets) if (s.problem) console.log(`${s.key}: ${s.problem}`)
      if (leftover.length) {
        console.log(`\nSet, but no extension asks for them now (a profile not loaded yet, or gone): clear one with ${rt.app.id} secrets clear <key>`)
        for (const s of leftover) console.log(s.key)
      }
    })
  }
  let value: string | null = null
  if (sub === 'set') {
    // Known before asking for it: a typo, or an extension not set up yet, isn't found out after the secret is typed.
    const setting = settings.find(({ setting }) => setting.key === key)?.setting
    if (!setting) throw new RpcError('unknown_setting', `No secret ${key} on ${machine.label}`, { hint: `Its extension declares it once it's set up. See: ${rt.app.id} secrets` })
    if (setting.type !== 'secret') throw new RpcError('invalid_setting', `${key} isn't a secret: ${rt.app.id} settings set ${key} <value>`)
    value = await readSecret(`${setting.title} (${key}): `)
    if (!value) throw new RpcError('usage', 'Nothing given: no secret was set')
  }
  await rt.runAction(machine, 'secrets.set', { key, value })
  return rt.print({ key, set: value !== null }, () => console.log(`${machine.label}: ${key} ${value === null ? 'cleared' : 'set'}`))
}

/** How a provider is signed in, in a few words. */
const signedIn = (p: ProviderAuthInfo) =>
  p.auth ? `${p.auth.type === 'oauth' ? 'signed in' : 'api key'}${p.auth.source ? ` (${p.auth.source})` : ''}` : 'not signed in'

/** Ask what a sign-in flow asks, in the terminal: a choice by its number, else the text (a secret unechoed). */
async function answerPrompt(prompt: AuthPrompt): Promise<string> {
  if (prompt.type !== 'select') {
    return prompt.type === 'secret'
      ? readSecret(`${prompt.message}: `)
      : readLine(`${prompt.message}${prompt.placeholder ? ` (${prompt.placeholder})` : ''}: `)
  }
  prompt.options.forEach((option, i) => console.log(`  ${i + 1}. ${option.label}${option.description ? ` (${option.description})` : ''}`))
  for (;;) {
    const picked = prompt.options[Number(await readLine(`${prompt.message} [1-${prompt.options.length}]: `)) - 1]
    if (picked) return picked.id
  }
}

export async function providersCommand(
  rt: CliRuntime,
  sub: string | undefined,
  rest: string[],
  machineName: string | undefined,
  values: { name?: string; 'base-url'?: string; key?: string; model?: string[] },
) {
  const machine = await rt.resolveMachine(machineName)
  if (!sub) {
    const { snapshot, rejected } = await rt.on(machine, async (call) => ({
      snapshot: await call('settings.watch', {}).then((r) => r.value),
      rejected: await rejectedOn(call),
    }))
    // Signed in first, then the rest; each part by name.
    const sorted = [...providersIn(snapshot)].sort((a, b) => Number(!a.auth) - Number(!b.auth) || a.name.localeCompare(b.name))
    const listed = sorted.map((p) => {
      const rejection = rejected.find((r) => r.provider === p.id)
      return { ...p, ...(rejection ? { rejected: rejection } : {}) }
    })
    return rt.print(listed, () => {
      table(listed.map((p) => [p.id, signedIn(p) + (p.rejected ? ' · rejected' : ''), `${p.models} model${p.models === 1 ? '' : 's'}`]))
      rt.sayRejected(rejected, machine)
    })
  }
  if (sub === 'retry') {
    const { retried } = await rt.runAction<{ retried: number }>(machine, 'auth.retry', rest[0] ? { provider: rest[0] } : {})
    return rt.print({ retried }, () => console.log(retried ? `Retrying ${retried} thread${retried === 1 ? '' : 's'} on ${machine.label}.` : `Nothing waits for sign-in on ${machine.label}.`))
  }
  if (sub === 'add') {
    if (!values.name || !values['base-url']) throw new RpcError('usage', `${rt.app.id} providers add --name <name> --base-url <url> [--key -] [--model <id>...]`)
    const key = values.key === undefined ? undefined : values.key === '-' ? await readSecret(`API key for ${values.name}: `) : values.key
    const { id } = await rt.on(machine, (call) => call('providers.save', { name: values.name!, baseUrl: values['base-url']!, ...(key ? { key } : {}), ...(values.model?.length ? { models: values.model } : {}) }))
    const added = await rt.on(machine, (call) => call('settings.watch', {})).then((r) => providersIn(r.value).find((p) => p.id === id))
    return rt.print({ id, models: added?.custom?.models ?? [] }, () => console.log(`Added ${values.name} (${id}) on ${machine.label}, with ${added?.custom?.models.length ?? 0} models: ${added?.custom?.models.join(', ') ?? ''}`))
  }
  const provider = rest[0]
  if (!provider) throw new RpcError('usage', `${rt.app.id} providers ${sub} <provider>`)
  if (sub === 'sign-out') {
    await rt.on(machine, (call) => call('auth.signOut', { provider }))
    return rt.print({ ok: true }, () => console.log(`Signed out of ${provider} on ${machine.label}.`))
  }
  if (sub === 'remove') {
    await rt.on(machine, (call) => call('providers.remove', { provider }))
    return rt.print({ ok: true }, () => console.log(`Removed ${provider} from ${machine.label}.`))
  }
  if (sub !== 'key') throw new RpcError('usage', `Unknown: ${rt.app.id} providers ${sub}. Sign in with a browser from the app's Settings.`)
  const info = await rt.on(machine, (call) => call('settings.watch', {})).then((r) => providersIn(r.value).find((p) => p.id === provider))
  if (!info) throw new RpcError('not_found', `No provider ${provider} on ${machine.label}`, { hint: `See: ${rt.app.id} providers` })
  // A provider that asks for more than its key (Bedrock's way to sign in, Azure's resource) asks each thing as it goes.
  const key = info.keyFlow ? undefined : await readSecret(`API key for ${provider}: `)
  if (!info.keyFlow && !key) throw new RpcError('usage', 'No key given')
  if (info.keyFlow && !process.stdin.isTTY) throw new RpcError('usage', `${info.name} asks more than a key as it's signed in to: run this in a terminal, or sign in from the app's Settings → Models & Providers`)
  // Sign in on that machine and wait for it to say how it went.
  const { transport } = await rt.connect(machine)
  try {
    const outcome = new Promise<AuthEvent>((done) => transport.peer.on('auth.event', ({ flow, event }: { flow: string; event: AuthEvent }) => {
      if (event.type === 'done' || event.type === 'failed') done(event)
      else if (event.type === 'info') console.log(event.message + (event.links?.length ? ` ${event.links.map((l) => l.url).join(' ')}` : ''))
      else if (event.type === 'prompt') void answerPrompt(event.prompt).then((value) => transport.peer.call('auth.respond', { flow, prompt: event.id, value }))
        .catch((error: Error) => { console.error(error.message); void transport.peer.call('auth.cancel', { flow }) })
    }))
    await transport.peer.call('auth.signIn', { provider, type: 'api_key', ...(key ? { key } : {}) })
    // A flow that asks waits on the user; one given just a key answers at once.
    const event = info.keyFlow ? await outcome : await within(outcome, 30_000, () => new RpcError('timeout', `${machine.label} did not say how signing in went in 30s`))
    if (event.type === 'failed') throw new RpcError('auth_failed', event.message)
  } finally {
    transport.close()
  }
  return rt.print({ ok: true }, () => console.log(`Signed in to ${info.name} on ${machine.label}.`))
}

export async function modelsCommand(rt: CliRuntime, sub: string | undefined, rest: string[], machineName?: string) {
  const machine = await rt.resolveMachine(machineName)
  const catalog = await rt.on(machine, (call) => call('agent.models', {}))
  const favourites = catalog.favourites ?? []
  if (!sub) {
    const starred = new Set(favourites.map((f) => f.value))
    type Listed = { value: string; label: string; group: string; favourite: boolean; unavailable?: string }
    const listed: Listed[] = [
      ...favourites.map((f) => ({ ...f, favourite: true })),
      ...catalog.models.filter((m) => !starred.has(m.value)).map((m) => ({ value: m.value, label: m.label, group: m.group, favourite: false })),
    ]
    return rt.print(listed, () => table(listed.map((m) => [
      `${m.favourite ? '★' : ' '} ${m.value}`, m.label, m.unavailable ?? (m.value === catalog.default.model ? 'default' : ''),
    ])))
  }
  const model = rest[0]
  if ((sub !== 'favourite' && sub !== 'unfavourite') || !model) throw new RpcError('usage', `${rt.app.id} models favourite|unfavourite <provider/model>`)
  const values = favourites.map((f) => f.value)
  if (sub === 'favourite' && !values.includes(model) && !catalog.models.some((m) => m.value === model)) {
    throw new RpcError('not_found', `No model ${model} among ${machine.label}'s signed-in providers`, { hint: `See: ${rt.app.id} models` })
  }
  const next = sub === 'favourite' ? [...values.filter((v) => v !== model), model] : values.filter((v) => v !== model)
  await rt.on(machine, (call) => call('settings.set', { key: 'agent.favourites', value: next }))
  return rt.print({ favourites: next }, () => console.log(sub === 'favourite' ? `Starred ${model} on ${machine.label}.` : `Unstarred ${model} on ${machine.label}.`))
}
