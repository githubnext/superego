// git, daemon half: what changed in a thread's folder, by git, for the Changes pane. The files changed are listed whole
// (`git diff --raw --numstat`: how each changed and its counts, no patch), with what .gitattributes marks generated; a
// file's patch only as the pane scrolls to it (`git diff -- <path>`, a few files at a time); the whole diff only to
// group it by intent (`git.intents`, By intent in the pane, when the user asks). And what `@changes:<base>` names, for
// the agent (which changes, and how to read them).
import { lstat, readFile, readlink } from 'node:fs/promises'
import { isAbsolute, resolve, sep } from 'node:path'
import { arr, bool, obj, oneOf, opt, str } from '@earendil-works/pi-schema'
import { defineDaemonExtension, intentGrouper, intentModel } from '@superegotools/daemon'
import { RpcError, type IntentsAnswer } from '@superegotools/protocol'
import { gitIn, type Git } from './run.ts'
import {
  about, BASES, BASES_OF, DIFF, INTENTS, MAX_INTENTS_DIFF, MAX_PATCH, MENTION, PATCHES, type Base, type BaseChoice, type ChangedFile, type Changes, type FilePatch, type Patches,
} from './shared.ts'

/** How many files' patches are read at once. */
const AT_ONCE = 4
/** How many bytes git inspects for NUL to classify a file as binary. */
const BINARY_SNIFF = 8_000
const UNTRACKED_CACHE_LIMIT = 2_000

type UntrackedCache = Map<string, { stamp: string; additions: number; binary?: boolean }>

const untrackedIn = (git: Git) => git(['ls-files', '-z', '--others', '--exclude-standard']).then((out) => out.split('\0').filter(Boolean))

function safeUntrackedPath(cwd: string, rel: string): string | undefined {
  if (!rel || isAbsolute(rel)) return undefined
  const root = resolve(cwd)
  const full = resolve(root, rel)
  return full.startsWith(root.endsWith(sep) ? root : root + sep) ? full : undefined
}

function addedPatch(text: string): string | undefined {
  if (!text.length) return undefined
  const trailing = text.endsWith('\n')
  const lines = (trailing ? text.slice(0, -1) : text).split('\n')
  return `@@ -0,0 +1,${lines.length} @@\n${lines.map((l) => `+${l}`).join('\n')}${trailing ? '' : '\n\\ No newline at end of file'}`
}

function countLines(buf: Buffer): number {
  let lines = 0
  for (let i = 0; i < buf.length; i++) if (buf[i] === 0x0a) lines++
  return buf.length && buf[buf.length - 1] !== 0x0a ? lines + 1 : lines
}

async function readUntracked(
  cwd: string,
  rel: string,
  withPatch: boolean,
  cache?: UntrackedCache,
): Promise<{ additions: number; binary?: boolean; tooLarge?: boolean; patch?: string } | undefined> {
  const full = safeUntrackedPath(cwd, rel)
  if (!full) return undefined
  try {
    const info = await lstat(full)
    if (info.isSymbolicLink()) {
      const target = await readlink(full)
      return withPatch ? { additions: target.length ? 1 : 0, patch: addedPatch(target) } : { additions: target.length ? 1 : 0 }
    }
    if (!info.isFile()) { cache?.delete(full); return undefined }
    if (info.size === 0) { cache?.delete(full); return { additions: 0 } }
    if (info.size > MAX_PATCH) { cache?.delete(full); return { additions: 0, tooLarge: true } }
    const stamp = `${info.mtimeMs}:${info.ctimeMs}:${info.size}:${info.ino}`
    if (!withPatch && cache) {
      const hit = cache.get(full)
      if (hit?.stamp === stamp) {
        cache.delete(full)
        cache.set(full, hit)
        return hit.binary ? { additions: 0, binary: true } : { additions: hit.additions }
      }
    }
    const buf = await readFile(full)
    const binary = buf.subarray(0, BINARY_SNIFF).includes(0)
    const additions = binary ? 0 : countLines(buf)
    if (cache) {
      cache.delete(full)
      if (cache.size >= UNTRACKED_CACHE_LIMIT) cache.delete(cache.keys().next().value!)
      cache.set(full, { stamp, additions, ...(binary ? { binary: true } : {}) })
    }
    if (binary) return { additions: 0, binary: true }
    if (!withPatch) return { additions }
    const patch = addedPatch(buf.toString('utf8'))
    return patch && patch.length > MAX_PATCH ? { additions, tooLarge: true } : { additions, patch }
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'ENOENT' || code === 'EACCES' || code === 'EPERM') {
      if (code !== 'ENOENT') console.error(`git: reading untracked file ${rel} failed:`, error)
      cache?.delete(full)
      return undefined
    }
    throw error
  }
}

async function mapBounded<T, R>(items: readonly T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length)
  let next = 0
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    for (let i; (i = next++) < items.length;) results[i] = await fn(items[i]!)
  }))
  return results
}

/** A base a folder offers, with the commit it measures from. */
type Offered = BaseChoice & { ref: string }

/**
 * The bases `cwd` offers, each with the commit it measures from, its default first (since the branch left the default
 * branch, on any other branch; uncommitted, on the default branch); undefined when it isn't a git repository.
 */
async function offeredIn(git: Git): Promise<{ offered: Offered[]; fallback: Offered; head: boolean } | undefined> {
  // For what git may rightly not have (a HEAD before the first commit, an upstream, a merge base): undefined.
  const maybe = (args: string[]) => git(args).then((out) => out.trim() || undefined, () => undefined)
  if (await maybe(['rev-parse', '--is-inside-work-tree']) !== 'true') return undefined
  // Before the first commit, HEAD is nothing: the empty tree stands in for it, and there's no default branch to be off.
  const [head, current, upstream, found] = await Promise.all([
    maybe(['rev-parse', '--verify', '-q', 'HEAD']),
    maybe(['symbolic-ref', '--short', '-q', 'HEAD']),
    maybe(['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}']),
    defaultBranch(maybe),
  ])
  const start = head ?? (await git(['hash-object', '-t', 'tree', '/dev/null'])).trim()
  const main = head ? found : undefined
  // Each base offered, with the commit it measures from.
  const since = async (base: Base, branch: string | undefined) => {
    const ref = head && branch && await maybe(['merge-base', 'HEAD', branch])
    return ref ? [{ base, branch: branch!, ref }] : []
  }
  const offered: Offered[] = [{ base: 'uncommitted', ref: start }, { base: 'staged', ref: start }, ...(await Promise.all([
    main && current !== main.name ? since('branch', main.ref) : [],
    upstream !== main?.ref ? since('upstream', upstream) : [],
  ])).flat()]
  return { offered, fallback: offered.find((o) => o.base === 'branch') ?? offered[0]!, head: Boolean(head) }
}

/**
 * The changes in `cwd` from `asked`, or from the folder's default base when it doesn't offer that one (or none is
 * asked): since the branch left the default branch, on any other branch; uncommitted, on the default branch. Listed,
 * without their patches.
 */
export async function changesIn(cwd: string, asked?: Base, untrackedCache?: UntrackedCache): Promise<Changes> {
  const git = gitIn(cwd)
  const found = await offeredIn(git)
  if (!found) return { repo: false }
  const { base, ref } = found.offered.find((o) => o.base === asked) ?? found.fallback
  const bases = found.offered.map(({ ref: _ref, ...choice }): BaseChoice => choice)
  const [listed, untracked] = await Promise.all([
    git(['diff', ...(base === 'staged' ? ['--cached'] : []), '-z', '-M', '--raw', '--numstat', '--no-color', '--no-ext-diff', ref]),
    base === 'staged' ? [] : untrackedIn(git),
  ])
  const files = readListing(listed)
  if (untracked.length) {
    const seen = new Set(files.map((f) => f.path))
    const fresh = untracked.filter((path) => !seen.has(path))
    const measured = await mapBounded(fresh, AT_ONCE, async (path) => ({ path, info: await readUntracked(cwd, path, false, untrackedCache) }))
    for (const { path, info } of measured) {
      if (!info) continue
      files.push({
        path, change: 'added', untracked: true, additions: info.additions, deletions: 0,
        ...(info.binary ? { binary: true } : {}),
      })
    }
  }
  if (files.length) {
    const generated = await git(['check-attr', '-z', '--stdin', 'linguist-generated'], files.map((f) => f.path).join('\0') + '\0').then(readGenerated, (error: unknown) => {
      // The files are listed all the same, none of them marked generated.
      console.error('git: reading which files are generated failed:', error)
      return new Set<string>()
    })
    for (const file of files) if (generated.has(file.path)) file.generated = true
  }
  const additions = files.reduce((sum, f) => sum + f.additions, 0)
  const deletions = files.reduce((sum, f) => sum + f.deletions, 0)
  return { repo: true, base, ref, files, additions, deletions, untracked, bases }
}

/**
 * What `@changes:<base>` names in `cwd`, for the agent: which changes, and the git command that reads them (from the
 * commit the base measures from, as it is now). Undefined when the folder doesn't offer that base.
 */
export async function changesMention(cwd: string, base: string): Promise<string | undefined> {
  const found = await offeredIn(gitIn(cwd))
  const choice = found?.offered.find((o) => o.base === base)
  if (!found || !choice) return undefined
  const q = (command: string) => `\`${command}\``
  const untracked = ` and ${q('git ls-files --others --exclude-standard')} for the files not tracked yet`
  switch (choice.base) {
    case 'staged': return `the staged changes in this thread's folder (the index against HEAD). Read them with ${q('git diff --cached')} there.`
    case 'uncommitted': return `the uncommitted changes in this thread's folder (the working tree against HEAD). Read them with ${q(`git diff ${found.head ? 'HEAD' : choice.ref}`)} there,${untracked}.`
    default: return `the changes in this thread's folder since it left ${choice.branch} (the working tree against their merge base, ${choice.ref.slice(0, 12)}). Read them with ${q(`git diff ${choice.ref}`)} there,${untracked}.`
  }
}

const CHANGE: Record<string, ChangedFile['change']> = { A: 'added', D: 'removed', M: 'modified', R: 'renamed', C: 'copied', T: 'changed', U: 'changed' }

/**
 * `git diff -z --raw --numstat`'s output read into files: first a raw record each (`:<modes> <ids> <status>`, its path,
 * and for a rename or copy its old path first), then a count each (`<added>\t<removed>\t<path>`, or for a rename
 * `<added>\t<removed>\t` then both paths; `-` for a binary file's).
 */
export function readListing(out: string): ChangedFile[] {
  const parts = out.split('\0')
  const files: ChangedFile[] = []
  const by = new Map<string, ChangedFile>()
  let i = 0
  while (i < parts.length && parts[i]!.startsWith(':')) {
    const letter = parts[i]!.split(' ').at(-1)![0]!
    const moved = letter === 'R' || letter === 'C'
    const file: ChangedFile = moved
      ? { path: parts[i + 2]!, previous: parts[i + 1]!, change: CHANGE[letter]!, additions: 0, deletions: 0 }
      : { path: parts[i + 1]!, change: CHANGE[letter] ?? 'changed', additions: 0, deletions: 0 }
    files.push(file)
    by.set(file.path, file)
    i += moved ? 3 : 2
  }
  while (i < parts.length && parts[i]) {
    const [added, removed, path] = parts[i]!.split('\t')
    const at = path ? path : parts[i + 2]
    i += path ? 1 : 3
    const file = at === undefined ? undefined : by.get(at)
    if (!file) continue
    if (added === '-') file.binary = true
    file.additions = Number(added) || 0
    file.deletions = Number(removed) || 0
  }
  return files
}

/** `git check-attr -z linguist-generated`'s answer: the paths it's set for (`<path>\0<attribute>\0<value>\0` each). */
function readGenerated(out: string) {
  const parts = out.split('\0')
  const on = new Set<string>()
  for (let i = 0; i + 2 < parts.length; i += 3) if (!['unspecified', 'unset', 'false'].includes(parts[i + 2]!)) on.add(parts[i]!)
  return on
}

/**
 * The whole diff of the changes in `cwd` from `asked` (or the folder's default base, as `changesIn` picks it), for
 * grouping by intent. Refused past `MAX_INTENTS_DIFF` characters, or when it isn't a git repository.
 */
export async function wholeDiffIn(cwd: string, asked?: Base): Promise<string> {
  const git = gitIn(cwd)
  const found = await offeredIn(git)
  if (!found) throw new RpcError('invalid', `${cwd} isn't a git repository`)
  const { base, ref } = found.offered.find((o) => o.base === asked) ?? found.fallback
  let diff: string
  try {
    diff = await git(['diff', ...(base === 'staged' ? ['--cached'] : []), '-M', '--no-color', '--no-ext-diff', ref])
  } catch (error) {
    if ((error as { code?: unknown }).code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') throw new RpcError('invalid', 'These changes are too large to group by intent')
    throw error
  }
  if (diff.length > MAX_INTENTS_DIFF) throw new RpcError('invalid', 'These changes are too large to group by intent')
  if (base !== 'staged') {
    const untracked = await untrackedIn(git)
    if (untracked.length) {
      const parts: string[] = diff ? [diff.replace(/\n$/, '')] : []
      let total = diff.length
      const read = await mapBounded(untracked, AT_ONCE, async (path) => ({ path, info: await readUntracked(cwd, path, true) }))
      for (const { path, info } of read) {
        if (!info?.patch) continue
        const block = `diff --git a/${path} b/${path}\nnew file mode 100644\n--- /dev/null\n+++ b/${path}\n${info.patch}`
        total += block.length + 1
        if (total > MAX_INTENTS_DIFF) throw new RpcError('invalid', 'These changes are too large to group by intent')
        parts.push(block)
      }
      diff = parts.length ? `${parts.join('\n')}\n` : ''
    }
  }
  return diff
}

/** The patches of `files` of the changes from `base` against `ref`: each file's hunks, a few files read at once. */
export async function patchesIn(cwd: string, base: Base, ref: string, files: { path: string; previous?: string; untracked?: boolean }[]): Promise<Patches> {
  const git = gitIn(cwd)
  const one = async ({ path, previous, untracked }: { path: string; previous?: string; untracked?: boolean }): Promise<FilePatch> => {
    if (untracked) {
      const info = base === 'staged' ? undefined : await readUntracked(cwd, path, true)
      return info?.tooLarge ? { tooLarge: true } : info?.patch ? { patch: info.patch } : {}
    }
    const was = previous && previous !== path ? { previous } : {}
    let out: string
    try {
      out = await git(['diff', ...(base === 'staged' ? ['--cached'] : []), '-M', '--no-color', '--no-ext-diff', ref, '--', ...(previous && previous !== path ? [previous] : []), path])
    } catch (error) {
      if ((error as { code?: unknown }).code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') return { ...was, tooLarge: true }
      throw error
    }
    // Its hunks, from the first `@@`: none for a binary file, or one whose text didn't change (a mode, a rename).
    const at = out.startsWith('@@') ? 0 : out.indexOf('\n@@') + 1
    if (at === 0 && !out.startsWith('@@')) return was
    const patch = out.slice(at).replace(/\n$/, '')
    return patch.length > MAX_PATCH ? { ...was, tooLarge: true } : { ...was, patch }
  }
  return { patches: await mapBounded(files, AT_ONCE, one) }
}

/**
 * The repository's default branch: the one origin's HEAD names, else main or master; by its name, and the ref to measure
 * from (the local branch, or origin's when there's none here).
 */
async function defaultBranch(maybe: (args: string[]) => Promise<string | undefined>) {
  const origin = await maybe(['symbolic-ref', '--short', '-q', 'refs/remotes/origin/HEAD'])
  for (const name of origin ? [origin.replace(/^origin\//, '')] : ['main', 'master']) {
    if (await maybe(['rev-parse', '--verify', '-q', `refs/heads/${name}`])) return { name, ref: name }
    if (await maybe(['rev-parse', '--verify', '-q', `refs/remotes/origin/${name}`])) return { name, ref: `origin/${name}` }
  }
  return undefined
}

/**
 * Runs one at a time by key, each asked while one runs sharing the next: never two at once (two gits reading a huge
 * folder only slow each other), yet every answer begun after it was asked (a listing begun before a change can miss it).
 */
export function oneAtATime<T>() {
  const lanes = new Map<string, { running: Promise<T>; next?: Promise<T> }>()
  const begin = (key: string, run: () => Promise<T>) => {
    const running = run()
    lanes.set(key, { running })
    const end = () => { if (lanes.get(key)?.running === running) lanes.delete(key) }
    running.then(end, end)
    return running
  }
  return (key: string, run: () => Promise<T>): Promise<T> => {
    const lane = lanes.get(key)
    if (!lane) return begin(key, run)
    // The one running failing is its askers' to hear; the next runs all the same.
    return lane.next ??= lane.running.then(() => begin(key, run), () => begin(key, run))
  }
}

export default defineDaemonExtension({
  ...about,
  setup(superego) {
    const listing = oneAtATime<Changes>()
    const untrackedCache: UntrackedCache = new Map()
    superego.method(DIFF, async ({ thread, base }) => {
      const { cwd } = await superego.threads.get(thread)
      return listing(`${cwd}\0${base ?? ''}`, () => changesIn(cwd, base, untrackedCache))
    }, {
      params: obj({ thread: str(), base: opt(oneOf(BASES)) }),
    })
    superego.method(PATCHES, async ({ thread, base, ref, files }) => patchesIn((await superego.threads.get(thread)).cwd, base, ref, files), {
      // `ref` is a commit (or the empty tree), by its id: never an option or a range.
      params: obj({ thread: str(), base: oneOf(BASES), ref: str({ pattern: '^[0-9a-f]{40,64}$' }), files: arr(obj({ path: str({ minLength: 1 }), previous: opt(str({ minLength: 1 })), untracked: opt(bool()) }), { maxItems: 50 }) }),
    })
    superego.method(BASES_OF, async ({ thread }): Promise<BaseChoice[]> => {
      const found = await offeredIn(gitIn((await superego.threads.get(thread)).cwd))
      return found?.offered.map(({ ref: _ref, ...choice }) => choice) ?? []
    }, { params: obj({ thread: str() }) })
    // Grouped by the thread's model, only when the user says to (`group`); else a grouping kept for the diff, or none.
    // The whole diff is read for it (the list above never reads it), one at a time for a folder and base.
    const intents = intentGrouper({ complete: (request) => superego.complete(request), dir: superego.dir })
    const reading = oneAtATime<string>()
    superego.method(INTENTS, async ({ thread: id, base, group }): Promise<IntentsAnswer> => {
      const thread = await superego.threads.get(id)
      const diff = await reading(`${thread.cwd}\0${base ?? ''}`, () => wholeDiffIn(thread.cwd, base))
      return intents.group({ diff, model: intentModel(thread), thread: id, group: group === true, signal: superego.signal })
    }, { params: obj({ thread: str(), base: opt(oneOf(BASES)), group: opt(bool()) }) })
    superego.mention(MENTION, ({ id, thread }) => changesMention(thread.cwd, id), { noun: 'diff' })
  },
})
