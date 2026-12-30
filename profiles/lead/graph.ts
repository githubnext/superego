// The board as a git graph (Metro): what each lane in the plan is now, where its row goes, on which track, and what
// joins what. Pure: board.tsx feeds it what the window and the daemon know and draws its rows; metro.ts shapes the
// wires between them. Tests in test/graph.test.ts.
//
// From the top: what's past, on main (a wave all landed or done folds into one row, unless something on it asks), then
// the Now line, then the lanes at work, each on a track of its own that branches off Now and merges back into the first
// planned lane that waits on it (`after`: directly, or through another lane at work), then the plan, on main, in order.
// Five tracks, main's included, unless more lanes are live: a lane working, asking, stalled or failed (or with an open
// question on it) always has a track of its own, and the gutter grows for them. Past five, only what's queued, scheduled
// or at rest folds into a "+N more" row on the last. An open question whose lane isn't drawn is drawn above the graph.
import type { DrawnAsk, Finished, Known, LaneKind, LaneReview, Plan, PlanLane, Report } from './shared.ts'
import { reviewNameOf, UNBOUND } from './review.ts'

/** Columns in the gutter, main's included, unless more lanes are live (they never fold). */
export const TRACKS = 5
/** What may fold into "+N more": a side lane that isn't live (queued, scheduled, at rest), nothing open on it. */
const foldable = (n: Node) => !n.taken && (n.mark === 'queued' || n.mark === 'scheduled' || n.mark === 'ready')

/** How a live lane stands, as the window sees it; `away`: on a machine that can't be reached now, so it can't be told. */
export type LiveState = 'working' | 'asks' | 'stalled' | 'failed' | 'ready' | 'away'
/**
 * A lane at work (a child of the lead, not archived): `work`, whether its worktree has work of its own (null: no
 * worktree, or unknown); `merged`, whether that's in (null: no branch, or unknown).
 */
export type LiveLane = { id: string; title: string; state: LiveState; work?: boolean | null; merged?: boolean | null; taken?: boolean }

/**
 * What a lane is. Past: landed (its work is in: merged, or the plan says so), done (it finished with nothing of its own
 * to land), dropped (it failed, or was put away with its work not merged), archived (put away, and how it ended can't
 * be told). How a live one stands. To come: queued, planned, scheduled.
 */
export type NodeState = 'landed' | 'done' | 'dropped' | 'archived' | LiveState | 'queued' | 'planned' | 'scheduled'
/**
 * Its mark on the rail: its state's, `asks` while a question of the board's on it is open, or a planned gate's: not
 * asked yet (`gate`), or decided (its question answered, whatever the answer: it's passed once the plan says it landed).
 */
export type Mark = NodeState | 'gate' | 'decided'

export type Node = {
  key: string
  ref: string
  /** The plan's own ref for it, where the plan names it (a title, before its thread started under it). */
  planned?: string
  title: string
  /** Its ref is a thread's id no thread here has: drawn "Thread <id>", muted. */
  missing?: boolean
  kind: LaneKind
  state: NodeState
  mark: Mark
  /** A lane at rest whose branch has work not merged yet: for the lead to land. */
  toLand?: boolean
  /** Its wave's index; none for a lane the plan doesn't name. */
  wave?: number
  /** Its thread, live or archived. */
  thread?: string
  /** The keys of the nodes it waits on. */
  after: string[]
  sha?: string
  when?: string
  /** A scheduled one's next check (null: paused), and its schedule's label; `schedulesOff`: none can be read. */
  next?: number | null
  schedule?: string
  schedulesOff?: true
  /** The board's open question drawn on it (board_ask about it), and the last one answered. */
  question?: DrawnAsk
  answered?: DrawnAsk
  report?: Report
  /** The review it lands through (a pull request or Change): its line on the row; landed once that's merged. */
  review?: LaneReview
  taken?: true
}

export type Row =
  | { key: string; type: 'node'; node: Node; track: number }
  | { key: 'now'; type: 'now'; track: 0 }
  /** A wave all landed or done, folded into one row on main. */
  | { key: string; type: 'wave'; wave: number; title?: string; nodes: Node[]; track: 0 }
  /** Lanes past the last track, folded (opened, they follow it on its track). */
  | { key: 'more'; type: 'more'; nodes: Node[]; wave?: number; track: number }

/**
 * What a wire stands for: landed or done work (past), a lane at work (live), one waiting on the user (ask), what's
 * to come (next, dashed), something scheduled (soft, dotted). Its shape: along main, a branch off Now onto a track,
 * a merge from a track into a node on main, or a rail down a track between rows.
 */
export type EdgeKind = 'past' | 'live' | 'ask' | 'next' | 'soft'
export type Edge = { from: string; to: string; kind: EdgeKind; shape: 'main' | 'branch' | 'merge' | 'rail' }

export type Graph = {
  hasHistory: boolean
  rows: Row[]
  edges: Edge[]
  /** Every node, by key, drawn or not. */
  nodes: Map<string, Node>
  /** Open questions on no drawn row (about no lane, or one folded away): drawn above the graph. */
  loose: DrawnAsk[]
}

export type GraphInput = {
  plan?: Plan
  known: Record<string, Known>
  live: LiveLane[]
  reports: Report[]
  queued: { id: string; title: string; at: number }[]
  asks: DrawnAsk[]
  /** Lanes bound to a review, by key (a thread here by its id, one there by `remoteKey`). */
  reviews?: Record<string, LaneReview>
}

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase()

/** The plan as board_plan takes it: a lane a bare string (its ref) or an object. */
export type PlanArgs = { title?: string; summary?: string; waves: { title?: string; lanes: (string | PlanLane)[] }[] }
/**
 * The plan board_plan was given, as kept: each lane an object, every `after` naming a lane earlier in the plan (by its
 * ref, or its title: its own, or its thread's in `titles`), every name naming one lane. Refused, saying why, if it
 * can't be drawn: a lane waiting on a later one (a cycle among them), on itself, or on no lane of the plan.
 */
export function planOf({ title, summary, waves }: PlanArgs, at: number, titles: Record<string, string> = {}): Plan {
  const lanes = waves.map((w) => w.lanes.map((l): PlanLane => {
    if (typeof l === 'string') return { ref: l.trim() }
    const { landed, review, base, ...rest } = l
    return {
      ...rest, ref: l.ref.trim(), ...(landed === true ? { landed } : landed ? { landed: { sha: landed.sha.trim() } } : {}),
      ...(review?.trim() ? { review: review.trim() } : {}), ...(base?.trim() ? { base: base.trim() } : {}),
    }
  }))
  const all = lanes.flat()
  const problems: string[] = []
  const say = (problem: string) => { if (!problems.includes(problem)) problems.push(problem) }
  // Every name of a lane (its ref, its title, its thread's title), each naming one lane.
  const byName = new Map<string, PlanLane>()
  for (const lane of all) {
    const names = [lane.ref, lane.title, titles[lane.ref]].filter((n): n is string => Boolean(n?.trim())).map((n) => n.trim())
    for (const name of names.filter((n, i) => !names.slice(0, i).some((m) => same(m, n)))) {
      const other = byName.get(name.toLowerCase())
      if (!other) byName.set(name.toLowerCase(), lane)
      else if (same(other.ref, lane.ref)) say(`"${lane.ref}" is in the plan twice`)
      else say(`"${name}" names both "${other.ref}" and "${lane.ref}": give one another title`)
    }
  }
  for (const [i, lane] of all.entries()) {
    if (lane.kind === 'scheduled' && !lane.when?.trim()) say(`"${lane.ref}" is scheduled: say when, in words (\`when\`)`)
    if (lane.when && lane.kind !== 'scheduled') say(`"${lane.ref}" has a \`when\` but isn't scheduled (\`kind: 'scheduled'\`)`)
    if (lane.review && !same(lane.review, UNBOUND) && !reviewNameOf(lane.review)) say(`"${lane.ref}"'s review "${lane.review}" names no pull request or Change: give its URL, owner/repo#12 or #12, or 'none'`)
    for (const name of lane.after ?? []) {
      const on = byName.get(name.trim().toLowerCase())
      if (!on) say(`"${lane.ref}" waits on "${name}", which isn't a lane of the plan`)
      else if (on === lane) say(`"${lane.ref}" waits on itself`)
      else if (all.indexOf(on) > i) say(`"${lane.ref}" waits on "${name}", which comes after it in the plan: put what it waits on first`)
    }
  }
  if (problems.length) throw new Error(`The plan isn't drawn: ${problems.join('; ')}.`)
  return {
    ...(title ? { title } : {}), ...(summary ? { summary } : {}), at,
    waves: waves.map((w, i) => ({ ...(w.title?.trim() ? { title: w.title.trim() } : {}), lanes: lanes[i]! })),
  }
}

/**
 * A plan without the lanes `gone`, nor their `names` in what the rest wait on: a name left there would later draw a
 * lane as waiting on another given it since. A wave left empty goes too, so the next one waits on the one before it.
 */
export function withoutLanes(plan: Plan, gone: (lane: PlanLane) => boolean, names: string[]): Plan {
  const left = (name: string) => !names.some((n) => same(n, name))
  return {
    ...plan,
    waves: plan.waves
      .map((w) => ({ ...w, lanes: w.lanes.filter((l) => !gone(l)).map((l) => l.after ? { ...l, after: l.after.filter(left) } : l) }))
      .filter((w) => w.lanes.length),
  }
}

/**
 * A plan as stored, read tolerantly: whatever version of Lead kept it (lanes as bare strings before they were objects;
 * a `step` lane, or `landed: {}`, from before those went), as the plan it is now. One that won't read as a plan at all
 * is none: undefined, with why (`problem`), for the caller to log. Never throws.
 */
export function storedPlan(stored: unknown): { plan?: Plan; problem?: string } {
  if (stored === undefined || stored === null) return {}
  const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
  const text = (v: unknown) => typeof v === 'string' && v.trim() ? v.trim() : undefined
  if (!isObject(stored) || !Array.isArray(stored.waves)) return { problem: 'it has no waves' }
  const waves: Plan['waves'] = []
  for (const [i, w] of stored.waves.entries()) {
    if (!isObject(w) || !Array.isArray(w.lanes)) return { problem: `wave ${i + 1} has no lanes` }
    const lanes: PlanLane[] = []
    for (const l of w.lanes) {
      if (typeof l === 'string') {
        if (!l.trim()) return { problem: `wave ${i + 1} has an empty lane` }
        lanes.push({ ref: l.trim() })
        continue
      }
      const ref = isObject(l) ? text(l.ref) : undefined
      if (!isObject(l) || !ref) return { problem: `wave ${i + 1} has a lane with no ref` }
      const title = text(l.title)
      const after = Array.isArray(l.after) ? l.after.filter((a): a is string => typeof a === 'string') : undefined
      const kind = l.kind === 'gate' || l.kind === 'scheduled' ? l.kind : undefined
      const when = text(l.when)
      const sha = isObject(l.landed) ? text(l.landed.sha) : undefined
      const review = text(l.review)
      const base = text(l.base)
      lanes.push({
        ref, ...(title ? { title } : {}), ...(after ? { after } : {}), ...(kind ? { kind } : {}),
        ...(kind === 'scheduled' && when ? { when } : {}),
        ...(sha ? { landed: { sha } } : l.landed ? { landed: true } : {}),
        ...(review ? { review } : {}), ...(base ? { base } : {}),
      })
    }
    waves.push({ ...(text(w.title) ? { title: text(w.title)! } : {}), lanes })
  }
  return {
    plan: {
      ...(text(stored.title) ? { title: text(stored.title)! } : {}), ...(text(stored.summary) ? { summary: text(stored.summary)! } : {}),
      at: typeof stored.at === 'number' ? stored.at : 0, waves,
    },
  }
}

const keyOf = (ref: string) => `lane:${ref}`
/** A past row kept in view (never folded into its wave, nor hidden): a question on it, newer work its review left out, or taken over by the user. */
const standsOut = (n: Node) => Boolean(n.question || n.review?.newer || n.taken)
const PAST = new Set<NodeState>(['landed', 'done', 'dropped', 'archived'])
const SIDE = new Set<NodeState>(['working', 'asks', 'stalled', 'failed', 'ready', 'away', 'queued', 'scheduled'])
/** Which side lanes keep a track of their own when there are too many: what needs the user first, by its mark. */
const URGENCY: Record<Mark, number> = {
  asks: 0, stalled: 1, failed: 2, working: 3, ready: 4, away: 5, queued: 5, scheduled: 6,
  gate: 7, decided: 7, planned: 7, landed: 8, done: 8, dropped: 8, archived: 8,
}

/** What a branch off Now looks like for a lane that stands so. */
function branchKind(node: Node): EdgeKind {
  if (node.state === 'working') return 'live'
  if (node.state === 'asks' || node.state === 'stalled' || node.question) return 'ask'
  return node.state === 'queued' ? 'next' : 'past'
}

/**
 * A lane gone from the lead's lanes (archived, or reported and gone): landed if its work is merged; dropped if it failed
 * or its work isn't merged; done if it finished with nothing of its own to land (no worktree, or one with no work);
 * else archived (how it ended can't be told). Never landed for being put away.
 */
function gone(merged: boolean | undefined, work: boolean | null | undefined, ended: Known['ended']): NodeState {
  if (merged) return 'landed'
  if (ended === 'error' || work) return 'dropped'
  return ended === 'done' ? 'done' : 'archived'
}

/**
 * What a lane is, the first that holds: landed (the plan says so, unless it lands through a review), as it stands while
 * it's live (landed once ready and merged), gone (reported, archived, or merged: `gone`), queued, scheduled, else
 * planned. A lane bound to a review is merged only once that's merged into its base (`merged`, worked out so); gone,
 * with its review still open, it's archived (how it ends is the review's), and dropped once that's closed.
 */
function stateOf(lane: PlanLane, kind: LaneKind, known: Known, merged: boolean | undefined, child?: LiveLane, report?: Report, queue?: unknown, review?: LaneReview): NodeState {
  if (lane.landed && !review) return 'landed'
  if (child) return child.state === 'ready' && merged ? 'landed' : child.state
  if (review && (report || known.archived)) {
    if (review.landed) return 'landed'
    return review.state === 'closed' || review.elsewhere || review.unrelated ? 'dropped' : 'archived'
  }
  if (report || known.archived || known.merged) {
    // Whether it has work of its own: as last read, else as its report has it (none without a branch).
    const work = known.work !== undefined ? known.work : report ? (report.branch ? report.work ?? Boolean(report.changes) : null) : undefined
    const ended = (report ? ({ done: 'done', error: 'error', question: undefined } as const)[report.outcome] : undefined) ?? known.ended
    return gone(merged, work, ended)
  }
  if (queue) return 'queued'
  return kind === 'scheduled' ? 'scheduled' : 'planned'
}

/** A node's mark: asking while a question on it is open; a planned gate not asked yet, or decided once one about it is answered; else its state. */
function markOf(n: Node): Mark {
  if (n.question) return 'asks'
  if (n.kind !== 'gate' || n.state !== 'planned') return n.state
  return n.answered ? 'decided' : 'gate'
}

/** The plan's lanes, and the lanes it doesn't name, as nodes; titles, states and dependencies worked out. */
export function nodesOf(input: GraphInput): Node[] {
  const live = new Map(input.live.map((l) => [l.id, l]))
  const reports = new Map(input.reports.map((r) => [r.id, r]))
  const queued = new Map(input.queued.map((q) => [q.id, q]))
  const waves = input.plan?.waves ?? []
  const planned = waves.flatMap((w, wave) => w.lanes.map((lane) => ({ lane, wave })))
  // A lane named by its title in the plan that has started (the plan not yet given its id): its thread's.
  const named = new Set(planned.map(({ lane }) => lane.ref))
  const started = [...input.live, ...input.reports, ...input.queued].filter((t) => !named.has(t.id))
  const threadOf = (lane: PlanLane) => live.has(lane.ref) || reports.has(lane.ref) || queued.has(lane.ref) || input.known[lane.ref]?.thread
    ? lane.ref
    : started.find((t) => same(t.title, lane.ref))?.id

  const nodes: Node[] = []
  /** What each node's lane says it waits on: undefined, the wave before. */
  const waits = new Map<Node, string[] | undefined>()
  const seen = new Set<string>()
  const add = (lane: PlanLane, wave: number | undefined) => {
    const id = threadOf(lane)
    const ref = id ?? lane.ref
    if (seen.has(ref)) return
    seen.add(ref)
    const known = input.known[ref] ?? {}
    const child = id ? live.get(id) : undefined
    const report = id ? reports.get(id) : undefined
    const queue = id ? queued.get(id) : undefined
    const kind = lane.kind ?? 'lane'
    const title = lane.title ?? child?.title ?? known.title ?? report?.title ?? queue?.title ?? (known.missing ? `Thread ${ref}` : lane.ref)
    const review = input.reviews?.[ref]
    // Through a review: merged once it's merged into its base, and, while the lane's live, nothing newer left out of it.
    const merged = review ? Boolean(review.landed) && !(child && review.newer) : child ? child.merged ?? known.merged : known.merged ?? report?.merged
    const state = stateOf(lane, kind, known, merged, child, report, queue, review)
    const node: Node = {
      key: keyOf(ref), ref, title, kind, state, mark: state, after: [],
      ...(wave !== undefined ? { planned: lane.ref } : {}),
      ...(known.missing && !lane.title ? { missing: true } : {}),
      ...(state === 'ready' && merged === false && child?.work && !review ? { toLand: true } : {}),
      ...(wave !== undefined ? { wave } : {}),
      ...(id && (child || report || known.thread) ? { thread: id } : {}),
      ...(typeof lane.landed === 'object' ? { sha: lane.landed.sha } : {}),
      ...(lane.when ? { when: lane.when } : {}),
      ...(known.next !== undefined ? { next: known.next } : {}),
      ...(known.schedule ? { schedule: known.schedule } : {}),
      ...(known.schedulesOff ? { schedulesOff: true } : {}),
      ...(report ? { report } : {}),
      ...(review ? { review } : {}),
      ...(child?.taken ? { taken: true as const } : {}),
    }
    nodes.push(node)
    waits.set(node, wave === undefined ? [] : lane.after)
  }
  for (const { lane, wave } of planned) add(lane, wave)
  // What the plan doesn't name: lanes at work, then queued starts, then lanes gone.
  for (const l of input.live) add({ ref: l.id }, undefined)
  for (const q of input.queued) add({ ref: q.id }, undefined)
  for (const r of [...input.reports].sort((a, b) => a.at - b.at)) add({ ref: r.id }, undefined)

  // What each waits on, as keys: the lanes `after` names (by ref, thread or title), else every lane of the wave before.
  const find = (name: string) => nodes.find((n) => n.ref === name || n.thread === name) ?? nodes.find((n) => same(n.title, name) || same(n.ref, name))
  const byWave = (wave: number) => nodes.filter((n) => n.wave === wave).map((n) => n.key)
  for (const node of nodes) {
    const after = waits.get(node)
    node.after = after
      ? after.map((name) => find(name)?.key).filter((k): k is string => k !== undefined && k !== node.key)
      : node.wave ? byWave(node.wave - 1) : []
  }

  // The board's questions: an open one on the first node it's about that isn't asking already (a gate first); the last
  // answered on the node it's about.
  const about = (d: DrawnAsk) => {
    const matched = d.about.map(find).filter((n): n is Node => n !== undefined)
    return matched.find((n) => n.kind === 'gate') ?? matched[0]
  }
  for (const d of input.asks) {
    const node = about(d)
    if (!node) continue
    if (d.answer) {
      if (!node.answered || (node.answered.answer?.at ?? 0) < d.answer.at) node.answered = d
    } else if (!node.question && node.state !== 'asks') node.question = d
  }
  for (const n of nodes) {
    n.mark = markOf(n)
  }
  return nodes
}

/** The graph: rows in order, each on its track, and the edges between them. `more`: the folded lanes opened. */
export function graphOf(input: GraphInput, { more = false, hidePast = false }: { more?: boolean; hidePast?: boolean } = {}): Graph {
  const nodes = nodesOf(input)
  const index = new Map(nodes.map((n, i) => [n.key, i]))
  const past = nodes.filter((n) => PAST.has(n.state))
  const side = nodes.filter((n) => SIDE.has(n.state))
  const main = nodes.filter((n) => !past.includes(n) && !side.includes(n))

  // Past, on main: a wave all landed or done (two lanes or more), with nothing on it asking, as one row.
  const rows: Row[] = []
  const folded = new Set<number>()
  for (const wave of (input.plan?.waves ?? []).keys()) {
    const of = nodes.filter((n) => n.wave === wave)
    if (of.length > 1 && of.every((n) => (n.state === 'landed' || n.state === 'done') && !standsOut(n))) folded.add(wave)
  }
  // A question still needs its row even after the lane lands, as does work the lane has that its merged review hasn't.
  for (const n of past) {
    if (hidePast && !standsOut(n)) continue
    if (n.wave !== undefined && folded.has(n.wave)) {
      if (!rows.some((r) => r.type === 'wave' && r.wave === n.wave)) {
        rows.push({ key: `wave:${n.wave}`, type: 'wave', wave: n.wave, nodes: past.filter((p) => p.wave === n.wave), track: 0, ...(input.plan?.waves[n.wave]?.title ? { title: input.plan.waves[n.wave]!.title } : {}) })
      }
    } else rows.push({ key: n.key, type: 'node', node: n, track: 0 })
  }
  const edges: Edge[] = []
  if (rows.length) edges.push({ from: rows[0]!.key, to: 'now', kind: 'past', shape: 'main' })
  rows.push({ key: 'now', type: 'now', track: 0 })

  // Where a lane at work merges: the first lane on main that waits on it, directly or through lanes at work that do
  // (so a lane whose follower already runs merges where its follower does, beside it).
  const targets = new Map<Node, Node | undefined>()
  const target = (n: Node, path: Node[] = []): Node | undefined => {
    if (targets.has(n)) return targets.get(n)
    if (path.includes(n)) return undefined
    const through = side.filter((s) => s !== n && s.after.includes(n.key)).map((s) => target(s, [...path, n]))
    const t = [main.find((m) => m.after.includes(n.key)), ...through]
      .filter((m): m is Node => m !== undefined).sort((a, b) => main.indexOf(a) - main.indexOf(b))[0]
    targets.set(n, t)
    return t
  }
  // The lanes at work: those merging into earlier lanes on the inner tracks, so no merge crosses a rail.
  const rank = (n: Node) => {
    const t = target(n)
    return t ? main.indexOf(t) : Infinity
  }
  const urgency = (a: Node, b: Node) => URGENCY[a.mark] - URGENCY[b.mark] || index.get(a.key)! - index.get(b.key)!
  // Every live lane keeps a track; what may fold, past the room left, does (keeping one track for "+N more"), unless
  // that's one lane: "+1 more" would take the track it would, so it's drawn instead.
  const live = side.filter((n) => !foldable(n))
  const room = TRACKS - 1
  const kept = side.length > room ? [...live, ...side.filter(foldable).sort(urgency).slice(0, Math.max(0, room - 1 - live.length))] : side
  const shown = side.length - kept.length > 1 ? kept : side
  const hidden = side.filter((n) => !shown.includes(n))
  const ordered = [...shown].sort((a, b) => rank(a) - rank(b) || urgency(a, b))
  for (const [i, n] of ordered.entries()) {
    rows.push({ key: n.key, type: 'node', node: n, track: i + 1 })
    if (n.state !== 'scheduled') edges.push({ from: 'now', to: n.key, kind: branchKind(n), shape: 'branch' })
    const t = target(n)
    if (t) edges.push({ from: n.key, to: t.key, kind: n.state === 'scheduled' ? 'soft' : 'next', shape: 'merge' })
  }
  if (hidden.length) {
    const track = ordered.length + 1
    const waves = new Set(hidden.map((n) => n.wave))
    rows.push({ key: 'more', type: 'more', nodes: hidden, track, ...(waves.size === 1 && hidden[0]!.wave !== undefined ? { wave: hidden[0]!.wave } : {}) })
    edges.push({ from: 'now', to: 'more', kind: 'past', shape: 'branch' })
    let last = 'more'
    if (more) {
      for (const n of hidden) {
        rows.push({ key: n.key, type: 'node', node: n, track })
        edges.push({ from: last, to: n.key, kind: n.state === 'scheduled' ? 'soft' : branchKind(n), shape: 'rail' })
        last = n.key
      }
    }
    const t = hidden.map((n) => target(n)).filter((m): m is Node => m !== undefined).sort((a, b) => main.indexOf(a) - main.indexOf(b))[0]
    if (t) edges.push({ from: last, to: t.key, kind: 'next', shape: 'merge' })
  }

  // The plan, on main, in order.
  let last = 'now'
  for (const n of main) {
    rows.push({ key: n.key, type: 'node', node: n, track: 0 })
    edges.push({ from: last, to: n.key, kind: 'next', shape: 'main' })
    last = n.key
  }

  // Every open question is drawn: on its lane's row, else above the graph.
  const drawn = new Set(rows.flatMap((r) => r.type === 'node' && r.node.question ? [r.node.question.id] : []))
  return { hasHistory: past.some((n) => !standsOut(n)), rows, edges, nodes: new Map(nodes.map((n) => [n.key, n])), loose: input.asks.filter((d) => !d.answer && !drawn.has(d.id)) }
}

/** A gate that, passed, means the work is pushed: its title says push ("Push to origin", "Pushed"). */
const pushes = (n: Node) => n.kind === 'gate' && /\bpush/i.test(n.title)

/**
 * A plan as one line (`Finished`), from its nodes (`nodesOf`): its title, how many lanes landed (gates and scheduled
 * ones aren't lanes), and pushed where a push gate passed.
 */
export function finishedOf(plan: Plan, nodes: Node[], at: number): Finished {
  const landed = nodes.filter((n) => n.kind === 'lane' && n.state === 'landed').length
  return { title: plan.title?.trim() || 'The plan', landed, ...(nodes.some((n) => pushes(n) && n.state === 'landed') ? { pushed: true } : {}), at }
}

/**
 * Whether the plan's final wave has landed: it has lanes, each landed or done, and nothing else is on the go or asks
 * (no lane at work, queued or failed, no open question).
 */
export function planDone(plan: Plan | undefined, nodes: Node[]): boolean {
  const planned = nodes.filter((n) => n.wave !== undefined)
  return Boolean(plan && planned.length) && nodes.every((n) => (n.state === 'landed' || n.state === 'done') && !n.question && !n.taken)
}

/**
 * The reviews a plan's lanes land through, kept across plans: a lane planned again without its `review` (and `base`)
 * keeps the one the plan before gave it (`'none'`, unbound, too). Found by its ref; else, for a lane planned before by
 * a title (before its thread started), by that title, as the lane's own title or its thread's (`titles`), when one lane
 * alone had it. A lane planned by its thread never takes another's by title. The plan as kept, and the refs that kept theirs.
 */
export function withReviews(plan: Plan, before: Plan | undefined, titles: Record<string, string> = {}): { plan: Plan; kept: string[] } {
  const had = (before?.waves ?? []).flatMap((w) => w.lanes).filter((l) => l.review || l.base)
  const kept: string[] = []
  const isThread = (ref: string) => /^\d+$/.test(ref) || ref.includes('/')
  const namesOf = (lane: PlanLane) => [lane.ref, lane.title, titles[lane.ref]].filter((n): n is string => Boolean(n))
  const titleMatch = (old: PlanLane, lane: PlanLane) => !isThread(old.ref) && [old.ref, old.title].some((n) => n && namesOf(lane).some((m) => same(m, n)))
  const all = plan.waves.flatMap((w) => w.lanes)
  const waves = plan.waves.map((w) => ({
    ...w,
    lanes: w.lanes.map((lane) => {
      if (lane.review) return lane
      const titled = had.filter((l) => titleMatch(l, lane))
      // By title only where it's one lane's before and one lane's now: two of a name take neither's.
      const byTitle = titled.length === 1 && all.filter((l) => titleMatch(titled[0]!, l)).length === 1 ? titled[0] : undefined
      const was = had.find((l) => l.ref === lane.ref) ?? byTitle
      if (!was) return lane
      if (was.review) kept.push(lane.ref)
      const base = lane.base ?? was.base
      return { ...lane, ...(was.review ? { review: was.review } : {}), ...(base ? { base } : {}) }
    }),
  }))
  return { plan: { ...plan, waves }, kept }
}
