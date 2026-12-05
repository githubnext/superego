// Going through what you wrote in a thread from its composer: ↑ from the empty composer (or with the caret at its start)
// to the messages waiting their turn over it, then up through the ones you sent in its transcript, newest first; ↓ back
// down to the composer, as esc goes at once. What's reached is marked (`NAV`), in the thread's own order: the
// transcript's, then the queue's. A message reached this way takes its own keys (Edit, Fork, Copy…) until it's left.
import type { KeyboardEvent as ReactKeyboardEvent } from 'react'

/** The attribute marking what ↑ and ↓ reach: a message you sent, one waiting its turn. */
export const NAV = 'data-message-nav'

/** The thread's view `from` is in: its transcript, its composer. */
const viewOf = (from: Element) => from.closest('.thread')

/** The thread's composer's box, from anywhere in its view. */
export const composerOf = (from: Element) => viewOf(from)?.querySelector<HTMLTextAreaElement>(':scope > .dock .composer textarea:not(:disabled)') ?? undefined

/** What ↑ and ↓ go through in the thread's view, oldest first. */
const reachable = (from: Element) => [...viewOf(from)?.querySelectorAll<HTMLElement>(`[${NAV}]`) ?? []]

/**
 * The attribute marking the one reached by a key, while it holds the focus: it takes its keys, ringed, its keys shown.
 * Kept on the element, not heard from its focus event, which a window without the system's focus doesn't send yet.
 */
export const REACHED = 'data-reached'

/** Whether `element` was reached by ↑ or ↓ and holds the focus still: a message clicked to select its words isn't. */
export const isReached = (element: HTMLElement) => element.hasAttribute(REACHED) && element.ownerDocument.activeElement === element

/** No longer reached (clicked, or left): its keys are the page's again. */
export const unreach = (element: HTMLElement) => element.removeAttribute(REACHED)

/** Focus `element` as reached by a key, showing it: scrolled into view as little as it takes. */
export function reach(element: HTMLElement) {
  for (const other of reachable(element)) unreach(other)
  element.setAttribute(REACHED, '')
  element.focus({ preventScroll: true, focusVisible: true } as FocusOptions)
  element.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' })
}

/** Back to the composer, its caret where it was. */
export function backToComposer(from: HTMLElement) {
  unreach(from)
  composerOf(from)?.focus()
}

/** ↑ from the composer: the newest of what it reaches. Whether there was one. */
export function upFromComposer(input: HTMLTextAreaElement): boolean {
  const last = reachable(input).at(-1)
  if (!last) return false
  reach(last)
  return true
}

/** ↑, ↓ and esc on a message reached (`element`): to the one before or after it, or back to the composer. Whether it took the key. */
export function stepFrom(event: ReactKeyboardEvent, element: HTMLElement): boolean {
  if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return false
  if (event.key === 'Escape') { backToComposer(element); return true }
  if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return false
  const all = reachable(element)
  const at = all.indexOf(element)
  if (event.key === 'ArrowUp') { if (at > 0) reach(all[at - 1]!); return true }
  const next = all[at + 1]
  if (next) reach(next)
  else backToComposer(element)
  return true
}
