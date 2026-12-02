// Back and forward, as a browser has them: the places this window has shown (a thread, a space, Settings), in memory. Going
// somewhere new after going back drops what was ahead; going back or forward moves along without adding a place.
// Places that are gone by then (a thread archived or deleted) are stepped over.

import type { Json } from '@superego/protocol'

/** A space open in the main area: its kind, on a machine, with its params; a project's, with the project's root. */
export type SpaceAt = { machine: string; kind: string; params: Record<string, Json>; project?: string }

/**
 * A thread not started yet, open in the main area as an empty conversation: on a machine, in a folder, with what it's
 * to start with (a profile, a title, …). Its first message starts it (`thread.start`), and it's that thread from then on.
 * `heading` and `note`: what its screen says of it, from whoever opened it (its heading, else its title; a line under it,
 * after the folder). They're how it's shown, not which draft it is (`sameDraft`).
 */
export type ThreadDraft = {
  machine: string; cwd?: string; profile?: string; model?: string; thinking?: string; title?: string; options?: Record<string, Json>
  heading?: string; note?: string
}

export type Place = { thread: { machine: string; thread: string } } | { space: SpaceAt } | { draft: ThreadDraft } | { settings: true }

/** Whether two drafts are the same one: on a machine, in a folder, to start the same way (however they're shown). */
export const sameDraft = (a: ThreadDraft | undefined, b: ThreadDraft | undefined) => !a || !b ? a === b : draftId(a) === draftId(b)
/** Which draft it is, as a string: its machine, folder and what it starts with; not its heading or note. */
export const draftId = (d: ThreadDraft) => JSON.stringify([d.machine, d.cwd ?? '', d.profile ?? '', d.model ?? '', d.thinking ?? '', d.title ?? '', JSON.stringify(d.options ?? {})])

/** Whether two spaces are the same one: of a kind, on a machine (in a project), with the same params. */
export const sameSpace = (a: SpaceAt | undefined, b: SpaceAt | undefined) =>
  !a || !b ? a === b : a.machine === b.machine && a.kind === b.kind && a.project === b.project && JSON.stringify(a.params) === JSON.stringify(b.params)

export type History = { places: Place[]; at: number }

/** How many places a window keeps; the oldest go first. */
const LIMIT = 200

export const emptyHistory: History = { places: [], at: -1 }

export function samePlace(a: Place | undefined, b: Place | undefined): boolean {
  if (!a || !b) return a === b
  if ('settings' in a || 'settings' in b) return 'settings' in a && 'settings' in b
  if ('space' in a || 'space' in b) return 'space' in a && 'space' in b && sameSpace(a.space, b.space)
  if ('draft' in a || 'draft' in b) return 'draft' in a && 'draft' in b && sameDraft(a.draft, b.draft)
  return a.thread.machine === b.thread.machine && a.thread.thread === b.thread.thread
}

/** The place shown now is `place` instead: a draft became the thread it started. */
export function replace(history: History, place: Place): History {
  const { places, at } = history
  if (at < 0) return visit(history, place)
  return { places: [...places.slice(0, at), place, ...places.slice(at + 1)], at }
}

/**
 * The window now shows `place`. Already where history is, nothing changes. Leaving Settings for the place shown before
 * it is going back (closing it); anywhere else is a new place after this one, and what was ahead is dropped.
 */
export function visit(history: History, place: Place): History {
  const { places, at } = history
  if (samePlace(places[at], place)) return history
  if (places[at] && 'settings' in places[at] && samePlace(places[at - 1], place)) return { places, at: at - 1 }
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
