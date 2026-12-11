// A project new to the window (`project.created`, see WindowEvents): one that appears on a machine's PROJECTS value
// after the window first heard it, made there by New project, the command line, an agent, or its repository's
// project file being picked up. One that only came from another of the window's machines (kept in step by id) isn't
// new. `first`: the first project the window's machines ever had, as every window of the app remembers it.
import type { Project } from '@superegotools/protocol'

/** What the window has heard of projects: each machine's ids as last heard, and every id heard on any of them. */
export type HeardProjects = { machines: Map<string, Set<string>>; ids: Set<string> }

export const heardProjects = (): HeardProjects => ({ machines: new Map(), ids: new Set() })

export type ProjectCreated = { machine: string; project: Project; first: boolean }

/**
 * The projects new to the window between what it had heard (`heard`, updated in place) and each machine's projects
 * now (undefined: not heard yet, or the machine's away; it keeps what it had). A machine's first list isn't news.
 * `had`: whether the window's machines ever had a project (every window's record), and `record` to say they have.
 */
export function projectsCreated(heard: HeardProjects, lists: Record<string, readonly Project[] | undefined>, had: boolean, record: () => void): ProjectCreated[] {
  const created: ProjectCreated[] = []
  let any = had
  for (const [machine, list] of Object.entries(lists)) {
    if (!list) continue
    const before = heard.machines.get(machine)
    for (const project of list) {
      if (before && !before.has(project.id) && !heard.ids.has(project.id)) {
        created.push({ machine, project, first: !any })
      }
      heard.ids.add(project.id)
      any = true
    }
    heard.machines.set(machine, new Set(list.map((p) => p.id)))
  }
  if (any && !had) record()
  return created
}
