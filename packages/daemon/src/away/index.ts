// Threads that aren't at hand (see the protocol's away.ts): what this computer's daemon does of it, as the rest of the
// daemon reaches it. The machines extensions own, their links, sleep and copies: machines.ts, link.ts, copies.ts, over
// one database (store.ts). Places, starts, jobs and archives: local.ts.
// How it's divided: parts.ts. The design: the "Cloud VMs: the contract" document.
import { defineAction, isAway, nullable, obj, placeKey, RpcError, str, type MachineEntry, type Router, type ThreadPlace } from '@superegotools/protocol'
import type { MachineDraft, MachineReach } from '../relay.ts'
import { createCarry, type Offering } from './carry.ts'
import { createCopies } from './copies.ts'
import type { MachineClaim, MachineOwner, PlaceSpec, Slept } from './extension.ts'
import { withOwned } from './link.ts'
import { createLocal, type Here } from './local.ts'
import { createMachines, createOwners, type MachineUse, type TIMES } from './machines.ts'
import { createQueue } from './queue.ts'
import { createKept, createSynthetic } from './serve.ts'
import { openStore } from './store.ts'

const LOCAL = 'local'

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
  modelLabel: () => undefined, extensionTitle: (name) => name, publish: () => {}, hold: () => {},
  dispatch: async () => { throw notBuilt('A thread here') },
}

/** No app is connected (a test of the machines alone). */
const NOBODY: Offering = { offering: () => [] }

/** `clients`: who's connected here. `reach`: how this daemon reaches other machines, if it does. `here`: what its own threads are to this. */
export function createAway({ dataDir, reach, times, here = NOWHERE, clients = NOBODY }: { dataDir: string; reach: MachineReach | undefined; times?: Partial<typeof TIMES>; here?: Here; clients?: Offering }) {
  const store = openStore(dataDir)
  const copies = createCopies(store)
  const owners = createOwners(here.extensionTitle)
  const queue = createQueue({ store })
  const kept = createKept({ copies, queue })
  /** What the threads' half says of the machines it uses. */
  const use: MachineUse = {}
  /** What the machines' daemons ask of the user's apps, through here. */
  const carry = createCarry(clients)
  const machines = createMachines({ carry, store, copies, queue, reach: reach?.own, owners, use, ...(times ? { times } : {}) })
  const local = createLocal({ store, dataDir, machines, copies, owners, use, here })
  /** Take back a message, wherever its thread is. */
  const withdraw = async ({ machine, thread }: ThreadPlace, submission: string, done: boolean): Promise<unknown> => {
    if (machine !== LOCAL) return machines.withdraw({ machine, thread }, submission, done)
    const taken = await queue.withdraw({ machine, thread }, submission, done)
    if (taken && 'status' in taken) return taken
    if (done) return { status: 'settled' }
    if (!taken && isAway(thread)) throw new RpcError('not_found', `No message ${submission} in this thread`)
    return here.dispatch('thread.withdraw', { thread, submission: taken?.sent ?? submission })
  }
  const synthetic = createSynthetic({ kept, starts: () => use.starts, queue, where: (at) => use.where?.(at) ?? null, withdraw, write: machines.deliver })
  queue.open({
    ready: (machine) => machine === LOCAL || machines.ready(machine),
    send: (at, id, message) => {
      if (at.machine !== LOCAL) return machines.send(at, id, message)
      const { exposure, ...params } = message
      return here.dispatch('thread.send', { ...params, thread: at.thread, requestId: id }, exposure) as Promise<{ submission: string }>
    },
  })
  /** Everything held, the message a start goes with before what was written to it since. */
  const publish = () => {
    const held = queue.all()
    for (const { id } of use.starts?.list({ archived: false }) ?? []) {
      const prompt = use.prompt?.(id)
      if (prompt) (held[placeKey({ machine: LOCAL, thread: id })] ??= []).unshift(prompt)
    }
    here.hold(held)
  }
  queue.onChange(publish)
  use.starts?.onChange(publish)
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
    store, copies, owners, use, machines, local, queue, synthetic, carry,
    /** What the relay reaches: the machines of `machines.json`, and those owned. */
    reach: withOwned(reach, machines),
    /** What was held as this daemon last stopped goes on: once its own threads are there, for what's held for one. */
    resume() { publish(); local.resume(); void queue.pump(LOCAL) },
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
    async close() { await local.end(); queue.close(); await machines.close(); store.close() },
  }
}
