import { useSyncExternalStore } from 'react'
import type { Attachment } from '@superegotools/protocol'
import { readLocalState, setLocalState } from './local-state.ts'
import { fits } from './message-ids.ts'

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

export function setDraftFiles(key: string, next: Attachment[] | ((was: Attachment[]) => Attachment[])) {
  const files = typeof next === 'function' ? next(draftFiles(key)) : next
  held.set(key, files)
  setLocalState(stored(key), fits(files) ? files : NONE, NONE, { shared: true })
  for (const listener of listeners) listener()
}

const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener) } }
/** The files attached to the message for `key`, and a way to change them. */
export function useDraftFiles(key: string) {
  const files = useSyncExternalStore(subscribe, () => draftFiles(key), () => draftFiles(key))
  return [files, (next: Attachment[] | ((was: Attachment[]) => Attachment[])) => setDraftFiles(key, next)] as const
}

/** Forget what this page holds, as a reload does: what's in the window's storage stays (tests). */
export const resetDraftFiles = () => held.clear()
