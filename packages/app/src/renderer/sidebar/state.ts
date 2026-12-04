// The sidebar's own state, the core's: the order of its projects (the ··· menu), the conversation last opened in each
// project, what's folded and the project this window is focused on, and what went wrong away from it. (What the
// Projects sidebar kept, as an extension, is moved to these keys once: local-state.ts.)
import { obj, opt, str } from '@superego/protocol'
import { defineWindowAction } from '../actions.tsx'
import { createStore, type Store } from '../local-state.ts'
import type { Picked, Sort } from './model.ts'

/** App setting: the projects you pinned (their ids), first pinned first: the same in every window, as thread pins are. */
export const PROJECT_PINS = 'projects.pins'
/** A store kept as the sidebar's: across reloads, for this window or `shared` by all. */
const kept = <T,>(key: string, initial: T, shared: boolean) => createStore<T>(key, initial, { persist: true, shared })

/** The order (the ··· menu), for every window. */
export let sortStore: Store<Sort>
/** The conversation last opened in each project (by its id), which its row opens: shared by this computer's windows. */
export let recentStore: Store<Record<string, Picked>>
/** The projects folded (by id), and the threads (`threadFold`), as this window was left. */
export let foldStore: Store<string[]>
/** The project this window is focused on (its id), as the window was left. */
export let focusStore: Store<string | null>
/** What went wrong away from the sidebar (opening a project's conversation as New project made it): said in the window. */
export let failure: Store<string | null>

/** The stores, read afresh from what's kept: as the window's registry is made (`registerSidebar`). */
export function readSidebarState() {
  sortStore = kept<Sort>('sidebar.sort', 'created', true)
  recentStore = kept<Record<string, Picked>>('sidebar.recent', {}, true)
  foldStore = kept<string[]>('sidebar.folds', [], false)
  focusStore = kept<string | null>('sidebar.focus', null, false)
  failure = createStore<string | null>('sidebar.failure', null)
}

/** Focus this window's sidebar on a project (by id), or leave it (null). */
export const setFocus = (project: string | null) => focusStore.set(project)

/** Fold projects (by id) or threads (`threadFold`), or unfold them. */
export const setFold = (ids: readonly string[], on: boolean) => foldStore.set(on
  ? [...foldStore.get(), ...ids.filter((id) => !foldStore.get().includes(id))]
  : foldStore.get().filter((id) => !ids.includes(id)))

/**
 * Focus on a project (by id; unsaid, the shown thread's), or leave it: focused on that one already, or unsaid while
 * focused. The sidebar shows its row alone, and its pinned threads.
 */
export const projectFocusAction = defineWindowAction({
  id: 'project.focus', title: 'Focus on project', params: obj({ project: opt(str()) }),
  when: (c) => Boolean(focusStore.get() || (c.selection && c.threadOf(c.selection)?.project.id)),
  run: ({ project }, c) => {
    const shown = c.selection && c.threadOf(c.selection)?.project.id
    const focused = focusStore.get()
    const to = project ?? (focused ? undefined : shown)
    if (!to && !focused) throw new Error('The thread shown isn’t in a project')
    focusStore.set(!to || to === focused ? null : to)
    return null
  },
})
