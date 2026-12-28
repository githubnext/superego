// A list's changed files by folder, as rows (folders.tsx draws those on screen): each folder before what's in it, folders
// before files, by name, one that holds nothing but another folder joined with it (`packages/app/src`). The list's own
// order, which the diffs keep, is left alone.
import type { DiffEntry } from './files.ts'

/** A row: a folder (`files`, how many are in it; `key`, its path and a slash) or a file (`key`, its path), the `nth` `of` those beside it. */
export type FolderRow = { key: string; name: string; depth: number; files?: number; open?: boolean; nth: number; of: number }

type Folder = { key: string; name: string; folders: Folder[]; files: { path: string; name: string }[]; count: number }

/** What a path is in: `a/b/` of `a/b/c.ts`, `a/` of `a/b/`, nothing of `a` or `/`. Always shorter, so going up ends. */
export const folderOf = (key: string) => key.slice(0, key.slice(0, -1).lastIndexOf('/') + 1)
const nameOf = (key: string) => key.slice(folderOf(key).length)

/** `files` by folder. */
export function folderTree(files: readonly Pick<DiffEntry, 'path'>[]): Folder {
  const root: Folder = { key: '', name: '', folders: [], files: [], count: 0 }
  const made = new Map([['', root]])
  const folder = (key: string): Folder => {
    let found = made.get(key)
    if (!found) {
      made.set(key, found = { key, name: nameOf(key).slice(0, -1), folders: [], files: [], count: 0 })
      folder(folderOf(key)).folders.push(found)
    }
    return found
  }
  for (const { path } of files) folder(folderOf(path)).files.push({ path, name: nameOf(path) })
  const settle = (at: Folder): Folder => {
    at.folders = at.folders.map(settle).sort((a, b) => a.name.localeCompare(b.name))
    at.files.sort((a, b) => a.name.localeCompare(b.name))
    at.count = at.files.length + at.folders.reduce((n, f) => n + f.count, 0)
    const [only] = at.folders
    return at.key && only && at.folders.length === 1 && !at.files.length ? { ...only, name: `${at.name}/${only.name}` } : at
  }
  return settle(root)
}

/** The rows of `tree`, top to bottom, but what's in the folders `closed` names. */
export function folderRows(tree: Folder, closed: ReadonlySet<string>): FolderRow[] {
  const rows: FolderRow[] = []
  const add = (at: Folder, depth: number) => {
    const of = at.folders.length + at.files.length
    at.folders.forEach((folder, i) => {
      const open = !closed.has(folder.key)
      rows.push({ key: folder.key, name: folder.name, depth, files: folder.count, open, nth: i + 1, of })
      if (open) add(folder, depth + 1)
    })
    at.files.forEach(({ path, name }, i) => rows.push({ key: path, name, depth, nth: at.folders.length + i + 1, of }))
  }
  add(tree, 0)
  return rows
}
