// A project's empty lead conversation on a machine (a draft: `thread.draft`), as the sidebar and New project open it:
// in the project's folder there, on the Lead profile, named after the project; its screen headed "Lead <project>" (the
// window adds "on <machine>" where that isn't this computer), with a line naming the project's leads on other machines.
// Pure (tests in test/draft.test.ts).
import type { Project, ThreadInfo } from '@superego/protocol'
import { LEAD_PROFILE, LEAD_THREAD } from './shared.ts'

/** A machine as the window has it: its id, label and its daemon's id (`machine.id`), as projects name machines. */
type Machine = { id: string; label: string; machine?: { id: string } | undefined }

/** A lead of the project on another machine: that machine's label, and the lead's title. */
export type OtherLead = { label: string; title: string }

/**
 * The project's leads on machines other than `machine`, as `project` names them (`machineSettings[<daemon id>]`, every
 * machine's in each machine's record), among each machine's threads; a lead the window doesn't have is left out.
 */
export function otherLeads(project: Pick<Project, 'machineSettings'>, machine: string, machines: readonly Machine[], threads: Readonly<Record<string, readonly ThreadInfo[] | undefined>>): OtherLead[] {
  return machines.flatMap((m) => {
    if (m.id === machine || !m.machine) return []
    const named = project.machineSettings?.[m.machine.id]?.[LEAD_THREAD]
    const lead = typeof named === 'string' ? threads[m.id]?.find((t) => t.id === named) : undefined
    return lead ? [{ label: m.label, title: lead.title }] : []
  })
}

/** The line under the heading: each other machine's lead, "workbox's lead: “Load tests”". */
export const leadNote = (others: readonly OtherLead[]) =>
  others.length ? others.map(({ label, title }) => `${label}'s lead: “${title}”`).join(' · ') : undefined

/** A project's empty lead conversation on `machine`: at its first folder there, on the Lead profile, named after it. */
export function leadDraft(machine: string, project: Pick<Project, 'name' | 'paths'>, others: readonly OtherLead[] = []) {
  const cwd = project.paths[0]
  if (!cwd) return undefined
  const note = leadNote(others)
  return { machine, cwd, profile: LEAD_PROFILE, title: project.name, heading: `Lead ${project.name}`, ...(note ? { note } : {}) }
}
