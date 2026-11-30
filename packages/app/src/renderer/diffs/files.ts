// The kit's diffs, what's drawn: a list of changed files, and each file's patch as it's fetched. A pane that shows
// changes (git's Changes, a pull request's Files) gives the list, a page at a time or whole (`set`, `append`), and a way
// to fetch a few files' patches; `DiffFiles` asks for the patches of only the files on screen that are to show, once
// scrolling rests on them (or one is asked for), and keeps what came. Drawing it is the lazily loaded list.tsx's, by way
// of `DiffFilesView` (view.tsx). Lockfiles, generated and minified files and large diffs are folded until asked for.
// No React and no @pierre/diffs here: what's loaded with the window stays small.

/** How a file changed. */
export type FileChange = 'added' | 'removed' | 'modified' | 'renamed' | 'copied' | 'changed'

/**
 * A changed file as listed, before its patch is fetched: its path (and `previous`, before a rename, when the list knows
 * it), how it changed, the lines it adds and removes, and whether the repository marks it generated
 * (`linguist-generated`).
 */
export type DiffEntry = { path: string; previous?: string; change: FileChange; additions: number; deletions: number; generated?: boolean }

/**
 * A file's patch: its hunks only (from its first `@@`), without git's head. None when there's none to show (a binary
 * file, a rename without changes), or when it's too large to send (`tooLarge`). `previous`: its path before a rename.
 */
export type DiffPatch = { patch?: string; previous?: string; tooLarge?: boolean }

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
/** Lockfiles, by name: what a package manager writes. */
const LOCKFILES = /(^|\/)(pnpm-lock\.yaml|package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|bun\.lockb?|Cargo\.lock|Gemfile\.lock|composer\.lock|poetry\.lock|Pipfile\.lock|uv\.lock|go\.sum|flake\.lock|mix\.lock|pubspec\.lock|Podfile\.lock|packages\.lock\.json|[^/]*\.lock)$/
/** Minified and bundled code, and source maps. */
const MINIFIED = /\.min\.(js|mjs|cjs|css)$|[.-]bundle\.js$|\.(js|mjs|cjs|css)\.map$/

/** Why a file's diff is folded until the user asks for it (none: shown as it's scrolled to). */
export type FoldReason = 'lockfile' | 'generated' | 'minified' | 'large'

/** Why a file's diff is folded until asked for: a lockfile, generated, minified, or large. */
export function folded(file: Pick<DiffEntry, 'path' | 'additions' | 'deletions' | 'generated'>): FoldReason | undefined {
  if (LOCKFILES.test(file.path)) return 'lockfile'
  if (file.generated) return 'generated'
  if (MINIFIED.test(file.path)) return 'minified'
  if (file.additions + file.deletions > LARGE_DIFF) return 'large'
  return undefined
}

/** How long scrolling rests before the patches of the files shown are fetched: none for files merely scrolled past. */
const SETTLE = 150

/**
 * A list of changed files and their patches as fetched so far. Told which files' rows are on screen (`seen`), it
 * fetches the patches of those to be shown, `chunk` files at a time, `atOnce` chunks at once; told to open one, that
 * one's now. A list given again (`set`: the same changes, looked at afresh) keeps what each file had by its path, its
 * patch shown until it's fetched again as it's seen.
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

  /** `missing`: what a file says when its patch didn't come with the others'. */
  constructor(fetch: PatchFetcher<F>, { chunk = 10, atOnce = 2, missing = "Its diff didn't come" }: { chunk?: number; atOnce?: number; missing?: string } = {}) {
    this.fetch = fetch
    this.chunk = chunk
    this.atOnce = atOnce
    this.missing = missing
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
  /** Whether a file's diff shows: as the user left it, else unless it's folded until asked for. */
  open(index: number) { return this.state(index).open ?? !folded(this.files[index]!) }

  /** A file's row is on screen (or not anymore): its patch fetched once scrolling rests there, if it's to show. */
  seen(path: string, on: boolean) {
    if (on) this.shown.add(path); else this.shown.delete(path)
    if (on && this.needs(this.indexOf(path))) this.soon()
  }
  private needs(index: number) {
    if (index < 0 || this.files[index] === undefined) return false
    const s = this.state(index)
    return this.open(index) && (!s.patch || Boolean(s.stale)) && !s.loading && !s.error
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
      if (!this.closed && generation === this.generation) this.pump(asked)
    }
  }
}

const samePatch = (a: DiffPatch, b: DiffPatch) => a.patch === b.patch && a.previous === b.previous && a.tooLarge === b.tooLarge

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
