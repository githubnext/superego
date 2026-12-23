// Threads that aren't at hand (see the protocol's away.ts): what this computer's daemon does of it, as the rest of the
// daemon reaches it. Not built yet: extensions may register their places and what they do with their machines, which are
// kept and asked for nothing; what acts refuses, saying so. The design: the "Cloud VMs: the contract" document.
import { RpcError } from '@superegotools/protocol'
import type { MachineOwner, PlaceSpec, Slept } from './extension.ts'

export type Away = {
  /** An extension's place, until the returned stop. */
  place(extension: string, spec: PlaceSpec): () => void
  /** What an extension does with the machines it owns, until the returned stop: one of each extension's. */
  own(extension: string, owner: MachineOwner): () => void
  /** `extension` is the owner of machine `id` from now: refused for another's. */
  claim(extension: string, id: string): Promise<void>
  /** Put one of `extension`'s machines to sleep: its threads copied here, then no link to it. */
  sleep(extension: string, id: string): Promise<Slept>
  /** Wake one of `extension`'s, as the user's Wake does. */
  wake(extension: string, id: string): Promise<void>
}

/** Said by what isn't built: the contract is, for what uses it to be written against. */
export const notBuilt = (what: string) => new RpcError('not_built', `${what}: this Superego can't yet`)

export function createAway(): Away {
  const places = new Map<string, PlaceSpec>()
  const owners = new Map<string, MachineOwner>()
  const hold = <T>(all: Map<string, T>, key: string, value: T, taken: string) => {
    if (all.has(key)) throw new Error(taken)
    all.set(key, value)
    return () => { if (all.get(key) === value) all.delete(key) }
  }
  return {
    place: (_extension, spec) => hold(places, spec.id, spec, `Place ${spec.id} is already offered`),
    own: (extension, owner) => hold(owners, extension, owner, `Extension ${extension} already says what it does with its machines`),
    async claim() { throw notBuilt('Owning a machine') },
    async sleep() { throw notBuilt('Putting a machine to sleep') },
    async wake() { throw notBuilt('Waking a machine') },
  }
}
