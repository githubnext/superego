// The hooks over shortcuts.ts: the user's keymap and what runs on which keys now.
import { useSyncExternalStore } from 'react'
import type { ActionInfo } from '@superegotools/protocol'
import { useAppSetting } from './client.ts'
import { useRegistry } from './registry.tsx'
import { KEYMAP } from '../shared/app-settings.ts'
import { bindings, claimed, keyLabel, type Keymap } from '../shared/shortcuts.ts'

export * from '../shared/shortcuts.ts'

/**
 * Shared cache of computed `bindings(actions, keymap)` and `claimed(actions, keymap)` per `actions` array identity
 * (which `router.all(machine)` keeps stable between router changes) and `keymap` identity. Every component calling
 * `useBindings` / `useShortcut` / `useClaimedKeys` shares the same `Map` / `Set` instead of recomputing per component.
 */
const bindingsCache = new WeakMap<readonly ActionInfo[], { keymap: Keymap | undefined; value: Map<string, string>; labels: Map<string, string> }>()
const claimedCache = new WeakMap<readonly ActionInfo[], { keymap: Keymap | undefined; value: Set<string> }>()

function bindingsEntry(actions: readonly ActionInfo[], keymap: Keymap | undefined) {
  const hit = bindingsCache.get(actions)
  if (hit && hit.keymap === keymap) return hit
  const entry = { keymap, value: bindings(actions, keymap), labels: new Map<string, string>() }
  bindingsCache.set(actions, entry)
  return entry
}

/** Shared, cached `bindings(actions, keymap)` for a stable `actions` array and `keymap` reference. */
export function cachedBindings(actions: readonly ActionInfo[], keymap: Keymap | undefined): Map<string, string> {
  return bindingsEntry(actions, keymap).value
}

/** Shared, cached `claimed(actions, keymap)` for a stable `actions` array and `keymap` reference. */
export function cachedClaimed(actions: readonly ActionInfo[], keymap: Keymap | undefined): Set<string> {
  const hit = claimedCache.get(actions)
  if (hit && hit.keymap === keymap) return hit.value
  const value = claimed(actions, keymap)
  claimedCache.set(actions, { keymap, value })
  return value
}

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
  return cachedBindings(actions, keymap)
}

/** The keys the window's shortcuts claim over the app's own ⌃ ones (`claimed`), for a ⌃ key of a view's own. */
export function useClaimedKeys(machine?: string): Set<string> {
  const { router } = useRegistry()
  const actions = useActions(machine ?? router.selectedMachine())
  const [keymap] = useKeymap()
  return cachedClaimed(actions, keymap)
}

/**
 * The label of the shortcut that runs `id` now, for hints in menus and buttons; undefined when it has none. One of
 * `machine`'s, given one, else of the selected thread's machine, where its keys run it.
 */
export function useShortcut(id: string, machine?: string): string | undefined {
  const { router } = useRegistry()
  const actions = useActions(machine ?? router.selectedMachine())
  const [keymap] = useKeymap()
  if (!id) return undefined
  const entry = bindingsEntry(actions, keymap)
  const keys = entry.value.get(id)
  if (!keys) return undefined
  let label = entry.labels.get(keys)
  if (label === undefined) entry.labels.set(keys, label = keyLabel(keys))
  return label
}
