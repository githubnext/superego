// The daemon orders the panes. Where Thread sits among them is this window's, like maximization.
// Remember which panes preceded it so closing one on the left doesn't pull another across it.
import { createStore } from './local-state.ts'
import { THREAD_COLUMN } from './maximized.ts'
import { moved } from './pane-layout.ts'

export const beforeThread = createStore<Record<string, string[]>>('pane.beforeThread', {}, { persist: true })

export function columnOrder(ids: string[], before: string[] = []) {
  const at = ids.filter((id) => before.includes(id)).length
  return [...ids.slice(0, at), THREAD_COLUMN, ...ids.slice(at)]
}

/** Move in column space. Crossing Thread alone needs no pane.move. */
export function moveColumn(key: string, columns: string[], id: string, to: number) {
  const next = moved(columns, id, to)
  const at = next.indexOf(THREAD_COLUMN)
  const previous = beforeThread.get()[key]
  const remember = (before: string[] | undefined) => beforeThread.set((all) => {
    const { [key]: _, ...rest } = all
    if (!before?.length) return rest
    return { ...Object.fromEntries(Object.entries(rest).slice(-99)), [key]: before }
  })
  const crossed = at !== columns.indexOf(THREAD_COLUMN)
  const before = at ? next.slice(0, at) : undefined
  if (crossed) remember(before)
  if (id === THREAD_COLUMN) return
  const panes = next.filter((column) => column !== THREAD_COLUMN)
  const target = panes.indexOf(id)
  if (columns.filter((column) => column !== THREAD_COLUMN)[target] === id) return
  return { panes, to: target, undo: () => {
    if (crossed && beforeThread.get()[key] === before) remember(previous)
  } }
}
