// The window's web views, kept by the pane they belong to (its machine, thread and id), not by the component that shows
// them. A pane's page outlives its being drawn: leaving its thread (or Settings, or anything else that takes the pane
// off the window for a while) hides it, with its page, its scroll, its script's state and its connections as they were;
// drawn again, it's shown as it was. Only the KEPT_WEB_VIEWS most recently shown are kept; the rest are closed, and
// open again on the address they were last at. One whose pane is minimized (minimized-panes.ts) is kept beyond those.
// A view goes as its pane closes or its thread is archived (`prune`).
//
// The page itself is the app's, one for each pane (main/web-views.ts): in one window at a time, or in none while the
// agent uses it where nobody sees it. This window's view of a pane another window has shows a still of it and Show
// here (`elsewhere`), and takes the page once that window stops drawing it; the agent's page in no window comes to the
// first window to show its pane.
import { useSyncExternalStore } from 'react'
import type { PageSite } from '@superegotools/protocol'
import type { BridgeWebView, Driving, WebViewEvent, WebViewPane, WebViewPartition, WebViewState } from '../shared/bridge.ts'
import { isMinimized } from './minimized-panes.ts'

/** How many views a window keeps, the ones shown now among them. */
export const KEPT_WEB_VIEWS = 8
/** How many evicted views' last URLs are remembered so reopening them returns where they were. */
export const MAX_CLOSED_WEB_VIEWS = 100

/** Whose a view is: a pane of a thread on a machine. */
export type PaneRef = WebViewPane

/** A page to show, as its pane asks for it now. */
export type WebViewAsk = {
  /** Where the pane points it. Changed, it goes there; the same, it stays where the user took it. */
  src: string
  partition: WebViewPartition
  /** A change to this (a file's version) reloads the page; none yet says nothing. */
  revision?: string | undefined
}

/** A view as a pane holds it while it's drawn: let go of it (`release`) as the pane goes. */
export type HeldWebView = { view: BridgeWebView; ask(ask: WebViewAsk): void; release(): void }

type Kept = PaneRef & {
  key: string
  view: BridgeWebView
  partition: WebViewPartition
  src: string
  revision?: string | undefined
  /** Its last state, told again to the next pane that shows it (its address, history, error). */
  state?: Extract<WebViewEvent, { type: 'state' }>
  /** Who's using it as the agent drives it, told again likewise. */
  driving?: Extract<WebViewEvent, { type: 'driving' }>
  /** Whether the agent may use it where it is, told again likewise. */
  access?: Extract<WebViewEvent, { type: 'access' }>
  /** Whether another window has the page now, told again likewise. */
  elsewhere?: Extract<WebViewEvent, { type: 'elsewhere' }>
  /** The last window it opened while no pane drew it, for the next that does. */
  openWindow?: Extract<WebViewEvent, { type: 'openWindow' }> | undefined
  listener?: ((event: WebViewEvent) => void) | undefined
  /** What `useKeptPage` tells of it: made anew as it changes. */
  page: KeptPage
  /** Drawn by a pane now. */
  shown: boolean
  /** When it was last shown, in the order shown. */
  shownAt: number
}

/** Of the views kept, those to close (by key): the least recently shown beyond `cap`, never one shown now. */
export function overCap(views: readonly { key: string; shown: boolean; shownAt: number }[], cap = KEPT_WEB_VIEWS): string[] {
  const over = views.length - cap
  if (over <= 0) return []
  return views.filter((v) => !v.shown).sort((a, b) => a.shownAt - b.shownAt).slice(0, over).map((v) => v.key)
}

const keyOf = ({ machine, thread, pane }: PaneRef) => JSON.stringify([machine, thread, pane])

/** A pane's page as this window keeps it, drawn or not. */
export type KeptPage = {
  /** Where it is, and what it asks for (`ask`, `open`, `dialog`); none before it's said. */
  state?: WebViewState | undefined
  /** Who's using it as the agent drives it (null: nobody); none before it's said. */
  driving?: Driving | null | undefined
  /** The site it's on, and whether the agent may use it there; none before it's said. */
  access?: PageSite | undefined
  /** Whether another window has it now. */
  elsewhere: boolean
  /** The user takes it from the agent, or hands it back. */
  drive(op: 'take' | 'handBack'): void
}

const kept = new Map<string, Kept>()
const watchers = new Set<() => void>()
const changed = () => { for (const watcher of watchers) watcher() }
const pageOf = ({ view, state, driving, access, elsewhere }: Pick<Kept, 'view' | 'state' | 'driving' | 'access' | 'elsewhere'>): KeptPage =>
  ({ state: state?.state, driving: driving?.driving, access: access?.access, elsewhere: elsewhere?.elsewhere ?? false, drive: (op) => view.drive(op) })
const watch = (watcher: () => void) => { watchers.add(watcher); return () => { watchers.delete(watcher) } }

/**
 * The page this window keeps for `pane`, as it changes, whether or not its pane is drawn (a card of one minimized); none
 * while it keeps none (its pane not drawn yet, its page not found yet, a browser's window).
 */
export function useKeptPage(pane: PaneRef): KeptPage | undefined {
  return useSyncExternalStore(watch, () => kept.get(keyOf(pane))?.page)
}

/** The views closed for room, by key: where each was (`url`), for as long as its pane points where it did (`src`). */
const closed = new Map<string, PaneRef & { src: string; url: string }>()
let clock = 0

/**
 * The view for `pane` (none: one of its own, closed as it's let go), showing `ask`: the pane's kept one, as it was, if
 * there is one; else a new one, at the address it was last at if it was closed for room. `listener` hears what it does,
 * starting with its last state.
 */
export function holdWebView(pane: PaneRef | undefined, ask: WebViewAsk, listener: (event: WebViewEvent) => void): HeldWebView {
  // Only a pane's kept view is its page, which the agent can drive (main/pages.ts): a second drawing's is a copy.
  // Whose page it is (its machine's session), a copy too.
  const open = (url: string, page?: PaneRef) => window.superego.webView!({ url, partition: ask.partition, ...(page ? { pane: page } : {}), ...(pane ? { machine: pane.machine } : {}) })
  const key = pane && keyOf(pane)
  const found = key === undefined ? undefined : kept.get(key)
  // Drawn twice at once (two windows' worth in one, or a pane's two pages): the second goes without.
  if (!pane || key === undefined || found?.shown) {
    const view = open(ask.src)
    view.onEvent(listener)
    return { view, ask: (next) => { if (next.src !== ask.src) view.load(next.src); ask = next }, release: () => view.close() }
  }
  let entry = found
  if (entry && entry.partition !== ask.partition) {
    entry.view.close()
    kept.delete(key)
    entry = undefined
  }
  if (!entry) {
    const was = closed.get(key)
    closed.delete(key)
    const view = open(was?.src === ask.src ? was.url : ask.src, { machine: pane.machine, thread: pane.thread, pane: pane.pane })
    const made: Kept = { ...pane, key, view, page: pageOf({ view }), partition: ask.partition, src: ask.src, revision: ask.revision, shown: true, shownAt: 0 }
    made.view.onEvent((event) => {
      if (event.type === 'state') made.state = event
      if (event.type === 'driving') made.driving = event
      if (event.type === 'access') made.access = event
      if (event.type === 'elsewhere') made.elsewhere = event
      if (event.type === 'openWindow' && !made.listener) made.openWindow = event
      if (event.type === 'state' || event.type === 'driving' || event.type === 'access' || event.type === 'elsewhere') {
        made.page = pageOf(made)
        changed()
      }
      made.listener?.(event)
    })
    kept.set(key, made)
    changed()
    entry = made
  }
  const held = entry
  held.shown = true
  held.shownAt = ++clock
  held.listener = listener
  if (held.state) listener(held.state)
  if (held.driving) listener(held.driving)
  if (held.access) listener(held.access)
  if (held.elsewhere) listener(held.elsewhere)
  if (held.openWindow) listener(held.openWindow)
  held.openWindow = undefined
  const request = (next: WebViewAsk) => {
    if (next.src !== held.src) {
      held.src = next.src
      held.view.load(next.src)
    } else if (next.revision !== undefined && held.revision !== undefined && next.revision !== held.revision) held.view.reload()
    if (next.revision !== undefined) held.revision = next.revision
  }
  request(ask)
  trim()
  return {
    view: held.view,
    ask: request,
    release() {
      held.shown = false
      held.shownAt = ++clock
      held.listener = undefined
      // Out of sight, and without the keyboard (the window has it back, if the page had it).
      held.view.focus(false)
      held.view.place(null, false)
      trim()
    },
  }
}

/** Close the views beyond the cap, keeping where each was: none of a pane minimized, which is out of sight for a while on purpose. */
function trim() {
  for (const key of overCap([...kept.values()].filter((entry) => !isMinimized(entry)))) {
    const entry = kept.get(key)!
    kept.delete(key)
    changed()
    entry.view.close()
    const url = entry.state?.state.url
    if (url && !entry.state?.state.error) {
      closed.delete(key)
      closed.set(key, { machine: entry.machine, thread: entry.thread, pane: entry.pane, src: entry.src, url })
      while (closed.size > MAX_CLOSED_WEB_VIEWS) {
        const oldest = closed.keys().next().value
        if (oldest === undefined) break
        closed.delete(oldest)
      }
    }
  }
}

/**
 * Close the views of panes that are gone (closed, their thread archived): `open` says whether a pane still is, or
 * (undefined) that it isn't known yet (its machine's threads aren't).
 */
export function pruneWebViews(open: (pane: PaneRef) => boolean | undefined) {
  for (const [key, entry] of kept) {
    if (entry.shown || open(entry) !== false) continue
    kept.delete(key)
    changed()
    entry.view.close()
  }
  for (const [key, entry] of closed) if (open(entry) === false) closed.delete(key)
}

/** Close every view kept: the window's page is going (a test's window unmounting; the main process closes them as a real one reloads). */
export function closeWebViews() {
  for (const entry of kept.values()) entry.view.close()
  kept.clear()
  closed.clear()
  changed()
}
