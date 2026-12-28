// The kit's diffs, as a pane shows them: `DiffFilesView` draws a `DiffFiles` (files.ts) with the list (list.tsx), which
// is loaded with @pierre/diffs only as one is first shown, so it costs nothing at startup or to whoever never looks.
// `Diff` draws a unified diff's text the same way. `DiffWrapToggle` is the checkbox a pane puts in its bar over
// them, `DiffFoldersToggle` (with `useDiffFolders`) the button for its files by folder.
import { lazy, Suspense, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react'
import { DIFF_WRAP } from '../../shared/app-settings.ts'
import { useAppSetting } from '../client.ts'
import { useLocalState } from '../local-state.ts'
import { Menu, TreeStructureIcon } from '@superegotools/ui'
import { PaneMessage } from '../panes.tsx'
import { PaneAction, PaneItem } from '../pane-header.tsx'
import { WebViewPane } from '../web-view.tsx'
import type { DiffFile } from '@superegotools/protocol'
import { coreFirst, DiffFiles, foldedApart, splitDiff, type DiffEntry, type DiffPatch } from './files.ts'

/**
 * What a file's row says once its patch is here, in place of what the list says itself ("Binary, or no changes to its
 * text", "Too large to show here"); undefined: what the list says.
 */
export type DiffNote<F extends DiffEntry> = (file: F, patch: DiffPatch) => ReactNode | undefined
/** Something said at a line of a file's diff: on the old side (a removed line) or the new. */
export type DiffAnnotation<A> = { side: 'old' | 'new'; line: number; data: A }

export type DiffFilesViewProps<F extends DiffEntry, A = undefined> = {
  files: DiffFiles<F>
  /** More of the list to come: asked for (`onMore`) as its end nears, or by the user (`asked`: List more files). */
  more?: boolean
  onMore?(asked?: boolean): void
  note?: DiffNote<F>
  /** In a file's row, before its counts: a pane's own (an Open button, a count of comments). */
  extra?(file: F): ReactNode
  /** What's said at a file's lines, drawn under them by `renderAnnotation`. */
  annotations?(file: F): DiffAnnotation<A>[]
  renderAnnotation?(data: A): ReactNode
  /** Under the last file, in the same scroll. */
  footer?: ReactNode
  /** Sub-key for scroll position persistence (e.g. the diff base or tab). */
  scrollKey?: string
  /** Its files by folder, as the pane's `DiffFoldersToggle` has them (`useDiffFolders`). */
  folders?: DiffFolders | undefined
  className?: string
}

/** The list, drawn with @pierre/diffs: loaded as one is first shown, never before. */
const DiffList = lazy(() => import('./list.tsx')) as unknown as <F extends DiffEntry, A>(props: DiffFilesViewProps<F, A>) => ReactNode

/**
 * Changed files and their diffs in one virtualized scroll that fills what it's in: each file's row (how it changed, its
 * path, +N −N), its diff fetched as it's scrolled to, highlighted (as plain text past 2,000 lines); lockfiles, generated
 * files and large diffs folded until asked for (as its `DiffFiles` says). Its text is selectable; a diff's line numbers
 * aren't copied.
 */
export function DiffFilesView<F extends DiffEntry, A = undefined>(props: DiffFilesViewProps<F, A>) {
  useEffect(() => {
    props.files.resume()
    return () => props.files.close()
  }, [props.files])
  return (
    <Suspense fallback={<PaneMessage>Loading…</PaneMessage>}>
      <DiffList<F, A> {...props} />
    </Suspense>
  )
}

/**
 * "Wrap lines": a quiet checkbox for the bar over a pane's diffs, at its end. One setting of the app's (Settings →
 * Workspace), so every diff in every window follows it. In a pane's header, short of room, it's among the first to go:
 * a checkbox row of its ···. What failed in changing it goes to `onError` (none: a try again began), for the pane to say
 * where its other failures show, under its bar: the checkbox may be in the ··· by then.
 */
export function DiffWrapToggle({ onError }: { onError(message: string | undefined): void }) {
  const [wrap, setWrap] = useAppSetting<boolean>(DIFF_WRAP)
  const turn = (on: boolean) => {
    onError(undefined)
    setWrap(on).catch((error: unknown) => {
      console.error(`diffs: ${on ? 'wrapping' : 'unwrapping'} lines failed:`, error)
      onError(`Couldn't ${on ? 'wrap' : 'unwrap'} lines: ${error instanceof Error ? error.message : String(error)}`)
    })
  }
  return (
    <PaneItem label="Wrap lines" priority={20} menu={<Menu.CheckboxItem checked={wrap === true} onCheckedChange={turn}>Wrap lines</Menu.CheckboxItem>}>
      <label className="diffs-wrap">
        <input type="checkbox" checked={wrap === true} onChange={(e) => turn(e.target.checked)} />
        Wrap lines
      </label>
    </PaneItem>
  )
}

/** From this wide, a pane has room for its files by folder beside the diffs. */
const BESIDE = 720

/**
 * A pane's files by folder: beside its diffs (`beside`), or over them, to pick one from (`picker`). The list says how
 * wide it is (`fit`). `closed`: the folders closed, by path (`fold` closes one or opens it again); `button`: around Folders.
 */
export type DiffFolders = {
  shown: 'beside' | 'picker' | undefined; toggle(): void; close(): void; fit(width: number): void
  closed: ReadonlySet<string>; fold(folder: string): void; button: RefObject<HTMLSpanElement | null>
}

/** The folders closed in each pane, as this window lives: as they were when the pane's drawn again, or its Files are. */
const closedIn = new Map<string, ReadonlySet<string>>()

/**
 * Whether a pane shows its files by folder. Beside the diffs, as the user last chose in a pane that wide, off until
 * they do; in a narrower one, a picker, closed until asked for each time.
 */
export function useDiffFolders(): DiffFolders {
  const [beside, setBeside] = useLocalState('diffs.folders', false, { shared: true })
  const [picking, setPicking] = useState(false)
  const [wide, setWide] = useState(false)
  const close = useCallback(() => setPicking(false), [])
  const fit = useCallback((width: number) => { setWide(width >= BESIDE); if (width >= BESIDE) close() }, [close])
  const pane = useContext(WebViewPane)
  const key = pane && `${pane.machine}/${pane.thread}/${pane.pane}`
  const [closed, setClosed] = useState<ReadonlySet<string>>(() => (key && closedIn.get(key)) || new Set())
  useEffect(() => { if (key) closedIn.set(key, closed) }, [key, closed])
  const fold = useCallback((folder: string) => setClosed((was) => { const next = new Set(was); if (!next.delete(folder)) next.add(folder); return next }), [])
  const button = useRef<HTMLSpanElement>(null)
  return {
    shown: wide ? beside ? 'beside' : undefined : picking ? 'picker' : undefined,
    toggle: wide ? () => setBeside(!beside) : () => setPicking(!picking), close, fit, closed, fold, button,
  }
}

/** "Folders": the button for the bar over a pane's diffs, on while its files by folder show. */
export function DiffFoldersToggle({ folders }: { folders: DiffFolders }) {
  return (
    <span ref={folders.button} style={{ display: 'contents' }}>
      <PaneAction label="Folders" icon={TreeStructureIcon} iconOnly priority={55} className="diffs-folders-toggle" pressed={folders.shown !== undefined} onClick={folders.toggle} />
    </span>
  )
}

// A diff's files as both halves read them (the daemon groups their hunks by intent): the protocol's.
export { parseDiff, type DiffFile } from '@superegotools/protocol'

let diffs = 0

/**
 * A unified diff's files (`git diff`'s text, or `parseDiff`'s files), drawn as `DiffFilesView` draws them, filling what
 * it's in: its source first, then docs and config, then its tests, lockfiles and generated files, folded until asked for.
 */
export function Diff({ diff }: { diff: string | DiffFile[] }) {
  const files = useMemo(() => {
    const { files: listed, patches } = typeof diff === 'string' ? splitDiff(diff) : {
      files: diff.map((f): DiffEntry => ({ path: f.path, change: 'modified', additions: f.added, deletions: f.removed })),
      // Its hunks, from the first `@@` (none for a binary file, or a rename without changes).
      patches: diff.map((f): DiffPatch => { const at = f.lines.findIndex((l) => l.startsWith('@@')); return at < 0 ? {} : { patch: f.lines.slice(at).join('\n') } }),
    }
    const patchOf = new Map(listed.map((f, i) => [f, patches[i]]))
    const made = new DiffFiles(async (_from, chunk) => chunk.map((f) => patchOf.get(f)), { chunk: 50, atOnce: 1, fold: foldedApart })
    made.set(coreFirst(listed), `diff-${++diffs}`)
    return made
  }, [diff])
  if (!files.files.length) return <PaneMessage>No changes.</PaneMessage>
  return <DiffFilesView files={files} />
}
