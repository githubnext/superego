// The window's projects (`useProjects().projects`, a window action's `c.projects`) as the tests give them: each
// machine's threads by folder, in the order given (the window's own order, newest first, is its business).
import type { MachineEntry, Project } from '@superegotools/app/ui'
import type { ThreadInfo } from '@superegotools/protocol'

export function projectsOf(machines: readonly MachineEntry[], threads: Record<string, readonly ThreadInfo[]>): Project[] {
  const projects = new Map<string, Project>()
  for (const machine of machines) {
    for (const thread of threads[machine.id] ?? []) {
      const key = `${machine.id}:${thread.project.root}`
      const project = projects.get(key) ?? { key, machine, root: thread.project.root, name: thread.project.name, threads: [], depth: {}, activeAt: 0, status: { state: 'idle' } }
      project.threads.push(thread)
      project.depth[thread.id] = 0
      project.activeAt = Math.max(project.activeAt, thread.activeAt)
      projects.set(key, project)
    }
  }
  return [...projects.values()]
}
