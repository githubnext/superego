// github, UI half: a pull request's files and their diffs, drawn by @pierre/diffs in one virtualized scroll (its
// CodeView): only the rows on screen are in the page, a file's lines too, so a pull request of thousands of files and a
// file of tens of thousands of lines scroll alike. Loaded by files.tsx only as the Files are first shown: this module,
// the library and its highlighter (Shiki, with each language as it's needed) are a chunk of their own. Each file's row
// is ours: drawn as it scrolls into view, which tells the source to fetch its patch. A diff over `PLAIN` lines is shown
// as plain text, unhighlighted. Unresolved review comments sit at their lines.
import { useCallback, useEffect, useMemo, useRef, useSyncExternalStore } from 'react'
import { processFile, type ChangeTypes, type CodeViewItem, type DiffLineAnnotation, type FileDiffMetadata } from '@pierre/diffs'
import { CodeView, type CodeViewAnnotationArgs, type CodeViewHandle, type CodeViewReactOptions } from '@pierre/diffs/react'
import { Markdown, useAppDark } from '@superego/app/ui'
import { CaretDownIcon } from '@superego/ui'
import { CommentGlyph } from './glyphs.tsx'
import { cutShort, type FilesSource } from './files.tsx'
import { folded, type ChangedFile, type FilePatch, type PrDetail, type ReviewComment } from './shared.ts'

/** Over this many lines, a diff is drawn as plain text: highlighting it would take too long. */
const PLAIN = 2_000
/** A file's row's height, as drawn (styles.css), for the list's estimates before it's measured. */
const ROW = 34
/** Within this far of the list's end, its next page is fetched. */
const NEAR_END = 2_000

const CHANGE: Record<ChangedFile['change'], ChangeTypes> = { added: 'new', removed: 'deleted', renamed: 'rename-changed', copied: 'change', modified: 'change', changed: 'change' }
const LETTER: Record<ChangedFile['change'], string> = { added: 'A', removed: 'D', renamed: 'R', copied: 'C', modified: 'M', changed: 'M' }
const FOLDED_WORD = { lockfile: 'Lockfile', generated: 'Generated', minified: 'Minified', large: 'Large diff' } as const

/** A file before its patch is here: no lines, its row only. */
const empty = (file: ChangedFile): FileDiffMetadata => ({
  name: file.path, type: CHANGE[file.change], hunks: [], splitLineCount: 0, unifiedLineCount: 0, isPartial: true,
  deletionLines: [], additionLines: [], deletionCharacterCount: 0, additionCharacterCount: 0,
})

/** A file's diff from GitHub's patch (its hunks only): given the head git's diff would have, to say how it changed. */
function diffOf(file: ChangedFile, patch: FilePatch, head: string): FileDiffMetadata | undefined {
  if (!patch.patch) return undefined
  const was = patch.previous ?? file.path
  const lines = [`diff --git a/${was} b/${file.path}`]
  if (file.change === 'added') lines.push('new file mode 100644', '--- /dev/null', `+++ b/${file.path}`)
  else if (file.change === 'removed') lines.push('deleted file mode 100644', `--- a/${file.path}`, '+++ /dev/null')
  else {
    if (patch.previous) lines.push(`rename from ${patch.previous}`, `rename to ${file.path}`)
    lines.push(`--- a/${was}`, `+++ b/${file.path}`)
  }
  return processFile(`${lines.join('\n')}\n${patch.patch}\n`, { cacheKey: `${head}:${file.path}`, isGitDiff: true })
}

export default function DiffList({ source, pr }: { source: FilesSource; pr: PrDetail }) {
  const dark = useAppDark()
  const view = useRef<CodeViewHandle<ReviewComment, undefined>>(null)
  const box = useRef<HTMLDivElement | null>(null)
  // Each file's diff, made from its patch once it's to show; its item's version, bumped as it changes.
  const diffs = useRef(new Map<number, FileDiffMetadata | undefined>())
  const versions = useRef(new Map<number, number>())
  const comments = useMemo(() => {
    const by = new Map<string, ReviewComment[]>()
    for (const c of pr.comments) (by.get(c.path) ?? by.set(c.path, []).get(c.path)!).push(c)
    return by
  }, [pr.comments])

  const itemOf = useCallback((index: number): CodeViewItem<ReviewComment> => {
    const file = source.files[index]!
    const state = source.state(index)
    const open = source.open(index)
    let diff = diffs.current.get(index)
    if (diff === undefined && open && state.patch?.patch && !diffs.current.has(index)) {
      try { diff = diffOf(file, state.patch, source.head!) } catch (error) { console.error(`github: reading ${file.path}'s patch failed:`, error) }
      diffs.current.set(index, diff)
    }
    const at = (comments.get(file.path) ?? []).filter((c) => !c.outdated && c.line)
    const version = (versions.current.get(index) ?? 0) + 1
    versions.current.set(index, version)
    return {
      id: String(index), type: 'diff', fileDiff: diff ?? empty(file), collapsed: !open || !diff, version,
      ...(diff && at.length ? { annotations: at.map((c): DiffLineAnnotation<ReviewComment> => ({ side: c.side === 'LEFT' ? 'deletions' : 'additions', lineNumber: c.line!, metadata: c })) } : {}),
    }
  }, [source, comments])

  // The files listed when it's first drawn; then those listed after, and each file as it changes.
  const initialItems = useMemo(() => source.files.map((_, i) => itemOf(i)), [source]) // eslint-disable-line react-hooks/exhaustive-deps
  const listed = useRef(source.files.length)
  useEffect(() => source.subscribe((change) => {
    const handle = view.current
    if (!handle) return
    if (change.kind === 'list' && source.files.length > listed.current) {
      handle.addItems(source.files.slice(listed.current).map((_, j) => itemOf(listed.current + j)))
      listed.current = source.files.length
      nearEnd()
    }
    if (change.kind === 'file' && change.index < listed.current) handle.updateItem(itemOf(change.index))
  }), [source, itemOf]) // eslint-disable-line react-hooks/exhaustive-deps

  /** The list's next page, once its end is near (or it doesn't fill the pane). */
  const nearEnd = useCallback(() => {
    const el = box.current
    if (el && source.more && el.scrollTop + el.clientHeight > el.scrollHeight - NEAR_END) void source.loadMore()
  }, [source])
  useEffect(() => { const frame = requestAnimationFrame(nearEnd); return () => cancelAnimationFrame(frame) }, [nearEnd])
  useEffect(() => { const el = box.current; if (el) return dropSelectionScrolledAway(el) }, [])

  const options = useMemo<CodeViewReactOptions<ReviewComment, undefined>>(() => ({
    theme: { light: 'pierre-light', dark: 'pierre-dark' }, themeType: dark ? 'dark' : 'light',
    diffStyle: 'unified', overflow: 'scroll', stickyHeaders: true, hunkSeparators: 'line-info-basic',
    tokenizeMaxLength: PLAIN, tokenizeMaxLineLength: 1_000, maxLineDiffLength: 1_000,
    itemMetrics: { diffHeaderHeight: ROW }, layout: { paddingTop: 0, paddingBottom: 24, gap: 0 },
  }), [dark])

  const header = useCallback((item: CodeViewItem<ReviewComment>) => <FileRow source={source} index={Number(item.id)} comments={comments} />, [source, comments])
  const annotation = useCallback((...[at]: CodeViewAnnotationArgs<ReviewComment>) => <Comment comment={at.metadata} />, [])

  return (
    <CodeView<ReviewComment, undefined> ref={view} className="github-diffs superego-selectable" initialItems={initialItems} options={options}
      containerRef={box} onScroll={nearEnd} renderCustomHeader={header} renderAnnotation={annotation} />
  )
}

/**
 * A file's row: how it changed, its path, its comments and +N −N, and what's to be had of its diff (Loading…, Show
 * diff for a folded one, what GitHub doesn't show, what failed with Retry). Drawn only while it's on screen, which
 * tells the source it's seen.
 */
function FileRow({ source, index, comments }: { source: FilesSource; index: number; comments: Map<string, ReviewComment[]> }) {
  useSyncExternalStore((changed) => source.subscribe((c) => { if (c.kind === 'file' && c.index === index) changed() }), () => source.state(index).version)
  useEffect(() => {
    source.seen(index, true)
    return () => source.seen(index, false)
  }, [source, index])
  const file = source.files[index]
  if (!file) return null
  const state = source.state(index)
  const open = source.open(index)
  const why = folded(file)
  const patch = state.patch
  const said = (comments.get(file.path) ?? []).length
  const slash = file.path.lastIndexOf('/') + 1
  const onGitHub = <a href={file.url} target="_blank" rel="noreferrer" onClick={(e) => e.stopPropagation()}>on GitHub</a>
  const note = state.error ? <span className="github-file__problem" title={state.error}>Failed: {state.error} <button type="button" onClick={(e) => { e.stopPropagation(); source.retry(index) }}>Retry</button></span>
    : state.loading && open ? <span>Loading…</span>
    : !open ? <button type="button" className="github-file__show" onClick={(e) => { e.stopPropagation(); source.toggle(index, true) }}>{why && !state.open ? `${FOLDED_WORD[why]} · ` : ''}Show diff</button>
    : patch && patch.tooLarge ? <span>Too large to show here: {onGitHub}</span>
    : patch && !patch.patch ? <span>{file.additions + file.deletions === 0 ? (file.change === 'renamed' ? 'Renamed, no changes' : 'Binary, or no changes to its text') : <>GitHub doesn't show this diff: {onGitHub}</>}</span>
    : patch?.patch && cutShort(file, patch.patch) ? <span>Cut short by GitHub: all of it {onGitHub}</span>
    : null
  const toggles = Boolean(patch?.patch) || !open
  return (
    <div className={`github-file is-${file.change}`} data-open={open ? '' : undefined} onClick={toggles ? (e) => { if (!selecting(e.currentTarget)) source.toggle(index) } : undefined}>
      <CaretDownIcon className="github-file__caret" size={11} weight="bold" aria-hidden />
      <span className="github-file__change" title={file.change}>{LETTER[file.change]}</span>
      <span className="github-file__path superego-selectable" title={patch?.previous ? `${patch.previous} → ${file.path}` : file.path}>
        {patch?.previous && <span className="github-file__dir">{patch.previous} → </span>}<span className="github-file__dir">{file.path.slice(0, slash)}</span>{file.path.slice(slash)}
      </span>
      {said > 0 && <span className="github-file__said" title={`${said} unresolved comment${said === 1 ? '' : 's'}`}><CommentGlyph size={12} tone="quiet" />{said}</span>}
      <span className="github-file__note">{note}</span>
      <span className="github-file__stat"><span className="stat--add">+{file.additions}</span> <span className="stat--del">−{file.deletions}</span></span>
    </div>
  )
}

/**
 * Text selected in the list, dropped once what it's in is taken out as the list scrolls (it keeps only what's on
 * screen): left to itself, the selection would land on whatever is drawn there next, another file's lines. The nodes it
 * ends in are noted as it changes (in a diff's shadow root, its `diffs-container`), and checked as the list scrolls.
 */
function dropSelectionScrolledAway(list: HTMLElement) {
  const doc = list.ownerDocument
  let held: Node[] = []
  const note = () => {
    const selection = doc.getSelection()
    const inList = Boolean(selection && !selection.isCollapsed && selection.anchorNode && list.contains(selection.anchorNode))
    const lost = held.some((node) => !node.isConnected)
    held = []
    if (!inList) return
    if (lost) return selection!.removeAllRanges()
    for (const node of [selection!.anchorNode, selection!.focusNode]) if (node && list.contains(node)) held.push(node)
    for (const host of list.querySelectorAll('diffs-container')) {
      const inner = (host.shadowRoot as (ShadowRoot & { getSelection?(): Selection | null }) | null)?.getSelection?.()
      if (inner && !inner.isCollapsed) held.push(host, ...[inner.anchorNode, inner.focusNode].filter((n): n is Node => n !== null))
    }
  }
  let frame = 0
  const scrolled = () => { note(); cancelAnimationFrame(frame); frame = requestAnimationFrame(note) }
  doc.addEventListener('selectionchange', note)
  list.addEventListener('scroll', scrolled, { passive: true })
  return () => {
    doc.removeEventListener('selectionchange', note)
    list.removeEventListener('scroll', scrolled)
    cancelAnimationFrame(frame)
  }
}

/** Whether a click on `row` ended selecting some of its text (its path), rather than asking to fold or unfold it. */
function selecting(row: Element) {
  const selection = row.ownerDocument.getSelection()
  return Boolean(selection && !selection.isCollapsed && selection.anchorNode && row.contains(selection.anchorNode))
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
