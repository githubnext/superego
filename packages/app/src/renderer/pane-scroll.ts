// Scroll position kept per pane (keyed by machine, thread, pane id, and an optional sub-key for panes with tabs or
// changing files): in memory for instant restore on remount, and persisted per-window in localStorage (pane.scroll)
// across reloads, LRU-capped so it never grows unbounded.
import { useCallback, useContext, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { readLocalState, setLocalState } from './local-state.ts'
import { WebViewPane } from './web-view.tsx'

const STORAGE_KEY = 'pane.scroll'
const MAX_ENTRIES = 200
const SAVE_DELAY = 150
/** How long to keep retrying restoration while async content loads and grows the scroller. */
const RESTORE_TIMEOUT = 2_000

let cache: Map<string, number> | undefined
let dirty = false
let saveTimer: ReturnType<typeof setTimeout> | undefined

function load(): Map<string, number> {
  if (cache) return cache
  cache = new Map()
  const stored = readLocalState<Record<string, unknown>>(STORAGE_KEY, {})
  if (stored && typeof stored === 'object') {
    for (const [key, value] of Object.entries(stored)) {
      if (typeof value === 'number' && Number.isFinite(value) && value > 0) cache.set(key, Math.round(value))
    }
  }
  return cache
}

/** Flush any pending scroll position writes to localStorage immediately. */
export function flushPaneScroll() {
  clearTimeout(saveTimer)
  saveTimer = undefined
  if (!dirty || !cache) return
  dirty = false
  const record: Record<string, number> = {}
  for (const [key, value] of cache) record[key] = value
  setLocalState(STORAGE_KEY, record, {})
}

function schedulePersist() {
  dirty = true
  clearTimeout(saveTimer)
  saveTimer = setTimeout(flushPaneScroll, SAVE_DELAY)
}

/** Saved vertical scroll position for `key`, if any. */
export function getPaneScroll(key: string): number | undefined {
  return load().get(key)
}

/** Save vertical scroll position for `key` (0 or less removes it), LRU-capped and persisted. */
export function setPaneScroll(key: string, top: number) {
  const map = load()
  const rounded = Math.round(top)
  if (rounded <= 0) {
    if (!map.has(key)) return
    map.delete(key)
  } else {
    if (map.get(key) === rounded) return
    map.delete(key)
    map.set(key, rounded)
    while (map.size > MAX_ENTRIES) {
      const oldest = map.keys().next().value
      if (oldest === undefined) break
      map.delete(oldest)
    }
  }
  schedulePersist()
}

/** Reset the in-memory cache (for tests after clearing localStorage). */
export function resetPaneScroll() {
  clearTimeout(saveTimer)
  saveTimer = undefined
  dirty = false
  cache = undefined
}

if (typeof addEventListener === 'function') {
  addEventListener('pagehide', flushPaneScroll)
  addEventListener('beforeunload', flushPaneScroll)
}

export type PaneScrollOptions<T extends HTMLElement = HTMLElement> = {
  /** Existing ref to keep in sync with the returned callback ref (or observe when passed to a component like CodeView). */
  ref?: RefObject<T | null>
  /** Distinguishes sub-views within one pane (e.g. a file path in the editor, a diff base, a tab). */
  sub?: string
  /** Fallback key when used outside a pane (e.g. TextEditor's `place` prop). */
  key?: string
  /** Whether to restore saved scroll on mount/key change (default true; false when jumping to a specific line). */
  restore?: boolean
  /** Called when scroll is restored to a saved position. */
  onRestore?: (el: T) => void
}

/**
 * Remember and restore a pane's vertical scroll position across tab/thread switches, pane moves, and window reloads.
 * Keyed by machine + thread + pane id (+ optional `sub`) when inside a pane, or `key` outside one.
 * Returns a callback ref to attach to the scrollable element (also syncs `options.ref` if given).
 */
export function usePaneScroll<T extends HTMLElement = HTMLElement>(
  options: PaneScrollOptions<T> = {},
): (el: T | null) => void {
  const { ref, sub, key, restore = true, onRestore } = options
  const pane = useContext(WebViewPane)
  const scrollKey = pane
    ? (sub ? `${pane.machine}/${pane.thread}/${pane.pane}/${sub}` : `${pane.machine}/${pane.thread}/${pane.pane}`)
    : key
  const [node, setNode] = useState<T | null>(null)
  const setRef = useCallback((el: T | null) => {
    if (ref) ref.current = el
    setNode(el)
  }, [ref])
  const onRestoreRef = useRef(onRestore)
  onRestoreRef.current = onRestore

  useLayoutEffect(() => {
    const el = node ?? ref?.current ?? null
    if (!el || !scrollKey) return

    const saved = restore ? getPaneScroll(scrollKey) : undefined
    let restoring = saved !== undefined && saved > 0
    let lastApplied = -1
    let frame = 0
    let confirmFrame = 0
    let timer: ReturnType<typeof setTimeout> | undefined
    let mutations: MutationObserver | undefined
    let resize: ResizeObserver | undefined

    const onKeyDown = () => stopRestoring()

    const stopRestoring = () => {
      if (!restoring) return
      restoring = false
      cancelAnimationFrame(frame)
      cancelAnimationFrame(confirmFrame)
      clearTimeout(timer)
      mutations?.disconnect()
      resize?.disconnect()
      window.removeEventListener('keydown', onKeyDown, true)
    }

    const apply = () => {
      if (!restoring || saved === undefined) return
      el.scrollTop = saved
      lastApplied = el.scrollTop
      onRestoreRef.current?.(el)
      if (Math.abs(el.scrollTop - saved) <= 1) {
        // Confirm once on the next frame in case CodeMirror / layout shifts on first paint.
        cancelAnimationFrame(confirmFrame)
        confirmFrame = requestAnimationFrame(() => {
          if (!restoring) return
          if (Math.abs(el.scrollTop - saved) > 1) {
            el.scrollTop = saved
            lastApplied = el.scrollTop
            onRestoreRef.current?.(el)
          }
          if (Math.abs(el.scrollTop - saved) <= 1) stopRestoring()
        })
      }
    }

    const scheduleApply = () => {
      if (!restoring) return
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(apply)
    }

    if (restoring) {
      apply()
      scheduleApply()
      if (typeof MutationObserver !== 'undefined') {
        mutations = new MutationObserver(scheduleApply)
        mutations.observe(el, { childList: true, subtree: true })
      }
      if (typeof ResizeObserver !== 'undefined') {
        resize = new ResizeObserver(scheduleApply)
        resize.observe(el)
      }
      window.addEventListener('keydown', onKeyDown, true)
      timer = setTimeout(stopRestoring, RESTORE_TIMEOUT)
    }

    const onScroll = () => {
      if (restoring) {
        if (Math.abs(el.scrollTop - lastApplied) <= 1) return
        return
      }
      setPaneScroll(scrollKey, el.scrollTop)
    }

    const onUserInput = () => stopRestoring()

    el.addEventListener('scroll', onScroll, { passive: true })
    el.addEventListener('wheel', onUserInput, { passive: true })
    el.addEventListener('pointerdown', onUserInput, { passive: true })
    el.addEventListener('touchstart', onUserInput, { passive: true })

    return () => {
      if (!restoring) setPaneScroll(scrollKey, el.scrollTop)
      stopRestoring()
      el.removeEventListener('scroll', onScroll)
      el.removeEventListener('wheel', onUserInput)
      el.removeEventListener('pointerdown', onUserInput)
      el.removeEventListener('touchstart', onUserInput)
      flushPaneScroll()
    }
  }, [node, ref, scrollKey, restore])

  return setRef
}
