// git, daemon half: what changed in a thread's folder, by git, for the Changes pane. The files changed are listed whole
// (`git diff --raw --numstat`: how each changed and its counts, no patch), with what .gitattributes marks generated; a
// file's patch only as the pane scrolls to it (`git diff -- <path>`, a few files at a time); the whole diff only to
// group it by intent (`git.intents`, By intent in the pane, when the user asks). And what `@changes:<base>` names, for
// the agent (which changes, and how to read them).
import { execFile } from 'node:child_process'
import { arr, bool, obj, oneOf, opt, str } from '@earendil-works/pi-schema'
import { defineDaemonExtension, intentGrouper, intentModel } from '@superegotools/daemon'
import { RpcError, type IntentsAnswer } from '@superegotools/protocol'
import {
  about, BASES, BASES_OF, BRANCH, DIFF, INTENTS, MAX_INTENTS_DIFF, MAX_PATCH, MENTION, PATCHES, type Base, type BaseChoice, type BranchStatus, type ChangedFile, type Changes, type FilePatch, type Patches,
} from './shared.ts'

/** How much a git command may print: past it, it fails (a patch past it is too large to show). */
const MAX_OUTPUT = 64 * 1024 * 1024
/** How many files' patches are read at once. */
const AT_ONCE = 4

/** A base a folder offers, with the commit it measures from. */
type Offered = BaseChoice & { ref: string }
type Git = (args: string[], input?: string) => Promise<string>

/** git in `cwd`, its paths taken literally (a `*` in a name is a `*`), its output as text; `input` written to it. */
function gitIn(cwd: string): Git {
  return (args, input) => new Promise<string>((done, fail) => {
    const child = execFile('git', ['--literal-pathspecs', '-C', cwd, ...args], { maxBuffer: MAX_OUTPUT }, (error, out) => error ? fail(error) : done(out))
    if (input !== undefined) child.stdin!.end(input)
  })
}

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

/** The branch `cwd` is on and how it stands against the one it tracks (`BranchStatus`); null outside a git repository. */
export async function branchIn(cwd: string): Promise<BranchStatus | null> {
  const git = gitIn(cwd)
  const maybe = (args: string[]) => git(args).then((out) => out.trim() || undefined, () => undefined)
  if (await maybe(['rev-parse', '--is-inside-work-tree']) !== 'true') return null
  const [branch, upstream] = await Promise.all([
    maybe(['symbolic-ref', '--short', '-q', 'HEAD']),
    maybe(['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}']),
  ])
  const counts = upstream ? (await maybe(['rev-list', '--left-right', '--count', 'HEAD...@{u}']))?.split(/\s+/).map(Number) : undefined
  return { ...(branch ? { branch } : {}), ...(upstream ? { upstream } : {}), ahead: counts?.[0] || 0, behind: counts?.[1] || 0 }
}

/**
 * The changes in `cwd` from `asked`, or from the folder's default base when it doesn't offer that one (or none is
 * asked): since the branch left the default branch, on any other branch; uncommitted, on the default branch. Listed,
 * without their patches.
 */
export async function changesIn(cwd: string, asked?: Base): Promise<Changes> {
  const git = gitIn(cwd)
  const found = await offeredIn(git)
  if (!found) return { repo: false }
  const { base, ref } = found.offered.find((o) => o.base === asked) ?? found.fallback
  const bases = found.offered.map(({ ref: _ref, ...choice }): BaseChoice => choice)
  const [listed, untracked] = await Promise.all([
    git(['diff', ...(base === 'staged' ? ['--cached'] : []), '-z', '-M', '--raw', '--numstat', '--no-color', '--no-ext-diff', ref]),
    base === 'staged' ? [] : git(['ls-files', '-z', '--others', '--exclude-standard']).then((out) => out.split('\0').filter(Boolean)),
  ])
  const files = readListing(listed)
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
  return diff
}

/** The patches of `files` of the changes from `base` against `ref`: each file's hunks, a few files read at once. */
export async function patchesIn(cwd: string, base: Base, ref: string, files: { path: string; previous?: string }[]): Promise<Patches> {
  const git = gitIn(cwd)
  const one = async ({ path, previous }: { path: string; previous?: string }): Promise<FilePatch> => {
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
  const patches: FilePatch[] = new Array(files.length)
  let next = 0
  await Promise.all(Array.from({ length: Math.min(AT_ONCE, files.length) }, async () => {
    for (let i; (i = next++) < files.length;) patches[i] = await one(files[i]!)
  }))
  return { patches }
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
    superego.method(DIFF, async ({ thread, base }) => {
      const { cwd } = await superego.threads.get(thread)
      return listing(`${cwd}\0${base ?? ''}`, () => changesIn(cwd, base))
    }, {
      params: obj({ thread: str(), base: opt(oneOf(BASES)) }),
    })
    superego.method(PATCHES, async ({ thread, base, ref, files }) => patchesIn((await superego.threads.get(thread)).cwd, base, ref, files), {
      // `ref` is a commit (or the empty tree), by its id: never an option or a range.
      params: obj({ thread: str(), base: oneOf(BASES), ref: str({ pattern: '^[0-9a-f]{40,64}$' }), files: arr(obj({ path: str({ minLength: 1 }), previous: opt(str({ minLength: 1 })) }), { maxItems: 50 }) }),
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
    // A project's branch, for its page: its first folder here (its main checkout).
    superego.method(BRANCH, async ({ project }) => {
      const [path] = superego.projects.get(project).paths
      return path ? branchIn(path) : null
    }, { params: obj({ project: str() }) })
    superego.mention(MENTION, ({ id, thread }) => changesMention(thread.cwd, id), { noun: 'diff' })
  },
})
