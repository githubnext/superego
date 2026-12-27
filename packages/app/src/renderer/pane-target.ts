// What this window's user is pointing at beside a thread, for its next message: lines selected in an editor or a diff
// pane (the composer's target, a chip there to take off; each pane's kept, the newest that holds the target), and the
// pane last worked in. Kept in the window by thread,
// never told to the machine until a message is sent (`thread.send`'s `view`): selecting, typing and scrolling wake
// nothing. Each window keeps its own, so two windows on one thread send what each showed.
import { useSyncExternalStore } from 'react'
import { PANE_SELECTION_MAX, type Pane, type PaneSelection, type PaneView } from '@superegotools/protocol'

type Where = { machine: string; thread: string }
const keyOf = ({ machine, thread }: Where) => `${machine}/${thread}`

/**
 * A pane's selection: when it was made (`at`, the newer the larger), and whether the user took it off the composer (or
 * sent it): shown again only once it changes.
 */
type Held = { selection: PaneSelection; at: number; dismissed?: boolean }
/** Each thread's selections, one per pane: what each pane shows selected, so the target can fall back to another's. */
const selections = new Map<string, Map<string, Held>>()
const engaged = new Map<string, string>()
const listeners = new Set<() => void>()
const changed = () => { for (const listener of listeners) listener() }
let clock = 0

/** What makes a selection the same one: where it is and what it holds. */
const sameSelection = (a: PaneSelection, b: PaneSelection) =>
  a.pane === b.pane && a.path === b.path && a.side === b.side && a.lines[0] === b.lines[0] && a.lines[1] === b.lines[1] && a.text === b.text

/** A selection as kept: its text cut short past what goes with a message, and said so. */
function kept(pane: string, selection: Omit<PaneSelection, 'pane'>): PaneSelection {
  const cut = selection.cut || selection.text.length > PANE_SELECTION_MAX
  const next: PaneSelection = { ...selection, pane, text: selection.text.slice(0, PANE_SELECTION_MAX) }
  if (cut) next.cut = true
  else delete next.cut
  if (!next.stale) delete next.stale
  return next
}

/**
 * A pane says what's selected in it now (none: nothing, or no longer). Each pane's is kept; the newest is the target
 * (`composerTarget`). The same one again (scrolled, re-drawn) changes nothing: taken off, it stays off; marked stale, it
 * says so.
 */
export function reportSelection(where: Where, pane: string, selection: Omit<PaneSelection, 'pane'> | undefined) {
  const key = keyOf(where)
  const panes = selections.get(key) ?? new Map<string, Held>()
  const held = panes.get(pane)
  if (!selection) {
    if (!held) return
    panes.delete(pane)
    return changed()
  }
  const next = kept(pane, selection)
  if (held && sameSelection(held.selection, next)) {
    if (held.selection.stale === next.stale) return
    held.selection = next
    return changed()
  }
  panes.set(pane, { selection: next, at: ++clock })
  selections.set(key, panes)
  changed()
}

/**
 * A selection given back with a message (a queued one taken back to edit, or given back by a stop): the target again,
 * as it was sent, until another is selected.
 */
export function restoreTarget(where: Where, selection: PaneSelection) {
  const key = keyOf(where)
  const panes = selections.get(key) ?? new Map<string, Held>()
  panes.set(selection.pane, { selection: kept(selection.pane, selection), at: ++clock })
  selections.set(key, panes)
  changed()
}

/** The user worked in a pane (a click, a key in it): the one a message they then write is likely about. */
export function noteEngaged(where: Where, pane: string) {
  const key = keyOf(where)
  if (engaged.get(key) === pane) return
  engaged.set(key, pane)
  changed()
}

/**
 * Why a selection no longer holds, as this window sees the thread's panes now: its pane closed, or showing another
 * file; else what its pane said (the diff changed under it, the file edited under it).
 */
export function staleNow(selection: PaneSelection, panes: readonly Pane[] | undefined): string | undefined {
  const pane = panes?.find((p) => p.id === selection.pane)
  if (!pane) return 'its pane is closed'
  if (pane.kind === 'editor' && (pane.params as { path?: unknown } | undefined)?.path !== selection.path) return 'its pane shows another file now'
  return selection.stale
}

/**
 * The selection that's the target, of those not taken off: the newest that still holds, so what a pane shows selected
 * is what goes; else the newest, stale.
 */
function targetOf(where: Where, panes: readonly Pane[] | undefined): { held: Held; stale?: string } | undefined {
  const candidates = [...selections.get(keyOf(where))?.values() ?? []].filter((held) => !held.dismissed).sort((a, b) => b.at - a.at)
  const judged = candidates.map((held) => ({ held, stale: staleNow(held.selection, panes) }))
  const found = judged.find((one) => !one.stale) ?? judged[0]
  return found && { held: found.held, ...(found.stale ? { stale: found.stale } : {}) }
}

/** Take the target off the composer: it doesn't go with the next message, until it changes; another may take its place. */
export function dismissTarget(where: Where, panes: readonly Pane[] | undefined) {
  const found = targetOf(where, panes)
  if (!found) return
  found.held.dismissed = true
  changed()
}

/** Where selections stand now, to take off those a message went with once it's sent (`dismissSent`). */
export const selectionsNow = () => clock

/**
 * A message went with the target: it, and every selection made before it was sent (`upTo`, from `selectionsNow`), come
 * off the composer; one made while it was sending stays.
 */
export function dismissSent(where: Where, upTo: number) {
  let any = false
  for (const held of selections.get(keyOf(where))?.values() ?? []) {
    if (held.at > upTo || held.dismissed) continue
    held.dismissed = true
    any = true
  }
  if (any) changed()
}

/** The composer's target for a thread: the selection to go with its next message, with why it's stale if it is. */
export function composerTarget(where: Where, panes: readonly Pane[] | undefined): PaneSelection | undefined {
  const found = targetOf(where, panes)
  if (!found) return undefined
  return found.stale ? { ...found.held.selection, stale: found.stale } : found.held.selection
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
 * (`visible`, as the composer measures them), and the target unless it was taken off. Of panes still open only. Sent
 * with none open too: that it's from a window is what has the agent told of the panes (or that they're gone).
 */
export function viewToSend(where: Where, panes: readonly Pane[] | undefined, visible: readonly string[]): PaneView {
  const open = (id: string) => Boolean(panes?.some((p) => p.id === id))
  const last = engaged.get(keyOf(where))
  const selection = composerTarget(where, panes)
  const shown = visible.filter(open)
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
