// Threads that aren't at hand (see the protocol's away.ts): what this computer's daemon does of it, as the rest of the
// daemon reaches it. Not built yet: extensions may register their places and how their machines are run, which are kept
// and asked for nothing; what acts refuses, saying so. How it's divided: parts.ts. The design: the "Cloud VMs: the
// contract" document.
import { RpcError } from '@superegotools/protocol'
import type { MachineOwner, PlaceSpec, Slept } from './extension.ts'

export type Away = {
  /** An extension's place, until the returned stop. */
  place(extension: string, spec: PlaceSpec): () => void
  /** How an extension's own machines are run, until the returned stop; and those it added before it owned them. */
  own(extension: string, owner: MachineOwner, claim: { id: string; target: string }[]): () => void
  sleep(extension: string, id: string): Promise<Slept>
  refresh(extension: string, id: string): Promise<void>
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
    own(extension, owner, claim) {
      if (claim.length) throw notBuilt('Claiming machines')
      return hold(owners, extension, owner, `Extension ${extension} already says how its machines are run`)
    },
    async sleep() { throw notBuilt('Putting a machine to sleep') },
    async refresh() { throw notBuilt('Refreshing a machine') },
  }
}
