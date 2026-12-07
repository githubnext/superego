// Going through what you wrote in a thread from its composer: ↑ from the empty composer (or with the caret at its start)
// to the messages waiting their turn over it, then up through the ones you sent in its transcript, newest first; ↓ back
// down to the composer, as esc goes at once. What's reached is marked (`NAV`), in the thread's own order: the
// transcript's, then the queue's. A message reached this way takes its own keys (Edit, Fork, Copy…) until it's left.
import type { FocusEvent, KeyboardEvent, MouseEvent } from 'react'
import { scrollBehavior } from './scroll.ts'

/** The attribute marking what ↑ and ↓ reach: a message you sent, one waiting its turn. */
const NAV = 'data-message-nav'

/**
 * The attribute marking the one reached by a key, while it holds the focus: it takes its keys, ringed, its keys shown.
 * Kept on the element, not heard from its focus event, which a window without the system's focus doesn't send yet.
 */
const REACHED = 'data-reached'

/** The thread's view `from` is in: its transcript, its composer. */
const viewOf = (from: Element) => from.closest('.thread')

/** The thread's composer's box, from anywhere in its view. */
export const composerOf = (from: Element) => viewOf(from)?.querySelector<HTMLTextAreaElement>(':scope > .dock .composer textarea:not(:disabled)') ?? undefined

/** What ↑ and ↓ go through in the thread's view, oldest first. */
const reachable = (from: Element) => [...viewOf(from)?.querySelectorAll<HTMLElement>(`[${NAV}]`) ?? []]

/** Whether `element` was reached by ↑ or ↓ and holds the focus still: a message clicked to select its words isn't. */
export const isReached = (element: HTMLElement) => element.hasAttribute(REACHED) && element.ownerDocument.activeElement === element

/** No longer reached (clicked, or left): its keys are the page's again. */
const unreach = (element: HTMLElement) => element.removeAttribute(REACHED)

/** What makes an element a stop for ↑ and ↓: focusable by them, marked, and no longer reached once clicked or left. */
export const navStop = {
  tabIndex: -1,
  [NAV]: '',
  onMouseDown: (event: MouseEvent<HTMLElement>) => unreach(event.currentTarget),
  onBlur: (event: FocusEvent<HTMLElement>) => unreach(event.currentTarget),
}

/** Focus `element` as reached by a key, showing it: scrolled into view as little as it takes. */
export function reach(element: HTMLElement) {
  for (const other of reachable(element)) unreach(other)
  element.setAttribute(REACHED, '')
  element.focus({ preventScroll: true, focusVisible: true } as FocusOptions)
  element.scrollIntoView?.({ block: 'nearest', behavior: scrollBehavior() })
}

/** Back to the composer, its caret where it was. */
export function backToComposer(from: HTMLElement) {
  unreach(from)
  composerOf(from)?.focus()
}

const modified = (event: KeyboardEvent) => event.metaKey || event.ctrlKey || event.altKey || event.shiftKey

/** ↑ in the composer's box, empty or its caret at its very start: to the newest of what it reaches. Whether it took the key. */
export function upFromComposer(event: KeyboardEvent<HTMLTextAreaElement>): boolean {
  const box = event.currentTarget
  if (event.key !== 'ArrowUp' || modified(event) || (box.value && (box.selectionStart !== 0 || box.selectionEnd !== 0))) return false
  const last = reachable(box).at(-1)
  if (!last) return false
  event.preventDefault()
  reach(last)
  return true
}

/**
 * A key pressed on a stop (`navStop`), itself and not something in it: ↑ and ↓ to the one before or after it (past the
 * last, the composer), esc back to the composer. Else, reached and without ⌘, ⌃ or ⌥, the key for it to act on,
 * lowercased ('e', 'enter', 'backspace'); undefined for none.
 */
export function stopKey(event: KeyboardEvent<HTMLElement>): string | undefined {
  const stop = event.currentTarget
  if (event.target !== stop) return undefined
  if (!modified(event) && ['Escape', 'ArrowUp', 'ArrowDown'].includes(event.key)) {
    event.preventDefault()
    const all = reachable(stop)
    const to = event.key === 'Escape' ? undefined : all[all.indexOf(stop) + (event.key === 'ArrowUp' ? -1 : 1)]
    if (to) reach(to)
    // ↑ from the first stays.
    else if (event.key !== 'ArrowUp') backToComposer(stop)
    return undefined
  }
  if (!isReached(stop) || event.metaKey || event.ctrlKey || event.altKey) return undefined
  return event.key.toLowerCase()
}
