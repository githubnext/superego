// A folder to start a thread in: typed, or picked from the folders a machine's threads worked in, most recent first,
// each by its name with the folder it's in beside it. The list opens when asked for (`open()`: the field's key), on ↓,
// a click or typing, and narrows as you type; ↑↓ move, ⏎ takes one, esc closes it (a second esc, the dialog).
// What's typed as a path (`/…`, `~…`, or with a `/` in it) lists the folders in its folder on the machine too, first
// (`file.folders`, from that machine's daemon: it may be another computer): those the last part matches, the dotted ones
// once it starts with a dot. ⏎ or Tab on one completes it, a `/` after it, listing what's in it in turn; ⏎ with none lit
// keeps what's typed. Browse… beside it (`browse`) is the system's folder picker on this computer, and elsewhere (another
// machine, a browser) the list itself, from the folder typed or home.
import { forwardRef, useEffect, useImperativeHandle, useRef, useState, type KeyboardEvent } from 'react'
import type { ThreadInfo } from '@superegotools/protocol'
import { Button, TextField } from '@superegotools/ui'
import { APP } from '../shared/app-settings.ts'
import type { MachineEntry } from '../shared/bridge.ts'
import { has } from './client.ts'
import { useRegistry } from './registry.tsx'
import { score } from './score.ts'
import { shortPath } from './short-path.ts'

/** The projects `threads` worked in (each repository by its main checkout), the most recently active first. */
export function recentFolders(threads: readonly ThreadInfo[]): string[] {
  const sorted = threads.slice().sort((a, b) => (b.activeAt ?? b.createdAt) - (a.activeAt ?? a.createdAt))
  return [...new Set(sorted.map((t) => t.project.root))]
}

/**
 * Those of `folders` that `query` matches, best first: by the folder's name, then its whole path (as typed, `~` and
 * all); the most recent first among equals.
 */
export function matchFolders(folders: readonly string[], query: string): string[] {
  const q = query.trim()
  if (!q) return [...folders]
  const rank = (folder: string) => Math.max(score(folder.split('/').at(-1) ?? folder, q) * 2, score(folder, q), score(shortPath(folder), q))
  return folders.map((folder, index) => ({ folder, index, rank: rank(folder) }))
    .filter((f) => f.rank > 0)
    .sort((a, b) => b.rank - a.rank || a.index - b.index)
    .map((f) => f.folder)
}

/**
 * What's typed, as a path: the folder to list (`dir`, as typed, ending in `/`) and the last part, that narrows it
 * (`name`). Undefined when it doesn't read as a path: no `/` in it, nor a start of `~`.
 */
export function pathQuery(typed: string): { dir: string; name: string } | undefined {
  const text = typed.trimStart()
  if (text === '~') return { dir: '~/', name: '' }
  const at = text.lastIndexOf('/')
  if (at < 0) return undefined
  return { dir: text.slice(0, at + 1), name: text.slice(at + 1) }
}

/** Those of a folder's `folders` (by name) that `name` matches: those it starts first, then by `score`; by name among equals. */
export function matchNames(folders: readonly string[], name: string): string[] {
  return folders.map((folder) => ({ folder, rank: score(folder, name) }))
    .filter((f) => f.rank > 0)
    .sort((a, b) => b.rank - a.rank || a.folder.localeCompare(b.folder))
    .map((f) => f.folder)
}

/** How many the list shows at most: it scrolls, and typing finds the rest. */
const SHOWN = 50

/**
 * A row of the list: a folder in the folder typed (`child`, ⏎ completes it; where it is, what's typed), or one of the
 * recent ones, `where` it is beside its name.
 */
type Row = { folder: string; name: string; where?: string; child?: boolean }

/** A folder's listing as the machine gave it, or why there's none. */
type Listing = { dir: string; hidden: boolean; path?: string; folders?: string[]; problem?: string }

/** The field, to its dialog: go to it, its list open. */
export type FolderFieldHandle = { open(): void }

export const FolderField = forwardRef<FolderFieldHandle, {
  value: string
  onChange(folder: string): void
  folders: readonly string[]
  /** Said under the list: why some folders may be missing. */
  problem?: string
  autoFocus?: boolean
  /** The machine the folder is on: what's typed as a path lists its folders there. */
  machine?: MachineEntry
  /** A Browse… button beside it. */
  browse?: boolean
}>(function FolderField({ value, onChange, folders, problem, autoFocus, machine, browse }, ref) {
  const dispatch = useRegistry().router.dispatch
  const [open, setOpen] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  // What narrows the list: what was typed since it opened. Opened on a folder already there, it lists them all.
  const [query, setQuery] = useState<string>()
  // The lit row; -1, none (⏎ keeps what's typed).
  const [active, setActive] = useState(0)
  // Why Browse… couldn't pick one.
  const [failure, setFailure] = useState<string>()
  const lists = Boolean(machine && has(machine, 'file-folders'))
  const asked = lists && query !== undefined ? pathQuery(query) : undefined
  const hidden = Boolean(asked?.name.startsWith('.'))
  const [listing, setListing] = useState<Listing>()
  // The listings had, by machine and folder: typing on in a folder asks it once.
  const cache = useRef(new Map<string, Listing>())
  useEffect(() => { cache.current.clear(); setListing(undefined) }, [machine?.id])
  useEffect(() => {
    if (!asked || !machine) return
    const { dir } = asked
    const key = `${hidden}:${dir}`
    const had = cache.current.get(key)
    if (had) return setListing(had)
    // A moment after the typing stops, and only the last folder asked about is shown.
    let live = true
    const timer = setTimeout(() => {
      dispatch('file.folders', { path: dir, ...(hidden ? { hidden } : {}) }, { machine: machine.id, source: 'folder field' }).then(
        (said) => {
          const got = { dir, hidden, ...said as { path: string; folders: string[] } }
          cache.current.set(key, got)
          if (live) setListing(got)
        },
        (error: Error & { kind?: string }) => {
          // Not there, or not a folder: what's typed says so; anything else is a failure.
          if (error.kind !== 'not_found' && error.kind !== 'invalid' && error.kind !== 'forbidden') console.error(`Listing ${dir} on ${machine.id} failed`, error)
          if (live) setListing({ dir, hidden, problem: error.message })
        })
    }, 120)
    return () => { live = false; clearTimeout(timer) }
  }, [asked?.dir, hidden, machine?.id, lists])
  const here = asked && listing?.dir === asked.dir && listing.hidden === hidden ? listing : undefined
  const children: Row[] = asked && here?.folders
    ? matchNames(here.folders, asked.name).map((name) => ({ folder: `${asked.dir}${name}/`, name, child: true }))
    : []
  const inside = new Set(children.map((row) => `${here!.path!.replace(/\/$/, '')}/${row.name}`))
  const recent: Row[] = matchFolders(folders, query ?? '').filter((folder) => !inside.has(folder))
    .map((folder) => ({ folder, name: folder.split('/').at(-1) || folder, where: shortPath(folder.slice(0, folder.lastIndexOf('/')) || '/') }))
  const shown = [...children, ...recent].slice(0, SHOWN)
  const said = failure ?? here?.problem ?? problem
  const show = (from = value.endsWith('/') ? value : undefined) => {
    setOpen(true)
    setQuery(from)
    setFailure(undefined)
    const at = from === undefined ? folders.indexOf(value) : -1
    setActive(from !== undefined ? -1 : at >= 0 && at < SHOWN ? at : 0)
  }
  // Typed, or completed: the list narrowed to it, lit on the first match of a name being typed.
  const typed = (text: string) => {
    onChange(text)
    setQuery(text)
    setFailure(undefined)
    const path = lists ? pathQuery(text) : undefined
    setActive(path && !path.name ? -1 : 0)
    setOpen(true)
  }
  // The lit one in sight, as ↑↓ move it.
  const list = useRef<HTMLDivElement>(null)
  useEffect(() => { list.current?.querySelector('.is-active')?.scrollIntoView({ block: 'nearest' }) }, [active, open])
  useImperativeHandle(ref, () => ({ open() { input.current?.focus(); show() } }), [folders, value])
  const take = (row: Row) => {
    if (row.child) return typed(row.folder)
    onChange(row.folder)
    setOpen(false)
  }
  const pick = async () => {
    if (!machine) return
    if (machine.id !== 'local' || window.superego.web) {
      // Not this computer's disk: the list is the browser, from the folder typed (or home).
      const start = value.trim() || '~'
      const field = input.current
      field?.focus()
      typed(start.endsWith('/') ? start : `${start}/`)
      // Its end in sight, where the folders listed go on from.
      requestAnimationFrame(() => { if (field) { field.setSelectionRange(field.value.length, field.value.length); field.scrollLeft = field.scrollWidth } })
      return
    }
    try {
      const chosen = await window.superego.call(APP, 'app.pickFolder', { defaultPath: value.trim() || undefined }) as string | null
      if (chosen) onChange(chosen)
    } catch (e) {
      console.error('Picking a folder failed', e)
      input.current?.focus()
      show()
      setFailure(`Couldn't pick a folder: ${(e as Error).message}`)
    }
  }
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.metaKey || event.ctrlKey || event.altKey) return
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      if (!open) return show()
      const down = event.key === 'ArrowDown'
      if (shown.length) setActive(active < 0 ? (down ? 0 : shown.length - 1) : (active + (down ? 1 : -1) + shown.length) % shown.length)
    } else if (event.key === 'Enter' && open && (shown[active] || asked)) {
      // Taken (a folder in it completed), or, none lit, what's typed kept: the list closes, nothing more.
      event.preventDefault()
      if (shown[active]) take(shown[active]!)
      else setOpen(false)
    } else if (event.key === 'Tab' && !event.shiftKey && open && (shown[active] ?? children[0])) {
      event.preventDefault()
      take(shown[active] ?? children[0]!)
    } else if (event.key === 'Escape' && open) {
      // Only the list closes: not the dialog.
      event.preventDefault()
      event.stopPropagation()
      setOpen(false)
    }
  }
  const field = (
    <div className="folder-field">
      <TextField ref={input} aria-label="Folder" placeholder="Home folder" value={value} role="combobox" aria-expanded={open} aria-autocomplete="list"
        spellCheck={false} autoComplete="off" autoFocus={autoFocus}
        onBlur={() => setOpen(false)} onKeyDown={onKeyDown} onClick={() => { if (!open) show() }}
        onChange={(e) => typed(e.target.value)} />
      {open && (shown.length > 0 || said) && (
        <div ref={list} className="folder-field__list" role="listbox" aria-label="Folders">
          {shown.map((row, index) => (
            <div key={row.child ? `in:${row.folder}` : row.folder} role="option" aria-selected={index === active}
              className={`folder-field__item ${row.child ? 'folder-field__item--child' : ''} ${index === active ? 'is-active' : ''}`}
              onMouseEnter={() => setActive(index)} onMouseDown={(e) => { e.preventDefault(); take(row) }}>
              <span className="folder-field__name">{row.name}{row.child ? '/' : ''}</span>
              {row.where && <span className="folder-field__path">{row.where}</span>}
            </div>
          ))}
          {said && <div className="folder-field__problem">{said}</div>}
        </div>
      )}
    </div>
  )
  if (!browse || !machine) return field
  // On this computer, the system's picker; elsewhere, only where the machine lists its folders.
  const canBrowse = (machine.id === 'local' && !window.superego.web) || lists
  return (
    <div className="folder-field__row">
      {field}
      {canBrowse && <Button className="folder-field__browse" onClick={() => void pick()}>Browse…</Button>}
    </div>
  )
})
