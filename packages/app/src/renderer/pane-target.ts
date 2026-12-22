// What this window's user is pointing at beside a thread, for its next message: lines selected in an editor or a diff
// pane (the composer's target, a chip there to take off), and the pane last worked in. Kept in the window by thread,
// never told to the machine until a message is sent (`thread.send`'s `view`): selecting, typing and scrolling wake
// nothing. Each window keeps its own, so two windows on one thread send what each showed.
import { useSyncExternalStore } from 'react'
import { PANE_SELECTION_MAX, type Pane, type PaneSelection, type PaneView } from '@superegotools/protocol'

type Where = { machine: string; thread: string }
const keyOf = ({ machine, thread }: Where) => `${machine}/${thread}`

/** A selection, and whether the user took it off the composer (or sent it): shown again only once it changes. */
type Held = { selection: PaneSelection; dismissed?: boolean }
const selections = new Map<string, Held>()
const engaged = new Map<string, string>()
const listeners = new Set<() => void>()
const changed = () => { for (const listener of listeners) listener() }

/** What makes a selection the same one: where it is and what it holds. */
const sameSelection = (a: PaneSelection, b: PaneSelection) =>
  a.pane === b.pane && a.path === b.path && a.side === b.side && a.lines[0] === b.lines[0] && a.lines[1] === b.lines[1] && a.text === b.text

/**
 * A pane says what's selected in it now (none: nothing, or no longer). The newest selection in any of the thread's panes
 * is the target; one cleared in another pane leaves it be. The same one again (scrolled, re-drawn) changes nothing:
 * taken off, it stays off; marked stale, it says so.
 */
export function reportSelection(where: Where, pane: string, selection: Omit<PaneSelection, 'pane'> | undefined) {
  const key = keyOf(where)
  const held = selections.get(key)
  if (!selection) {
    if (held?.selection.pane !== pane) return
    selections.delete(key)
    return changed()
  }
  const next: PaneSelection = { ...selection, pane, text: selection.text.slice(0, PANE_SELECTION_MAX) }
  if (!next.stale) delete next.stale
  if (held && sameSelection(held.selection, next)) {
    if (held.selection.stale === next.stale) return
    selections.set(key, { ...held, selection: next })
    return changed()
  }
  selections.set(key, { selection: next })
  changed()
}

/** The user worked in a pane (a click, a key in it): the one a message they then write is likely about. */
export function noteEngaged(where: Where, pane: string) {
  const key = keyOf(where)
  if (engaged.get(key) === pane) return
  engaged.set(key, pane)
  changed()
}

/** Take the target off the composer: it doesn't go with the next message, until the selection changes. */
export function dismissTarget(where: Where) {
  const held = selections.get(keyOf(where))
  if (!held || held.dismissed) return
  held.dismissed = true
  changed()
}

/**
 * Why a selection no longer holds, as this window sees the thread's panes now: its pane closed, or showing another
 * file; else what its pane said (the diff changed under it).
 */
export function staleNow(selection: PaneSelection, panes: readonly Pane[] | undefined): string | undefined {
  const pane = panes?.find((p) => p.id === selection.pane)
  if (!pane) return 'its pane is closed'
  if (pane.kind === 'editor' && (pane.params as { path?: unknown } | undefined)?.path !== selection.path) return 'its pane shows another file now'
  return selection.stale
}

/** The composer's target for a thread: the selection to go with its next message, with why it's stale if it is. */
export function composerTarget(where: Where, panes: readonly Pane[] | undefined): PaneSelection | undefined {
  const held = selections.get(keyOf(where))
  if (!held || held.dismissed) return undefined
  const stale = staleNow(held.selection, panes)
  return stale ? { ...held.selection, stale } : held.selection
}

const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}
/** A number that moves whenever a target or the pane last worked in changes: to draw again by. */
let version = 0
listeners.add(() => { version++ })

/** The composer's target for a thread, as it changes. */
export function useComposerTarget(where: Where, panes: readonly Pane[] | undefined): PaneSelection | undefined {
  useSyncExternalStore(subscribe, () => version)
  return composerTarget(where, panes)
}

/**
 * What this window shows beside the thread, for a message sent from it now: the pane last worked in, those on screen
 * (`visible`, as the composer measures them), and the target unless it was taken off. Of panes still open only.
 */
export function viewToSend(where: Where, panes: readonly Pane[] | undefined, visible: readonly string[]): PaneView | undefined {
  const open = (id: string) => Boolean(panes?.some((p) => p.id === id))
  const last = engaged.get(keyOf(where))
  const selection = composerTarget(where, panes)
  const shown = visible.filter(open)
  if (!panes?.length && !selection) return undefined
  return { ...(last && open(last) ? { last } : {}), visible: shown, ...(selection ? { selection } : {}) }
}

/** A selection's place in a few characters: `a.ts:88–90` (a diff's old lines: `a.ts:−88–90`). */
export function selectionLabel(selection: Pick<PaneSelection, 'path' | 'lines' | 'side'>): string {
  const name = selection.path.split('/').at(-1) || selection.path
  const [from, to] = selection.lines
  return `${name}:${selection.side === 'old' ? '−' : ''}${from === to ? from : `${from}–${to}`}`
}

/** Forget what's kept (tests). */
export function resetPaneTargets() {
  selections.clear()
  engaged.clear()
  changed()
}
