// What the window last heard of each machine, kept across reloads (in the window's storage, shared by the app's
// windows, by machine id): who answered (its daemon's id, which projects name machines by), its projects, and the
// threads they name as that machine's own (`conversations[<its daemon's id>]`, a project's conversation there; or a
// `machineSettings[<its daemon's id>]` value), not its
// whole list. A machine offline since before the window loaded still shows what it had then (`useMachines`' `machine`,
// `useAllProjects({ offline })`, `useAllThreads`), greyed by whoever lists it.
import type { Project, ThreadInfo } from '@superegotools/protocol'
import { isReadable } from './machine-state.ts'
import type { MachineEntry } from '../shared/bridge.ts'
import { readLocalState, setLocalState } from './local-state.ts'

export type Heard = { machine: { id: string; hostname: string }; projects: Project[]; threads: ThreadInfo[] }

const KEY = 'machines.heard'
const options = { shared: true }

/** What each machine last said, by its id. */
export const readHeard = (): Record<string, Heard> => readLocalState<Record<string, Heard>>(KEY, {}, options)

/** What each machine said, by its id, of `machines` connected now with their projects and threads heard. */
export function heardNow(machines: readonly MachineEntry[], projects: Record<string, Project[] | undefined>, threads: Record<string, ThreadInfo[] | undefined>): Record<string, Heard> {
  const now: Record<string, Heard> = {}
  for (const m of machines) {
    const list = threads[m.id]
    const own = projects[m.id]
    if (isReadable(m) && m.machine && own && list) {
      now[m.id] = { machine: { id: m.machine.id, hostname: m.machine.hostname }, projects: own, threads: namedThreads(own, m.machine.id, list) }
    }
  }
  return now
}

/** A machine as last heard: who answered, when it hasn't since the window loaded (offline). */
export const asHeard = (machine: MachineEntry, heard: Heard | undefined): MachineEntry =>
  machine.machine || !heard?.machine ? machine : { ...machine, machine: heard.machine }

/** The threads among `threads` that `projects` name as the machine's own (`daemon`: its daemon's id). */
export function namedThreads(projects: readonly Project[], daemon: string | undefined, threads: readonly ThreadInfo[]): ThreadInfo[] {
  if (!daemon) return []
  const named = new Set(projects.flatMap((p) => [
    ...p.conversations?.[daemon] ? [p.conversations[daemon]] : [],
    ...Object.values(p.machineSettings?.[daemon] ?? {}).filter((v): v is string => typeof v === 'string'),
  ]))
  return threads.filter((t) => named.has(t.id))
}

/**
 * Keep what each machine in `now` said (by id), and forget machines no longer the window's (`machines`). Unchanged,
 * nothing's written. Answers what's kept now.
 */
export function rememberHeard(kept: Record<string, Heard>, now: Record<string, Heard>, machines: readonly string[]): Record<string, Heard> {
  const next = Object.fromEntries(Object.entries({ ...kept, ...now }).filter(([id]) => machines.includes(id)))
  if (JSON.stringify(next) !== JSON.stringify(kept)) setLocalState(KEY, next, {}, options)
  return next
}
