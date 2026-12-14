import { createStore, type Store } from './local-state.ts'
import { useRegistry } from './registry.tsx'

// Unsent attachments and project prompts survive navigation in this window, without writing large images to localStorage.
const windows = new WeakMap<object, Map<string, Store<unknown>>>()
export function usePromptState<T>(key: string, initial: T) {
  const registry = useRegistry()
  let drafts = windows.get(registry)
  if (!drafts) windows.set(registry, drafts = new Map())
  let store = drafts.get(key) as Store<T> | undefined
  if (!store) {
    store = createStore(key, initial)
    drafts.set(key, store as Store<unknown>)
  }
  return [store.use(), store.set] as const
}
