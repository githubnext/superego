// Threads held together in the sidebar, to act on at once (bundle.tsx): ⌘-click (Ctrl-click) a thread's row to add it
// or drop it, ⇧-click for the rows between the last one picked and this one, in the sidebar's order (across projects),
// Esc to let go. The first ⌘-click holds the thread shown too, when it's a row (not one snoozed or archived). Held, a row looks selected, the last one picked (the
// top of the bundle) ringed; two or more held, the bundle takes the thread's place. One left, it's shown instead;
// none, the thread shown again. A plain click, or another thread shown, lets go. This window's, not kept.
import { useSyncExternalStore, type MouseEvent } from 'react'
import { createStore } from '../local-state.ts'

/** A row's thread, as `keyOf` names it: `<machine>/<thread>`. */
export type HeldKey = string
/** What's held, in the order picked (the last on top), and the row a ⇧-click's range starts from. */
export type Hold = { held: HeldKey[]; anchor?: HeldKey | undefined }
/** After a click: what's held now, the thread to show instead (one left), and the one just added (it lands on top). */
export type Held = { hold: Hold; show?: HeldKey; landed?: HeldKey }

const NONE: Hold = { held: [] }

/**
 * A ⌘-click (`range`: a ⇧-click) on `key`'s row. `shown`: the thread shown, which the first click holds too; `order`:
 * the rows' threads as the sidebar lists them, for a range.
 */
export function holdClick(hold: Hold, key: HeldKey, { shown, order, range = false }: { shown?: HeldKey | undefined; order: readonly HeldKey[]; range?: boolean }): Held {
  const base = hold.held.length ? hold.held : shown ? [shown] : []
  let held: HeldKey[]
  let anchor = hold.anchor
  let landed: HeldKey | undefined
  if (range) {
    const listed = [...new Set(order)]
    const from = listed.indexOf(anchor ?? shown ?? key), to = listed.indexOf(key)
    // From the anchor toward the row clicked, so that one ends on top.
    const between = from < 0 || to < 0 ? [key] : from <= to ? listed.slice(from, to + 1) : listed.slice(to, from + 1).reverse()
    held = [...base.filter((k) => !between.includes(k)), ...between]
    landed = key
  } else if (base.includes(key)) {
    held = base.filter((k) => k !== key)
    anchor = key
  } else {
    held = [...base, key]
    anchor = key
    landed = key
  }
  if (held.length < 2) return { hold: NONE, ...(held[0] && held[0] !== shown ? { show: held[0] } : {}) }
  return { hold: { held, anchor }, ...(landed ? { landed } : {}) }
}

/** Letting go: the thread to show, if the one shown isn't among those held (the top one). */
export function letGo(hold: Hold, shown: HeldKey | undefined): HeldKey | undefined {
  if (hold.held.length < 2 || (shown && hold.held.includes(shown))) return undefined
  return hold.held.at(-1)
}

/** `<machine>/<thread>` back to its parts (a thread's id has no slash; a machine's might). */
export function heldAt(key: HeldKey): { machine: string; thread: string } {
  const at = key.lastIndexOf('/')
  return { machine: key.slice(0, at), thread: key.slice(at + 1) }
}

/** What this window holds, and the one that just landed (for its motion). */
export const holdStore = createStore<Hold & { landed?: HeldKey | undefined }>('sidebar.held', NONE)

/** Hold these (none: let go), as the store keeps it. */
export const setHeld = (held: readonly HeldKey[], landed?: HeldKey) =>
  holdStore.set(held.length >= 2 ? { held: [...held], anchor: held.at(-1), landed } : NONE)

/** The threads held, two or more (else none), the last picked last. */
export function useHeld(): readonly HeldKey[] {
  const hold = holdStore.use()
  return hold.held
}

/** A row's part in what's held: `top` (the last picked), `held`, or none. Drawn again only when that changes. */
export function useHeldRow(key: HeldKey | undefined): '' | 'held' | 'top' {
  return useSyncExternalStore(holdStore.subscribe, () => {
    const { held } = holdStore.get()
    return !key || !held.includes(key) ? '' : held.at(-1) === key ? 'top' : 'held'
  })
}

/** A row's classes for its part in what's held. */
export const heldClass = (part: '' | 'held' | 'top') => part === 'top' ? 'is-held is-top' : part === 'held' ? 'is-held' : ''

/**
 * The sidebar's clicks, caught before its rows': a ⌘- or ⇧-click on a thread's row (`data-hold`, its key) holds it
 * instead of opening it; a plain click anywhere on a row lets go, then does what it does. `shown`: the thread shown;
 * `show`: show one (the last one left).
 */
export function holdClicks({ shown, show }: { shown: HeldKey | undefined; show(key: HeldKey): void }) {
  const rowOf = (event: MouseEvent<HTMLElement>) => {
    const target = event.target as HTMLElement
    // The caret, a chip's button: theirs.
    if (target.closest('button')) return undefined
    return target.closest<HTMLElement>('[data-hold]') ?? undefined
  }
  return {
    // ⇧-clicking selects no text.
    onMouseDownCapture: (event: MouseEvent<HTMLElement>) => { if (event.shiftKey && rowOf(event)) event.preventDefault() },
    onClickCapture: (event: MouseEvent<HTMLElement>) => {
      const row = rowOf(event)
      const mod = event.metaKey || event.ctrlKey
      if (row && (mod || event.shiftKey) && !event.altKey) {
        event.preventDefault()
        event.stopPropagation()
        const order = [...event.currentTarget.querySelectorAll<HTMLElement>('[data-hold]')].map((el) => el.dataset.hold!)
        // The thread shown is held with them only if it's a row here: not one snoozed or archived, opened by its id.
        const listed = shown && order.includes(shown) ? shown : undefined
        const { hold, show: one, landed } = holdClick(holdStore.get(), row.dataset.hold!, { shown: listed, order, range: event.shiftKey && !mod })
        holdStore.set({ ...hold, landed })
        if (one) show(one)
        return
      }
      const target = event.target as HTMLElement
      if (holdStore.get().held.length && !target.closest('button') && target.closest('.superego-list-item')) holdStore.set(NONE)
    },
  }
}
