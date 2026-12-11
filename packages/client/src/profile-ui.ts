// A profile's UI as a client receives it from a machine: every module its entries need, walked import by import (read
// as the daemon reads a profile's modules: @superegotools/protocol's importsOf), and a hash of exactly that. A profile that
// `extends` another has the other's UI too: each entry and the modules it imports come from their own profile's folder. A machine other
// than this computer's own decides nothing about whether its profile's UI runs here: the window (or the CLI) hashes
// what it received and runs it only once this computer allowed that hash (see ui-allowed.ts). No Node imports: the
// renderer uses this too.
import { importsOf, UI_SHARED_MODULES, type ProfileRef, type ProfileUiEntry } from '@superegotools/protocol'

/** A module of a profile's UI as `profile.module` serves it: its path in its folder, and its code. */
export type ProfileModule = { path: string; code: string }
/**
 * A module as fetched: from `dir`, its profile's folder or that of one it extends; `scope`, of one of the app's own,
 * its scope and name (`app:lead`), which it's named by (see `fileOf`).
 */
export type FetchedModule = ProfileModule & { dir: string; scope?: string }

/**
 * A profile's UI: the profile's folder (`dir`), its entries, and each module by the specifier it was asked for (see
 * `fileOf`). `problems`: why each entry left out didn't come (a file refused or not there, an import a profile can't
 * make), one message each: the others come without it.
 */
export type ProfileUiSources = { dir: string; entries: ProfileUiEntry[]; modules: Map<string, FetchedModule>; problems: string[] }

/**
 * A module's name in a profile's UI: its path, for one in the profile's own folder (`own`); else, one of a profile it
 * extends: of the app's own, by its scope and name (`app:lead/board.tsx`), as its folder moves with every update of the
 * app; of any other, the path in full.
 */
export const fileOf = (own: string, from: Pick<ProfileUiEntry, 'dir' | 'scope'>, path: string) =>
  from.dir === own ? path : `${from.scope ?? from.dir}/${path.replace(/^\.\//, '')}`

/**
 * A profile's entries as its machine sends them (`profile.ui`): one without `profile-ui-extends` sends each as its path
 * alone, in the profile's own folder, `dir`.
 */
export const entriesOf = (dir: string, entries: readonly (ProfileUiEntry | string)[]): ProfileUiEntry[] =>
  entries.map((entry) => typeof entry === 'string' ? { dir, path: entry } : entry)

/** What a profile's modules may import by name; anything else is one of its own files, by a relative path. */
export const SHARED_MODULES = UI_SHARED_MODULES

/**
 * `specifier`, imported by the module at `from`, as a path in the profile: a file outside its folder (one its UI imports
 * from elsewhere) keeps its leading `../`.
 */
export function resolveSpecifier(from: string, specifier: string): string {
  const parts = from.split('/').slice(0, -1).filter((part) => part && part !== '.')
  for (const part of specifier.split('/')) {
    if (!part || part === '.') continue
    if (part === '..' && parts.length && parts.at(-1) !== '..') parts.pop()
    else parts.push(part)
  }
  return parts.join('/')
}

/** The specifiers a module imports, each once, read as the daemon reads a profile's modules (importsOf). */
const specifiersOf = (module: ProfileModule) => [...new Set(importsOf(module.code, module.path).map((i) => i.specifier))]

/** A module's code with each import pointed elsewhere: `to` of its specifier. */
export function pointImports(module: ProfileModule, to: (specifier: string) => string): string {
  let code = '', at = 0
  for (const { specifier, start, end } of importsOf(module.code, module.path)) { code += module.code.slice(at, start) + to(specifier); at = end }
  return code + module.code.slice(at)
}

/**
 * Fetch every module the entries of the profile in `dir` need, by `fetch` (the machine's `profile.module`): each from
 * its own profile's folder. Entries as the machine sent them (`entriesOf`). An entry that can't come (a module refused
 * or not there, an import a profile can't make) is left out, with none of the modules only it fetched, and said in
 * `problems`: the others come.
 */
export async function collectProfileUi(dir: string, sent: readonly (ProfileUiEntry | string)[], fetch: (from: string, path: string) => Promise<ProfileModule>): Promise<ProfileUiSources> {
  const all = entriesOf(dir, sent)
  const modules = new Map<string, FetchedModule>()
  const entries: ProfileUiEntry[] = []
  const problems: string[] = []
  for (const entry of all) {
    // This entry's modules, kept only once all of them came.
    const mine = new Map<string, FetchedModule>()
    const visit = async (from: ProfileUiEntry, path: string): Promise<void> => {
      const key = fileOf(dir, from, path)
      if (modules.has(key) || mine.has(key)) return
      const module: FetchedModule = { ...await fetch(from.dir, path), dir: from.dir, ...(from.scope ? { scope: from.scope } : {}) }
      mine.set(key, module)
      for (const specifier of specifiersOf(module)) {
        if (SHARED_MODULES.includes(specifier)) continue
        if (!specifier.startsWith('.')) throw Object.assign(new Error(`${module.path} imports ${specifier}: a profile's UI can import ${SHARED_MODULES.map((m) => `'${m}'`).join(', ')} and its own files`), { kind: 'invalid' })
        await visit(from, resolveSpecifier(module.path, specifier))
      }
    }
    try {
      await visit(entry, entry.path)
    } catch (error) {
      problems.push((error as Error).message)
      continue
    }
    for (const [key, module] of mine) modules.set(key, module)
    entries.push(entry)
  }
  return { dir, entries, modules, problems }
}

/** The key in `sources.modules` of what `module` imports as `specifier`. */
export const importedBy = (sources: ProfileUiSources, module: FetchedModule, specifier: string) => fileOf(sources.dir, module, resolveSpecifier(module.path, specifier))

/** The key in `sources.modules` of an entry. */
export const entryOf = (sources: ProfileUiSources, entry: ProfileUiEntry) => fileOf(sources.dir, entry, entry.path)

/**
 * Each file of a profile's UI once, by its path in the profile (in full, for a profile it extends: `fileOf`), with its
 * size in bytes (as served: types stripped).
 */
export function filesOf(sources: ProfileUiSources): { path: string; size: number }[] {
  const files = new Map<string, number>()
  for (const module of sources.modules.values()) files.set(fileOf(sources.dir, module, module.path), new TextEncoder().encode(module.code).length)
  return [...files].map(([path, size]) => ({ path, size })).sort((a, b) => a.path.localeCompare(b.path))
}

/**
 * A SHA-256 of exactly what would run: the entries, and every module (by the specifier asked and the file it is) with
 * its code. Any change to any of them is another hash.
 */
export async function hashProfileUi(sources: ProfileUiSources): Promise<string> {
  const modules = [...sources.modules].map(([asked, m]) => [asked, fileOf(sources.dir, m, m.path), m.code]).sort((a, b) => a[0]!.localeCompare(b[0]!))
  const entries = sources.entries.map((entry) => entryOf(sources, entry))
  const bytes = new TextEncoder().encode(JSON.stringify({ entries, modules }))
  const digest = await crypto.subtle.digest('SHA-256', bytes)
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

/** A profile's UI allowed to run in this computer's window: from that machine, that profile, those exact sources. */
export type AllowedUi = {
  /** The machine as this computer knows it (its id in machines.json). */
  machine: string
  profile: ProfileRef
  hash: string
  files: { path: string; size: number }[]
  /** When it was allowed (ms). */
  at: number
}

/**
 * Which profile an allowance is of: one of the app's own by its scope and name (its folder moves with every update of
 * the app), any other by its folder.
 */
export const allowedAs = (profile: Pick<ProfileRef, 'scope' | 'name' | 'dir'>) => profile.scope === 'app' ? `app:${profile.name}` : profile.dir

export const isAllowed = (list: AllowedUi[], machine: string, profile: Pick<ProfileRef, 'scope' | 'name' | 'dir'>, hash: string) =>
  list.some((a) => a.machine === machine && allowedAs(a.profile) === allowedAs(profile) && a.hash === hash)
