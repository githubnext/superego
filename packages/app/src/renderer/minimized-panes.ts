// Panes minimized in this window: out of their thread's row, still open, a web page in one kept as it was
// (kept-web-views.ts) and usable by the agent meanwhile. What stands for one (a card over the composer) is its
// extension's to draw. Only the user brings one back: going to it here (`noteLocalFocus`), or bringing it forward on
// purpose from elsewhere (a command's `pane.focus`: `ThreadInfo.paneAsked`); never the agent using it. This window's
// alone, for as long as it lives: reloaded, its pages are loaded afresh, and its panes are all in the row.
import type { ThreadInfo } from '@superegotools/protocol'
import type { WebViewPane } from '../shared/bridge.ts'
import { createStore } from './local-state.ts'

/** `asked`: the thread's `paneAsked` as last seen since it was minimized. */
type Minimized = WebViewPane & { asked: number | undefined }
type Threads = Readonly<Record<string, readonly ThreadInfo[] | undefined>>

const store = createStore<readonly Minimized[]>('panes.minimized', [])
let lists: Threads = {}
const threadOf = ({ machine, thread }: WebViewPane) => lists[machine]?.find((t) => t.id === thread)
const is = (a: WebViewPane) => (b: WebViewPane) => a.pane === b.pane && a.thread === b.thread && a.machine === b.machine

export const isMinimized = (pane: WebViewPane) => store.get().some(is(pane))

/** Take a pane out of the row (`minimizePane`, which moves the focus too), or put it back. */
export function setMinimized(pane: WebViewPane, on: boolean) {
  if (isMinimized(pane) === on) return
  store.set((all) => on ? [...all, { machine: pane.machine, thread: pane.thread, pane: pane.pane, asked: threadOf(pane)?.paneAsked }] : all.filter((m) => !is(pane)(m)))
}

/** The panes of a thread minimized here, by id, the first minimized first. */
export function useMinimizedPanes(machine: string, thread: string): string[] {
  return store.use().filter((m) => m.machine === machine && m.thread === thread).map((m) => m.pane)
}

/** The threads as each machine lists them now: a pane closed is forgotten (`open`, as `pruneWebViews`), one asked for since is back in the row. */
export function settleMinimized(threads: Threads, open: (pane: WebViewPane) => boolean | undefined) {
  lists = threads
  for (const held of store.get()) {
    const thread = threadOf(held)
    const asked = thread && thread.paneAsked !== held.asked
    if (open(held) === false || (asked && thread.pane === held.pane)) setMinimized(held, false)
    // Another pane was: answered, or a window's own focus here later would pass for it.
    else if (asked) held.asked = thread.paneAsked
  }
}

/** Forget them all (tests). */
export function resetMinimized() { store.set([]); lists = {} }
