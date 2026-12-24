import { useSyncExternalStore } from 'react'
import type { Attachment } from '@superegotools/protocol'
import { readLocalState, setLocalState } from './local-state.ts'

/** The most characters of files kept in the window's storage with one message: it holds some 5 million in all, for everything. */
export const FILES_KEPT = 1_500_000
export const fits = (files: readonly Attachment[]) => files.reduce((sum, file) => sum + file.data.length, 0) <= FILES_KEPT

// The files attached to a message not sent yet, by what it's for: kept while the window's open, whatever it shows, and
// in its storage too where they're small enough (`fits`), so a reload keeps them as it keeps the words.
const held = new Map<string, Attachment[]>()
const listeners = new Set<() => void>()
const NONE: Attachment[] = []
const stored = (key: string) => `draft.files.${key}`

export function draftFiles(key: string): Attachment[] {
  let files = held.get(key)
  if (!files) held.set(key, files = readLocalState<Attachment[]>(stored(key), NONE, { shared: true }))
  return files
}

/** Change them: whether the window's storage has them all. */
export function setDraftFiles(key: string, next: Attachment[] | ((was: Attachment[]) => Attachment[])): boolean {
  const files = typeof next === 'function' ? next(draftFiles(key)) : next
  held.set(key, files)
  // None at all, rather than some: what's there is what goes with the words.
  const kept = fits(files) && setLocalState(stored(key), files, NONE, { shared: true })
  if (kept) unkept.delete(key)
  else { unkept.add(key); if (!fits(files)) setLocalState(stored(key), NONE, NONE, { shared: true }) }
  for (const listener of listeners) listener()
  return kept
}
/** Those this page alone has: too large, or the storage is full. */
const unkept = new Set<string>()
export const filesKept = (key: string) => !unkept.has(key)
/** Said with a failure that leaves them in the box: they go as this window does. */
export const unkeptNote = (key: string) => filesKept(key) ? '' : ' (Its files are too large to keep: don’t close this window.)'

const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener) } }
/** The files attached to the message for `key`, and a way to change them. */
export function useDraftFiles(key: string) {
  const files = useSyncExternalStore(subscribe, () => draftFiles(key), () => draftFiles(key))
  return [files, (next: Attachment[] | ((was: Attachment[]) => Attachment[])) => setDraftFiles(key, next)] as const
}

/** Forget what this page holds, as a reload does: what's in the window's storage stays (tests). */
export const resetDraftFiles = () => { held.clear(); unkept.clear() }
