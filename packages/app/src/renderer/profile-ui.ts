// A profile's UI, loaded while the app runs. The daemon serves the profile's modules (types stripped, after checking the
// profile is allowed there); here every module its entries need is fetched, then each one's imports are rewritten and
// it is loaded from a blob URL (`moduleUrl`):
//   'react', 'react/jsx-runtime', 'react-dom', 'react-dom/client', 'superego/ui', 'superego/unstable'
//                                         → this window's own copies, so a profile's components share its React
//   './other.ts'                          → that module of the profile, loaded the same way
// A profile that `extends` another has the other's UI too: each module is fetched from its own profile's folder.
// Their default exports are UI halves, installed for that profile's threads only (see Registry.installProfile); an
// installed extension's (`ProfileRef.extension`, the machine's INSTALLED_UIS) as the app's, from the moment the machine
// says it has it, drawn for the threads that have it; a
// project's profile's spaces as its project's, from the moment the project is listed (`useListedProfileUis`).
//
// The window runs with the user's full access to every machine, so a machine other than this computer gets no say in
// what runs in it: a remote profile's UI runs only once it is allowed on this computer, for that machine, that profile
// and a hash of exactly the sources the window received (computed here, never the machine's word). Until then the
// thread works without it, and the window offers to allow it (`pendingUis`: over the thread's composer, in a pane of a
// kind it would add, on the machine's row in Settings). This computer's own profiles keep their
// daemon's rules: they are on this computer already. Once allowed, it runs in the window's own JavaScript with its full
// reach: a narrower `call` or `dispatch` wouldn't hold, with `window.superego` beside it. Isolating it is a sandbox's job.
// Revoking it takes out what it registered, but not what its code already did (timers, listeners, globals, requests
// under way): the window offers a reload for that (RevokedUiNotice).
import { useEffect, useSyncExternalStore } from 'react'
import type { ProfileInfo, ProfileRef, ProfileUiEntry, ThreadInfo } from '@superegotools/protocol'
import {
  allowedAs, collectProfileUi, entriesOf, entryOf, fileOf, filesOf, hashProfileUi, importedBy, isAllowed, pointImports, type AllowedUi, type ProfileUiSources,
} from '@superegotools/client/profile-ui'
import { machine as client } from './client.ts'
import { clearProblem, reportProblem } from './machine-problems.ts'
import type { UiExtension } from './extension-api.ts'
import { goneExports } from './gone.ts'
import { profileScope, projectOfProfile, scopeIsOn, useRegistry, useRegistryVersion, type Registry } from './registry.tsx'
import { APP } from '../shared/app-settings.ts'

/** What a profile's modules import by name: built on first use, from this window's own modules. */
let shared: Promise<Map<string, string>> | undefined
function sharedModules() {
  return shared ??= (async () => {
    const [react, jsx, dom, domClient, stable, unstable] = await Promise.all([
      import('react'), import('react/jsx-runtime'), import('react-dom'), import('react-dom/client'), import('./sdk-ui.ts'), import('./sdk-unstable.ts'),
    ])
    const g = globalThis as { __superegoShared?: Record<string, Record<string, unknown>> }
    g.__superegoShared = {
      react: { ...react }, 'react/jsx-runtime': { ...jsx }, 'react-dom': { ...dom }, 'react-dom/client': { ...domClient },
      // What went in 5.73 too, as stubs that say so: a profile's UI that imports one still loads (gone.ts).
      'superego/ui': { ...goneExports('superego/ui'), ...stable }, 'superego/unstable': { ...goneExports('superego/unstable'), ...unstable },
    }
    const urls = new Map<string, string>()
    for (const [name, exports] of Object.entries(g.__superegoShared)) {
      const names = Object.keys(exports).filter((key) => /^[A-Za-z_$][\w$]*$/.test(key) && key !== 'default')
      const source = `const m = globalThis.__superegoShared[${JSON.stringify(name)}];\nexport default m.default ?? m;\n${names.map((key) => `export const ${key} = m.${key};`).join('\n')}\n`
      urls.set(name, moduleUrl(source))
    }
    return urls
  })()
}

/**
 * A module of `code`, to import: a blob: URL, as the window's CSP allows (script-src blob:). Node (superego/testing's
 * window, in `superego extension test` and this repo's tests) can't import the blob: URLs it makes, which say so by
 * their kind (blob:nodedata:): there the module goes in a data: URL, quote-safe, as it goes between an import's quotes.
 */
function moduleUrl(code: string): string {
  const url = URL.createObjectURL(new Blob([code], { type: 'text/javascript' }))
  if (!url.startsWith('blob:nodedata:')) return url
  URL.revokeObjectURL(url)
  return `data:text/javascript,${encodeURIComponent(code).replaceAll("'", '%27')}`
}

/** Load a profile's UI halves: an entry that doesn't load is told to `problem`, and the rest load without it. */
export type LoadUi = (profile: ProfileRef, sources: ProfileUiSources, problem: (message: string, error?: unknown) => void) => Promise<UiExtension[]>

/** Load a profile's UI halves from the sources fetched: each module from its own URL (`moduleUrl`), its imports pointed at the others'. */
const loadProfileUi: LoadUi = async (profile, sources, problem) => {
  const names = await sharedModules()
  const urls = new Map<string, string>()
  const urlOf = (asked: string, chain: string[] = []): string => {
    const done = urls.get(asked)
    if (done) return done
    if (chain.includes(asked)) throw new Error(`${[...chain, asked].join(' → ')}: a profile's UI modules can't import each other in a cycle`)
    const module = sources.modules.get(asked)!
    const code = pointImports(module, (specifier) => names.get(specifier) ?? urlOf(importedBy(sources, module, specifier), [...chain, asked]))
    const file = fileOf(sources.dir, module, module.path).replace(/^\//, '')
    const url = moduleUrl(`${code}\n//# sourceURL=superego-profile://${profile.scope}/${profile.name}/${file}`)
    urls.set(asked, url)
    return url
  }
  const extensions: UiExtension[] = []
  for (const entry of sources.entries) {
    try {
      const module = await import(/* @vite-ignore */ urlOf(entryOf(sources, entry))) as { default?: UiExtension }
      if (!module.default?.name || typeof module.default.setup !== 'function') throw new Error(`${entryOf(sources, entry)} must export default defineUiExtension({ name, setup })`)
      extensions.push(module.default)
    } catch (error) {
      problem(`${entryOf(sources, entry)}: ${(error as Error).message}`, error)
    }
  }
  return extensions
}

// ── Allowed here ────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * The remote profile UIs this computer allows (the app's ui-allowed.json), and the ones it put off for now
 * (ui-declined.json): kept current as the app says.
 */
let allowed: AllowedUi[] = []
let declined: AllowedUi[] = []
let allowedLoad: Promise<AllowedUi[]> | undefined
function allowedList() {
  return allowedLoad ??= (async () => {
    const initial = allowed
    window.superego.onEvent((event) => {
      if (event.machine !== APP) return
      if (event.method === 'profileUi.allowed') { allowed = event.params as AllowedUi[]; void settle() }
      if (event.method === 'profileUi.declined') { declined = event.params as AllowedUi[]; changed() }
    })
    // A window with no say of its own (superego/testing's) answers none.
    const [yes, no] = await Promise.all([
      window.superego.call(APP, 'profileUi.allowed', {}) as Promise<AllowedUi[] | null>,
      window.superego.call(APP, 'profileUi.declined', {}) as Promise<AllowedUi[] | null>,
    ])
    if (allowed === initial) allowed = yes ?? []
    declined = no ?? []
    changed()
    return allowed
  })()
}

/** The allowed list, in a component: what Settings lists. */
export function useAllowedUi(): AllowedUi[] {
  useEffect(() => { void allowedList().catch((error) => console.error(error)) }, [])
  return useSyncExternalStore(subscribe, () => allowed)
}

/** The ones put off ("Not now"), in a component: Settings lists them too, to allow. */
export function useDeclinedUi(): AllowedUi[] {
  useEffect(() => { void allowedList().catch((error) => console.error(error)) }, [])
  return useSyncExternalStore(subscribe, () => declined)
}

// ── Each profile's UI in this window ────────────────────────────────────────────────────────────────────────────────

/** A profile's UI as this window has it: the daemon's version it last looked at, what it fetched, and whether it runs. */
type Known = {
  registry: Pick<Registry, 'installProfile'>; machine: string; profile: ProfileRef
  /** The daemon's hash of the profile's files: when it changes, the window fetches again. */
  version: string
  sources: ProfileUiSources
  /** This window's hash of `sources`; for this computer's own profiles, none (its daemon decides). */
  hash?: string
  evaluation?: symbol
  installed: boolean
  incomplete?: boolean
}

/** The installed extensions with a UI each machine has (INSTALLED_UIS), by `keyOf`: their UI is installed as the app's. */
const installedUis = new Set<string>()
const known = new Map<string, Known>()
const fetching = new Map<string, { machine: string; profile: ProfileRef }>()
const loading = new Map<string, Promise<void>>()
const keyOf = (machine: string, dir: string) => profileScope(machine, { dir })

const listeners = new Set<() => void>()
let version = 0
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener) } }
function changed() { version++; for (const listener of listeners) listener() }

/**
 * The profile UIs with files that didn't load here, by `keyOf`, with what went wrong with each (not fetched: refused or
 * not there; or not run: a bad import, no extension exported, a throw as it runs): said on their rows in Settings.
 */
export type UnloadedUi = { machine: string; profile: ProfileRef; problems: string[]; approvalHash?: string }
let unloaded = new Map<string, UnloadedUi>()
/** The profile UIs that didn't load, by `profileScope`. */
export const unloadedUis = (): ReadonlyMap<string, UnloadedUi> => unloaded
/** The same, kept current: Settings → Extensions & MCP (an installed one's) and → Agents & Profiles say why. */
export function useUnloadedUis(): ReadonlyMap<string, UnloadedUi> {
  return useSyncExternalStore(subscribe, unloadedUis)
}

/** Put off ("Not now") but asked about again in this window, from the thread's header: per profile UI and hash. */
const reopened = new Set<string>()

let load: LoadUi = loadProfileUi
/** Tests: load sources without a DOM. */
export const setLoader = (next: LoadUi) => { load = next }

/** Say what of a profile's UI didn't load (on its row in Settings, and the console), or that all of it did. */
function sayUnloaded(entry: Pick<Known, 'machine' | 'profile'>, problems: string[], approvalHash?: string, quiet = false) {
  const key = keyOf(entry.machine, entry.profile.dir)
  const said = unloaded.get(key)?.problems ?? []
  if (unloaded.get(key)?.approvalHash === approvalHash && said.length === problems.length && said.every((p, i) => p === problems[i])) return
  for (const problem of problems) if (!quiet && !said.includes(problem)) console.error(`The ${entry.profile.name} profile's UI: ${problem}`)
  unloaded = new Map(unloaded)
  if (problems.length) unloaded.set(key, { machine: entry.machine, profile: entry.profile, problems, ...(approvalHash ? { approvalHash } : {}) })
  else unloaded.delete(key)
  changed()
}

async function install(entry: Known, replacing = false, removed = () => false) {
  const key = keyOf(entry.machine, entry.profile.dir)
  const installed = installedUis.has(key)
  // A file that doesn't load here (a bad import, no extension exported, a throw as it runs) is broken: said on its row
  // in Settings, with those that weren't fetched, until it loads. The others load without it.
  const problems = entry.sources.problems.map((problem) => `Its UI didn’t load: ${problem}`)
  // Once import starts, module side effects can outlive even a cancelled registration.
  const evaluation = entry.hash ? Symbol() : undefined
  entry.evaluation = evaluation
  let syntaxErrors = 0
  const extensions = entry.sources.entries.length ? await load(entry.profile, entry.sources, (problem, error) => {
    if (error instanceof SyntaxError) syntaxErrors++
    problems.push(`Its UI didn’t load: ${problem}`)
  }).catch((error: Error) => {
    if (replacing && error instanceof SyntaxError) {
      syntaxErrors++
      problems.push(`Its UI didn’t load: ${error.message}`)
      return []
    }
    sayUnloaded(entry, [...problems, `Its UI didn’t load: ${error.message}`])
    throw Object.assign(error, { kind: 'invalid' })
  }) : []
  if (removed() || (installed && !installedUis.has(key))) return
  // Consent or the pending version can change while imports resolve.
  if (entry.hash && (entry.evaluation !== evaluation || known.get(key) !== entry || !isAllowed(allowed, entry.machine, entry.profile, entry.hash))) return
  sayUnloaded(entry, problems)
  if (replacing && syntaxErrors && syntaxErrors === problems.length) return
  // What fails to start is said by the registry, on its row too.
  const failed = installed
    ? entry.registry.installProfile(entry.machine, entry.profile, extensions, { installed: true })
    : entry.registry.installProfile(entry.machine, entry.profile, extensions)
  entry.incomplete = !!failed?.length || !!problems.length
  entry.installed = true
  if (revokedRan.delete(keyOf(entry.machine, entry.profile.dir))) revokedList = [...revokedRan.values()]
}

// ── Revoked after it ran ────────────────────────────────────────────────────────────────────────────────────────────

/**
 * Remote profile UIs revoked after their code ran in this window. Revoking takes out what they registered (views,
 * panes, actions), but code that ran may have left timers, listeners, globals or requests going that nothing here can
 * undo: only a fresh window clears them. Each is offered a reload until allowed again or dismissed.
 */
export type RevokedUi = { machine: string; profile: ProfileRef }
const revokedRan = new Map<string, RevokedUi>()
let revokedList: RevokedUi[] = []

/** The ones revoked after their code ran here, to offer a reload for. */
export const revokedUi = () => revokedList
export function useRevokedUi(): RevokedUi[] {
  return useSyncExternalStore(subscribe, () => revokedList)
}

/** Not reloading after all: stop offering it for these. */
export function dismissRevokedUi(list: RevokedUi[]) {
  for (const r of list) revokedRan.delete(keyOf(r.machine, r.profile.dir))
  revokedList = [...revokedRan.values()]
  changed()
}

/** Let what runs follow the allowed list: allowed ones that wait start, revoked ones are taken out (see RevokedUi). */
function settle() {
  for (const entry of known.values()) {
    if (!entry.hash) continue
    const ok = isAllowed(allowed, entry.machine, entry.profile, entry.hash)
    if (ok && !entry.installed && !entry.evaluation) void install(entry).then(changed, (error) => console.error(`The ${entry.profile.name} profile's UI didn't load`, error))
    else if (!ok && entry.evaluation) {
      delete entry.evaluation
      if (entry.installed) entry.registry.installProfile(entry.machine, entry.profile, [])
      entry.installed = false
      revokedRan.set(keyOf(entry.machine, entry.profile.dir), { machine: entry.machine, profile: entry.profile })
      revokedList = [...revokedRan.values()]
    }
  }
  changed()
}

/**
 * Errors that say the profile can't run here (gone, broken, no longer allowed): the window lets go of its UI. Any other
 * (the machine away or restarting, busy with another profile's run, a timeout) may pass, and keeps it.
 */
const GONE = new Set(['not_found', 'invalid', 'profile_not_allowed'])
const entryKey = ({ dir, path, scope }: ProfileUiEntry) => JSON.stringify([dir, path, scope])

/**
 * Fetch `profile`'s UI on `machine` when its files changed, and run it if it may: always for this computer's (its daemon
 * checked), for another machine's once allowed here for exactly these sources. Let go of it when the profile can't run
 * there now, or its sources changed from what was allowed.
 */
export async function ensureProfileUi(registry: Pick<Registry, 'installProfile'>, machine: string, profile: ProfileRef, quiet = false) {
  const key = keyOf(machine, profile.dir)
  const was = known.get(key)
  const installed = installedUis.has(key)
  const request = { machine, profile }
  fetching.set(key, request)
  const removed = () => fetching.get(key) !== request || (installed && !installedUis.has(key))
  const forget = () => {
    known.delete(key)
    if (was?.installed) registry.installProfile(machine, profile, [])
    changed()
  }
  try {
    const { hash: daemonHash, entries, failed = [] } = await client(machine).call('profile.ui', profile)
    const runnable = entriesOf(profile.dir, entries)
    const previous = was?.sources.entries.map(entryKey) ?? []
    if (!failed.length && was?.version === daemonHash && !was.incomplete && !unloaded.has(key)
      && JSON.stringify(previous) === JSON.stringify(runnable.map(entryKey))) return
    // Only a local UI with the same entry points, still served by its daemon, can survive a
    // compile error. Never carry registrations across a removal or a remote source change.
    const replacing = machine === 'local' && !!was?.installed && !was.incomplete
      && JSON.stringify(previous.sort()) === JSON.stringify([...runnable, ...failed].map(entryKey).sort())
    let denied: Error | undefined
    let busy: Error | undefined
    let compileErrors = failed.filter(f => f.error.includes(" doesn't compile: ")).length
    const sources = await collectProfileUi(profile.dir, entries, async (from, path) => {
      try { return await client(machine).call('profile.module', { ...profile, from, path }) }
      catch (e) {
        // Collection normally turns a failed fetch into a per-file diagnostic. Approval is profile-wide.
        const error = e as Error & { kind?: string }
        if (error.kind === 'profile_not_allowed') denied = error
        if (error.kind === 'busy') busy = error
        // profileModule prefixes transform errors with the source filename. Other invalid
        // requests (e.g. a path outside the profile) are not compile failures.
        if (error.kind === 'invalid' && /\.[cm]?[jt]sx?: /.test(error.message)) compileErrors++
        throw error
      }
    })
    if (denied) throw denied
    if (busy) throw busy
    sources.problems.push(...failed.map(f => f.error))
    const entry: Known = { registry, machine, profile, version: daemonHash, sources, installed: false }
    if (machine !== 'local' && sources.entries.length) {
      entry.hash = await hashProfileUi(sources)
      await allowedList()
    }
    if (removed()) return
    if (replacing && compileErrors && compileErrors === sources.problems.length) {
      sayUnloaded(entry, sources.problems.map((problem) => `Its UI didn’t load: ${problem}`))
      return
    }
    if (entry.hash) {
      if (was?.installed && was.hash === entry.hash && !was.incomplete && !sources.problems.length) {
        was.version = daemonHash
        sayUnloaded(was, [])
        return
      }
      if (was?.installed) forget()
      known.set(key, entry)
    }
    if (entry.hash && !isAllowed(allowed, machine, profile, entry.hash)) {
      sayUnloaded(entry, sources.problems.map((problem) => `Its UI didn’t load: ${problem}`))
    } else {
      await install(entry, replacing, removed)
      if (!entry.hash && entry.installed) known.set(key, entry)
    }
    changed()
  } catch (e) {
    const error = e as Error & { kind?: string }
    if (removed()) return
    if (GONE.has(error.kind ?? '')) forget()
    const data = (error as { data?: Record<string, unknown> }).data
    const approval = error.kind === 'profile_not_allowed' && profile.scope === 'project' && data?.dir === profile.dir && typeof data.hash === 'string' ? data.hash : undefined
    sayUnloaded({ machine, profile }, [`Its UI didn’t load: ${error.message}`], approval, quiet && GONE.has(error.kind ?? ''))
    throw e
  } finally {
    if (fetching.get(key) === request) fetching.delete(key)
  }
}

/** Profiles whose UI the window was given already (a test's, by `keyOf`): not fetched from their machine. */
const provided = new Set<string>()
/** Tests: `profile` on `machine` is installed by the test itself; the window doesn't load it from the daemon. */
export const provideProfileUi = (machine: string, profile: Pick<ProfileRef, 'dir'>) => { provided.add(keyOf(machine, profile.dir)) }

/** `ensureProfileUi`, unless it's under way for that profile already: one at a time per profile, however many ask. */
function ensureOnce(registry: Pick<Registry, 'installProfile'>, machine: string, profile: ProfileRef, quiet = false) {
  const key = keyOf(machine, profile.dir)
  if (provided.has(key)) return Promise.resolve()
  const under = loading.get(key)
  if (under) return under
  // ensureProfileUi reports failures to the pane and console.
  const done = ensureProfileUi(registry, machine, profile, quiet)
    .catch(() => undefined)
    .finally(() => loading.delete(key))
  loading.set(key, done)
  return done
}

/** A change during a fetch needs another read, not just the result already on its way. */
export async function refreshProfileUi(registry: Pick<Registry, 'installProfile'>, machine: string, profile: ProfileRef, currentListing?: () => boolean) {
  const under = loading.get(keyOf(machine, profile.dir))
  if (under) await under
  // A newer listing may have withdrawn the project while the previous import finished.
  if (currentListing && !currentListing()) return
  await ensureOnce(registry, machine, profile, !!currentListing)
}

/** Load the UI of `thread`'s profile into the registry (once per version of its files), and redraw when it lands. */
export function useProfileUi(machine: string | undefined, thread: ThreadInfo, allowedThere: unknown, revision?: number) {
  const registry = useRegistry()
  useRegistryVersion(registry)
  const profile = thread.profile
  useEffect(() => {
    if (machine && profile) void refreshProfileUi(registry, machine, profile)
  }, [machine, profile?.dir, thread.activeAt, thread.panes?.map((p) => p.id).join(), JSON.stringify(allowedThere), revision])
  useEffect(() => {
    if (!machine || !profile) return
    const refresh = () => { void refreshProfileUi(registry, machine, profile) }
    const off = registry.router.router.onDispatch(({ id }) => {
      if (id === 'profile.reload' || id === 'extension.reload') refresh()
    })
    window.addEventListener('focus', refresh)
    return () => { off(); window.removeEventListener('focus', refresh) }
  }, [machine, profile?.dir, registry])
}

/**
 * Load the UIs of the profiles of a machine's listed threads (the sidebar's and All threads'; archived ones aren't
 * listed), so their badges, slots, tool rows and pane kinds are there before any of those threads is shown; and those of
 * the listed projects' own profiles that may run (`profile.list` in each project's folder), whatever profile its
 * threads run, so a project's spaces are there with it. Once per profile, not per thread: asked again only when the set
 * of profiles (or projects) listed changes, the machine connects again, or a profile or its permission changes.
 * Another machine's profile is fetched only when this computer allowed a UI of it before: one never allowed waits for
 * a thread of it to be shown, which asks (ProfileUiNotice). A profile whose last listed thread goes stays loaded until
 * the window reloads: what it registered shows only on its own threads, so it shows nowhere.
 */
export function useListedProfileUis(machine: string, connected: boolean, threads: ThreadInfo[] | undefined, allowedThere: unknown, revision?: number) {
  const registry = useRegistry()
  const profiles = new Map<string, ProfileRef>()
  for (const thread of threads ?? []) if (thread.profile) profiles.set(thread.profile.dir, thread.profile)
  const dirs = [...profiles.keys()].sort().join('\n')
  useEffect(() => {
    if (connected && profiles.size) void loadListedProfileUis(registry, machine, [...profiles.values()])
  }, [machine, connected, dirs])
  const roots = [...new Set((threads ?? []).map((t) => t.project?.root).filter((root): root is string => Boolean(root)))].sort().join('\n')
  // Asked once the machine says it lists profiles (its actions loaded): a machine that doesn't has none to give.
  useSyncExternalStore(registry.router.onChange, registry.router.version)
  const lists = registry.router.all(machine).some((a) => a.id === 'profile.list')
  // Listed again when the machine allows a project profile (PROFILES_ALLOWED), from a window or its command line.
  const allows = JSON.stringify(allowedThere ?? null)
  useEffect(() => {
    if (!connected || !lists) return
    let alive = true
    // Project registrations (e.g. mention sources) can outlive the last listed thread.
    const projects = new Set(roots ? roots.split('\n') : [])
    for (const entry of [...known.values(), ...fetching.values()]) {
      const project = entry.machine === machine && projectOfProfile(machine, entry.profile)
      if (project) projects.add(project.root)
    }
    if (projects.size) void reconcileProjects(registry, machine, [...projects], () => alive)
    return () => { alive = false }
  }, [machine, connected, roots, lists, allows, revision])
}

/** Only a successful, current listing can withdraw a project's registrations. */
async function reconcileProjects(registry: Registry, machine: string, roots: string[], current: () => boolean) {
  const what = "Listing its projects' profiles"
  const lists = await Promise.all(roots.map(async (root) => {
    let list: ProfileInfo[]
    try {
      list = await registry.router.dispatch('profile.list', { cwd: root }, { machine, source: 'profiles' }) as ProfileInfo[]
      if (!Array.isArray(list)) throw new Error('Expected a list of profiles')
    } catch (error) {
      if (current()) reportProblem(machine, what, error)
      return false
    }
    if (!current()) return false
    const projects = list.filter(p => p.scope === 'project')
    for (const [key, entry] of new Map([...fetching, ...known])) {
      if (entry.machine !== machine || projectOfProfile(machine, entry.profile)?.root !== root) continue
      const listed = projects.find(p => p.dir === entry.profile.dir)
      if (listed?.allowed) continue
      fetching.delete(key)
      const was = known.get(key)
      known.delete(key)
      if (was?.installed) registry.installProfile(machine, entry.profile, [])
      sayUnloaded(entry, [listed ? 'Project profile not allowed.' : 'Project profile not found.'], listed?.hash, true)
      changed()
    }
    const refs = projects.filter(p => p.allowed).map(({ scope, name, dir, source }): ProfileRef => ({ scope, name, dir, ...(source ? { source } : {}) }))
    await loadListedProfileUis(registry, machine, refs, current)
    return true
  }))
  if (current() && lists.every(Boolean)) clearProblem(machine, what)
}

/**
 * Load the UIs of a machine's installed extensions (INSTALLED_UIS, as it says them now) as the app's, whatever threads
 * there are; and again when the window comes to the front, should their files have changed. One no longer installed
 * there is let go of.
 */
export function useInstalledUis(machine: string, connected: boolean, refs: ProfileRef[] | null | undefined) {
  const registry = useRegistry()
  const dirs = (refs ?? []).map((r) => r.dir).sort().join('\n')
  useEffect(() => {
    if (!connected || !refs) return
    const now = new Set(refs.map((r) => keyOf(machine, r.dir)))
    for (const key of [...installedUis]) {
      if (!scopeIsOn(key, machine) || now.has(key)) continue
      installedUis.delete(key)
      if (unloaded.delete(key)) { unloaded = new Map(unloaded); changed() }
      const entry = known.get(key)
      known.delete(key)
      if (entry?.installed) entry.registry.installProfile(entry.machine, entry.profile, [])
    }
    const load = () => {
      for (const ref of refs) {
        installedUis.add(keyOf(machine, ref.dir))
        void ensureOnce(registry, machine, ref)
      }
    }
    load()
    window.addEventListener('focus', load)
    return () => window.removeEventListener('focus', load)
  }, [machine, connected, dirs])
}

/** What `useListedProfileUis` does once the profiles listed change: done when each of them is (or waits to be allowed). */
export async function loadListedProfileUis(registry: Pick<Registry, 'installProfile'>, machine: string, profiles: ProfileRef[], currentListing?: () => boolean) {
  if (machine !== 'local') await allowedList().catch(() => undefined)
  const remoteAllowed = (profile: ProfileRef) => allowed.some((a) => a.machine === machine && allowedAs(a.profile) === allowedAs(profile))
  // Thread lists share a pending read. A fresh project listing can reflect a newer revision.
  await Promise.all(profiles.filter((p) => machine === 'local' || remoteAllowed(p)).map((p) => currentListing
    ? refreshProfileUi(registry, machine, p, currentListing)
    : ensureOnce(registry, machine, p, true)))
}

// ── Waiting for this computer's say ─────────────────────────────────────────────────────────────────────────────────

/** A remote profile's UI not allowed here for what it is now: what it is, and its files as fetched. */
export type PendingUi = {
  machine: string; profile: ProfileRef; hash: string; files: { path: string; size: number }[]
  /**
   * Put off ("Not now") for these sources, on this computer: the thread's header says so quietly instead of asking.
   * Until they change, it is allowed or revoked, or the header's marker asks again.
   */
  declined: boolean
  /** Each file's code, as it would run. */
  code(path: string): string | undefined
}

const pendingKey = (pending: Pick<PendingUi, 'machine' | 'profile' | 'hash'>) => `${keyOf(pending.machine, pending.profile.dir)}:${pending.hash}`

export function pendingUi(machine: string, dir: string): PendingUi | undefined {
  const entry = known.get(keyOf(machine, dir))
  if (!entry?.hash || entry.installed || isAllowed(allowed, machine, entry.profile, entry.hash)) return undefined
  const modules = [...entry.sources.modules.values()]
  const pending = { machine, profile: entry.profile, hash: entry.hash }
  return {
    ...pending, files: filesOf(entry.sources),
    declined: isAllowed(declined, machine, entry.profile, entry.hash) && !reopened.has(pendingKey(pending)),
    code: (path) => modules.find((m) => fileOf(dir, m, m.path) === path)?.code,
  }
}

/**
 * Every UI on `machine` waiting to be allowed here (or put off): its profiles' this window fetched (a thread of theirs
 * shown, or one allowed before whose sources changed) and its installed extensions', each as `pendingUi` says it. With
 * `thread`, those that bear on it: its profile's, and the installed extensions' (the app's, on every thread there).
 */
export function pendingUis(machine: string, thread?: Pick<ThreadInfo, 'profile'>): PendingUi[] {
  const list: PendingUi[] = []
  for (const entry of known.values()) {
    if (entry.machine !== machine) continue
    if (thread && !entry.profile.extension && entry.profile.dir !== thread.profile?.dir) continue
    const pending = pendingUi(machine, entry.profile.dir)
    if (pending) list.push(pending)
  }
  // A thread's own profile first, then the rest by name.
  const own = (p: PendingUi) => p.profile.dir === thread?.profile?.dir ? 0 : 1
  return list.sort((a, b) => own(a) - own(b) || a.profile.name.localeCompare(b.profile.name))
}

/** `pendingUis`, kept current in a component. */
export function usePendingUis(machine: string, thread?: Pick<ThreadInfo, 'profile'>): PendingUi[] {
  useSyncExternalStore(subscribe, () => version)
  return pendingUis(machine, thread)
}

/** A file of a profile's UI as this window fetched it: what would run (or runs). */
export function useProfileSource(machine: string, dir: string, path: string): string | undefined {
  useSyncExternalStore(subscribe, () => version)
  const entry = known.get(keyOf(machine, dir))
  return entry && [...entry.sources.modules.values()].find((m) => fileOf(dir, m, m.path) === path)?.code
}

/** Not now, said: as the app will tell every window (it keeps it), and no longer asked again in this one. */
export function declineUi(pending: PendingUi) {
  const { machine, profile, hash, files } = pending
  declined = [...declined.filter((d) => !(d.machine === machine && allowedAs(d.profile) === allowedAs(profile))), { machine, profile, hash, files, at: Date.now() }]
  reopenUi(pending, false)
}

/** Ask again about a profile UI put off, in this window (the header's marker); or, `false`, stop asking (Not now). */
export function reopenUi(pending: PendingUi, open: boolean) {
  if (open) reopened.add(pendingKey(pending))
  else reopened.delete(pendingKey(pending))
  changed()
}

/** Tests: wait out every load of a profile's UI under way, and any one sets off, so none lands after its window is gone. */
export async function profileUisLoaded() {
  while (loading.size) await Promise.all(loading.values())
}

/** Tests: forget every profile's UI. */
export function resetProfileUi() {
  known.clear(); fetching.clear(); loading.clear(); installedUis.clear(); unloaded = new Map(); provided.clear(); reopened.clear(); revokedRan.clear(); revokedList = []; allowed = []; declined = []; allowedLoad = undefined; load = loadProfileUi
}
