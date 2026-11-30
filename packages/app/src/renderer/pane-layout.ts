// The pane row's arithmetic (see panes.tsx): how wide each column is, in either layout, and which pane a stack shows.

/** Wide, the room after each column (the last too): its handle, to drag it wider or narrower. */
export const GAP = 8
/** No column narrower than this, however many: the row scrolls instead (stacked, it's shared out). */
export const MIN_COLUMN = 380

/** Scrolled, room past the last column's handle: so the handle is never at the window's edge, and can be dragged out. */
export const END = 20
/** The last column's handle dragged within this of where it fills the rest: it does again (no width of its own). */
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
 * The room past the last handle: END; while a column is dragged, also what the row has lost since it was longest
 * (`held`; its `length` now), so it never gets shorter under the pointer: at the end of its scroll, the scroll would
 * give way and every column jump under the handle.
 */
export const tailWidth = (length: number, held: number | undefined) => END + Math.max(0, (held ?? length) - length)

/**
 * Where the row, scrolled `scrollLeft`, eases to as a drag ends and the room it held past the end (`slack`) goes: as it
 * is if that's not in view, else back by as much of it as is, so it ends at the row's end again.
 */
export const settledScroll = (scrollLeft: number, scrollWidth: number, clientWidth: number, slack: number) =>
  Math.min(scrollLeft, Math.max(0, scrollWidth - slack - clientWidth))

/**
 * The thread's width beside its panes until it's dragged: `reading`, its text column and the margins either side (from
 * the stylesheet, see useColumnWidths). Short of room for that and a pane MIN_COLUMN wide, it gives way to the pane, as
 * far as half the room (so a window narrowing shrinks the pane to the least, then both alike). No stylesheet to say: half.
 */
export const threadDefault = (room: number, reading: number | undefined) =>
  reading === undefined ? Math.floor(room / 2) : Math.min(reading, Math.max(Math.floor(room / 2), room - MIN_COLUMN))

/** The room `columns` columns share in a row `rowWidth` wide: the row less the gap after each. */
export const roomFor = (rowWidth: number, columns: number) => Math.max(0, rowWidth - GAP * columns)

/** The mat's column among the row's keys (pane ids, THREAD_COLUMN): no pane's id. */
export const MAT_COLUMN = '(mat)'

/**
 * Whether the mat (see pane-mat.tsx) fits beside a thread alone in a row `rowWidth` wide: a pane MIN_COLUMN wide past
 * the thread at its reading width (`reading`; none known: half the room), as if one were open.
 */
export function matFits(rowWidth: number, reading: number | undefined): boolean {
  const room = roomFor(rowWidth, 2)
  return rowWidth > 0 && room - (reading ?? Math.floor(room / 2)) >= MIN_COLUMN
}

/**
 * How wide a column is, as the thread keeps it (`pane.resize`): factors of the window's width, so it's the same
 * proportion in any window. A pane's `lastWidth` is its own while it's the last one.
 */
export type SavedWidth = { width?: number | undefined; lastWidth?: number | undefined }

/**
 * A thread's widths kept in the window instead, by column (`THREAD_COLUMN`, a pane's id): where its machine can't keep
 * them with the thread (a daemon without `pane-resize`).
 */
export type WindowWidths = Record<string, SavedWidth>

/**
 * A thread's widths kept in the window once `column`'s (its `last` one's, or its own) is `width` (none: its default
 * again): only the columns it has now (`keys`), and none at all once nothing's left to keep.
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

/**
 * Each column's share of the room `room` (what the layouts take), from the widths the thread keeps (`saved`: the
 * thread's, then each pane's), factors of the window's width `windowWidth`. The last (at `last`) takes its own width
 * while it's last (`lastWidth`), else (a pane) the one it was dragged to beside others. One not kept is undefined, for
 * the layout to give it its default: the thread threadDefault (alone, the whole row), a pane its part of what's left
 * (see paneWidths). What doesn't fit is the layout's to clamp: what's kept stays as it is.
 */
export function columnShares(saved: SavedWidth[], last: number, windowWidth: number, room: number): (number | undefined)[] {
  const share = (factor: number | undefined) => factor === undefined ? undefined : factor * windowWidth / Math.max(1, room)
  return saved.map((column, i) => share(i === last ? column.lastWidth ?? (i > 0 ? column.width : undefined) : column.width))
}

/** A column `width` px wide, as the factor of the window's width the thread keeps: rounded, so what's kept and what's shown agree. */
export const windowFactor = (width: number, windowWidth: number) => Math.min(1, Math.max(0.0001, Math.round((width / Math.max(1, windowWidth)) * 10_000) / 10_000))

/**
 * The panes' widths, from their shares of the room `room` (`shares`, undefined for one not dragged), with `rest` left
 * beside the thread: each dragged one its own; the rest share what that leaves equally (one alone fills it), the last
 * always among them, so dragging its edge moves only it (its own width shown in place of its part). Each through `fit`.
 */
function paneWidths(rest: number, room: number, shares: (number | undefined)[], fit: (width: number) => number): number[] {
  const last = shares.length - 1
  const own = shares.map((share) => share === undefined ? undefined : fit(Math.round(share * room)))
  const sharing = own.filter((width, i) => i === last || width === undefined).length
  const left = rest - own.reduce<number>((sum, width, i) => i === last ? sum : sum + (width ?? 0), 0)
  const part = Math.floor(left / sharing)
  // The last takes what rounding leaves, so together they fill it to the pixel.
  return own.map((width, i) => i !== last ? width ?? fit(part) : width ?? fit(left - part * (sharing - 1)))
}

/**
 * Scrolled: the thread alone the whole row (or its own width); beside panes, its default (threadDefault) or its share,
 * and the panes theirs (paneWidths). No column narrower than MIN_COLUMN nor wider than the room: the row may be wider
 * than the room, and scrolls.
 */
export function scrollWidths(room: number, shares: (number | undefined)[], reading: number | undefined): number[] {
  const fit = (width: number) => Math.min(room, Math.max(MIN_COLUMN, width))
  if (shares.length < 2) return shares.map((share) => fit(share === undefined ? room : Math.round(share * room)))
  const thread = fit(shares[0] === undefined ? threadDefault(room, reading) : Math.round(shares[0] * room))
  return [thread, ...paneWidths(room - thread, room, shares.slice(1), fit)]
}

/**
 * Scrolled with the thread kept in view (the first column, standing still while the rest scroll beside it): the thread
 * its default or its share, leaving its panes at least MIN_COLUMN (else half); the panes theirs (paneWidths), each no
 * wider than what's in view beside the thread (the room it leaves, and the room after every pane but one).
 */
export function keptWidths(room: number, shares: (number | undefined)[], reading: number | undefined): number[] {
  if (shares.length < 2) return scrollWidths(room, shares, reading)
  const least = Math.min(MIN_COLUMN, Math.floor(room / 2))
  const thread = Math.min(room - least, Math.max(least, shares[0] === undefined ? threadDefault(room, reading) : Math.round(shares[0] * room)))
  const beside = room - thread + GAP * (shares.length - 2)
  const fit = (width: number) => Math.min(beside, Math.max(MIN_COLUMN, width))
  return [thread, ...paneWidths(room - thread, room, shares.slice(1), fit)]
}

/**
 * The last column's share once its handle is dragged to `width`: none (its default again) within SNAP of `fill`, what
 * it's shown at not dragged (no `fill`: no snapping, as while the row scrolls on); else its own, wider (the row
 * scrolls) or narrower.
 */
export function endShare(width: number, room: number, fill: number | undefined): number | undefined {
  return fill !== undefined && Math.abs(width - fill) <= SNAP ? undefined : Math.min(1, Math.max(0.15, width / Math.max(1, room)))
}

/**
 * Stacked: the thread its default (threadDefault) or its share of the room, the panes' column the rest; together never
 * more than the room. Neither is narrower than MIN_COLUMN while there's room for both, else than half.
 */
export function stackWidths(room: number, threadShare: number | undefined, reading: number | undefined): [thread: number, stack: number] {
  const least = Math.min(MIN_COLUMN, Math.floor(room / 2))
  const thread = Math.min(room - least, Math.max(least, threadShare === undefined ? threadDefault(room, reading) : Math.round(threadShare * room)))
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
