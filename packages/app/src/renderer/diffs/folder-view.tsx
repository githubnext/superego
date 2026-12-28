// The kit's diffs by folder (Folders, in a pane's bar): the list's files as a tree (folders.ts) beside them where the
// pane's wide, over them to pick one from where it isn't. The file being read is marked and kept in view as the diffs
// scroll; picking one goes to it, the diffs' order as it was. Only the rows on screen are in the page: each a file's
// state as `DiffFiles` has it now, never fetched for the tree's sake.
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type KeyboardEvent, type RefObject } from 'react'
import { CaretDownIcon } from '@superegotools/ui'
import { useMedia } from '../media.ts'
import { CHANGE_LETTER, type DiffEntry, type DiffFiles } from './files.ts'
import type { DiffFolders } from './view.tsx'
import { folderOf, folderRows, folderTree } from './folders.ts'

/** Rows drawn past each end of what's on screen, and kept between the marked file and the edge it's scrolled in from. */
const OVERSCAN = 6
const MARGIN = 2
/** The last row while there's more of the list to come, List more files: none of the tree's, so never a path. */
const MORE = Symbol('more')

export function FolderView<F extends DiffEntry>({ files, folders, diffs, held, atTop, onPick, onMore }: {
  files: DiffFiles<F>
  /** How it's shown. Over the diffs (`picker`), to pick one file, it takes the keyboard, and closes once one's picked. */
  folders: DiffFolders
  /** What the diffs scroll in: followed, and given the keyboard once it's done here. */
  diffs: RefObject<HTMLElement | null>
  /** The file gone to, the one being read until the user scrolls on; else the one at the top (`atTop`). */
  held: string | undefined
  atTop(): string | undefined
  onPick(path: string): void
  /** The list's next page, while there's one. */
  onMore?: (() => void) | undefined
}) {
  const list = useSyncExternalStore(useCallback((changed) => files.subscribe((c) => { if (c.kind === 'list') changed() }), [files]), () => files.files)
  const { closed, fold, close, button } = folders
  const picker = folders.shown === 'picker'
  const tree = useMemo(() => folderTree(list), [list])
  const rows = useMemo(() => folderRows(tree, closed), [tree, closed])
  const count = rows.length + (onMore ? 1 : 0)
  const at = useMemo(() => new Map(rows.map((row, i) => [row.key, i])), [rows])
  /** A file's row, or the closed folder's it's in. */
  const rowOf = (key: string | undefined) => {
    for (let k = key; k; k = folderOf(k)) if (at.has(k)) return at.get(k)
    return undefined
  }

  // The file being read, asked once a frame as the diffs scroll or change.
  const [top, setTop] = useState(atTop)
  useEffect(() => {
    let frame = 0
    const look = () => { frame ||= requestAnimationFrame(() => { frame = 0; setTop(atTop()) }) }
    look()
    const el = diffs.current
    el?.addEventListener('scroll', look, { passive: true })
    const off = files.subscribe(look)
    return () => { cancelAnimationFrame(frame); el?.removeEventListener('scroll', look); off() }
  }, [files, diffs, atTop])
  const reading = held !== undefined && files.indexOf(held) >= 0 ? held : top
  const marked = rowOf(reading)
  /** Where the arrows are: the marked row, until they move. On List more files: at the end, there or not once it's all listed. */
  const [cursor, setCursor] = useState<string | typeof MORE>()
  useEffect(() => setCursor(undefined), [reading])
  const here = cursor === MORE ? count - 1 : rowOf(cursor) ?? marked ?? 0

  // Which rows are on screen, and where they stay: as rows come and go, the one marked if it's in view, else the first.
  const height = useMedia('(pointer: coarse)') ? 36 : 26
  const box = useRef<HTMLDivElement>(null)
  const panel = useRef<HTMLDivElement>(null)
  const [first, setFirst] = useState(0)
  const [shown, setShown] = useState(0)
  const stay = useRef<{ key: string; y: number }>(undefined)
  const inView = (el: HTMLElement, row: number | undefined): row is number => row !== undefined && row * height >= el.scrollTop && (row + 1) * height <= el.scrollTop + el.clientHeight
  const hold = (row: number) => { const key = rows[row]?.key; stay.current = key === undefined ? undefined : { key, y: row * height - box.current!.scrollTop } }
  const measure = () => {
    const el = box.current
    if (!el) return
    const from = Math.floor(el.scrollTop / height)
    setFirst(from)
    setShown(Math.ceil(el.clientHeight / height) + 1)
    hold(inView(el, marked) ? marked : from)
  }
  const reveal = (row: number | undefined) => {
    const el = box.current
    if (!el || row === undefined) return
    if (!inView(el, row)) el.scrollTop = row * height < el.scrollTop ? (row - MARGIN) * height : (row + 1 + MARGIN) * height - el.clientHeight
    measure()
  }
  const revealed = useRef<string>(undefined)
  useLayoutEffect(() => {
    const row = stay.current && at.get(stay.current.key)
    if (row !== undefined) box.current!.scrollTop = row * height - stay.current!.y
    if (revealed.current !== reading) reveal(marked)
    revealed.current = reading
    measure()
  }, [rows, reading, height])
  const resized = useRef(() => {})
  resized.current = () => { if (stay.current && at.get(stay.current.key) === marked) reveal(marked); else measure() }
  useLayoutEffect(() => {
    if (typeof ResizeObserver === 'undefined') return
    const watch = new ResizeObserver(() => resized.current())
    watch.observe(box.current!)
    return () => watch.disconnect()
  }, [])

  // The keyboard: taken as the picker opens. Escape gives it back to what opened it; a file picked, or the view going
  // while it has it (the pane resized), to the diffs.
  const [opener] = useState(() => document.activeElement)
  const toDiffs = () => diffs.current?.focus({ preventScroll: true })
  useLayoutEffect(() => {
    const el = box.current!
    if (picker) el.focus({ preventScroll: true })
    return () => { if (el.contains(document.activeElement)) toDiffs() }
  }, [picker])
  const leave = () => {
    if (!picker) return toDiffs()
    if (opener instanceof HTMLElement) opener.focus({ preventScroll: true })
    if (document.activeElement !== opener || opener === document.body) toDiffs()
    close()
  }
  // A click anywhere else closes the picker, but on Folders, which does itself. The keyboard is where the click put it by
  // then; one that puts it nowhere (over the diffs) leaves it here, for the diffs as this goes.
  useEffect(() => {
    if (!picker) return
    const away = ({ target }: MouseEvent) => {
      if (target instanceof Node && !panel.current?.contains(target) && !button.current?.contains(target)) close()
    }
    window.addEventListener('click', away, true)
    return () => window.removeEventListener('click', away, true)
  }, [picker, close, button])
  /** The row at `index`, chosen: a folder opened or closed, a file gone to, or (past the tree's) more of the list. */
  const choose = (index: number) => {
    const row = rows[index]
    if (!row) return onMore?.()
    if (row.files !== undefined) { hold(index); return fold(row.key) }
    onPick(row.key)
    if (picker) { toDiffs(); close() }
  }
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey && event.key !== 'Tab') return
    // Tab goes on from what opened it: nothing under it takes the keyboard.
    if (event.key === 'Tab') return picker ? leave() : undefined
    const row = rows[here]
    const go = (to: number | undefined) => { if (to !== undefined && to >= 0 && to < count) { setCursor(rows[to]?.key ?? MORE); reveal(to) } }
    const keys: Record<string, () => void> = {
      ArrowDown: () => go(here + 1), ArrowUp: () => go(here - 1), Home: () => go(0), End: () => go(count - 1),
      ArrowRight: () => { if (row?.open === false) choose(here); else if (row?.open) go(here + 1) },
      ArrowLeft: () => { if (row?.open) choose(here); else if (row) go(rowOf(folderOf(row.key))) },
      Enter: () => choose(here), ' ': () => choose(here),
      Escape: leave,
    }
    if (!keys[event.key]) return
    event.preventDefault()
    keys[event.key]!()
  }

  const id = useId()
  const from = Math.max(0, Math.min(first, count - shown) - OVERSCAN)
  const to = Math.min(count, first + shown + OVERSCAN)
  /** What any row has, by where it is. */
  const placed = (index: number, depth: number) => ({
    id: `${id}${index}`, role: 'treeitem', 'aria-level': depth + 1, className: `diffs-folders__row${index === here ? ' is-here' : ''}`,
    style: { height, paddingLeft: 8 + depth * 12 }, onClick: () => { setCursor(undefined); choose(index) },
  })
  return (
    <>
      {/* (Its own click too: Safari on an iPad makes none of a tap on what doesn't take one.) */}
      {picker && <div className="diffs-folders__away" onMouseDown={(event) => event.preventDefault()} onClick={close} />}
      <div ref={panel} className={`diffs-folders${picker ? ' is-picker' : ''}`}>
        <div ref={box} className="diffs-folders__list" role="tree" aria-label="Changed files" tabIndex={0} data-keyed={cursor === undefined ? undefined : ''} onScroll={measure} onKeyDown={onKeyDown}
          aria-activedescendant={here >= from && here < to ? `${id}${here}` : undefined}>
          <div role="none" style={{ boxSizing: 'border-box', height: count * height, paddingTop: from * height }}>
            {rows.slice(from, to).map((row, i) => (
              <div key={row.key} {...placed(from + i, row.depth)} aria-posinset={row.nth} aria-setsize={row.of} aria-selected={from + i === marked} aria-expanded={row.open}>
                {row.files !== undefined ? <><CaretDownIcon className="diffs-folders__caret" size={10} weight="bold" aria-hidden /><span className="diffs-folders__name" title={row.key}>{row.name}</span><span className="diffs-folders__count">{row.files.toLocaleString()}</span></>
                  : <FileInFolder files={files} path={row.key} name={row.name} />}
              </div>
            ))}
            {onMore && to === count && <div {...placed(rows.length, 0)}><span className="diffs-folders__name">List more files</span></div>}
          </div>
        </div>
      </div>
    </>
  )
}

/** A file in its row: how it changed, its name, and its lines, once they're counted. */
function FileInFolder<F extends DiffEntry>({ files, path, name }: { files: DiffFiles<F>; path: string; name: string }) {
  useSyncExternalStore(
    useCallback((changed) => files.subscribe((c) => { if (c.kind === 'list' || c.index === files.indexOf(path)) changed() }), [files, path]),
    () => { const i = files.indexOf(path); return `${files.generation}/${i < 0 ? i : files.state(i).version}` },
  )
  const index = files.indexOf(path)
  const file = files.files[index]
  if (!file) return null
  // One the list didn't count has the count its patch gave: not one from before the list was given again.
  const counts = file.uncounted && files.state(index).stale ? undefined : files.counts(index)
  return (
    <>
      <span className={`diffs-file__change is-${file.change}`} title={file.change}>{CHANGE_LETTER[file.change]}</span>
      <span className="diffs-folders__name" title={file.previous ? `${file.previous} → ${path}` : path}>{name}</span>
      {counts && <span className="diffs-file__stat"><span className="stat--add">+{counts.additions}</span> <span className="stat--del">−{counts.deletions}</span></span>}
    </>
  )
}
