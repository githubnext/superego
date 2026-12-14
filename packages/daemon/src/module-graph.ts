// What a profile's module runs: the module and the files it imports, each and every one, as they are now. One graph
// serves both what a reload loads and what allowing a project's profile vouches for (profiles.ts, hashProfile), and
// the loader holds a profile's modules to it (profileImport): what isn't in it doesn't load.
//
// A profile's modules load by URLs versioned by it, `file:///…/vault.ts?superego-v=<hash>`, and the modules they import
// the same way, each by its own: an edit to a helper versions it and everything that imports it, so the next load runs
// the new code rather than Node's cached copy; a helper two extensions share, at one version, is one module, as it
// would be without versions.
//
// Imports are read as the module runs: TypeScript's types stripped as Node strips them (its own stripTypeScriptTypes:
// `import type` loads nothing), then its imports parsed (@superegotools/protocol's importsOf), so comments and strings are
// just that. A JSX module (a profile's UI, which the window runs) is read as profileModule compiles it for the window,
// by sucrase: loaded the first time a graph meets JSX, not with the daemon. Read are static imports, re-exports and
// `import()` of a literal path; an `import()` of a path worked out as it runs is refused (importsOf).
// A path resolves as Node resolves it (relative, absolute or file:, symlinks followed to the file itself); were that no
// file, as a runtime guessing extensions would (`./helper` → helper.ts, helper/index.ts), so that whatever loads is in
// it. A file under node_modules imported by its path is a file like any other. A module imports nothing else but
// 'superego' and Node's built-ins: a package by name, or an alias (`#imports`), is resolved by what's around the
// module (a repo's node_modules, its package.json), none of which allowing vouches for, so the loader refuses it
// (profileImport). Not in it is what a module loads other than by import (createRequire, a worker, a file it reads):
// that's in its code, for whoever allows it to read.
//
// A file is read once per version of it on disk (its size, its times and its inode): a profile checked again unchanged
// costs a stat per file.
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { isBuiltin, stripTypeScriptTypes } from 'node:module'
import { isAbsolute, join, relative, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { importsOf, RpcError, UI_SHARED_MODULES } from '@superegotools/protocol'

/** The query parameter a module's version goes in. */
export const VERSION_PARAM = 'superego-v'

/** What a profile's code is written in: what's parsed for imports, and what in a profile's folder is a module that can run. */
export const CODE = /\.(?:[cm]?[jt]s|[jt]sx)$/
const EXTENSIONS = ['.ts', '.tsx', '.mts', '.js', '.mjs', '.jsx']

const isFile = (path: string) => { try { return statSync(path).isFile() } catch { return false } }
/** Whether `specifier` names a file by its path (relative, absolute or a file: URL), not a package or an alias. */
const isPath = (specifier: string) => /^(\.{0,2}\/|file:)/.test(specifier)

/** Whether `file` is inside `dir`. */
export const within = (dir: string, file: string) => { const path = relative(resolve(dir), file); return Boolean(path) && !path.startsWith('..') && !isAbsolute(path) }

/** A file as read, for the version of it on disk `stamp` names: a digest of its bytes, and (a module's, once asked) the specifiers it imports. */
type Read = { stamp: string; digest: string; imports?: string[] }
const reads = new Map<string, Read>()

/** Sucrase, for JSX: loaded by the first graph that meets a JSX module (readingJsx). */
let sucrase: typeof import('sucrase') | undefined
/** Met a JSX module before sucrase is loaded: readingJsx loads it and reads again. */
class JsxUnloaded extends RpcError {
  constructor(file: string) { super('invalid', `${file} is JSX, which Node doesn't run`) }
}

/**
 * A module whose code doesn't compile (its types, its JSX): nothing can run it, so nothing it imports runs through it.
 * What allowing vouches for (hashProfile) has its bytes and goes on; what loads it says why it doesn't.
 */
export class Uncompilable extends RpcError {
  readonly file: string
  readonly reason: string
  constructor(file: string, reason: string) {
    super('invalid', `${file}: can't read its imports: ${reason}`)
    this.file = file
    this.reason = reason
  }
}

/** A module as it runs: TypeScript's types stripped as Node strips them; JSX (the window's) as profileModule compiles it. */
function javascriptOf(file: string, source: string) {
  const jsx = /\.[jt]sx$/.test(file)
  if (jsx && !sucrase) throw new JsxUnloaded(file)
  try {
    if (jsx) {
      return sucrase!.transform(source, {
        transforms: [...(file.endsWith('.tsx') ? ['typescript' as const] : []), 'jsx'],
        // An import of values never used still loads, as Node's own type stripping keeps it.
        keepUnusedImports: true, jsxRuntime: 'automatic', production: true, filePath: file, disableESTransforms: true,
      }).code
    }
    return /\.[cm]?ts$/.test(file) ? stripTypeScriptTypes(source) : source
  } catch (error) {
    throw new Uncompilable(file, (error as Error).message)
  }
}

/** `file` as it is on disk now: read again only if it changed. */
function read(file: string): Read {
  const stat = statSync(file, { bigint: true })
  const stamp = `${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}:${stat.ino}`
  const known = reads.get(file)
  if (known?.stamp === stamp) return known
  const done = { stamp, digest: createHash('sha256').update(readFileSync(file)).digest('hex') }
  reads.set(file, done)
  return done
}

/** The specifiers `file` imports, as it is now: none but a module's. */
export function importsIn(file: string): string[] {
  const at = read(file)
  if (!CODE.test(file)) return []
  if (at.imports) return at.imports
  const bytes = readFileSync(file)
  if (createHash('sha256').update(bytes).digest('hex') !== at.digest) throw new RpcError('invalid', `${file} changed while reading its imports`)
  return at.imports = importsOf(javascriptOf(file, bytes.toString('utf8')), file).map((i) => i.specifier)
}

/** A digest of `file`'s bytes as they are now. */
export const digestOf = (file: string) => read(file).digest

/**
 * The file `specifier` names, imported from `from`, as Node resolves it (symlinks followed); were that no file, as a
 * runtime that guesses extensions would. None for a package or an alias, or a file that isn't there.
 */
export function resolveLocal(from: string, specifier: string): string | undefined {
  if (!isPath(specifier)) return undefined
  let base: string
  try { base = fileURLToPath(new URL(specifier, pathToFileURL(from))) } catch { return undefined }
  const found = [base, ...EXTENSIONS.map((ext) => base + ext), ...EXTENSIONS.map((ext) => resolve(base, `index${ext}`))].find(isFile)
  return found && realpathSync(found)
}

/**
 * The local files `entries` run: they, and every file they import, and those import, … each once (by its real path),
 * in the order first met. Throws where a module's imports can't be told (importsOf); with `skipUncompilable`, but for a
 * module that doesn't compile, which is in it with nothing it imports. `prior` replays one
 * file's old imports solely to verify a pending edit, never to authorize a load.
 */
export function graphNow(entries: string[], skipUncompilable = false, prior?: { file: string; imports: string[] }): string[] {
  const seen = new Set<string>()
  const visit = (file: string) => {
    if (seen.has(file)) return
    seen.add(file)
    let imports: string[]
    try {
      imports = prior?.file === file ? prior.imports : importsIn(file)
    } catch (error) {
      if (skipUncompilable && error instanceof Uncompilable) return
      throw error
    }
    for (const specifier of imports) {
      const imported = resolveLocal(file, specifier)
      if (imported) visit(imported)
    }
  }
  for (const entry of entries) visit(realpathSync(resolve(entry)))
  return [...seen]
}

/** A module's version: a hash of it and every local file it imports, by path and contents. */
function versionNow(file: string): string {
  const hash = createHash('sha256')
  for (const path of graphNow([file])) hash.update(path).update('\0').update(digestOf(path)).update('\0')
  return hash.digest('hex').slice(0, 16)
}

/** A verified save can introduce the first JSX file. Prepare before the session, not midway through verification. */
export async function prepareJsx() { sucrase ??= await import('sucrase') }

/** What `read` gives, loading sucrase first should it meet JSX. */
export async function readingJsx<T>(read: () => T): Promise<T> {
  try {
    return read()
  } catch (error) {
    if (!(error instanceof JsxUnloaded)) throw error
    await prepareJsx()
    return read()
  }
}

/**
 * The local files `entries` run: they, and every file they import, and those import, … each once (by its real path),
 * in the order first met. Throws where a module's imports can't be told (importsOf); with `skipUncompilable`, not for
 * a module that doesn't compile (what allowing vouches for: its bytes, as nothing runs what it imports).
 */
export const graphOf = (entries: string[], { skipUncompilable = false } = {}) => readingJsx(() => graphNow(entries, skipUncompilable))

/**
 * What keeps the profile UI module `entry` (a file) from loading in the window, if anything, as the window would meet
 * it: a module of its graph that doesn't compile or whose imports can't be told, an import by name of anything but
 * what the window gives (UI_SHARED_MODULES), by a path not relative, or of a file that isn't there. Its files are named
 * from `dir` (the profile's folder) where they're in it.
 */
export const uiProblem = (entry: string, dir: string) => readingJsx((): string | undefined => {
  const root = realpathSync(dir)
  const name = (file: string) => within(root, file) ? relative(root, file) : file
  const seen = new Set<string>()
  const visit = (file: string): string | undefined => {
    if (seen.has(file)) return undefined
    seen.add(file)
    for (const specifier of importsIn(file)) {
      if (UI_SHARED_MODULES.includes(specifier)) continue
      if (!specifier.startsWith('.')) return `${name(file)} imports '${specifier}': a profile's UI imports ${UI_SHARED_MODULES.map((m) => `'${m}'`).join(', ')} and files by their relative paths`
      const imported = resolveLocal(file, specifier)
      if (!imported) return `${name(file)} imports '${specifier}', which is no file`
      const problem = visit(imported)
      if (problem) return problem
    }
    return undefined
  }
  try {
    return visit(realpathSync(entry))
  } catch (error) {
    if (error instanceof JsxUnloaded) throw error
    if (error instanceof Uncompilable) return `${name(error.file)} doesn't compile: ${error.reason.replace(/^Error transforming \S+: /, '')}`
    return (error as Error).message.replaceAll(`${root}/`, '')
  }
})

/**
 * What the local files `entries` run import by name: packages and the like (`react`, `superego/ui`, `#imports`), each
 * once, as written. Throws where a module's imports can't be told (importsOf).
 */
export const packagesOf = (entries: string[]) => readingJsx(() => [...new Set(graphNow(entries).flatMap((file) => importsIn(file).filter((specifier) => !isPath(specifier))))])

/** A module's URL at its version now, for Node to load: its graph is what Node runs, so no JSX. */
export const versionedUrl = (file: string) => `${pathToFileURL(file).href}?${VERSION_PARAM}=${versionNow(file)}`

/** Whether `url` is a profile's module: loaded at its version (versionedUrl, profileImport). */
const versioned = (url: string | undefined) => Boolean(url?.startsWith('file:') && new URL(url).searchParams.has(VERSION_PARAM))

/** What a profile's modules may import by name: 'superego' (the daemon's API), and Node's built-ins. */
export const provided = (specifier: string) => specifier === 'superego' || isBuiltin(specifier)

/**
 * The URL a module loads by, `specifier` imported by `parent`, `resolve` being what Node resolves it to. A profile's
 * module (one at its version) imports 'superego', Node's built-ins, and the files of its graph by path, each at its
 * version now; any other import, a package or an alias (`#lib`), or a path that resolves to a file outside its graph,
 * is refused, before Node resolves it where it can: its code is in nothing allowing the profile vouched for. Any other
 * module's imports are left as Node resolves them.
 */
export function profileImport(specifier: string, parent: string | undefined, resolve: () => string): string {
  if (!versioned(parent) || provided(specifier)) return resolve()
  const from = realpathSync(fileURLToPath(parent!.replace(/[?#].*$/, '')))
  const refuse = (why: string) => new RpcError('invalid', `${from} imports '${specifier}', ${why}: a profile's modules import 'superego', Node's built-ins and files by their paths, nothing else`)
  if (!isPath(specifier)) throw refuse(specifier.startsWith('#') ? "an alias from a package.json's imports" : 'a package')
  const url = resolve()
  let file: string | undefined
  try { file = url.startsWith('file:') ? realpathSync(fileURLToPath(url.replace(/[?#].*$/, ''))) : undefined } catch { /* no file there: refused below */ }
  if (!file) throw refuse('which is no file')
  if (!importsIn(from).some((imported) => resolveLocal(from, imported) === file)) throw refuse(`which Node resolves to ${file}, not the file it names`)
  return versionedUrl(file)
}

/** The module `base` names, as the window asks for it: the file, else with .tsx, .ts, .jsx or .js, else its folder's index. */
export function moduleAt(base: string): string | undefined {
  const candidates = [base, ...['.tsx', '.ts', '.jsx', '.js'].map((ext) => `${base}${ext}`), ...['tsx', 'ts', 'jsx', 'js'].map((ext) => join(base, `index.${ext}`))]
  return candidates.find((p) => existsSync(p) && statSync(p).isFile())
}

/**
 * Why the UI entry `path` of the profile in `dir` can't load in the window, if it can't: outside the folder (a profile
 * lists only its own files, as its `extensions`; one of them may import it), not there, or a module of it that doesn't
 * compile or imports what a profile's UI can't (uiProblem).
 */
export async function uiEntryProblem(dir: string, path: string): Promise<string | undefined> {
  const base = resolve(dir, path)
  if (!within(dir, base)) return `${path} is outside its folder: list a file of its own that imports it (export { default } from '${path}')`
  const found = moduleAt(base)
  if (!found) return `${path} doesn't exist`
  return uiProblem(found, dir)
}
