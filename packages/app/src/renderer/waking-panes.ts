// Panes picked while their thread's machine is at rest: picking one wakes it, as writing there does. Until it's up each
// is held here, in this window alone, drawn where it will be ("Waking…"; or why it couldn't be, to try again or close);
// then it's opened there once, by its thread's id, whichever thread is shown by then. One open already (asleep in its
// place) is woken for where it is. The router holds them (`pane.open`, actions.tsx); panes.tsx draws them; the lists
// say as a thread has the pane itself (`settleWaking`, state.tsx), which then takes its place and its focus.
import type { Pane, ThreadInfo } from '@superegotools/protocol'
import { focusColumn } from './focus.ts'
import { createStore } from './local-state.ts'
import { atHand } from './machine-state.ts'
import { localFocus, noteLocalFocus } from './pane-focus.ts'

type At = { machine: string; thread: string }
type Asked = Pick<Pane, 'kind' | 'title' | 'params'>
export type WakingPane = At & Asked & {
  /** Its column's, until the pane is there. */
  id: string
  /** The params that tell the kind's panes apart (`PaneKindAbout.key`); none: all of them. */
  key?: string[] | undefined
  /** The pane open already that it's for: it has no column of its own. */
  open?: string
  /** Why it isn't open; none while it's on its way. */
  failure?: string
  /** The pane opened, not listed yet. */
  opened?: string
}

const store = createStore<readonly WakingPane[]>('panes.waking', [])
const underWay = new Map<string, Promise<Pane | null>>()
let count = 0
/** How long a pane opened may take to be listed before its place is given up (ms): closed again elsewhere meanwhile, it never is. */
const LISTED = 10_000

const of = ({ machine, thread }: At) => (w: At) => w.machine === machine && w.thread === thread
const change = (id: string, by: Partial<WakingPane>) => store.set((all) => all.map((w) => w.id === id ? { ...w, ...by } : w))
const drop = (id: string) => store.set((all) => all.filter((w) => w.id !== id))
const heldNow = (id: string) => store.get().some((w) => w.id === id)

/** Whether `pane` shows what's asked for, as its machine tells (`placePane`, the daemon's). */
function same(pane: Asked, asked: Asked & { key?: string[] | undefined }) {
  const params = (p: Asked) => (p.params && typeof p.params === 'object' ? p.params : {}) as Record<string, unknown>
  const is = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null)
  return pane.kind === asked.kind && (asked.key ? asked.key.every((name) => is(params(pane)[name], params(asked)[name])) : is(pane.params, asked.params))
}
const find = (at: At, asked: Asked & { key?: string[] | undefined }) => store.get().find((w) => of(at)(w) && same(w, asked) && !w.opened)

/** Whether this window holds that pane still: on its way, or not opened (asked for again, it's tried again). */
export const isHeld = (at: At, asked: Asked & { key?: string[] | undefined }) => Boolean(find(at, asked))

/**
 * Open a pane once its machine is up: `wake` it, then `open` it. The same one asked for again meanwhile is that one, on
 * its way. Resolves to the pane (null: closed before it was there); rejects with why it isn't open, said in its place.
 */
export function openWaking(at: At, asked: Asked & { key?: string[] | undefined }, { panes, wake, open }: {
  /** The panes its thread has. */
  panes: readonly Pane[]
  wake(): Promise<unknown>; open(): Promise<Pane | null>
}): Promise<Pane | null> {
  const held = find(at, asked)
  const id = held?.id ?? `waking.${++count}`
  const there = held?.open ?? panes.find((p) => same(p, asked))?.id
  const column = there ?? id
  noteLocalFocus(at, column)
  focusColumn(column)
  const going = underWay.get(id)
  if (going) return going
  if (held) change(id, { failure: undefined })
  else store.set((all) => [...all, { ...at, kind: asked.kind, title: asked.title, params: asked.params, key: asked.key, id, ...(there ? { open: there } : {}) }])
  const run = (async () => {
    try {
      await wake()
      if (!heldNow(id)) return null
      const pane = await open()
      if (pane?.id) {
        change(id, { opened: pane.id })
        settle()
        setTimeout(() => drop(id), LISTED)
      } else drop(id)
      return pane
    } catch (error) {
      change(id, { failure: error instanceof Error ? error.message : String(error) })
      throw error
    } finally { underWay.delete(id) }
  })()
  underWay.set(id, run)
  return run
}

/** The pane at `id` closed, if it's one held here: it's not opened. */
export function closeWaking(id: string): boolean {
  if (!heldNow(id)) return false
  drop(id)
  return true
}
export const isWaking = heldNow

let lists: Readonly<Record<string, readonly ThreadInfo[] | undefined>> = {}
/** The threads each machine lists now: a pane opened takes its place, and the focus it had, as its thread has it. */
export function settleWaking(threads: typeof lists) {
  lists = threads
  settle()
}
function settle() {
  for (const held of store.get()) {
    const thread = lists[held.machine]?.find((t) => t.id === held.thread)
    if (!thread) continue
    // One that couldn't be opened, there since by other ways: nothing's left to say of it.
    if (held.failure !== undefined && atHand(thread) && thread.panes?.some((p) => same(p, held))) { drop(held.id); continue }
    if (!held.opened || !thread.panes?.some((p) => p.id === held.opened)) continue
    const column = held.open ?? held.id
    const focused = localFocus(held.machine, withWaking(held.machine, thread)) === column
    // The keyboard is there too, or nowhere, unless the user went on to something else.
    const at = document.activeElement
    const shown = document.querySelector(`.app__main [data-column="${column}"]`)
    if (focused) noteLocalFocus(held, held.opened)
    drop(held.id)
    if (focused && shown && (!at || at === document.body || shown.contains(at))) focusColumn(held.opened)
  }
}

const NONE: readonly WakingPane[] = []
/** What's held for a thread, as it changes. */
export function useWaking(machine: string, thread: string): readonly WakingPane[] {
  const all = store.use()
  return all.length ? all.filter(of({ machine, thread })) : NONE
}

/** The panes a thread shows with those on their way at the end, each once: listed before it's settled, it's in its place still. */
export function besideWaking(panes: Pane[], held: readonly WakingPane[]): Pane[] {
  const own = held.filter((w) => !w.open)
  if (!own.length) return panes
  return [...panes.filter((p) => !own.some((w) => w.opened ? w.opened === p.id : w.failure === undefined && same(p, w))),
    ...own.map(({ id, kind, title, params }) => ({ id, kind, ...(title ? { title } : {}), ...(params !== undefined ? { params } : {}) }))]
}

/** A thread with the panes on their way among its own, for what asks which are there now. */
export function withWaking<T extends Pick<ThreadInfo, 'id' | 'panes'>>(machine: string, thread: T): T {
  const held = store.get().filter(of({ machine, thread: thread.id }))
  return held.length ? { ...thread, panes: besideWaking(thread.panes ?? [], held) } : thread
}

/** Forget them all (tests). */
export function resetWaking() { store.set([]); underWay.clear(); lists = {} }
