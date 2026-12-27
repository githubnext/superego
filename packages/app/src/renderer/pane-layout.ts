// The pane row's arithmetic (see panes.tsx): how wide each column is, in either layout, and which pane a stack shows.
import type { PaneLayout } from '../shared/app-settings.ts'

/**
 * How the pane row lays out its columns:
 * - `narrow`: phone — every column a card (phoneWidths), scrolled one at a time.
 * - `alone`: wide, no panes, no mat — the thread fills the row and keeps `lastWidth`.
 * - `mat`: wide, no panes, mat fits and is on — the thread sits beside the mat.
 * - `stack`: wide, panes stacked — the thread and one shared column for its panes.
 * - `kept`: wide, panes scrolled with the thread pinned (sticky) at the start.
 * - `scroll`: wide, panes scrolled with every column scrolling together.
 */
export type RowMode = 'narrow' | 'alone' | 'mat' | 'stack' | 'kept' | 'scroll'

/** The pane row's layout mode from the window width, open panes and settings. */
export function rowMode({ narrow, hasPanes, layout, keepThread, matOn, rowWidth }: {
  narrow: boolean
  hasPanes: boolean
  layout: PaneLayout | undefined
  keepThread: boolean
  matOn: boolean
  rowWidth: number
}): RowMode {
  if (narrow) return 'narrow'
  if (!hasPanes) return matOn && matFits(rowWidth) ? 'mat' : 'alone'
  if (layout === 'stack') return 'stack'
  return keepThread ? 'kept' : 'scroll'
}

/** Wide, the room after each column (the last too): its handle, to drag it wider or narrower. */
export const GAP = 8
/** No column narrower than this, dragged or fitted: the row scrolls instead (stacked, it's shared out). */
export const MIN_COLUMN = 380

/** Scrolled, room past the last column's handle: so the handle is never at the window's edge, and can be dragged out. */
export const END = 20
/** A column's handle let go within this of where the column starts (its default): it does again (no width of its own). */
export const SNAP = 12

/** A handle dragged to within this of the scrolling part of the row's edge (or past it): the row scrolls on, as selecting text does. */
export const EDGE = 44
/** How far it scrolls a frame with the pointer at the edge itself; past it, faster, as far as 1.5x. Never under 2px: each frame's step shows (widths are kept rounded). */
export const EDGE_SPEED = 10

/**
 * How far the row scrolls this frame while a handle is dragged, pressed at `from` and now at `x`, the row's scrolling
 * part running from `left` to `right`: on toward the edge it's been dragged to within EDGE of (or past), easing up
 * quadratically to EDGE_SPEED at the edge and capping gently past it; else not at all. Only toward the way it's
 * dragged, so a handle pressed already near an edge doesn't set off.
 */
export function edgeScroll(x: number, from: number, left: number, right: number): number {
  const speed = (depth: number) => {
    const t = Math.min(1, depth / EDGE)
    const past = Math.max(0, Math.min(1, (depth - EDGE) / EDGE))
    return Math.max(2, Math.round(EDGE_SPEED * (t * t + 0.5 * past)))
  }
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
 * as dragged or its default, leaving its panes at least MIN_COLUMN (besideThread); a pane at its default no wider than
 * what's in view beside the thread, so it opens whole there; a pane dragged to its own width up to the row (`wholeOf`),
 * the same cap as `scrollWidths`, so enlarging a pane past the edge works with the thread kept in view too.
 */
export function keptWidths(rowWidth: number, kept: (number | undefined)[], defaults: number[]): number[] {
  if (kept.length < 2) return scrollWidths(rowWidth, kept, defaults)
  const room = roomOf(rowWidth)
  const thread = besideThread(room, kept[0] ?? defaults[0]!)
  const beside = room - thread
  const most = wholeOf(rowWidth)
  return [thread, ...kept.slice(1).map((width, i) => width === undefined
    ? Math.min(beside, Math.max(MIN_COLUMN, defaults[i + 1]!))
    : Math.min(most, Math.max(MIN_COLUMN, width)))]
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

/** On a phone, the ground showing around each card (app.css's --phone-inset), and how much of the next card peeks in. */
export const PHONE_INSET = 8
export const PHONE_PEEK = 14

/**
 * On a phone, each column is a card on the ground: alone, the row less the ground either side; beside others, less the
 * next card's edge peeking in too, so the one shown sits in the middle with its neighbours' edges either side of it.
 */
export function phoneWidths(rowWidth: number, count: number): number[] {
  const width = count > 1 ? rowWidth - 2 * (PHONE_INSET + PHONE_PEEK) : rowWidth - 2 * PHONE_INSET
  return Array.from({ length: count }, () => Math.max(0, width))
}

/** On a phone, how far the row scrolls from one card to the next: a card and the ground after it. */
export function phoneStep(rowWidth: number): number {
  return phoneWidths(rowWidth, 2)[0]! + PHONE_INSET
}

/**
 * On a phone, where the row rests on each of `count` cards (its scrollLeft, the row scrolling up to `maxScroll`): each
 * card in the middle, its neighbours' edges either side, but the first and last at the row's ends.
 */
export function phoneRests(rowWidth: number, maxScroll: number, count: number): number[] {
  const step = phoneStep(rowWidth)
  return Array.from({ length: count }, (_, i) => Math.max(0, Math.min(maxScroll, i * step - PHONE_PEEK)))
}

/**
 * On a phone, the card the row has come to rest on (its index in `rests`, phoneRests), if it's at one. None while
 * it's between two (a swipe or a scroll to a card still on its way).
 */
export function phoneRestingAt(scrollLeft: number, rests: number[]): number | undefined {
  const index = rests.findIndex((at) => Math.abs(scrollLeft - at) <= 1)
  return index < 0 ? undefined : index
}

/** Each column's width in px for `mode`, from each column's dragged width (`px`, undefined: default) and `defaults`. */
export function columnWidths(mode: RowMode, rowWidth: number, px: (number | undefined)[], defaults: number[], portraitTablet = false): number[] {
  switch (mode) {
    case 'narrow': return phoneWidths(rowWidth, defaults.length)
    case 'stack': {
      const [thread, stack] = stackWidths(rowWidth, px[0], defaults[0]!)
      return [thread, ...defaults.slice(1).map(() => stack)]
    }
    case 'mat': return [besideThread(roomOf(rowWidth), px[0] ?? defaults[0]!)]
    case 'kept': return keptWidths(rowWidth, px, defaults)
    case 'alone': return scrollWidths(rowWidth, px, defaults)
    // Leave a handle and a glimpse of the neighbour. Only replace defaults, never a dragged width.
    case 'scroll': return scrollWidths(rowWidth, px, portraitTablet ? defaults.map(() => roomOf(rowWidth)) : defaults)
  }
}

/** How much of a column is in view (0–1), and where it sits when mostly out of view: for the strip's tabs. */
export type ColumnVisibility = { shown: number; away: 'left' | 'right' | 'behind' | undefined }

/**
 * Each column's visibility in `mode`: maximized, only that column is in view (the rest behind); stacked, the thread
 * and the front pane are (the rest behind); kept in view, the thread always is and the panes only beside it; scrolled
 * or narrow, each by how much of it intersects the visible window.
 */
export function columnVisibility({ mode, keys, widths, scrolled, rowWidth, front, maximized }: {
  mode: RowMode
  keys: string[]
  widths: number[]
  scrolled: number
  rowWidth: number
  front: string | undefined
  maximized: string | undefined
}): ColumnVisibility[] {
  if (maximized) {
    return keys.map((key) => key === maximized ? { shown: 1, away: undefined } : { shown: 0, away: 'behind' })
  }
  if (mode === 'stack') {
    return keys.map((key, i) => i === 0 || key === front ? { shown: 1, away: undefined } : { shown: 0, away: 'behind' })
  }
  const kept = mode === 'kept'
  const from = scrolled + (kept ? widths[0]! + GAP : 0)
  const to = scrolled + rowWidth
  let start = 0
  return widths.map((width, i) => {
    const left = start
    start += width + GAP
    if (kept && i === 0) return { shown: 1, away: undefined }
    const shown = width ? Math.max(0, Math.min(left + width, to) - Math.max(left, from)) / width : 0
    const away = shown >= 0.5 ? undefined : left < from ? 'left' : 'right'
    return { shown, away }
  })
}

/** What sits past the last column: the full mat (no panes), a bare mat (room left past panes), a tail spacer, or nothing. */
export type RowTail = 'none' | 'mat' | 'bare-mat' | 'tail'

export function rowTail(mode: RowMode, tail: number, matOn: boolean): RowTail {
  if (mode === 'narrow' || mode === 'stack' || mode === 'alone') return 'none'
  if (mode === 'mat') return 'mat'
  return matOn && tail - MAT_END >= REST_MAT ? 'bare-mat' : 'tail'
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
 * On a phone, where the tabs' thumb is (`left`, `width`) with the row of columns scrolled `scrollLeft`, each column's
 * card resting at `rests` (phoneRests): between the tabs (`slots`, left to right) of the two cards it's between, as far
 * along as the row is from one's rest to the other's, so it glides with the finger, takes each tab's width as it gets
 * there, and sits on a card's tab as the row rests on it. Past either end (iOS's rubber band) it stays on the end tab.
 */
export function thumbAt(slots: { left: number; width: number }[], scrollLeft: number, rests: number[]): { left: number; width: number } | undefined {
  if (!slots.length) return undefined
  const last = Math.min(slots.length, rests.length) - 1
  if (last <= 0 || scrollLeft <= rests[0]!) return slots[0]
  if (scrollLeft >= rests[last]!) return slots[last]
  // The card it's past and the next, which it's short of (so the two rest apart).
  let lo = 0
  while (scrollLeft >= rests[lo + 1]!) lo++
  const t = (scrollLeft - rests[lo]!) / (rests[lo + 1]! - rests[lo]!)
  const a = slots[lo]!, b = slots[lo + 1]!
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

/** The strip's map (the row in small): its bars together this wide, each column's as wide as it is of the row. */
export const MAP_WIDTH = 52
/** No bar narrower than this, however narrow its column. */
export const MAP_LEAST = 4
/** The room between the bars. */
export const MAP_GAP = 2
/** How far the pointer goes on the map before it scrubs rather than clicks. */
export const MAP_SCRUB = 3

/** A bar of the map, or its lens: where it starts along the map, and how wide it is. */
export type MapSpan = { left: number; width: number }

/** The map of a row of columns `widths` wide: a bar for each, as wide as its share of MAP_WIDTH (no narrower than MAP_LEAST). */
export function mapBars(widths: number[]): MapSpan[] {
  const total = widths.reduce((sum, width) => sum + width, 0) || 1
  let left = 0
  return widths.map((width) => {
    const bar = { left, width: Math.max(MAP_LEAST, Math.round((width / total) * MAP_WIDTH)) }
    left += bar.width + MAP_GAP
    return bar
  })
}

/**
 * Along `knots` (pairs of points, ascending in both), where `x` (along the first) is along the second: straight between
 * the two either side; past either end, on as the end's own part goes.
 */
function along(knots: [number, number][], x: number): number {
  if (!knots.length) return 0
  if (knots.length === 1) return knots[0]![1] + x - knots[0]![0]
  let i = knots.findIndex(([at], k) => k > 0 && x < at)
  if (i < 0) i = knots.length - 1
  // A part with no length (a column 0 wide) has no slope: the nearest one that has.
  let [a, b] = [knots[i - 1]!, knots[i]!]
  for (let k = i; b[0] === a[0] && k > 1; k--) [a, b] = [knots[k - 2]!, knots[k - 1]!]
  for (let k = i; b[0] === a[0] && k < knots.length - 1; k++) [a, b] = [knots[k]!, knots[k + 1]!]
  if (b[0] === a[0]) return a[1]
  return a[1] + ((x - a[0]) * (b[1] - a[1])) / (b[0] - a[0])
}

/**
 * The map of a row of columns (`widths`, `rowWidth` of it in view) and how it's worked: each column's bar, and a lens
 * over what's in view of it, the row scrolled `scrollLeft`. With the thread kept in view (`kept`), it stands still and
 * the panes scroll beside it: the lens is over what's in view of the panes, beside it. Along the map, a column and the
 * room after it are its bar and the gap after that: a bar at its least is still where its column is.
 */
export function rowMap(widths: number[], rowWidth: number, kept: boolean) {
  const bars = mapBars(widths)
  const pinned = kept && widths.length > 1
  // Kept in view, the panes in view start past the thread and its handle.
  const offset = pinned ? widths[0]! + GAP : 0
  const view = Math.max(0, rowWidth - offset)
  const knots: [number, number][] = []
  let at = 0
  widths.forEach((width, i) => {
    const bar = bars[i]!
    knots.push([at, bar.left], [at + width, bar.left + bar.width])
    at += width + GAP
  })
  const toMap = (x: number) => along(knots, x)
  const toRow = (x: number) => along(knots.map(([row, map]) => [map, row]), x)
  const first = pinned ? bars[1]!.left : 0
  const end = bars.length ? bars.at(-1)!.left + bars.at(-1)!.width : 0
  const clamp = (x: number) => Math.min(end, Math.max(first, x))

  /** The lens, the row scrolled `scrollLeft`: over what's in view of the columns that scroll, on the map's bars. */
  const lens = (scrollLeft: number): MapSpan => {
    const left = clamp(toMap(scrollLeft + offset))
    return { left, width: Math.max(0, clamp(toMap(scrollLeft + rowWidth)) - left) }
  }
  /** Pressed at `x` on the map, the row scrolled `scrollLeft`: on the lens, how far into what's in view (along the row) it's held; off it, undefined. */
  const grab = (x: number, scrollLeft: number) => {
    const { left, width } = lens(scrollLeft)
    return x >= left && x <= left + width ? toRow(x) - scrollLeft - offset : undefined
  }
  /**
   * Where the row scrolls with the pointer at `x` on the map: the lens held where it was pressed (`held`, see grab), so
   * it follows without a jump; pressed off it, the lens's middle under the pointer. Never past either end (`maxScroll`).
   */
  const scrollFor = (x: number, held: number | undefined, maxScroll: number) =>
    Math.round(Math.min(Math.max(0, maxScroll), Math.max(0, toRow(x) - offset - (held ?? view / 2))))
  /** The column whose bar is at `x` (the nearest, between them or past the ends). */
  const barAt = (x: number) => {
    const i = bars.findIndex((bar) => x < bar.left + bar.width + MAP_GAP / 2)
    return i < 0 ? bars.length - 1 : i
  }
  return { bars, lens, grab, scrollFor, barAt, toMap, toRow }
}
