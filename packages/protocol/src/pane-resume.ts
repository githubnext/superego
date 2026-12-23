// Where a thread's panes were left, to come back to on any device, and what each window shows beside a thread now.
//
// A checkpoint is a pane's place as its kind's owner says it (`usePaneResume` in the window): a semantic anchor (an
// editor's file and line, a diff's file and hunk, a thread's message), never a pixel offset. The machine keeps one per
// open pane with the thread (`pane.resume`, `pane.checkpoint`), apart from its `ThreadInfo`: writing one tells no
// window, and none moves for it. A window seeds a pane from it once, as it first shows it; a live one never takes
// another's. Writes are ordered: each window's by its own `seq`, and one made before the window reconnected says the
// version it knew (`base`), so a stale window can't overwrite newer work; and only for a pane still open, so none
// brings back one closed.
//
// A window's view (`client.view`): what it draws beside the thread it shows, what's on screen, whether it has the
// user's focus. Told as it settles (a thread shown, a pane opened or closed, the window focused or hidden), never as the
// user types or scrolls; gone with its connection. What asks a window to act in a pane (pane-acts.ts) asks the one the
// user is in first.
import type { Json } from './settings.ts'

/** (API ^5.95) What a pane kind comes back to (`PaneKindAbout.resume`), in words, and the params a checkpoint replaces. */
export type PaneResumeAbout = {
  about: string
  /**
   * Params that say where an open one is rather than what it shows (an editor's `line`): where it was opened at. A
   * checkpoint taken after them takes their place, and they're dropped from its params.
   */
  replaces?: string[]
}

/** A pane's checkpoint as kept: its owner's anchor (`{ v, … }`), its version (counting up), when (ms). */
export type PaneCheckpoint = { anchor: Json; version: number; at: number }

/** The most an anchor may be, as JSON: a place, never content. */
export const PANE_ANCHOR_MAX = 2_000

/**
 * A checkpoint written (`pane.checkpoint`): `view`, the window's own id for itself (each page load a new one); `seq`, its
 * writes counted, newest highest; `base`, the version it knew, when it was made before the window last reconnected (a
 * reload, a sleep): refused if another was written since.
 */
export type PaneCheckpointWrite = {
  thread: string; pane: string; anchor: Json; view: string; seq: number; base?: number
  /**
   * The pane's params as the window showed it when the place was made: refused (`closed`) where the pane shows something
   * else now (another file, another base), but for the params its kind's checkpoint replaces (`resume.replaces`). None
   * (an older window): not checked.
   */
  shows?: Json
}

/**
 * What became of a write: kept (`version`), or not and why: `closed` (no such pane open: none is brought back), `newer`
 * (another was written since `base`: `current` is it, for the window to take as its base, not to move to), `older` (the
 * window wrote a later one already).
 */
export type PaneCheckpointResult =
  | { taken: true; version: number }
  | { taken: false; why: 'closed' | 'older' }
  | { taken: false; why: 'newer'; current: PaneCheckpoint }

/**
 * What a window shows beside a thread on one machine (`client.view`): the thread (none: no thread of this machine's),
 * the panes it draws there (`drawn`, those behind others too), those on screen (`visible`), and whether the window has
 * the user's focus and is shown (`focused`). `window`: its own id (each page load its own), for the windows sharing one
 * connection (the desktop app's): each says its own view, and is asked by it (`PaneActRequest.window`). None: the
 * connection's one window.
 */
export type WindowView = { window?: string; thread?: string; drawn?: string[]; visible?: string[]; focused?: boolean }
