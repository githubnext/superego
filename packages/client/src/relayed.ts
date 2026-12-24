// A machine only this computer's daemon links to (an extension's own: `MachineEntry.owner`), as a client has it: what a
// `Link` is for the others, through the daemon. Calls go by `relay.call`, streams by a `relay` channel, and how it stands
// is what the daemon says (`machines.watch`): asleep, it's called all the same, and answered from the copies there.
import { offers, RELAY, RpcError, type Channel, type MachineEntry } from '@superegotools/protocol'
import type { Link } from './link.ts'

/** A machine as its clients call it, whichever way it's reached. */
export type MachineLink = Pick<Link, 'id' | 'label' | 'hello' | 'call' | 'channel' | 'has'> & {
  readonly state: MachineEntry['state']
  entry(): MachineEntry
  stop(): unknown
}

/** Whether a machine's threads can be asked after: linked to, or asleep (or on its way up) or out of reach and answered for by this computer's copies. */
export const answers = ({ state, copied }: Pick<MachineEntry, 'state' | 'copied'>) => state === 'connected' || state === 'asleep' || state === 'waking' || copied === true

export class RelayedLink implements MachineLink {
  readonly id: string
  /** Its daemon says hello to this computer's, not to this client: what it offers is in its entry. */
  readonly hello = undefined
  #home: () => Pick<Link, 'call' | 'channel'> | undefined
  #entry: MachineEntry

  /** `home`: this computer's daemon, now. */
  constructor(home: () => Pick<Link, 'call' | 'channel'> | undefined, entry: MachineEntry) {
    this.id = entry.id
    this.#home = home
    this.#entry = entry
  }

  get label() { return this.#entry.label }
  get state() { return this.#entry.state }
  entry(): MachineEntry { return this.#entry }
  /** What the daemon says of it now. */
  update(entry: MachineEntry) { this.#entry = entry }
  has(feature: string) { return offers(this.#entry, feature) }

  async call(method: string, params: unknown): Promise<unknown> {
    return this.#through().call('relay.call', { machine: this.id, method, params })
  }
  async channel(kind: string, params: unknown): Promise<Channel> {
    return this.#through().channel(RELAY, { machine: this.id, kind, params })
  }
  #through() {
    const home = this.#home()
    if (!home) throw new RpcError('disconnected', "This computer's daemon is not connected")
    return home
  }
  /** Nothing of this client's to let go of: the daemon keeps its link. */
  stop() {}
}
