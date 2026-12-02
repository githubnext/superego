// The Projects sidebar's rows, worked out from what the machines say: each project (by id, across the machines that
// have a folder of it, this computer first), each machine's lead of it, the one the row shows (the one last used), the
// leads' lanes and the project's other threads; the top-level threads outside any project, for the foot; and the
// folders those ran in, for the empty state. A machine not connected keeps what the window last heard of it, marked
// offline. Then what a row says: the project's unread (the one rule, protocol's `unreadThreads`) and its boards, else
// what its leads and lanes are doing. Pure: the components read the machines and hand it here (tests in test/model.test.ts).
import { rollup, statusShape, unreadThreads, type Project, type StatusShape, type ThreadInfo } from '@superego/protocol'
import { LEAD_THREAD } from './shared.ts'

/**
 * A machine's say: its id, label and colour (and its daemon's id, `machine.id`, as projects name machines), whether
 * the window reaches it now (`state`, connected unless given), its projects (the `projects` value, the last heard
 * while it's offline) and its threads in use.
 */
export type Source = {
  machine: { id: string; label: string; colour?: number | undefined; state?: string; machine?: { id: string } | undefined }
  projects: readonly Project[] | undefined
  threads: readonly ThreadInfo[] | undefined
}

/** A thread where it is. */
export type At = { machine: string; thread: ThreadInfo }

/** A selection: a thread on a machine. */
export type Picked = { machine: string; thread: string }

/** A machine with a folder of a project: where, whether it's reachable now, and its lead there (with the threads under it). */
export type Seat = {
  id: string
  label: string
  colour?: number
  path: string
  online: boolean
  lead?: At
  /** The lead and every thread under it (its lanes and theirs). */
  family: At[]
}

export type ProjectRow = {
  id: string
  name: string
  icon?: string
  /** The machines with a folder of it, this computer first. */
  machines: Seat[]
  /** Its leads, a machine's each, in the machines' order. */
  leads: At[]
  /** The lead the row shows and opens: the one last opened (`recent`), else the first reachable; none: no lead anywhere. */
  lead?: At
  /** Its leads' lanes: the threads they started. */
  lanes: ThreadInfo[]
  /** Its other threads (not a lead nor anything under one), most recently active first. */
  others: At[]
  /** All its threads, on every machine: its leads, their lanes and anything under them, its others. */
  threads: At[]
  /** A thread of it is the one shown. */
  open: boolean
  /** None of its machines is reachable now: it shows what was last heard, greyed. */
  offline: boolean
  createdAt: number
  /** When anything in it last happened. */
  activeAt: number
}

export type Sort = 'created' | 'name'

/** The lead last opened in each project, by its id (what `recent` holds). */
export type Recent = Readonly<Record<string, Picked>>

const reachable = (machine: Source['machine']) => (machine.state ?? 'connected') === 'connected'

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
function family(threads: readonly At[], root: At): At[] {
  const ids = new Set([root.thread.id])
  for (let grew = true; grew;) {
    grew = false
    for (const { machine, thread } of threads) {
      if (machine === root.machine && thread.parent && ids.has(thread.parent) && !ids.has(thread.id)) { ids.add(thread.id); grew = true }
    }
  }
  return threads.filter(({ machine, thread }) => machine === root.machine && ids.has(thread.id))
}

const isAt = (selection: Picked | undefined, at: At) => selection?.machine === at.machine && selection.thread === at.thread.id

/**
 * The rows, in a stable order (newest project first, or by name), and the top-level threads outside any project (a
 * thread started by another is counted with it), most recently active first. `recent`: the lead last opened in each
 * project, which its row shows while there's more than one.
 */
export function projectRows(sources: readonly Source[], selection: Picked | undefined, sort: Sort, recent: Recent = {}): { rows: ProjectRow[]; outside: At[] } {
  const records = new Map<string, { project: Project; on: { project: Project; machine: Source['machine'] }[] }>()
  for (const { machine, projects } of sources) {
    for (const project of projects ?? []) {
      const known = records.get(project.id)
      // The project as a reachable machine tells it, over one only remembered.
      if (known) { known.on.push({ project, machine }); if (!reachable(known.on[0]!.machine) && reachable(machine)) known.project = project }
      else records.set(project.id, { project, on: [{ project, machine }] })
    }
  }
  const threads: At[] = sources.flatMap(({ machine, threads }) => (threads ?? []).map((thread) => ({ machine: machine.id, thread })))
  const rows = [...records.values()].map(({ project, on }): ProjectRow => {
    const mine = threads.filter(({ thread }) => thread.project.id === project.id)
    on.sort((a, b) => Number(b.machine.id === 'local') - Number(a.machine.id === 'local'))
    // Each machine's lead, as that machine's own record of the project names it.
    const machines = on.map(({ project, machine }): Seat => {
      const lead = leadOf(project, machine, mine)
      return {
        id: machine.id, label: machine.label, ...(machine.colour ? { colour: machine.colour } : {}), path: project.paths[0] ?? '',
        online: reachable(machine), ...(lead ? { lead } : {}), family: lead ? family(mine, lead) : [],
      }
    })
    const leads = machines.flatMap((m) => m.lead ? [m.lead] : [])
    const last = recent[project.id]
    const lead = leads.find((l) => isAt(last, l)) ?? leads.find((l) => machines.find((m) => m.id === l.machine)?.online) ?? leads[0]
    const under = new Set(machines.flatMap((m) => m.family))
    const lanes = mine.filter(({ machine, thread }) => leads.some((l) => l.machine === machine && l.thread.id === thread.parent)).map(({ thread }) => thread)
    const others = mine.filter((at) => !under.has(at)).sort((a, b) => b.thread.activeAt - a.thread.activeAt)
    return {
      id: project.id, name: project.name, ...(project.icon ? { icon: project.icon } : {}),
      machines, leads, ...(lead ? { lead } : {}), lanes, others, threads: mine,
      open: mine.some((at) => isAt(selection, at)),
      offline: !machines.some((m) => m.online),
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

/** Whether a row, open, lists a line per machine (it's on more than one): else the row is its lead, as on one machine. */
export const several = (row: ProjectRow) => row.machines.length > 1

/** The other threads an open project shows before "N more". */
export const OTHERS = 3

/**
 * The other threads a row shows under it: none while it's closed; open, the first few (`OTHERS`), every one once it's
 * shown `more`, and the selected one wherever it is.
 */
export function shownOthers(row: ProjectRow, more: boolean, selection: Picked | undefined): At[] {
  if (!row.open) return []
  if (more) return row.others
  return row.others.filter((other, i) => i < OTHERS || isAt(selection, other))
}

/**
 * The leads a row lists as threads to go to: open on several machines, each machine's (a machine without one has a line
 * that opens its empty lead conversation, which isn't a thread); else the one it shows.
 */
export const shownLeads = (row: ProjectRow): At[] => row.open && several(row) ? row.leads : row.lead ? [row.lead] : []

/**
 * What ⌘⇧] and ⌘⇧[ step through, top to bottom as the sidebar shows it (`View.useSteps`): each project's lead, or open
 * on several machines each machine's (a row without one opens its empty lead conversation, which a step never does),
 * and the other threads shown under the open one (`more`: the project showing all of them). A lane, drawn as part of
 * its lead's row, stands under its lead (`at`); another thread of the open project not shown, under its first lead.
 */
export function sidebarSteps(rows: readonly ProjectRow[], more: string | undefined, selection: Picked | undefined): { threads: Picked[]; at?: number } {
  const threads: Picked[] = []
  let at: number | undefined
  for (const row of rows) {
    const leads = shownLeads(row)
    const others = shownOthers(row, more === row.id, selection)
    if (row.open && leads.length && ![...leads, ...others].some((s) => isAt(selection, s))) {
      const above = leads.findIndex((lead) => row.machines.some((m) => m.lead === lead && m.family.some((f) => isAt(selection, f))))
      at = threads.length + Math.max(0, above)
    }
    for (const s of [...leads, ...others]) threads.push({ machine: s.machine, thread: s.thread.id })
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
 * What a row says of its project: it needs you, it has news, its lanes are at work, its lead is, it's quiet, or it's
 * new (no lead anywhere yet).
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
 * work, quiet; or new, no lead yet. A lane is quiet (its lead hears how it ends), so its result or failure is the lead's to
 * report: only its question counts. What's unread stays so until it's seen, wherever: nothing to keep here.
 */
export function wordOf(project: { leads: readonly At[]; threads: readonly At[] }, boards: readonly (BoardSays | null | undefined)[], shown?: Picked): Word {
  const unread = unreadThreads(project.threads, shown)
  if (unread.some(({ thread }) => thread.status.state === 'blocked' || thread.status.state === 'error') || boards.some(waits)) return { tone: 'blocked', text: 'needs you' }
  if (unread.length) return { tone: 'done', text: 'has news' }
  const { leads } = project
  if (!leads.length) return { tone: 'none', text: 'new' }
  const lanes = project.threads.filter(({ machine, thread }) => thread.status.state === 'working' && leads.some((lead) => lead.machine === machine && lead.thread.id === thread.parent)).length
  if (lanes) return { tone: 'working', text: `${plural(lanes, 'lane')} working` }
  if (leads.some(({ thread }) => thread.status.state === 'working')) return { tone: 'working', text: 'working' }
  return { tone: 'idle', text: '' }
}

/**
 * The foot: how many top-level threads are outside any project, how many of those are unread (the one shown aside), and
 * the most pressing one's shape (a question, then a failure, then news).
 */
export function footOf(outside: readonly At[], shown?: Picked): { count: number; unread: number; shape?: StatusShape } {
  const unread = unreadThreads(outside, shown)
  return unread.length
    ? { count: outside.length, unread: unread.length, shape: statusShape(rollup(unread.map(({ thread }) => thread.status))) }
    : { count: outside.length, unread: 0 }
}

/** The foot's words for the threads outside projects, short for a narrow sidebar: "1 thread outside projects", "8 outside projects". */
export const outsideWords = (count: number) => count === 1 ? '1 thread outside projects' : `${count} outside projects`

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
