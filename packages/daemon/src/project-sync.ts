// Projects across machines. Each daemon keeps its own projects (projects.ts); this one keeps them in step with every
// machine it reaches (relay.ts) that has `project-sync`: on connecting, and whenever either side's change. A project of
// the same id on both: the newer `updatedAt` is written to the other (its name, icon with its image, settings), and
// each machine's own settings (`machineSettings`) go wherever they're newer, whichever record is. One
// here only, with a remote: offered to the other to join by that remote (`project.join`), and theirs here alike. A
// project a machine no longer has (removed, unjoined) has that machine's own settings emptied on the other. A machine
// that was off catches up when it's reached again. Paths stay each machine's own.
import { PROJECTS, type ProjectRecord } from '@superegotools/protocol'
import { newerMachineSettings, type Projects } from './projects.ts'
import type { Relay } from './relay.ts'

/** Whether two records disagree on what they were unjoined from (that travels whatever's newer). */
const apartDiffers = (a: ProjectRecord, b: ProjectRecord) => JSON.stringify(a.apart ?? []) !== JSON.stringify(b.apart ?? [])

/** Whether a project's record has `machine`'s own settings. */
const named = (record: ProjectRecord, machine: string) => Object.keys(record.machineSettings?.[machine]?.settings ?? {}).length > 0
/**
 * A project's record with `machine`'s own settings emptied, newer than any it had: for a machine that no longer has the
 * project (it was removed or unjoined there), so the others stop naming its lead. Every other field as it was, so
 * joining it changes nothing else.
 */
function emptied({ image: _, ...record }: ProjectRecord, machine: string): ProjectRecord {
  return { ...record, machineSettings: { [machine]: { settings: {}, updatedAt: Date.now() } } }
}

/** A machine that's gone for good (by its daemon's id): its own settings leave the projects, here and wherever they're kept in step. */
export async function forgetMachine(projects: Projects, machine: string): Promise<void> {
  for (const record of await projects.records()) if (named(record, machine)) await projects.join(emptied(record, machine))
}

export function syncProjects(projects: Projects, relay: Pick<Relay, 'entries' | 'watch' | 'call' | 'offers' | 'watchValue'>, report: (problem: string) => void,
  /** Machines that take nothing now, though they're connected: one being put away. In step again once it isn't. */
  leftOut: (machine: string) => boolean = () => false,
): () => void {
  /** The machines whose projects are watched, by id: how to stop. */
  const watching = new Map<string, Promise<(() => void) | undefined>>()
  /** Each machine's reconcile running, and whether it's to run again after. */
  const running = new Map<string, Promise<void>>()
  const again = new Set<string>()
  let closed = false
  const call = (machine: string, id: string, params: Record<string, unknown>) => relay.call(machine, 'action.run', { id, params }, {})
  const label = (machine: string) => relay.entries().find((m) => m.id === machine)?.label ?? machine

  async function reconcile(machine: string) {
    const theirs = await call(machine, 'project.records', {}) as ProjectRecord[]
    const mine = await projects.records()
    // One without `project-machine` keeps no machine's own settings: they'd be offered again each time, never kept.
    const own = relay.offers(machine, 'project-machine')
    const them = relay.entries().find((m) => m.id === machine)?.machine?.id
    for (const m of mine) {
      const t = theirs.find((r) => r.id === m.id)
      if (t ? m.updatedAt > t.updatedAt || apartDiffers(m, t) || (own && newerMachineSettings(m, t)) : m.remote) await call(machine, 'project.join', { project: m })
      // Not a project there any more, yet its settings there are kept here: gone (see `emptied`).
      if (!t && own && them && named(m, them)) await projects.join(emptied(m, them))
    }
    for (const t of theirs) {
      const m = mine.find((r) => r.id === t.id)
      const here = m ? t.updatedAt > m.updatedAt || apartDiffers(m, t) || newerMachineSettings(t, m) ? await projects.join(t) : m : t.remote ? await projects.join(t) : undefined
      if (!here && own && named(t, projects.machine)) await call(machine, 'project.join', { project: emptied(t, projects.machine) })
    }
  }

  /** Reconcile with a machine: one at a time, once more if asked again meanwhile. */
  function sync(machine: string) {
    if (closed || !watching.has(machine) || leftOut(machine)) return
    if (running.has(machine)) { again.add(machine); return }
    const run = reconcile(machine).catch((error: Error) => {
      if (!closed && watching.has(machine) && !leftOut(machine)) report(`Keeping projects in step with ${label(machine)} failed: ${error.message}`)
    }).finally(() => {
      running.delete(machine)
      if (again.delete(machine)) sync(machine)
    })
    running.set(machine, run)
  }

  /** Watch the projects of each connected machine that keeps them in step; stop watching those that went. */
  function follow() {
    if (closed) return
    const connected = new Set(relay.entries().filter((m) => m.id !== 'local' && m.state === 'connected' && relay.offers(m.id, 'project-sync') && !leftOut(m.id)).map((m) => m.id))
    for (const [machine, stop] of watching) {
      if (connected.has(machine)) continue
      watching.delete(machine)
      void stop.then((off) => off?.())
    }
    for (const machine of connected) {
      if (watching.has(machine)) continue
      // Its first value (on watching) reconciles; each change after, again.
      watching.set(machine, relay.watchValue(machine, PROJECTS, () => sync(machine)).catch((error: Error) => {
        report(`Watching ${label(machine)}'s projects failed: ${error.message}`)
        watching.delete(machine)
        return undefined
      }))
    }
  }

  // A change here goes to every machine (a moment later, many at once as one).
  let queued: ReturnType<typeof setTimeout> | undefined
  const offChange = projects.onChange(() => {
    if (queued) return
    queued = setTimeout(() => { queued = undefined; for (const machine of watching.keys()) sync(machine) }, 50)
  })
  const offMachines = relay.watch(() => follow())
  follow()
  return () => {
    closed = true
    if (queued) clearTimeout(queued)
    offChange()
    offMachines()
    for (const stop of watching.values()) void stop.then((off) => off?.())
    watching.clear()
  }
}
