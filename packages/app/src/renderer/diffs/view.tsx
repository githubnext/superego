// The kit's diffs, as a pane shows them: `DiffFilesView` draws a `DiffFiles` (files.ts) with the list (list.tsx), which
// is loaded with @pierre/diffs only as one is first shown, so it costs nothing at startup or to whoever never looks.
// `Diff` draws a unified diff's text the same way. `DiffWrapToggle` is the checkbox a pane puts in its bar over them.
import { lazy, Suspense, useCallback, useEffect, useMemo, useState, type ReactNode } from 'react'
import { DIFF_WRAP } from '../../shared/app-settings.ts'
import { useAppSetting } from '../client.ts'
import { Menu, TreeStructureIcon } from '@superegotools/ui'
import { PaneMessage } from '../panes.tsx'
import { PaneItem } from '../pane-header.tsx'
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
  /** More of the list to come: asked for (`onMore`) as its end nears. */
  more?: boolean
  onMore?(): void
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
  /** Show the collapsible changed-files tree beside the diff (`false`: collapsed; omitted: no tree wrapper). */
  tree?: boolean
  className?: string
}

/** Auto-open the file tree on larger diffs (>= 4 files), remembering manual toggles for the pane's lifetime. */
export const DIFF_TREE_AUTO = 4
export function useDiffTree(fileCount: number) {
  const [manual, setManual] = useState<boolean>()
  const open = fileCount > 1 && (manual ?? fileCount >= DIFF_TREE_AUTO)
  const toggle = useCallback(() => setManual((was) => !(was ?? fileCount >= DIFF_TREE_AUTO)), [fileCount])
  return { open, toggle }
}

/** Toggle the changed-files tree sidebar from a pane header or bar. */
export function DiffTreeToggle({ open, onToggle }: { open: boolean; onToggle(): void }) {
  const label = open ? 'Hide file tree' : 'Show file tree'
  return (
    <PaneItem
      label={label}
      icon={TreeStructureIcon}
      priority={35}
      menu={<Menu.CheckboxItem checked={open} onCheckedChange={onToggle}>File tree</Menu.CheckboxItem>}
    >
      <button
        type="button"
        className={`pane-header__button diffs-tree-toggle${open ? ' is-open' : ''}`}
        aria-label={label}
        aria-pressed={open}
        title={label}
        onClick={onToggle}
      >
        <TreeStructureIcon size={14} aria-hidden />
      </button>
    </PaneItem>
  )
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

// A diff's files as both halves read them (the daemon groups their hunks by intent): the protocol's.
export { parseDiff, type DiffFile } from '@superegotools/protocol'

let diffs = 0

/**
 * A unified diff's files (`git diff`'s text, or `parseDiff`'s files), drawn as `DiffFilesView` draws them, filling what
 * it's in: its core files first, then its tests, lockfiles and generated files, folded until asked for.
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
