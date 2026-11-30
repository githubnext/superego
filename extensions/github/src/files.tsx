// github, UI half: a pull request's files changed, the pane's Files. What's fetched and when is here (`FilesSource`);
// drawing them is diff-list.tsx's, loaded with @pierre/diffs and its highlighter only once a pull request's files are
// first shown, so they cost nothing at startup or to whoever never looks. The list comes a page at a time as it's
// scrolled to its end; a file's patch only as its diff is scrolled into view (a few files' at once, a moment after
// scrolling stops on them), or asked for. Lockfiles, generated and minified files and large diffs are folded until
// asked for. What fails says so where it belongs: the list's, above it; a file's, on its row, with Retry.
import { lazy, Suspense, useEffect, useState, useSyncExternalStore } from 'react'
import { call, PaneMessage } from '@superego/app/ui'
import {
  FILES, FILES_CAP, FILES_PAGE, folded, PATCH_CHUNK, PATCHES, type ChangedFile, type FilePatch, type FilesPage, type PatchesAnswer, type PrDetail,
} from './shared.ts'

/** A file's patch as fetched, or why it couldn't be; `open`: shown or folded by the user (else as `folded` says). */
export type FileState = { patch?: FilePatch; loading?: boolean; error?: string; open?: boolean; version: number }
/** What changed: the list (its files, more of them, its state), or one file's state. */
export type Change = { kind: 'list' } | { kind: 'file'; index: number }

/** How long scrolling rests before the patches of the files shown are fetched: none for files merely scrolled past. */
const SETTLE = 150
/** How many chunks of patches are fetched at once. */
const AT_ONCE = 2

const message = (error: unknown) => error instanceof Error ? error.message : String(error)

/**
 * A pull request's files changed at a commit, as fetched so far: the list's pages, each file's patch. Told which files'
 * rows are on screen (`seen`), it fetches the patches of those to be shown; told to open one, that one's now.
 */
export class FilesSource {
  files: ChangedFile[] = []
  head: string | undefined
  total = 0
  additions = 0
  deletions = 0
  more = false
  listing: 'loading' | 'idle' = 'idle'
  listError: string | undefined
  /** Pushed to since this list was fetched: it's to be fetched afresh. */
  moved = false
  private states: FileState[] = []
  private shown = new Set<number>()
  private wanted = new Set<number>()
  private fetching = new Set<number>()
  private timer: ReturnType<typeof setTimeout> | undefined
  private listeners = new Set<(change: Change) => void>()
  private closed = false

  readonly machine: string
  readonly url: string
  /** The head the pull request was last seen at: its list kept at it is the one shown. */
  readonly knownHead: string | undefined
  constructor(machine: string, url: string, knownHead: string | undefined) {
    this.machine = machine
    this.url = url
    this.knownHead = knownHead
  }

  subscribe(listener: (change: Change) => void) {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }
  private emit(change: Change) { for (const l of this.listeners) l(change) }
  /** Shown again (React may unmount and mount it again at once), or not anymore: what comes then is dropped. */
  resume() { this.closed = false }
  close() { this.closed = true; clearTimeout(this.timer) }

  state(index: number): FileState { return this.states[index] ??= { version: 0 } }
  private change(index: number, next: Partial<FileState>) {
    const was = this.state(index)
    this.states[index] = { ...was, ...next, version: was.version + 1 }
    this.emit({ kind: 'file', index })
  }
  /** Whether a file's diff shows: as the user left it, else unless it's folded until asked for. */
  open(index: number) { return this.state(index).open ?? !folded(this.files[index]!) }

  /** The next page of the list (the first, to start), unless one's coming or there's none. `asked`: by the user. */
  async loadMore(asked = false) {
    if (this.listing === 'loading' || this.moved || (this.head !== undefined && !this.more)) return
    this.listing = 'loading'
    this.listError = undefined
    this.emit({ kind: 'list' })
    const page = this.head === undefined ? 0 : Math.ceil(this.files.length / FILES_PAGE)
    try {
      const got = await call<FilesPage>(this.machine, FILES, { url: this.url, page, ...(this.head ?? this.knownHead ? { head: this.head ?? this.knownHead } : {}), ...(asked ? { asked } : {}) })
      if (this.closed) return
      if (got.moved) this.moved = true
      else {
        this.head = got.head
        this.total = got.total
        this.additions = got.additions
        this.deletions = got.deletions
        this.more = got.more
        this.files = [...this.files, ...got.files]
      }
    } catch (error) {
      console.error(`github: listing ${this.url}'s files failed:`, error)
      this.listError = message(error)
    }
    this.listing = 'idle'
    this.emit({ kind: 'list' })
  }

  /** A file's row is on screen (or not anymore): its patch fetched once scrolling rests there, if it's to show. */
  seen(index: number, on: boolean) {
    if (on) this.shown.add(index); else this.shown.delete(index)
    if (on && this.needs(index)) this.soon()
  }
  private needs(index: number) {
    const s = this.state(index)
    return this.open(index) && !s.patch && !s.loading && !s.error && this.files[index] !== undefined
  }
  private soon() {
    clearTimeout(this.timer)
    this.timer = setTimeout(() => {
      for (const index of this.shown) if (this.needs(index)) this.wanted.add(Math.floor(index / PATCH_CHUNK))
      this.pump(false)
    }, SETTLE)
  }

  /** Show or fold a file's diff; shown, its patch fetched now. */
  toggle(index: number, open = !this.open(index)) {
    this.change(index, { open })
    if (open && this.needs(index)) { this.wanted.add(Math.floor(index / PATCH_CHUNK)); this.pump(true) }
  }
  /** Ask again for a file's patch that failed. */
  retry(index: number) {
    this.change(index, { error: undefined })
    this.wanted.add(Math.floor(index / PATCH_CHUNK))
    this.pump(true)
  }

  private pump(asked: boolean) {
    for (const chunk of this.wanted) {
      if (this.fetching.size >= AT_ONCE) return
      this.wanted.delete(chunk)
      if (!this.fetching.has(chunk)) void this.fetchChunk(chunk, asked)
    }
  }
  private async fetchChunk(chunk: number, asked: boolean) {
    const head = this.head
    if (!head) return
    this.fetching.add(chunk)
    const from = chunk * PATCH_CHUNK
    const indexes = this.files.slice(from, from + PATCH_CHUNK).map((_, j) => from + j).filter((i) => !this.state(i).patch)
    for (const i of indexes) this.change(i, { loading: true })
    try {
      const got = await call<PatchesAnswer>(this.machine, PATCHES, { url: this.url, head, chunk, ...(asked ? { asked } : {}) })
      if (this.closed) return
      if (got.moved) { this.moved = true; this.emit({ kind: 'list' }) }
      for (const i of indexes) {
        const patch = got.files[i - from]
        if (patch || got.moved) { this.change(i, { loading: false, ...(patch ? { patch } : {}) }); continue }
        // One GitHub left out: said (else it's asked for again each time it's scrolled to), to ask again.
        console.error(`github: ${this.url}'s patches left out ${this.files[i]?.path}`)
        this.change(i, { loading: false, error: "GitHub didn't send its diff" })
      }
    } catch (error) {
      console.error(`github: fetching ${this.url}'s patches failed:`, error)
      for (const i of indexes) this.change(i, { loading: false, error: message(error) })
    } finally {
      this.fetching.delete(chunk)
      if (!this.closed) this.pump(asked)
    }
  }
}

/** Whether GitHub cut a patch short: fewer lines in it than the file adds and removes. */
export function cutShort(file: ChangedFile, patch: string) {
  let lines = 0
  for (const line of patch.split('\n')) if ((line[0] === '+' || line[0] === '-')) lines++
  return lines < file.additions + file.deletions
}

/** The list drawn with @pierre/diffs: loaded as the Files are first shown, never before. */
const DiffList = lazy(() => import('./diff-list.tsx'))

/**
 * The pane's Files: how many files, then each with its diff. Fetched afresh for the pull request's head, and again when
 * it's pushed to (Reload, so what's read isn't pulled away).
 */
export function FilesTab({ machine, pr }: { machine: string; pr: PrDetail }) {
  const [source, setSource] = useState(() => new FilesSource(machine, pr.url, pr.head))
  useEffect(() => {
    source.resume()
    if (source.head === undefined) void source.loadMore()
    return () => source.close()
  }, [source])
  const version = useSyncExternalStore((changed) => source.subscribe((c) => { if (c.kind === 'list') changed() }), () => `${source.files.length}/${source.listing}/${source.listError}/${source.moved}`)
  const reload = () => setSource(new FilesSource(machine, pr.url, undefined))
  const newer = source.moved || (pr.head && source.head && pr.head !== source.head)
  void version
  return (
    <div className="github-files" data-more={source.more || source.listing === 'loading' ? '' : undefined}>
      <div className="github-files__bar superego-selectable">
        <span>{source.head === undefined ? (source.listError ? '' : 'Loading files…') : `${source.total.toLocaleString()} file${source.total === 1 ? '' : 's'}`}</span>
        {source.head !== undefined && <span className="github-files__stat"><span className="stat--add">+{source.additions.toLocaleString()}</span> <span className="stat--del">−{source.deletions.toLocaleString()}</span></span>}
        {source.listing === 'loading' && source.files.length > 0 && <span>Listing more…</span>}
        {source.total > FILES_CAP && <a className="github-files__cap" href={`${pr.url}/files`} target="_blank" rel="noreferrer">GitHub lists the first {FILES_CAP.toLocaleString()}: the rest on GitHub</a>}
        {newer && <button type="button" className="github-files__reload" onClick={reload}>Pushed to since: Reload</button>}
      </div>
      {source.listError && (
        <div className="github-pane__problem github-files__problem superego-selectable">
          Listing its files failed: {source.listError} <button type="button" className="github-files__retry" onClick={() => void source.loadMore(true)}>Retry</button>
        </div>
      )}
      {source.head !== undefined && (source.files.length
        ? <Suspense fallback={<PaneMessage>Loading…</PaneMessage>}><DiffList source={source} pr={pr} /></Suspense>
        : <PaneMessage>No files changed.</PaneMessage>)}
    </div>
  )
}
