// Focus, after Tremolo: always visible (the region holding it wears the ring, see app.css), and in one place the app
// and the keyboard agree on. The window is a row of regions, left to right: the sidebar, the thread, each pane beside
// it, the column beside. ⌘⌥← and ⌘⌥→ move between them, ⌃I goes to the prompt (esc leaves it for the thread); going to a region focuses
// what's used there (the selected thread in the sidebar, the thread's transcript, an editor's text, what a pane marks
// `data-focus` (a terminal, a web page's box: Return takes it into the page), else the pane itself). Focus moving into a pane makes it the thread's focused pane; a pane brought forward from the keyboard
// (⌃Tab, the navigator) takes the focus with it. A pane at the back of a stack (see panes.tsx) is a region too: going
// there brings it to the front. Those under a maximized pane aren't, until it's restored (going to one restores it).

import { autoFocusOnOpen } from '@superegotools/ui'

/** Sent to a pane's column at the back of a stack, as the focus goes there: brought to the front, it can take it. */
export const BRING_FORWARD = 'superego:bring-forward'

/** Typed in: focused, it brings up the on-screen keyboard under a finger. */
const TYPED = 'input, textarea, select, [contenteditable]:not([contenteditable="false"])'

/** The regions, left to right, as the window shows them now. */
function regions(): HTMLElement[] {
  const sidebar = document.querySelector<HTMLElement>('.app__sidebar')
  // Laid out in the thread's order, whatever theirs in the page (see panes.tsx).
  const columns = [...document.querySelectorAll<HTMLElement>('.app__main .panes > [data-column]:not(.is-covered)')]
    .sort((a, b) => (Number(getComputedStyle(a).order) || 0) - (Number(getComputedStyle(b).order) || 0))
  const thread = columns.length ? [] : [document.querySelector<HTMLElement>('.app__main .thread')].filter((e): e is HTMLElement => Boolean(e))
  const beside = [...document.querySelectorAll<HTMLElement>('.app__beside')].filter((e) => getComputedStyle(e).display !== 'none')
  return [...(sidebar ? [sidebar] : []), ...thread, ...columns, ...beside]
}

/**
 * What to focus in a region: what's used there. A thread is its transcript (to read and scroll; typing goes on to the
 * prompt), an editor its text (rendered, the text to read), what a pane marks `data-focus`; any other pane takes the focus itself; a
 * sidebar or a column beside of other views (a data view's), the first thing in it to use, past the views' ··· buttons.
 */
function target(region: HTMLElement): HTMLElement | null {
  return region.querySelector<HTMLElement>('.superego-list-item.is-selected[tabindex]')
    ?? region.querySelector<HTMLElement>('.thread__scroll')
    ?? region.querySelector<HTMLElement>('.file-editor__rendered')
    ?? region.querySelector<HTMLElement>('.cm-content')
    ?? region.querySelector<HTMLElement>('[data-focus]')
    ?? region.querySelector<HTMLElement>('.superego-list-item[tabindex]')
    ?? region.querySelector<HTMLElement>('.panes__body iframe')
    ?? (region.tabIndex >= 0 || region.hasAttribute('tabindex') ? region : null)
    ?? region.querySelector<HTMLElement>(':is(a[href], button, input, select, textarea, [tabindex]):not(:disabled, [tabindex="-1"], .view-menu__button)')
}

/**
 * Focus what's used in a region. Moved there by a command (a key, the navigator), a row it lands on wears its keyboard
 * ring, wherever the key was pressed: the browser's own guess goes by the last input the window saw, and a key pressed
 * in a page, or a click before it, leaves that wrong. Moved there by a click (`visible: false`), it doesn't.
 */
export function focusRegion(region: HTMLElement | null | undefined, { visible = true }: { visible?: boolean } = {}): boolean {
  if (!region) return false
  if (region.inert && region.matches('[data-column]')) region.dispatchEvent(new Event(BRING_FORWARD, { bubbles: true }))
  const found = target(region)
  // Under a finger, a region opened or tapped on (a pane, its tab) doesn't bring up the keyboard for what's typed in
  // there (an editor's text, a blank page's address bar): the region itself takes the focus, if it can; the field is a
  // tap away.
  const el = found?.matches(TYPED) && !autoFocusOnOpen() ? (region.hasAttribute('tabindex') ? region : null) : found
  if (!el) return false
  // Focus never scrolls what's read: an editor keeps its place (the browser would bring its caret into view), and
  // the thread its own. A row in a list is scrolled to only if it's out of sight.
  const scrollers = [...new Set([el.closest<HTMLElement>('.file-editor__scroll'), el.closest<HTMLElement>('.thread__scroll')])].filter((s): s is HTMLElement => Boolean(s))
  const kept = scrollers.map((s) => [s, s.scrollTop] as const)
  el.focus({ preventScroll: true, focusVisible: visible })
  if (el.matches('.superego-list-item')) el.scrollIntoView({ block: 'nearest' })
  const restore = () => { for (const [s, top] of kept) if (s.scrollTop !== top) s.scrollTop = top }
  restore()
  requestAnimationFrame(restore)
  return true
}

/**
 * A pane's column holding the focus itself (gone to before what's used there was drawn: a file still loading, a pane
 * marking `data-focus` once it has something to show): the focus goes on there as soon as it's drawn, as if gone to
 * then. Until the focus leaves the column. Not when what's used there was drawn already as the column took the focus:
 * it's held there on purpose (a terminal letting go of the keyboard), not early. Returns the way to stop.
 */
export function passFocusOn(column: HTMLElement): () => void {
  let observer: MutationObserver | undefined
  const stop = () => { observer?.disconnect(); observer = undefined }
  const watch = () => {
    stop()
    if (document.activeElement !== column) return
    const there = target(column)
    if (there && there !== column) return
    const visible = column.matches(':focus-visible')
    observer = new MutationObserver(() => {
      if (document.activeElement !== column) return stop()
      const found = target(column)
      if (!found || found === column) return
      stop()
      focusRegion(column, { visible })
    })
    observer.observe(column, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-focus', 'tabindex'] })
  }
  const onFocus = (event: FocusEvent) => { if (event.target === column) watch() }
  const onBlur = (event: FocusEvent) => { if (event.target === column) stop() }
  column.addEventListener('focus', onFocus)
  column.addEventListener('blur', onBlur)
  watch()
  return () => {
    stop()
    column.removeEventListener('focus', onFocus)
    column.removeEventListener('blur', onBlur)
  }
}

/** ⌘⌥← / ⌘⌥→: the region beside the one holding focus (none: the thread's). */
export function focusBeside(by: -1 | 1) {
  const all = regions()
  const at = all.findIndex((r) => r.contains(document.activeElement))
  const from = at < 0 ? all.findIndex((r) => r.matches('.thread, [data-column="thread"]')) : at
  for (let i = from + by; i >= 0 && i < all.length; i += by) if (focusRegion(all[i])) return
}

/** The thread shown: its transcript, from its prompt (esc) or a command. */
export function focusThread() {
  focusRegion(document.querySelector<HTMLElement>('.app__main [data-column="thread"]') ?? document.querySelector<HTMLElement>('.app__main .thread'))
}

/** The prompt ⌃I goes to: the New thread dialog's, while it's open, else the thread's. */
export function promptField(): HTMLElement | null {
  const prompt = (where: string) => document.querySelector<HTMLElement>(`${where} .composer textarea:not(:disabled)`)
  return prompt('.new-thread') ?? prompt('.app__main')
}

/** ⌃I: the prompt; the New thread dialog's, while it's open. */
export function focusPrompt() {
  promptField()?.focus()
}

/**
 * Calls `went` once, as the user goes on to something else: a key, a press, or a click no pointer made (a screen
 * reader's; a pointer's click ends a press already heard, or the one that asked). Returns the way to stop listening.
 */
function onMovedOn(went: () => void): () => void {
  const click = (event: MouseEvent) => { if (event.detail === 0) moved() }
  const stop = () => {
    window.removeEventListener('keydown', moved, true)
    window.removeEventListener('pointerdown', moved, true)
    window.removeEventListener('click', click, true)
  }
  const moved = () => { stop(); went() }
  window.addEventListener('keydown', moved, true)
  window.addEventListener('pointerdown', moved, true)
  window.addEventListener('click', click, true)
  return stop
}

/**
 * `focusColumn` for what a machine has to answer first (a pane closed, opened, brought forward): taken as the user asks,
 * called with the column once it's answered. It does nothing if they went on to something else meanwhile (opened a
 * menu, say), which keeps the focus however late the answer.
 */
export function askFocus(): (id: string | undefined) => void {
  let moved = false
  const stop = onMovedOn(() => { moved = true })
  return (id) => {
    stop()
    if (!moved) focusColumn(id)
  }
}

/** The focus asked for by `focusColumn` and not yet taken: let go of. */
let pendingColumn: (() => void) | undefined
/** How long a column asked for may take to be drawn before it's let go of (ms): far past any busy window's. */
const COLUMN_WAIT = 10_000

/**
 * A thread's column (a pane's id, or the thread's own), once it's drawn: after a pane was brought forward, or opened
 * from this window. A pane opened is drawn when the thread's list says it's there, which comes after the answer to
 * opening it, a long while after on a busy machine: so it's waited for as the page changes, not for some frames. Let go
 * of when the user presses a key or clicks meanwhile (they've moved on), when another column is asked for, or if it
 * never shows (its thread no longer shown).
 */
export function focusColumn(id: string | undefined) {
  pendingColumn?.()
  const find = () => document.querySelector<HTMLElement>(`.app__main [data-column="${id ?? 'thread'}"]`)
    ?? (id ? null : document.querySelector<HTMLElement>('.app__main .thread'))
  const observer = new MutationObserver(() => attempt())
  const timer = setTimeout(() => letGo(), COLUMN_WAIT)
  let frame = 0
  const letGo = () => {
    if (pendingColumn !== letGo) return
    pendingColumn = undefined
    observer.disconnect()
    clearTimeout(timer)
    cancelAnimationFrame(frame)
    stopListening()
  }
  // Taken once the focus is in it: one at the back of a stack is brought forward first, and can take it once it's not
  // inert any more.
  const attempt = () => {
    if (pendingColumn !== letGo) return
    const column = find()
    if (column && focusRegion(column) && column.contains(document.activeElement)) letGo()
  }
  pendingColumn = letGo
  const stopListening = onMovedOn(letGo)
  // Tried first once what's being drawn now is, then as the page changes.
  frame = requestAnimationFrame(() => {
    attempt()
    if (pendingColumn === letGo) observer.observe(document.body, { childList: true, subtree: true, attributeFilter: ['inert'] })
  })
}

/** The sidebar, once it's drawn: what's used there (its selected row, else its first). */
export function focusSidebar() {
  let tries = 0
  const attempt = () => {
    if (focusRegion(document.querySelector<HTMLElement>('.app__sidebar'))) return
    if (++tries < 20) requestAnimationFrame(attempt)
    else console.error("The sidebar didn't show to take the focus")
  }
  requestAnimationFrame(attempt)
}
