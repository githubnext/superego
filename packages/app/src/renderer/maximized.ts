// A column maximized, the thread's or a pane's: grown over the thread's other columns, the sidebar left as it is (see
// panes.tsx). It's remembered per thread, in this window (kept across reloads, never synced): a thread you keep
// maximized (a Mail thread's pane) is so again when you come back to it. It ends at the first sign it's no longer
// wanted there: Esc, Restore, the pane closing, another opening, another column of it focused. A narrow window doesn't
// show it (each column is the screen's already), but doesn't forget it either.
import { createStore } from './local-state.ts'

/** The thread's own column, by the key panes.tsx keeps it under (a pane's is its id). */
export const THREAD_COLUMN = 'thread'

export type Maximized = {
  /** The column: `THREAD_COLUMN`, or a pane's id. */
  column: string
  /** The thread's panes as it was maximized: one opened since ends it. */
  panes: string[]
}

/** What's maximized in each thread, by its key (`<machine>/<thread>`), the last maximized last. */
export type MaximizedThreads = Readonly<Record<string, Maximized>>

/** How many threads' it remembers: the longest since maximized are forgotten first. */
const KEPT = 100

export const maximizedStore = createStore<MaximizedThreads>('pane.maximized.threads', {}, { persist: true })

/**
 * The column maximized in `thread` (by key), its panes `panes` now: none once that pane closed or another opened since.
 */
export function maximizedColumn(all: MaximizedThreads, thread: string, panes: string[]): string | undefined {
  const maximized = all[thread]
  if (!maximized || !isColumn(maximized.column, panes)) return undefined
  return panes.every((id) => maximized.panes.includes(id)) ? maximized.column : undefined
}

/** `all` with `thread` restored (nothing maximized there). */
export function restored(all: MaximizedThreads, thread: string): MaximizedThreads {
  if (!(thread in all)) return all
  const { [thread]: _gone, ...rest } = all
  return rest
}

/**
 * Maximize `column` of `thread`, or restore it if it is already. None given: restore whichever is maximized there, else
 * maximize `focused`. A thread without panes has nothing to be maximized over. Other threads' stay as they are.
 */
export function toggleMaximized(all: MaximizedThreads, thread: string, panes: string[], column: string | undefined, focused: string): MaximizedThreads {
  const now = maximizedColumn(all, thread, panes)
  const target = column ?? (now ? undefined : focused)
  const rest = restored(all, thread)
  if (!target || target === now || !panes.length || !isColumn(target, panes)) return rest
  const kept = Object.entries(rest).slice(-(KEPT - 1))
  return { ...Object.fromEntries(kept), [thread]: { column: target, panes } }
}

const isColumn = (column: string, panes: string[]) => column === THREAD_COLUMN || panes.includes(column)

/**
 * Whether a key press restores the layout: a bare Esc that nothing else took (an editor's search, a terminal, a menu),
 * pressed in the thread's area (not in a dialog over it).
 */
export function restoresOn(event: Pick<KeyboardEvent, 'key' | 'defaultPrevented' | 'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey'>, inMain: boolean): boolean {
  return event.key === 'Escape' && !event.defaultPrevented && inMain && !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey
}
