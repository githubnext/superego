// github, UI half: a pull request's files changed, the pane's Files. What's fetched and when is here (`FilesSource`):
// the list a page at a time as it's scrolled to its end, a file's patch only as its diff is scrolled into view (a few
// files' at once, a moment after scrolling stops on them), or asked for. Drawing them is the kit's `DiffFilesView`,
// loaded with @pierre/diffs only once a pull request's files are first shown; it folds lockfiles, generated files and
// large diffs until asked for. Its +N −N is the core files' (`DiffSizeStat`): the tests, lockfiles and generated files
// listed are counted apart. Unresolved review comments sit at their lines. What fails says so where it belongs: the
// list's, above it; a file's, on its row, with Retry. With the `diff.intents` setting on, its bar toggles By file ↔ By
// intent: the pull request's whole diff, grouped by the thread's model and drawn as the setting says (cards, or an
// outline beside it), once the user says to group it.
import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import { call, DiffSizeStat, diffSize, has, Markdown, PaneMessage, secondary, useShell, type DiffSize, type MachineEntry, type ThreadInfo } from '@superegotools/app/ui'
import { DiffFiles, DiffFilesView, DiffTreeToggle, DiffWrapToggle, IntentDiff, IntentToggle, useDiffTree, useIntents, useIntentsMode, useSetIntentsMode, type DiffAnnotation, type DiffPatch, type DiffView } from '@superegotools/app/ui'
import { CommentGlyph } from './glyphs.tsx'
import { FILES, FILES_CAP, FILES_PAGE, INTENTS, PATCH_CHUNK, PATCHES, type ChangedFile, type FilesPage, type PatchesAnswer, type PrDetail, type ReviewComment } from './shared.ts'

const message = (error: unknown) => error instanceof Error ? error.message : String(error)

/**
 * A pull request's files changed at a commit, as fetched so far: the list's pages, and (`diffs`) each file's patch,
 * fetched as the kit's list asks.
 */
export class FilesSource {
  readonly diffs: DiffFiles<ChangedFile>
  head: string | undefined
  total = 0
  additions = 0
  deletions = 0
  more = false
  listing: 'loading' | 'idle' = 'idle'
  listError: string | undefined
  /** Pushed to since this list was fetched: it's to be fetched afresh. */
  moved = false
  private closed = false

  readonly machine: string
  readonly url: string
  /** The head the pull request was last seen at: its list kept at it is the one shown. */
  readonly knownHead: string | undefined
  constructor(machine: string, url: string, knownHead: string | undefined) {
    this.machine = machine
    this.url = url
    this.knownHead = knownHead
    this.diffs = new DiffFiles<ChangedFile>((from, _files, asked) => this.patches(from, asked), { chunk: PATCH_CHUNK, missing: "GitHub didn't send its diff" })
  }

  /** Shown again (React may unmount and mount it again at once), or not anymore: what comes then is dropped. */
  resume() { this.closed = false }
  close() { this.closed = true }

  /** The next page of the list (the first, to start), unless one's coming or there's none. `asked`: by the user. */
  async loadMore(asked = false) {
    if (this.listing === 'loading' || this.moved || (this.head !== undefined && !this.more)) return
    this.listing = 'loading'
    this.listError = undefined
    this.diffs.listChanged()
    const page = this.head === undefined ? 0 : Math.ceil(this.diffs.files.length / FILES_PAGE)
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
        this.listing = 'idle'
        this.diffs.append(got.files, got.head)
        return
      }
    } catch (error) {
      console.error(`github: listing ${this.url}'s files failed:`, error)
      this.listError = message(error)
    }
    this.listing = 'idle'
    this.diffs.listChanged()
  }

  /** The patches of the files from `from` on: a page of GitHub's files API. */
  private async patches(from: number, asked: boolean): Promise<DiffPatch[] | undefined> {
    const head = this.head
    if (!head) return undefined
    const got = await call<PatchesAnswer>(this.machine, PATCHES, { url: this.url, head, chunk: from / PATCH_CHUNK, ...(asked ? { asked } : {}) })
    if (got.moved) { this.moved = true; this.diffs.listChanged(); return undefined }
    return got.files
  }
}

/**
 * A pull request's size, its core files' apart from the tests, lockfiles and generated files listed so far: the core
 * is what's left of its whole +N −N once theirs is taken out (so files not listed yet count as core until they are).
 */
export function prSize({ files, total, additions, deletions }: { files: readonly ChangedFile[]; total: number; additions: number; deletions: number }): DiffSize {
  const size = diffSize(files)
  const apart = secondary(size)
  return { ...size, core: { files: Math.max(0, total - apart.files), additions: Math.max(0, additions - apart.additions), deletions: Math.max(0, deletions - apart.deletions) } }
}

/** Whether GitHub cut a patch short: fewer lines in it than the file adds and removes. */
export function cutShort(file: ChangedFile, patch: string) {
  let lines = 0
  for (const line of patch.split('\n')) if ((line[0] === '+' || line[0] === '-')) lines++
  return lines < file.additions + file.deletions
}

/**
 * The pane's Files: how many files, then each with its diff. Fetched afresh for the pull request's head, and again when
 * it's pushed to (Reload, so what's read isn't pulled away).
 */
export function FilesTab({ machine: entry, thread, pr }: { machine: MachineEntry; thread: ThreadInfo; pr: PrDetail }) {
  const machine = entry.id
  const shell = useShell()
  const [source, setSource] = useState(() => new FilesSource(machine, pr.url, pr.head))
  // By intent where the setting offers it (and the machine's github can), once the user chooses it.
  const mode = useIntentsMode()
  const offered = mode !== 'off' && has(entry, 'ext:github@^1.3')
  const [chosen, setChosen] = useState<DiffView>('files')
  const view: DiffView = offered ? chosen : 'files'
  const intents = useIntents(machine, INTENTS, { url: pr.url, thread: thread.id }, { enabled: view === 'intents', refresh: pr.head })
  useEffect(() => {
    source.resume()
    if (source.head === undefined) void source.loadMore()
    return () => source.close()
  }, [source])
  const version = useSyncExternalStore((changed) => source.diffs.subscribe((c) => { if (c.kind === 'list') changed() }), () => `${source.diffs.files.length}/${source.listing}/${source.listError}/${source.moved}`)
  const reload = () => setSource(new FilesSource(machine, pr.url, undefined))
  // Wrap lines failing, said under the bar with the list's own failure.
  const [wrapFailed, setWrapFailed] = useState<string>()
  const setIntentsMode = useSetIntentsMode(setWrapFailed)
  const newer = source.moved || (pr.head && source.head && pr.head !== source.head)
  void version
  const tree = useDiffTree(source.diffs.files.length)
  const list = source.head !== undefined && (source.diffs.files.length
    ? <Diffs source={source} pr={pr} tree={tree.open} />
    : <PaneMessage>No files changed.</PaneMessage>)
  return (
    <div className="github-files" data-more={source.more || source.listing === 'loading' ? '' : undefined}>
      <div className="github-files__bar superego-selectable">
        {offered && <IntentToggle value={view} onChange={setChosen} />}
        <span>{source.head === undefined ? (source.listError ? '' : 'Loading files…') : `${source.total.toLocaleString()} file${source.total === 1 ? '' : 's'}`}</span>
        {source.head !== undefined && <span className="github-files__stat"><DiffSizeStat size={prSize({ files: source.diffs.files, total: source.total, additions: source.additions, deletions: source.deletions })} {...(source.diffs.files.length < source.total ? { note: 'of the files listed so far' } : {})} /></span>}
        {source.listing === 'loading' && source.diffs.files.length > 0 && <span>Listing more…</span>}
        {source.total > FILES_CAP && <a className="github-files__cap" href={`${pr.url}/files`} target="_blank" rel="noreferrer">GitHub lists the first {FILES_CAP.toLocaleString()}: the rest on GitHub</a>}
        {newer && <button type="button" className="github-files__reload" onClick={reload}>Pushed to since: Reload</button>}
        {view === 'files' && source.diffs.files.length > 1 && <DiffTreeToggle open={tree.open} onToggle={tree.toggle} />}
        {source.diffs.files.length > 0 && <DiffWrapToggle onError={setWrapFailed} />}
      </div>
      {wrapFailed && <div className="github-pane__problem github-files__problem superego-selectable" role="alert">{wrapFailed}</div>}
      {source.listError && (
        <div className="github-pane__problem github-files__problem superego-selectable">
          Listing its files failed: {source.listError} <button type="button" className="github-files__retry" onClick={() => void source.loadMore(true)}>Retry</button>
        </div>
      )}
      {view === 'intents' && mode !== 'off' && source.diffs.files.length > 0
        ? <IntentDiff direction={mode} data={intents.data} error={intents.error} loading={intents.loading} grouping={intents.grouping} moved={intents.moved} model={thread.model} onDirection={setIntentsMode} onOpenSettings={() => shell.openSettings(machine)} onGroup={intents.group}>{list}</IntentDiff>
        : list}
    </div>
  )
}

/** Its files and their diffs, drawn by the kit: GitHub's link where it doesn't show a diff, comments at their lines. */
function Diffs({ source, pr, tree }: { source: FilesSource; pr: PrDetail; tree: boolean }) {
  const comments = useMemo(() => {
    const by = new Map<string, ReviewComment[]>()
    for (const c of pr.comments) (by.get(c.path) ?? by.set(c.path, []).get(c.path)!).push(c)
    return by
  }, [pr.comments])
  const onMore = useCallback(() => void source.loadMore(), [source])
  const note = useCallback((file: ChangedFile, patch: DiffPatch) => {
    const onGitHub = <a href={file.url} target="_blank" rel="noreferrer" onClick={(e) => e.stopPropagation()}>on GitHub</a>
    if (patch.tooLarge) return <span>Too large to show here: {onGitHub}</span>
    if (!patch.patch) return file.additions + file.deletions === 0 ? undefined : <span>GitHub doesn't show this diff: {onGitHub}</span>
    if (cutShort(file, patch.patch)) return <span>Cut short by GitHub: all of it {onGitHub}</span>
    return undefined
  }, [])
  const extra = useCallback((file: ChangedFile) => {
    const said = comments.get(file.path)?.length ?? 0
    return said > 0 ? <span className="github-file__said" title={`${said} unresolved comment${said === 1 ? '' : 's'}`}><CommentGlyph size={12} tone="quiet" />{said}</span> : null
  }, [comments])
  const annotations = useCallback((file: ChangedFile) => (comments.get(file.path) ?? [])
    .filter((c) => !c.outdated && c.line)
    .map((c): DiffAnnotation<ReviewComment> => ({ side: c.side === 'LEFT' ? 'old' : 'new', line: c.line!, data: c })), [comments])
  const renderAnnotation = useCallback((comment: ReviewComment) => <Comment comment={comment} />, [])
  return <DiffFilesView<ChangedFile, ReviewComment> files={source.diffs} more={source.more} onMore={onMore} note={note} extra={extra} annotations={annotations} renderAnnotation={renderAnnotation} tree={tree} />
}

/** An unresolved review comment, at its line: who, what, and its thread on GitHub. */
function Comment({ comment }: { comment: ReviewComment }) {
  return (
    <div className="github-annotation">
      <div className="github-annotation__head"><CommentGlyph size={12} tone="quiet" /><b>{comment.who}</b>{comment.url && <a href={comment.url} target="_blank" rel="noreferrer">on GitHub</a>}</div>
      <Markdown text={comment.body} compact lines={6} />
    </div>
  )
}
