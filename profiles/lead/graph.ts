// The board as a git graph (Metro): what each lane in the plan is now, where its row goes, on which track, and what
// joins what. Pure: board.tsx feeds it what the window and the daemon know and draws its rows; metro.ts shapes the
// wires between them. Tests in test/graph.test.ts.
//
// From the top: what landed, on main (a wave all landed folds into one row), then the Now line, then the lanes at
// work, each on a track of its own that branches off Now and merges back into the first planned lane that waits on it
// (`after`), then the plan, on main, in order. Five tracks at most, main's included: past that, the least urgent lanes
// fold into a "+N more" row on the last.
import type { Decision, Known, LaneKind, Plan, PlanLane, Report } from './shared.ts'

/** Columns in the gutter, main's included. */
export const TRACKS = 5

/** How a live lane stands, as the window sees it. */
export type LiveState = 'working' | 'asks' | 'stalled' | 'failed' | 'ready'
/** A lane at work (a child of the lead, not archived): `merged`, whether its branch is in (null: no branch, or unknown). */
export type LiveLane = { id: string; title: string; state: LiveState; merged?: boolean | null }

/**
 * What a lane is: landed (in: merged, reported done, or said by the plan), dropped (archived without landing), how a
 * live one stands, queued, planned, or scheduled.
 */
export type NodeState = 'landed' | 'dropped' | LiveState | 'queued' | 'planned' | 'scheduled'
/** Its mark on the rail: its state's, or a gate's (waiting for a decision to be asked, or asking). */
export type Mark = Exclude<NodeState, 'planned'> | 'planned' | 'gate'

export type Node = {
  key: string
  ref: string
  title: string
  /** Its ref is a thread's id no thread here has: drawn "Thread <id>", muted. */
  missing?: boolean
  kind: LaneKind
  state: NodeState
  mark: Mark
  /** Its wave's index; none for a lane the plan doesn't name. */
  wave?: number
  /** Its thread, live or archived. */
  thread?: string
  /** The keys of the nodes it waits on. */
  after: string[]
  sha?: string
  when?: string
  /** A scheduled one's next check (null: paused), and its schedule's label. */
  next?: number | null
  schedule?: string
  /** The open decision drawn on it (board_ask about it), and the last one answered. */
  decision?: Decision
  decided?: Decision
  report?: Report
}

export type Row =
  | { key: string; type: 'node'; node: Node; track: number }
  | { key: 'now'; type: 'now'; track: 0 }
  /** A wave all landed, folded into one row on main. */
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
  rows: Row[]
  edges: Edge[]
  /** Every node, by key. */
  nodes: Map<string, Node>
  /** Open decisions on no node: drawn above the graph. */
  loose: Decision[]
}

export type GraphInput = {
  plan?: Plan
  known: Record<string, Known>
  live: LiveLane[]
  reports: Report[]
  queued: { id: string; title: string; at: number }[]
  decisions: Decision[]
}

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase()

/** The plan as board_plan takes it: a lane a bare string (its ref) or an object. */
export type PlanArgs = { title?: string; summary?: string; waves: { title?: string; lanes: (string | PlanLane)[] }[] }
/**
 * The plan board_plan was given, as kept: each lane an object, every `after` naming a lane of the plan (by its ref, or
 * its title: its own, or its thread's in `titles`). Refused, saying why, if it can't be drawn.
 */
export function planOf({ title, summary, waves }: PlanArgs, at: number, titles: Record<string, string> = {}): Plan {
  const lanes = waves.map((w) => w.lanes.map((l): PlanLane => typeof l === 'string' ? { ref: l.trim() } : { ...l, ref: l.ref.trim() }))
  const all = lanes.flat()
  const problems: string[] = []
  const refs = new Set<string>()
  for (const lane of all) {
    if (refs.has(lane.ref)) problems.push(`"${lane.ref}" is in the plan twice`)
    refs.add(lane.ref)
    if (lane.kind === 'scheduled' && !lane.when?.trim()) problems.push(`"${lane.ref}" is scheduled: say when, in words (\`when\`)`)
    if (lane.when && lane.kind !== 'scheduled') problems.push(`"${lane.ref}" has a \`when\` but isn't scheduled (\`kind: 'scheduled'\`)`)
    for (const name of lane.after ?? []) {
      if (!all.some((o) => same(o.ref, name) || [o.title, titles[o.ref]].some((t) => t && same(t, name)))) problems.push(`"${lane.ref}" waits on "${name}", which isn't a lane of the plan`)
      else if (name === lane.ref) problems.push(`"${lane.ref}" waits on itself`)
    }
  }
  if (problems.length) throw new Error(`The plan isn't drawn: ${problems.join('; ')}.`)
  return {
    ...(title ? { title } : {}), ...(summary ? { summary } : {}), at,
    waves: waves.map((w, i) => ({ ...(w.title?.trim() ? { title: w.title.trim() } : {}), lanes: lanes[i]! })),
  }
}

const keyOf = (ref: string) => `lane:${ref}`
const SIDE = new Set<NodeState>(['working', 'asks', 'stalled', 'failed', 'ready', 'queued', 'scheduled'])
/** Which side lanes keep a track of their own when there are too many: what needs the user first. */
const URGENCY: Record<NodeState, number> = { asks: 0, stalled: 1, failed: 2, working: 3, ready: 4, queued: 5, scheduled: 6, planned: 7, landed: 8, dropped: 9 }

/** What a branch off Now looks like for a lane that stands so. */
export const branchKind = (node: Node): EdgeKind =>
  node.state === 'working' ? 'live' : node.state === 'asks' || node.state === 'stalled' || node.decision ? 'ask' : node.state === 'queued' ? 'next' : 'past'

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
    const state: NodeState = lane.landed ? 'landed'
      : child ? (child.state === 'ready' && (child.merged ?? known.merged) ? 'landed' : child.state)
      : known.merged || report?.merged ? 'landed'
      : report ? (report.outcome === 'done' && report.merged !== false ? 'landed' : 'dropped')
      : known.archived ? (known.merged === false ? 'dropped' : 'landed')
      : queue ? 'queued'
      : kind === 'scheduled' ? 'scheduled'
      : 'planned'
    const node: Node = {
      key: keyOf(ref), ref, title, kind, state, mark: state, after: [],
      ...(known.missing && !lane.title ? { missing: true } : {}),
      ...(wave !== undefined ? { wave } : {}),
      ...(id && (child || report || known.thread) ? { thread: id } : {}),
      ...(lane.landed?.sha ? { sha: lane.landed.sha } : {}),
      ...(lane.when ? { when: lane.when } : {}),
      ...(known.next !== undefined ? { next: known.next } : {}),
      ...(known.schedule ? { schedule: known.schedule } : {}),
      ...(report ? { report } : {}),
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
  const find = (name: string) => nodes.find((n) => n.ref === name || n.thread === name) ?? nodes.find((n) => same(n.title, name))
  const byWave = (wave: number) => nodes.filter((n) => n.wave === wave).map((n) => n.key)
  for (const node of nodes) {
    const after = waits.get(node)
    node.after = after
      ? after.map((name) => find(name)?.key).filter((k): k is string => k !== undefined && k !== node.key)
      : node.wave ? byWave(node.wave - 1) : []
  }

  // Decisions: an open one on the first node it's about that isn't asking already (a gate first); the last answered
  // on the node it's about.
  const about = (d: Decision) => {
    const matched = d.about.map(find).filter((n): n is Node => n !== undefined)
    return matched.find((n) => n.kind === 'gate') ?? matched[0]
  }
  for (const d of input.decisions) {
    const node = about(d)
    if (!node) continue
    if (d.answer) {
      if (!node.decided || (node.decided.answer?.at ?? 0) < d.answer.at) node.decided = d
    } else if (!node.decision && node.state !== 'asks') node.decision = d
  }
  for (const n of nodes) n.mark = n.decision && n.state !== 'landed' ? 'asks' : n.kind === 'gate' && n.state === 'planned' ? 'gate' : n.state
  return nodes
}

/** The graph: rows in order, each on its track, and the edges between them. `more`: the folded lanes opened. */
export function graphOf(input: GraphInput, { more = false }: { more?: boolean } = {}): Graph {
  const nodes = nodesOf(input)
  const index = new Map(nodes.map((n, i) => [n.key, i]))
  const past = nodes.filter((n) => n.state === 'landed' || n.state === 'dropped')
  const side = nodes.filter((n) => SIDE.has(n.state))
  const main = nodes.filter((n) => !past.includes(n) && !side.includes(n))

  // Landed, on main: a wave all landed (two lanes or more) as one row.
  const rows: Row[] = []
  const folded = new Set<number>()
  for (const [wave, w] of (input.plan?.waves ?? []).entries()) {
    const of = nodes.filter((n) => n.wave === wave)
    if (of.length > 1 && of.every((n) => n.state === 'landed')) folded.add(wave)
  }
  for (const n of past) {
    if (n.wave !== undefined && folded.has(n.wave)) {
      if (!rows.some((r) => r.type === 'wave' && r.wave === n.wave)) {
        rows.push({ key: `wave:${n.wave}`, type: 'wave', wave: n.wave, nodes: past.filter((p) => p.wave === n.wave), track: 0, ...(input.plan?.waves[n.wave]?.title ? { title: input.plan.waves[n.wave]!.title } : {}) })
      }
    } else rows.push({ key: n.key, type: 'node', node: n, track: 0 })
  }
  const edges: Edge[] = []
  if (rows.length) edges.push({ from: rows[0]!.key, to: 'now', kind: 'past', shape: 'main' })
  rows.push({ key: 'now', type: 'now', track: 0 })

  // The lanes at work: those merging into earlier lanes on the inner tracks, so no merge crosses a rail.
  const target = (n: Node) => main.find((m) => m.after.includes(n.key))
  const rank = (n: Node) => {
    const t = target(n)
    return t ? main.indexOf(t) : Infinity
  }
  const byUrgency = [...side].sort((a, b) => URGENCY[a.state] - URGENCY[b.state] || index.get(a.key)! - index.get(b.key)!)
  const room = TRACKS - 1
  const shown = side.length > room ? byUrgency.slice(0, room - 1) : side
  const hidden = side.filter((n) => !shown.includes(n))
  const ordered = [...shown].sort((a, b) => rank(a) - rank(b) || URGENCY[a.state] - URGENCY[b.state] || index.get(a.key)! - index.get(b.key)!)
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
    const t = hidden.map(target).filter((m): m is Node => m !== undefined).sort((a, b) => main.indexOf(a) - main.indexOf(b))[0]
    if (t) edges.push({ from: last, to: t.key, kind: 'next', shape: 'merge' })
  }

  // The plan, on main, in order.
  let last = 'now'
  for (const n of main) {
    rows.push({ key: n.key, type: 'node', node: n, track: 0 })
    edges.push({ from: last, to: n.key, kind: 'next', shape: 'main' })
    last = n.key
  }

  const placed = new Set(nodes.filter((n) => n.decision).map((n) => n.decision!.id))
  return { rows, edges, nodes: new Map(nodes.map((n) => [n.key, n])), loose: input.decisions.filter((d) => !d.answer && !placed.has(d.id)) }
}
