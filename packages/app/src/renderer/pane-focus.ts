// The column this window has in focus beside each thread: its own, not the thread's. The thread keeps one too
// (`ThreadInfo.pane`, `pane.focus`): where the user last was, on any device, which a window takes once, as it first
// shows the thread. From then on only what's asked in this window moves it (a click, a key, a swipe, its palette:
// whatever dispatches `pane.focus` from here, `quiet`), and a pane brought forward on purpose (`pane.focus` from a
// command or an extension: `ThreadInfo.paneAsked`); another window's own doesn't, so a desktop in use doesn't scroll as
// a phone swipes. Kept for as long as the window lives: reloaded, it's a new view, and takes the thread's again.
import { useSyncExternalStore } from 'react'
import { THREAD_COLUMN } from './maximized.ts'
import type { ThreadInfo } from '@superegotools/protocol'

type Where = { machine: string; thread: string }
const keyOf = ({ machine, thread }: Where) => `${machine}/${thread}`

/**
 * Each thread's column focused here, by `machine/thread`: a pane's id, or null for the thread's own; and its panes, in
 * order, as last seen, to tell which is left of one that closes.
 */
const focused = new Map<string, { pane: string | null; order: string[]; asked?: number }>()
const listeners = new Set<() => void>()
let version = 0
const changed = () => { version++; for (const listener of listeners) listener() }

/** Focus asked for in this window (`pane.focus` dispatched from here): this window's, whatever the thread hears. */
export function noteLocalFocus(where: Where, pane: string | undefined) {
  const key = keyOf(where)
  const next = pane ?? null
  const was = focused.get(key)
  if (was && was.pane === next) return
  focused.set(key, { pane: next, order: was?.order ?? [] })
  changed()
}

/**
 * The column focused in this window beside `thread`: a pane (its id) still open, else none (the thread's). Shown here
 * for the first time, the thread's (where the user last was). The one focused closed, the focus is on the pane before
 * it, or the thread (as the machine moves the thread's).
 */
export function localFocus(machine: string, thread: Pick<ThreadInfo, 'id' | 'pane' | 'panes' | 'paneAsked'>, columns?: string[]): string | undefined {
  const key = keyOf({ machine, thread: thread.id })
  const open = [THREAD_COLUMN, ...(thread.panes ?? []).map((p) => p.id)]
  let now = focused.get(key)
  if (!now) focused.set(key, now = { pane: thread.pane ?? null, order: open, asked: thread.paneAsked })
  // Brought forward on purpose since (a command's, an extension's): followed here too.
  if (thread.paneAsked !== now.asked) { now.asked = thread.paneAsked; now.pane = thread.pane ?? null }
  if (now.pane && !open.includes(now.pane)) {
    const before = now.order.slice(0, Math.max(0, now.order.indexOf(now.pane))).reverse().find((id) => open.includes(id))
    now.pane = before === THREAD_COLUMN ? null : before ?? null
  }
  // Only the row knows where Thread sits. A read by the composer or an action
  // must not overwrite that order before a close.
  if (columns) now.order = columns
  else if (open.length !== now.order.length || !now.order.includes(THREAD_COLUMN)) now.order = open
  return now.pane ?? undefined
}

const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener) } }

/** `localFocus`, as it changes. */
export function useLocalFocus(machine: string, thread: Pick<ThreadInfo, 'id' | 'pane' | 'panes' | 'paneAsked'>, columns: string[]): string | undefined {
  useSyncExternalStore(subscribe, () => version)
  return localFocus(machine, thread, columns)
}

/** Forget every thread's (tests). */
export function resetLocalFocus() { focused.clear(); changed() }
