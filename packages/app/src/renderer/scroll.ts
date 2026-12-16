// ⌃D / ⌃U, after Tremolo: what the user is in scrolls half a page down or up, animated (150ms, easing out). Presses in
// a row add up from where the last is headed; the wheel or a touch takes over at once.
import { matchesMedia } from '@superegotools/ui'

/**
 * Where the user is: what they last pressed on or moved the focus to, whichever came last. The same two that make a
 * column the thread's focused pane (panes.tsx), kept here at once and for this window alone. A press on what doesn't
 * take the focus (a diff's lines, a board) or keeps it where it was still puts them there, and `pressed` says where.
 */
let place: Element | null = null
let pressed: Element | null = null
if (typeof addEventListener === 'function') {
  addEventListener('pointerdown', (event) => { if (event.target instanceof Element) place = pressed = event.target }, true)
  addEventListener('focusin', (event) => { if (event.target instanceof Element) place = event.target }, true)
}

const scrolls = (el: Element): el is HTMLElement =>
  el instanceof HTMLElement && el.scrollHeight > el.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(el).overflowY)

/** The column (the thread's, a pane's) `el` is in. */
const columnOf = (el: Element | null | undefined) => el?.closest<HTMLElement>('.app__main [data-column]') ?? null

/** The thread's transcript, from its prompt; else what it is. */
const fromPrompt = (el: Element) => el.closest('.dock')?.parentElement?.querySelector(':scope > .thread__scroll') ?? el

/**
 * What a press scrolls. In a column (the thread's, a pane's, the one the user is in): the nearest scrollable thing
 * around the focus there, else around where they pressed in it, else the biggest there; a pane with nothing to scroll
 * (a web page) has nothing. Out of the columns: the nearest around the focus (the sidebar's list), else the transcript.
 */
function scrollerOf(): HTMLElement | null {
  const focus = document.activeElement
  const there = place?.isConnected ? place : focus
  const column = columnOf(there)
  if (column) {
    // The focus on something of the column's own (not the column itself, as a click there leaves it) is where to start.
    const start = fromPrompt(focus && focus !== column && column.contains(focus) ? focus : pressed?.isConnected && column.contains(pressed) ? pressed : column)
    for (let el: Element | null = start; el && el !== column; el = el.parentElement) if (scrolls(el)) return el
    const biggest = [...column.querySelectorAll('*')].filter(scrolls).sort((a, b) => b.clientHeight - a.clientHeight)[0]
    if (biggest || column.dataset.column !== 'thread') return biggest ?? null
  } else if (focus) {
    for (let el: Element | null = fromPrompt(focus); el && el !== document.body; el = el.parentElement) if (scrolls(el)) return el
  }
  return document.querySelector<HTMLElement>('.app__main [data-column="thread"] .thread__scroll, .app__main .thread__scroll')
}

/** How a scroll the app makes moves: eased, unless the user prefers reduced motion (then it's there at once). */
export const scrollBehavior = (): ScrollBehavior => matchesMedia('(prefers-reduced-motion: reduce)') ? 'auto' : 'smooth'

let running: { el: HTMLElement; frame: number; to: number } | undefined
const stop = () => { if (running) cancelAnimationFrame(running.frame); running = undefined }
let listening = false

export function scrollHalfPage(direction: -1 | 1) {
  if (!listening) {
    listening = true
    addEventListener('wheel', stop, { passive: true })
    addEventListener('touchstart', stop, { passive: true })
  }
  const el = scrollerOf()
  if (!el) return
  const from = running?.el === el ? running.to : el.scrollTop
  stop()
  const to = Math.max(0, Math.min(from + direction * el.clientHeight / 2, el.scrollHeight - el.clientHeight))
  if (scrollBehavior() === 'auto') { el.scrollTop = to; return }
  const start = el.scrollTop
  const began = performance.now()
  const tick = (now: number) => {
    const t = Math.min(1, (now - began) / 150)
    el.scrollTop = start + (to - start) * t * (2 - t)
    if (t < 1 && running) running.frame = requestAnimationFrame(tick)
    else running = undefined
  }
  running = { el, to, frame: requestAnimationFrame(tick) }
}
