// What ⌘U lists (`unreadList`: the one rule for unread, then what else waits on you), where ⌘. goes (the next of
// them, in the sidebar's order), and what the list shows and matches.
import { score, type DeckCard, type MachineEntry, type Selection, type Project, type ThreadInfo } from '@superegotools/app/ui'
import { statusRank, unreadThreads, waitingIn, waitingThreads } from '@superegotools/protocol'

/**
 * Every unread thread in the window's `projects` but the one shown (`selection`: it's being seen), the most pressing
 * first, by the one rule the app icon's count and `<id> unread` use too (the protocol's `unreadThreads`); then those
 * that wait on the user otherwise, seen or not (a decision put to them, a stalled lane: `waitingThreads`), the latest
 * first. Each with its project: what ⌘U lists and ⌘. goes through.
 */
export function unreadList(projects: readonly Project[], selection?: Selection) {
  const all = projects.flatMap((project) => project.threads.map((thread) => ({ machine: project.machine.id, project, thread })))
  return [...unreadThreads(all, selection), ...waitingThreads(all, selection)]
}
import type { Scope } from './shared.ts'

/**
 * The next unread thread after the one shown, in the sidebar's order (in its project only, for `project`), around to
 * the start; never the one shown.
 */
export function nextUnread(projects: Project[], selection: Selection | undefined, scope: Scope): Selection | undefined {
  const project = projects.find((s) => s.machine.id === selection?.machine && s.threads.some((t) => t.id === selection?.thread))
  const key = (machine: string, thread: string) => `${machine}/${thread}`
  const unread = new Set(unreadList(projects, selection).map(({ machine, thread }) => key(machine, thread.id)))
  const order: Selection[] = (scope === 'project' && project ? [project] : projects).flatMap((s) => s.threads.map((thread) => ({ machine: s.machine.id, thread: thread.id })))
  const at = order.findIndex((o) => o.machine === selection?.machine && o.thread === selection.thread)
  for (let step = 1; step <= order.length; step++) {
    const next = order[(at + step + order.length) % order.length]!
    if (unread.has(key(next.machine, next.thread))) return next
  }
  return undefined
}

/** One row of the unread list: a thread, its machine and its project. */
export type Unread = ReturnType<typeof unreadList>[number]

/** The unread threads that match what's typed (in the title, project, machine or status message), in the list's order. */
export function filterUnread(list: readonly Unread[], query: string): readonly Unread[] {
  if (!query.trim()) return list
  return list.filter(({ project, thread }) => score(`${thread.title} ${project.name} ${project.machine.label} ${thread.status.msg ?? ''}`, query) > 0)
}

/** A status message (Markdown, a line or a few) as one short line: its marks and line breaks gone, cut at `max`. */
export function shorten(message: string, max = 120): string {
  const line = message.replace(/[`*_#>|[\]]/g, '').replace(/\s+/g, ' ').trim()
  return line.length > max ? `${line.slice(0, max - 1).trimEnd()}…` : line
}

/** One of Needs you: a card that waits on the user (`card`), or a thread (waiting, failed), with its machine. */
export type Need = { machine: MachineEntry; thread: ThreadInfo; card?: DeckCard }

/**
 * What needs the user, on these machines: the cards that wait on them (`cards`, those not put off: in any project or
 * none), the newest first; then the threads waiting on them (a question, a permission, sign-in) that have none of those
 * cards, and those whose run failed and wasn't looked at since, the most pressing first, then the latest. A quiet
 * thread's failure is its parent's to hear. After them, those where something else waits on the user (a decision put
 * to them, a stalled lane: `waitingIn`) with no such card, the latest first.
 */
export function needsYou(machines: readonly MachineEntry[], threads: Record<string, readonly ThreadInfo[] | undefined>, cards: readonly DeckCard[] = []): Need[] {
  const all = machines.flatMap((machine) => (threads[machine.id] ?? []).map((thread) => ({ machine, thread })))
  const carded = new Set<ThreadInfo>()
  const waiting: Need[] = [...cards].filter((card) => card.waits).sort((a, b) => b.at - a.at).flatMap((card) => {
    const at = all.find(({ machine, thread }) => machine.id === card.machine && thread.id === card.thread)
    if (!at) return []
    carded.add(at.thread)
    return [{ ...at, card }]
  })
  const asks = all
    .filter(({ thread }) => (thread.status.state === 'blocked' && !carded.has(thread)) || (thread.status.state === 'error' && !thread.quiet))
    .sort((a, b) => statusRank(b.thread.status) - statusRank(a.thread.status) || b.thread.activeAt - a.thread.activeAt)
  const others = all
    .filter(({ thread }) => waitingIn(thread) > 0 && !thread.archived && !thread.hidden && !carded.has(thread) && !asks.some((at) => at.thread === thread))
    .sort((a, b) => b.thread.activeAt - a.thread.activeAt)
  return [...waiting, ...asks, ...others]
}
