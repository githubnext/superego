// The Projects sidebar's rows, worked out from what the machines say: each project (by id, across the machines that
// have it), its lead on its first machine (this computer, where it's here), the lead's lanes and the project's other
// threads; the top-level threads outside any project, for the foot; and the folders those ran in, for the empty state.
// Then what a row says: the project's unread (the one rule, protocol's `unreadThreads`) and its board, else what its
// leads and lanes are doing. Pure: the components read the machines and hand it here (tests in test/model.test.ts).
import { rollup, statusShape, unreadThreads, type Project, type StatusShape, type ThreadInfo } from '@superego/protocol'
import { LEAD_THREAD } from './shared.ts'

/**
 * A machine's say: its id and label (and its daemon's id, `machine.id`, as projects name machines), its projects (the
 * `projects` value) and its threads in use.
 */
export type Source = { machine: { id: string; label: string; machine?: { id: string } | undefined }; projects: readonly Project[] | undefined; threads: readonly ThreadInfo[] | undefined }

/** A thread where it is. */
export type At = { machine: string; thread: ThreadInfo }

export type ProjectRow = {
  id: string
  name: string
  icon?: string
  /** The machines it's on, this computer first. */
  machines: { id: string; label: string; path: string }[]
  /** Its lead on its first machine, if it has one there: the thread that machine names (each machine has its own). */
  lead?: At
  /** The lead's lanes: the threads it started. */
  lanes: ThreadInfo[]
  /** Its other threads (not the lead nor anything under it), most recently active first. */
  others: At[]
  /** All its threads, on every machine: its leads, their lanes and anything under them, its others. */
  threads: At[]
  /** A thread of it is the one shown. */
  open: boolean
  createdAt: number
  /** When anything in it last happened. */
  activeAt: number
}

export type Sort = 'created' | 'name'

/**
 * A project's lead on a machine (`at`, the window's id for it): the thread that machine names as its own lead
 * (`machineSettings[<its daemon's id>]`), among the project's threads on it. None: no lead there yet.
 */
export function leadOf(project: Project, at: Source['machine'], threads: readonly At[]): At | undefined {
  const named = at.machine ? project.machineSettings?.[at.machine.id]?.[LEAD_THREAD] : undefined
  if (typeof named !== 'string' || !named) return undefined
  return threads.find(({ machine, thread }) => machine === at.id && thread.id === named)
}

/** `root` and every thread under it (started by it, or by one of those), on its machine. */
function family(threads: readonly At[], root: At): Set<string> {
  const ids = new Set([root.thread.id])
  for (let grew = true; grew;) {
    grew = false
    for (const { machine, thread } of threads) {
      if (machine === root.machine && thread.parent && ids.has(thread.parent) && !ids.has(thread.id)) { ids.add(thread.id); grew = true }
    }
  }
  return ids
}

/**
 * The rows, in a stable order (newest project first, or by name), and the top-level threads outside any project (a
 * thread started by another is counted with it), most recently active first.
 */
export function projectRows(sources: readonly Source[], selection: { machine: string; thread: string } | undefined, sort: Sort): { rows: ProjectRow[]; outside: At[] } {
  const records = new Map<string, { project: Project; machines: ProjectRow['machines']; on: Map<string, { project: Project; machine: Source['machine'] }> }>()
  for (const { machine, projects } of sources) {
    for (const project of projects ?? []) {
      const known = records.get(project.id)
      const here = { id: machine.id, label: machine.label, path: project.paths[0] ?? '' }
      if (known) { known.machines.push(here); known.on.set(machine.id, { project, machine }) }
      else records.set(project.id, { project, machines: [here], on: new Map([[machine.id, { project, machine }]]) })
    }
  }
  const threads: At[] = sources.flatMap(({ machine, threads }) => (threads ?? []).map((thread) => ({ machine: machine.id, thread })))
  const rows = [...records.values()].map(({ project, machines, on }): ProjectRow => {
    const mine = threads.filter(({ thread }) => thread.project.id === project.id)
    machines.sort((a, b) => Number(b.id === 'local') - Number(a.id === 'local'))
    // Its first machine's lead, as that machine's own record of the project names it.
    const home = machines[0] && on.get(machines[0].id)
    const lead = home ? leadOf(home.project, home.machine, mine) : undefined
    const under = lead ? family(mine, lead) : new Set<string>()
    const lanes = lead ? mine.filter(({ machine, thread }) => machine === lead.machine && thread.parent === lead.thread.id).map(({ thread }) => thread) : []
    const others = mine.filter(({ machine, thread }) => !(lead && machine === lead.machine && under.has(thread.id)))
      .sort((a, b) => b.thread.activeAt - a.thread.activeAt)
    return {
      id: project.id, name: project.name, ...(project.icon ? { icon: project.icon } : {}),
      machines,
      ...(lead ? { lead } : {}), lanes, others, threads: mine,
      open: Boolean(selection && mine.some(({ machine, thread }) => machine === selection.machine && thread.id === selection.thread)),
      createdAt: project.createdAt,
      activeAt: Math.max(project.updatedAt, ...mine.map(({ thread }) => thread.activeAt)),
    }
  })
  rows.sort(sort === 'name'
    ? (a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }) || a.id.localeCompare(b.id)
    : (a, b) => b.createdAt - a.createdAt || a.id.localeCompare(b.id))
  const outside = threads.filter(({ thread }) => !thread.project.id && !thread.parent).sort((a, b) => b.thread.activeAt - a.thread.activeAt)
  return { rows, outside }
}

/** The other threads an open project shows before "N more". */
export const OTHERS = 3

const isAt = (selection: { machine: string; thread: string } | undefined, at: At) => selection?.machine === at.machine && selection.thread === at.thread.id

/**
 * The other threads a row shows under it: none while it's closed; open, the first few (`OTHERS`), every one once it's
 * shown `more`, and the selected one wherever it is.
 */
export function shownOthers(row: ProjectRow, more: boolean, selection: { machine: string; thread: string } | undefined): At[] {
  if (!row.open) return []
  if (more) return row.others
  return row.others.filter((other, i) => i < OTHERS || isAt(selection, other))
}

/**
 * What ⌘⇧] and ⌘⇧[ step through, top to bottom as the sidebar shows it (`View.useSteps`): each project's lead (a row
 * without one opens its empty lead conversation, which a step doesn't), and the other threads shown under the open one (`more`: the project
 * showing all of them). A lane, drawn as part of its lead's row, stands under the lead (`at`).
 */
export function sidebarSteps(rows: readonly ProjectRow[], more: string | undefined, selection: { machine: string; thread: string } | undefined): { threads: { machine: string; thread: string }[]; at?: number } {
  const threads: { machine: string; thread: string }[] = []
  let at: number | undefined
  for (const row of rows) {
    if (row.lead) {
      if (row.open && !shownOthers(row, more === row.id, selection).some((o) => isAt(selection, o)) && !isAt(selection, row.lead)) at = threads.length
      threads.push({ machine: row.lead.machine, thread: row.lead.thread.id })
    }
    for (const other of shownOthers(row, more === row.id, selection)) threads.push({ machine: other.machine, thread: other.thread.id })
  }
  return at === undefined ? { threads } : { threads, at }
}

/** The folders threads outside any project ran in, most recently first: what the empty state offers to make a project of. */
export function usedFolders(sources: readonly Source[], most = 5): { machine: string; path: string }[] {
  const seen = new Map<string, { machine: string; path: string; at: number }>()
  for (const { machine, threads } of sources) {
    for (const thread of threads ?? []) {
      if (thread.project.id || thread.parent) continue
      const key = `${machine.id}\u0000${thread.project.root}`
      const at = Math.max(seen.get(key)?.at ?? 0, thread.activeAt)
      seen.set(key, { machine: machine.id, path: thread.project.root, at })
    }
  }
  return [...seen.values()].sort((a, b) => b.at - a.at).slice(0, most).map(({ machine, path }) => ({ machine, path }))
}

/** What the lead's board says of it, as far as the sidebar reads it (Lead's `lead.board`). */
export type BoardSays = { decisions?: { answer?: unknown }[]; stalled?: Record<string, unknown> }

/**
 * What a row says of its project: it needs you, it has news, its lanes are at work, its lead is, it's quiet, or it has
 * no lead yet.
 */
export type Tone = 'blocked' | 'working' | 'done' | 'idle' | 'none'
export type Word = { tone: Tone; text: string }

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`

/** A board waits on the user: a decision without an answer, or a stalled lane. */
const waits = (board: BoardSays | null | undefined) => (board?.decisions ?? []).some((d) => !d.answer) || Object.keys(board?.stalled ?? {}).length > 0

/**
 * What a row says, by the one rule for unread (protocol's `unreadThreads`) over the project's threads (`threads`: its
 * leads, their lanes, its others), the one shown aside: it needs you when anything unread asks or failed, or a lead's
 * board waits on you (`boards`); it has news when anything unread is done. Else its leads' lanes at work, a lead at
 * work, quiet; or no lead yet. A lane is quiet (its lead hears how it ends), so its result or failure is the lead's to
 * report: only its question counts. What's unread stays so until it's seen, wherever: nothing to keep here.
 */
export function wordOf(project: { leads: readonly At[]; threads: readonly At[] }, boards: readonly (BoardSays | null | undefined)[], shown?: { machine: string; thread: string }): Word {
  const unread = unreadThreads(project.threads, shown)
  if (unread.some(({ thread }) => thread.status.state === 'blocked' || thread.status.state === 'error') || boards.some(waits)) return { tone: 'blocked', text: 'needs you' }
  if (unread.length) return { tone: 'done', text: 'has news' }
  const { leads } = project
  if (!leads.length) return { tone: 'none', text: 'no lead yet' }
  const lanes = project.threads.filter(({ machine, thread }) => thread.status.state === 'working' && leads.some((lead) => lead.machine === machine && lead.thread.id === thread.parent)).length
  if (lanes) return { tone: 'working', text: `${plural(lanes, 'lane')} working` }
  if (leads.some(({ thread }) => thread.status.state === 'working')) return { tone: 'working', text: 'working' }
  return { tone: 'idle', text: '' }
}

/**
 * The foot: how many top-level threads are outside any project, how many of those are unread (the one shown aside), and
 * the most pressing one's shape (a question, then a failure, then news).
 */
export function footOf(outside: readonly At[], shown?: { machine: string; thread: string }): { count: number; unread: number; shape?: StatusShape } {
  const unread = unreadThreads(outside, shown)
  return unread.length
    ? { count: outside.length, unread: unread.length, shape: statusShape(rollup(unread.map(({ thread }) => thread.status))) }
    : { count: outside.length, unread: 0 }
}

/** How long ago, briefly (as the Threads sidebar says it): now, 5m, 2h, then the weekday, then the date. */
export function ago(at: number, now = Date.now()): string {
  if (!Number.isFinite(at) || !at) return ''
  const minutes = Math.floor((now - at) / 60_000)
  if (minutes < 1) return 'now'
  if (minutes < 60) return `${minutes}m`
  if (minutes < 24 * 60) return `${Math.floor(minutes / 60)}h`
  const date = new Date(at)
  if (minutes < 6 * 24 * 60) return date.toLocaleDateString(undefined, { weekday: 'short' })
  return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
}

/** A path as the user reads it: their home folder as ~. */
export const homely = (path: string) => path.replace(/^\/(?:Users|home)\/[^/]+(?=\/|$)/, '~')
