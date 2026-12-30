// Note delivery and launch-recovery state machines for Lead.
//
// 1. Note delivery: a lane_send goes at once, steering a lane at work (after its current step; one waiting on the user,
//    once they answer). It's held (`held`) only while it can't go yet: paused on a usage limit, or an external-agent
//    lead's one slot taken by a run it would start. `held` → `sending` (with a live `activeClaims` guard so a persisted
//    `sending` from a crashed daemon is surfaced as unconfirmed rather than replayed) → acknowledged (following
//    reciprocal handoff links) or unconfirmed (left in `sending` for the user to inspect and clear).
// 2. Launch recovery: `queued` → `launching` (with a durable `Lane request: <id>` marker in the opening message) →
//    registered (renaming plan & question references and retiring the reservation in one write), refused (only on
//    explicit `threadNotCreated`), or uncertain (holding its slot until `findLaunch` recovers it or the user releases it).
import { randomUUID } from 'node:crypto'
import { RpcError, type DaemonApi, type MachineEntry, type ThreadInfo } from 'superego'
import { withoutLanes } from './graph.ts'
import { isRemoteKey, linkTo, machineError, named, remoteKey, type Remote } from './remote.ts'
import type { HeldNote, LeadPaused, Plan } from './shared.ts'
import type { EntryLike } from './proof.ts'
import type { LaneAt } from './land.ts'
import { externalAgent, type SlotClaim } from './slots.ts'

/** A lane to start; `machine`, another machine's (once checked, by its daemon id). */
export type Start = { prompt: string; title?: string; cwd?: string; profile?: string; worktree?: boolean; machine?: string }
/** A start waiting for a slot, by its id (named in the plan's lanes until it starts). */
export type Launch = { id: string; project?: string; immediate?: boolean; warned?: boolean }
export type Queued = { args: Start; at: number; id: string; launching?: Launch }
export type Launching = Queued & { launching: Launch }

/** What a start is called before it has a thread. */
export const titleOf = ({ args }: Queued) => args.title ?? args.prompt.slice(0, 60)
export const marker = (id: string) => `Lane request: ${id}`
export const retire = <S extends { queue?: Queued[] }>(s: S, request: Queued): S => ({
  ...s,
  queue: (s.queue ?? []).filter((q) => q.id !== request.id),
})

export type DeliveryResult = 'sent' | 'blocked' | 'waiting' | 'slot'

export type EnqueueResult =
  | { status: 'sent' }
  | { status: 'blocked' }
  | { status: 'waiting' }
  | { status: 'held'; note: HeldNote; reason: 'paused' | 'slot' }

export type DispatchResult =
  | { status: 'started'; lane: ThreadInfo }
  | { status: 'refused'; problem: string }
  | { status: 'uncertain'; problem: string }

export type DeliveryState = {
  queue?: Queued[]
  held?: Record<string, HeldNote>
  sending?: Record<string, HeldNote>
  plan?: Plan
  remote?: Record<string, Remote>
  unreachable?: Record<string, number>
  paused?: LeadPaused
}

type PostOptions<S> = { wake?: boolean; quiet?: boolean; failed?: boolean; mark?: (s: S) => S }

export type DeliveryDeps<S extends DeliveryState> = {
  superego: DaemonApi
  state: {
    get(leadId: string): Promise<S | undefined>
    update(leadId: string, edit: (s: S | undefined) => S | undefined): Promise<unknown>
  }
  keep(leadId: string, edit?: (s: S) => S): Promise<S | undefined>
  post(leadId: string, words: string, options?: PostOptions<S>): Promise<void>
  live(id: string, archived?: boolean): Promise<ThreadInfo | undefined>
  laneNow(leadId: string, thread: string, machine?: string): Promise<LaneAt>
  claimLanes(link: MachineEntry | undefined, threads: string[]): Promise<{ taken: Set<string>; owned?: Set<string> } | null>
  remoteCall<T>(link: string, method: string, params: unknown): Promise<T>
  withSlots<T>(leadId: string, work: () => Promise<T>): Promise<T>
  slots: {
    externalSlotBusy(leadId: string, at?: number): Promise<boolean>
    claim(leadId: string, entry: SlotClaim): void
    releaseClaim(leadId: string, thread?: string): void
  }
  /** What the lead asked about a queued lane is about its thread now. */
  renameAsked(leadId: string, from: string, to: string): Promise<void>
}

const message = (error: unknown) => error instanceof Error ? error.message : String(error)
const withoutKey = <T>(record: Record<string, T> | undefined, key: string) => {
  const { [key]: _, ...rest } = record ?? {}
  return rest
}

export function createDelivery<S extends DeliveryState>({
  superego, state, keep, post, live, laneNow, claimLanes, remoteCall, withSlots, slots, renameAsked,
}: DeliveryDeps<S>) {
  // A persisted attempt with no live sender may have reached the lane. Never replay it on restart.
  const activeClaims = new Set<string>()

  const unconfirmedOf = (s: S | undefined) =>
    Object.fromEntries(Object.entries(s?.sending ?? {}).filter(([, n]) => !activeClaims.has(n.revision)))

  const unavailableOf = (s: S | undefined) =>
    Object.keys(s?.held ?? {}).filter((key) => {
      const r = s?.remote?.[key]
      return isRemoteKey(key) && (!r || r.taken || r.archived || s?.unreachable?.[r.machine])
    })

  function drop(id: string, lane: string, revision: string, field: 'held' | 'sending') {
    return keep(id, (s) => {
      if (s[field]?.[lane]?.revision !== revision || activeClaims.has(revision)) {
        throw new RpcError('invalid', 'The note changed. Check the board again.')
      }
      return { ...s, [field]: withoutKey(s[field], lane) }
    })
  }

  // Handoff moves the remote registry, but the lane still names the lead that started it.
  // Follow only reciprocal handoff links, never a fork or another thread on this machine.
  async function continues(lead: ThreadInfo, owner: string) {
    const seen = new Set<string>()
    while (lead.id !== owner) {
      if (!lead.continues || seen.has(lead.id)) return false
      seen.add(lead.id)
      const previous = await superego.threads.get(lead.continues)
      if (previous.continuedIn !== lead.id) return false
      lead = previous
    }
    return true
  }

  // A handoff can move an active claim while its receipt is in flight. Match the attempt, not
  // the lane alone, in the same edit that consumes it. The move is atomic with respect to edits.
  async function acknowledge(id: string, key: string, revision: string) {
    for (;;) {
      let matched = false
      await keep(id, (s) => {
        if (s.sending?.[key]?.revision !== revision) return s
        matched = true
        return { ...s, sending: withoutKey(s.sending, key) }
      })
      if (matched) return
      const next = (await superego.threads.get(id)).continuedIn
      if (!next) return
      id = next
    }
  }

  // Preflight can be repeated safely. Only the winner of the subsequent compare-and-move can dispatch.
  async function deliver(lead: ThreadInfo, key: string, note: HeldNote): Promise<DeliveryResult> {
    const id = lead.id
    const serialLocal = !isRemoteKey(key) && Boolean(externalAgent(lead))
    const run = async (): Promise<DeliveryResult> => {
      let destination: LaneAt
      // A lane in a run takes it as a steer: no run of its own, so no slot.
      let starts = false
      try {
        destination = await laneNow(id, key)
        const { lane, remote } = destination
        if (destination.key !== key || lane.archived) return 'waiting'
        starts = lane.status.state !== 'working' && lane.status.state !== 'blocked'
        if (serialLocal && starts && ((await state.get(id))?.paused || await slots.externalSlotBusy(id))) return 'slot'
        if (remote) {
          if (lane.without?.includes('thread-reports') || lane.id !== remote.remote.thread ||
            lane.parentAt?.machine !== superego.machine.id || !await continues(lead, lane.parentAt.thread)) return 'waiting'
        } else if (lane.parent !== id) return 'waiting'
        const ownership = await claimLanes(remote?.link, [lane.id])
        if (!ownership?.owned?.has(lane.id)) return 'waiting'
      } catch (error) {
        console.error(`lead: checking ${key} before sending failed:`, error)
        return 'waiting'
      }
      const revision = randomUUID()
      activeClaims.add(revision)
      try {
        const next = await keep(id, (s) => {
          if (s.paused) return s
          const r = s.remote?.[key]
          if (isRemoteKey(key) && (!r || r.taken || r.archived)) return s
          if (s.sending?.[key] || s.held?.[key]?.revision !== note.revision) return s
          return { ...s, held: withoutKey(s.held, key), sending: { ...s.sending, [key]: { ...note, revision } } }
        })
        if (next?.sending?.[key]?.revision !== revision || superego.signal.aborted) return 'waiting'
        const claims = serialLocal && starts
        if (claims) slots.claim(id, { thread: destination.lane.id, beforeActiveAt: destination.lane.activeAt, at: Date.now() })
        try {
          await destination.send(lead, note.text)
          await acknowledge(id, key, revision)
          return 'sent'
        } catch (error) {
          if (claims) slots.releaseClaim(id, destination.lane.id)
          console.error(`lead: delivery to ${key} unconfirmed:`, error)
          activeClaims.delete(revision)
          await keep(id)
          await post(id, `Delivery to ${key} unconfirmed: ${message(error)}. Check the lane transcript and resolve on the board. Don't resend.`, { wake: false })
          return 'blocked'
        }
      } finally { activeClaims.delete(revision) }
    }
    return serialLocal ? withSlots(id, run) : run()
  }

  // lane_send and board replies alike: kept as a held note first (added to one held already), then sent at once unless
  // paused. Never overwrite an attempt.
  async function enqueue(lead: ThreadInfo, key: string, lane: ThreadInfo, body: string): Promise<EnqueueResult> {
    if (lane.archived || (!isRemoteKey(key) && lane.parent !== lead.id)) throw new Error('Not an active lane of this lead')
    const revision = randomUUID()
    const next = await keep(lead.id, (s) => {
      const r = s.remote?.[key]
      if (isRemoteKey(key) && (!r || r.taken || r.archived)) throw new Error('This lane no longer belongs to the lead')
      const before = s.held?.[key]
      const note: HeldNote = {
        revision, at: Date.now(), count: before ? before.count + 1 : 1,
        text: before ? `${before.text}\n\n---\n\n${body.trim()}` : body.trim(),
      }
      return { ...s, held: { ...s.held, [key]: note } }
    })
    const note = next?.held?.[key]
    if (note?.revision !== revision) return { status: 'waiting' }
    if (next?.sending?.[key]) return { status: 'blocked' }
    if (next?.paused) return { status: 'held', note, reason: 'paused' }
    const delivered = await deliver(lead, key, note)
    if (delivered === 'slot') return { status: 'held', note, reason: 'slot' }
    return { status: delivered }
  }

  // The first message is durable on both old and new destinations. Only the opening input of a
  // child of this lead counts, never its title, a later mention or an answer quoting another brief.
  type Input = EntryLike & { kind?: string }
  async function opening(thread: string, link?: MachineEntry) {
    if (!link) {
      // Local entries are newest first and have no cursor. Don't mistake a later input for the first.
      for (let limit = 100; ; limit *= 2) {
        const entries = await superego.threads.entries(thread, limit)
        if (entries.length < limit) return entries.findLast((e) => e.kind === 'superego.message')
      }
    }
    let before = Number.MAX_SAFE_INTEGER
    let first: Input | undefined
    for (;;) {
      const page = await remoteCall<{ entries: Input[]; more: boolean }>(link.id, 'thread.history', { thread, before, limit: 200 })
      first = page.entries.find((e) => e.kind === 'superego.message') ?? first
      if (!page.more || !page.entries.length) return first
      before = Number(page.entries[0]!.id)
    }
  }

  async function findLaunch(leadId: string, request: Launching, link?: MachineEntry) {
    const suffix = `\n\n${marker(request.launching.id)}`
    const known = link ? (await state.get(leadId))?.remote : undefined
    for (const archived of [false, true]) {
      const threads = link ? await remoteCall<ThreadInfo[]>(link.id, 'thread.list', { archived }) : await superego.threads.list({ archived })
      for (const t of threads) {
        if (link ? t.parentAt?.machine !== superego.machine.id || t.parentAt.thread !== leadId : t.parent !== leadId) continue
        if (link ? known?.[remoteKey(request.args.machine!, t.id)] : t.createdAt < request.at) continue
        const input = await opening(t.id, link)
        const user = input?.model?.[0] as { role?: string; content?: string | { text?: string }[] } | undefined
        if (user?.role !== 'user') continue
        const words = typeof user.content === 'string' ? [user.content] : user.content?.map((block) => block.text)
        if (words?.some((word) => word?.endsWith(suffix))) return t
      }
    }
  }

  /**
   * Take a start still waiting for a slot out of the queue and the plan, and answer its title. What was asked about it
   * stays, about that title. In the slots' lock, so never as it's being started: one that may be running is refused.
   */
  function cancel(leadId: string, id: string): Promise<string> {
    return withSlots(leadId, async () => {
      const request = (await state.get(leadId))?.queue?.find((q) => q.id === id)
      if (!request) throw new Error(`${id} isn't queued: it started, or was cancelled. See lane_list.`)
      const title = titleOf(request)
      if (request.launching) throw new Error(`"${title}" can't be cancelled: it may have started, which is being checked.`)
      await renameAsked(leadId, id, title)
      await keep(leadId, (s) => {
        const { plan, ...rest } = retire(s, request)
        // By what the plan calls it: the start's own title may be another lane's there.
        const planned = plan?.waves.flatMap((w) => w.lanes).find((l) => l.ref === id)
        const left = plan && withoutLanes(plan, (l) => l.ref === id, planned?.title ? [id, planned.title] : [id])
        // A plan left empty has nothing to show.
        return { ...rest, ...(left?.waves.length ? { plan: left } : {}) } as S
      })
      return title
    })
  }

  // Register, rename plan references, retire the reservation and (for queued or recovered
  // starts) enqueue its notice in one write. A stopped write leaves only observation to retry.
  async function register(leadId: string, request: Launching, lane: ThreadInfo, label?: string, recovered = false) {
    const launch = request.launching
    const machine = request.args.machine
    const renamed = (ref: string) => ref === request.id ? (machine ? lane.title : lane.id) : ref
    const mark = (s: S): S => ({
      ...retire(s, request),
      ...(machine ? {
        remote: {
          ...s.remote,
          [remoteKey(machine, lane.id)]: { machine, thread: lane.id, title: lane.title, project: launch.project!, at: Date.now() },
        },
      } : {}),
      ...(s.plan ? {
        plan: {
          ...s.plan,
          waves: s.plan.waves.map((w) => ({
            ...w,
            lanes: w.lanes.map((l) => ({ ...l, ref: renamed(l.ref), ...(l.after ? { after: l.after.map(renamed) } : {}) })),
          })),
        },
      } : {}),
    })
    await renameAsked(leadId, request.id, renamed(request.id))
    if (launch.immediate && !recovered) return keep(leadId, mark)
    const source = launch.immediate ? '' : ' from the queue'
    await post(leadId, `Started ${label ? named(lane, label) : linkTo(lane)} (id ${lane.id})${source}.`, { wake: false, quiet: true, mark })
  }

  async function uncertain(leadId: string, request: Launching, reason: string) {
    const words = `Can't confirm whether "${request.args.title ?? request.id}" started: ${reason}. Holding its slot while I check. Don’t restart it. Only if you’ve verified it isn’t running, release the slot with \`superego do lead.releaseSlot --id ${leadId} --request ${request.id}\`.`
    if (!request.launching.warned) {
      console.error(`lead: ${leadId}: ${words}`)
      await post(leadId, words, {
        failed: true, wake: false,
        mark: (s) => ({
          ...s,
          queue: s.queue?.map((q) => q.id === request.id && q.launching ? { ...q, launching: { ...q.launching, warned: true } } : q) ?? [],
        }),
      })
    }
    return words
  }

  async function dispatch(leadId: string, request: Launching, start: (id: string) => Promise<ThreadInfo>, label?: string): Promise<DispatchResult> {
    const launch = request.launching
    await state.update(leadId, (s) => {
      const queue = s?.queue ?? []
      if (launch.immediate) return { ...(s ?? {} as S), queue: [...queue, request] }
      if (!queue.some((q) => q.id === request.id && !q.launching)) throw new Error(`${request.id} is no longer waiting`)
      return { ...(s ?? {} as S), queue: queue.map((q) => q.id === request.id ? request : q) }
    })
    let lane: ThreadInfo
    const serialLocal = !request.args.machine && Boolean(externalAgent((await live(leadId)) ?? { agent: undefined } as ThreadInfo))
    if (serialLocal) slots.claim(leadId, { at: Date.now() })
    try {
      lane = await start(launch.id)
      if (serialLocal) {
        if (lane.status.state === 'working') slots.releaseClaim(leadId)
        else slots.claim(leadId, { thread: lane.id, beforeActiveAt: lane.activeAt, at: Date.now() })
      }
    } catch (error) {
      if (serialLocal) slots.releaseClaim(leadId)
      const reason = message(label ? machineError(error, label) : error)
      // No marker (including older machines): a missing reply isn't evidence of refusal.
      if (error instanceof RpcError && error.data?.threadNotCreated === true) {
        const problem = `Couldn't start "${request.args.title ?? request.id}": ${reason}`
        console.error(`lead: ${leadId}: ${problem}`)
        if (launch.immediate) await keep(leadId, (s) => retire(s, request))
        else await post(leadId, problem, { failed: true, mark: (s) => retire(s, request) })
        return { status: 'refused', problem }
      }
      return { status: 'uncertain', problem: await uncertain(leadId, request, reason) }
    }
    try {
      await register(leadId, request, lane, label)
      return { status: 'started', lane }
    } catch (error) {
      return { status: 'uncertain', problem: await uncertain(leadId, request, message(error)) }
    }
  }

  return {
    unconfirmedOf, unavailableOf, drop, continues, deliver, enqueue,
    findLaunch, register, uncertain, dispatch, cancel,
  }
}
