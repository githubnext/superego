// A daemon's links to the other machines: the same `machines.json` the app and the CLI on its computer keep, followed
// as it changes, with the same identity checks. A daemon given this (see the daemon's relay.ts) serves every machine
// through one door, to a browser or an agent. With no machines in the file it holds no links.
import { hostname } from 'node:os'
import { RpcError, type AppConfig, type MachineInfo } from '@superegotools/protocol'
import type { MachineReach } from '@superegotools/daemon'
import { MachineLinks } from './links.ts'
import { MachineStore } from './machines.ts'
import { controlPath, gitOverSsh } from './ssh.ts'

export function machineHub({ app, dataDir, self, store = new MachineStore(dataDir) }: { app: AppConfig; dataDir: string; self: MachineInfo; store?: MachineStore }): MachineReach {
  const listeners = new Set<(machine: string, method: string, params: unknown) => void>()
  const emit = (machine: string, method: string, params: unknown) => { for (const listener of listeners) listener(machine, method, params) }
  const links = new MachineLinks({
    app, dataDir, store, self: self.id,
    // Named in the far daemon's client list as this computer, a daemon rather than a window.
    client: `${app.id}-daemon`, clientLabel: hostname(),
    onEvent: emit,
    onChange: () => emit('$machines', '$machines', null),
  })
  const unfollow = links.follow()
  const entryOf = (id: string) => {
    const entry = links.entries().find((e) => e.id === id)
    if (!entry) throw new RpcError('not_found', `No machine ${id}`)
    return entry
  }
  return {
    list: () => links.entries(),
    hereColour: () => store.hereColour(),
    async call(machine, method, params) {
      const link = links.get(machine)
      if (!link) throw new RpcError('disconnected', `${store.get(machine)?.label ?? machine} is turned off`)
      return link.call(method, params)
    },
    offers: (machine, feature) => links.get(machine)?.has(feature) ?? false,
    async add(draft) {
      const added = await store.add(draft)
      return entryOf(added.id)
    },
    async update(id, patch) {
      await store.update(id, patch)
      return entryOf(id)
    },
    async remove(id) {
      if (!store.get(id)) throw new RpcError('not_found', `No machine ${id}`)
      await store.remove(id)
    },
    onEvent(listener) { listeners.add(listener); return () => { listeners.delete(listener) } },
    reconnect: (id) => links.restart(id),
    // Over ssh, on the login its link rides; one reached through a command has none for git.
    git(id) {
      const config = store.get(id)
      if (!config) throw new RpcError('not_found', `No machine ${id}`)
      return config.via ? undefined : gitOverSsh(config.target, controlPath(dataDir, config.target))
    },
    close() { unfollow(); links.close(); return store.close() },
  }
}
