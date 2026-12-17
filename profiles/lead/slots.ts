// External-agent single-slot admission and vendor quota-pause state machine.
//
// External-agent Leads (Claude Agent, Antigravity) share one execution slot between the parent Lead and its local child
// lanes so the parent never overlaps a running lane on the same installed agent/billing. Native Superego Leads are
// unaffected and use the configured `cap`.
//
// A slot can be held by:
// - a quota pause (`State.paused`), until the user explicitly resumes (`lead.resume`);
// - an in-flight claim (`slotClaimed`) placed before dispatch and cleared once the target enters `working`, advances
//   `activeAt`, is gone, fails to dispatch, or exceeds `CLAIM_TTL`;
// - an open parent turn (`parentBusy`, tracking `openParentTurns` across mid-turn `blocked` prompts);
// - an unconfirmed local launch (`queue` entry with `launching`); or
// - any local child lane currently `running`.
import { obj, str, type DaemonApi, type ThreadInfo } from 'superego'
import type { LeadPaused } from './shared.ts'

const MINUTE = 60_000
const CLAIM_TTL = 10_000

/** Whether a thread takes a slot: working, waiting on the user, or just started and not yet going. */
export const running = (t: ThreadInfo, now: number) => !t.archived &&
  (t.status.state === 'working' || t.status.state === 'blocked' || (t.status.state === 'idle' && now - t.createdAt < MINUTE && t.activeAt <= t.createdAt))

/** An external agent kind (Claude Agent, Antigravity) running this Lead thread, if any. */
export const externalAgent = (leadThread: ThreadInfo) => leadThread.agent?.kind

export type ThreadQuota = { reason: string; at: number; type?: string; resetsAt?: number }

/** Structured vendor quota rejection recorded by an external agent adapter on `thread.facts[kind].quota`, if any. */
export function quotaOf(thread: ThreadInfo): ThreadQuota | undefined {
  const kind = thread.agent?.kind
  if (!kind) return undefined
  const fact = thread.facts?.[kind]
  if (!fact || typeof fact !== 'object' || Array.isArray(fact)) return undefined
  const raw = (fact as { quota?: unknown }).quota
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const { reason, at, type, resetsAt } = raw as Record<string, unknown>
  if (typeof reason !== 'string' || typeof at !== 'number') return undefined
  return {
    reason,
    at,
    ...(typeof type === 'string' ? { type } : {}),
    ...(typeof resetsAt === 'number' ? { resetsAt } : {}),
  }
}

export type SlotState = {
  queue?: { args: { machine?: string }; launching?: unknown }[]
  paused?: LeadPaused
  quotaSeen?: Record<string, number>
}

/**
 * Find the newest unseen vendor quota rejection on an external-agent Lead or its local lanes on the same agent kind.
 * Returns undefined for native Superego Leads or when all rejections were already resumed past (`quotaSeen`).
 */
export function detectQuotaPause(leadThread: ThreadInfo, lanes: readonly ThreadInfo[], current: SlotState | undefined): LeadPaused | undefined {
  const kind = leadThread.agent?.kind
  if (!kind) return undefined
  const seen = current?.quotaSeen ?? {}
  let newest: LeadPaused | undefined
  for (const thread of [leadThread, ...lanes]) {
    if (thread.agent?.kind !== kind || thread.status.state !== 'error') continue
    const quota = quotaOf(thread)
    if (!quota || quota.at <= (seen[thread.id] ?? 0)) continue
    if (!newest || quota.at > newest.at) {
      newest = {
        kind: 'quota',
        agent: kind,
        agentTitle: leadThread.agent!.title,
        reason: quota.reason,
        at: quota.at,
        ...(quota.type ? { type: quota.type } : {}),
        ...(quota.resetsAt !== undefined ? { resetsAt: quota.resetsAt } : {}),
        source: { thread: thread.id, title: thread.title, role: thread.id === leadThread.id ? 'lead' : 'lane' },
      }
    }
  }
  return newest
}

export type SlotClaim = { thread?: string; beforeActiveAt?: number; at: number }
export type ParentSlotOutcome = 'claimed' | 'busy' | 'native' | 'gone'

export type SlotsDeps<S extends SlotState> = {
  superego: DaemonApi
  state: {
    get(leadId: string): Promise<S | undefined>
    update(leadId: string, edit: (s: S | undefined) => S | undefined): Promise<unknown>
  }
  live(id: string, archived?: boolean): Promise<ThreadInfo | undefined>
  capOf(): number
  withSlots<T>(leadId: string, work: () => Promise<T>): Promise<T>
}

export function createSlots<S extends SlotState>({ superego, state, live, capOf, withSlots }: SlotsDeps<S>) {
  const laneCapOf = (leadThread: ThreadInfo) => externalAgent(leadThread) ? 1 : capOf()

  /**
   * External-agent Lead threads currently inside an open turn (`turnStart` seen and `turnEnd` / `archived` not yet
   * seen). `deriveStatus` reports `blocked` over `working` when an open turn pauses for a vendor permission or
   * `ask_user`, so checking `status.state === 'working'` alone would drop the shared slot mid-turn, whereas
   * treating every `blocked` state as busy would deadlock auth waits or non-turn prompts with no open turn.
   */
  const openParentTurns = new Set<string>()
  const parentBusy = (leadThread: ThreadInfo) => Boolean(externalAgent(leadThread)) && (
    leadThread.status.state === 'working' ||
    (leadThread.status.state === 'blocked' && leadThread.status.kind !== 'auth' && openParentTurns.has(leadThread.id))
  )

  /**
   * For external-agent Leads, a slot claimed by a just-dispatched start/send/wake before `turnStart` flips
   * `status.state` to `'working'`. Cleared immediately once the target thread is working, gone, or its `activeAt`
   * advances past `beforeActiveAt` (meaning its turn already ran), or on dispatch error / TTL.
   */
  const slotClaimed = new Map<string, SlotClaim>()

  const claim = (leadId: string, entry: SlotClaim) => { slotClaimed.set(leadId, entry) }
  const hasClaim = (leadId: string) => slotClaimed.has(leadId)
  const releaseClaim = (leadId: string, thread?: string) => {
    const entry = slotClaimed.get(leadId)
    if (entry && (!thread || !entry.thread || entry.thread === thread)) slotClaimed.delete(leadId)
  }
  const clearClaim = (thread: ThreadInfo) => {
    if (thread.parent) releaseClaim(thread.parent, thread.id)
    releaseClaim(thread.id, thread.id)
  }

  const markTurnStart = (thread: ThreadInfo) => {
    if (externalAgent(thread)) openParentTurns.add(thread.id)
    clearClaim(thread)
  }
  const markTurnEnd = (thread: ThreadInfo) => {
    openParentTurns.delete(thread.id)
    clearClaim(thread)
  }
  const markParentActive = (leadThread: ThreadInfo) => {
    if (externalAgent(leadThread)) openParentTurns.add(leadThread.id)
  }

  /** Detect and persist any fresh vendor quota rejection on `leadThread` or its local lanes; true when paused. */
  async function checkQuotaPause(leadThread: ThreadInfo, lanes: readonly ThreadInfo[]): Promise<boolean> {
    const before = await state.get(leadThread.id)
    const fresh = detectQuotaPause(leadThread, lanes, before)
    if (fresh && (!before?.paused || fresh.at > before.paused.at || fresh.source.thread !== before.paused.source.thread)) {
      await state.update(leadThread.id, (s) => ({ ...(s ?? {} as S), paused: fresh }))
      superego.invalidate()
    }
    return Boolean(fresh ?? before?.paused)
  }

  /**
   * Shared admission predicate for an external-agent Lead's single execution slot (called inside `withSlots`).
   * True when paused on quota, or when the parent, any local child lane, an unconfirmed local launch, or an
   * in-flight wake/send holds the slot.
   */
  async function externalSlotBusy(leadId: string, at = Date.now()): Promise<boolean> {
    const all = await superego.threads.list()
    const latestLead = all.find((t) => t.id === leadId && !t.archived)
    if (!latestLead || !externalAgent(latestLead)) return false
    const lanes = all.filter((t) => t.parent === leadId && !t.archived)
    if (await checkQuotaPause(latestLead, lanes)) return true
    const entry = slotClaimed.get(leadId)
    if (entry) {
      if (at - entry.at >= CLAIM_TTL) {
        slotClaimed.delete(leadId)
      } else if (entry.thread) {
        const target = all.find((t) => t.id === entry.thread && !t.archived)
        if (!target || target.status.state === 'working' || (entry.beforeActiveAt !== undefined && target.activeAt > entry.beforeActiveAt)) {
          slotClaimed.delete(leadId)
        } else {
          return true
        }
      } else {
        return true
      }
    }
    if (parentBusy(latestLead)) return true
    const current = await state.get(leadId)
    if ((current?.queue ?? []).some((q) => !q.args.machine && Boolean(q.launching))) return true
    return lanes.some((t) => running(t, at))
  }

  /**
   * Acquire the shared single execution slot for waking an external-agent Lead parent (called inside `withSlots`).
   * Reads the parent thread fresh inside the lock so `beforeActiveAt` is never stale from before a lock wait.
   */
  async function claimParentSlot(leadId: string): Promise<ParentSlotOutcome> {
    if ((await state.get(leadId))?.paused || await externalSlotBusy(leadId)) return 'busy'
    const latestLead = await live(leadId)
    if (!latestLead) return 'gone'
    if (!externalAgent(latestLead)) return 'native'
    if (parentBusy(latestLead)) return 'busy'
    slotClaimed.set(leadId, { thread: leadId, beforeActiveAt: latestLead.activeAt, at: Date.now() })
    return 'claimed'
  }

  /** Shared admission methods used by `thread-reports` so child report wakes obey the exact same single-slot rule. */
  function registerMethods() {
    superego.method('lead.claimSlot', async ({ id }) => {
      const isMine = (await superego.threads.list({ mine: true })).some((t) => t.id === id)
      if (!isMine) return { admitted: true, external: false }
      return withSlots(id, async () => {
        const claimed = await claimParentSlot(id)
        if (claimed === 'native' || claimed === 'gone') return { admitted: true, external: false }
        return { admitted: claimed === 'claimed', external: true }
      })
    }, { params: obj({ id: str() }) })
    superego.method('lead.releaseClaim', ({ id }) => {
      releaseClaim(id, id)
      return null
    }, { params: obj({ id: str() }) })
  }

  return {
    laneCapOf, parentBusy, claim, hasClaim, releaseClaim, clearClaim,
    markTurnStart, markTurnEnd, markParentActive,
    checkQuotaPause, externalSlotBusy, claimParentSlot, registerMethods,
  }
}
