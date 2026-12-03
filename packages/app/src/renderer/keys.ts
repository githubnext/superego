// The hooks over shortcuts.ts: the user's keymap and what runs on which keys now.
import { createContext, useContext, useMemo, useSyncExternalStore } from 'react'
import type { ActionInfo } from '@superego/protocol'
import { useAppSetting } from './client.ts'
import { useRegistry } from './registry.tsx'
import { KEYMAP } from '../shared/app-settings.ts'
import { bindings, claimed, keyLabel, type Keymap } from '../shared/shortcuts.ts'
import { tabAction } from './rail-tabs.ts'

export * from '../shared/shortcuts.ts'

/** Every action this window can dispatch (with `machine`'s), kept current as machines connect. */
export function useActions(machine?: string): ActionInfo[] {
  const { router } = useRegistry()
  useSyncExternalStore(router.onChange, router.version)
  return router.all(machine)
}

/** The user's keymap, kept in the app's settings. */
export const useKeymap = () => useAppSetting<Keymap>(KEYMAP)

/**
 * What each action's shortcut is now (`bindings`), by its id: `machine`'s actions with the window's, given one, else the
 * selected thread's machine's, where its keys run them.
 */
export function useBindings(machine?: string): Map<string, string> {
  const { router } = useRegistry()
  const actions = useActions(machine ?? router.selectedMachine())
  const [keymap] = useKeymap()
  return useMemo(() => bindings(actions, keymap), [actions, keymap])
}

/** The keys the window's shortcuts claim over the app's own ⌃ ones (`claimed`), for a ⌃ key of a view's own. */
export function useClaimedKeys(machine?: string): Set<string> {
  const { router } = useRegistry()
  const actions = useActions(machine ?? router.selectedMachine())
  const [keymap] = useKeymap()
  return useMemo(() => claimed(actions, keymap), [actions, keymap])
}

/**
 * The label of the shortcut that runs `id` now, for hints in menus and buttons; undefined when it has none. One of
 * `machine`'s, given one, else of the selected thread's machine, where its keys run it.
 */
export function useShortcut(id: string, machine?: string): string | undefined {
  const keys = useBindings(machine).get(id)
  return keys ? keyLabel(keys) : undefined
}

/** The rail's tab drawn inside, by its number (from 1): the shell says, around each tab's button. */
export const RailTabNumber = createContext<number | undefined>(undefined)

/** In the rail: the label of the shortcut that goes to this tab (⌘1…), for its tooltip; undefined without one. */
export function useRailShortcut(): string | undefined {
  const n = useContext(RailTabNumber)
  return useShortcut(n ? tabAction(n) : '')
}
