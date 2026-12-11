// Installed extensions: the user's own, each a folder of `~/.superego/user-extensions` or of a profile source's
// `extensions` (`<name>/`), with a daemon half or an agent part in `daemon.ts` and a UI half in `ui.tsx` (either may be
// left out). Set up for the daemon's life as a bundled extension is: in every thread (loaded on request, unless it says
// otherwise), switched on or off in Settings → Extensions & MCP, left out by a profile's `without`. Its UI is the app's,
// drawn for the threads that have it. Of two of one name, the first root's is used, the other told of as shadowed.
// Loaded again when its files change: as a thread's turn starts (not under a run), or when asked (`extension.reload`).
import { existsSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import type { Extension } from '@earendil-works/pi-durable'
import { INSTALLED_UIS, RpcError, type Json, type ProfileRef } from '@superegotools/protocol'
import type { DaemonExtension } from './extension.ts'
import type { ExtensionHost } from './extension-host.ts'
import type { Host } from './host.ts'
import { hashProfile, loadModule } from './profiles.ts'

/** An installed extension as found: its name (its folder's), its folder and source, and the files of its halves. */
export type InstalledRef = { name: string; dir: string; source?: string; daemon?: string; ui?: string }

/** The first of `names` in `dir` that's a file. */
const first = (dir: string, names: string[]) => names.map((name) => join(dir, name)).find((file) => existsSync(file) && statSync(file).isFile())

/**
 * The installed extensions in `roots`, in order, the first of each name; and those an earlier one shadows. A folder is
 * one when it has a `daemon.ts` or a `ui.tsx` (or `.js`, `.jsx`); its name is its folder's.
 */
export function findInstalled(roots: { dir: string; source?: string }[]): { found: InstalledRef[]; shadowed: { ref: InstalledRef; by: InstalledRef }[] } {
  const found = new Map<string, InstalledRef>()
  const shadowed: { ref: InstalledRef; by: InstalledRef }[] = []
  for (const root of roots) {
    if (!existsSync(root.dir)) continue
    for (const name of readdirSync(root.dir).sort()) {
      const dir = join(root.dir, name)
      if (!/^[a-z][a-z0-9-]*$/.test(name) || !statSync(dir).isDirectory()) continue
      const daemon = first(dir, ['daemon.ts', 'daemon.js'])
      const ui = first(dir, ['ui.tsx', 'ui.ts', 'ui.jsx', 'ui.js'])
      if (!daemon && !ui) continue
      const ref: InstalledRef = { name, dir, ...(root.source ? { source: root.source } : {}), ...(daemon ? { daemon } : {}), ...(ui ? { ui } : {}) }
      const by = found.get(name)
      if (by) shadowed.push({ ref, by })
      else found.set(name, ref)
    }
  }
  return { found: [...found.values()], shadowed }
}

/** What a module of an installed extension's `daemon.ts` exports as default: a daemon half, or an agent part made one. */
function daemonHalf(ref: InstalledRef, exported: unknown): DaemonExtension {
  const value = exported as Partial<DaemonExtension & Extension> | undefined
  if (!value?.name) throw new RpcError('invalid', `${ref.daemon} must export default an extension named ${ref.name}`)
  if (value.name !== ref.name) throw new RpcError('invalid', `${ref.daemon} exports an extension named ${value.name}: an installed extension is named after its folder, ${ref.name}`)
  if (typeof value.setup === 'function') return value as DaemonExtension
  // An agent part alone (defineExtension): given to every thread, as a daemon half that gives only it would.
  const part = value as Extension
  return { name: ref.name, setup: (superego) => { superego.agent(part) } }
}

/** One set up: as found, at what its files hashed to, and how to take it down. */
type Running = { ref: InstalledRef; hash: string; teardown: () => Promise<void> }

export function createInstalledHost(host: Host, extensions: ExtensionHost) {
  const roots = () => host.profileSources.extensionRoots()
  const running = new Map<string, Running>()
  /**
   * Those that failed to set up, at the hash they failed at: not tried again until their files change, or a reload is
   * asked for (one refused for a name a profile's extension had then).
   */
  const failed = new Map<string, string>()
  /** What was said of one shadowing another, so it's said once. */
  let shadowing = ''
  /** One sync at a time, the last after the rest. */
  let syncing: Promise<void> = Promise.resolve()
  /** Whether any thread is mid-run: an installed extension isn't loaded again under it. */
  const busy = () => [...host.mounted.values()].some((m) => m.live?.run)
  /** Those set up now with a UI half: as a window loads it (ProfileRef's `extension`), the app's. */
  const uis = (): ProfileRef[] => [...running.values()].filter(({ ref }) => ref.ui).sort((a, b) => a.ref.name.localeCompare(b.ref.name))
    .map(({ ref }) => ({ scope: 'user', name: ref.name, dir: ref.dir, ...(ref.source ? { source: ref.source } : {}), extension: true }))
  // For the windows (INSTALLED_UIS): told again as they change.
  const setUis = host.values.core(INSTALLED_UIS, [] as Json)
  let uisNow = '[]'
  const publishUis = () => {
    const now = JSON.stringify(uis())
    if (now === uisNow) return
    uisNow = now
    setUis(uis() as unknown as Json)
  }

  async function setUp(ref: InstalledRef, hash: string) {
    const file = ref.daemon ?? join(ref.dir, 'ui')
    let extension: DaemonExtension
    try {
      // One with a UI half alone is known here by its name: its switch, and what a thread goes without.
      extension = ref.daemon ? daemonHalf(ref, (await loadModule(ref.daemon) as { default?: unknown }).default) : { name: ref.name, setup() {} }
    } catch (error) {
      console.error(`Installed extension ${ref.name}: ${(error as Error).message}`)
      extensions.installFailed(file, ref.name, (error as Error).message)
      failed.set(ref.name, hash)
      return
    }
    try {
      const teardown = await extensions.setUpBuiltin(extension, 'installed', file)
      extensions.installFailed(file, ref.name, undefined)
      failed.delete(ref.name)
      running.set(ref.name, { ref, hash, teardown })
    } catch (error) {
      // Told as a failure of it by the extension host (refused, failed or timed out), with why.
      console.error(`Installed extension ${ref.name}: ${(error as Error).message}`)
      failed.set(ref.name, hash)
    }
  }

  /**
   * Set up what's installed as it is now: new ones at once; changed ones taken down and set up again, and gone ones
   * taken down, once no thread is mid-run (one may be using it), unless `force`d (at start, or a reload asked for).
   */
  function sync({ force = false } = {}) {
    const next = syncing.then(async () => {
      if (force) failed.clear()
      const { found, shadowed } = findInstalled(roots())
      const said = shadowed.map(({ ref, by }) => `Installed extension ${ref.name} in ${ref.dir} is shadowed by ${by.dir}: not used`).join('\n')
      if (said && said !== shadowing) console.warn(said)
      shadowing = said
      const hashes = new Map<string, string>()
      for (const ref of found) {
        try { hashes.set(ref.name, await hashProfile(ref.dir)) } catch (error) {
          console.error(`Installed extension ${ref.name}: ${(error as Error).message}`)
          extensions.installFailed(ref.daemon ?? join(ref.dir, 'ui'), ref.name, (error as Error).message)
        }
      }
      const stale = [...running.values()].filter(({ ref, hash }) => {
        const now = found.find((f) => f.name === ref.name)
        return !now || now.dir !== ref.dir || now.daemon !== ref.daemon || hashes.get(ref.name) !== hash
      })
      const wait = stale.length > 0 && busy() && !force
      const fresh = found.filter((ref) => hashes.has(ref.name) && failed.get(ref.name) !== hashes.get(ref.name)
        && (!running.has(ref.name) || (!wait && stale.some((s) => s.ref.name === ref.name))))
      if ((wait || !stale.length) && !fresh.length) return
      for (const { ref, teardown } of wait ? [] : stale) {
        running.delete(ref.name)
        await teardown()
      }
      for (const ref of fresh) await setUp(ref, hashes.get(ref.name)!)
      extensions.registerSwitches()
      host.changed()
      publishUis()
    })
    // What went wrong in one is told as its failure; anything else, logged: a turn goes on with what's set up.
    return syncing = next.catch((error: unknown) => console.error('Installed extensions:', error))
  }

  return {
    sync,
    /** Take every one down, as the daemon closes. */
    async close() {
      await syncing
      for (const { teardown } of running.values()) await teardown()
      running.clear()
    },
    uis,
    /** The one set up from `dir`, if any: its UI, at the hash its files had. */
    at: (dir: string) => [...running.values()].find(({ ref }) => ref.dir === dir),
  }
}

export type InstalledHost = ReturnType<typeof createInstalledHost>
