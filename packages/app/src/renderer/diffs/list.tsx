// The kit's diffs, drawn: changed files and their diffs by @pierre/diffs in one virtualized scroll (its CodeView). Only
// the rows on screen are in the page, a file's lines too, so thousands of files and a file of tens of thousands of lines
// scroll alike. Loaded by view.tsx only as a list is first shown: this module, the library and its highlighter (Shiki,
// with each language as it's needed) are a chunk of their own. Each file's row is ours: drawn as it scrolls into view,
// which tells `DiffFiles` to fetch its patch. A diff over `PLAIN` lines is shown as plain text, unhighlighted.
import { useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { processFile, type ChangeTypes, type CodeViewItem, type DiffLineAnnotation, type FileDiffMetadata } from '@pierre/diffs'
import { CodeView, type CodeViewAnnotationArgs, type CodeViewHandle, type CodeViewReactOptions } from '@pierre/diffs/react'
import { CaretDownIcon } from '@superegotools/ui'
import { DIFF_WRAP } from '../../shared/app-settings.ts'
import { useAppDark } from '../appearance.ts'
import { useAppSetting } from '../client.ts'
import { usePaneScroll } from '../pane-scroll.ts'
import { CHANGE_LETTER, type DiffChange, type FoldReason, type DiffEntry, type DiffFiles, type DiffPatch, type FileChange } from './files.ts'
import type { DiffFilesViewProps, DiffNote } from './view.tsx'
import { FolderView } from './folder-view.tsx'
import { diffSelection, type DiffRange } from './selection.ts'
import { WebViewPane } from '../web-view.tsx'
import { reportSelection } from '../pane-target.ts'
import { PaneMoved, refuse, usePaneActs, type PaneActHow } from '../pane-acts.tsx'
import { diffRead, diffRev, hunkRange, hunksOf, placeIn, stepFrom, type DiffPlace } from './reveal.ts'
import { holdScroll, usePaneResume } from '../pane-resume.tsx'
import type { Json, PaneActAnswer } from '@superegotools/protocol'
import './diffs.css'

/** Over this many lines, a diff is drawn as plain text: highlighting it would take too long. */
const PLAIN = 2_000
/** A file's row's height and a line's, as drawn (diffs.css): the list lays out by them before it measures. */
const ROW = 34
const LINE = 18
/** Within this far of the list's end, its next page is asked for. */
const NEAR_END = 2_000

const CHANGE: Record<FileChange, ChangeTypes> = { added: 'new', removed: 'deleted', renamed: 'rename-changed', copied: 'change', modified: 'change', changed: 'change' }
const FOLDED_WORD: Record<FoldReason, string> = { test: 'Test', lockfile: 'Lockfile', generated: 'Generated', large: 'Large diff' }

/** A file before its patch is here: no lines, its row only. */
const empty = (file: DiffEntry): FileDiffMetadata => ({
  name: file.path, type: CHANGE[file.change], hunks: [], splitLineCount: 0, unifiedLineCount: 0, isPartial: true,
  deletionLines: [], additionLines: [], deletionCharacterCount: 0, additionCharacterCount: 0,
})

/**
 * A short hash of `text` (cyrb53): with its list and path, the key the library caches a diff's highlighting by, so a
 * refresh that brings the same patch reuses it, and a changed one doesn't.
 */
function hashOf(text: string) {
  let h1 = 0xdeadbeef, h2 = 0x41c6ce57
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i)
    h1 = Math.imul(h1 ^ c, 2654435761)
    h2 = Math.imul(h2 ^ c, 1597334677)
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909)
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909)
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36)
}

/** A file's diff from its patch (its hunks only): given the head git's diff would have, to say how it changed. */
export function diffOf(file: DiffEntry, patch: DiffPatch, key: string): FileDiffMetadata | undefined {
  if (!patch.patch) return undefined
  const was = patch.previous ?? file.previous ?? file.path
  const lines = [`diff --git a/${was} b/${file.path}`]
  if (file.change === 'added') lines.push('new file mode 100644', '--- /dev/null', `+++ b/${file.path}`)
  else if (file.change === 'removed') lines.push('deleted file mode 100644', `--- a/${file.path}`, '+++ /dev/null')
  else {
    if (was !== file.path) lines.push(`rename from ${was}`, `rename to ${file.path}`)
    lines.push(`--- a/${was}`, `+++ b/${file.path}`)
  }
  const text = `${lines.join('\n')}\n${patch.patch}\n`
  return processFile(text, { cacheKey: `${key}:${file.path}:${text.length}:${hashOf(text)}`, isGitDiff: true })
}

/** What an item was last made of, so it's given to the list again only as it changes. */
type Made = { patch?: DiffPatch; diff?: FileDiffMetadata; collapsed: boolean; notes: string; version: number }

export default function DiffList<F extends DiffEntry, A>({ files, more, onMore, note, extra, annotations, renderAnnotation, footer, scrollKey, folders, className }: DiffFilesViewProps<F, A>) {
  const dark = useAppDark()
  // Long lines wrapped within the pane (the library's own: each line a grid row as tall as it wraps, its number and
  // gutter at its first line, measured again by the list), or scrolled sideways.
  const [wrap] = useAppSetting<boolean>(DIFF_WRAP)
  const view = useRef<CodeViewHandle<A, undefined>>(null)
  const box = useRef<HTMLDivElement | null>(null)
  const inPane = useContext(WebViewPane)
  // In a pane, where it was left is kept as a place in the diff (below), not as pixels.
  usePaneScroll({ ref: box, sub: scrollKey ?? 'diffs', off: Boolean(inPane) })
  // Each file's item as last made, by its path.
  const made = useRef(new Map<string, Made>())
  // In a pane, lines are selected by their numbers (a click or a drag there): the target of the thread's next message
  // (pane-target.ts), its rows as they are now; marked stale once the diff changes under it, or its file leaves it.
  const selected = useRef<{ path: string; range: DiffRange; text?: string }>(undefined)
  const tellSelected = useCallback((stale?: string) => {
    const at = selected.current
    if (!inPane || !at) return
    const index = files.indexOf(at.path)
    const patch = index < 0 ? undefined : files.state(index).patch?.patch
    const found = patch ? diffSelection(patch, at.range) : undefined
    if (found && at.text === undefined) at.text = found.text
    const why = stale ?? (index < 0 ? 'its file is no longer in the diff' : !found || found.text !== at.text ? 'the diff changed under it' : undefined)
    if (!found && at.text === undefined) return reportSelection(inPane, inPane.pane, undefined)
    reportSelection(inPane, inPane.pane, {
      path: at.path, text: at.text ?? '', lines: found?.lines ?? [at.range.start, at.range.end], side: found?.side ?? (at.range.side === 'deletions' ? 'old' : 'new'),
      ...(why ? { stale: why } : {}),
    })
  }, [inPane, files])
  const onSelectedLines = useCallback((selection: { id: string; range: DiffRange } | null) => {
    if (!inPane) return
    if (!selection) {
      // Dropped by the list as its file left it: stale, not gone.
      if (selected.current && files.indexOf(selected.current.path) < 0) return tellSelected('its file is no longer in the diff')
      selected.current = undefined
      return reportSelection(inPane, inPane.pane, undefined)
    }
    selected.current = { path: selection.id, range: selection.range }
    tellSelected()
  }, [inPane, files, tellSelected])

  const itemOf = useCallback((index: number, fresh = false): CodeViewItem<A> => {
    const file = files.files[index]!
    const state = files.state(index)
    const open = files.open(index)
    const was = made.current.get(file.path)
    let diff = was?.diff
    if (open && state.patch && state.patch !== was?.patch) {
      diff = undefined
      try { diff = diffOf(file, state.patch, files.key) } catch (error) { console.error(`diffs: reading ${file.path}'s patch failed:`, error) }
    }
    const at = diff && annotations ? annotations(file) : []
    const notes = JSON.stringify(at.map((a) => [a.side, a.line]))
    const collapsed = !open || !diff
    const same = !fresh && was && was.diff === diff && was.collapsed === collapsed && was.notes === notes
    const version = same ? was.version : (was?.version ?? 0) + 1
    made.current.set(file.path, { patch: open && state.patch ? state.patch : was?.patch, diff, collapsed, notes, version })
    // (Cast: the library's type of an annotation's metadata turns on whether `A` is undefined, which a generic can't say.)
    return {
      id: file.path, type: 'diff', fileDiff: diff ?? empty(file), collapsed, version,
      ...(at.length ? { annotations: at.map((a) => ({ side: a.side === 'old' ? 'deletions' : 'additions', lineNumber: a.line, metadata: a.data }) as unknown as DiffLineAnnotation<A>) } : {}),
    }
  }, [files, annotations])

  // The file being read, as Folders marks it: the one at the top, or the one last gone to until the user scrolls on, since
  // one near the end can't come to the top. One picked there stays put (`again`) as the diffs around it come.
  const [held, setHeld] = useState<string>()
  const goneTo = useRef<() => void>(undefined)
  const byUser = useRef(false)
  const holdOn = useCallback((path: string | undefined, again = () => {}) => {
    goneTo.current = path === undefined ? undefined : again
    byUser.current = path === undefined
    setHeld(path)
  }, [])
  /** Whether it was moved since it was drawn, by the user or to a place asked for: not to be taken back where it was left. */
  const wasMoved = () => byUser.current || goneTo.current !== undefined

  // The files listed when it's first drawn; then the list as it changes (more of it, or given again), and each file.
  const initialItems = useMemo(() => files.files.map((_, i) => itemOf(i)), [files]) // eslint-disable-line react-hooks/exhaustive-deps
  const listed = useRef(files.files)
  /** Whether it lists any files yet: where it was left is gone back to once it does. */
  const [isListed, setListed] = useState(files.files.length > 0)
  useEffect(() => {
    const off = files.subscribe(changed)
    // What changed before it listened (the list given as it mounted).
    changed({ kind: 'list' })
    return off
  }, [files, itemOf]) // eslint-disable-line react-hooks/exhaustive-deps
  function changed(change: DiffChange) {
    const handle = view.current
    if (!handle) return
    if (change.kind === 'list') setListed(files.files.length > 0)
    if (change.kind === 'list' && files.files !== listed.current) {
      const was = listed.current
      listed.current = files.files
      const appended = files.files.length > was.length && was.every((f, i) => files.files[i] === f)
      if (appended) handle.addItems(files.files.slice(was.length).map((_, j) => itemOf(was.length + j)))
      else {
        const paths = new Set(files.files.map((f) => f.path))
        for (const path of made.current.keys()) if (!paths.has(path)) made.current.delete(path)
        handle.getInstance()?.setItems(files.files.map((_, i) => itemOf(i)))
      }
      if (!byUser.current) goneTo.current?.()
      nearEnd()
    }
    if (change.kind === 'file' && change.index < listed.current.length) {
      const path = files.files[change.index]?.path
      if (path !== undefined && path === selected.current?.path) tellSelected()
      const before = path === undefined ? undefined : made.current.get(path)?.version
      const item = itemOf(change.index)
      if (item.version === before) return
      handle.updateItem(item)
      if (!byUser.current) goneTo.current?.()
    }
  }
  // What's said at lines, changed: the files with any made again.
  const notesSeen = useRef(annotations)
  useEffect(() => {
    if (notesSeen.current === annotations) return
    notesSeen.current = annotations
    view.current?.getInstance()?.setItems(files.files.map((_, i) => itemOf(i, Boolean(made.current.get(files.files[i]!.path)?.notes !== '[]'))))
  }, [annotations, files, itemOf])

  /** The list's next page, once its end is near (or it doesn't fill the pane). */
  const nearEnd = useCallback(() => {
    const el = box.current
    if (el && more && onMore && el.scrollTop + el.clientHeight > el.scrollHeight - NEAR_END) onMore()
  }, [more, onMore])
  useEffect(() => { const frame = requestAnimationFrame(nearEnd); return () => cancelAnimationFrame(frame) }, [nearEnd])
  useEffect(() => { const el = box.current; if (el) return dropSelectionScrolledAway(el) }, [])

  const atTop = useCallback(() => {
    const instance = view.current?.getInstance()
    if (!instance) return undefined
    const top = instance.getScrollTop() + 1
    let [low, high] = [0, files.files.length - 1]
    while (low < high) {
      const middle = Math.ceil((low + high) / 2)
      if (instance.getTopForItem(files.files[middle]!.path)! <= top) low = middle; else high = middle - 1
    }
    return files.files[low]?.path
  }, [files])
  const onScroll = useCallback(() => { if (byUser.current && goneTo.current) holdOn(undefined); nearEnd() }, [holdOn, nearEnd])
  useEffect(() => {
    const el = box.current
    if (!el) return
    const input = () => { byUser.current = true }
    const events = ['wheel', 'touchmove', 'pointerdown', 'keydown'] as const
    for (const type of events) el.addEventListener(type, input, { passive: true })
    return () => { for (const type of events) el.removeEventListener(type, input) }
  }, [])
  // How wide it is says whether they go beside the diffs or over them; a picker goes with the list it's over.
  const shell = useRef<HTMLDivElement>(null)
  const { fit, close: closeFolders } = folders ?? {}
  useLayoutEffect(() => {
    const el = shell.current
    if (!el || !fit) return
    const measure = () => { if (el.clientWidth) fit(el.clientWidth) }
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const watch = new ResizeObserver(measure)
    watch.observe(el)
    return () => watch.disconnect()
  }, [fit])
  useEffect(() => closeFolders, [closeFolders])

  const options = useMemo<CodeViewReactOptions<A, undefined>>(() => ({
    theme: { light: 'pierre-light', dark: 'pierre-dark' }, themeType: dark ? 'dark' : 'light',
    diffStyle: 'unified', overflow: wrap === true ? 'wrap' : 'scroll', stickyHeaders: true, hunkSeparators: 'line-info-basic',
    tokenizeMaxLength: PLAIN, tokenizeMaxLineLength: 1_000, maxLineDiffLength: 1_000,
    itemMetrics: { diffHeaderHeight: ROW, lineHeight: LINE }, layout: { paddingTop: 0, paddingBottom: 24, gap: 0 },
    ...(inPane ? { enableLineSelection: true } : {}),
  }), [dark, wrap, Boolean(inPane)])

  // Read and moved from outside, in a pane (pane-acts.tsx): the agent's `pane_read` and `reveal` (a file's hunk or lines),
  // the user's next and previous change (⌥↓ ⌥↑) through the same reveal. Its scroll moves and the lines are marked (the
  // list's line selection, not told as the user's), with a note of what the agent showed (Back, ×) until the user takes
  // it over; the keyboard stays where it was.
  const [moved, setMoved] = useState<{ what: ReactNode; back?: () => void; error?: boolean; by: PaneActHow['by'] }>()
  const marked = useRef<{ id: string; range: DiffRange }>(undefined)
  /** The file and hunk last shown: where the next change is from. */
  const cursor = useRef<{ path: string; hunk?: number }>(undefined)
  const leave = useCallback(() => {
    const instance = view.current?.getInstance()
    const now = instance?.getSelectedLines()
    const ours = marked.current
    if (instance && ours && now && now.id === ours.id && now.range.start === ours.range.start && now.range.end === ours.range.end) {
      // Back to what the user had selected, if anything, without telling it again.
      const theirs = selected.current
      instance.setSelectedLines(theirs ? { id: theirs.path, range: theirs.range } : null, { notify: false })
    }
    marked.current = undefined
    setMoved(undefined)
  }, [])
  /** A file's patch, fetched (and its diff unfolded) if it isn't here: its text, or why there's none. */
  const patchOf = useCallback((index: number) => new Promise<{ patch: string } | { problem: string }>((resolve) => {
    const path = files.files[index]!.path
    const settle = () => {
      const state = files.state(index)
      if (state.error) return { problem: `${path}'s diff didn't load: ${state.error}` }
      if (state.loading || !state.patch) return undefined
      return state.patch.patch ? { patch: state.patch.patch } : { problem: state.patch.note ? `${path}'s diff can't be shown: ${state.patch.note}.` : state.patch.tooLarge ? `${path}'s diff is too large to show here.` : `${path} has no changes to its text to show (binary, or renamed only).` }
    }
    const now = files.open(index) ? settle() : undefined
    if (now) return resolve(now)
    const timer = setTimeout(() => { off(); resolve({ problem: `${path}'s diff hasn't loaded yet.` }) }, 8_000)
    const off = files.subscribe((change) => {
      if (change.kind !== 'file' || change.index !== index) return
      const done = settle()
      if (!done) return
      clearTimeout(timer)
      off()
      resolve(done)
    })
    files.toggle(index, true)
  }), [files])
  /** The version of what it shows: its files and the patches of those loaded. */
  const rev = useCallback(() => diffRev(files.files, (i) => files.state(i).patch?.patch), [files])
  const reveal = useCallback(async (place: Omit<DiffPlace, 'hunk'> & { hunk?: number | 'last' }, how: PaneActHow): Promise<PaneActAnswer> => {
    const index = files.indexOf(place.path)
    if (index < 0) return refuse('invalid', `${place.path} isn't among the ${files.files.length} files of this diff.`)
    const wasOpen = files.open(index)
    const got = await patchOf(index)
    if ('problem' in got) return refuse('invalid', got.problem)
    const hunk = place.hunk === 'last' ? hunksOf(got.patch).length : place.hunk
    const { hunk: _asked, ...rest } = place
    const found = placeIn(got.patch, { ...rest, ...(hunk !== undefined ? { hunk } : {}) })
    if ('problem' in found) return refuse('invalid', found.problem)
    const handle = view.current
    const el = box.current
    if (!handle || !el) return refuse('failed', 'The diff isn\'t drawn.')
    const before = el.scrollTop
    // Once the list has the file's lines (its item made again as its patch came).
    await new Promise((done) => requestAnimationFrame(done))
    handle.scrollTo({ type: 'range', id: place.path, range: found.range, align: 'center' })
    handle.getInstance()?.setSelectedLines({ id: place.path, range: found.range }, { notify: false })
    marked.current = { id: place.path, range: found.range }
    holdOn(place.path)
    cursor.current = { path: place.path, ...(place.line === undefined ? { hunk: hunk ?? 1 } : {}) }
    setMoved({
      by: how.by, what: <>Shown by the agent: <code className="pane-moved__path" title={place.path}>{place.path}</code> {found.said.replace(/ \(.*\)$/, '')}</>,
      back: () => { holdOn(undefined); if (!wasOpen) files.toggle(index, false); if (box.current) box.current.scrollTop = before },
    })
    return { ok: true, text: `Showing ${place.path} ${found.said} in pane ${inPane?.pane}, marked; the keyboard stays where it was.`, rev: rev() }
  }, [files, patchOf, inPane, rev, holdOn])
  // A click or a key in the list is the user's: what the agent showed is left (its mark and its note).
  const movedRef = useRef(moved)
  movedRef.current = moved
  useEffect(() => {
    const el = box.current
    if (!el || !inPane) return
    const take = (event: Event) => { const now = movedRef.current; if (now && (event.type === 'pointerdown' || !now.error)) leave() }
    el.addEventListener('pointerdown', take)
    el.addEventListener('keydown', take)
    return () => { el.removeEventListener('pointerdown', take); el.removeEventListener('keydown', take) }
  }, [inPane, leave])
  const failed = (answer: PaneActAnswer, by: PaneActHow['by'] = 'agent') => {
    if (!answer.ok && answer.refused !== 'busy') setMoved({ by, error: true, what: `${by === 'agent' ? "The agent couldn't" : "Couldn't"} show a change here: ${answer.message}` })
    return answer
  }
  usePaneActs(inPane && {
    read: () => ({
      ok: true, rev: rev(),
      text: diffRead({ pane: inPane.pane, files: files.files, stateOf: (i) => files.state(i), folded: (i) => files.open(i) ? undefined : files.why(i) ?? 'by the user', onScreen: files.onScreen() }),
    }),
    reveal: async (args: Record<string, Json>, how: PaneActHow) => {
      if (how.rev && how.rev !== rev()) return refuse('stale', `The diff in pane ${inPane.pane} changed since you read it (its files or hunks, or more of them loaded; rev now ${rev()}): nothing was moved. Read it again.`)
      return failed(await reveal(args as DiffPlace, how), how.by)
    },
    // The user's next or previous change: from the one last shown, else the file at the top.
    step: async (args: Record<string, Json>, how: PaneActHow) => {
      const by = args.by === -1 ? -1 : 1
      const el = box.current
      const anchor = el && !cursor.current ? view.current?.getInstance()?.getScrollAnchor(el.scrollTop) : undefined
      const from = cursor.current ?? (anchor ? { path: anchor.id } : undefined)
      for (let tries = 0, at = from; tries < 8; tries++) {
        const next = stepFrom(files.files, (i) => { const p = files.state(i).patch?.patch; return p ? hunksOf(p).length : undefined }, at, by)
        if (!next) return refuse('invalid', by > 0 ? 'No change after this one.' : 'No change before this one.')
        const done = await reveal(next, how)
        if (done.ok) return done
        // A file with nothing to show (binary, too large): on to the one after it.
        at = { path: next.path, hunk: by > 0 ? Number.MAX_SAFE_INTEGER : 0 }
      }
      return refuse('invalid', 'No change to show near here.')
    },
  })

  // Where it was left, on any device (pane-resume.tsx): the file and line at its top (and the hunk it's in, and the
  // line's text, to tell it moved), or the file's row; gone back to once the list has its files.
  const resume = usePaneResume<DiffAnchor>({
    version: 1, ready: isListed && Boolean(inPane), legacy: scrollKey ?? 'diffs',
    scroller: () => box.current,
    capture: () => {
      const el = box.current
      const at = el && el.scrollTop > 0 ? view.current?.getInstance()?.getScrollAnchor(el.scrollTop) : undefined
      if (!at) return {}
      if (at.type === 'item') return { path: at.id }
      const side = at.side === 'deletions' ? 'old' as const : 'new' as const
      const patch = files.state(files.indexOf(at.id)).patch?.patch
      const hunk = patch ? hunksOf(patch).findIndex((h) => { const [first, count] = side === 'old' ? h.old : h.new; return at.lineNumber >= first && at.lineNumber < first + Math.max(1, count) }) + 1 : 0
      const text = patch ? diffSelection(patch, { start: at.lineNumber, end: at.lineNumber, side: at.side ?? 'additions' })?.text.slice(0, 160) : undefined
      return { path: at.id, line: at.lineNumber, side, ...(hunk > 0 ? { hunk } : {}), ...(text !== undefined ? { text } : {}) }
    },
    restore: async (at, { top }) => {
      if (wasMoved()) return { ok: true }
      // This window's own place, the list as it was: exactly there.
      if (top !== undefined && box.current && (!at.path || files.indexOf(at.path) >= 0)) { const el = box.current; holdScroll(el, () => { if (!wasMoved()) el.scrollTop = top }); return { ok: true } }
      if (!at.path) return { ok: true }
      const index = files.indexOf(at.path)
      if (index < 0) return { gone: `${at.path} isn't among the changes any more.` }
      const handle = view.current
      if (!handle) return { ok: true }
      const toFile = () => handle.scrollTo({ type: 'item', id: at.path!, align: 'start' })
      const got = at.line === undefined ? undefined : await patchOf(index)
      await nextFrame()
      // Gone elsewhere while its patch came.
      if (wasMoved()) return { ok: true }
      if (at.line === undefined || !got) { toFile(); return { ok: true } }
      if ('problem' in got) { toFile(); return { moved: `Back at ${at.path}: ${got.problem}` } }
      const side = at.side === 'old' ? 'deletions' as const : 'additions' as const
      /**
       * The line at the top, held there: tried each frame until the list can place it (its rows made as the patch came,
       * the column laid out, off screen a swipe away on a phone) and it stays, for up to three seconds.
       */
      const toLine = async (line: number, side: 'deletions' | 'additions' | undefined) => {
        const el = box.current
        const go = () => handle.scrollTo({ type: 'line', id: at.path!, lineNumber: line, ...(side ? { side } : {}), align: 'start' })
        if (!el) return go()
        const there = () => {
          if (wasMoved()) return true
          const top = el.clientHeight > 0 ? handle.getInstance()?.getScrollAnchor(el.scrollTop) : undefined
          return top?.type === 'line' && top.id === at.path && Math.abs(top.lineNumber - line) <= 1
        }
        if (!await holdScroll(el, go, { there, frames: 180 })) console.warn(`Changes: couldn't come back to ${at.path} line ${line}: left where the list put it.`)
      }
      const found = diffSelection(got.patch, { start: at.line, end: at.line, side })
      if (found && (at.text === undefined || found.text.slice(0, 160) === at.text)) {
        await toLine(at.line, side)
        return { ok: true }
      }
      const hunk = at.hunk === undefined ? undefined : hunksOf(got.patch)[at.hunk - 1]
      if (hunk) {
        const range = hunkRange(hunk)
        await toLine(range.start, range.side)
        return { moved: `${at.path} changed: back at its hunk ${at.hunk}.` }
      }
      toFile()
      return { moved: `${at.path} changed: its hunk is gone, so this is its top.` }
    },
  })

  /** To a file picked by folder, as the user: its diff shown, at the top. */
  const goTo = (path: string) => {
    leave()
    const go = () => { if (files.indexOf(path) >= 0) view.current?.scrollTo({ type: 'item', id: path, align: 'start' }) }
    holdOn(path, go)
    cursor.current = { path }
    const index = files.indexOf(path)
    if (!files.open(index)) files.toggle(index, true)
    go()
    resume.navigated()
  }

  const header = useCallback((item: CodeViewItem<A>) => <FileRow files={files} path={item.id} note={note} extra={extra} />, [files, note, extra])
  const annotation = useCallback((...[at]: CodeViewAnnotationArgs<A>) => renderAnnotation?.(at.metadata as A) ?? null, [renderAnnotation])
  const end = useCallback(() => footer ?? null, [footer])

  const list = (
    <div ref={shell} className="diffs-shell">
      {folders?.shown && <FolderView files={files} folders={folders} diffs={box} held={held} atTop={atTop} onPick={goTo} onMore={more && onMore ? () => onMore(true) : undefined} />}
      <CodeView<A, undefined> ref={view} className={`diffs${className ? ` ${className}` : ''}`} initialItems={initialItems} options={options}
        containerRef={box} onScroll={onScroll} renderCustomHeader={header} onSelectedLinesChange={onSelectedLines} renderAnnotation={annotation} {...(footer ? { renderCodeViewFooter: end } : {})} />
    </div>
  )
  if (!inPane) return list
  // Over the list, in what holds it (its layout untouched): what the agent showed.
  return (
    <>
      {resume.note}
      {moved && moved.by === 'agent' && <PaneMoved onDone={leave} {...(moved.back && !moved.error ? { onBack: moved.back } : {})} {...(moved.error ? { error: true } : {})}>{moved.what}</PaneMoved>}
      {list}
    </>
  )
}

/** Where a pane of diffs was left: the file at its top, and in it the line (on `side`), its hunk and its text; none, its top. */
type DiffAnchor = { path?: string; line?: number; side?: 'old' | 'new'; hunk?: number; text?: string }

const nextFrame = () => new Promise((done) => requestAnimationFrame(done))

/**
 * A file's row: how it changed, its path, what the pane adds (`extra`) and +N −N, and what's to be had of its diff
 * (Loading…, Show diff for a folded one, what there's none of, what failed with Retry). Drawn only while it's on
 * screen, which tells the list it's seen.
 */
function FileRow<F extends DiffEntry>({ files, path, note, extra }: { files: DiffFiles<F>; path: string; note: DiffNote<F> | undefined; extra: ((file: F) => ReactNode) | undefined }) {
  useSyncExternalStore(
    (changed) => files.subscribe((c) => { if (c.kind === 'list' || c.index === files.indexOf(path)) changed() }),
    () => { const i = files.indexOf(path); return `${files.generation}/${i}/${i < 0 ? 0 : files.state(i).version}` },
  )
  useEffect(() => {
    files.seen(path, true)
    return () => files.seen(path, false)
  }, [files, path])
  const index = files.indexOf(path)
  const file = files.files[index]
  if (!file) return null
  const state = files.state(index)
  const open = files.open(index)
  const why = files.why(index)
  const patch = state.patch
  const counts = files.counts(index)
  const previous = patch?.previous ?? file.previous
  const slash = file.path.lastIndexOf('/') + 1
  const said = patch && note?.(file, patch)
  const shown = state.error ? <span className="diffs-file__problem" title={state.error}>Failed: {state.error} <button type="button" onClick={(e) => { e.stopPropagation(); files.retry(index) }}>Retry</button></span>
    : state.loading && open && !patch ? <span>Loading…</span>
    : !open ? <button type="button" className="diffs-file__show" onClick={(e) => { e.stopPropagation(); files.toggle(index, true) }}>{why && state.open === undefined ? `${FOLDED_WORD[why]} · ` : ''}Show diff</button>
    : said !== undefined && said !== null ? said
    : patch?.note ? <span title={patch.note}>{patch.note}</span>
    : patch?.tooLarge ? <span>Too large to show here</span>
    : patch && !patch.patch ? <span>{file.additions + file.deletions === 0 && file.change === 'renamed' ? 'Renamed, no changes' : 'Binary, or no changes to its text'}</span>
    : null
  const toggles = Boolean(patch?.patch) || !open
  return (
    <div className={`diffs-file is-${file.change}`} data-open={open ? '' : undefined} onClick={toggles ? (e) => { if (!selecting(e.currentTarget)) files.toggle(index) } : undefined}>
      <CaretDownIcon className="diffs-file__caret" size={11} weight="bold" aria-hidden />
      <span className={`diffs-file__change is-${file.change}`} title={file.change}>{CHANGE_LETTER[file.change]}</span>
      <span className="diffs-file__path superego-selectable" title={previous ? `${previous} → ${file.path}` : file.path}>
        {previous && <span className="diffs-file__dir">{previous} → </span>}<span className="diffs-file__dir">{file.path.slice(0, slash)}</span>{file.path.slice(slash)}
      </span>
      <span className="diffs-file__note">{shown}</span>
      {extra?.(file)}
      {counts && <span className="diffs-file__stat"><span className="stat--add">+{counts.additions}</span> <span className="stat--del">−{counts.deletions}</span></span>}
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
