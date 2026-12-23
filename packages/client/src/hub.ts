// A daemon's links to the other machines: the same `machines.json` the app and the CLI on its computer keep, followed
// as it changes, with the same identity checks. A daemon given this (see the daemon's relay.ts) serves every machine
// through one door, to a browser or an agent. With no machines in the file it holds no links.
//
// An extension's own machines (the daemon's away/) are in no file: the daemon keeps them, and asks for a link to each
// here (`own.link`), which is opened only once the daemon says it may be. No link is made before `start`, so a line
// left in the file for a machine that's an extension's by now is never followed.
import { hostname } from 'node:os'
import { RpcError, type AppConfig, type MachineInfo } from '@superegotools/protocol'
import type { MachineReach, OwnReach, OwnRoute } from '@superegotools/daemon'
import { checkIdentity, checkNotSelf } from './identity.ts'
import { Link } from './link.ts'
import { MachineLinks } from './links.ts'
import { MachineStore } from './machines.ts'
import { nextColour, routeOf, type MachineConfig } from './shared.ts'
import { controlPath, gitOverSsh } from './ssh.ts'
import { openMachine } from './transports.ts'

export function machineHub({ app, dataDir, self, store = new MachineStore(dataDir) }: { app: AppConfig; dataDir: string; self: MachineInfo; store?: MachineStore }): MachineReach {
  const listeners = new Set<(machine: string, method: string, params: unknown) => void>()
  const emit = (machine: string, method: string, params: unknown) => { for (const listener of listeners) listener(machine, method, params) }
  // Named in the far daemon's client list as this computer, a daemon rather than a window.
  const as = { client: `${app.id}-daemon`, clientLabel: hostname() }
  /** The machines taken from the file (`own.take`), and how to say one's line came back. */
  const taken = new Map<string, { back(error?: unknown): void; taking: boolean }>()
  /** The links to owned machines, for telling one daemon reached two ways. */
  const owned = new Set<Link>()
  const reached = (link: Link) => link.state === 'connected' && link.hello ? [{ label: link.label, id: link.hello.machine.id }] : []
  const links = new MachineLinks({
    app, dataDir, store, self: self.id, ...as,
    not: (id) => taken.has(id),
    others: () => [...owned].flatMap(reached),
    onEvent: emit,
    onChange: () => emit('$machines', '$machines', null),
  })
  let unfollow: (() => void) | undefined
  /** Remove the lines of machines that are an extension's now: one that a save of the file brought back, too. */
  const untake = () => {
    for (const [id, one] of taken) {
      if (one.taking || !store.get(id)) continue
      one.taking = true
      void store.remove(id).then(() => one.back(), one.back).finally(() => { one.taking = false })
    }
  }
  const offStore = store.onChange(untake)
  const configOf = (id: string, label: string, route: OwnRoute): MachineConfig => ({ id, label, enabled: true, ...route })
  const own: OwnReach = {
    link({ id, label, route, daemon, gate, gateRetry, onEvent, features, serve }) {
      const config = configOf(id, label, route)
      let expected = daemon
      const link: Link = new Link({
        id, label, ...as, gate, undecided: true, ...(gateRetry ? { gateRetry } : {}), onEvent, ...(features ? { features } : {}), ...(serve ? { serve } : {}),
        open: () => openMachine(config, app, dataDir),
        verify(hello) {
          const target = route.via ? 'that command' : route.target
          checkNotSelf(hello, { id: self.id, hostname: hostname() }, target)
          const connected = [...links.list(), ...owned].filter((other) => other !== link).flatMap(reached)
          checkIdentity(hello, { target, ...(expected ? { expected } : {}) }, connected)
          expected ??= hello.machine.id
        },
      })
      owned.add(link)
      link.start()
      return {
        entry: () => link.entry(), call: (method, params) => link.call(method, params), channel: (kind, params) => link.channel(kind, params),
        has: (feature) => link.has(feature), nudge: () => link.nudge(),
        stop() { owned.delete(link); return link.stop() },
      }
    },
    line(id) {
      const config = store.get(id)
      return config && { target: config.target, label: config.label, ...(config.command ? { command: config.command } : {}), ...(config.via ? { via: config.via } : {}), ...(config.colour ? { colour: config.colour } : {}), ...(config.daemonId ? { daemon: config.daemonId } : {}) }
    },
    async take(id, back) {
      const one = { back, taking: true }
      taken.set(id, one)
      // Already linked to from the file: let go. (Before `start` nothing is.)
      if (unfollow) links.sync()
      try {
        if (!store.get(id)) return
        // Off first, whole on disk: whoever else follows the file lets its link go, even should this stop here.
        await store.update(id, { enabled: false })
        await store.remove(id)
      } finally { one.taking = false }
    },
    route: (route) => routeOf(configOf('', '', route), app),
    git: (route) => route.via ? undefined : gitOverSsh(route.target, controlPath(dataDir, route.target)),
    colour: (others) => nextColour([store.hereColour(), ...store.list().map((m) => m.colour), ...others]),
  }
  const entryOf = (id: string) => {
    const entry = links.entries().find((e) => e.id === id)
    if (!entry) throw new RpcError('not_found', `No machine ${id}`)
    return entry
  }
  return {
    own,
    start() { unfollow ??= links.follow() },
    list: () => links.entries(),
    hereColour: () => store.hereColour(),
    async call(machine, method, params) {
      const link = links.get(machine)
      if (!link) throw new RpcError('disconnected', `${store.get(machine)?.label ?? machine} is turned off`)
      return link.call(method, params)
    },
    async channel(machine, kind, params) {
      const link = links.get(machine)
      if (!link) throw new RpcError('disconnected', `${store.get(machine)?.label ?? machine} is turned off`)
      return link.channel(kind, params)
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
    async close() {
      unfollow?.()
      offStore()
      links.close()
      const ending = [...owned].map((link) => link.stop())
      owned.clear()
      await Promise.all(ending)
      await store.close()
    },
  }
}
