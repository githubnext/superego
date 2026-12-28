// Lead's tick over a lead's lanes here, pass by pass: the watchdog (what each working lane is doing, and its stalls told
// the lead once), held notes delivered, reports recorded, and what each worktree lane's branch has changed. The
// helpers the remote tick (remote-lanes.ts) and the tools share with it are here too.
import { randomUUID } from 'node:crypto'
import type { DaemonApi, MachineEntry, ThreadActivity, ThreadInfo, WorktreeChanges, WorktreeStatus } from 'superego'
import { hasWork, type Board, type HeldNote, type Known, type LaneActivity, type Proof, type Report } from './shared.ts'
import { intentOf } from './intent.ts'
import type { EntryLike } from './proof.ts'
import { externalAgent, quotaOf, running } from './slots.ts'
import type { DeliveryResult } from './delivery.ts'
import { linkTo } from './remote.ts'

const MINUTE = 60_000
/** How much of a lane's answer its report keeps. */
export const REPORT_ANSWER = 4_000
/** How many of a working lane's newest entries its last step is read from. */
export const STEP_ENTRIES = 5

/** A stall let be: the lane's last step it was of, and until when, if not until the lane moves on. */
export type Quiet = { at: number; until?: number }
/** Whether a stall since `since` is let be at `at`. */
export const quieted = (q: Quiet | undefined, since: number, at: number) => Boolean(q && q.at === since && (q.until === undefined || at < q.until))

/**
 * A working lane's last step: the latest of its run's start (`activeAt`, which a run's steps don't move), its newest
 * messages' times and the tool call it's in now.
 */
export function lastStep(activeAt: number, entries: readonly EntryLike[], call: { since: number } | undefined) {
  const times = entries.flatMap((e) => (e.model ?? []).map((m) => (m as { timestamp?: unknown } | null)?.timestamp))
  return Math.max(activeAt, call?.since ?? 0, ...times.filter((t): t is number => typeof t === 'number'))
}

export const minutes = (ms: number) => `${Math.max(1, Math.round(ms / MINUTE))} min`
/** A lane's tool call as the board has it: what its command is at, the command itself left out. */
export const onBoard = ({ command, ...call }: ThreadActivity): LaneActivity => {
  const intent = command ? intentOf(command) : undefined
  return intent ? { ...call, intent } : call
}
/** The tool call a lane is in, in words: its tool, and what it's at. */
export const callWords = (activity: LaneActivity) => `${activity.tool}${activity.subject ? ` (\`${activity.subject}\`)` : ''}`
/** A stall, as the lead is told it: one tool call running all along, or no progress at all. */
export const stalledWords = (name: string, ms: number, activity: LaneActivity | undefined) => activity
  ? `${name} has been in ${callWords(activity)} for ${minutes(ms)}, with no other progress.`
  : `${name} has made no progress for ${minutes(ms)}.`

/** How a lane stands as a report, if it's one: it answered, failed, or waits on a question. Not while it works or signs in. */
export function outcomeOf(t: ThreadInfo, now: number): Report['outcome'] | undefined {
  const { state, kind } = t.status
  if (state === 'working' || (state === 'blocked' && kind === 'auth') || (state === 'idle' && running(t, now))) return undefined
  return state === 'blocked' ? 'question' : state === 'error' ? 'error' : 'done'
}

/** How a thread ended, if it can be told: it finished (a run of its own done), or failed. */
export const endedOf = (t: ThreadInfo): Known['ended'] =>
  t.status.state === 'error' ? 'error' : t.status.state === 'done' || (t.status.state === 'idle' && t.activeAt > t.createdAt) ? 'done' : undefined

export type TickState = {
  held?: Record<string, HeldNote>
  sending?: Record<string, HeldNote>
  reports?: Report[]
  reported?: Record<string, number>
  warned?: Record<string, number>
  quiet?: Record<string, Quiet>
  outbox?: { id: string; text: string; wake: boolean }[]
  pausedReports?: Record<string, number>
}

export type LaneTickDeps<S extends TickState> = {
  superego: DaemonApi
  state: {
    get(leadId: string): Promise<S | undefined>
    update(leadId: string, edit: (s: S | undefined) => S | undefined): Promise<unknown>
  }
  stallOf(leadThread: ThreadInfo): number
  activityOf(id: string): Promise<ThreadActivity | undefined>
  answerOf(id: string): Promise<string | undefined>
  triedTree(t: ThreadInfo, problems?: Record<string, string>): Promise<WorktreeStatus | undefined>
  proofFor(lane: string, answer: string | undefined, link?: MachineEntry): Promise<Proof | undefined>
  claimLanes(link: MachineEntry | undefined, threads: string[]): Promise<{ taken: Set<string>; owned?: Set<string> } | null>
  delivery: { deliver(lead: ThreadInfo, key: string, note: HeldNote): Promise<DeliveryResult> }
}

export function createLaneTick<S extends TickState>({
  superego, state, stallOf, activityOf, answerOf, triedTree, proofFor, claimLanes, delivery,
}: LaneTickDeps<S>) {
  /**
   * What each working lane is doing, and the watchdog over them: a lane whose last step is older than its lead's
   * setting is stalled, told the lead once (`warned`, kept with it, so a restart doesn't tell it again) unless let be.
   */
  async function watch(leadThread: ThreadInfo, lanes: ThreadInfo[], at: number) {
    const activity: Board['activity'] = {}
    const stalled: Board['stalled'] = {}
    const stall = stallOf(leadThread)
    const before = await state.get(leadThread.id)
    const told = before?.warned ?? {}
    const warned: Record<string, number> = {}
    const notes: string[] = []
    for (const lane of lanes) {
      if (lane.status.state !== 'working') continue
      const call = await activityOf(lane.id)
      const now = call && onBoard(call)
      if (now) activity[lane.id] = now
      if (at - lane.activeAt < stall) continue
      const entries = await superego.threads.entries(lane.id, STEP_ENTRIES).catch((error: unknown) => {
        console.error(`lead: reading ${lane.id}'s last step failed:`, error)
        return []
      })
      const since = lastStep(lane.activeAt, entries, call)
      if (at - since < stall) continue
      stalled[lane.id] = { since, title: lane.title, ...(now ? { activity: now } : {}) }
      warned[lane.id] = since
      if (told[lane.id] === since || quieted(before?.quiet?.[lane.id], since, at)) continue
      notes.push(stalledWords(linkTo(lane), at - since, now))
    }
    if (JSON.stringify(told) !== JSON.stringify(warned) || notes.length) {
      await state.update(leadThread.id, (s) => ({ ...s, warned, outbox: [...(s?.outbox ?? []), ...notes.map((text) => ({ id: randomUUID(), text, wake: true }))] }) as S)
    }
    return { activity, stalled }
  }

  /** Held notes delivered (a steer to a lane at work); an external-agent lead's one slot takes one at a time. */
  async function deliverHeld(leadThread: ThreadInfo, lanes: ThreadInfo[], problems: Record<string, string>) {
    const current = await state.get(leadThread.id)
    for (const lane of lanes) {
      const note = current?.held?.[lane.id]
      if (!note || current.sending?.[lane.id]) continue
      const delivered = await delivery.deliver(leadThread, lane.id, note)
      if (delivered === 'waiting') problems[lane.id] = 'Waiting to confirm lane access before sending.'
      if (externalAgent(leadThread) && (delivered === 'sent' || delivered === 'slot')) break
    }
  }

  /** A lane's report as it stands: what it said (its answer, error or question), what its branch changed, its proof. */
  async function reportOf(lane: ThreadInfo, outcome: Report['outcome'], at: number): Promise<Report | undefined> {
    const answer = outcome === 'done' ? await answerOf(lane.id) : lane.status.msg
    // Idle with nothing said: not started yet, more likely than finished.
    if (!answer && lane.status.state === 'idle') return undefined
    const [tree, proof] = await Promise.all([triedTree(lane), proofFor(lane.id, answer)])
    return {
      id: lane.id, title: lane.title, at, outcome, answer: (answer ?? '').trim().slice(0, REPORT_ANSWER),
      ...(tree ? { branch: tree.branch, work: hasWork(tree), merged: tree.merged, ...(tree.changes.files.length ? { changes: tree.changes } : {}) } : {}),
      ...(proof ? { proof } : {}),
    }
  }

  /**
   * Reports: a lane that answered, failed or came to ask something since it was last reported, recorded once each.
   * While paused, an external-agent lead's lane's report that isn't the quota's own is kept to drain after.
   */
  async function recordReports(leadThread: ThreadInfo, lanes: ThreadInfo[], at: number, isPaused: boolean, problems: Record<string, string>) {
    const liveIds = new Set(lanes.map((l) => l.id))
    const reported = (await state.get(leadThread.id))?.reported
    const candidates = lanes.flatMap((lane) => {
      const outcome = outcomeOf(lane, at)
      return outcome && (reported?.[lane.id] ?? -1) < lane.activeAt ? [{ lane, outcome }] : []
    })
    if (!candidates.length) return
    const preClaim = await claimLanes(undefined, candidates.map(({ lane }) => lane.id))
    for (const { lane, outcome } of candidates) {
      if (preClaim?.taken.has(lane.id)) continue
      const report = await reportOf(lane, outcome, at)
      if (!report) continue
      const claim = await claimLanes(undefined, [lane.id])
      if (!claim?.owned?.has(lane.id)) {
        if (!claim?.taken.has(lane.id)) problems[lane.id] = 'Lane ownership unconfirmed.'
        continue
      }
      const holdReport = isPaused && Boolean(externalAgent(leadThread)) && !quotaOf(lane)
      await state.update(leadThread.id, (s) => ({
        ...s,
        reports: [report, ...(s?.reports ?? []).filter((r) => r.id !== lane.id)],
        reported: Object.fromEntries([...Object.entries(s?.reported ?? {}).filter(([id]) => liveIds.has(id)), [lane.id, lane.activeAt]]),
        ...(holdReport ? { pausedReports: { ...s?.pausedReports, [lane.id]: lane.activeAt } } : {}),
      }) as S)
    }
  }

  /** What each worktree lane's branch has changed so far, and whether it's merged. */
  async function branches(lanes: ThreadInfo[], problems: Record<string, string>) {
    const changes: Record<string, WorktreeChanges> = {}
    const merged: Record<string, boolean> = {}
    for (const lane of lanes) {
      const status = await triedTree(lane, problems)
      if (status?.changes.files.length) changes[lane.id] = status.changes
      if (status) merged[lane.id] = status.merged
    }
    return { changes, merged }
  }

  return { watch, deliverHeld, recordReports, branches }
}
