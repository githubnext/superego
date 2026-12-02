// The pane row's arithmetic (see panes.tsx): how wide each column is, in either layout, and which pane a stack shows.

/** Wide, the room after each column (the last too): its handle, to drag it wider or narrower. */
export const GAP = 8
/** No column narrower than this, dragged or fitted: the row scrolls instead (stacked, it's shared out). */
export const MIN_COLUMN = 380

/** Scrolled, room past the last column's handle: so the handle is never at the window's edge, and can be dragged out. */
export const END = 20
/** A column's handle let go within this of where the column starts (its default): it does again (no width of its own). */
export const SNAP = 12

/** A handle dragged to within this of the scrolling part of the row's edge (or past it): the row scrolls on, as selecting text does. */
export const EDGE = 24
/** How far it scrolls a frame with the pointer at the edge itself; past it, faster, as far as twice. Never under 2px: each frame's step shows (widths are kept rounded). */
export const EDGE_SPEED = 16

/**
 * How far the row scrolls this frame while a handle is dragged, pressed at `from` and now at `x`, the row's scrolling
 * part running from `left` to `right`: on toward the edge it's been dragged to within EDGE of (or past), the faster the
 * nearer; else not at all. Only toward the way it's dragged, so a handle pressed already near an edge doesn't set off.
 */
export function edgeScroll(x: number, from: number, left: number, right: number): number {
  const speed = (depth: number) => Math.max(2, Math.round(EDGE_SPEED * Math.min(2, depth / EDGE)))
  if (x > from && x > right - EDGE) return speed(x - (right - EDGE))
  if (x < from && x < left + EDGE) return -speed(left + EDGE - x)
  return 0
}

/** How long the row of columns `widths` is: each column and the room after it. */
export const rowLength = (widths: number[]) => widths.reduce((sum, width) => sum + width + GAP, 0)

/**
 * The room past the last handle, in a row `rowWidth` wide whose columns are `length` long: what they leave of the row
 * (the mat's, see restMat), and never less than END; while a column is dragged, also what the row has lost since it
 * was longest (`held`), so it never gets shorter under the pointer: at the end of its scroll, the scroll would give
 * way and every column jump under the handle.
 */
export const tailWidth = (rowWidth: number, length: number, held: number | undefined) =>
  Math.max(rowWidth - length, END + Math.max(0, (held ?? length) - length))

/**
 * Where the row, scrolled `scrollLeft`, eases to as a drag ends and the room it held past the end (`slack`) goes: as it
 * is if that's not in view, else back by as much of it as is, so it ends at the row's end again.
 */
export const settledScroll = (scrollLeft: number, scrollWidth: number, clientWidth: number, slack: number) =>
  Math.min(scrollLeft, Math.max(0, scrollWidth - slack - clientWidth))

/** A thread's reading width beside its panes: its text column (`--superego-column`) and the margins either side. */
export const WIDE = 760
/** The narrowest a column starts, where the row has the room: the thread's text column. */
export const FLOOR = 640

/**
 * The room a row `rowWidth` wide has for columns, as their defaults reckon it: the row less the room after two (the
 * thread and a pane) and past the last (END), so two at half of it fill the row, the last handle clear of its edge.
 */
export const roomOf = (rowWidth: number) => Math.max(0, rowWidth - 2 * GAP - END)

/** A column alone in a row `rowWidth` wide (the thread with nothing beside it): the whole row, less its handle. */
export const wholeOf = (rowWidth: number) => Math.max(0, rowWidth - GAP)

/**
 * Where the thread beside its panes starts, and a pane whose kind doesn't say: half the room, no wider than WIDE, and
 * no narrower than FLOOR where the room has that (else all of it).
 */
export const sideDefault = (room: number) => Math.max(Math.min(FLOOR, room), Math.min(WIDE, Math.floor(room / 2)))

/** A pane kind's own default width (`PaneKind.defaultWidth`): px, or px from the room (see roomOf). */
export type DefaultWidth = number | ((room: number) => number)

/**
 * Where a pane starts, in a row of room `room`: as its kind says (`own`), else sideDefault. Throws where the kind's
 * says something that isn't a width (or its formula throws), for the pane to say so.
 */
export function paneDefault(room: number, own: DefaultWidth | undefined): number {
  if (own === undefined) return sideDefault(room)
  const width = typeof own === 'function' ? own(room) : own
  if (typeof width !== 'number' || !Number.isFinite(width) || width <= 0) throw new Error(`its default width is ${String(width)}, not a width in px`)
  return Math.round(width)
}

/**
 * The thread beside the room for a pane (its panes kept in view, stacked, or the mat): `width` (its own, or its
 * default), leaving at least a pane's least beside it in the room `room`; short of room for both at their least, half.
 */
export function besideThread(room: number, width: number): number {
  const least = Math.min(MIN_COLUMN, Math.floor(room / 2))
  return Math.min(room - least, Math.max(least, width))
}

/**
 * Whether the mat (see pane-mat.tsx) fits beside a thread alone in a row `rowWidth` wide: a pane MIN_COLUMN wide past
 * the thread at its default, as if one were open. The thread doesn't give way to make room for it.
 */
export const matFits = (rowWidth: number) => rowWidth > 0 && roomOf(rowWidth) - sideDefault(roomOf(rowWidth)) >= MIN_COLUMN

/** The least the room past the last pane (less the mat's end, MAT_END) is to show as the mat: a few of its cells. */
export const REST_MAT = 64
/** Past the mat, the room to the window's edge: the side's inset. */
export const MAT_END = 8

/**
 * How wide a column is, as the thread keeps it (`pane.resize`): factors of the window's width, so it's the same
 * proportion in any window. The thread's `lastWidth` is its own while it's alone (no pane, no mat beside it).
 */
export type SavedWidth = { width?: number | undefined; lastWidth?: number | undefined }

/**
 * A thread's widths kept in the window instead, by column (`THREAD_COLUMN`, a pane's id): where its machine can't keep
 * them with the thread (a daemon without `pane-resize`).
 */
export type WindowWidths = Record<string, SavedWidth>

/**
 * A thread's widths kept in the window once `column`'s (the thread's alone, `last`, or its own) is `width` (none: its
 * default again): only the columns it has now (`keys`), and none at all once nothing's left to keep.
 */
export function keepInWindow(kept: WindowWidths | undefined, keys: string[], column: string, last: boolean, width: number | undefined): WindowWidths | undefined {
  const next: WindowWidths = {}
  for (const key of keys) {
    const saved: SavedWidth = { ...kept?.[key] }
    if (key === column) saved[last ? 'lastWidth' : 'width'] = width
    if (saved.width === undefined) delete saved.width
    if (saved.lastWidth === undefined) delete saved.lastWidth
    if (Object.keys(saved).length) next[key] = saved
  }
  return Object.keys(next).length ? next : undefined
}

/** A width kept as a factor of the window's width (`windowWidth`), in px; none kept, undefined. */
export const keptPx = (factor: number | undefined, windowWidth: number) => factor === undefined ? undefined : Math.round(factor * windowWidth)

/** A column `width` px wide, as the factor of the window's width the thread keeps: rounded, so what's kept and what's shown agree. */
export const windowFactor = (width: number, windowWidth: number) => Math.min(1, Math.max(0.0001, Math.round((width / Math.max(1, windowWidth)) * 10_000) / 10_000))

/**
 * Scrolled: each column as wide as it was dragged (`kept`, px), else its default (`defaults`, px): no narrower than
 * MIN_COLUMN nor wider than the row. Nothing gives way to fit: the row scrolls.
 */
export function scrollWidths(rowWidth: number, kept: (number | undefined)[], defaults: number[]): number[] {
  const most = wholeOf(rowWidth)
  return kept.map((width, i) => Math.min(most, Math.max(MIN_COLUMN, width ?? defaults[i]!)))
}

/**
 * Scrolled with the thread kept in view (the first column, standing still while the rest scroll beside it): the thread
 * as dragged or its default, leaving its panes at least MIN_COLUMN (besideThread); each pane as dragged or its default,
 * no wider than what's in view beside the thread, so it can show whole there.
 */
export function keptWidths(rowWidth: number, kept: (number | undefined)[], defaults: number[]): number[] {
  if (kept.length < 2) return scrollWidths(rowWidth, kept, defaults)
  const room = roomOf(rowWidth)
  const thread = besideThread(room, kept[0] ?? defaults[0]!)
  const beside = room - thread
  return [thread, ...kept.slice(1).map((width, i) => Math.min(beside, Math.max(MIN_COLUMN, width ?? defaults[i + 1]!)))]
}

/**
 * The width a column dragged to `width` keeps: none (its default again) within SNAP of where it shows with none
 * (`unset`; none given, no snapping, as while the row scrolls on); else its own, no narrower than MIN_COLUMN nor wider
 * than the row (`rowWidth`).
 */
export function draggedWidth(width: number, rowWidth: number, unset: number | undefined): number | undefined {
  if (unset !== undefined && Math.abs(width - unset) <= SNAP) return undefined
  return Math.round(Math.min(wholeOf(rowWidth), Math.max(MIN_COLUMN, width)))
}

/**
 * Stacked: the thread as dragged or its default (besideThread), the panes' column the rest of the row; together never
 * more than the row.
 */
export function stackWidths(rowWidth: number, kept: number | undefined, unset: number): [thread: number, stack: number] {
  const room = roomOf(rowWidth)
  const thread = besideThread(room, kept ?? unset)
  return [thread, room - thread]
}

/** The pane a stack shows: the one last brought to its front, while it's open; else the focused one; else the last. */
export function frontOf(panes: string[], brought: string | undefined, focused: string | undefined): string | undefined {
  if (brought && panes.includes(brought)) return brought
  if (focused && panes.includes(focused)) return focused
  return panes.at(-1)
}

/** `ids` with `id` moved to `to` (clamped to the ends). */
export function moved(ids: string[], id: string, to: number): string[] {
  const rest = ids.filter((other) => other !== id)
  if (rest.length === ids.length) return ids
  const at = Math.max(0, Math.min(rest.length, to))
  return [...rest.slice(0, at), id, ...rest.slice(at)]
}

/**
 * The panes in the order asked for (a move on its way to the thread), while that's the same panes; else as the thread
 * has them. A pane opening or closing meanwhile, the thread's order is taken again.
 */
export function arranged<T extends { id: string }>(panes: T[], asked: string[] | undefined): T[] {
  if (!asked || asked.length !== panes.length) return panes
  const byId = new Map(panes.map((pane) => [pane.id, pane]))
  const out = asked.flatMap((id) => byId.get(id) ?? [])
  return out.length === panes.length ? out : panes
}

/**
 * Where a tab being dragged lands among the tabs in the strip (`slots`, left to right, it among them at `from`), moved
 * `by` from its place: past each whose middle its leading edge has passed (its right edge going right, its left going left).
 */
export function dropIndex(slots: { left: number; width: number }[], from: number, by: number): number {
  const self = slots[from]!
  const left = self.left + by
  const right = left + self.width
  let to = from
  slots.forEach((slot, i) => {
    const middle = slot.left + slot.width / 2
    if (i > from && right > middle) to = Math.max(to, i)
    if (i < from && left < middle) to = Math.min(to, i)
  })
  return to
}

/**
 * On a phone, where the segmented control's thumb is (`left`, `width`) with the row of columns scrolled `scrollLeft`,
 * each column `step` wide: between the tabs (`slots`, left to right) of the two columns in view, as far along as the row
 * is between them, so it glides with the finger and takes each tab's width as it gets there. Past either end (iOS's
 * rubber band) it stays on the end tab.
 */
export function thumbAt(slots: { left: number; width: number }[], scrollLeft: number, step: number): { left: number; width: number } | undefined {
  if (!slots.length) return undefined
  const progress = step > 0 ? Math.min(slots.length - 1, Math.max(0, scrollLeft / step)) : 0
  const lo = Math.floor(progress)
  const hi = Math.min(slots.length - 1, lo + 1)
  const t = progress - lo
  const a = slots[lo]!, b = slots[hi]!
  return { left: a.left + (b.left - a.left) * t, width: a.width + (b.width - a.width) * t }
}

/** How far the tab at `i` slides aside while the one at `from` is over `to`, the dragged one `size` wide (and its gap). */
export function slideOf(i: number, from: number, to: number, size: number): number {
  if (from < to && i > from && i <= to) return -size
  if (to < from && i >= to && i < from) return size
  return 0
}

/**
 * The place among all the panes (`ids`) for `id`, dropped at `to` among those the strip shows (`shown`, it among them):
 * before the one shown that's there now, else after the last one shown. The rest (in the title bar's ···) keep theirs.
 */
export function placeAmong(ids: string[], shown: string[], id: string, to: number): number {
  const others = ids.filter((other) => other !== id)
  const shownOthers = shown.filter((other) => other !== id)
  const before = shownOthers[to]
  if (before !== undefined) return others.indexOf(before)
  const last = shownOthers.at(-1)
  return last === undefined ? ids.indexOf(id) : others.indexOf(last) + 1
}

/**
 * Where the row scrolls to bring a column (`start` to `end`, along the row) into view the least way, as
 * `scrollIntoView`'s `nearest` would: in view now from `from` to `to` (scrolled `scroll`). Whole in view, or wider than
 * the view and over all of it, it stays; else the edge out of view is brought to the view's (the near one, for a column
 * wider than the view).
 */
export function nearestScroll(scroll: number, start: number, end: number, from: number, to: number): number {
  const fits = end - start <= to - from
  if (start < from && end > to) return scroll
  if ((start < from && fits) || (end > to && !fits)) return scroll + start - from
  if ((start < from && !fits) || (end > to && fits)) return scroll + end - to
  return scroll
}
