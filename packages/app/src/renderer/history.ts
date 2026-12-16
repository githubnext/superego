// Back and forward, as a browser has them: the places this window has shown (a thread, a draft, a project's page,
// Settings), in memory. Going
// somewhere new after going back drops what was ahead; going back or forward moves along without adding a place.
// Places that are gone by then (a thread archived or deleted) are stepped over.

import type { Json } from '@superegotools/protocol'

/** Source thread metadata for an editable sibling handoff draft (`thread.handoffDraft` → `thread.draft`). */
export type ThreadDraftHandoff = {
  /** Machine the source thread lives on; omitted on older drafts, where it's the draft's own machine. */
  machine?: string
  thread: string
  title: string
  runtime: string
  at?: number
  omitted?: { attachments: number; images: number; truncated: boolean }
}

/**
 * A thread not started yet, open in the main area as an empty conversation: on a machine, in a folder, with what it's
 * to start with (a profile, a title, …). Its first message starts it (`thread.start`), and it's that thread from then on.
 * `heading` and `note`: what its screen says of it, from whoever opened it (its heading, else its title; a line under it,
 * after the folder). They're how it's shown, not which draft it is (`sameDraft`). `conversation`: its project's empty
 * conversation (the sidebar's, `leadDraft`), which the machine makes the project's as it starts (`thread.start`'s).
 * `prompt`: optional initial editable text for the draft composer (not part of `draftId`).
 * `handoff`: source thread metadata when this draft is an editable sibling handoff.
 */
export type ThreadDraft = {
  machine: string; cwd?: string; profile?: string; model?: string; thinking?: string; title?: string; options?: Record<string, Json>
  heading?: string; note?: string; conversation?: boolean; prompt?: string; handoff?: ThreadDraftHandoff
}

/** A place the main area shows: a thread, a draft, a project's page (by the project's id, the same on every machine), or Settings. */
export type Place = { thread: { machine: string; thread: string } } | { draft: ThreadDraft } | { project: string } | { settings: true } | { destination: string }

/** Whether two drafts are the same one: on a machine, in a folder, to start the same way (however they're shown). */
export const sameDraft = (a: ThreadDraft | undefined, b: ThreadDraft | undefined) => !a || !b ? a === b : draftId(a) === draftId(b)
/** Which draft it is, as a string: its machine, folder and what it starts with; not its heading, note or prompt. */
export const draftId = (d: ThreadDraft) => JSON.stringify([
  d.machine, d.cwd ?? '', d.profile ?? '', d.model ?? '', d.thinking ?? '', d.title ?? '', JSON.stringify(d.options ?? {}),
  ...d.conversation ? ['conversation'] : [],
  ...d.handoff ? [
    `handoff:${d.handoff.thread}:${d.handoff.at ?? ''}`,
    ...(d.handoff.machine && d.handoff.machine !== d.machine ? [`from:${d.handoff.machine}`] : []),
  ] : [],
])

export type History = { places: Place[]; at: number }

/** How many places a window keeps; the oldest go first. */
const LIMIT = 200

export const emptyHistory: History = { places: [], at: -1 }

export function samePlace(a: Place | undefined, b: Place | undefined): boolean {
  if (!a || !b) return a === b
  if ('destination' in a || 'destination' in b) return 'destination' in a && 'destination' in b && a.destination === b.destination
  if ('settings' in a || 'settings' in b) return 'settings' in a && 'settings' in b
  if ('draft' in a || 'draft' in b) return 'draft' in a && 'draft' in b && sameDraft(a.draft, b.draft)
  if ('project' in a || 'project' in b) return 'project' in a && 'project' in b && a.project === b.project
  return a.thread.machine === b.thread.machine && a.thread.thread === b.thread.thread
}

/** The place shown now is `place` instead: a draft became the thread it started. */
export function replace(history: History, place: Place): History {
  const { places, at } = history
  if (at < 0) return visit(history, place)
  return { places: [...places.slice(0, at), place, ...places.slice(at + 1)], at }
}

/**
 * The window now shows `place`. Already where history is, nothing changes. Leaving Settings or a destination for the place shown before
 * it is going back (closing it); anywhere else is a new place after this one, and what was ahead is dropped.
 */
export function visit(history: History, place: Place): History {
  const { places, at } = history
  if (samePlace(places[at], place)) return history
  const current = places[at]
  if (current && ('settings' in current || 'destination' in current)) {
    let before = at - 1
    // Switching destinations keeps the same return place. Closing restores its cursor, including Forward.
    if ('destination' in current && !('destination' in place)) {
      while (before >= 0 && 'destination' in places[before]!) before--
    }
    if (samePlace(places[before], place)) return { places, at: before }
  }
  const next = [...places.slice(0, at + 1), place].slice(-LIMIT)
  return { places: next, at: next.length - 1 }
}

/** The place `by` steps along (-1 back, 1 forward), past those gone and the one shown; undefined at the end. */
export function step(history: History, by: -1 | 1, here: Place | undefined, exists: (place: Place) => boolean): { history: History; place: Place } | undefined {
  for (let i = history.at + by; i >= 0 && i < history.places.length; i += by) {
    const place = history.places[i]!
    if (exists(place) && !samePlace(place, here)) return { history: { ...history, at: i }, place }
  }
  return undefined
}
