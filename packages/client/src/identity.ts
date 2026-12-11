import { RpcError, type Hello } from '@superegotools/protocol'

/**
 * Whether the daemon that answered a machine's route may be that machine. `expected` is the identity remembered from
 * the first connection, absent until then; `connected` are the other machines connected now, by label and identity.
 * Throws `duplicate_machine` for a machine already connected another way, `wrong_machine` for a stranger.
 */
export function checkIdentity(hello: Hello, route: { target: string; expected?: string }, connected: { label: string; id: string }[]): void {
  const twin = connected.find((other) => other.id === hello.machine.id)
  if (twin) throw new RpcError('duplicate_machine', `${route.target} is ${twin.label}, which is already connected`)
  if (route.expected && route.expected !== hello.machine.id) {
    throw new RpcError('wrong_machine', `A different machine (${hello.machine.hostname}) answered at ${route.target}`)
  }
}

/**
 * Refuse a daemon answering with this one's own id (`self`): this machine itself, by its hostname; or, by another, one
 * whose data folder was copied from here (a cloned VM, a restored backup), which would be taken for this one wherever
 * machines are told apart by id (projects, a lead's lanes): said, with how to give it one of its own.
 */
export function checkNotSelf(hello: Hello, self: { id: string; hostname: string }, target: string): void {
  if (hello.machine.id !== self.id) return
  if (hello.machine.hostname === self.hostname) throw new RpcError('duplicate_machine', `${target} reaches this machine itself, which doesn't link to itself`)
  throw new RpcError('duplicate_machine', `${target} (${hello.machine.hostname}) has this machine's own id: its Superego data folder was copied from this one`, {
    hint: `On ${hello.machine.hostname}, delete machine-id in its data folder and restart its daemon: it makes one of its own`,
  })
}
