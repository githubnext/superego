// The window's width as a phone's, and a hook to follow a media query. The app's layout widths (its media.ts) start
// from here: the phone's is the one this package draws differently too (a dialog is a sheet from the foot there).
import { useSyncExternalStore } from 'react'

/**
 * A window as narrow as a phone's: the app's narrow layout (no rail, the space a drawer, one column at a time), and a
 * dialog is iOS's sheet, up from the foot, swiped down to close. The stylesheets repeat this width.
 */
export const NARROW = '(max-width: 599px)'

/**
 * One `MediaQueryList` per query string (for the current `matchMedia` function), so repeated calls don't allocate
 * fresh `blink::MediaQuerySet` entries in Chromium's StyleEngine table. Keyed weakly by the `matchMedia` function so
 * test harnesses that swap `window.matchMedia` between runs never see stale entries.
 */
const lists = new WeakMap<typeof matchMedia, Map<string, MediaQueryList>>()

/** A cached `MediaQueryList` for `query`, or `undefined` when `matchMedia` isn't available. */
export function mediaQuery(query: string): MediaQueryList | undefined {
  if (typeof matchMedia !== 'function') return undefined
  let byQuery = lists.get(matchMedia)
  if (!byQuery) {
    byQuery = new Map()
    lists.set(matchMedia, byQuery)
  }
  let list = byQuery.get(query)
  if (!list) {
    list = matchMedia(query)
    byQuery.set(query, list)
  }
  return list
}

/** Whether the window currently matches `query`, using its cached `MediaQueryList`. */
export const matchesMedia = (query: string): boolean => mediaQuery(query)?.matches ?? false

/** Whether the window matches a media query, as it's resized. */
export function useMedia(query: string): boolean {
  return useSyncExternalStore((change) => {
    const list = mediaQuery(query)
    if (!list) return () => {}
    list.addEventListener('change', change)
    return () => list.removeEventListener('change', change)
  }, () => matchesMedia(query), () => false)
}

/** Whether the window is phone-narrow. */
export const useNarrow = () => useMedia(NARROW)
