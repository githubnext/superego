// A project's pinned panes (`ProjectRecord.pins`, the same on every machine): read from whichever machine heard of the
// latest change, pinned from a pane's ··· (Pin to project, while a project's page shows them: Project pages'), and
// opened from that page beside the project's conversation (else its newest thread at the top level on a machine the
// window reaches), as a pane of their kind with their params. The pins are the core's; the page that shows them isn't.
import type { Pane, Project, ProjectPin, ThreadInfo } from '@superegotools/protocol'
import type { MachineEntry } from '../shared/bridge.ts'
import { focusColumn } from './focus.ts'
import { paneKind } from './lookups.ts'
import { useRegistry, type Registry } from './registry.tsx'
import { useAllProjects } from './state.tsx'
import type { At, ProjectRow } from './sidebar/model.ts'

/** The project as each machine has it, the record whose pins are newest: the one changed last (pins travel with it). */
export function newestRecord(records: readonly (Project | undefined)[]): Project | undefined {
  return records.reduce<Project | undefined>((best, p) => p && (!best || p.updatedAt > best.updatedAt) ? p : best, undefined)
}

/**
 * The thread a project's pins open beside: its conversation (the one its row opens, else any machine's) on a machine
 * the window reaches, else its newest thread at the top level there. With a machine specified, never look elsewhere.
 */
export function pinTarget(row: ProjectRow, machine?: string): At | undefined {
  const online = (at: At | undefined) => Boolean(at && (machine === undefined || at.machine === machine) && row.machines.some((m) => m.id === at.machine && m.online))
  if (online(row.lead)) return row.lead
  const lead = row.leads.find(online)
  if (lead) return lead
  return row.threads.filter((at) => online(at) && !at.thread.parent && !at.thread.parentAt).sort((a, b) => b.thread.activeAt - a.thread.activeAt)[0]
}

/** A pin's title: its own (the pane's, as pinned), else its kind's for its params (a page's host, a file's name), else its kind. */
export function pinTitle(registry: Registry, pin: ProjectPin, where?: { machine: string; thread: At['thread'] }): string {
  if (pin.title) return pin.title
  const kind = where ? paneKind(registry, pin.kind, where) : registry.panes.find((p) => p.kind === pin.kind)
  const pane: Pane = { id: pin.id, kind: pin.kind, ...(pin.params !== undefined ? { params: pin.params } : {}) }
  const named = typeof kind?.title === 'function' ? kind.title(pane) : kind?.title
  return named || pin.kind
}

/** A pin's icon: its kind's (as its tab in the strip has it), if it has one. */
export function pinIcon(registry: Registry, kind: string, where?: { machine: string; thread: At['thread'] }) {
  return (where ? paneKind(registry, kind, where) : undefined)?.icon ?? registry.panes.find((p) => p.kind === kind && p.icon)?.icon
}

/**
 * Open a pin beside `at`: that thread shown, the pane opened there (or the one showing the same brought forward) and
 * given the keyboard.
 */
export async function openPin(dispatch: Registry['router']['dispatch'], select: (at: { machine: string; thread: string }) => void, at: At, pin: ProjectPin) {
  select({ machine: at.machine, thread: at.thread.id })
  const options = { machine: at.machine, source: 'project page' }
  const pane = await dispatch('pane.open', { thread: at.thread.id, kind: pin.kind, ...(pin.params !== undefined ? { params: pin.params } : {}), ...(pin.title ? { title: pin.title } : {}) }, options) as Pane
  await dispatch('pane.focus', { thread: at.thread.id, pane: pane.id }, options)
  focusColumn(pane.id)
}

/**
 * Pin a pane of a thread's to its project, on the thread's machine (the others take it from there): its kind and params,
 * and its title where the pane has one of its own (else its kind names it, as it would open).
 */
export function pinPane(dispatch: Registry['router']['dispatch'], machine: MachineEntry | string, project: string, pane: Pane) {
  return dispatch('project.pin', {
    id: project, kind: pane.kind, ...(pane.params !== undefined ? { params: pane.params } : {}), ...(pane.title ? { title: pane.title } : {}),
  }, { machine: typeof machine === 'string' ? machine : machine.id, source: 'pane menu' }) as Promise<Project>
}

/** Whether two panes show the same thing: the same kind, with the same params (as `pane.open` and `project.pin` tell). */
export const samePane = (a: { kind: string; params?: unknown }, b: { kind: string; params?: unknown }) =>
  a.kind === b.kind && JSON.stringify(a.params ?? null) === JSON.stringify(b.params ?? null)

/**
 * A thread's panes as its project's pins see them: for a pane, its pin if it's pinned, and pinning or unpinning it
 * (on the thread's machine); undefined for a thread in no project, one its machine doesn't list, or while no project's
 * page shows pins (`shown` false: none claimed, `superego.projectPage`).
 */
export function useProjectPinning(machine: string, thread: ThreadInfo, shown = true) {
  const records = useAllProjects()
  const dispatch = useRegistry().router.dispatch
  const id = thread.project.id
  if (!shown || !id || !records[machine]?.some((p) => p.id === id)) return undefined
  const pins = newestRecord(Object.values(records).map((list) => list?.find((p) => p.id === id)))?.pins ?? []
  return (pane: Pane) => {
    const pinned = pins.find((pin) => samePane(pin, pane))
    const toggle = () => (pinned
      ? dispatch('project.unpin', { id, pin: pinned.id }, { machine, source: 'pane menu' })
      : pinPane(dispatch, machine, id, pane)
    ).catch((error: unknown) => console.error(`${pinned ? 'Unpinning' : 'Pinning'} ${pane.kind} ${pinned ? 'from' : 'to'} ${thread.project.name}`, error))
    return { pinned: Boolean(pinned), toggle }
  }
}
