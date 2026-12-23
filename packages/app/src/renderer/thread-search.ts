// Searching threads: one way for the window, ⌘L's navigator and the phone's drawer alike. A row is searched by where it
// sits and what it's called ("superego login": a project's name, then a thread's title, then a pane's); the matches best
// first (score.ts), by the title alone between equals, the archived after the rest however well they match.
import type { ThreadInfo } from '@superegotools/protocol'
import { isReadable } from './machine-state.ts'
import { call, has } from './client.ts'
import { score } from './score.ts'
import type { MachineEntry } from '../shared/bridge.ts'

/** What a search looks through: its path (the titles it sits under, then its own), and its own title. */
export type Searchable = { path: string; title: string; archived?: boolean }

/** A thread's path: its project's name, then its title. */
export const threadPath = (project: string, title: string) => `${project} ${title}`

/** The rows that match `query`, best first; an empty query matches none. */
export function search<T extends Searchable>(rows: readonly T[], query: string): T[] {
  if (!query.trim()) return []
  return rows.map((row) => ({ row, rank: score(row.path, query), own: score(row.title, query) })).filter(({ rank }) => rank > 0)
    .sort((a, b) => Number(Boolean(a.row.archived)) - Number(Boolean(b.row.archived)) || b.rank - a.rank || b.own - a.own)
    .map(({ row }) => row)
}

/** The archived threads, each machine's (or why it couldn't say). */
export type ArchivedThreads = { threads: { machine: MachineEntry; thread: ThreadInfo }[]; failed: { machine: MachineEntry; message: string }[] }

/** When an archived thread was put away, as near as its machine says: else when it was last active. */
export const archivedWhen = (thread: ThreadInfo) => thread.archivedAt ?? thread.activeAt

/** Newest put away first. */
const byArchived = (a: { thread: ThreadInfo }, b: { thread: ThreadInfo }) => archivedWhen(b.thread) - archivedWhen(a.thread)

/** Each connected machine's answer to `ask`, or why it couldn't (said to the console too). */
async function askEach<T>(machines: readonly MachineEntry[], ask: (machine: MachineEntry) => Promise<T>) {
  return Promise.all(machines.filter(isReadable).map((machine) => ask(machine).then(
    (answer) => ({ machine, answer }),
    (error: unknown) => {
      console.error(`Listing ${machine.label}'s archived threads`, error)
      return { machine, message: error instanceof Error ? error.message : String(error) }
    })))
}

/** Every connected machine's archived threads, the most recently put away first; a machine that fails says so (and to the console). */
export async function listArchived(machines: readonly MachineEntry[]): Promise<ArchivedThreads> {
  const answers = await askEach(machines, (machine) => call<ThreadInfo[]>(machine.id, 'thread.list', { archived: true }))
  return {
    threads: answers.flatMap((a) => 'answer' in a ? a.answer.map((thread) => ({ machine: a.machine, thread })) : []).sort(byArchived),
    failed: answers.flatMap((a) => 'message' in a ? [{ machine: a.machine, message: a.message }] : []),
  }
}

/**
 * The `limit` most recently archived threads across the connected machines, newest put away first, and how many are
 * archived in all (`total`). A machine without `thread-archived` lists all of its own to be cut down here.
 */
export async function listRecentArchived(machines: readonly MachineEntry[], limit: number): Promise<ArchivedThreads & { total: number }> {
  const answers = await askEach(machines, async (machine) => has(machine, 'thread-archived')
    ? call<{ threads: ThreadInfo[]; total: number }>(machine.id, 'thread.archived', { limit })
    : call<ThreadInfo[]>(machine.id, 'thread.list', { archived: true }).then((threads) => ({ threads, total: threads.length })))
  return {
    threads: answers.flatMap((a) => 'answer' in a ? a.answer.threads.map((thread) => ({ machine: a.machine, thread })) : []).sort(byArchived).slice(0, limit),
    failed: answers.flatMap((a) => 'message' in a ? [{ machine: a.machine, message: a.message }] : []),
    total: answers.reduce((sum, a) => sum + ('answer' in a ? a.answer.total : 0), 0),
  }
}
