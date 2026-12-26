// The sidebar's rows, worked out from what the machines say: each project (by id, across the machines that have a
// folder of it, this computer first), each machine's conversation of it (its lead, in the code: the thread the row
// opens), the one the row shows (the one last used), the leads' lanes and the project's other threads, each thread
// with those it started under it (in the project of the one that started it, wherever it works: a lane in a folder of
// no project, or another's, is its lead's); the top-level threads outside any project, Superego's, for the foot; and
// the folders those ran in, for the empty state. A machine not connected keeps what the window last heard of it, marked
// offline. Then what a row says: the project's unread (the one rule, protocol's `unreadThreads`) and what waits on the
// user in its threads (`facts.waiting`), else what its leads and lanes are doing. Pure: the components read the machines and hand it here (tests in
// test/sidebar-model.test.ts).
import { isStart, rollup, statusShape, unreadThreads, waitingIn, type Project, type StatusShape, type ThreadInfo } from '@superegotools/protocol'
import { isReadable } from '../machine-state.ts'
import type { MachineEntry } from '../../shared/bridge.ts'
import { conversationOn } from './conversation.ts'

/**
 * A machine's say: its id, label and colour (and its daemon's id, `machine.id`, as projects name machines), whether
 * the window reaches it now (`state`, connected unless given), its projects (the `projects` value, the last heard
 * while it's offline) and its threads in use. One that belongs to a thread (`thread`: a cloud VM made for it) is no
 * place the project runs, only where that thread is.
 */
export type Source = {
  machine: { id: string; label: string; colour?: number | undefined; state?: string; signIn?: boolean; machine?: { id: string } | undefined; thread?: string | undefined }
  projects: readonly Project[] | undefined
  threads: readonly ThreadInfo[] | undefined
}

/**
 * A thread where it is. `parent`: the key (`machine/thread`, as `keyOf`) of the thread that started it, wherever that
 * is: on its machine (`thread.parent`), or on another the window reaches (`thread.parentAt`, a lead's lane there).
 * Worked out by `projectRows`; absent, `parentOf` reads `thread.parent` alone. `offline`: the window doesn't reach its
 * machine now, asleep or not (one that sleeps is reached: its threads are read from here).
 */
export type At = { machine: string; thread: ThreadInfo; parent?: string; offline?: true }

/** A selection: a thread on a machine. */
export type Picked = { machine: string; thread: string }

/** A machine with a folder of a project: where, whether it's reachable now, and its lead there (with the threads under it). */
export type Seat = {
  id: string
  label: string
  colour?: number
  path: string
  online: boolean
  signIn?: boolean
  /** The profile a conversation of it starts on there, as that machine works it out; none: the project's default. */
  conversationProfile?: string
  lead?: At
  /** The lead and every thread under it (its lanes and theirs, on any machine: a lane it started on another, too). */
  family: At[]
}

export type ProjectRow = {
  id: string
  name: string
  icon?: string
  /** The machines with a folder of it, this computer first. */
  machines: Seat[]
  /**
   * The machines it runs on: those with a lead or a thread of it on top (a folder alone isn't running there, nor a lane
   * another machine's lead started there: that runs for the lead), in the machines' order. On more than one, the row
   * lists a line per machine's lead (`several`).
   */
  running: Seat[]
  /** Its leads, a machine's each, in the machines' order. */
  leads: At[]
  /** The lead the row opens (and, on one machine, is): the one last opened (`recent`), else the first reachable; none: no lead anywhere. */
  lead?: At
  /** Its leads' lanes: the threads they started, on their machines or another (`parentAt`). */
  lanes: ThreadInfo[]
  /**
   * Its other threads (not a lead, nor started by another of its threads, on any machine), newest first: in the order they were
   * started, so they don't move.
   */
  others: At[]
  /** The threads each of its threads started (a lead its lanes), by `machine/thread`, newest first as `others`. */
  children: ReadonlyMap<string, At[]>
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
  /** You pinned it (`pins`): it's listed first, with the others pinned, in the order they were pinned. */
  pinned: boolean
  createdAt: number
  /** When anything in it last happened. */
  activeAt: number
}

export type Sort = 'created' | 'name'

/** The lead last opened in each project, by its id (what `recent` holds). */
export type Recent = Readonly<Record<string, Picked>>

const reachable = (machine: Source['machine']) => machine.state === undefined || isReadable(machine as { state: MachineEntry['state'] })

/**
 * A project's lead on a machine (`at`, the window's id for it): the thread that machine names as the project's
 * conversation there (`conversationOn`, by its daemon's id), among the project's threads on it. None: not started there.
 */
export function leadOf(project: Project, at: Source['machine'], threads: readonly At[]): At | undefined {
  const named = at.machine ? conversationOn(project, at.machine.id) : undefined
  if (!named) return undefined
  return threads.find(({ machine, thread }) => machine === at.id && thread.id === named)
}

/** A thread's key: its machine and id. */
export const keyOf = (at: At) => `${at.machine}/${at.thread.id}`

/** The key of the thread that started this one (`At.parent`, else its own machine's `thread.parent`), if one did. */
export const parentOf = (at: At): string | undefined => at.parent ?? (at.thread.parent ? `${at.machine}/${at.thread.parent}` : undefined)

/**
 * Each thread where it is, with its parent's key (`At.parent`): its own machine's `parent`, else the window's machine
 * whose daemon `parentAt` names. A machine the window doesn't know: none, it stands on its own where it is.
 */
function placed(sources: readonly Source[]): At[] {
  const byDaemon = new Map(sources.flatMap(({ machine }) => machine.machine ? [[machine.machine.id, machine.id] as const] : []))
  // An archived thread isn't the machine's to list; one that comes anyway (the selected one) isn't the sidebar's.
  return sources.flatMap(({ machine, threads }) => (threads ?? []).filter((thread) => !thread.archived).map((thread): At => {
    const far = thread.parentAt && byDaemon.get(thread.parentAt.machine)
    const parent = thread.parent ? `${machine.id}/${thread.parent}` : far ? `${far}/${thread.parentAt!.thread}` : undefined
    return { machine: machine.id, thread, ...(parent ? { parent } : {}), ...(reachable(machine) ? {} : { offline: true as const }) }
  }))
}

/**
 * The project each thread is listed in, by its key: the one of the thread its line of parents starts from (a lead's
 * lane is its lead's, wherever it works: in another folder, in no project, in another project), else its own. A
 * thread whose parent isn't listed (archived, on a machine the window doesn't know) or that's in a loop of parents
 * stands where it is.
 */
function projectsOf(threads: readonly At[]): Map<string, string | undefined> {
  const byKey = new Map(threads.map((at) => [keyOf(at), at]))
  const found = new Map<string, string | undefined>()
  const of = (at: At, seen: Set<string>): string | undefined => {
    const key = keyOf(at)
    if (found.has(key)) return found.get(key)
    const parent = parentOf(at)
    const up = parent && !seen.has(parent) ? byKey.get(parent) : undefined
    const project = up ? of(up, seen.add(key)) : at.thread.project.id
    found.set(key, project)
    return project
  }
  for (const at of threads) of(at, new Set())
  return found
}

/** `root` and every thread under it (started by it, or by one of those), on any machine. */
function family(threads: readonly At[], root: At): At[] {
  const keys = new Set([keyOf(root)])
  for (let grew = true; grew;) {
    grew = false
    for (const at of threads) {
      const parent = parentOf(at)
      if (parent && keys.has(parent) && !keys.has(keyOf(at))) { keys.add(keyOf(at)); grew = true }
    }
  }
  return threads.filter((at) => keys.has(keyOf(at)))
}

const newestFirst = (a: At, b: At) => b.thread.createdAt - a.thread.createdAt || a.thread.id.localeCompare(b.thread.id)

/**
 * A project's threads as a tree: what each started (`children`, by its key), and the threads on top that aren't its
 * leads (`others`): those no thread of it started (here or on another machine), and any in a loop of parents (none of them first).
 * Each list newest first.
 */
function tree(threads: readonly At[], leads: readonly At[]): { others: At[]; children: Map<string, At[]> } {
  const byKey = new Map(threads.map((at) => [keyOf(at), at]))
  const children = new Map<string, At[]>()
  const top: At[] = []
  for (const at of [...threads].sort(newestFirst)) {
    const key = parentOf(at)
    const parent = key ? byKey.get(key) : undefined
    if (parent) children.set(keyOf(parent), [...children.get(keyOf(parent)) ?? [], at])
    else if (!leads.includes(at)) top.push(at)
  }
  // What's reached from a lead or a thread on top; the rest is in a loop, on top.
  const reached = new Set<string>()
  const reach = (at: At) => { if (reached.has(keyOf(at))) return; reached.add(keyOf(at)); for (const c of children.get(keyOf(at)) ?? []) reach(c) }
  for (const at of [...leads, ...top]) reach(at)
  for (const at of threads) {
    if (reached.has(keyOf(at))) continue
    // On top, it's no longer under its parent: the loop is broken there.
    const parent = parentOf(at)
    if (parent) children.set(parent, (children.get(parent) ?? []).filter((c) => c !== at))
    top.push(at)
    reach(at)
  }
  return { others: top.sort(newestFirst), children }
}

const isAt = (selection: Picked | undefined, at: At) => selection?.machine === at.machine && selection.thread === at.thread.id

/** Whether a thread is one of these leads' lanes: started by one of them, on its machine or another. */
export const isLane = (at: At, leads: readonly At[]) => {
  const parent = parentOf(at)
  return Boolean(parent && leads.some((lead) => keyOf(lead) === parent))
}

/**
 * The rows, in a stable order (the pinned first, as pinned (`pins`, project ids); then newest project first, or by name;
 * the idle after the rest), and the top-level threads outside any project (a thread started by another is counted with
 * it), most recently active first, with those each started (`outsideUnder`, by its key; newest first). `recent`: the lead last opened in each project, which its row opens while there's
 * more than one.
 */
export function projectRows(sources: readonly Source[], selection: Picked | undefined, sort: Sort, recent: Recent = {}, pins: readonly string[] = []): { rows: ProjectRow[]; outside: At[]; outsideUnder: Map<string, At[]> } {
  const records = new Map<string, { project: Project; on: { project: Project; machine: Source['machine'] }[] }>()
  for (const { machine, projects } of sources) {
    for (const project of projects ?? []) {
      const known = records.get(project.id)
      // The project as a reachable machine tells it, over one only remembered.
      if (known) { known.on.push({ project, machine }); if (!reachable(known.on[0]!.machine) && reachable(machine)) known.project = project }
      else records.set(project.id, { project, on: [{ project, machine }] })
    }
  }
  const threads = placed(sources)
  const projectOf = projectsOf(threads)
  const rows = [...records.values()].map(({ project, on }): ProjectRow => {
    const mine = threads.filter((at) => projectOf.get(keyOf(at)) === project.id)
    on.sort((a, b) => Number(b.machine.id === 'local') - Number(a.machine.id === 'local'))
    // Each machine's lead, as that machine's own record of the project names it, and nothing else: what's shown never
    // makes a thread it (a conversation started is named before `thread.start` answers).
    const machines = on.filter(({ machine }) => machine.thread === undefined).map(({ project, machine }): Seat => {
      const lead = leadOf(project, machine, mine)
      return {
        id: machine.id, label: machine.label, ...(machine.colour ? { colour: machine.colour } : {}), path: project.paths[0] ?? '',
        ...(project.conversationProfile ? { conversationProfile: project.conversationProfile } : {}),
        online: reachable(machine), ...(machine.signIn ? { signIn: true } : {}), ...(lead ? { lead } : {}), family: lead ? family(mine, lead) : [],
      }
    })
    const leads = machines.flatMap((m) => m.lead ? [m.lead] : [])
    const { others, children } = tree(mine, leads)
    // A lane another machine's lead started there runs for that lead: it doesn't make the project run there.
    // Nor does a start: it's listed here, and becomes a thread elsewhere.
    const running = machines.filter((m) => m.lead || others.some((at) => at.machine === m.id && !isStart(at.thread.id)))
    const last = recent[project.id]
    const lead = leads.find((l) => isAt(last, l)) ?? leads.find((l) => machines.find((m) => m.id === l.machine)?.online) ?? leads[0]
    const lanes = mine.filter((at) => isLane(at, leads)).map(({ thread }) => thread)
    return {
      id: project.id, name: project.name, ...(project.icon ? { icon: project.icon } : {}),
      machines, running, leads, ...(lead ? { lead } : {}), lanes, others, children, threads: mine,
      open: mine.some((at) => isAt(selection, at)),
      offline: !machines.some((m) => m.online) && !mine.some((at) => !at.offline),
      idle: mine.length === 0,
      pinned: pins.includes(project.id),
      createdAt: project.createdAt,
      activeAt: Math.max(project.updatedAt, ...mine.map(({ thread }) => thread.activeAt)),
    }
  })
  const order = sort === 'name'
    ? (a: ProjectRow, b: ProjectRow) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }) || a.id.localeCompare(b.id)
    : (a: ProjectRow, b: ProjectRow) => b.createdAt - a.createdAt || a.id.localeCompare(b.id)
  // The idle (no thread anywhere, as last heard) after the rest, each group in the order picked.
  // The pinned first, as they were pinned (idle or not); then the idle after the rest.
  const rank = (row: ProjectRow) => row.pinned ? 0 : row.idle ? 2 : 1
  rows.sort((a, b) => rank(a) - rank(b) || (a.pinned && b.pinned ? pins.indexOf(a.id) - pins.indexOf(b.id) : 0) || order(a, b))
  // Outside any project: each with those it started under it (a parent archived or unknown, it stands on its own).
  const loose = tree(threads.filter((at) => !projectOf.get(keyOf(at))), [])
  const top = new Set(loose.others)
  const outside = threads.filter((at) => top.has(at)).sort((a, b) => b.thread.activeAt - a.thread.activeAt)
  return { rows, outside, outsideUnder: loose.children }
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

/**
 * The sidebar focused on a project (`focus`, its id): its row alone (none while it isn't listed: its machine not heard
 * yet), and the pinned threads in it. No focus: all of them.
 */
export function focusOn(rows: readonly ProjectRow[], pinned: readonly PinnedAt[], focus: string | null | undefined): { rows: ProjectRow[]; pinned: PinnedAt[] } {
  if (!focus) return { rows: [...rows], pinned: [...pinned] }
  return { rows: rows.filter((row) => row.id === focus), pinned: pinned.filter((at) => at.thread.project.id === focus) }
}

/**
 * What folds, by project id (and `PINNED`, the Pinned section; `INACTIVE`, the Inactive one; `threadFold`, a thread
 * with others under it): a folded project shows its row (and its word) alone.
 */
export type Folded = ReadonlySet<string>

/** The Pinned section's fold, among the projects' ids. */
export const PINNED = 'pinned'

/** The Inactive section's fold, among the projects' ids. */
export const INACTIVE = 'inactive'

/** Whether a row is listed under Inactive: idle (no thread anywhere) and not pinned (the pinned stay on top). */
export const inactive = (row: ProjectRow) => row.idle && !row.pinned

/**
 * The rows the sidebar shows: with Inactive folded, the inactive left out but the one open (`keep`, by id: its empty
 * conversation shown), as a folded project keeps the thread shown in sight.
 */
export function shownRows(rows: ProjectRow[], folded: Folded, keep?: string): ProjectRow[] {
  if (!folded.has(INACTIVE)) return rows
  return rows.filter((row) => !inactive(row) || row.open || row.id === keep)
}

/** The project whose empty conversation is shown (`draft`, a conversation's: on a machine, in a folder of it), if any. */
export function draftedRow(rows: readonly ProjectRow[], draft: { machine: string; cwd?: string | undefined; conversation?: boolean | undefined } | undefined): ProjectRow | undefined {
  if (!draft?.conversation || !draft.cwd) return undefined
  return rows.find((row) => row.machines.some((seat) => seat.id === draft.machine && seat.path === draft.cwd))
}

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

/** A thread's fold, among the projects' ids in what folds: what it started out of sight. */
export const threadFold = (at: At) => `thread:${keyOf(at)}`

/**
 * A line under a row: a thread, how far in it sits (0 a step in, as a project's other threads; a lane a step further
 * than its lead's line), whether it's a machine's lead (a line of its own on several), and, where it started others,
 * its fold and whether it's folded.
 */
export type Line = { at: At; depth: number; lead: boolean; fold?: string; folded: boolean }

/**
 * What a row shows under it, top to bottom: on several machines, a line per machine's lead with its lanes under it (on
 * one, the row is its lead: its lanes a step in), then its other threads, each with those it started under it. A
 * folded thread hides those, but the thread shown, right under it. A folded project shows only the thread shown, if
 * it's one of those, as Threads keeps the selected thread in sight under a fold.
 */
export function under(row: ProjectRow, folded: Folded, selection: Picked | undefined): Line[] {
  const lines: Line[] = []
  const kids = (at: At) => row.children.get(keyOf(at)) ?? []
  const below = (at: At): At[] => kids(at).flatMap((kid) => [kid, ...below(kid)])
  const walk = (at: At, depth: number, lead: boolean) => {
    const fold = kids(at).length ? threadFold(at) : undefined
    const shut = Boolean(fold && folded.has(fold))
    lines.push({ at, depth, lead, ...(fold ? { fold } : {}), folded: shut })
    if (!shut) for (const kid of kids(at)) walk(kid, depth + 1, false)
    else for (const hidden of below(at)) if (isAt(selection, hidden)) lines.push({ at: hidden, depth: depth + 1, lead: false, folded: false })
  }
  if (several(row)) for (const lead of row.leads) walk(lead, 0, true)
  else if (row.lead) for (const lane of kids(row.lead)) walk(lane, 0, false)
  for (const other of row.others) walk(other, 0, false)
  if (!folded.has(row.id)) return lines
  return lines.filter((line) => isAt(selection, line.at)).map(({ at, lead }) => ({ at, depth: 0, lead, folded: false }))
}

/**
 * A project's lines as a tree under its row (`under`'s, in its order): each line's level (1 for its other
 * threads and a machine's lead on several; on one machine, its lead's lanes 2, under the row's line that names the
 * lead; a step further for each thread a line is under), whether a later line is its sibling (`more`: its guide goes
 * on down past it, else it ends at it, an elbow), and the levels above it whose guides pass by it (`through`), as a
 * file tree's │ ├ └.
 */
export type TreeLine = { level: number; more: boolean; through: number[] }
export function treeLines(row: ProjectRow, lines: readonly Line[]): TreeLine[] {
  const one = !several(row)
  let lane = false
  const levels = lines.map((line) => {
    if (line.depth === 0) lane = one && isLane(line.at, row.leads)
    return line.depth + (lane ? 2 : 1)
  })
  // Whether a later line sits at `level` before any line above it ends that level's branch.
  const goesOn = (from: number, level: number) => {
    for (let j = from + 1; j < levels.length; j++) {
      if (levels[j]! < level) return false
      if (levels[j] === level) return true
    }
    return false
  }
  return levels.map((level, i) => ({
    level, more: goesOn(i, level),
    through: Array.from({ length: level - 1 }, (_, k) => k + 1).filter((k) => goesOn(i, k)),
  }))
}

/** Whether a row has anything under it to fold. */
export const foldable = (row: ProjectRow) => under(row, new Set(), undefined).length > 0

/**
 * What ⌘⇧] and ⌘⇧[ step through, top to bottom as the sidebar shows it (`View.useSteps`): the pinned threads first
 * (`shownPinned`), then each project's row where it's a lead (on one machine, or folded: the lead it opens), then the
 * lines under it (`under`: its machines' leads and their lanes, its other threads and theirs), every project's; each
 * thread once, a pinned one keeping its place among the pinned, as Threads has it. A row without a lead opens its empty
 * lead conversation, which a step never does; not a machine's offline, nor what a fold hides. Then Superego's threads at
 * the foot, as its lines show them under its row (`foot`: `footLines`). The thread shown where no step is (a machine's
 * offline) stands under its lead, else at the row (`at`).
 */
export function sidebarSteps(rows: readonly ProjectRow[], selection: Picked | undefined, folded: Folded = new Set(), pinned: readonly PinnedAt[] = [], foot: readonly Line[] = []): { threads: Picked[]; at?: number } {
  const threads: Picked[] = []
  const seen = new Set<string>()
  let at: number | undefined
  // A pinned thread or one at the foot, once: not a machine offline's.
  const add = (s: At, online: boolean) => {
    if (!online || seen.has(keyOf(s))) return
    seen.add(keyOf(s))
    threads.push({ machine: s.machine, thread: s.thread.id })
  }
  for (const p of shownPinned(pinned, folded, selection)) add(p, p.online)
  for (const row of rows) {
    // A machine offline's threads aren't there to go to: stepping skips them.
    const online = (at: At) => !at.offline
    const own = row.lead && (!several(row) || folded.has(row.id)) ? [row.lead] : []
    const mine = new Set<string>()
    const steps = [...own, ...under(row, folded, selection).map((line) => line.at)].filter(online).filter((s) => {
      if (seen.has(keyOf(s)) || mine.has(keyOf(s))) return false
      mine.add(keyOf(s))
      return true
    })
    if (row.open && !isPinnedAt(pinned, selection) && steps.length && !steps.some((s) => isAt(selection, s))) {
      const above = steps.findIndex((s) => row.machines.some((m) => m.lead === s && m.family.some((f) => isAt(selection, f))))
      at = threads.length + Math.max(0, above)
    }
    for (const s of steps) { seen.add(keyOf(s)); threads.push({ machine: s.machine, thread: s.thread.id }) }
  }
  for (const { at: s } of foot) add(s, !s.offline)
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
    if (machine.thread !== undefined) continue
    for (const thread of threads ?? []) {
      if (thread.project.id || thread.parent || isStart(thread.id)) continue
      const key = `${machine.id}\u0000${thread.project.root}`
      const at = Math.max(seen.get(key)?.at ?? 0, thread.activeAt)
      seen.set(key, { machine: machine.id, path: thread.project.root, at })
    }
  }
  return [...seen.values()].sort((a, b) => b.at - a.at).slice(0, most).map(({ machine, path }) => ({ machine, path }))
}

/**
 * What a row says of its project: it needs you, something's unread, its lanes are at work, its conversation is, it's
 * quiet, or it's new (not started anywhere yet).
 */
export type Tone = 'blocked' | 'working' | 'done' | 'idle' | 'none'
export type Word = { tone: Tone; text: string }

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`

/**
 * What a row says, by the one rule for unread (protocol's `unreadThreads`) over the project's threads (`threads`: its
 * leads, their lanes, its others), the one shown aside: it needs you when anything unread asks or failed, or anything
 * waits on you in one of its threads (`waitingIn`: a decision, a stalled lane; seen or not, until it's dealt with);
 * "unread" when anything unread is done. Else its leads' lanes at work, a lead at work, quiet; or, not started anywhere
 * yet, "Not started". A lane is quiet (its lead hears how it ends), so its result or failure is the lead's to report:
 * only its question counts. What's unread stays so until it's seen, wherever.
 */
export function wordOf(project: { leads: readonly At[]; threads: readonly At[] }, shown?: Picked): Word {
  const unread = unreadThreads(project.threads, shown)
  if (unread.some(({ thread }) => thread.status.state === 'blocked' || thread.status.state === 'error') || project.threads.some(({ thread }) => waitingIn(thread) > 0)) return { tone: 'blocked', text: 'needs you' }
  if (unread.length) return { tone: 'done', text: 'unread' }
  const { leads } = project
  if (!leads.length) return { tone: 'none', text: 'Not started' }
  const lanes = project.threads.filter((at) => at.thread.status.state === 'working' && isLane(at, leads)).length
  if (lanes) return { tone: 'working', text: `${plural(lanes, 'lane')} working` }
  if (leads.some(({ thread }) => thread.status.state === 'working')) return { tone: 'working', text: 'working' }
  return { tone: 'idle', text: '' }
}

/**
 * A row's word: its project's (`wordOf`) over what the machines the window reaches say, the most pressing across its
 * leads. Leads only on machines offline say so, "workbox · offline", as a project only there does: not "new".
 */
export function rowWord(row: ProjectRow, shown?: Picked): Word {
  const online = (at: At) => !at.offline
  const leads = row.leads.filter(online)
  const away = row.offline ? row.machines : leads.length ? [] : row.machines.filter((m) => m.lead && !m.online)
  if (away.length) return { tone: 'none', text: `${away.map((m) => m.label).join(', ')} · ${away.every((m) => m.signIn) ? 'sign in' : 'offline'}` }
  return wordOf({ leads, threads: row.threads.filter(online) }, shown)
}

/**
 * Superego's row at the foot: how many top-level threads are outside any project (Superego's), how many of those are
 * unread (the one shown aside), and the most pressing one's shape (a question, then a failure, then news).
 */
export function footOf(outside: readonly At[], shown?: Picked): { count: number; unread: number; shape?: StatusShape } {
  const unread = unreadThreads(outside, shown)
  return unread.length
    ? { count: outside.length, unread: unread.length, shape: statusShape(rollup(unread.map(({ thread }) => thread.status))) }
    : { count: outside.length, unread: 0 }
}

/** Superego's row's words for its threads: "1 thread", "8 threads". */
export const outsideWords = (count: number) => count === 1 ? '1 thread' : `${count} threads`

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
