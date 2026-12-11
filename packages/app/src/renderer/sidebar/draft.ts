// A project's empty conversation on a machine (a draft: `thread.draft`), as the sidebar and New project open it: in
// the project's folder there, on the conversation's profile, named after the project; its screen headed with the
// project's name (the window adds "on <machine>" where that isn't this computer), with a line naming the project's
// conversations on other machines. Pure (tests in test/sidebar-draft.test.ts).
import type { Project, ThreadInfo } from '@superegotools/protocol'
import { conversationOn } from './conversation.ts'

/** A machine as the window has it: its id, label and its daemon (`machine`: its id, as projects name machines, and hostname). */
type Machine = { id: string; label: string; machine?: { id: string; hostname?: string } | undefined }

/**
 * A machine by a name another machine's screen can say: this computer by its hostname (less `.local`), as the window
 * labels it "This computer", which read on workbox's draft would mean workbox; another by its label.
 */
export const machineName = (m: Machine) =>
  m.id === 'local' && m.machine?.hostname ? m.machine.hostname.replace(/\.(local|localdomain|lan|home)$/i, '') : m.label

/** The project's conversation on another machine: that machine's name (`machineName`), and the conversation's title. */
export type OtherLead = { label: string; title: string }

/**
 * The project's conversations on machines other than `machine`, as `project` names them (`conversationOn`, every
 * machine's in each machine's record), among each machine's threads; one the window doesn't have is left out.
 */
export function otherLeads(project: Pick<Project, 'conversations'>, machine: string, machines: readonly Machine[], threads: Readonly<Record<string, readonly ThreadInfo[] | undefined>>): OtherLead[] {
  return machines.flatMap((m) => {
    if (m.id === machine || !m.machine) return []
    const named = conversationOn(project, m.machine.id)
    const lead = named ? threads[m.id]?.find((t) => t.id === named) : undefined
    return lead ? [{ label: machineName(m), title: lead.title }] : []
  })
}

/** The line under the heading: each other machine's conversation, "On workbox: “Load tests”". */
export const leadNote = (others: readonly OtherLead[]) =>
  others.length ? others.map(({ label, title }) => `On ${label}: “${title}”`).join(' · ') : undefined

/**
 * A project's empty conversation on `machine`: at its first folder there, on its conversation profile (none: the
 * project's default), named after it; marked `conversation`, so the thread it starts is the project's (no other draft
 * makes one: ⌘N in the project starts a thread like any).
 */
export function leadDraft(machine: string, project: Pick<Project, 'name' | 'paths' | 'conversationProfile'>, others: readonly OtherLead[] = []) {
  const cwd = project.paths[0]
  if (!cwd) return undefined
  const note = leadNote(others)
  const profile = project.conversationProfile
  return { machine, cwd, ...(profile ? { profile } : {}), title: project.name, heading: project.name, ...(note ? { note } : {}), conversation: true }
}
