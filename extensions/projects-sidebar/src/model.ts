// The Projects sidebar's rows, worked out from what the machines say: each project (by id, across the machines that
// have a folder of it, this computer first), each machine's lead of it, the one the row shows (the one last used), the
// leads' lanes and the project's other threads; the top-level threads outside any project, for the foot; and the
// folders those ran in, for the empty state. A machine not connected keeps what the window last heard of it, marked
// offline. Then what a row says: the project's unread (the one rule, protocol's `unreadThreads`) and its boards, else
// what its leads and lanes are doing. Pure: the components read the machines and hand it here (tests in test/model.test.ts).
import { rollup, statusShape, unreadThreads, type Project, type StatusShape, type ThreadInfo } from '@superego/protocol'
import { LEAD_PROFILE, LEAD_THREAD } from './shared.ts'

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
  /**
   * The machines it runs on: those with a lead or a thread of it (a folder alone isn't running there), in the machines'
   * order. On more than one, the row lists a line per machine's lead (`several`).
   */
  running: Seat[]
  /** Its leads, a machine's each, in the machines' order. */
  leads: At[]
  /** The lead the row opens (and, on one machine, is): the one last opened (`recent`), else the first reachable; none: no lead anywhere. */
  lead?: At
  /** Its leads' lanes: the threads they started. */
  lanes: ThreadInfo[]
  /** Its other threads (not a lead nor anything under one), newest first: in the order they were started, so they don't move. */
  others: At[]
  /** All its threads, on every machine: its leads, their lanes and anything under them, its others. */
  threads: At[]
  /** A thread of it is the one shown. */
  open: boolean
  /** None of its machines is reachable now: it shows what was last heard, greyed. */
  offline: boolean
  /**
   * No thread of it on any machine, as last heard (whether the window reaches that machine now or not, so it doesn't move
   * as a machine comes and goes): nothing open there. It's listed after the rest, dimmed.
   */
  idle: boolean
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
 * A machine's lead as it starts: the thread shown, top-level on the Lead profile in the project there, while that
 * machine names no lead yet. Lead's claim names it a moment after it starts; meanwhile it's no other thread.
 */
function starting(at: Source['machine'], threads: readonly At[], selection: Picked | undefined): At | undefined {
  if (selection?.machine !== at.id) return undefined
  return threads.find((t) => isAt(selection, t) && !t.thread.parent && t.thread.profile?.name === LEAD_PROFILE)
}

/**
 * The rows, in a stable order (newest project first, or by name; the idle after the rest), and the top-level threads outside any project (a
 * thread started by another is counted with it), most recently active first. `recent`: the lead last opened in each
 * project, which its row opens while there's more than one.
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
      const lead = leadOf(project, machine, mine) ?? starting(machine, mine, selection)
      return {
        id: machine.id, label: machine.label, ...(machine.colour ? { colour: machine.colour } : {}), path: project.paths[0] ?? '',
        online: reachable(machine), ...(lead ? { lead } : {}), family: lead ? family(mine, lead) : [],
      }
    })
    const leads = machines.flatMap((m) => m.lead ? [m.lead] : [])
    const running = machines.filter((m) => m.lead || mine.some((at) => at.machine === m.id))
    const last = recent[project.id]
    const lead = leads.find((l) => isAt(last, l)) ?? leads.find((l) => machines.find((m) => m.id === l.machine)?.online) ?? leads[0]
    const under = new Set(machines.flatMap((m) => m.family))
    const lanes = mine.filter(({ machine, thread }) => leads.some((l) => l.machine === machine && l.thread.id === thread.parent)).map(({ thread }) => thread)
    const others = mine.filter((at) => !under.has(at)).sort((a, b) => b.thread.createdAt - a.thread.createdAt || a.thread.id.localeCompare(b.thread.id))
    return {
      id: project.id, name: project.name, ...(project.icon ? { icon: project.icon } : {}),
      machines, running, leads, ...(lead ? { lead } : {}), lanes, others, threads: mine,
      open: mine.some((at) => isAt(selection, at)),
      offline: !machines.some((m) => m.online),
      idle: mine.length === 0,
      createdAt: project.createdAt,
      activeAt: Math.max(project.updatedAt, ...mine.map(({ thread }) => thread.activeAt)),
    }
  })
  const order = sort === 'name'
    ? (a: ProjectRow, b: ProjectRow) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }) || a.id.localeCompare(b.id)
    : (a: ProjectRow, b: ProjectRow) => b.createdAt - a.createdAt || a.id.localeCompare(b.id)
  // The idle (no thread anywhere, as last heard) after the rest, each group in the order picked.
  rows.sort((a, b) => Number(a.idle) - Number(b.idle) || order(a, b))
  const outside = threads.filter(({ thread }) => !thread.project.id && !thread.parent).sort((a, b) => b.thread.activeAt - a.thread.activeAt)
  return { rows, outside }
}

/**
 * Whether a row lists a line per machine's lead under it: it runs on more than one (a lead or a thread on each). Else
 * the row reads as a project on one machine (`seatOf`), and is its lead.
 */
export const several = (row: ProjectRow) => row.running.length > 1

/**
 * The machine a row on one machine reads as (its chip, where it isn't this computer, and where its empty lead
 * conversation opens): the one it runs on, else the first the window reaches (this computer, with a folder of it here).
 */
export const seatOf = (row: ProjectRow): Seat | undefined => row.running[0] ?? row.machines.find((m) => m.online) ?? row.machines[0]

/** What folds, by project id (and `PINNED`, the Pinned section): a folded project shows its row (and its word) alone. */
export type Folded = ReadonlySet<string>

/** The Pinned section's fold, among the projects' ids. */
export const PINNED = 'pinned'

/** A pinned thread where it is: whether the window reaches its machine, and the project it's in (else its folder's name). */
export type PinnedAt = At & { online: boolean; where: string }

/**
 * The pinned threads (`pins`, the app's: the same as Threads'), in the order they were pinned, across projects and
 * machines: each where it is, on a machine the window doesn't reach as last heard. A pin whose thread isn't listed (yet,
 * or any more) is left out.
 */
export function pinnedRows(sources: readonly Source[], rows: readonly ProjectRow[], pins: readonly Picked[]): PinnedAt[] {
  return pins.flatMap((pin) => {
    const source = sources.find((s) => s.machine.id === pin.machine)
    const thread = source?.threads?.find((t) => t.id === pin.thread)
    if (!source || !thread) return []
    const where = rows.find((row) => row.id === thread.project.id)?.name ?? thread.project.name
    return [{ machine: pin.machine, thread, online: reachable(source.machine), where }]
  })
}

/** The pinned threads the Pinned section shows: folded, only the thread shown, if it's one of them. */
export const shownPinned = (pinned: readonly PinnedAt[], folded: Folded, selection: Picked | undefined) =>
  folded.has(PINNED) ? pinned.filter((at) => isAt(selection, at)) : [...pinned]

/**
 * What a row shows under it: on several machines, a line per machine's lead, then its other threads. Folded, only the
 * thread shown (`selection`), if it's one of those, as Threads keeps the selected thread in sight under a fold.
 */
export function under(row: ProjectRow, folded: Folded, selection: Picked | undefined): { leads: At[]; others: At[] } {
  const leads = several(row) ? row.leads : []
  if (!folded.has(row.id)) return { leads, others: row.others }
  return { leads: leads.filter((at) => isAt(selection, at)), others: row.others.filter((at) => isAt(selection, at)) }
}

/** Whether a row has anything under it to fold. */
export const foldable = (row: ProjectRow) => under(row, new Set(), undefined).leads.length + row.others.length > 0

/**
 * What ⌘⇧] and ⌘⇧[ step through, top to bottom as the sidebar shows it (`View.useSteps`): the pinned threads first
 * (`shownPinned`), then each project's row where it's a lead (on one machine, or folded: the lead it opens), then the
 * lines under it (`under`: its machines' leads, its other threads), every project's; each thread once, a pinned one
 * keeping its place among the pinned, as Threads has it. A row without a lead opens its empty lead conversation, which
 * a step never does; not a machine's offline, nor what a fold hides. A lane, drawn as part of its lead's line, stands
 * under its lead (`at`).
 */
export function sidebarSteps(rows: readonly ProjectRow[], selection: Picked | undefined, folded: Folded = new Set(), pinned: readonly PinnedAt[] = []): { threads: Picked[]; at?: number } {
  const threads: Picked[] = []
  const seen = new Set<string>()
  const key = (at: At) => `${at.machine}/${at.thread.id}`
  let at: number | undefined
  for (const p of shownPinned(pinned, folded, selection)) {
    if (!p.online || seen.has(key(p))) continue
    seen.add(key(p))
    threads.push({ machine: p.machine, thread: p.thread.id })
  }
  for (const row of rows) {
    // A machine offline's threads aren't there to go to: stepping skips them.
    const online = (at: At) => row.machines.some((m) => m.id === at.machine && m.online)
    const shown = under(row, folded, selection)
    const own = row.lead && (!several(row) || folded.has(row.id)) ? [row.lead] : []
    const steps = [...own, ...shown.leads.filter((l) => !own.includes(l)), ...shown.others].filter(online).filter((s) => !seen.has(key(s)))
    if (row.open && !isPinnedAt(pinned, selection) && steps.length && !steps.some((s) => isAt(selection, s))) {
      const above = steps.findIndex((s) => row.machines.some((m) => m.lead === s && m.family.some((f) => isAt(selection, f))))
      at = threads.length + Math.max(0, above)
    }
    for (const s of steps) { seen.add(key(s)); threads.push({ machine: s.machine, thread: s.thread.id }) }
  }
  return at === undefined ? { threads } : { threads, at }
}

/** Whether the thread shown is a pinned one. */
const isPinnedAt = (pinned: readonly PinnedAt[], selection: Picked | undefined) => pinned.some((p) => isAt(selection, p))

/** A name in two letters by the plain rule: a name of words their initials ("old box": "ob"), else its first two. */
function plainInitials(label: string): string {
  const words = label.split(/[\s._-]+/).filter(Boolean)
  return words.length > 1 ? words.slice(0, 2).map((w) => [...w][0]).join('') : [...label.trim()].slice(0, 2).join('')
}

/**
 * A machine's name in two letters, for its chip: a name of words their initials ("old box": "ob"), else its first two.
 * Where that's another of `labels`' too (the window's machines), its first letter and the next one that differs from
 * theirs, so the chips tell them apart: "workbox" and "workstation" are "wb" and "ws".
 */
export function initials(label: string, labels: readonly string[] = []): string {
  const plain = plainInitials(label)
  const lower = (s: string) => s.toLocaleLowerCase()
  const clash = labels.filter((other) => other !== label && lower(plainInitials(other)) === lower(plain))
  if (!clash.length) return plain
  const letters = (s: string) => [...lower(s).replace(/[\s._-]+/g, '')]
  const mine = [...label.replace(/[\s._-]+/g, '')]
  const own = letters(label)
  const theirs = clash.map(letters)
  const at = own.findIndex((c, i) => i > 0 && theirs.every((other) => other[i] !== c))
  return at < 0 ? plain : mine[0]! + mine[at]!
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
 * A row's word: its project's (`wordOf`) over what the machines the window reaches say, the most pressing across its
 * leads. Leads only on machines offline say so, "workbox · offline", as a project only there does: not "new".
 */
export function rowWord(row: ProjectRow, boards: (lead: At) => BoardSays | null | undefined, shown?: Picked): Word {
  const online = (at: At) => row.machines.some((m) => m.id === at.machine && m.online)
  const leads = row.leads.filter(online)
  const away = row.offline ? row.machines : leads.length ? [] : row.machines.filter((m) => m.lead && !m.online)
  if (away.length) return { tone: 'none', text: `${away.map((m) => m.label).join(', ')} · offline` }
  return wordOf({ leads, threads: row.threads.filter(online) }, leads.map(boards), shown)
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
