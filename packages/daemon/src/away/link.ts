// The one way to the machines, owned ones too: what the relay reaches (relay.ts), with the machines extensions own beside
// those of `machines.json`. An owned machine is listed as its worker says it stands, is called over the daemon's own link
// to it (which is opened only once its owner says it runs: machines.ts), and is changed and removed by the core alone.
import { RpcError } from '@superegotools/protocol'
import type { MachineReach } from '../relay.ts'
import type { OwnedMachines } from './machines.ts'

const owned = (what: string) => new RpcError('owned', `An extension's own machine isn't ${what} this way: the user keeps or deletes it`)

export function withOwned(reach: MachineReach | undefined, machines: OwnedMachines): MachineReach | undefined {
  if (!reach) return undefined
  return {
    ...reach,
    list: () => [...reach.list(), ...machines.entries()],
    call: (machine, method, params) => machines.has(machine) ? machines.call(machine, method, params) : reach.call(machine, method, params),
    offers: (machine, feature) => machines.has(machine) ? machines.offers(machine, feature) : reach.offers(machine, feature),
    async update(id, patch) { if (machines.has(id)) throw owned('changed'); return reach.update(id, patch) },
    async remove(id) { if (machines.has(id)) throw owned('removed'); return reach.remove(id) },
    onEvent(listener) {
      const offs = [reach.onEvent(listener), machines.onEvent(listener)]
      return () => { for (const off of offs) off() }
    },
    reconnect(id) { if (machines.has(id)) machines.reconnect(id); else reach.reconnect(id) },
    git: (id) => machines.has(id) ? machines.transport(id) : reach.git?.(id),
    channel: (machine, kind, params) => machines.has(machine) ? machines.channel(machine, kind, params) : reach.channel!(machine, kind, params),
    take: (machine, method, params, caller) => machines.has(machine) ? machines.take(machine, method, params, caller) : undefined,
    whileUp: (id, work) => machines.has(id) ? machines.git(id, work) : work(),
  }
}
