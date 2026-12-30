// `superego profile …`, `superego extensions`, and `superego extension …`: managing profiles, profile sources, author
// types, remote UI allowlists, and creating/testing/reloading extensions.
import { existsSync, mkdirSync, realpathSync, writeFileSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { collectProfileUi, filesOf, hashProfileUi, UiAllowStore } from '@superegotools/client'
import { setUpProfileTypes, type ProfileTypes } from '@superegotools/client/author-types'
import {
  consentRefused, DEFAULT_PROFILE_SETTING, INSTALLED_UIS, offers, RpcError,
  type AppConfig, type ProfileDefault, type ProfileInfo, type ProfileRef, type ProfileSourceInfo, type Project,
} from '@superegotools/protocol'
import { authorTypes, newExtension, testExtension } from '../extensions.ts'
import { formatReport } from '../inspect.ts'
import { parsePositiveSeconds, table, type CliRuntime, type Machine } from '../runtime.ts'
import { KIND_SAYS, starterKind } from '../starter.ts'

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

/** A source as given here: a folder as a path from here made absolute (the daemon has no "here"); git ones and `~/…` as they are. */
const sourceHere = (source: string) => /^(git:|https?:\/\/|~(\/|$))/.test(source) || isAbsolute(source) ? source : resolve(source)

/** Whose a profile is, in a word: the project's, the app's, yours, or yours from a profile source. */
const whoseProfile = (p: ProfileRef, app: AppConfig) =>
  p.scope === 'project' ? 'project' : p.scope === 'app' ? `${app.name}'s` : p.source ? `yours, from ${p.source}` : 'yours'

/** What an agent that made or changed a project's profile tells the user: it runs once they allow it. */
const waitsForUser = (name: string, app: AppConfig) =>
  `${name} is a project's profile, so it runs only once the user allows it, as it is then: in the window (Settings → Agents & Profiles, or Allow where a thread asks), or with ${app.id} profile allow ${name} in their own terminal. ${app.id} profile allow ${name} from your shell asks them in this thread, for as long as the command runs, up to ten minutes: give it that long a timeout, or run it in the background if your tool stops commands sooner.`

/** What a default is, in words: the profile, and whose choice it is. */
const sayDefault = (d: Pick<ProfileDefault, 'profile' | 'from'>) =>
  `${d.profile ?? 'no profile'}${d.from === 'project' ? " (this project's default)" : d.from === 'user' ? ' (your default)' : ''}`

function formatSourceState(state: ProfileSourceInfo['state'], app: AppConfig): string {
  if (state === 'ready') return ''
  if (state === 'not-cloned') return `not cloned (${app.id} profile update)`
  if (state === 'missing') return 'missing'
  return 'no profiles/ folder'
}

type UpdateResult = { source: string; result: string; from?: string; to?: string; error?: string }

function formatUpdateResult(r: UpdateResult): string {
  if (r.result === 'updated') return `updated ${r.from}..${r.to}`
  if (r.result === 'local') return 'a folder: read in place'
  if (r.result === 'pinned') return 'pinned'
  if (r.result === 'failed') return `failed: ${r.error}`
  return r.result
}

/**
 * Types for profiles that are there already: each of this project's (and with `--user`, yours), or the one named. A
 * project's profile allowed as it was is allowed again: what changed is only the tsconfig.json written here.
 */
async function profileTypesCommand(rt: CliRuntime, name: string | undefined, values: { machine?: string; user?: boolean }, machine: Machine) {
  if (machine.remote) throw new RpcError('usage', `${rt.app.id} profile types sets up profiles here; on another machine, run it there`)
  const list = (await rt.runAction<ProfileInfo[]>(machine, 'profile.list', { cwd: process.cwd(), ...(values.user ? { user: true } : {}) }))
    .filter((p) => (values.user ? p.scope === 'user' : p.scope === 'project') && (!name || p.name === name))
  if (!list.length) {
    const where = values.user ? `yours (${join(rt.dataDir, 'profiles')}, or a profile source's)` : 'this project'
    throw new RpcError('not_found', name ? `No profile ${name} in ${where}` : `No profiles in ${where}. Make one: ${rt.app.id} profile new${values.user ? ' --user' : ''}`)
  }
  const typesDir = await authorTypes(rt.dataDir, rt.options.types)
  const done: (ProfileTypes & { name: string; dir: string })[] = []
  for (const profile of list) {
    const types = setUpProfileTypes(profile.dir, typesDir)
    if (profile.scope === 'project' && profile.allowed && !rt.agentThread() && types.written.some((file) => file.endsWith('tsconfig.json'))) {
      await rt.runAction(machine, 'profile.allow', { cwd: process.cwd(), name: profile.name })
    }
    done.push({ name: profile.name, dir: profile.dir, ...types })
  }
  return rt.print(done, () => {
    for (const profile of done) {
      console.log(`${profile.name} (${profile.dir}): ${profile.written.length ? `wrote ${profile.written.map((file) => file.slice(profile.dir.length + 1)).join(', ')}` : 'had its types already'}`)
      for (const note of profile.notes) console.log(`  ${note}`)
    }
    console.log(`Types: ${typesDir}`)
  })
}

/**
 * `profile default`: what new threads here start with, and whose choice it is; `<name>`, pick it for this project
 * (`--user`, as yours on the machine); `--none`, none for this project; `--reset`, unpick this project's (or yours).
 */
async function defaultProfileCommand(
  rt: CliRuntime,
  name: string | undefined,
  values: { user?: boolean; none?: boolean; reset?: boolean },
  machine: Machine,
  cwd: string | undefined,
) {
  if (name && (values.none || values.reset)) throw new RpcError('usage', `${rt.app.id} profile default <name> | --none | --reset`)
  if (values.user) {
    if (values.none) throw new RpcError('usage', `Yours is a profile, or none picked: ${rt.app.id} profile default --reset --user`)
    if (name || values.reset) await rt.on(machine, (call) => call('settings.set', { key: DEFAULT_PROFILE_SETTING, value: name ?? null }))
  } else if (name || values.none || values.reset) {
    if (!cwd) throw new RpcError('usage', `A project's default is set in it, on its machine; yours there: ${rt.app.id} profile default <name> --user -m <machine>`)
    const project = await rt.runAction<Project | null>(machine, 'project.get', { path: cwd })
    if (!project) throw new RpcError('not_found', `${cwd} isn't in a project, so it has no default profile of its own`, { hint: `Make it one first: ${rt.app.id} project add` })
    await rt.runAction(machine, 'profile.setDefault', { id: project.id, ...(name ? { profile: name } : {}), ...(values.none ? { noProfile: true } : {}) })
  }
  const now = await rt.runAction<ProfileDefault>(machine, 'profile.default', cwd ? { cwd } : {})
  return rt.print(now, () => {
    console.log(`New threads${cwd ? ' here' : ''} start with ${sayDefault(now)}`)
    if (now.picked !== undefined) console.log(`Without this project's pick: ${sayDefault(now.fallback)}. Unpick it: ${rt.app.id} profile default --reset`)
  })
}

/**
 * Let another machine's profile UI (or an installed extension's) run in this computer's window, or stop it: allowed
 * for a hash of exactly the sources fetched here now, as the app does (ui-allowed.json, shared with it). This computer's own run on its daemon's say.
 */
async function profileUiCommand(rt: CliRuntime, sub: 'allow-ui' | 'revoke-ui', machine: Machine, which: string | undefined) {
  if (sub === 'allow-ui') rt.userOnly(`Let a profile's or extension's UI from ${machine.label} run in this window`)
  if (!machine.remote) throw new RpcError('usage', `This computer's profiles run on its daemon's say: ${rt.app.id} profile allow. Name another machine: -m <machine>`)
  if (!which) throw new RpcError('usage', `${rt.app.id} profile ${sub} <name|dir> -m <machine>`)
  const store = new UiAllowStore(rt.dataDir)
  if (sub === 'revoke-ui') {
    const found = store.list().filter((a) => a.machine === machine.id && (a.profile.name === which || a.profile.dir === which))
    if (!found.length) throw new RpcError('not_found', `No UI of a profile or extension ${which} from ${machine.label} is allowed here`)
    for (const a of found) await store.revoke(machine.id, a.profile.dir)
    return rt.print({ revoked: found.map((a) => a.profile) }, () => console.log(`${found.map((a) => a.profile.name).join(', ')}'s UI from ${machine.label} no longer runs here`))
  }
  const allowed = await rt.on(machine, async (call) => {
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
  rt.print({ ...allowed.allowed, ...(allowed.problems.length ? { problems: allowed.problems } : {}) }, () => {
    console.log(`Allowed ${allowed.allowed.profile.name}'s UI from ${machine.label} (${files.length} file${files.length === 1 ? '' : 's'}, ${size} bytes) as it is now`)
    // What didn't come isn't allowed: a window runs the rest without it.
    for (const problem of allowed.problems) console.log(`  left out: ${problem}`)
  })
}

export async function profileCommand(
  rt: CliRuntime,
  sub: string | undefined,
  rest: string[],
  values: { machine?: string; user?: boolean; none?: boolean; reset?: boolean },
) {
  const machine = await rt.resolveMachine(values.machine)
  const cwd = machine.remote ? undefined : process.cwd()
  if (!sub) {
    const list = await rt.runAction<ProfileInfo[]>(machine, 'profile.list', cwd ? { cwd } : {})
    return rt.print(list, () => {
      if (!list.length) return console.log(`No profiles here. Make one: ${rt.app.id} profile new`)
      table(list.map((p) => [p.name, whoseProfile(p, rt.app), p.allowed ? '' : 'not allowed', p.dir]))
      for (const p of list) for (const problem of p.problems ?? []) console.log(`${p.name}: ${problem}`)
    })
  }
  if (sub === 'sources') {
    const sources = await rt.runAction<ProfileSourceInfo[]>(machine, 'profile.sources')
    return rt.print(sources, () => {
      if (!sources.length) return console.log(`No profile sources. Add one: ${rt.app.id} profile install git:<host>/<owner>/<repo>, or a folder`)
      for (const s of sources) {
        console.log([s.source, formatSourceState(s.state, rt.app), s.commit ?? '', s.dir].filter(Boolean).join('  '))
        for (const p of s.profiles) console.log(`  ${p.name}${p.shadowedBy ? `  shadowed by ${p.shadowedBy}` : ''}`)
      }
    })
  }
  if (sub === 'install' || sub === 'remove') {
    if (!rest[0]) throw new RpcError('usage', `${rt.app.id} profile ${sub} <git:host/owner/repo[@ref] | folder>`)
    const source = machine.remote ? rest[0] : sourceHere(rest[0])
    if (sub === 'remove') {
      const removed = await rt.runAction<{ source: string; dir: string; deleted: boolean }>(machine, 'profile.remove', { source })
      return rt.print(removed, () => console.log(`Removed ${removed.source}${removed.deleted ? `, and its clone (${removed.dir})` : ''}`))
    }
    const installed = await rt.runAction<{ source: ProfileSourceInfo; changed: boolean }>(machine, 'profile.install', { source })
    return rt.print(installed, () => {
      const { source: s } = installed
      console.log(`${installed.changed ? 'Installed' : 'Had'} ${s.source} (${s.dir})${s.profiles.length ? `: ${s.profiles.map((p) => p.name).join(', ')}` : ', with no profiles yet'}`)
      for (const p of s.profiles) if (p.shadowedBy) console.log(`  ${p.name} is shadowed by ${p.shadowedBy}, and isn't used`)
    })
  }
  if (sub === 'update') {
    const results = await rt.runAction<UpdateResult[]>(machine, 'profile.update', rest[0] ? { source: machine.remote ? rest[0] : sourceHere(rest[0]) } : {})
    if (results.some((r) => r.result === 'failed')) process.exitCode = 1
    return rt.print(results, () => {
      if (!results.length) return console.log('No profile sources to update')
      table(results.map((r) => [r.source, formatUpdateResult(r)]))
    })
  }
  if (sub === 'new') {
    if (machine.remote) throw new RpcError('usage', `${rt.app.id} profile new makes a profile here; on ${machine.label}, run it there`)
    const name = rest[0] ?? 'default'
    if (!/^[a-z0-9][a-z0-9-]*$/.test(name)) throw new RpcError('usage', 'A profile name is lowercase letters, digits and dashes')
    const dir = values.user ? join(rt.dataDir, 'profiles', name) : join(process.cwd(), '.superego', 'profiles', name)
    if (existsSync(join(dir, 'profile.ts'))) throw new RpcError('exists', `${join(dir, 'profile.ts')} is there already (types for it: ${rt.app.id} profile types ${name}${values.user ? ' --user' : ''})`)
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'profile.ts'), PROFILE_TEMPLATE(name))
    const types = setUpProfileTypes(dir, await authorTypes(rt.dataDir, rt.options.types))
    // You wrote it, so it may run; an agent's waits for the user's Allow.
    const allowed = !values.user && !rt.agentThread()
    if (allowed) await rt.runAction(machine, 'profile.allow', { cwd: process.cwd(), name })
    return rt.print({ name, dir, ...types }, () => {
      console.log(`Made ${join(dir, 'profile.ts')}, with types for an editor (tsconfig.json; node_modules links to ${join(rt.dataDir, 'types')})`)
      for (const note of types.notes) console.log(`  ${note}`)
      if (!values.user && !allowed) console.log(waitsForUser(name, rt.app))
    })
  }
  if (sub === 'types') return profileTypesCommand(rt, rest[0], values, machine)
  if (sub === 'default') return defaultProfileCommand(rt, rest[0], values, machine, cwd)
  if (sub === 'allow') {
    const target = { ...(cwd ? { cwd } : {}), ...(rest[0] ? { name: rest[0] } : {}) }
    const refused = 'Allow a project profile to run'
    if (machine.remote) rt.userOnly(refused)
    // An agent's: the user is asked in its thread, and this waits for their answer.
    const allowed = rt.agentThread()
      ? await rt.on(machine, (call, hello) => {
        if (!hello.methods?.includes('profile.requestAllow')) throw consentRefused(refused)
        return call('profile.requestAllow', target)
      })
      : await rt.runAction<ProfileInfo>(machine, 'profile.allow', target)
    return rt.print(allowed, () => console.log(`Allowed ${allowed.name} (${allowed.dir}) as it is now`))
  }
  if (sub === 'allow-ui' || sub === 'revoke-ui') return profileUiCommand(rt, sub, machine, rest[0])
  throw new RpcError('usage', `Unknown: ${rt.app.id} profile ${sub}`)
}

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

const scopeOf = (p: ProfileRef, app: AppConfig) => p.scope === 'project' ? "this project's" : whoseProfile(p, app)

/** Where `extension …` says which profile it acts on, and how to pick another. */
const sayProfile = (p: Chosen, app: AppConfig) => `Profile ${p.name} (${scopeOf(p, app)}, ${p.dir})${
  p.by === 'folder' ? ": the one you're in" : p.by === 'default' ? ": the folder's default" : ''}${p.by === 'name' ? '' : `. Another: -P <name>${p.scope === 'user' ? ' --user' : ''}`}`

/**
 * The profile `extension …` acts on: the one `-P` names (with `--user`, yours), else the one whose folder holds the
 * working directory, else the one a thread here starts with (profile.default: the project's before yours). `make`: one
 * to make an extension in, which may not be there yet (the project's default, else its profile named default, unless
 * named otherwise or you're in another).
 */
async function profileHere(rt: CliRuntime, values: { profile?: string; user?: boolean }, command: string, make = false): Promise<Chosen> {
  const chosen = await findProfileHere(rt, values, command, make)
  // The app's own ship with it: read-only, made yours by a profile of yours extending it.
  if (make && chosen.scope === 'app') {
    throw new RpcError('invalid', `${chosen.name} is ${rt.app.name}'s own profile, and read-only`, {
      hint: `Make it yours: ${rt.app.id} profile new ${chosen.name} --user, with extends: 'app:${chosen.name}' in its profile.ts (yours then takes its place).`,
    })
  }
  return chosen
}

type Step = () => Chosen | undefined | Promise<Chosen | undefined>

/**
 * `profileHere`'s choice, as steps tried in turn, the first that finds one deciding: yours (with `--user`, or the one
 * of yours you're in), then, without `--user`, the one named, else the one you're in, an unlisted one to test, the
 * folder's default. None: which there are, and how to pick one.
 */
async function findProfileHere(rt: CliRuntime, values: { profile?: string; user?: boolean }, command: string, make = false): Promise<Chosen> {
  const here = realPath(process.cwd())
  const local = await rt.resolveMachine(undefined)
  const inside = (dir: string) => { const at = relative(realPath(dir), here); return !at.startsWith('..') && !isAbsolute(at) }
  const innermost = <P extends ProfileRef>(list: P[]) => list.filter((p) => inside(p.dir)).sort((a, b) => b.dir.length - a.dir.length)[0]
  const profiles = (params: Record<string, unknown>) => rt.runAction<ProfileInfo[]>(local, 'profile.list', { cwd: process.cwd(), ...params })
  const chosen = (p: ProfileRef, by: Chosen['by']): Chosen => ({ scope: p.scope, name: p.name, dir: p.dir, ...(p.source ? { source: p.source } : {}), by })
  const newProject = (name: string, by: Chosen['by']): Chosen => ({ scope: 'project', name, dir: join(process.cwd(), '.superego', 'profiles', name), by })
  // The folder's default, asked only where it's needed: of a machine without picks (`default-profile`), the one named default.
  const defaults = () => rt.on(local, async (call, hello): Promise<Pick<ProfileDefault, 'yours' | 'profile'>> =>
    offers(hello, 'default-profile') ? await call('action.run', { id: 'profile.default', params: { cwd: process.cwd() }, exposure: 'cli' }) as ProfileDefault : { yours: 'default', profile: 'default' })
  // Yours, wherever they are (~/.superego/profiles, or a profile source's), those shadowed by another of their name too,
  // and the app's.
  const mine = await profiles({ user: true })
  // Every one here, asked once a step needs it.
  let listed: Promise<ProfileInfo[]> | undefined
  const list = () => listed ??= profiles({})

  // Yours: the one named (not the app's; else where a new one of yours goes), the one you're in (a project's of that
  // name or not), else your default. Only with `--user`, or in one of yours with none named; and only if it's there,
  // unless it's to be made.
  const yours: Step = async () => {
    const yoursHere = innermost(mine)
    if (!values.user && !(yoursHere && !values.profile)) return undefined
    const ofName = (name: string, by: Chosen['by']): Chosen => {
      const found = mine.find((p) => p.name === name && p.scope !== 'app')
      return found ? chosen(found, by) : { scope: 'user', name, dir: join(rt.dataDir, 'profiles', name), by }
    }
    const picked = values.profile ? ofName(values.profile, 'name') : yoursHere ? chosen(yoursHere, 'folder') : ofName((await defaults()).yours ?? 'default', 'default')
    return make || existsSync(join(picked.dir, 'profile.ts')) ? picked : undefined
  }
  // The one named: the project's, else (not to make one in) any; to make one in, the project's to be.
  const named: Step = async () => {
    const found = (await list()).find((p) => p.name === values.profile && p.scope === 'project') ?? (make ? undefined : (await list()).find((p) => p.name === values.profile))
    if (found) return chosen(found, 'name')
    if (make) return newProject(values.profile!, 'name')
  }
  // The innermost one you're in.
  const enclosing: Step = async () => { const found = innermost(await list()); return found && chosen(found, 'folder') }
  // Testing a profile's folder no source lists (a worktree of a profile source's checkout, a copy): the one you're in,
  // as its files are, yours. Its tests run on its own files; nothing else here would load it.
  const unlisted: Step = () => {
    const dir = command === 'test' ? profileFolderAbove(here) : undefined
    return dir ? { scope: 'user', name: basename(dir), dir, by: 'folder' } : undefined
  }
  // The folder's default (to make one in, the project's), else the project's default to be.
  const folderDefault: Step = async () => {
    const { profile: name } = await defaults()
    const found = name ? (await list()).find((p) => p.name === name && (!make || p.scope === 'project')) : undefined
    if (found) return chosen(found, 'default')
    if (make) return newProject('default', 'default')
  }

  const steps: Step[] = [yours, ...values.user ? [] : values.profile ? [named] : [enclosing, unlisted, folderDefault]]
  for (const step of steps) {
    const found = await step()
    if (found) return found
  }
  // Which, then? The ones there are, and how to pick one.
  const all = await list()
  const wanted = values.profile ?? 'default'
  const missing = values.user ? `You have no profile ${wanted} (in ${join(rt.dataDir, 'profiles')}, or a profile source)`
    : values.profile ? `No profile ${wanted} here or of yours` : `${here} isn't in a profile's folder, and has no default profile`
  if (!all.length) throw new RpcError('not_found', `There are no profiles here or of yours.`, { hint: `Make one: ${rt.app.id} extension new <name> --user` })
  const width = Math.max(...all.map((p) => p.name.length))
  const shown = all.map((p) => `  ${p.name.padEnd(width)}  ${p.scope === 'project' ? 'project' : p.scope === 'app' ? 'app    ' : 'yours  '}  ${p.dir}`).join('\n')
  throw new RpcError('not_found', `${missing}. The profiles here:\n${shown}`, {
    hint: `Pick one: ${rt.app.id} extension ${command} -P <name> (yours: -P <name> --user), or run it in the profile's folder.`,
  })
}

/**
 * The installed extension `at` is in (its folder, or a file in it), if it's one: a folder with a daemon.ts or ui.tsx
 * in a profile source's `extensions/`, or in `<data dir>/user-extensions/`. With its root, the folder holding it.
 */
function installedExtensionAt(rt: CliRuntime, at: string): { dir: string; root: string } | undefined {
  if (!existsSync(at)) return undefined
  for (let dir = realPath(at); dir !== dirname(dir); dir = dirname(dir)) {
    const root = dirname(dir)
    const isRoot = basename(root) === 'extensions' || realPath(root) === realPath(join(rt.dataDir, 'user-extensions'))
    if (isRoot && ['daemon.ts', 'daemon.js', 'ui.tsx', 'ui.ts', 'ui.jsx', 'ui.js'].some((file) => existsSync(join(dir, file)))) return { dir, root }
  }
  return undefined
}

/** `extensions`: what each extension on a machine is and does (inspect.ts), with `--thread`, what that thread goes without. */
export async function extensionsCommand(rt: CliRuntime, values: { machine?: string; thread?: string }) {
  const machine = await rt.resolveMachine(values.machine)
  const report = await rt.on(machine, (call) => call('extension.inspect', values.thread ? { thread: values.thread } : {}))
  return rt.print(report, () => console.log(formatReport(report, machine.label, rt.app.id)))
}

export async function extensionCommand(
  rt: CliRuntime,
  sub: string | undefined,
  rest: string[],
  values: { profile?: string; user?: boolean; ui?: boolean; tool?: boolean; badge?: boolean; machine?: string; timeout?: string },
) {
  if (sub === 'new') {
    const name = rest[0]
    if (!name) throw new RpcError('usage', `${rt.app.id} extension new <name> [--tool] [--ui] [--badge] [-P profile] [--user]`)
    const kind = starterKind(values)
    const profile = await profileHere(rt, values, 'new', true)
    const { dir } = profile
    const { written, madeProfile, missing, notes } = newExtension(dir, name, kind, await authorTypes(rt.dataDir, rt.options.types))
    // You wrote it, so it may run: a project's profile is allowed as it is now. An agent's waits for the user's Allow.
    const project = profile.scope === 'project'
    if (project && !rt.agentThread()) await rt.runAction(await rt.resolveMachine(undefined), 'profile.allow', { cwd: dir, name: profile.name })
    return rt.print({ dir, written, madeProfile, missing }, () => {
      console.log(`Made ${name} (${KIND_SAYS[kind]}) in ${dir}${madeProfile ? ', a new profile' : ''}:`)
      for (const file of written) console.log(`  ${file}`)
      if (missing.length) console.log(`Add to its profile.ts's defineProfile({ … }): ${missing.join(', ')}`)
      for (const note of notes) console.log(note)
      const pick = `${profile.by === 'name' || profile.name !== 'default' ? ` -P ${profile.name}` : ''}${project ? '' : ' --user'}`
      console.log(`\nNext: ${rt.app.id} extension test ${name}${pick}, then send one of the profile's threads a message.`)
      if (project && rt.agentThread()) console.log(waitsForUser(profile.name, rt.app))
      else if (project) console.log(`After you edit it: ${rt.app.id} profile allow ${profile.name} (a project's profile runs as it was allowed).`)
    })
  }
  if (sub === 'test') {
    if ((await rt.resolveMachine(values.machine)).remote) throw new RpcError('usage', `${rt.app.id} extension test runs here; on another machine, run it there`)
    const timeout = parsePositiveSeconds(values.timeout)
    // An installed extension's (its folder, a test file in it, or run in it): its tests, typed by its root's tsconfig.
    const installed = !values.profile && !values.user ? installedExtensionAt(rt, rest[0] ? resolve(rest[0]) : process.cwd()) : undefined
    if (installed) {
      console.log(`Extension ${basename(installed.dir)} (installed, ${installed.dir})`)
      process.exitCode = await testExtension(installed.root, rest[0] ? resolve(rest[0]) : installed.dir, await authorTypes(rt.dataDir, rt.options.types), { built: rt.options.authorTest, ...(timeout ? { timeout } : {}) })
      return
    }
    const profile = await profileHere(rt, values, 'test')
    // An extension (its folder) or a test file: in the profile, or from here.
    const target = rest[0] ? [resolve(rest[0]), join(profile.dir, rest[0])].find((at) => existsSync(at) && !relative(realPath(profile.dir), realPath(at)).startsWith('..')) : undefined
    if (rest[0] && !target) throw new RpcError('not_found', `No extension or test file ${rest[0]} in ${profile.name} (${profile.dir})`)
    console.log(sayProfile(profile, rt.app))
    process.exitCode = await testExtension(profile.dir, target, await authorTypes(rt.dataDir, rt.options.types), { built: rt.options.authorTest, ...(timeout ? { timeout } : {}) })
    return
  }
  if (sub === 'reload') {
    const machine = await rt.resolveMachine(values.machine)
    // Here: the profile as `test` picks it, by its own folder. Elsewhere: by name, as a thread in its default folder would.
    const profile = machine.remote ? undefined : await profileHere(rt, values, 'reload')
    const params = profile ? { cwd: profile.dir, name: profile.name } : values.profile ? { name: values.profile } : {}
    const ref = await rt.runAction<ProfileRef & { problems?: string[] }>(machine, 'profile.reload', params)
    return rt.print(ref, () => {
      if (profile) console.log(sayProfile(profile, rt.app))
      console.log(`Daemon loaded ${ref.name} (${ref.dir})${ref.problems?.length ? ' with problems' : ''}. Check the open pane for UI errors.`)
      for (const problem of ref.problems ?? []) console.log(`  problem: ${problem}`)
    })
  }
  throw new RpcError('usage', sub ? `Unknown: ${rt.app.id} extension ${sub}` : `${rt.app.id} extension new|test|reload; the extensions there are: ${rt.app.id} extensions`)
}
