// Layout follows width alone, not orientation or input. Keep the breakpoints in sync with index.html and skeleton.js.
import { matchesMedia, mediaQuery, useMedia } from '@superegotools/ui'

/** Below iPad mini portrait: cards and a drawer. The UI library's narrower phone breakpoint still governs sheets and type. */
export const NARROW = '(max-width: 743px)'

/** Whether the window is NARROW, as it's resized. */
export const useNarrow = () => useMedia(NARROW)

export { matchesMedia, mediaQuery, useMedia }

/** Desktop with the sidebar collapsed to icons unless opened here (sidebar-mode.ts). */
export const TIGHT = '(min-width: 744px) and (max-width: 1199px)'

/** A window too small to hold a dialog: a dialog fills it (app.css). */
export const COMPACT = '(max-width: 760px)'
