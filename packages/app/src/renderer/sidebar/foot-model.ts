// Superego's threads at the sidebar's foot (foot.tsx): the top-level threads outside any project, unfolded under its
// row by its caret, the most recently active first, capped at about 40% of the sidebar's height and then "N more"
// (All threads has them all). Each with those it started under it, a step in, as a project's threads are. Folded,
// only the thread shown, if it's one of them (or one they started), as a folded project keeps it in sight. Pure (tests
// in test/sidebar-foot.test.ts).
import { keyOf, type At, type Line, type Picked } from './model.ts'

/** How tall a thread's line is in the foot, with the gap after it (styles.css: `--psb-line` and the list's gap). */
export const FOOT_LINE = 26
/** The share of the sidebar's height Superego's threads may take, unfolded. */
export const FOOT_SHARE = 0.4
/** However short the sidebar, at least this many show. */
const FEWEST = 3

/** How many of Superego's threads fit in `height` (the sidebar's, in px): about 40% of it, and never fewer than three. */
export const footRoom = (height: number) => Math.max(FEWEST, Math.floor((Number.isFinite(height) ? height : 0) * FOOT_SHARE / FOOT_LINE))

/**
 * The lines under Superego's row (`outside`, in its order; `under`, those each started, by its key), and how many more
 * of `outside` there are: unfolded, the first `room` of them, each with those it started under it, a step further in
 * each (and the thread shown after them, if it's further down, so it stays in sight); folded, only the thread shown,
 * if it's one of them or theirs. `more` counts the rest of `outside`, which All threads lists.
 */
export function footLines(outside: readonly At[], open: boolean, room: number, shown?: Picked, under: ReadonlyMap<string, readonly At[]> = new Map()): { lines: Line[]; more: number } {
  const isShown = (at: At) => shown?.machine === at.machine && shown.thread === at.thread.id
  const line = (at: At, depth = 0): Line => ({ at, depth, lead: false, folded: false })
  const family = (at: At, depth: number): Line[] => [line(at, depth), ...(under.get(keyOf(at)) ?? []).flatMap((kid) => family(kid, depth + 1))]
  const picked = outside.flatMap((at) => family(at, 0)).find((l) => isShown(l.at))
  if (!open) return { lines: picked ? [line(picked.at)] : [], more: 0 }
  // Room for one line less, to say "N more" in, when they don't all fit.
  const first = outside.length > room ? outside.slice(0, Math.max(1, room - 1)) : [...outside]
  const lines = first.flatMap((at) => family(at, 0))
  if (picked && !lines.some((l) => isShown(l.at))) lines.push(line(picked.at))
  return { lines, more: outside.length - first.length - (picked && !first.some((at) => isShown(at)) && outside.some((at) => isShown(at)) ? 1 : 0) }
}

/** Every thread outside any project, each followed by those it started: what the collapsed column's foot lists. */
export const withUnder = (outside: readonly At[], under: ReadonlyMap<string, readonly At[]>): At[] =>
  outside.flatMap((at) => [at, ...withUnder(under.get(keyOf(at)) ?? [], under)])
