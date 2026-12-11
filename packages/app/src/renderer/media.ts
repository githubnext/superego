// The window's widths that change how it's laid out, as media queries, and a hook to follow one. Layout is the width
// alone: whether a finger, a mouse or a keyboard is in use is @superegotools/ui's touch.ts. The stylesheets (app.css,
// images.css) repeat these widths.
import { NARROW, matchesMedia, mediaQuery, useMedia, useNarrow } from '@superegotools/ui'

/**
 * NARROW, a window as narrow as a phone's (@superegotools/ui's, where a dialog becomes a sheet at that width): no title bar, the
 * sidebar a drawer, one column at a time (and nothing to maximize). On a phone (this, under a finger) text also reads 15%
 * bigger: app.css. `useMedia` follows a query as the window's resized; `useNarrow`, this one.
 */
export { NARROW, matchesMedia, mediaQuery, useMedia, useNarrow }

/** A window wider than a phone, too tight for the open sidebar beside the thread: collapsed unless opened there (sidebar-mode.ts). */
export const TIGHT = '(min-width: 600px) and (max-width: 760px)'

/** A window too small to hold a dialog: a dialog fills it (app.css). */
export const COMPACT = '(max-width: 760px)'
