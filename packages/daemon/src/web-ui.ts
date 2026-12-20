// The other machines' profile and extension UIs a browser's window lets run (Web access), kept here, on the machine
// serving the page, for each device paired with it (web-devices.ts): a browser has no main process to keep them, as the
// desktop app keeps its windows' (ui-allowed.json, the client's UiAllowStore). In `web-ui.json`: per device, the UIs
// allowed and those put off ("Not now"), each for the hash of the sources the window received (the window's own
// hash, never a machine's word). A device unpaired, or expired, takes its list with it.
//
// Allowing is the user's own act in their window: only a web connection's own calls change a device's list, never a
// thread's shell, an extension's dispatch or a call passed on from another machine (handlers.ts).
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { AllowedUi, ProfileRef, WebUiLists } from '@superegotools/protocol'
import { writeQueue } from './write-atomic.ts'

/** Which profile an allowance is of: one of the app's own by name (its folder moves with every update), any other by its folder. */
const allowedAs = (profile: Pick<ProfileRef, 'scope' | 'name' | 'dir'>) => profile.scope === 'app' ? `app:${profile.name}` : profile.dir

export class WebUiAllowed {
  readonly #write: (text: string) => Promise<void>
  #devices: Record<string, WebUiLists>
  readonly #listeners = new Set<(device: string, lists: WebUiLists) => void>()

  constructor(dataDir: string) {
    const path = join(dataDir, 'web-ui.json')
    this.#write = writeQueue(path)
    this.#devices = (() => {
      try { return JSON.parse(readFileSync(path, 'utf8')) as Record<string, WebUiLists> } catch { return {} }
    })()
  }

  /** What `device`'s window allows, and what it put off. */
  lists(device: string): WebUiLists {
    const lists = this.#devices[device]
    return { allowed: [...lists?.allowed ?? []], declined: [...lists?.declined ?? []] }
  }

  /** Allow (or put off) these sources of a machine's profile in `device`'s window, in place of any said before. */
  async set(device: string, entry: Omit<AllowedUi, 'at'>, as: 'allowed' | 'declined') {
    const { allowed, declined } = this.lists(device)
    const other = (a: AllowedUi) => !(a.machine === entry.machine && allowedAs(a.profile) === allowedAs(entry.profile))
    const added: AllowedUi = { machine: entry.machine, profile: entry.profile, hash: entry.hash, files: entry.files, at: Date.now() }
    await this.#save(device, {
      allowed: [...allowed.filter(other), ...as === 'allowed' ? [added] : []],
      declined: [...declined.filter(other), ...as === 'declined' ? [added] : []],
    })
  }

  /** No UI of that profile (without `dir`, none of the machine's) runs in `device`'s window any more, and it asks again. */
  async revoke(device: string, machine: string, dir?: string) {
    const keep = (a: AllowedUi) => !(a.machine === machine && (dir === undefined || a.profile.dir === dir))
    const { allowed, declined } = this.lists(device)
    await this.#save(device, { allowed: allowed.filter(keep), declined: declined.filter(keep) })
  }

  /** A device gone (unpaired, expired): its lists with it. */
  async forget(device: string) {
    if (!this.#devices[device]) return
    await this.#save(device, { allowed: [], declined: [] })
  }

  onChange(listener: (device: string, lists: WebUiLists) => void): () => void {
    this.#listeners.add(listener)
    return () => { this.#listeners.delete(listener) }
  }

  async #save(device: string, lists: WebUiLists) {
    if (JSON.stringify(lists) === JSON.stringify(this.lists(device))) return
    const devices = { ...this.#devices }
    if (lists.allowed.length || lists.declined.length) devices[device] = lists
    else delete devices[device]
    this.#devices = devices
    await this.#write(JSON.stringify(devices, null, 2) + '\n')
    for (const listener of this.#listeners) listener(device, this.lists(device))
  }
}
