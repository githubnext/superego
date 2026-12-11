// This computer itself, as a web address names it: what another machine's thread must never reach through the app (its
// pages, the agent driving them, their script). Every loopback spelling (`loopbackOf`: `localhost.`, `*.localhost`,
// 127.0.0.0/8, `0.0.0.0`, `[::]`, `[::ffff:127.0.0.1]`…), this computer's own names (its hostname, with and without
// `.local`) and its own addresses (LAN, tailnet, any interface's). One rule, used wherever "local" is decided for another
// machine (forwards.ts's `back`, so pages.ts's `localFor`) and where its pages' requests are let through (web-views.ts).
import { lookup } from 'node:dns/promises'
import { isIP } from 'node:net'
import { hostname, networkInterfaces } from 'node:os'
import { loopbackOf } from '@superegotools/protocol'

/** A host as compared: lower case, without a URL's brackets or a name's trailing dot. */
const bare = (host: string) => host.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '')

/** This computer's own names and addresses now (they change as networks come and go). */
function own(): Set<string> {
  const names = new Set<string>()
  const name = bare(hostname())
  if (name) {
    names.add(name)
    // macOS says `Mikkels-MacBook.local` or `Mikkels-MacBook`, and answers to both on the LAN (Bonjour).
    names.add(name.endsWith('.local') ? name.slice(0, -'.local'.length) : `${name}.local`)
  }
  for (const addresses of Object.values(networkInterfaces())) for (const { address } of addresses ?? []) names.add(bare(address.replace(/%.*$/, '')))
  return names
}

/**
 * Whether a web address's host (`URL.hostname`, or a socket's) is this computer itself, by its spelling: a loopback
 * one, or one of its own names or addresses. A name that merely resolves here is `resolvesHere`'s to find.
 */
export function ownHost(host: string): boolean {
  if (loopbackOf(host)) return true
  const name = bare(host)
  if (!name) return false
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(name)?.[1]
  const names = own()
  return names.has(name) || (mapped !== undefined && names.has(mapped))
}

/** How long a name's answer is kept, so a page's many requests to one host look it up once. */
const RESOLVED_MS = 5_000
const resolved = new Map<string, { here: Promise<boolean>; at: number }>()

/**
 * Whether `host` is this computer, or a name that resolves to it (a DNS name pointed at 127.0.0.1, a tailnet's name for
 * this computer). A name that doesn't resolve isn't (the request fails by itself).
 */
export function resolvesHere(host: string): Promise<boolean> {
  if (ownHost(host)) return Promise.resolve(true)
  const name = bare(host)
  if (!name || isIP(name)) return Promise.resolve(false)
  const kept = resolved.get(name)
  if (kept && Date.now() - kept.at < RESOLVED_MS) return kept.here
  const here = lookup(name, { all: true }).then((answers) => answers.some(({ address }) => ownHost(address)), (error: NodeJS.ErrnoException) => {
    // A name that doesn't resolve reaches nothing, here or elsewhere: the browser's own lookup fails it too.
    if (error.code !== 'ENOTFOUND' && error.code !== 'EAI_AGAIN' && error.code !== 'ENODATA') console.error(`Looking up ${name}:`, error)
    return false
  })
  resolved.set(name, { here, at: Date.now() })
  for (const [key, value] of resolved) if (Date.now() - value.at >= RESOLVED_MS) resolved.delete(key)
  return here
}

/**
 * Whether a request of a page of `machine`'s thread (another machine's), to `url`, would reach this computer itself
 * rather than the machine's (`back`: forwards.ts's, none for this computer's own): by its address, then for a name not loopback by its
 * spelling, by where it resolves. A request that isn't a web one (an artifact's own file) doesn't.
 */
export async function reachesHere(machine: string, url: string, back: (machine: string, url: string) => string | undefined): Promise<boolean> {
  const parsed = URL.parse(url)
  if (!parsed || !/^(https?|wss?):$/.test(parsed.protocol)) return false
  if (back(machine, url) === undefined) return true
  // An address, or a loopback name (its forward): judged by what it says. Any other name, by where it resolves.
  if (loopbackOf(parsed.hostname) || isIP(bare(parsed.hostname))) return false
  return resolvesHere(parsed.hostname)
}
