// The kit's diffs by folder (Folders, in a pane's bar): the list's files as a tree (folders.ts) beside them where the
// pane's wide, over them to pick one from where it isn't. The file being read is marked and kept in view as the diffs
// scroll; picking one goes to it, the diffs' order as it was. Only the rows on screen are in the page: each a file's
// state as `DiffFiles` has it now, never fetched for the tree's sake.
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type KeyboardEvent, type RefObject } from 'react'
import { CaretDownIcon } from '@superegotools/ui'
import { useMedia } from '../media.ts'
import { CHANGE_LETTER, type DiffEntry, type DiffFiles } from './files.ts'
import { folderOf, folderRows, folderTree, type FolderRow } from './folders.ts'

/** Rows drawn past each end of what's on screen, and kept between the marked file and the edge it's scrolled in from. */
const OVERSCAN = 6
const MARGIN = 2
/** The last row while there's more of the list to come. */
const MORE: FolderRow = { key: '/more', name: 'List more files', depth: 0, nth: 1, of: 1 }

export function FolderView<F extends DiffEntry>({ files, diffs, held, atTop, picker, onPick, onClose, onMore }: {
  files: DiffFiles<F>
  /** What the diffs scroll in: followed, and given the keyboard once it's done here. */
  diffs: RefObject<HTMLElement | null>
  /** The file gone to, the one being read until the user scrolls on; else the one at the top (`atTop`). */
  held: string | undefined
  atTop(): string | undefined
  /** Over the diffs, to pick one file: it takes the keyboard, and closes (`onClose`) once one's picked. */
  picker: boolean
  onPick(path: string): void
  onClose(): void
  /** The list's next page, while there's one. */
  onMore?: (() => void) | undefined
}) {
  const list = useSyncExternalStore(useCallback((changed) => files.subscribe((c) => { if (c.kind === 'list') changed() }), [files]), () => files.files)
  const [closed, setClosed] = useState<ReadonlySet<string>>(new Set())
  const tree = useMemo(() => folderTree(list), [list])
  const rows = useMemo(() => [...folderRows(tree, closed), ...onMore ? [MORE] : []], [tree, closed, Boolean(onMore)])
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
  /** Where the arrows are: the marked row, until they move. */
  const [cursor, setCursor] = useState<string>()
  useEffect(() => setCursor(undefined), [reading])
  const here = rowOf(cursor) ?? marked ?? 0

  // Which rows are on screen, and where they stay: as rows come and go, the one marked if it's in view, else the first.
  const height = useMedia('(pointer: coarse)') ? 36 : 26
  const box = useRef<HTMLDivElement>(null)
  const [first, setFirst] = useState(0)
  const [shown, setShown] = useState(0)
  const stay = useRef<{ key: string; y: number }>(undefined)
  const inView = (el: HTMLElement, row: number | undefined): row is number => row !== undefined && row * height >= el.scrollTop && (row + 1) * height <= el.scrollTop + el.clientHeight
  const hold = (row: number) => { const key = rows[row]?.key; if (key !== undefined && box.current) stay.current = { key, y: row * height - box.current.scrollTop } }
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
    onClose()
  }
  const choose = (row: FolderRow) => {
    if (row === MORE) return onMore?.()
    if (row.files !== undefined) {
      hold(at.get(row.key)!)
      return setClosed((was) => { const next = new Set(was); if (!next.delete(row.key)) next.add(row.key); return next })
    }
    onPick(row.key)
    if (picker) { toDiffs(); onClose() }
  }
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey && event.key !== 'Tab') return
    // Tab goes on from what opened it: nothing under it takes the keyboard.
    if (event.key === 'Tab') return picker ? leave() : undefined
    const row = rows[here]
    const go = (to: number | undefined) => { const next = to === undefined ? undefined : rows[to]; if (next) { setCursor(next.key); reveal(to) } }
    const keys: Record<string, () => void> = {
      ArrowDown: () => go(here + 1), ArrowUp: () => go(here - 1), Home: () => go(0), End: () => go(rows.length - 1),
      ArrowRight: () => { if (row?.open === false) choose(row); else if (row?.open) go(here + 1) },
      ArrowLeft: () => { if (row?.open) choose(row); else if (row) go(rowOf(folderOf(row.key))) },
      Enter: () => { if (row) choose(row) }, ' ': () => { if (row) choose(row) },
      Escape: leave,
    }
    if (!keys[event.key]) return
    event.preventDefault()
    keys[event.key]!()
  }

  const id = useId()
  const from = Math.max(0, Math.min(first, rows.length - shown) - OVERSCAN)
  const drawn = rows.slice(from, first + shown + OVERSCAN)
  return (
    <>
      {picker && <div className="diffs-folders__away" onClick={onClose} />}
      <div className={`diffs-folders${picker ? ' is-picker' : ''}`}>
        <div ref={box} className="diffs-folders__list" role="tree" aria-label="Changed files" tabIndex={0} data-keyed={cursor === undefined ? undefined : ''} onScroll={measure} onKeyDown={onKeyDown}
          aria-activedescendant={here >= from && here < from + drawn.length ? `${id}${here}` : undefined}>
          <div role="none" style={{ boxSizing: 'border-box', height: rows.length * height, paddingTop: from * height }}>
            {drawn.map((row, i) => (
              <div key={row.key} id={`${id}${from + i}`} role="treeitem" aria-level={row.depth + 1} aria-posinset={row.nth} aria-setsize={row.of} aria-selected={from + i === marked} aria-expanded={row.open}
                className={`diffs-folders__row${from + i === here ? ' is-here' : ''}`}
                style={{ height, paddingLeft: 8 + row.depth * 12 }} onClick={() => { setCursor(undefined); choose(row) }}>
                {row.files !== undefined ? <><CaretDownIcon className="diffs-folders__caret" size={10} weight="bold" aria-hidden /><span className="diffs-folders__name" title={row.key}>{row.name}</span><span className="diffs-folders__count">{row.files.toLocaleString()}</span></>
                  : row === MORE ? <span className="diffs-folders__name">{row.name}</span>
                  : <FileInFolder files={files} path={row.key} name={row.name} />}
              </div>
            ))}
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
