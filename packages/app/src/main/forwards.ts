// Forwards: another machine's `localhost:<port>` (a dev server an agent started there), reached from this computer.
// The app listens on this computer's loopback, at the same port when that's free here (so the page's own absolute
// links and redirects to `localhost:<port>` still work) and on another when it isn't, and carries each connection on
// a `forward` channel over the machine's link (@superegotools/protocol's forward.ts) to that port on the machine's own
// loopback. A forward stays while the app runs: a reload, or the user's browser here, uses it too. A connection made
// while the machine isn't connected is closed at once.
import { createServer, type Server, type Socket } from 'node:net'
import { FORWARD, loopbackOf, pipeForward, RpcError } from '@superegotools/protocol'
import type { MachineLink } from '@superegotools/client'
import type { MachineEntry } from '../shared/bridge.ts'
import { ownHost } from './own-hosts.ts'

export type Forwards = {
  /**
   * Where `url` (on `machine`) loads from on this computer: the machine's loopback (however spelt: `loopbackOf`),
   * forwarded; anything else, as it is.
   */
  urlFor(machine: string, url: string): Promise<string>
  /**
   * What a page here at `url` is on `machine`, `urlFor` the other way: a forward of the machine's (`localhost:<here>`)
   * as the machine's own `localhost:<port>`; anything else of this computer's own (`ownHost`: its loopback however
   * spelt, its names, its addresses) none, as it isn't that machine's at all; the rest, and anything for this computer
   * itself, as it is. The one rule for what of this computer another machine's thread may reach.
   */
  back(machine: string, url: string): string | undefined
  /** `machine`'s forwards listening here at another port than its own: the port here, to the machine's. */
  ports(machine: string): ReadonlyMap<number, number>
  close(): void
}

/** How many free ports to try when the machine's own port is taken here. */
const TRIES = 5

export function createForwards({ machines, linkOf }: { machines(): MachineEntry[]; linkOf(machine: string): MachineLink | undefined }): Forwards {
  /** Each forward by `<machine> <host> <port>`: the port it listens at here. */
  const held = new Map<string, { port: Promise<number>; servers: Server[] }>()
  /** Each machine's forwards listening now: the port here, to the machine's own. */
  const listening = new Map<string, Map<number, number>>()

  const connection = (machine: string, host: string, port: number) => (socket: Socket) => {
    const link = linkOf(machine)
    if (!link || link.state !== 'connected') return void socket.destroy()
    // Until the channel is open, what the browser sends waits in the socket (nothing reads it yet).
    link.channel(FORWARD, { port, host }).then((channel) => pipeForward(channel, socket), (error: Error) => {
      console.error(`Forward to ${host}:${port} on ${machine}:`, error.message)
      socket.destroy()
    })
  }

  /** Listen at `port` on both loopbacks (`localhost` is either, as the browser resolves it): the port, or why not. */
  async function listen(port: number, accept: (socket: Socket) => void): Promise<{ port: number; servers: Server[] }> {
    const servers: Server[] = []
    const on = (host: string, at: number) => new Promise<number>((resolve, reject) => {
      const server = createServer({ allowHalfOpen: true }, accept)
      server.once('error', reject)
      server.listen(at, host, () => {
        server.off('error', reject)
        server.on('error', (error) => console.error(`Forward at ${host}:${at}:`, error))
        servers.push(server)
        resolve((server.address() as { port: number }).port)
      })
    })
    try {
      const got = await on('127.0.0.1', port)
      // A computer without IPv6 has no ::1 to take; a port taken there is taken.
      await on('::1', got).catch((error: NodeJS.ErrnoException) => { if (error.code !== 'EADDRNOTAVAIL' && error.code !== 'EAFNOSUPPORT') throw error })
      return { port: got, servers }
    } catch (error) {
      for (const server of servers) server.close()
      throw error
    }
  }

  async function forward(machine: string, host: string, port: number) {
    const key = `${machine} ${host} ${port}`
    const existing = held.get(key)
    if (existing) return existing.port
    const servers: Server[] = []
    const opened = (async () => {
      const accept = connection(machine, host, port)
      let last: unknown
      for (let attempt = 0; attempt <= TRIES; attempt++) {
        try {
          const got = await listen(attempt ? 0 : port, accept)
          servers.push(...got.servers)
          return got.port
        } catch (error) {
          // Taken here, or not ours to take (a port below 1024 on Linux): another one.
          const code = (error as NodeJS.ErrnoException).code
          if (code !== 'EADDRINUSE' && code !== 'EACCES') throw error
          last = error
        }
      }
      throw last
    })()
    held.set(key, { port: opened, servers })
    opened.then((here) => {
      if (held.get(key)?.port !== opened) return
      const ports = listening.get(machine) ?? new Map<number, number>()
      ports.set(here, port)
      listening.set(machine, ports)
    }, () => held.delete(key))
    return opened
  }

  return {
    async urlFor(machine, url) {
      const entry = machines().find((m) => m.id === machine)
      if (!entry) throw new RpcError('unknown_machine', `No machine ${machine}`)
      const parsed = new URL(url)
      const host = loopbackOf(parsed.hostname)
      if (!entry.remote || !host || !/^https?:$/.test(parsed.protocol)) return url
      if (!entry.features?.includes(FORWARD)) {
        throw new RpcError('unsupported', `Superego on ${entry.label} can't forward its localhost here: update it to show this page.`)
      }
      const port = Number(parsed.port || (parsed.protocol === 'https:' ? 443 : 80))
      const here = await forward(machine, host, port)
      if (here !== port) parsed.port = String(here)
      // The forward listens on 127.0.0.1 and ::1: a name stays (a dev server may answer by it), an address is one of those.
      if (host !== 'localhost') parsed.hostname = host === '::1' ? '[::1]' : host
      return parsed.toString()
    },
    back(machine, url) {
      const entry = machines().find((m) => m.id === machine)
      const parsed = URL.parse(url)
      // A machine not known here (gone from the list) has nothing of this computer's either.
      if (!entry) return parsed && ownHost(parsed.hostname) ? undefined : url
      if (!entry.remote || !parsed || !/^(https?|wss?):$/.test(parsed.protocol) || !ownHost(parsed.hostname)) return url
      // This computer's own name or address: its forwards listen on loopback only, so nothing there is the machine's.
      if (!loopbackOf(parsed.hostname)) return undefined
      const here = Number(parsed.port || (/^(https|wss):$/.test(parsed.protocol) ? 443 : 80))
      const there = listening.get(machine)?.get(here)
      if (there === undefined) return undefined
      if (there !== here) parsed.port = String(there)
      return parsed.toString()
    },
    ports(machine) {
      return new Map([...listening.get(machine) ?? []].filter(([here, there]) => here !== there))
    },
    close() {
      for (const { servers } of held.values()) for (const server of servers) server.close()
      held.clear()
      listening.clear()
    },
  }
}
