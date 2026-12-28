// The kit's diffs, what's drawn: a list of changed files, and each file's patch as it's fetched. A pane that shows
// changes (git's Changes, a pull request's Files) gives the list, a page at a time or whole (`set`, `append`), and a way
// to fetch a few files' patches; `DiffFiles` asks for the patches of only the files on screen that are to show, once
// scrolling rests on them (or one is asked for), and keeps what came. Drawing it is the lazily loaded list.tsx's, by way
// of `DiffFilesView` (view.tsx). Lockfiles, generated files and large diffs are folded until asked for. What a change
// amounts to is its core files': tests, lockfiles and generated files (`diffKind`) are counted apart (`diffSize`), and
// where a pane says so (Changes, the kit's `Diff`) listed after the rest, folded (`coreFirst`, `foldedApart`). Docs and
// config are core files too, listed after the source.
// No React and no @pierre/diffs here: what's loaded with the window stays small.

/** How a file changed. */
export type FileChange = 'added' | 'removed' | 'modified' | 'renamed' | 'copied' | 'changed'

/** How a file changed, in a letter. */
export const CHANGE_LETTER: Record<FileChange, string> = { added: 'A', removed: 'D', renamed: 'R', copied: 'C', modified: 'M', changed: 'M' }

/**
 * A changed file as listed, before its patch is fetched: its path (and `previous`, before a rename, when the list knows
 * it), how it changed, the lines it adds and removes, and whether the repository marks it generated
 * (`linguist-generated`). `uncounted`: its lines weren't counted as it was listed (that takes reading it); its patch says.
 */
export type DiffEntry = { path: string; previous?: string; change: FileChange; additions: number; deletions: number; generated?: boolean; uncounted?: boolean }

/**
 * A file's patch: its hunks only (from its first `@@`), without git's head. None when there's none to show (a binary
 * file, a rename without changes; `note` says which, where it's known), or when it's too large to send (`tooLarge`).
 * `previous`: its path before a rename. `additions`: the lines an `uncounted` file adds.
 */
export type DiffPatch = { patch?: string; previous?: string; tooLarge?: boolean; note?: string; additions?: number }

/** A file's patch as fetched, or why it couldn't be; `open`: shown or folded by the user (else as `folded` says). */
export type FileState = { patch?: DiffPatch; stale?: boolean; loading?: boolean; error?: string; open?: boolean; version: number }

/** What changed: the list (its files, or what's said of it), or one file's state. */
export type DiffChange = { kind: 'list' } | { kind: 'file'; index: number }

/**
 * Fetches the patches of `files` (a chunk of the list, from index `from`): one for each, in order, or undefined where
 * none came. All undefined (rather than an array): nothing to show now (the list it's of is gone), said by whoever
 * fetches. `asked`: by the user, not merely scrolled to.
 */
export type PatchFetcher<F extends DiffEntry> = (from: number, files: F[], asked: boolean) => Promise<(DiffPatch | undefined)[] | undefined>

/** Over this many lines added and removed, a file's diff is folded until asked for. */
export const LARGE_DIFF = 800

// ── What a change amounts to ─────────────────────────────────────────────────────────────────────────────────────────
/** What a changed file is: the change itself (`core`), or what comes with it: a test, a lockfile, a generated file. */
export type DiffKind = 'core' | 'test' | 'lockfile' | 'generated'

/** Lockfiles, by name: what a package manager writes. */
const LOCKFILE = /(^|\/)(pnpm-lock\.yaml|package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|bun\.lockb?|Cargo\.lock|Gemfile\.lock|composer\.lock|poetry\.lock|Pipfile\.lock|uv\.lock|go\.sum|flake\.lock|mix\.lock|pubspec\.lock|Podfile\.lock|packages\.lock\.json|[^/]*\.lock)$/
/** Generated: minified and bundled code, source maps, `*.generated.*`, snapshots, and what's built into `dist/`. */
const GENERATED = /\.min\.[^/]+$|[.-]bundle\.js$|\.(js|mjs|cjs|css)\.map$|\.generated\.[^/]+$|\.snap$|(^|\/)(__snapshots__|dist)\//
/** Tests: `*.test.*` and `*.spec.*`, what's in a `test/`, `tests/` or `__tests__/` folder, Go's and Python's by name. */
const TEST = /\.(test|spec)\.[^/]+$|(^|\/)(__tests__|tests?)\/|_test\.go$|(^|\/)test_[^/]*\.py$|_test\.py$|_spec\.rb$/
/** Docs and config, by name rather than folder (code in `docs/` is code): `*.md`, `*.json`, `*.config.*`, dotfiles, README, Dockerfile… */
const DOCS_OR_CONFIG = /\.(mdx?|txt|rst|jsonc?|ya?ml|toml|ini|cfg|conf)$|\.config\.[cm]?[jt]s$|(^|\/)(\.[^/]+|README|CHANGELOG|LICENSE|CONTRIBUTING|CODEOWNERS|Makefile|Dockerfile(\.[^/]+)?)$/i

/** What a file is, by its path; `generated`: marked so otherwise (a .gitattributes' `linguist-generated`). */
export function diffKind(path: string, generated = false): DiffKind {
  if (LOCKFILE.test(path)) return 'lockfile'
  if (generated || GENERATED.test(path)) return 'generated'
  if (TEST.test(path)) return 'test'
  return 'core'
}

/** How many files, adding and removing how many lines. */
export type DiffCount = { files: number; additions: number; deletions: number }
/** A change's size, kind by kind: its core files' apart from the tests, lockfiles and generated files that come with it. */
export type DiffSize = Record<DiffKind, DiffCount>
/** The kinds counted apart from the core, in the order they're named (and listed, after the core). */
export const SECONDARY = ['test', 'lockfile', 'generated'] as const satisfies readonly DiffKind[]

const none = (): DiffCount => ({ files: 0, additions: 0, deletions: 0 })
const plus = (a: DiffCount, b: DiffCount): DiffCount => ({ files: a.files + b.files, additions: a.additions + b.additions, deletions: a.deletions + b.deletions })

/** The size of a change of `files`, each counted as its kind (`diffKind`). */
export function diffSize(files: Iterable<Pick<DiffEntry, 'path' | 'additions' | 'deletions' | 'generated'>>): DiffSize {
  const size: DiffSize = { core: none(), test: none(), lockfile: none(), generated: none() }
  for (const file of files) {
    const kind = diffKind(file.path, file.generated)
    size[kind] = plus(size[kind], { files: 1, additions: file.additions, deletions: file.deletions })
  }
  return size
}
/** What the tests, lockfiles and generated files of a change add up to. */
export const secondary = (size: DiffSize) => SECONDARY.reduce((sum, kind) => plus(sum, size[kind]), none())

const signed = ({ additions, deletions }: DiffCount) => `+${additions.toLocaleString('en-US')} −${deletions.toLocaleString('en-US')}`
const NOUN: Record<(typeof SECONDARY)[number], [string, string]> = { test: ['test file', 'test files'], lockfile: ['lockfile', 'lockfiles'], generated: ['generated file', 'generated files'] }

/**
 * A change's size in words, its core first: "Core changes: +84 −19 · Excluded: 4 test files (+610 −42), 1 lockfile
 * (+1,240 −310)"; with no core lines, what it is instead. None when nothing's counted apart (its +N −N says it all).
 */
export function describeSize(size: DiffSize): string | undefined {
  const apart = SECONDARY.filter((kind) => size[kind].files > 0)
  if (!apart.length) return undefined
  const parts = apart.map((kind) => `${size[kind].files} ${NOUN[kind][size[kind].files === 1 ? 0 : 1]} (${signed(size[kind])})`).join(', ')
  return size.core.additions || size.core.deletions ? `Core changes: ${signed(size.core)} · Excluded: ${parts}` : `No core changes, only ${parts}`
}

/**
 * `files` in the order they're reviewed: source, then docs and config, then the tests, lockfiles and generated files,
 * each in its own order.
 */
export function coreFirst<F extends Pick<DiffEntry, 'path' | 'generated'>>(files: readonly F[]): F[] {
  const order = ['source', 'docs or config', ...SECONDARY] as const
  const groups = files.map(({ path, generated }) => {
    const kind = diffKind(path, generated)
    return kind !== 'core' ? kind : DOCS_OR_CONFIG.test(path) ? 'docs or config' : 'source'
  })
  return order.flatMap((group) => files.filter((_, i) => groups[i] === group))
}

// ── Folded until asked for ───────────────────────────────────────────────────────────────────────────────────────────
/** Why a file's diff is folded until the user asks for it (none: shown as it's scrolled to). */
export type FoldReason = 'test' | 'lockfile' | 'generated' | 'large'

/**
 * Why a file's diff is folded until asked for: a lockfile, generated (by its name, or its .gitattributes says so), or
 * large. Tests aren't: they're read.
 */
export function folded(file: Pick<DiffEntry, 'path' | 'additions' | 'deletions' | 'generated'>): FoldReason | undefined {
  const kind = diffKind(file.path, file.generated)
  if (kind === 'lockfile' || kind === 'generated') return kind
  if (file.additions + file.deletions > LARGE_DIFF) return 'large'
  return undefined
}

/** Why a file's diff is folded where what comes with the change is drawn apart (`coreFirst`): as `folded`, and tests too. */
export const foldedApart = (file: Pick<DiffEntry, 'path' | 'additions' | 'deletions' | 'generated'>): FoldReason | undefined =>
  folded(file) ?? (diffKind(file.path, file.generated) === 'test' ? 'test' : undefined)

/** How long scrolling rests before the patches of the files shown are fetched: none for files merely scrolled past. */
const SETTLE = 150

/**
 * A list of changed files and their patches as fetched so far. Told which files' rows are on screen (`seen`), it
 * fetches the patches of those to be shown, `chunk` files at a time, `atOnce` chunks at once; told to open one, that
 * one's now. A list given again (`set`: the same changes, looked at afresh) keeps what each file had by its path, its
 * patch (and the count it gave, where the list has none) shown until it's fetched again as it's seen, folded or not.
 */
export class DiffFiles<F extends DiffEntry = DiffEntry> {
  files: F[] = []
  /** What the list is of (a commit, a look at a folder): with a file's path, what its diff is cached by. */
  key = ''
  /** Bumped as the list is given again: what was fetched for the one before is dropped. */
  generation = 0
  private states: FileState[] = []
  private at = new Map<string, number>()
  private shown = new Set<string>()
  private wanted = new Set<number>()
  private fetching = new Set<string>()
  private timer: ReturnType<typeof setTimeout> | undefined
  private listeners = new Set<(change: DiffChange) => void>()
  private closed = false
  private readonly fetch: PatchFetcher<F>
  private readonly chunk: number
  private readonly atOnce: number
  private readonly missing: string
  private readonly fold: (file: F) => FoldReason | undefined

  /**
   * `missing`: what a file says when its patch didn't come with the others'. `fold`: why a file is folded until asked
   * for (`folded`, by default; `foldedApart` to fold tests too).
   */
  constructor(fetch: PatchFetcher<F>, { chunk = 10, atOnce = 2, missing = "Its diff didn't come", fold = folded }: { chunk?: number; atOnce?: number; missing?: string; fold?(file: F): FoldReason | undefined } = {}) {
    this.fetch = fetch
    this.chunk = chunk
    this.atOnce = atOnce
    this.missing = missing
    this.fold = fold
  }

  subscribe(listener: (change: DiffChange) => void) {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }
  private emit(change: DiffChange) { for (const l of this.listeners) l(change) }
  /** Shown again (React may unmount and mount it again at once), or not anymore: what comes then is dropped. */
  resume() { this.closed = false }
  close() { this.closed = true; clearTimeout(this.timer) }

  /** The list, given whole: a file it had before keeps whether it's shown, and its patch until it's fetched again. */
  set(files: F[], key: string) {
    const before = new Map(this.files.map((f, i) => [f.path, this.states[i]] as const))
    this.generation++
    this.files = files
    this.key = key
    this.at = new Map(files.map((f, i) => [f.path, i]))
    this.states = files.map((f) => {
      const was = before.get(f.path)
      if (!was) return { version: 0 }
      return { version: was.version + 1, ...(was.open !== undefined ? { open: was.open } : {}), ...(was.patch ? { patch: was.patch, stale: true } : {}) }
    })
    this.wanted.clear()
    this.emit({ kind: 'list' })
    if (this.shown.size) this.soon()
  }
  /** More of the list: the files after those listed. */
  append(files: F[], key = this.key) {
    for (const [j, f] of files.entries()) this.at.set(f.path, this.files.length + j)
    this.files = [...this.files, ...files]
    this.key = key
    this.emit({ kind: 'list' })
  }
  /** Something said of the list changed (its count, a failure): told to whoever draws it. */
  listChanged() { this.emit({ kind: 'list' }) }

  /** Where a file is in the list, by its path. */
  indexOf(path: string) { return this.at.get(path) ?? -1 }
  state(index: number): FileState { return this.states[index] ??= { version: 0 } }
  private change(index: number, next: Partial<FileState>) {
    const was = this.state(index)
    this.states[index] = { ...was, ...next, version: was.version + 1 }
    this.emit({ kind: 'file', index })
  }
  /** The lines a file adds and removes; undefined while nobody has counted them (`uncounted`, its patch not here). */
  counts(index: number): Pick<DiffEntry, 'additions' | 'deletions'> | undefined {
    const file = this.files[index]
    if (!file?.uncounted) return file
    const additions = this.state(index).patch?.additions
    return additions === undefined ? undefined : { additions, deletions: 0 }
  }
  /** Why a file's diff is folded until asked for (none: it shows). */
  why(index: number) { const file = this.files[index]; return file && this.fold({ ...file, ...this.counts(index) }) }
  /** Whether a file's diff shows: as the user left it, else unless it's folded until asked for. */
  open(index: number) { return this.state(index).open ?? !this.why(index) }

  /** The files whose rows are on screen now, in the list's order. */
  onScreen(): string[] { return this.files.flatMap((f) => this.shown.has(f.path) ? [f.path] : []) }

  /** A file's row is on screen (or not anymore): its patch fetched once scrolling rests there, if the row needs it. */
  seen(path: string, on: boolean) {
    if (on) this.shown.add(path); else this.shown.delete(path)
    if (on && this.needs(this.indexOf(path))) this.soon()
  }
  /**
   * Whether a file's patch is to be fetched: its row draws from one (its diff; folded, the count the last one gave), and
   * has none or a stale one.
   */
  private needs(index: number) {
    const file = this.files[index]
    if (!file) return false
    const s = this.state(index)
    const draws = this.open(index) || Boolean(file.uncounted && s.patch)
    return draws && (!s.patch || Boolean(s.stale)) && !s.loading && !s.error
  }
  private soon() {
    clearTimeout(this.timer)
    this.timer = setTimeout(() => {
      for (const path of this.shown) {
        const index = this.indexOf(path)
        if (this.needs(index)) this.wanted.add(Math.floor(index / this.chunk))
      }
      this.pump(false)
    }, SETTLE)
  }

  /** Show or fold a file's diff; shown, its patch fetched now. */
  toggle(index: number, open = !this.open(index)) {
    this.change(index, { open })
    if (open && this.needs(index)) { this.wanted.add(Math.floor(index / this.chunk)); this.pump(true) }
  }
  /** Ask again for a file's patch that failed. */
  retry(index: number) {
    this.change(index, { error: undefined })
    this.wanted.add(Math.floor(index / this.chunk))
    this.pump(true)
  }

  private pump(asked: boolean) {
    for (const chunk of this.wanted) {
      if (this.fetching.size >= this.atOnce) return
      this.wanted.delete(chunk)
      if (!this.fetching.has(`${this.generation}/${chunk}`)) void this.fetchChunk(chunk, asked)
    }
  }
  private async fetchChunk(chunk: number, asked: boolean) {
    const generation = this.generation
    const id = `${generation}/${chunk}`
    this.fetching.add(id)
    const from = chunk * this.chunk
    const files = this.files.slice(from, from + this.chunk)
    // Those it's fetched for: none yet, or one kept from before, shown until the new one's here.
    const indexes = files.map((_, j) => from + j).filter((i) => !this.state(i).patch || this.state(i).stale)
    for (const i of indexes) this.change(i, { loading: true })
    try {
      const got = await this.fetch(from, files, asked)
      if (this.closed || generation !== this.generation) return
      for (const i of indexes) {
        const was = this.state(i)
        const patch = got?.[i - from]
        if (!got) this.change(i, { loading: false })
        else if (patch) this.change(i, { loading: false, stale: false, patch: was.patch && samePatch(was.patch, patch) ? was.patch : patch })
        else {
          // One left out: said (else it's asked for again each time it's scrolled to), to ask again.
          console.error(`diffs: no patch came for ${this.files[i]?.path}`)
          this.change(i, { loading: false, stale: false, error: this.missing })
        }
      }
    } catch (error) {
      console.error('diffs: fetching patches failed:', error)
      if (this.closed || generation !== this.generation) return
      for (const i of indexes) this.change(i, { loading: false, error: error instanceof Error ? error.message : String(error) })
    } finally {
      this.fetching.delete(id)
      // The list given again meanwhile, too: what it wants may have waited for this one to end.
      if (!this.closed) this.pump(asked)
    }
  }
}

const samePatch = (a: DiffPatch, b: DiffPatch) => a.patch === b.patch && a.previous === b.previous && a.tooLarge === b.tooLarge && a.note === b.note && a.additions === b.additions

/** A unified diff's text (`git diff`'s), split into its files: each listed, and its patch. */
export function splitDiff(diff: string): { files: DiffEntry[]; patches: DiffPatch[] } {
  const files: DiffEntry[] = []
  const patches: DiffPatch[] = []
  let file: DiffEntry | undefined
  let hunks: string[] = []
  const close = () => {
    if (!file) return
    patches.push(hunks.length ? { patch: hunks.join('\n').replace(/\n+$/, ''), ...(file.previous ? { previous: file.previous } : {}) } : { ...(file.previous ? { previous: file.previous } : {}) })
    files.push(file)
  }
  for (const line of diff.split('\n')) {
    if (line.startsWith('diff --git ')) {
      close()
      const [, was, now] = /^diff --git a\/(.*) b\/(.*)$/.exec(line) ?? [, line.slice(11), line.slice(11)]
      file = { path: now!, change: 'modified', additions: 0, deletions: 0, ...(was !== now ? { previous: was! } : {}) }
      hunks = []
    } else if (!file) continue
    else if (hunks.length || line.startsWith('@@')) {
      hunks.push(line)
      if (line.startsWith('+')) file.additions++
      else if (line.startsWith('-')) file.deletions++
    } else if (line.startsWith('new file')) file.change = 'added'
    else if (line.startsWith('deleted file')) file.change = 'removed'
    else if (line.startsWith('rename from ')) { file.change = 'renamed'; file.previous = line.slice(12) }
    else if (line.startsWith('copy from ')) { file.change = 'copied'; file.previous = line.slice(10) }
  }
  close()
  return { files, patches }
}
