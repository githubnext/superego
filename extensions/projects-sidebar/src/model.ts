// The Projects sidebar's rows, worked out from what the machines say: each project (by id, across the machines that
// have it), its lead, the lead's lanes and the project's other threads; the open threads outside any project, for the
// foot; and the folders those ran in, for the empty state. Then what a row says of its lead, and what stays said until
// the project is opened. Pure: the components read the machines and hand it here (tests in test/model.test.ts).
import type { Project, Status, ThreadInfo } from '@superego/protocol'
import { LEAD_PROFILE, LEAD_THREAD } from './shared.ts'

/** A machine's say: its id and label, its projects (the `projects` value) and its threads in use. */
export type Source = { machine: { id: string; label: string }; projects: readonly Project[] | undefined; threads: readonly ThreadInfo[] | undefined }

/** A thread where it is. */
export type At = { machine: string; thread: ThreadInfo }

export type ProjectRow = {
  id: string
  name: string
  icon?: string
  /** The machines it's on, this computer first. */
  machines: { id: string; label: string; path: string }[]
  /** Its lead, if it has one. */
  lead?: At
  /** The lead's lanes: the threads it started. */
  lanes: ThreadInfo[]
  /** Its other threads (not the lead nor anything under it), most recently active first. */
  others: At[]
  /** A thread of it is the one shown. */
  open: boolean
  createdAt: number
  /** When anything in it last happened. */
  activeAt: number
}

export type Sort = 'created' | 'name'

/** The threads of a project's on each machine, and the thread its lead is: the one it names, else its newest top-level Lead. */
export function leadOf(named: string | undefined, threads: readonly At[]): At | undefined {
  const byName = named ? threads.find(({ thread }) => thread.id === named) : undefined
  if (byName) return byName
  return threads.filter(({ thread }) => !thread.parent && thread.profile?.name === LEAD_PROFILE)
    .sort((a, b) => b.thread.createdAt - a.thread.createdAt)[0]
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

/** The rows, in a stable order (newest project first, or by name), and how many open threads are outside any project. */
export function projectRows(sources: readonly Source[], selection: { machine: string; thread: string } | undefined, sort: Sort): { rows: ProjectRow[]; outside: number } {
  const records = new Map<string, { project: Project; machines: ProjectRow['machines'] }>()
  for (const { machine, projects } of sources) {
    for (const project of projects ?? []) {
      const known = records.get(project.id)
      const here = { id: machine.id, label: machine.label, path: project.paths[0] ?? '' }
      if (known) known.machines.push(here)
      else records.set(project.id, { project, machines: [here] })
    }
  }
  const threads: At[] = sources.flatMap(({ machine, threads }) => (threads ?? []).map((thread) => ({ machine: machine.id, thread })))
  const rows = [...records.values()].map(({ project, machines }): ProjectRow => {
    const mine = threads.filter(({ thread }) => thread.project.id === project.id)
    const named = sources.map((s) => s.projects?.find((p) => p.id === project.id)?.settings[LEAD_THREAD]).find((v): v is string => typeof v === 'string' && v !== '')
    const lead = leadOf(named, mine)
    const under = lead ? family(mine, lead) : new Set<string>()
    const lanes = lead ? mine.filter(({ machine, thread }) => machine === lead.machine && thread.parent === lead.thread.id).map(({ thread }) => thread) : []
    const others = mine.filter(({ machine, thread }) => !(lead && machine === lead.machine && under.has(thread.id)))
      .sort((a, b) => b.thread.activeAt - a.thread.activeAt)
    return {
      id: project.id, name: project.name, ...(project.icon ? { icon: project.icon } : {}),
      machines: machines.sort((a, b) => Number(b.id === 'local') - Number(a.id === 'local')),
      ...(lead ? { lead } : {}), lanes, others,
      open: Boolean(selection && mine.some(({ machine, thread }) => machine === selection.machine && thread.id === selection.thread)),
      createdAt: project.createdAt,
      activeAt: Math.max(project.updatedAt, ...mine.map(({ thread }) => thread.activeAt)),
    }
  })
  rows.sort(sort === 'name'
    ? (a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }) || a.id.localeCompare(b.id)
    : (a, b) => b.createdAt - a.createdAt || a.id.localeCompare(b.id))
  const outside = threads.filter(({ thread }) => !thread.project.id).length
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
 * without one starts one, which a step doesn't), and the other threads shown under the open one (`more`: the project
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
 * What a row says of its lead: it needs you (it asks, or a lane does, or its board has a decision, a stall or a
 * failure), its lanes are at work, it's at work, it has news (an answer you haven't seen), it's quiet, or there's none.
 */
export type Tone = 'blocked' | 'working' | 'done' | 'idle' | 'none'
export type Word = { tone: Tone; text: string }

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`

export function toneOf(lead: ThreadInfo | undefined, lanes: readonly ThreadInfo[], asks: number, board: BoardSays | null | undefined): Word {
  if (!lead) return { tone: 'none', text: 'no lead yet' }
  const state = (s: Status['state']) => (t: ThreadInfo) => t.status.state === s
  const asking = asks > 0 || state('blocked')(lead) || state('error')(lead) || lanes.some(state('blocked')) || lanes.some(state('error')) ||
    (board?.decisions ?? []).some((d) => !d.answer) || Object.keys(board?.stalled ?? {}).length > 0
  if (asking) return { tone: 'blocked', text: 'needs you' }
  const working = lanes.filter(state('working')).length
  if (working) return { tone: 'working', text: `${plural(working, 'lane')} working` }
  if (state('working')(lead)) return { tone: 'working', text: 'working' }
  if (state('done')(lead)) return { tone: 'done', text: 'has news' }
  return { tone: 'idle', text: '' }
}

/** What stays said of a project until it's opened, by its id: it needed you, or had news. */
export type Kept = Record<string, 'blocked' | 'done'>

/** What's kept after a row is seen saying `tone`: forgotten once it's open; else the most pressing it has said. */
export function keep(kept: Kept, id: string, open: boolean, tone: Tone): Kept {
  const was = kept[id]
  if (open) {
    if (!was) return kept
    const { [id]: _, ...rest } = kept
    return rest
  }
  const now = tone === 'blocked' || (tone === 'done' && was !== 'blocked') ? tone : was
  return now === was || !now ? kept : { ...kept, [id]: now }
}

/** The word a row shows: what's kept until it's opened, over what its lead says now, at work in between. */
export function shown(word: Word, kept: Kept[string] | undefined): Word {
  if (word.tone === 'blocked' || kept === 'blocked') return { tone: 'blocked', text: 'needs you' }
  if (word.tone === 'working') return word
  if (word.tone === 'done' || kept === 'done') return { tone: 'done', text: 'has news' }
  return word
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
