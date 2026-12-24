// Where state lives, from the narrowest:
// - Ephemeral: a component's state (useState), or a `createStore` without `persist`: gone on reload. A menu open, a
//   dialog's fields, a failure said until dismissed.
// - This window's: `useLocalState` / `createStore({ persist })`, kept under the window's id. How this window was left:
//   the thread it shows, its sidebar, a column maximized (maximized.ts), a scroll position, a canvas's zoom.
// - This device's windows': the same with `shared`. What any window here should agree on: a draft not yet sent, a notice
//   dismissed, what each machine was last heard to have.
// - The thread's: kept with it by its daemon (as `ThreadInfo.paneLayout`, by `pane.setLayout`), so it's the same on
//   every device and window that opens it. Only what is part of the thread, not of how one screen looks at it.
// A key naming a thread names its machine too (`<machine>.<thread>`): thread ids are only unique on their machine.
//
// The window's own state, kept across reloads: which thread is selected, a draft not yet sent, how a view was left.
// It lives in the window's storage (the app's, or the browser's for the web app), never on a machine, and is only
// read when a component first shows it. A value back at its initial one is forgotten, so drafts don't pile up.
//
// The desktop app's windows share one storage, so each keeps its own state under its id (the main process passes it in
// the window's address, which a reload keeps): which thread it shows, its sidebar, shown or hidden. State
// every window agrees on (a draft, a notice dismissed) is `shared`. The web app has one window: its state is all one.
import { useCallback, useRef, useState, useSyncExternalStore } from 'react'
import { RENAMED_EXTENSIONS } from '@superegotools/protocol'

const PREFIX = 'superego.'

const address = typeof location === 'undefined' ? undefined : new URLSearchParams(location.search)
/** This window's id, in the desktop app. */
const windowId = address?.get('window') || undefined
/** Where this window's own state is kept. */
const OWN = windowId ? `${PREFIX}window.${windowId}.` : PREFIX
/**
 * Whether this is the app's first window: the one opened while no other was (as the app launches, the first one it
 * reopens). Something to show once (onboarding) shows there. The web app's one window is.
 */
export const firstWindow = !windowId || address?.get('first') === '1'

const storageKey = (key: string, shared: boolean) => (shared ? PREFIX : OWN) + key

// A new window starts as a copy of the one it was opened from (`windowState`): taken once, and out of the address so
// a reload doesn't take it again.
if (windowId && address?.has('seed')) {
  try {
    for (const [key, value] of Object.entries(JSON.parse(address.get('seed')!) as Record<string, string>)) localStorage.setItem(OWN + key, value)
  } catch { /* it starts afresh */ }
  address.delete('seed')
  history.replaceState(history.state, '', `${location.pathname}?${address}${location.hash}`)
}

/**
 * State no longer kept, dropped from every window's as one loads: `pane.widths`, the columns' shares of the row that
 * 0.1.10 kept per window (their widths are factors of the window's width now, see panes.tsx); the thread selected, the
 * space open and the sidebar shown, each on its own (kept as `sections` after); the rail's sections, its spaces docked,
 * titled and their threads shown (one sidebar now: what the window shows is `shown`, taken from `sections` once); the
 * Threads list's folds and each project's last thread (the sidebar keeps its own, sidebar/state.ts); whether the
 * sidebar was open (it's `sidebar` now: open, collapsed or hidden).
 */
const RETIRED = ['pane.widths', 'selection', 'selection.listed', 'space.open', 'sidebar.view', 'sections', 'space.docked', 'space.agent', 'space.titles', 'sidebar.folded', 'projects.last', 'sidebar.open']
/**
 * State kept under another key now, moved once as a window loads (unless the new key has some already): the Projects
 * sidebar's, kept as an extension's (`projects-sidebar.*`), is the core sidebar's (sidebar/state.ts).
 */
const MOVED: Record<string, string> = {
  'projects-sidebar.sort': 'sidebar.sort', 'projects-sidebar.recent': 'sidebar.recent',
  'projects-sidebar.folded': 'sidebar.folds', 'projects-sidebar.focus': 'sidebar.focus',
}
/**
 * Where `own` is kept now: `MOVED`'s, or a renamed extension's stores (`<old>.<key>`, `superego.store`) under its new
 * name (`ego.machine` → `superego-agent.machine`), as its daemon moves what a machine kept.
 */
export function movedKey(own: string): string | undefined {
  if (MOVED[own]) return MOVED[own]
  for (const [old, now] of Object.entries(RENAMED_EXTENSIONS)) if (own.startsWith(`${old}.`)) return `${now}.${own.slice(old.length + 1)}`
  return undefined
}
if (typeof localStorage !== 'undefined') {
  const retired: string[] = []
  const moved: [string, string][] = []
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i)
    if (!key?.startsWith(PREFIX)) continue
    const own = key.startsWith(`${PREFIX}window.`) ? key.slice(`${PREFIX}window.`.length).split('.').slice(1).join('.') : key.slice(PREFIX.length)
    if (own === 'sections') shownFromSections(key)
    if (RETIRED.includes(own)) retired.push(key)
    const to = movedKey(own)
    if (to) moved.push([key, `${key.slice(0, -own.length)}${to}`])
  }
  for (const key of retired) localStorage.removeItem(key)
  for (const [from, to] of moved) {
    if (localStorage.getItem(to) === null) localStorage.setItem(to, localStorage.getItem(from)!)
    localStorage.removeItem(from)
  }
}

/**
 * A window's thread or draft shown as its rail's sections kept it (`sections`, under `key`): kept as what it shows
 * (`shown`), if it doesn't say already. A space shown is dropped: spaces are gone.
 */
function shownFromSections(key: string) {
  const shownKey = `${key.slice(0, -'sections'.length)}shown`
  try {
    if (localStorage.getItem(shownKey) !== null) return
    const sections = JSON.parse(localStorage.getItem(key) ?? 'null') as { at?: string; held?: Record<string, unknown> } | null
    const held = sections?.held?.[sections.at ?? Object.keys(sections.held ?? {})[0] ?? ''] as Record<string, unknown> | undefined
    if (held && ('thread' in held || 'draft' in held)) localStorage.setItem(shownKey, JSON.stringify(held))
  } catch (error) {
    // A window's state that doesn't read is left: it opens on nothing, as a new one does.
    console.warn('The window shown before the one sidebar didn\'t read', error)
  }
}

/** This window's own state, for a new window to start as a copy of it. */
export function windowState(): Record<string, string> {
  const state: Record<string, string> = {}
  if (!windowId) return state
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i)
    if (key?.startsWith(OWN)) state[key.slice(OWN.length)] = localStorage.getItem(key)!
  }
  return state
}

/** Drop the state of windows gone for good: every window but `known` (the app's, open or put away to reopen). */
export function forgetWindows(known: string[]) {
  const kept = new Set([windowId, ...known])
  const gone: string[] = []
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i)
    const id = key?.startsWith(`${PREFIX}window.`) ? key.slice(`${PREFIX}window.`.length).split('.')[0] : undefined
    if (id !== undefined && !kept.has(id)) gone.push(key!)
  }
  for (const key of gone) localStorage.removeItem(key)
}

function read<T>(key: string, initial: T): T {
  try {
    const raw = localStorage.getItem(key)
    return raw === null ? initial : JSON.parse(raw) as T
  } catch { return initial }
}

function write<T>(key: string, value: T, initial: T) {
  try {
    if (value === undefined || JSON.stringify(value) === JSON.stringify(initial)) localStorage.removeItem(key)
    else localStorage.setItem(key, JSON.stringify(value))
    return true
  } catch {
    // Storage full or unavailable: it just won't survive a reload; nor will what was there before, which it's not any more.
    try { localStorage.removeItem(key) } catch { /* unavailable */ }
    return false
  }
}

/** An entry of its own for every window (records.ts): whether the storage has it. One it can't take leaves what was there. */
export function keepLocal(key: string, value: unknown): boolean {
  try { localStorage.setItem(PREFIX + key, JSON.stringify(value)); return true } catch { return false /* Full, or unavailable: the caller's to say. */ }
}
export function dropLocal(key: string) { try { localStorage.removeItem(PREFIX + key) } catch { /* unavailable: there's none */ } }
/** Every entry whose key starts with `prefix`. */
export function localEntries<T>(prefix: string): T[] {
  const found: T[] = []
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i)
      const value = key?.startsWith(PREFIX + prefix) ? read<T | null>(key, null) : null
      if (value !== null) found.push(value)
    }
  } catch { /* unavailable: there are none */ }
  return found
}

/** Kept for this window alone (the default), or `shared` by every window of the app. */
export type LocalStateOptions = { shared?: boolean }

/** What `useLocalState(key, initial)` has now, outside a component: as stored, another window's write included. */
export const readLocalState = <T,>(key: string, initial: T, { shared = false }: LocalStateOptions = {}) => read(storageKey(key, shared), initial)

/** Set what `useLocalState(key, initial)` starts with next time a component shows it: whether the storage has it. */
export const setLocalState = <T,>(key: string, value: T, initial: T, { shared = false }: LocalStateOptions = {}) => write(storageKey(key, shared), value, initial)

/**
 * Like useState, kept in this window under `key` (which may change: a draft per thread, say), or for every window of
 * the app (`shared`). JSON values only.
 */
export function useLocalState<T>(key: string, initial: T, { shared = false }: LocalStateOptions = {}): [T, (next: T | ((previous: T) => T)) => void] {
  const stored = storageKey(key, shared)
  const [state, setState] = useState(() => ({ key: stored, value: read(stored, initial) }))
  let current = state
  if (state.key !== stored) {
    current = { key: stored, value: read(stored, initial) }
    setState(current)
  }
  // The latest value set, to work the next from: kept as it's set, not in a state updater, which React drops (and so
  // the write with it) when the component goes in the same batch (a dialog's draft emptied as it closes).
  const latest = useRef(current)
  latest.current = current
  const set = useCallback((next: T | ((previous: T) => T)) => {
    const previous = latest.current.key === stored ? latest.current.value : read(stored, initial)
    const value = typeof next === 'function' ? (next as (previous: T) => T)(previous) : next
    write(stored, value, initial)
    latest.current = { key: stored, value }
    setState(latest.current)
  }, [stored])
  return [current.value, set]
}

/**
 * State an extension keeps in the window, outside any one component: what its actions change and its components show
 * (a dialog open, a tree shown). `persist` keeps it across reloads, for this window or `shared` by all, like
 * `useLocalState`.
 */
export type Store<T> = {
  get(): T
  set(next: T | ((previous: T) => T)): void
  subscribe(listener: () => void): () => void
  /** In a component: the value, redrawn when it changes. */
  use(): T
}

export function createStore<T>(key: string, initial: T, { persist = false, shared = false }: { persist?: boolean } & LocalStateOptions = {}): Store<T> {
  const stored = storageKey(key, shared)
  let value = persist ? read(stored, initial) : initial
  const listeners = new Set<() => void>()
  const store: Store<T> = {
    get: () => value,
    set(next) {
      value = typeof next === 'function' ? (next as (previous: T) => T)(value) : next
      if (persist) write(stored, value, initial)
      for (const listener of listeners) listener()
    },
    subscribe(listener) { listeners.add(listener); return () => { listeners.delete(listener) } },
    use: () => useSyncExternalStore(store.subscribe, store.get),
  }
  return store
}
