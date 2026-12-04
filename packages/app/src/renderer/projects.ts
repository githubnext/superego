// Projects as the threads group them: a project is a repository (its main checkout) or a folder on a machine, and
// holds the threads started there, worktrees and all; the machine is a fact about it. What ⌘U and ⌘. (the unread
// extension) and a thread's card walk: every machine's threads by project, newest first, each thread with those it
// started under it. The sidebar's own rows are sidebar/model.ts's; ⌘⇧[ and ⌘⇧] step through its steps (`stepBeside`).
import { useMemo } from 'react'
import { rollup, unreadThreads, waitingThreads, type Status, type ThreadInfo } from '@superego/protocol'
import type { MachineEntry } from '../shared/bridge.ts'

/**
 * What the sidebar steps through (⌘⇧] and ⌘⇧[): the threads its rows go to, top to bottom as it shows them now (a row
 * that starts something rather than showing a thread, or one out of sight, left out). `at`: where the selected thread
 * stands when it isn't listed itself, the index of the one it's under (a project's lane, drawn as part of its
 * conversation's row): down goes past that one, up to it.
 */
export type SidebarSteps = { threads: readonly { machine: string; thread: string }[]; at?: number }

/** A project on a machine, as threads group: its folder, and its threads in order. */
export type Project = {
  /** Unique across machines: the machine and the project's folder. */
  key: string
  machine: MachineEntry
  root: string
  name: string
  /** The project (`Project`) its folder is a path of, if it's one: its id and icon. */
  id?: string
  icon?: string
  /** Newest first, each with those it started under it. */
  threads: ThreadInfo[]
  /** How far in each thread sits, by id: 0, or a level under the thread that started it. */
  depth: Record<string, number>
  /** The newest activity in it, and its most pressing status. */
  activeAt: number
  status: Status
}

export const projectKey = (machine: string, root: string) => `${machine}:${root}`

type At = { machine: string; thread: string } | undefined
const isAt = (at: At, machine: string, thread: string) => at?.machine === machine && at.thread === thread

/**
 * Every unread thread in `projects` but the one shown (`selection`: it's being seen), the most pressing first, by the
 * one rule the app icon's count and `<id> unread` use too (the protocol's `unreadThreads`); then those that wait on
 * the user otherwise, seen or not (a decision put to them, a stalled lane: `waitingThreads`), the latest first. Each
 * with its project: what ⌘U lists and ⌘. goes through.
 */
export function unreadList(projects: Project[], selection?: { machine: string; thread: string }) {
  const all = projects.flatMap((project) => project.threads.map((thread) => ({ machine: project.machine.id, project, thread })))
  return [...unreadThreads(all, selection), ...waitingThreads(all, selection)]
}

/** Every machine's threads, as projects: projects by their first thread, newest first, and the threads in each. */
export function groupProjects(machines: MachineEntry[], threads: Record<string, ThreadInfo[] | undefined>): Project[] {
  const projects = new Map<string, Project>()
  for (const machine of machines) {
    for (const thread of threads[machine.id] ?? []) {
      const root = thread.project.root
      const key = projectKey(machine.id, root)
      const project = projects.get(key) ?? {
        key, machine, root, name: thread.project.name, ...(thread.project.id ? { id: thread.project.id } : {}), ...(thread.project.icon ? { icon: thread.project.icon } : {}),
        threads: [], depth: {}, activeAt: 0, status: { state: 'idle' },
      }
      project.threads.push(thread)
      projects.set(key, project)
    }
  }
  const list = [...projects.values()]
  for (const project of list) {
    Object.assign(project, nest(project.threads.sort((a, b) => b.createdAt - a.createdAt)))
    project.activeAt = Math.max(...project.threads.map((t) => t.activeAt))
    project.status = rollup(project.threads.map((t) => t.status))
  }
  const first = (s: Project) => Math.min(...s.threads.map((t) => t.createdAt))
  return list.sort((a, b) => first(b) - first(a) || a.name.localeCompare(b.name))
}

/**
 * A project's threads with each one a thread started right under it, a level deeper (and its own under it), in the
 * order given otherwise. A thread whose parent isn't among them (archived, hidden like the Superego agent's, or in another project)
 * stands on its own.
 * Given threads already nested, it keeps their order.
 */
export function nest(threads: ThreadInfo[]): Pick<Project, 'threads' | 'depth'> {
  const here = new Set(threads.map((t) => t.id))
  const children = new Map<string, ThreadInfo[]>()
  for (const thread of threads) if (thread.parent && here.has(thread.parent)) children.set(thread.parent, [...children.get(thread.parent) ?? [], thread])
  const out: Pick<Project, 'threads' | 'depth'> = { threads: [], depth: {} }
  const place = (thread: ThreadInfo, depth: number) => {
    if (thread.id in out.depth) return
    out.threads.push(thread)
    out.depth[thread.id] = depth
    for (const child of children.get(thread.id) ?? []) place(child, depth + 1)
  }
  for (const thread of threads) if (!thread.parent || !here.has(thread.parent)) place(thread, 0)
  for (const thread of threads) place(thread, 0) // parents in a loop, none of them first: on their own
  return out
}

/**
 * The thread `by` from `from` in a sidebar's steps (`SidebarSteps`), around
 * at the ends. From a thread not listed: from the one it's under (`steps.at`), down goes past it and up to it; else,
 * as from nothing, the first or the last.
 */
export function stepBeside(steps: SidebarSteps, from: { machine: string; thread: string } | undefined, by: number) {
  const order = steps.threads
  const n = order.length
  if (!n) return undefined
  const at = order.findIndex((o) => isAt(from, o.machine, o.thread))
  if (at >= 0) return order[(((at + by) % n) + n) % n]
  const under = steps.at !== undefined && steps.at >= 0 && steps.at < n ? steps.at : undefined
  if (under !== undefined) return order[(((under + (by > 0 ? by : by + 1)) % n) + n) % n]
  return order[by > 0 ? 0 : n - 1]
}

/** Each machine's threads by project, newest first. */
export function useProjectList(machines: MachineEntry[], threads: Record<string, ThreadInfo[] | undefined>): Project[] {
  return useMemo(() => groupProjects(machines.filter((m) => m.state !== 'disabled'), threads), [machines, threads])
}
