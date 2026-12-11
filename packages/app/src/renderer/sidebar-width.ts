// The sidebar's width, as its edge is dragged (see sidebar-edge.tsx): kept as an app setting, so it's the same in every
// window and after a restart. Dragged past its least, it collapses to a column (sidebar/collapsed.tsx); past the
// column, it hides.

/** The app setting the width is kept in, in pixels. */
export const SIDEBAR_WIDTH = 'app.sidebar.width'
/** Its width until it's dragged (`--superego-sidebar` in @superegotools/ui's styles). */
export const DEFAULT_WIDTH = 232
/** No narrower than this while it's open: dragged further, it holds here, then collapses. */
export const MIN_WIDTH = 180
export const MAX_WIDTH = 420
/** Nor wider than this share of the window, while that's at least MIN_WIDTH: what's kept comes back as it widens. */
export const MAX_SHARE = 0.4
/** Collapsed, its width: a column of its projects, 11 in from the window's edge and 11 from the sheet beside it. */
export const COLLAPSED_WIDTH = 52
/** Dragged short of this, it collapses; dragged out from the column past it, it opens. */
export const COLLAPSE_AT = 140
/** Dragged past the column (short of this), it hides; dragged out from the window's edge past it, it shows collapsed. */
export const HIDE_AT = 26

/** Let go of its edge before moving it further than this, in pixels either way, and it's a click: it collapses or opens. */
export const CLICK_SLOP = 3

/** Whether a press on the edge, moved by `dx`, `dy` so far, is still a click (not yet a drag). */
export const isClick = (dx: number, dy: number) => Math.abs(dx) <= CLICK_SLOP && Math.abs(dy) <= CLICK_SLOP

/** The most it shows in a window `windowWidth` wide (none given: MAX_WIDTH). */
export const widest = (windowWidth = Infinity) => Math.max(MIN_WIDTH, Math.min(MAX_WIDTH, Math.floor(windowWidth * MAX_SHARE)))

const clamp = (width: number, windowWidth?: number) => Math.min(widest(windowWidth), Math.max(MIN_WIDTH, Math.round(width)))

/**
 * The width as kept: anything but a number (nothing kept yet) is the default; a number out of bounds is brought in. With
 * the window's width, as it shows there.
 */
export const sidebarWidth = (kept: unknown, windowWidth?: number) =>
  clamp(typeof kept === 'number' && Number.isFinite(kept) ? kept : DEFAULT_WIDTH, windowWidth)

/** How a drag would leave it: open at a width, collapsed, or hidden. */
export type Dragged = { width: number; to: 'open' | 'collapsed' | 'hidden' }

/**
 * Its edge dragged to `width` from the sidebar's start, in a window `windowWidth` wide: how wide it shows open (never
 * past its bounds), and how letting go there leaves it: open, collapsed (short of COLLAPSE_AT) or hidden (past the
 * column, short of HIDE_AT).
 */
export function dragSidebar(width: number, windowWidth?: number): Dragged {
  return { width: clamp(width, windowWidth), to: width < HIDE_AT ? 'hidden' : width < COLLAPSE_AT ? 'collapsed' : 'open' }
}

/**
 * Let go after dragging to `last` (none: it was never dragged): collapse or hide it, keep a width other than the one
 * `kept` (as kept, not as shown: let go at the window's cap, that's kept) and open it, or open it as it was.
 */
export function release(last: Dragged | undefined, kept: number): 'collapsed' | 'hidden' | 'open' | number | undefined {
  if (!last) return undefined
  if (last.to !== 'open') return last.to
  return last.width === kept ? 'open' : last.width
}
