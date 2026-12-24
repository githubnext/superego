// Things on record in the window's storage, for every window: each in an entry of its own, so two windows never write over
// each other's, and one that can't be written leaves what was there.
import { dropLocal, keepLocal, localEntries } from './local-state.ts'

export type Kept = { id: string; since: number }
let last = 0
/** When a new one is from: later than any before it here, so they stay in order. */
export const since = () => last = Math.max(Date.now(), last + 1)

export function records<T extends Kept>(name: string) {
  const prefix = `${name}.`
  return {
    /** All of them now, another window's too, oldest first. */
    all: (): T[] => localEntries<T>(prefix).sort((a, b) => a.since - b.since),
    /** Whether the storage has it. */
    put: (one: T): boolean => keepLocal(prefix + one.id, one),
    drop: (id: string) => dropLocal(prefix + id),
    /** Whether a storage event is of one of these. */
    is: (event: StorageEvent) => event.key === null || event.key.includes(prefix),
  }
}
