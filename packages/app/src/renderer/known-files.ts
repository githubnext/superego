// What a thread's machine has at the paths its messages name in code (`src/a.ts`, `docs/plan.md:12`): a file, a folder,
// or nothing. Code is drawn as a link only once it's known to be one of the first two (links.tsx), so it's asked for as
// it's drawn: the names asked for together go in one `file.locate`, to the thread's machine, and the answers are kept
// for every place that draws them. Nothing found is asked again after a while: a file an agent names often comes after.
import { useCallback, useSyncExternalStore } from 'react'
import type { Result } from '@superegotools/protocol'
import type { MachineId } from '../shared/bridge.ts'
import { machine as client } from './client.ts'

/** A file or folder in a thread's folder, by its path there, with the line a name gave. */
export type KnownFile = NonNullable<Result<'file.locate'>['found'][number]>

/** How long a path found to be nothing stays so before it's asked again. */
const MISS_FOR = 15_000
/** Maximum number of threads kept in memory (LRU). */
export const MAX_KNOWN_THREADS = 16

type Entry = { found: KnownFile | null; at: number } | 'asking'
const known = new Map<string, Map<string, Entry>>()
const queued = new Map<string, Set<string>>()
/** Per-(machine, thread, name) listeners and versions so resolving one path only notifies spans referencing it. */
const keyListeners = new Map<string, Set<() => void>>()
const keyVersions = new Map<string, number>()

const threadKeyOf = (machine: MachineId, thread: string) => `${machine}\u0000${thread}`
const itemKeyOf = (machine: MachineId, thread: string, name: string) => `${machine}\u0000${thread}\u0000${name}`

function touchThread(key: string): Map<string, Entry> {
  const existing = known.get(key)
  if (existing) {
    known.delete(key)
    known.set(key, existing)
    return existing
  }
  const created = new Map<string, Entry>()
  known.set(key, created)
  while (known.size > MAX_KNOWN_THREADS) {
    const oldest = known.keys().next().value
    if (oldest === undefined) break
    known.delete(oldest)
  }
  return created
}

function notifyKeys(machine: MachineId, thread: string, names: string[]) {
  for (const name of names) {
    const itemKey = itemKeyOf(machine, thread, name)
    keyVersions.set(itemKey, (keyVersions.get(itemKey) ?? 0) + 1)
    const set = keyListeners.get(itemKey)
    if (set) for (const listener of [...set]) listener()
  }
}

async function ask(machine: MachineId, thread: string, names: string[]) {
  const key = threadKeyOf(machine, thread)
  const entries = known.get(key)
  try {
    const { found } = await client(machine).call('file.locate', { thread, names })
    const at = Date.now()
    if (entries) names.forEach((name, i) => entries.set(name, { found: found[i] ?? null, at }))
  } catch (error) {
    // Not known, so drawn as plain code; asked again once a while has passed (the machine back, say).
    console.error(`Looking up ${names.length} path(s) on ${machine}`, error)
    const at = Date.now()
    if (entries) for (const name of names) entries.set(name, { found: null, at })
  }
  notifyKeys(machine, thread, names)
}

/**
 * What `name` is in a thread's folder on `machine`, exactly as given (from the folder; absolute or `~` inside it): a
 * file or a folder, null for nothing, undefined while it's being asked (asked now, if it wasn't).
 */
export function knownFile(machine: MachineId, thread: string, name: string): KnownFile | null | undefined {
  const key = threadKeyOf(machine, thread)
  const entries = touchThread(key)
  const entry = entries.get(name)
  if (entry === 'asking') return undefined
  if (entry && (entry.found || Date.now() - entry.at < MISS_FOR)) return entry.found
  entries.set(name, 'asking')
  const batch = queued.get(key)
  if (batch) batch.add(name)
  else {
    queued.set(key, new Set([name]))
    // Every name drawn in this pass, in one call.
    setTimeout(() => {
      const names = [...queued.get(key) ?? []]
      queued.delete(key)
      void ask(machine, thread, names)
    }, 0)
  }
  return undefined
}

/** Subscribe to resolution changes for one `(machine, thread, name)` key. */
export function subscribeKnownFile(machine: MachineId, thread: string, name: string, listener: () => void): () => void {
  const itemKey = itemKeyOf(machine, thread, name)
  let set = keyListeners.get(itemKey)
  if (!set) keyListeners.set(itemKey, set = new Set())
  set.add(listener)
  return () => {
    set!.delete(listener)
    if (!set!.size) keyListeners.delete(itemKey)
  }
}

/** How many threads are currently cached (tests). */
export const knownThreadCount = () => known.size

/** Forget what's known (tests). */
export function forgetKnownFiles() {
  known.clear()
  queued.clear()
  keyListeners.clear()
  keyVersions.clear()
}

const noopSubscribe = () => () => {}

/** Drawn again only when `(machine, thread, name)` resolves. */
export function useKnownFile(machine: MachineId | undefined, thread: string | undefined, name: string | undefined): number {
  const itemKey = machine && thread && name ? itemKeyOf(machine, thread, name) : undefined
  const subscribe = useCallback((listener: () => void) => {
    if (!machine || !thread || !name) return noopSubscribe()
    return subscribeKnownFile(machine, thread, name, listener)
  }, [machine, thread, name])
  const snapshot = () => (itemKey ? keyVersions.get(itemKey) ?? 0 : 0)
  return useSyncExternalStore(subscribe, snapshot, snapshot)
}
