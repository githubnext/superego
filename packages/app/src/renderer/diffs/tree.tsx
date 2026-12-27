// Collapsible file tree sidebar for DiffFilesView: navigates changed files by review relevance (Core code cleanly at
// the top, secondary tiers under quiet hairline dividers) or by compacted folder hierarchy, synced with scroll.
import { useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { CaretDownIcon, FolderOpenIcon, MagnifyingGlassIcon } from '@superegotools/ui'
import { CHANGE_LETTER, diffRelevance, RELEVANCE_LABEL, RELEVANCE_ORDER, type DiffEntry, type DiffFiles, type DiffRelevance } from './files.ts'

export type TreeMode = 'relevance' | 'folders'

export type FolderNode = {
  kind: 'folder'
  path: string
  name: string
  children: TreeNode[]
  count: number
}

export type FileNode = {
  kind: 'file'
  path: string
  name: string
  file: DiffEntry
  relevance: DiffRelevance
}

export type TreeNode = FolderNode | FileNode

const FILTER_AUTO = 12

type MutableFolder = { path: string; name: string; folders: Map<string, MutableFolder>; files: FileNode[] }

/** Build a sorted, single-child-compacted folder tree from a flat list of changed files. */
export function buildFileTree(files: readonly DiffEntry[]): TreeNode[] {
  const root: MutableFolder = { path: '', name: '', folders: new Map(), files: [] }
  for (const file of files) {
    const parts = file.path.split('/')
    const name = parts.pop()!
    let dir = root
    let acc = ''
    for (const seg of parts) {
      acc = acc ? `${acc}/${seg}` : seg
      let next = dir.folders.get(seg)
      if (!next) {
        next = { path: acc, name: seg, folders: new Map(), files: [] }
        dir.folders.set(seg, next)
      }
      dir = next
    }
    dir.files.push({ kind: 'file', path: file.path, name, file, relevance: diffRelevance(file.path, file.generated) })
  }

  const finalize = (folder: MutableFolder): TreeNode[] => {
    const dirs: FolderNode[] = [...folder.folders.values()]
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((sub) => {
        let cur = sub
        let name = sub.name
        while (cur.files.length === 0 && cur.folders.size === 1) {
          const [only] = cur.folders.values()
          cur = only!
          name = `${name}/${cur.name}`
        }
        const children = finalize(cur)
        const count = children.reduce((sum, child) => sum + (child.kind === 'folder' ? child.count : 1), 0)
        return { kind: 'folder', path: cur.path, name, children, count }
      })
    const sortedFiles = [...folder.files].sort((a, b) => a.name.localeCompare(b.name))
    return [...dirs, ...sortedFiles]
  }

  return finalize(root)
}

/** Group changed files into non-empty review relevance buckets, preserving each bucket's order. */
export function groupByRelevance(files: readonly DiffEntry[]): { tier: DiffRelevance; label: string; files: DiffEntry[] }[] {
  const buckets = new Map<DiffRelevance, DiffEntry[]>()
  for (const file of files) {
    const tier = diffRelevance(file.path, file.generated)
    const list = buckets.get(tier)
    if (list) list.push(file)
    else buckets.set(tier, [file])
  }
  return RELEVANCE_ORDER
    .filter((tier) => buckets.has(tier))
    .map((tier) => ({ tier, label: RELEVANCE_LABEL[tier], files: buckets.get(tier)! }))
}

const basename = (path: string) => {
  const slash = path.lastIndexOf('/')
  return slash >= 0 ? path.slice(slash + 1) : path
}

const parentHint = (path: string) => {
  const slash = path.lastIndexOf('/')
  if (slash <= 0) return ''
  const dir = path.slice(0, slash)
  const prev = dir.lastIndexOf('/')
  return prev >= 0 ? dir.slice(prev + 1) : dir
}

/**
 * Collapsible navigation rail beside `CodeView`: Core code leads cleanly at the top with secondary tiers behind quiet
 * hairline dividers, or switches to compacted Folders with guide lines; filters on demand (auto on >= 12 files).
 */
export function DiffTree<F extends DiffEntry>({ files, activePath, onSelect }: {
  files: DiffFiles<F>
  activePath: string | undefined
  onSelect(path: string): void
}) {
  useSyncExternalStore(
    (changed) => files.subscribe((c) => { if (c.kind === 'list') changed() }),
    () => `${files.generation}/${files.files.length}`,
  )
  const [mode, setMode] = useState<TreeMode>('relevance')
  const [searching, setSearching] = useState(false)
  const [query, setQuery] = useState('')
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(() => new Set())
  const searchRef = useRef<HTMLInputElement>(null)
  const showFilter = searching || query.length > 0 || files.files.length >= FILTER_AUTO

  const toggleGroup = (key: string) => setCollapsed((was) => {
    const next = new Set(was)
    if (next.has(key)) next.delete(key)
    else next.add(key)
    return next
  })

  const toggleSearch = () => {
    if (showFilter && files.files.length < FILTER_AUTO) {
      setQuery('')
      setSearching(false)
    } else {
      setSearching(true)
      requestAnimationFrame(() => searchRef.current?.focus())
    }
  }

  const trimmed = query.trim().toLowerCase()
  const visible = useMemo(
    () => trimmed ? files.files.filter((f) => f.path.toLowerCase().includes(trimmed)) : files.files,
    [files.files, trimmed],
  )
  const sections = useMemo(() => mode === 'relevance' ? groupByRelevance(visible) : [], [mode, visible])
  const nodes = useMemo(() => mode === 'folders' ? buildFileTree(visible) : [], [mode, visible])
  // In Relevance mode, only show a quiet parent folder hint when two visible files share the same basename.
  const duplicateNames = useMemo(() => {
    const counts = new Map<string, number>()
    for (const f of visible) {
      const name = basename(f.path)
      counts.set(name, (counts.get(name) ?? 0) + 1)
    }
    return new Set([...counts.entries()].filter(([, n]) => n > 1).map(([name]) => name))
  }, [visible])

  const renderFile = (file: DiffEntry, showHint: boolean) => {
    const name = basename(file.path)
    const hint = showHint && duplicateNames.has(name) ? parentHint(file.path) : ''
    const relevance = diffRelevance(file.path, file.generated)
    const muted = relevance === 'lockfile' || relevance === 'generated'
    const untracked = Boolean((file as { untracked?: boolean }).untracked)
    const active = file.path === activePath
    return (
      <button
        key={file.path}
        type="button"
        className={`diffs-tree__file is-${file.change}${muted ? ' is-muted' : ''}`}
        aria-current={active ? 'true' : undefined}
        title={file.previous ? `${file.previous} → ${file.path}` : file.path}
        onClick={() => onSelect(file.path)}
      >
        <span className="diffs-tree__change" aria-hidden>{untracked ? 'U' : CHANGE_LETTER[file.change]}</span>
        <span className="diffs-tree__name">{name}</span>
        {hint && <span className="diffs-tree__hint">{hint}</span>}
        <span className="diffs-tree__stat">
          {file.additions > 0 && <span className="stat--add">+{file.additions}</span>}
          {file.deletions > 0 && <span className="stat--del">−{file.deletions}</span>}
        </span>
      </button>
    )
  }

  const renderNodes = (list: TreeNode[]) => list.map((node) => {
    if (node.kind === 'file') return renderFile(node.file, false)
    const key = `dir:${node.path}`
    const open = !collapsed.has(key)
    return (
      <div key={key} className="diffs-tree__branch">
        <button
          type="button"
          className="diffs-tree__folder"
          aria-expanded={open}
          title={node.path}
          onClick={() => toggleGroup(key)}
        >
          <CaretDownIcon className="diffs-tree__caret" size={10} weight="bold" aria-hidden />
          <FolderOpenIcon className="diffs-tree__folder-icon" size={12} aria-hidden />
          <span className="diffs-tree__folder-name">{node.name}</span>
          <span className="diffs-tree__count">{node.count}</span>
        </button>
        {open && <div className="diffs-tree__children">{renderNodes(node.children)}</div>}
      </div>
    )
  })

  return (
    <nav className="diffs-tree" aria-label="Changed files">
      <div className="diffs-tree__head">
        <div className="diffs-tree__modes" role="group" aria-label="File tree grouping">
          <button type="button" aria-pressed={mode === 'relevance'} onClick={() => setMode('relevance')}>Relevance</button>
          <button type="button" aria-pressed={mode === 'folders'} onClick={() => setMode('folders')}>Folders</button>
        </div>
        <button
          type="button"
          className={`diffs-tree__search-btn${showFilter ? ' is-on' : ''}`}
          aria-label="Filter changed files"
          aria-pressed={showFilter}
          title="Filter files"
          onClick={toggleSearch}
        >
          <MagnifyingGlassIcon size={13} aria-hidden />
        </button>
      </div>
      {showFilter && (
        <div className="diffs-tree__filter">
          <input
            ref={searchRef}
            type="search"
            value={query}
            placeholder="Filter files…"
            aria-label="Filter changed files"
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.stopPropagation()
                if (query) setQuery('')
                else setSearching(false)
              }
            }}
          />
        </div>
      )}
      <div className="diffs-tree__list">
        {visible.length === 0 ? (
          <div className="diffs-tree__empty">No matching files</div>
        ) : mode === 'relevance' ? (
          sections.map(({ tier, label, files: group }) => {
            if (tier === 'code') {
              return (
                <div key="tier:code" className="diffs-tree__core">
                  {group.map((file) => renderFile(file, true))}
                </div>
              )
            }
            const key = `tier:${tier}`
            const open = !collapsed.has(key)
            return (
              <div key={key} className="diffs-tree__section">
                <button type="button" className="diffs-tree__divider" aria-expanded={open} onClick={() => toggleGroup(key)}>
                  <span className="diffs-tree__divider-label">{label}</span>
                  <span className="diffs-tree__divider-rule" aria-hidden />
                  <span className="diffs-tree__count">{group.length}</span>
                  <CaretDownIcon className="diffs-tree__caret" size={10} weight="bold" aria-hidden />
                </button>
                {open && group.map((file) => renderFile(file, true))}
              </div>
            )
          })
        ) : (
          renderNodes(nodes)
        )}
      </div>
    </nav>
  )
}
