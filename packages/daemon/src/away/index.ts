// Threads that aren't at hand (see the protocol's away.ts): what this computer's daemon does of it, as the rest of the
// daemon reaches it. The machines extensions own, their links, sleep and copies: machines.ts, link.ts, copies.ts, over
// one database (store.ts). Places, starts and jobs: local.ts. Archiving isn't built yet: what acts refuses, saying so.
// How it's divided: parts.ts. The design: the "Cloud VMs: the contract" document.
import { defineAction, nullable, obj, RpcError, str, type MachineEntry, type Router } from '@superegotools/protocol'
import type { MachineDraft, MachineReach } from '../relay.ts'
import { createCopies } from './copies.ts'
import type { MachineClaim, MachineOwner, PlaceSpec, Slept } from './extension.ts'
import { withOwned } from './link.ts'
import { createLocal, type Here } from './local.ts'
import { createMachines, createOwners, type MachineUse, type TIMES } from './machines.ts'
import { createQueue } from './queue.ts'
import { openStore } from './store.ts'

export type Away = {
  /** An extension's place, until the returned stop. */
  place(extension: string, spec: PlaceSpec): () => void
  /** How an extension's own machines are run, until the returned stop; and those it added before it owned them. */
  own(extension: string, owner: MachineOwner, claim: MachineClaim[]): () => void
  /** A machine of an extension's own (`machines.add` with a `kind`), linked to by this daemon alone. */
  add(extension: string, machine: MachineDraft): Promise<MachineEntry>
  sleep(extension: string, id: string): Promise<Slept>
  refresh(extension: string, id: string): Promise<void>
}

/** Said by what isn't built: the contract is, for what uses it to be written against. */
export const notBuilt = (what: string) => new RpcError('not_built', `${what}: this Superego can't yet`)

/** A daemon with no threads of its own to speak of (a test of the machines alone). */
const NOWHERE: Here = {
  id: '', start: async () => { throw notBuilt('Starting a thread here') }, projectOf: async (cwd) => ({ root: cwd, name: cwd }),
  modelLabel: () => undefined, extensionTitle: (name) => name, publish: () => {},
}

/** `reach`: how this daemon reaches other machines, if it does. `here`: what its own threads are to this. */
export function createAway({ dataDir, reach, times, here = NOWHERE }: { dataDir: string; reach: MachineReach | undefined; times?: Partial<typeof TIMES>; here?: Here }) {
  const store = openStore(dataDir)
  const copies = createCopies(store)
  const owners = createOwners()
  /** What the threads' half says of the machines it uses. */
  const use: MachineUse = {}
  const machines = createMachines({ store, copies, queue: createQueue(store), reach: reach?.own, owners, use, ...(times ? { times } : {}) })
  const local = createLocal({ store, dataDir, machines, copies, owners, use, here })
  const away: Away = {
    place: (extension, spec) => local.places.add(extension, spec),
    own(extension, owner, claim) {
      const stop = owners.set(extension, owner)
      for (const line of claim) machines.claim(extension, line)
      return stop
    },
    add: async (extension, machine) => machines.add(extension, machine),
    sleep: async (extension, id) => machines.sleep(extension, id),
    refresh: async (extension, id) => machines.refresh(extension, id),
  }
  return {
    ...away,
    store, copies, owners, use, machines, local,
    /** What the relay reaches: the machines of `machines.json`, and those owned. */
    reach: withOwned(reach, machines),
    /** The actions on owned machines: the user's alone, each. */
    register(router: Pick<Router<never>, 'register'>): () => void {
      const id = obj({ id: str() })
      const offs = [
        defineAction({ id: 'machine.wake', title: 'Wake a machine', expose: ['ui', 'cli'], runs: 'machine', consent: true, params: id, async run({ id }) { await machines.wake(id); return null } }),
        defineAction({ id: 'machine.keep', title: 'Keep a machine that belongs to one thread', expose: ['ui', 'cli'], runs: 'machine', consent: true, params: obj({ id: str(), name: str() }), async run({ id, name }) { await machines.keep(id, name); return null } }),
        defineAction({ id: 'machine.delete', title: 'Remove a machine an extension made', expose: ['ui', 'cli'], runs: 'machine', consent: true, params: obj({ id: str(), thread: nullable(str()) }), async run({ id, thread }) { await machines.remove(id, thread); return null } }),
      ].map((action) => router.register(action))
      offs.push(local.register(router))
      return () => { for (const off of offs) off() }
    },
    async close() { await local.end(); await machines.close(); store.close() },
  }
}
