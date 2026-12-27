// The window's widths that change how it's laid out, as media queries, and a hook to follow one. Layout is the width
// alone, never the orientation or the device: whether a finger, a mouse or a keyboard is in use is @superegotools/ui's
// touch.ts. Three bands: cards below 900 (NARROW), the sidebar's column of icons beside the thread and one column of
// panes up to 1199 (TIGHT), the whole desktop from 1200. The stylesheets (app.css, index.html's skeleton) and
// skeleton.js repeat these widths.
import { matchesMedia, mediaQuery, useMedia } from '@superegotools/ui'

/**
 * A window as narrow as a phone's or an iPad's in portrait: no title bar, the sidebar a drawer, the thread and its panes
 * as cards, one at a time (and nothing to maximize). Wider than @superegotools/ui's NARROW, a phone's, where a dialog
 * becomes a sheet and text reads 15% bigger under a finger (app.css).
 */
export const NARROW = '(max-width: 899px)'

/** Whether the window is NARROW, as it's resized. */
export const useNarrow = () => useMedia(NARROW)

export { matchesMedia, mediaQuery, useMedia }

/**
 * Wider than NARROW, too tight for the whole desktop: the sidebar collapsed to its column unless opened there
 * (sidebar-mode.ts), and a thread's panes stacked in one column beside it (panes.tsx), whatever its layout says.
 */
export const TIGHT = '(min-width: 900px) and (max-width: 1199px)'

/** A window too small to hold a dialog: a dialog fills it (app.css). */
export const COMPACT = '(max-width: 760px)'
