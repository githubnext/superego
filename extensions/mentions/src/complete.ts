// Mentioning as you type: the `@word` at the caret, and what it could name, best first: other threads (on every machine
// the window reaches, the machine named where it isn't the composer's; a project's conversation by its project's name
// too) and things extensions name (`MentionSource`s), then the files in the thread's folder. What the menu holds is
// capped here, whatever the sources answer: so many of each, so many in all, and a row for the threads past them.
import { mentionRef, score, type MachineEntry, type MentionItem, type ThreadInfo } from '@superego/app/ui'
import type { Project } from '@superego/protocol'
import { fileRef, threadRef } from './shared.ts'

/** The `@word` being typed at the caret, if one is: at the start of a word (not an address's `x@y`). */
export function mentionAt(text: string, caret: number): { start: number; query: string } | undefined {
  if (/^[^\s"'`()[\]{}<>,;]/.test(text.slice(caret))) return undefined
  const match = /(?:^|[\s([{"'`])@([^\s"'`()[\]{}<>,;]*)$/.exec(text.slice(0, caret))
  if (!match) return undefined
  return { start: caret - match[1]!.length - 1, query: match[1]! }
}

/** Something a mention can name, and what goes in the text for it. */
export type Offer =
  | { kind: 'thread'; place: ThreadPlace; insert: string }
  | { kind: 'file'; path: string; insert: string }
  | { kind: 'other'; type: string; item: MentionItem; insert: string }
  /** The threads that match beyond those offered: taken, `@thread:` and the query, which offers threads alone. */
  | { kind: 'more'; count: number; insert: string }

/**
 * A thread as the menu tells it apart: on its machine, what it is to its project (its conversation there, the lead;
 * or a lane one started), the project it's listed in (a lane's lead's, wherever it works), and whether it's `near`
 * the thread the composer is in: one started it or it started one, or one started both.
 */
export type ThreadPlace = {
  machine: MachineEntry
  thread: ThreadInfo
  project: ThreadInfo['project']
  role?: 'lead' | 'lane'
  near?: boolean
}

/** A thread's key: its machine (the window's id for it) and its id. */
const keyOf = (machine: string, thread: string) => `${machine}/${thread}`

/**
 * Every thread of the connected `machines` (`threads`, as the window has them) placed (`ThreadPlace`): its
 * machine's projects (`projects`) name the leads (`Project.conversations`, by daemon id), a thread's `parent` (or
 * `parentAt`, a lead's lane on another machine) its lanes. `here`: the thread the composer is in, on `machine`; it
 * isn't offered (it would tell its agent nothing), and what's near it is marked so.
 */
export function placeThreads({ machine, here, machines, threads, projects = {} }: {
  machine: string
  here?: string
  machines: readonly MachineEntry[]
  threads: Readonly<Record<string, readonly ThreadInfo[] | undefined>>
  projects?: Readonly<Record<string, readonly Project[] | undefined>>
}): ThreadPlace[] {
  const connected = machines.filter((m) => m.state === 'connected')
  const byDaemon = new Map(connected.flatMap((m) => m.machine ? [[m.machine.id, m.id] as const] : []))
  const leads = new Set(connected.flatMap((m) => {
    const daemon = m.machine?.id
    return daemon ? (projects[m.id] ?? []).flatMap((p) => p.conversations?.[daemon] ? [keyOf(m.id, p.conversations[daemon])] : []) : []
  }))
  const all = connected.flatMap((m) => (threads[m.id] ?? []).filter((t) => !t.archived && !t.hidden).map((thread) => ({ machine: m, thread })))
  const byKey = new Map(all.map((at) => [keyOf(at.machine.id, at.thread.id), at]))
  const parentOf = (m: string, thread: ThreadInfo) => {
    if (thread.parent) return keyOf(m, thread.parent)
    const far = thread.parentAt && byDaemon.get(thread.parentAt.machine)
    return far ? keyOf(far, thread.parentAt!.thread) : undefined
  }
  const hereKey = here ? keyOf(machine, here) : undefined
  const hereParent = here && byKey.get(hereKey!) ? parentOf(machine, byKey.get(hereKey!)!.thread) : undefined
  return all.filter((at) => keyOf(at.machine.id, at.thread.id) !== hereKey).map(({ machine: m, thread }): ThreadPlace => {
    const key = keyOf(m.id, thread.id)
    const parent = parentOf(m.id, thread)
    const lead = leads.has(key)
    const lane = !lead && parent !== undefined && leads.has(parent)
    const near = Boolean(hereKey && (parent === hereKey || key === hereParent || (parent && parent === hereParent)))
    const project = lane ? byKey.get(parent!)?.thread.project ?? thread.project : thread.project
    return { machine: m, thread, project, ...(lead ? { role: 'lead' as const } : lane ? { role: 'lane' as const } : {}), ...(near ? { near } : {}) }
  })
}

/**
 * How well a thread matches `query`, finer than `score` so the order is plain to see: by its names (its title, and a
 * lead's project, which is what the window calls it), a prefix (6) above a word's start (5); then by where it is (its
 * project, its machine's name, a prefix of its id) at a word's start (4); then its names again, inside a word (3) or
 * by initials (2); then where it is, inside a word (1). 0: no match.
 */
export function threadMatch({ machine, thread, project, role }: ThreadPlace, query: string): number {
  const q = query.trim().toLowerCase()
  if (!q) return 1
  const names = role === 'lead' ? [thread.title, project.name] : [thread.title]
  const name = Math.max(...names.map((n) => score(n, q)))
  if (name >= 3) return name + 2
  const where = [project.name, machine.label]
  const at = Math.max(...where.map((w) => score(w, q)))
  if (at >= 3 || thread.id.toLowerCase().startsWith(q)) return 4
  if (name) return name + 1
  return at === 2 ? 1 : 0
}

/** Waiting on the user or working: what's going on now, before what's still. */
const live = (thread: ThreadInfo) => thread.status.state === 'blocked' || thread.status.state === 'working'

/**
 * Threads in the order the menu offers them: the best match first (`threadMatch`); among equals, those near the
 * thread here (its lanes, its lead, the lanes beside it), then what's going on (waiting on the user, working), then
 * the most recently active.
 */
export function rankThreads(places: readonly ThreadPlace[], query: string): { place: ThreadPlace; match: number }[] {
  return places.map((place) => ({ place, match: threadMatch(place, query) }))
    .filter((t) => t.match > 0)
    .sort((a, b) => b.match - a.match
      || Number(Boolean(b.place.near)) - Number(Boolean(a.place.near))
      || Number(live(b.place.thread)) - Number(live(a.place.thread))
      || b.place.thread.activeAt - a.place.thread.activeAt)
}

/**
 * What a thread's row says after its title (its label: a lead's is its project's name): where it's listed (its
 * project), what it is there (its conversation, with its own title where that's another; a lane), and its machine,
 * where that isn't the composer's (`machine`).
 */
export function threadWords({ machine, thread, project, role }: ThreadPlace, here: string): { label: string; detail: string } {
  const on = machine.id !== here ? ` on ${machine.label}` : ''
  if (role === 'lead') {
    const title = thread.title.trim()
    return { label: project.name, detail: `conversation${on}${title && title !== project.name ? ` · ${title}` : ''}` }
  }
  return { label: thread.title, detail: `${project.name}${role === 'lane' ? ' · lane' : ''}${on}` }
}

/** What a source of an extension's things answered for the word: its items, and whether they were searched for (each a match). */
export type SourceItems = { kind: string; items: readonly MentionItem[]; searched?: boolean }

/** The most the menu holds. */
export const MAX_MENTIONS = 10
/** The most threads offered beside other things. */
export const THREADS = 5
/** The most threads offered alone (`@thread:`): the menu scrolls. */
export const THREADS_ALONE = 50
/** The most offered of each extension's kind beside other things. */
export const MAX_PER_SOURCE = 3

/**
 * What `query` asks for: `thread:`, `file:` or an extension's kind (`canvas:`, of `kinds`) followed by what to match asks
 * for those alone (`scope`); anything else, for everything.
 */
export function scopeOf(query: string, kinds: readonly string[]): { scope?: string; q: string } {
  const named = /^([a-z][a-z0-9-]*):/.exec(query)
  if (named && (named[1] === 'thread' || named[1] === 'file' || kinds.includes(named[1]!))) return { scope: named[1]!, q: query.slice(named[0].length) }
  return { q: query }
}

/** A machine as a mention names it: by its name, where that is one word; else by its id. */
const machineName = (machine: MachineEntry) => /^[\w.-]+$/.test(machine.label) ? machine.label : machine.id

/** A file by its name before its path (as quick open ranks them). */
const fileScore = (path: string, query: string) => Math.max(score(path.split('/').at(-1)!, query) * 2, score(path, query))

/** How well an extension's thing matches: by its label or its id, or less well by its keywords (which don't show). */
const itemScore = (item: MentionItem, query: string) =>
  Math.max(score(item.label, query), score(item.id, query), item.keywords ? Math.min(score(item.keywords, query), 2) : 0)

/** A thread or an extension's thing as ranked against the others, before it's cut to the menu. */
type Ranked = { offer: Offer; rank: number }

/** A thread's match (`threadMatch`) as ranked beside extensions' things and files (`score`'s 1 to 4). */
const asScore = (match: number) => [0, 1, 1, 2, 3, 3, 4][match]!

/**
 * What `query` could mention from the thread `here` on `machine` (none: a thread yet to start): threads as
 * `rankThreads` orders them (not `here` itself), and extensions' things by how well they match (what a search answered
 * matches all the same, as does all of a kind whose name is being typed), the higher `order` first among equals,
 * interleaved by how well they match (threads first among equals, then the sources in order), with a row for the
 * threads that match beyond those offered; then files by how well their paths do, the shorter first among equals. At
 * most `THREADS` threads and `MAX_PER_SOURCE` of each source; `MAX_MENTIONS` in all. `thread:` asks for threads alone,
 * up to `THREADS_ALONE`; `file:` or a source's `<kind>:`, for those alone, up to `MAX_MENTIONS` of them.
 */
export function offers({ query, machine, here, machines, threads, projects, files, sources = [], kinds = sources.map((s) => s.kind) }: {
  query: string
  machine: string
  here?: string
  machines: readonly MachineEntry[]
  threads: Readonly<Record<string, readonly ThreadInfo[] | undefined>>
  /** Each machine's projects: which threads are their conversations. */
  projects?: Readonly<Record<string, readonly Project[] | undefined>>
  files: readonly string[]
  /** What each source of extensions' things answered (those asked: a scope's alone). */
  sources?: readonly SourceItems[]
  /** The kinds there are sources of (whether they've answered or not): what `<kind>:` scopes to. */
  kinds?: readonly string[]
}): Offer[] {
  const { scope, q } = scopeOf(query, kinds)
  const found: Ranked[][] = []
  let matched = 0
  if (!scope || scope === 'thread') {
    const ranked = rankThreads(placeThreads({ machine, ...(here ? { here } : {}), machines, threads, ...(projects ? { projects } : {}) }), q)
    const shown = ranked.slice(0, scope ? THREADS_ALONE : THREADS)
    if (!scope) matched = ranked.length
    found.push(shown.map(({ place, match }) => ({
      rank: asScore(match),
      offer: { kind: 'thread', place, insert: `${threadRef(place.thread.id, place.machine.id === machine ? undefined : machineName(place.machine))} ` },
    })))
  }
  for (const source of sources) {
    if (scope && scope !== source.kind) continue
    // Its kind typed (`@can`): its things all match, if only just.
    const least = source.searched || (q && source.kind.startsWith(q.toLowerCase())) ? 1 : 0
    found.push(source.items
      .map((item, index) => ({ item, index, rank: Math.max(itemScore(item, q), least) }))
      .filter((i) => i.rank > 0)
      .sort((a, b) => b.rank - a.rank || (b.item.order ?? 0) - (a.item.order ?? 0) || a.index - b.index)
      .slice(0, scope ? MAX_MENTIONS : MAX_PER_SOURCE)
      .map(({ item, rank }) => ({ rank, offer: { kind: 'other', type: source.kind, item, insert: `${mentionRef(source.kind, item.id)} ` } })))
  }
  // Interleaved by rank: a stable sort keeps threads, then each source in turn, first among equals.
  const sorted = found.flatMap((list, group) => list.map((r, index) => ({ ...r, group, index })))
    .sort((a, b) => b.rank - a.rank || a.group - b.group || a.index - b.index)
    .map(({ offer }): Offer => offer)
  const cut = (room: number) => sorted.slice(0, room)
  const left = (offered: Offer[]) => matched - offered.filter((o) => o.kind === 'thread').length
  let named = cut(scope === 'thread' ? THREADS_ALONE : MAX_MENTIONS)
  // The threads left out, after the last one offered (the menu a row shorter for it): taken, they're offered alone.
  if (left(named) > 0) {
    named = cut(MAX_MENTIONS - 1)
    const last = named.findLastIndex((o) => o.kind === 'thread')
    named.splice(last < 0 ? named.length : last + 1, 0, { kind: 'more', count: left(named), insert: `@thread:${q}` })
  }
  if (scope && scope !== 'file') return named
  const paths = files.map((path) => ({ path, rank: fileScore(path, q) }))
    .filter((f) => f.rank > 0)
    .sort((a, b) => b.rank - a.rank || a.path.length - b.path.length || a.path.localeCompare(b.path))
    .slice(0, MAX_MENTIONS - named.length)
    .map(({ path }): Offer => ({ kind: 'file', path, insert: `${fileRef(path)} ` }))
  return [...named, ...paths]
}
