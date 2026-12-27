// Profiles: what an agent is, as files. A profile is a folder with a `profile.ts`, in the user's `~/.superego/profiles/<name>`
// or in a project's own `.superego/profiles/<name>`, so a repo can carry the harness it needs (a customer-service agent in the
// support repo, say). A thread takes its profile when it starts and keeps it: where it moved (relocated), if it moves.
//
//   import { defineProfile } from 'superego'
//   export default defineProfile({
//     description: 'Answers customer mail',
//     model: 'anthropic/claude-sonnet-4-5',
//     prompt: 'You answer customer email for Acme. Be brief.',
//     extensions: ['./extensions/orders.ts'],    // agent parts: tools, prompt sections, hooks
//     without: ['agent-ui'],                      // built-ins this profile does without
//     mcpServers: ['linear'],                     // an extension's own key: the MCP servers its threads use
//   })
//
// Besides its own keys, a profile carries extensions' (`mcpServers`, the mcp-servers extension's), each checked and
// merged over `extends` by the extension that registered it (`superego.profileKey`); the core only carries them.
//
// The user's own profiles are `~/.superego/profiles/<name>`, then those of each profile source in the order installed
// (profile-sources.ts: a git repo or a folder, its `profiles/<name>`): of two of one name, the first is used, and the
// other told of as shadowed. Each is a user root (`UserRoot`), and wherever a user's profile is looked for, it's across them.
//
// After the user's roots comes the app's own (`app` scope): profiles that ship with it, laid out as a profile source's
// (the repo's `profiles/`, copied into the build). They're trusted as the bundled extensions are, read-only, and one of
// the user's of the same name hides the app's quietly: that's how the user makes one their own (and it may
// `extends: 'app:<name>'`). An app update moves its folder: a thread's app profile is found again by name (relocated).
//
// A project's profile replaces the user's of the same name, unless it `extends: 'user:<name>'` (or `'app:<name>'`). A
// project's profile is code from that repo, so it runs only once allowed (`superego profile allow`), and again after any
// of its files change.
import { createHash } from 'node:crypto'
import { homedir } from 'node:os'
import { existsSync, readFileSync, readdirSync, realpathSync, statSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { basename, dirname, join, relative, resolve } from 'node:path'
import * as nodeModule from 'node:module'
import { fileURLToPath, pathToFileURL } from 'node:url'
import type { Extension } from '@earendil-works/pi-durable'
import { OFFERED_TOOLS, PROMPT_SECTIONS } from './agent-tools.ts'
import type { DaemonExtension } from './extension.ts'
import { NATIVE_AGENT, RpcError, type Json, type ProfileUiEntry } from '@superegotools/protocol'
import { CODE, Uncompilable, importsIn, digestOf, graphNow, graphOf, moduleAt, prepareJsx, profileImport, readingJsx, uiEntryProblem, versionedUrl, within } from './module-graph.ts'
import { projectFolders, trusted } from './project-files.ts'
import { writeAtomic } from './write-atomic.ts'

/**
 * A profile, as its profile.ts default-exports it (`defineProfile`): its agent's model, prompt and extensions, its UI.
 * The core's keys only: closed, so a typo or a key that's gone fails the type check. Bundled extensions' own keys
 * (`superego.profileKey`) are added where they're known, by the SDK's `defineProfile` ('superego').
 */
export type ProfileSpec = {
  /** What it's for, in a line: shown where it's picked. */
  description?: string
  /** `provider/model` for its threads, unless a thread picks its own. */
  model?: string
  /** Thinking level for its threads (`low`, `high`, …), unless a thread picks its own. */
  thinking?: string
  /**
   * The kind(s) of agent its threads may run on: a single runtime (`'superego'`, `'claude-agent'`, `'antigravity-agent'`, …)
   * or a list of compatible runtimes (`['superego', 'claude-agent', 'antigravity-agent']`). Unset, Superego's own.
   */
  agent?: string | string[]
  /** Instructions for the agent, after the extensions' prompt sections. */
  prompt?: string
  /**
   * Extensions, as paths from the profile's folder. A module's default export is an agent part (defineExtension:
   * tools, prompt sections, hooks) or a daemon half (defineDaemonExtension: actions, live values, agent parts
   * of its own), set up when the profile loads and torn down when its files change.
   */
  extensions?: string[]
  /**
   * UI halves, as paths from the profile's folder: modules whose default export is defineUiExtension({ … }), drawn
   * for this profile's threads. They import from 'superego/ui' (hooks, components, `h` for elements) and 'react'.
   */
  ui?: string[]
  /**
   * Pane kinds this profile's UI adds, and what each shows: told to the agent, so it can open them (pane_open). The UI
   * registers them with superego.pane(kind, …).
   */
  panes?: Record<string, string>
  /**
   * What its threads ask extensions for, by name, unless a thread is started otherwise: as `thread.start`'s `options`,
   * read by their `starting` hooks (`{ worktrees: true }`: a git worktree of its own).
   */
  options?: Record<string, Json>
  /**
   * Built-in extensions this profile does without: 'coding-tools', 'agent-ui', … With `extends`, its own list replaces
   * the other's (as `model` does): `without: []` brings back what the one it extends left out.
   */
  without?: string[]
  /**
   * Extensions loaded on request that its threads have from their first turn, by name ('processes', 'vault'): their
   * tools and instructions there without the agent loading them. With `extends`, its own list replaces the other's.
   */
  load?: string[]
  /**
   * Start from another profile and add to it: 'user:<name>' (one of yours), or 'app:<name>' (one that ships with the
   * app). Its extensions, prompt and UI come along.
   */
  extends?: string
}

/**
 * A profile as loaded: the core's keys, and extensions' own (`mcpServers: ['linear']`, the mcp-servers extension's),
 * read by key. Those are checked when the profile loads and merged over `extends` by the extension that registered them
 * (`superego.profileKey`); a key no extension here registered is the profile's problem (`LoadedProfile.problems`),
 * carried as it is, its `extends` the profile's own replacing the other's.
 */
export type LoadedSpec = ProfileSpec & { [key: string]: Json | undefined }

/** The profile keys that are the core's own: an extension can't register them (`profileKey`). */
export const CORE_KEYS = new Set(['description', 'model', 'thinking', 'agent', 'prompt', 'extensions', 'ui', 'panes', 'options', 'without', 'load', 'extends'])

/**
 * A key of an extension's own in profiles (`superego.profileKey`): how a profile's value of it is checked, merged over
 * `extends`, and told (`ProfileInfo.brings`).
 */
export type ProfileKey = {
  /** Why a profile's value won't do, in a line ("mcpServers: …"), if it won't: the profile then doesn't load. */
  check?(value: Json): string | undefined
  /** With `extends`: the two together, the base's (the user's) and the profile's own. Unset, its own replaces the base's. */
  merge?(base: Json, own: Json): Json
  /** What a profile's value brings, by name each (its servers), for where a profile is told about (its card). */
  brings?(value: Json): string[]
  /** What `brings` names, in a few words ("MCP servers"); default, the key. */
  title?: string
}

/** The profile keys registered now, by key, and whose each is. */
export type ProfileKeys = Map<string, ProfileKey & { owner: string }>

/** Identity for type inference: `export default defineProfile({ … })`. */
export const defineProfile = (spec: ProfileSpec) => spec

/**
 * A profile: the user's (`~/.superego/profiles/<name>`, or a profile source's `profiles/<name>`), a project's
 * (`.superego/profiles/<name>`) or the app's own, its folder, and for one of a source's, the source.
 */
export type ProfileRef = { scope: 'user' | 'project' | 'app'; name: string; dir: string; source?: string }

/**
 * A folder of profiles beyond a project's: the user's own, `~/.superego/profiles` (no `source`) or a profile source's
 * `profiles` folder, and last the app's (`app`). Looked in in order: the first holding a name has the profile of that name.
 */
export type UserRoot = { dir: string; source?: string; app?: true }

/** Whose a profile is, as a thread's transcript says it: yours, the project's, or the app's (`app`: its name). */
export const whoseProfile = (ref: Pick<ProfileRef, 'scope'>, app: string) => ref.scope === 'project' ? "the project's" : ref.scope === 'app' ? `${app}'s` : 'yours'

/**
 * A daemon half a profile names, and which: `key` is its file at the version loaded (the module's URL, versioned
 * by it and every local file it imports: see module-graph.ts), so a profile and those extending it share one set-up of
 * it. `prefix` names its agent parts: `<prefix>/<part>`, the profile whose folder holds the file (`<scope>:<name>`).
 */
export type ProfileDaemonExtension = { extension: DaemonExtension; key: string; file: string; prefix: string }

export type LoadedProfile = ProfileRef & {
  spec: LoadedSpec
  /** What's wrong with it that doesn't stop it loading (a key nothing here reads), for where it's told of (`ProfileInfo.problems`). */
  problems: string[]
  /** Its agent parts, installed under names of their own: `<scope>:<name>/<extension>`. */
  extensions: Extension[]
  /** Its daemon halves, for the daemon to set up (or share with another profile that has them set up already). */
  daemon: ProfileDaemonExtension[]
  /** Its UI's entry modules, each in its own profile's folder: those of the profiles it extends first, then its own. */
  ui: ProfileUiEntry[]
  failedUi: (ProfileUiEntry & { error: string })[]
  /** What its files hash to: a change means reloading it, and (for a project's) allowing it again. */
  hash: string
  /** What it's made of: its own folder, and those of what it extends. A change in any means loading it again. */
  versions: Record<string, string>
  /** The profile whose `without` it has (`<scope>:<name>`): its own, or the nearest it extends that says one. */
  withoutFrom?: string
}

export { NATIVE_AGENT }

const BAD_AGENT = 'agent must be a non-empty agent name or a non-empty list of them'

/**
 * Parse and validate `ProfileSpec.agent` into a deduplicated non-empty list of allowed runtime names.
 * Unset defaults to `[NATIVE_AGENT]`.
 */
export function parseProfileAgents(raw: unknown): readonly string[] {
  if (raw === undefined) return [NATIVE_AGENT]
  const list = typeof raw === 'string' ? [raw] : Array.isArray(raw) ? raw : undefined
  if (!list?.length) throw new RpcError('invalid', BAD_AGENT)
  const out: string[] = []
  for (const item of list) {
    if (typeof item !== 'string' || !item.trim()) throw new RpcError('invalid', BAD_AGENT)
    const trimmed = item.trim()
    if (!out.includes(trimmed)) out.push(trimmed)
  }
  return out
}

/** The allowed runtime names of a loaded profile spec (`['superego']` when `agent` is unset). */
export const profileAgents = (spec: Pick<LoadedSpec, 'agent'> | undefined): readonly string[] =>
  parseProfileAgents(spec?.agent)

/** The single pinned external agent kind of a profile spec, or `undefined` if native-only or multi-runtime. */
export function pinnedProfileAgent(spec: Pick<LoadedSpec, 'agent'> | undefined): string | undefined {
  const agents = profileAgents(spec)
  return agents.length === 1 && agents[0] !== NATIVE_AGENT ? agents[0] : undefined
}

/** Whether `loaded` allows multiple runtimes and does not pin a specific `model`. */
export function isFlexibleProfile(loaded: Pick<LoadedProfile, 'spec'> | undefined): boolean {
  return Boolean(loaded && !loaded.spec.model && profileAgents(loaded.spec).length > 1)
}

const modelKindOf = (model: string, kindModel: (m: string) => boolean): string | undefined =>
  kindModel(model) ? model.slice(0, model.indexOf('/')) : undefined

/**
 * Effective runtime metadata for `ProfileInfo`: `agent` (single pinned external kind), `agents` (allowed runtime names),
 * and `flexibleRole` (true when multiple runtimes are allowed without pinning a `model`).
 */
export function profileRuntimeInfo(
  spec: Pick<LoadedSpec, 'agent' | 'model'>,
  kindModel: (model: string) => boolean,
): { agent?: string; agents: string[]; flexibleRole?: true } {
  const allowed = profileAgents(spec)
  if (spec.model) {
    const kind = modelKindOf(spec.model, kindModel)
    const runtime = kind ?? NATIVE_AGENT
    if (allowed.includes(runtime)) return { ...(kind ? { agent: kind } : {}), agents: [runtime] }
  }
  const agent = pinnedProfileAgent(spec)
  return {
    ...(agent ? { agent } : {}),
    agents: [...allowed],
    ...(allowed.length > 1 && !spec.model ? { flexibleRole: true as const } : {}),
  }
}

/**
 * The external agent kind a profile's pinned `model` runs on (`undefined` for native Superego or when unset),
 * plus a conflict message if that runtime is not permitted by `spec.agent`.
 */
export function checkProfileModel(
  spec: Pick<LoadedSpec, 'agent' | 'model'> | undefined,
  kindModel: (model: string) => boolean,
  kindTitle: (kind: string | undefined) => string,
): { kind: string | undefined; allowed: readonly string[]; conflict?: string } {
  const allowed = profileAgents(spec)
  if (!spec?.model) return { kind: undefined, allowed }
  const kind = modelKindOf(spec.model, kindModel)
  const runtime = kind ?? NATIVE_AGENT
  if (allowed.includes(runtime)) return { kind, allowed }
  return {
    kind,
    allowed,
    conflict: `${spec.model} runs on ${kindTitle(kind)}, which isn't allowed by this profile's agent (${allowed.join(', ')})`,
  }
}

const PORTABLE_SECTIONS: ReadonlySet<string> = new Set(PROMPT_SECTIONS)

function piOnlyProblems(extensions: readonly Extension[], agents: readonly string[]): string[] {
  const external = agents.filter((a) => a !== NATIVE_AGENT)
  if (!external.length || !extensions.length) return []
  const problems: string[] = []
  for (const ext of extensions) {
    const parts: string[] = []
    const unoffered = (ext.tools ?? []).map((t) => t.name).filter((name) => !OFFERED_TOOLS.has(name))
    if (unoffered.length) parts.push(`tools: ${unoffered.join(', ')}`)
    const sections = (ext.sections ?? []).map((s) => s.key).filter((key) => !PORTABLE_SECTIONS.has(key))
    if (sections.length) parts.push(`sections: ${sections.join(', ')}`)
    if (ext.hooks?.length) parts.push(`${ext.hooks.length} hook${ext.hooks.length === 1 ? '' : 's'}`)
    if (ext.wraps?.length) parts.push(`${ext.wraps.length} wrapper${ext.wraps.length === 1 ? '' : 's'}`)
    if (!parts.length) continue
    const label = ext.name.split('/').at(-1) ?? ext.name
    problems.push(`agent: ${label} has Pi-only parts (${parts.join('; ')}) that don't run on ${external.join(', ')}`)
  }
  return problems
}

/**
 * What a loaded profile brings, as profile.list tells it: its extensions by name, and what extensions' keys bring, by
 * their titles (`{ 'MCP servers': ['linear'] }`), and the kind of agent its threads run on.
 */
export function broughtBy(profile: LoadedProfile, keys: ProfileKeys): { extensions?: string[]; brings?: Record<string, string[]>; problems?: string[]; agent?: string } {
  const extensions = [...new Set([...profile.daemon.map((d) => d.extension.name), ...profile.extensions.map((e) => e.name.split('/').at(-1)!)])]
  const brings: Record<string, string[]> = {}
  for (const [key, spec] of keys) {
    const value = profile.spec[key]
    if (value === undefined || !spec.brings) continue
    let items: string[]
    try { items = spec.brings(value) } catch (error) { console.error(`Profile key ${key} (${spec.owner}): brings failed:`, error); continue }
    if (items.length) brings[spec.title ?? key] = items
  }
  const agent = pinnedProfileAgent(profile.spec)
  return {
    ...(extensions.length ? { extensions } : {}), ...(Object.keys(brings).length ? { brings } : {}), ...(profile.problems.length ? { problems: profile.problems } : {}),
    ...(agent ? { agent } : {}),
  }
}

/**
 * The name that's a default by convention, at each level of `defaultProfile`: a project's own profile of this name is
 * its default, and yours is yours, until one is picked.
 */
export const DEFAULT_PROFILE = 'default'

/** A path as it really is: symlinks followed, where it exists. */
const real = (path: string) => { try { return realpathSync(path) } catch { return resolve(path) } }

/** Whether `a` and `b` are the same folder, however they're spelled. */
const same = (a: string, b: string) => real(a) === real(b)

/**
 * The folder holding a project's profiles: the nearest `.superego/profiles` from `cwd` up to the project's top, that
 * isn't the user's own, and that no one else could have put there (project-files.ts). From `~` (or a repository whose
 * top is `~`), that walk finds `~/.superego/profiles`: the user's, never a project's, even for a daemon keeping its
 * data elsewhere (`SUPEREGO_HOME`), as is each of the user's roots wherever it is.
 */
export function projectProfiles(cwd: string, roots: UserRoot[]): string | undefined {
  for (const dir of projectFolders(cwd)) {
    const candidate = join(dir, '.superego', 'profiles')
    const users = roots.some((root) => same(candidate, root.dir)) || same(dir, homedir())
    if (!users && trusted(join(dir, '.superego')) && trusted(candidate) && statSync(candidate).isDirectory()) return candidate
  }
  return undefined
}

const names = (root: string | undefined) => !root || !existsSync(root) ? [] :
  readdirSync(root).filter((name) => existsSync(join(root, name, 'profile.ts'))).sort()

/** Every profile in each of the user's roots and the app's, in order: those shadowed by an earlier one of their name too. */
export function allUserProfiles(roots: UserRoot[]): ProfileRef[] {
  return roots.flatMap((root) => names(root.dir).map((name): ProfileRef => ({
    scope: root.app ? 'app' : 'user', name, dir: join(root.dir, name), ...(root.source ? { source: root.source } : {}),
  })))
}

/** The user's profiles and the app's, by name: of two of one name, the first root's (the user's before the app's). */
export function userProfiles(roots: UserRoot[]): ProfileRef[] {
  const seen = new Set<string>()
  return allUserProfiles(roots).filter((p) => !seen.has(p.name) && seen.add(p.name))
}

/** The user's own profile `name` (not the app's), in the first root that has one. */
export const userProfile = (roots: UserRoot[], name: string) => userProfiles(roots.filter((r) => !r.app)).find((p) => p.name === name)

/** The app's own profile `name`, whether or not one of the user's hides it. */
export const appProfile = (roots: UserRoot[], name: string) => userProfiles(roots.filter((r) => r.app)).find((p) => p.name === name)

/**
 * What's wrong with how the user's profiles are found, by the folder of the one it's about: one shadowing another of
 * its name from a later root (a profile source installed after), and that one, which isn't used. Not the app's: one of
 * the user's hiding it is how they make it their own.
 */
export function shadowing(roots: UserRoot[]): Map<string, string[]> {
  const first = new Map<string, ProfileRef>()
  const problems = new Map<string, string[]>()
  const add = (dir: string, problem: string) => problems.set(dir, [...problems.get(dir) ?? [], problem])
  for (const ref of allUserProfiles(roots)) {
    const winner = first.get(ref.name)
    if (!winner) { first.set(ref.name, ref); continue }
    if (ref.scope === 'app') continue
    add(winner.dir, `Shadows the ${ref.name} profile of ${ref.source ?? '~/.superego/profiles'} (${ref.dir}), which isn't used`)
    add(ref.dir, `Shadowed by ${winner.dir}, of ${winner.source ?? '~/.superego/profiles'}: not used`)
  }
  return problems
}

/** Every profile a thread in `cwd` could start with: the project's, then the user's it doesn't replace. */
export function listProfiles(cwd: string, roots: UserRoot[]): ProfileRef[] {
  const project = projectProfiles(cwd, roots)
  const own = names(project).map((name): ProfileRef => ({ scope: 'project', name, dir: join(project!, name) }))
  const user = userProfiles(roots).filter((p) => !own.some((o) => o.name === p.name))
  return [...own, ...user]
}

/** The profile named `name` for a thread in `cwd`: the project's before the user's. */
export function findProfile(cwd: string, roots: UserRoot[], name: string): ProfileRef {
  const found = listProfiles(cwd, roots).find((p) => p.name === name)
  if (!found) throw new RpcError('not_found', `No profile ${name} for ${cwd}`, { hint: `Make one: superego profile new ${name}` })
  return found
}

/**
 * What a new thread starts with where it names no profile, and whose choice that is. In order: the project's default
 * (its `profile` setting, `project`: a name, or null for none; else the repository's own profile named `default`), then the user's (`user`: picked in Settings, else their profile named `default`, unless `kind`, the default
 * model being another kind of agent's, which brings its own), else none: Superego's own agent on the machine's default
 * model.
 */
export type DefaultProfile = { name?: string; from: 'project' | 'user' | 'none' }
export function defaultProfile(cwd: string, roots: UserRoot[], picked: { project?: string | null; user?: string | null; kind?: boolean }): DefaultProfile {
  if (picked.project !== undefined) return picked.project === null ? { from: 'project' } : { name: picked.project, from: 'project' }
  const named = listProfiles(cwd, roots).find((p) => p.name === DEFAULT_PROFILE)
  if (named?.scope === 'project') return { name: named.name, from: 'project' }
  if (picked.user) return { name: picked.user, from: 'user' }
  return named && !picked.kind ? { name: named.name, from: 'user' } : { from: 'none' }
}

/** A default's profile for a thread in `cwd`; one that's gone is refused, saying whose default it is and how to pick another. */
export function findDefault(cwd: string, roots: UserRoot[], picked: DefaultProfile): ProfileRef | undefined {
  if (!picked.name) return undefined
  const found = listProfiles(cwd, roots).find((p) => p.name === picked.name)
  if (found) return found
  throw new RpcError('not_found', `${picked.from === 'project' ? "This project's" : 'Your'} default profile, ${picked.name}, isn't here`, {
    hint: picked.from === 'project' ? 'Pick another with superego profile default <name>, or another for this thread.' : 'Pick another in Settings → Agents & Profiles, or another for this thread.',
  })
}

/**
 * A profile as it is now: the app's own by its name, in the app's folder of this build (an update moves it, and the
 * old one is swept away; one the update took away stays as it was). Any other as it is.
 */
export function currentRef(ref: ProfileRef, roots: UserRoot[]): ProfileRef {
  if (ref.scope !== 'app') return ref
  const root = roots.find((r) => r.app)
  const dir = root ? join(root.dir, ref.name) : undefined
  return dir && dir !== ref.dir && existsSync(join(dir, 'profile.ts')) ? { ...ref, dir } : ref
}

/** Whether a profile's folder is still there to load: its `profile.ts`. */
export const profileThere = (ref: ProfileRef) => existsSync(join(ref.dir, 'profile.ts'))

/**
 * Where a thread's profile is now that its folder is gone (moved to the user's profiles, say): the profile of that name
 * a thread in the first of `cwds` that has one would start with now (the project's before the user's). The app's own is
 * found again as the app's, by name (an app update moves its folder), though one of the user's hides it. None: undefined.
 */
export function relocated(ref: ProfileRef, cwds: string[], roots: UserRoot[]): ProfileRef | undefined {
  const app = ref.scope === 'app' ? appProfile(roots, ref.name) : undefined
  if (app && !same(app.dir, ref.dir)) return app
  for (const cwd of new Set(cwds)) {
    const found = listProfiles(cwd, roots).find((p) => p.name === ref.name && !same(p.dir, ref.dir))
    if (found) return found
  }
  return undefined
}

/**
 * A hash of what a profile runs, what allowing it vouches for: every file in its folder (not node_modules, nor
 * dotfiles: what its code reads as it runs, say), and every file its code can run (module-graph.ts): each module in its
 * folder, hidden ones too, and every local file they import, wherever, dotfiles included. Symlinks are followed. A
 * module that doesn't compile is in it by its bytes: nothing runs it, nor what it would import (its loader says why).
 * Packages and aliases aren't in it: its modules can't import them (module-graph.ts's profileImport). Throws for a module whose
 * imports can't be told.
 */
export async function hashProfile(dir: string): Promise<string> {
  return readingJsx(() => snapshot(dir).hash)
}

// Take the manifest and its hash together, without yielding between the walk and import resolution.
// Development needs an unambiguous mapping from a write path to one manifest entry.
type PendingEdit = { file: string; imports: string[]; files: Map<string, string>; message: string }
function snapshot(dir: string, strict = false, prior?: PendingEdit) {
  const root = realpathSync(dir)
  const files = new Map<string, string>()
  const uncertain = (path: string) => new RpcError('profile_not_allowed', `Can't verify ${path} for profile development`)
  if (strict && root !== join(realpathSync(resolve(dir, '../../..')), '.superego', 'profiles', basename(dir))) throw uncertain(dir)
  const hash = createHash('sha256')
  const add = (name: string, file: string) => {
    const digest = digestOf(file)
    if (strict) {
      if (files.has(file) || statSync(file).nlink !== 1 || createHash('sha256').update(readFileSync(file)).digest('hex') !== digest) throw uncertain(file)
    }
    files.set(file, digest)
    hash.update(name).update('\0').update(digest).update('\0')
  }
  const code: string[] = []
  const walk = (at: string, hidden: boolean, folders: Set<string>) => {
    for (const entry of readdirSync(at).sort((a, b) => a.localeCompare(b))) {
      if (entry === 'node_modules' || entry === '.git') continue
      const path = join(at, entry)
      const file = real(path)
      if (strict && file !== join(root, relative(dir, path))) throw uncertain(path)
      let stat
      try { stat = statSync(file) } catch { if (strict) throw uncertain(path); continue }
      if (strict && !stat.isDirectory() && !stat.isFile()) throw uncertain(path)
      const dot = hidden || entry.startsWith('.')
      // A symlinked folder is walked as its own, once along the way (a link to a folder above it isn't a loop).
      if (stat.isDirectory()) { if (!folders.has(file)) walk(path, dot, new Set([...folders, file])) }
      else if (stat.isFile()) {
        if (CODE.test(entry)) code.push(file)
        if (!dot) add(relative(dir, path), file)
      }
    }
  }
  walk(dir, false, new Set([root]))
  // What its code imports and the walk left out: a hidden file, or one outside its folder (a helper shared between profiles).
  for (const file of graphNow(code, !strict, prior)) if (!files.has(file)) add(within(root, file) ? relative(root, file) : file, file)
  if (strict) for (const [file, digest] of files) {
    if (digestOf(file) !== digest) throw uncertain(file)
  }
  return { hash: hash.digest('hex').slice(0, 16), root, files }
}

function sameFiles(actual: ReturnType<typeof snapshot>, root: string, expected: Map<string, string>) {
  return actual.root === root && actual.files.size === expected.size &&
    [...expected].every(([key, value]) => actual.files.get(key) === value)
}

/** Which project profiles may run here: the hash each was allowed at (hashProfile). Kept in the daemon's data dir. */
type Allowed = Record<string, { hash: string }>
/** A development session's state: ready for loads/writes, saving a verified write, or holding a broken JSX edit awaiting repair. */
type DevelopmentPhase =
  | { kind: 'ready' }
  | { kind: 'writing'; token: object }
  | { kind: 'pending'; edit: PendingEdit }

export class Allowances {
  #path: string
  #allowed: Promise<Allowed> | undefined
  #saving: Promise<unknown> = Promise.resolve()
  #session: undefined | { ref: ProfileRef; baseline: ReturnType<typeof snapshot>; expiresAt: number; timer: NodeJS.Timeout; phase: DevelopmentPhase }
  onDevelopmentChange?: (dir: string) => void

  get development() {
    const session = this.#session
    if (!session) return null
    if (Date.now() >= session.expiresAt) { this.stopDevelopment(); return null }
    const { ref, expiresAt, baseline } = session
    return { dir: ref.dir, name: ref.name, hash: baseline.hash, expiresAt }
  }

  async startDevelopment(ref: ProfileRef, expected: string) {
    const all = await this.#load()
    if (ref.scope !== 'project' || all[ref.dir]?.hash !== expected) throw new RpcError('profile_not_allowed', 'Allow this project profile first')
    await prepareJsx()
    const baseline = snapshot(ref.dir, true)
    if (baseline.hash !== expected || all[ref.dir]?.hash !== expected) throw new RpcError('profile_not_allowed', 'The profile changed. Allow it again first.')
    if (this.development) throw new RpcError('busy', 'Stop the current profile development session first')
    const duration = 60 * 60_000
    const timer = setTimeout(() => this.stopDevelopment(), duration).unref()
    this.#session = { ref, baseline, expiresAt: Date.now() + duration, timer, phase: { kind: 'ready' } }
    this.onDevelopmentChange?.(ref.dir)
    return this.development
  }

  stopDevelopment() {
    const session = this.#session
    if (!session) return
    clearTimeout(session.timer)
    this.#session = undefined
    this.onDevelopmentChange?.(session.ref.dir)
  }

  /** Object identity distinguishes even a restart or a save back to the same bytes. */
  revision(dir: string): object | undefined {
    if (this.development?.dir !== dir) return undefined
    const { phase, baseline } = this.#session!
    if (phase.kind === 'writing') return phase.token
    if (phase.kind === 'pending') return phase.edit
    return baseline
  }

  /** Neither state grants permission. While JSX is broken, re-resolve the last good imports
   * solely to check the entire prior manifest. Never use that synthetic graph to run code. */
  blocked(dir: string) {
    const active = this.development
    if (active?.dir !== dir) return
    const { phase, baseline } = this.#session!
    if (phase.kind === 'writing') return { hash: active.hash, message: `Saving profile ${active.name}` }
    if (phase.kind !== 'pending') return
    try {
      if (sameFiles(snapshot(dir, true, phase.edit), baseline.root, phase.edit.files)) return { hash: active.hash, message: phase.edit.message }
    } catch (error) { console.error(`Checking profile ${active.name}:`, error) }
    this.stopDevelopment()
  }

  /** Capture at approval. A load can yield between modules (including top-level await in profile.ts).
   * Never continue it against a different session, revision or unaccounted entry point. */
  guard(ref: ProfileRef) {
    const session = this.#session
    if (!session || session.ref.dir !== ref.dir || ref.scope !== 'project') return undefined
    const { baseline } = session
    return (file: string) => {
      if (!this.development || this.#session !== session || session.phase.kind !== 'ready' || session.baseline !== baseline ||
        !baseline.files.has(realpathSync(file)) || snapshot(ref.dir, true).hash !== baseline.hash) {
        throw new RpcError('profile_not_allowed', `Profile ${ref.name} changed while loading`)
      }
    }
  }

  /** Internal only. The writer supplies the exact input it edited (null for creation) and output bytes BEFORE
   * writing. Never infer either from a watcher, shell command, or post-write read. A write still saves normally
   * when not eligible; only an exact transition of the approved manifest advances temporary consent. */
  async verifiedWrite<T>(path: string, before: string | Uint8Array | null, after: string | Uint8Array, write: () => Promise<T>): Promise<T> {
    const active = this.development
    const session = this.#session
    if (!active || !session || resolve(path) !== path || !within(active.dir, path)) return write()
    const { baseline, ref, phase } = session
    const name = relative(ref.dir, path)
    const file = join(baseline.root, name)
    const digest = (bytes: string | Uint8Array) => createHash('sha256').update(bytes).digest('hex')
    const pending = phase.kind === 'pending' ? phase.edit : undefined
    const expected = new Map(pending?.files ?? baseline.files)
    const verifyInput = () => {
      if (phase.kind === 'writing' || (pending && pending.file !== file) || name.split(/[\\/]/).some((part) => part.startsWith('.') || part === 'node_modules') ||
        expected.get(file) !== (before === null ? undefined : digest(before))) return
      try {
        const now = snapshot(ref.dir, true, pending)
        if (!sameFiles(now, baseline.root, expected) || (!pending && now.hash !== baseline.hash)) return
        return pending?.imports ?? (before === null ? [] : importsIn(file))
      } catch (error) { console.error(`Verifying ${path}:`, error) }
    }
    const imports = verifyInput()
    if (!imports) {
      this.stopDevelopment()
      return write()
    }
    session.phase = { kind: 'writing', token: {} }
    expected.set(file, digest(after))
    try {
      const result = await write()
      if (!this.development || this.#session !== session) return result
      let now
      try { now = snapshot(ref.dir, true) }
      catch (error) {
        console.error(`Verifying ${path}:`, error)
        if (error instanceof Uncompilable && error.file === file && /\.[jt]sx$/.test(file)) {
          session.phase = { kind: 'pending', edit: { file, imports, files: expected, message: `${name} doesn't compile: ${error.reason}` } }
          if (this.blocked(ref.dir)) this.onDevelopmentChange?.(ref.dir)
        } else this.stopDevelopment()
        return result
      }
      if (!sameFiles(now, baseline.root, expected)) this.stopDevelopment()
      else {
        session.baseline = now
        session.phase = { kind: 'ready' }
        this.onDevelopmentChange?.(ref.dir)
      }
      return result
    } catch (error) {
      if (this.#session === session) this.stopDevelopment()
      throw error
    }
  }

  constructor(dataDir: string) { this.#path = join(dataDir, 'allowed-profiles.json') }
  #load(): Promise<Allowed> {
    return this.#allowed ??= readFile(this.#path, 'utf8').then((text) => JSON.parse(text) as Allowed, (error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return {} as Allowed
      throw error
    })
  }
  async #of(ref: ProfileRef) { return (await this.#load())[ref.dir] }
  /** Every project profile allowed here: its folder, and the hash it was allowed at. */
  async list() {
    const all = await this.#load()
    const active = this.development
    return Object.entries(all).map(([dir, { hash }]) => ({ dir, hash: active?.dir === dir ? active.hash : hash })).sort((a, b) => a.dir.localeCompare(b.dir))
  }
  async allowed(ref: ProfileRef, hash: string) { return (await this.permission(ref, hash)) !== false }

  /** Persistent consent, refusal, or a temporary permission bound to this exact session and revision. */
  async permission(ref: ProfileRef, hash: string) {
    if (ref.scope !== 'project') return true
    const approved = await this.#of(ref)
    const active = this.development
    if (active?.dir === ref.dir) {
      if (this.blocked(ref.dir) || !this.#session) return false
      // The caller may have hashed an older save. Only the disk, not that stale
      // argument, can invalidate the current revision.
      try {
        const now = snapshot(ref.dir, true)
        if (now.root === this.#session!.baseline.root && now.hash === active.hash) {
          return hash === active.hash && (this.guard(ref) ?? false)
        }
      } catch (error) { console.error(`Checking profile ${ref.name}:`, error) }
      this.stopDevelopment()
      if (active.hash === hash) return false
    }
    return approved?.hash === hash
  }
  /** Allow it as it is now: its folder, and every file its code imports (hashProfile). */
  async allow(ref: ProfileRef, expected?: { dir: string; hash: string; discover: () => ProfileRef }) {
    const all = await this.#load()
    const save = this.#saving.then(async () => {
      // Resolve and hash together at the head of the persistence queue.
      const hash = await readingJsx(() => {
        const blocked = this.blocked(ref.dir)
        if (blocked) throw new RpcError('busy', blocked.message)
        if (expected && (ref.scope !== 'project' || ref.dir !== expected.dir || expected.discover().dir !== ref.dir)) {
          throw new RpcError('profile_not_allowed', 'The project profile changed. Review it again.')
        }
        const now = snapshot(ref.dir).hash
        if (expected && now !== expected.hash) throw new RpcError('profile_not_allowed', 'The project profile changed. Review it again.')
        return now
      })
      await writeAtomic(this.#path, JSON.stringify({ ...all, [ref.dir]: { hash } }, null, 2) + '\n')
      all[ref.dir] = { hash }
      if (this.development?.dir === ref.dir) this.stopDevelopment()
      return hash
    })
    this.#saving = save.catch(() => {}) // The caller gets the failure; a later approval can still save.
    return save
  }
}

/** What `import … from 'superego'` gives a profile and its extensions. */
export type ProfileSdk = Record<string, unknown>

/**
 * Node's own `import()`, out of reach of bundlers and test runners that would rewrite it: profiles must load through
 * Node's loader, where the hook for 'superego' and TypeScript's type stripping are.
 */
const nativeImport = new Function('url', 'return import(url)') as (url: string) => Promise<unknown>
/**
 * Where modules run in a VM without Node's loader (vitest), plain `import()`, with 'superego' aliased to sdk-shim.ts by
 * the checkout's vitest.config.ts. Vitest run from a package's folder doesn't read that config: it says so.
 */
const load = (url: string) => nativeImport(url).catch((error: unknown) => {
  if (!/dynamic import callback/.test(String(error))) throw error
  return import(/* @vite-ignore */ url).catch((error: unknown) => {
    if (!/Cannot find package 'superego'/.test(String(error))) throw error
    throw new Error(`${(error as Error).message}: under vitest, 'superego' is an alias of the checkout's vitest.config.ts, which a run from a package's folder doesn't read. Run the tests from the checkout's root: pnpm test <path>`, { cause: error })
  })
})

/** What 'superego' exports: kept in step with sdk-shim.ts (a test checks). */
export const SDK_EXPORTS = [
  'defineProfile', 'defineExtension', 'defineTool', 'GenerationTask', 'section', 'hook', 'wrapTool', 'wrapSection', 'defineDaemonExtension', 'defineAction', 'RpcError', 'spawnGroup', 'adoptGroup', 'processTable',
  'WAKES_PER_HOUR', 'arr', 'blockErrors', 'bool', 'currentDecision', 'decisionName', 'decisionWords', 'int', 'lit', 'mentionHref', 'mentionRef', 'nullable', 'num', 'obj', 'opt', 'questionLine', 'standingFor', 'str', 'union', 'unknown',
  'describeReport', 'reportExcerpt',
] as const

let hooked = false
/** Profiles and their extensions `import … from 'superego'` without installing anything: the daemon answers with its own API. */
export function provideSdk(sdk: ProfileSdk) {
  const missing = SDK_EXPORTS.filter((key) => !(key in sdk))
  if (missing.length) throw new Error(`The profile SDK lacks ${missing.join(', ')}`)
  ;(globalThis as { __superegoSdk?: ProfileSdk }).__superegoSdk = sdk
  if (hooked) return
  hooked = true
  const source = `const sdk = globalThis.__superegoSdk;\n${SDK_EXPORTS.map((key) => `export const ${key} = sdk.${key};`).join('\n')}\nexport default sdk;\n`
  nodeModule.registerHooks({
    resolve(specifier, context, next) {
      if (specifier === 'superego') return { url: `data:text/javascript,${encodeURIComponent(source)}`, shortCircuit: true }
      // A profile's module imports its own files at their versions now, not the copies Node loaded before, and nothing
      // its allowing didn't vouch for (profileImport). Imports only (profiles are ES modules): a require takes paths, not URLs.
      let resolved: ReturnType<typeof next> | undefined
      const url = profileImport(specifier, context.parentURL, () => (resolved = next(context.conditions?.includes('import') ? realSpecifier(specifier, context.parentURL) : specifier, context)).url)
      return { ...resolved!, url }
    },
  })
}

/**
 * A file `specifier` names, by its real path as it is now: Node's resolver follows symlinks through a cache it keeps for
 * the life of the process, so a profile linked into ~/.superego/profiles and then linked elsewhere (its repo moved)
 * would load from the old target, gone, until the daemon restarts. A real path is one that cache has nothing to say
 * about. Anything else (a package, a path that isn't a file as written) is left for Node to resolve.
 */
function realSpecifier(specifier: string, parent: string | undefined): string {
  if (!/^(\.{0,2}\/|file:)/.test(specifier)) return specifier
  let url: URL
  try { url = new URL(specifier, parent ?? pathToFileURL(process.cwd() + '/')) } catch { return specifier }
  if (url.protocol !== 'file:') return specifier
  let path: string
  // Not a file as written (Node then says so, or finds one a runtime would guess, or a folder's index): left to Node.
  try { path = realpathSync(fileURLToPath(new URL(url.pathname, url))) } catch { return specifier }
  if (!statSync(path).isFile()) return specifier
  return pathToFileURL(path).href + url.search + url.hash
}

/**
 * A file's module URL, versioned by it and the local files it imports (module-graph.ts): a query that changes with any
 * of them makes Node load it again rather than reuse the first import, and the files it imports are loaded at their
 * versions too. Wherever it is and whichever profile names it, profiles naming the same file share one.
 */
const fresh = versionedUrl

/** A module of the user's (an installed extension's, say), loaded as a profile's are: fresh as its files are now, 'superego' given. */
export const loadModule = (file: string) => load(fresh(file))

/** What a profile's profile.ts says, as it is now. */
async function specOf(ref: ProfileRef, guard?: (file: string) => void): Promise<LoadedSpec> {
  const entry = join(ref.dir, 'profile.ts')
  guard?.(entry)
  const spec = (await load(fresh(entry)) as { default?: LoadedSpec }).default
  if (!spec || typeof spec !== 'object') throw new RpcError('invalid', `${join(ref.dir, 'profile.ts')} must export default defineProfile({ … })`)
  return spec
}

function extendsRef(specExtends: string | undefined, roots: UserRoot[]): ProfileRef | undefined {
  const [scope, name] = specExtends?.split(':') ?? []
  if (!name) return undefined
  return scope === 'app' ? appProfile(roots, name) : scope === 'user' ? userProfile(roots, name) : undefined
}

/**
 * The files a profile lists in `extensions`, and those of what it extends, by their profile.ts alone (nothing of them
 * loaded or set up): which daemon halves its threads have before it loads. A project's profile not allowed as it is
 * now isn't read, and lists nothing; nor does a profile that's gone, or an `extends` that loops back.
 */
export async function listedFiles(ref: ProfileRef, roots: UserRoot[], allowances: Allowances, seen = new Set<string>()): Promise<Set<string>> {
  if (seen.has(ref.dir) || !profileThere(ref)) return new Set()
  seen.add(ref.dir)
  const permission = ref.scope === 'project' ? await allowances.permission(ref, await hashProfile(ref.dir)) : true
  if (!permission) return new Set()
  const spec = await specOf(ref, permission === true ? undefined : permission)
  const files = new Set((spec.extensions ?? []).map((path) => resolve(ref.dir, path)))
  const base = extendsRef(spec.extends, roots)
  if (base) for (const file of await listedFiles(base, roots, allowances, seen)) files.add(file)
  return files
}

/**
 * Read a profile's effective `{ agent, model }` along its `extends` chain by `profile.ts` alone (no extensions loaded or
 * set up). Returns `undefined` for unallowed project profiles, missing bases, cycles, or specs that don't load.
 */
export async function readProfileRuntimeSpec(
  ref: ProfileRef,
  roots: UserRoot[],
  allowances: Allowances,
  seen = new Set<string>(),
): Promise<Pick<LoadedSpec, 'agent' | 'model'> | undefined> {
  if (seen.has(ref.dir) || !profileThere(ref)) return undefined
  seen.add(ref.dir)
  const permission = ref.scope === 'project' ? await allowances.permission(ref, await hashProfile(ref.dir)) : true
  if (!permission) return undefined
  const spec = await specOf(ref, permission === true ? undefined : permission)
  parseProfileAgents(spec.agent)
  let base: Pick<LoadedSpec, 'agent' | 'model'> | undefined
  if (spec.extends) {
    const found = extendsRef(spec.extends, roots)
    if (!found) return undefined
    base = await readProfileRuntimeSpec(found, roots, allowances, seen)
    if (!base) return undefined
  }
  const agent = spec.agent ?? base?.agent
  const model = spec.model ?? base?.model
  return { ...(agent !== undefined ? { agent } : {}), ...(model !== undefined ? { model } : {}) }
}

/** Load a profile (and what it extends) fresh from disk; refuses a project's profile that isn't allowed as it is now. */
export async function loadProfile(ref: ProfileRef, roots: UserRoot[], allowances: Allowances, keys: ProfileKeys = new Map(), below: ProfileRef[] = []): Promise<LoadedProfile> {
  const hash = await hashProfile(ref.dir)
  const permission = await allowances.permission(ref, hash)
  if (!permission) {
    throw new RpcError('profile_not_allowed', `The profile ${ref.name} in ${dirname(dirname(dirname(ref.dir)))} runs that project's code: allow it first (again, if it changed since)`, {
      data: { dir: ref.dir, hash },
      hint: `Look it over, then: superego profile allow ${ref.name}`,
    })
  }
  const guard = permission === true ? undefined : permission
  const spec = await specOf(ref, guard)
  try {
    parseProfileAgents(spec.agent)
  } catch (error) {
    throw new RpcError('invalid', `Profile ${ref.name}: ${(error as Error).message}`)
  }
  const problems: string[] = []
  for (const [key, value] of Object.entries(spec)) {
    if (value === undefined || CORE_KEYS.has(key)) continue
    const owned = keys.get(key)
    // A profile was once part of the app with `global: true`: what that did, an installed extension does.
    if (key === 'global' && !owned) { problems.push("global: a profile is no longer part of the app: install the extensions that should be (a profile source's extensions/<name>/)"); continue }
    if (!owned) { problems.push(`${key} isn't a key of any extension here`); continue }
    let problem: string | undefined
    try { problem = owned.check?.(value) } catch (error) { problem = `${key}: ${(error as Error).message}` }
    if (problem) throw new RpcError('invalid', `Profile ${ref.name}: ${problem}`)
  }
  let base: LoadedProfile | undefined
  if (spec.extends) {
    const [scope, name] = spec.extends.split(':')
    if ((scope !== 'user' && scope !== 'app') || !name) throw new RpcError('invalid', `extends: '${spec.extends}' — use 'user:<name>' or 'app:<name>'`)
    const found = scope === 'app' ? appProfile(roots, name) : userProfile(roots, name)
    if (!found) throw new RpcError('not_found', `No ${scope === 'app' ? "app's" : 'user'} profile ${name} to extend`)
    // A chain that comes back round (`user:a` extends `user:b`, which extends `user:a`) is refused, spelled out.
    const chain = [...below, ref]
    const back = chain.findIndex((p) => same(p.dir, found.dir))
    if (back >= 0) {
      const named = (p: ProfileRef) => `${p.scope}:${p.name}`
      throw new RpcError('invalid', chain.length === 1 ? `Profile ${ref.name} extends itself`
        : `Profile ${chain[back]!.name} extends itself, through ${[...chain.slice(back), found].map(named).join(' → ')}`)
    }
    base = await loadProfile(found, roots, allowances, keys, chain)
  }
  const extensions: Extension[] = [...(base?.extensions ?? [])]
  const ownExtensions: Extension[] = []
  const daemon: ProfileDaemonExtension[] = [...(base?.daemon ?? [])]
  const versions: Record<string, string> = { ...base?.versions, [ref.dir]: hash }
  // Its UI after the UI of what it extends, each entry in the folder of the profile that lists it.
  // An app's own named by its scope and name: its folder moves with every update.
  const scope = ref.scope === 'app' ? { scope: `app:${ref.name}` } : {}
  // One that can't load in the window (outside its folder, not there, a module that doesn't compile or imports what it
  // can't) is left out, said in its problems: the rest of its UI loads without it.
  const ui: ProfileUiEntry[] = [...base?.ui ?? []]
  const failedUi = [...base?.failedUi ?? []]
  for (const path of spec.ui ?? []) {
    const problem = await uiEntryProblem(ref.dir, path)
    if (problem) {
      problems.push(`ui: ${problem}`)
      failedUi.push({ dir: ref.dir, path, ...scope, error: problem })
    } else ui.push({ dir: ref.dir, path, ...scope })
  }
  // Its own files only: an extension for several profiles is installed (installed.ts), not listed by each.
  const prefix = `${ref.scope}:${ref.name}`
  for (const path of spec.extensions ?? []) {
    const file = resolve(ref.dir, path)
    if (!within(ref.dir, file)) {
      throw new RpcError('invalid', `${path} in profile ${ref.name} is outside its folder: a profile lists only its own files`, {
        hint: 'To give every thread an extension, install it: a folder of a profile source\'s extensions/ (or ~/.superego/user-extensions/), with its daemon.ts and ui.tsx.',
      })
    }
    if (!existsSync(file)) throw new RpcError('not_found', `${path} in profile ${ref.name} doesn't exist`)
    guard?.(file)
    const key = fresh(file)
    const module = await load(key) as { default?: Extension | DaemonExtension }
    const extension = module.default
    if (!extension?.name) throw new RpcError('invalid', `${path} in profile ${ref.name} must export default an extension with a name`)
    // Named once, though listed again (by this profile and the one it extends, say).
    if (typeof (extension as DaemonExtension).setup === 'function') {
      if (!daemon.some((d) => d.key === key)) daemon.push({ extension: extension as DaemonExtension, key, file, prefix })
    } else if (!extensions.some((e) => e.name === `${prefix}/${extension.name}`)) {
      const named = { ...(extension as Extension), name: `${prefix}/${extension.name}` }
      extensions.push(named)
      ownExtensions.push(named)
    }
  }
  // Extensions' keys in both: as their extension merges them.
  const theirs: Record<string, Json> = {}
  for (const [key, own] of Object.entries(spec)) {
    const below = base?.spec[key]
    const merge = keys.get(key)?.merge
    if (CORE_KEYS.has(key) || own === undefined || below === undefined || !merge) continue
    try { theirs[key] = merge(below, own) } catch (error) { throw new RpcError('invalid', `Profile ${ref.name}: ${key} doesn't go with ${spec.extends}'s: ${(error as Error).message}`) }
  }
  const merged: LoadedSpec = {
    ...base?.spec, ...spec, ...theirs,
    prompt: [base?.spec.prompt, spec.prompt].filter(Boolean).join('\n\n') || undefined,
    // Its own list, else the one it extends': a profile can take back what another left out.
    without: spec.without ?? base?.spec.without ?? [],
    panes: { ...base?.spec.panes, ...spec.panes },
    options: { ...base?.spec.options, ...spec.options },
    // Its own UI paths, relative to its folder; with what it extends', as served, in `ui`.
    ui: spec.ui,
  }
  const mergedAgents = parseProfileAgents(merged.agent)
  const baseHadExternal = base ? parseProfileAgents(base.spec.agent).some((a) => a !== NATIVE_AGENT) : false
  problems.push(...piOnlyProblems(baseHadExternal ? ownExtensions : extensions, mergedAgents))
  guard?.(join(ref.dir, 'profile.ts'))
  const withoutFrom = spec.without ? `${ref.scope}:${ref.name}` : base?.withoutFrom
  return {
    ...ref, spec: merged, problems: [...base?.problems.map((p) => `${spec.extends}: ${p}`) ?? [], ...problems], extensions, daemon, ui, failedUi, hash, versions,
    ...(withoutFrom ? { withoutFrom } : {}),
  }
}

/** Whether `dir` is a profile folder at all: in one of the user's roots, the app's, or a project's `.superego/profiles`. */
export function isProfileDir(ref: ProfileRef, roots: UserRoot[]): boolean {
  const parent = dirname(ref.dir)
  const ok = ref.scope === 'project' ? parent.endsWith(join('.superego', 'profiles'))
    : roots.some((root) => Boolean(root.app) === (ref.scope === 'app') && resolve(parent) === resolve(root.dir))
  return ok && ref.name === ref.dir.split(/[\\/]/).at(-1) && existsSync(join(ref.dir, 'profile.ts'))
}

/** The files a loaded profile's UI runs: its entries (each in its own profile's folder), and every file they import. */
export function uiFiles(ui: ProfileUiEntry[]): Promise<Set<string>> {
  const entries = ui.map((entry) => moduleAt(resolve(entry.dir, entry.path))).filter((file): file is string => Boolean(file))
  return graphOf(entries).then((files) => new Set(files))
}

/**
 * One module of a profile's UI, as the window loads it: the file at `path` (tried as given, then with .tsx, .ts, .jsx,
 * .js or /index.*), compiled to JavaScript: types stripped, JSX turned into calls to 'react/jsx-runtime' (the window's
 * own React). Its imports are left for the window to load. Inside the profile's folder, or outside it only where
 * `imported` (the files its UI's entries import, `graphOf`'s real paths) has it: as a profile's daemon modules import
 * helpers from elsewhere, and allowing its project's profile vouches for them, but no other file the daemon can read.
 */
export async function profileModule(dir: string, path: string, imported?: () => Promise<Set<string>>): Promise<{ path: string; code: string }> {
  const base = resolve(dir, path)
  const inside = base === dir || base.startsWith(dir + '/')
  if (!inside && !imported) throw new RpcError('invalid', `${path} is outside the profile`)
  const found = moduleAt(base)
  // Outside it, refused the same whether there's a file or not: what's there is none of the window's business.
  if (!inside && (!found || !(await imported!()).has(realpathSync(found)))) throw new RpcError('invalid', `${path} is outside the profile, and its UI doesn't import it`)
  if (!found) throw new RpcError('not_found', `No module ${path} in the profile`)
  const source = await readFile(found, 'utf8')
  const typed = /\.[cm]?tsx?$/.test(found)
  const jsx = /x$/.test(found)
  // Loaded only now, not with the daemon: some 60 modules, a second of its start on a busy machine.
  const { transform } = await import('sucrase')
  try {
    const { code } = transform(source, {
      transforms: [...(typed ? ['typescript' as const] : []), ...(jsx ? ['jsx' as const] : [])],
      jsxRuntime: 'automatic', production: true, filePath: found, disableESTransforms: true,
    })
    return { path: relative(dir, found), code }
  } catch (error) {
    throw new RpcError('invalid', `${relative(dir, found)}: ${(error as Error).message}`)
  }
}
