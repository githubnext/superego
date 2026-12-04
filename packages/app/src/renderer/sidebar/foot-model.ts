// Superego's threads at the sidebar's foot (foot.tsx): the top-level threads outside any project, unfolded over its
// row by its caret, the most recently active first, capped at about 40% of the sidebar's height and then "N more"
// (All threads has them all). Folded, only the thread shown, if it's one of them, as a folded project keeps it in
// sight. Pure (tests in test/sidebar-foot.test.ts).
import type { At, Picked } from './model.ts'

/** How tall a thread's line is in the foot, with the gap after it (styles.css: `--psb-line` and the list's gap). */
export const FOOT_LINE = 26
/** The share of the sidebar's height Superego's threads may take, unfolded. */
export const FOOT_SHARE = 0.4
/** However short the sidebar, at least this many show. */
const FEWEST = 3

/** How many of Superego's threads fit in `height` (the sidebar's, in px): about 40% of it, and never fewer than three. */
export const footRoom = (height: number) => Math.max(FEWEST, Math.floor((Number.isFinite(height) ? height : 0) * FOOT_SHARE / FOOT_LINE))

/**
 * The lines over Superego's row (`outside`, in its order), and how many more there are: unfolded, the first `room`
 * (and the thread shown after them, if it's further down, so it stays in sight); folded, only the thread shown, if it's
 * one of them. `more` counts the rest, which All threads lists.
 */
export function footLines(outside: readonly At[], open: boolean, room: number, shown?: Picked): { lines: At[]; more: number } {
  const isShown = (at: At) => shown?.machine === at.machine && shown.thread === at.thread.id
  const picked = outside.find(isShown)
  if (!open) return { lines: picked ? [picked] : [], more: 0 }
  // Room for one line less, to say "N more" in, when they don't all fit.
  const first = outside.length > room ? outside.slice(0, Math.max(1, room - 1)) : [...outside]
  const lines = picked && !first.includes(picked) ? [...first, picked] : first
  return { lines, more: outside.length - lines.length }
}
