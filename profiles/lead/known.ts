// What the window can't see of a plan's lanes, for the board (`Board.known`): each thread's title (archived ones too),
// how an archived one ended and whether its work is merged, and a scheduled lane's next check, from the schedules
// extension. Read on each tick, an archived lane's worktree only now and then (`REREAD`).
import type { DaemonApi, ThreadInfo, Worktree, WorktreeStatus } from 'superego'
import { hasWork, type Known, type Plan, type PlanLane } from './shared.ts'
import { endedOf } from './tick.ts'

/** How often an archived lane in the plan is read again (its worktree) when nothing says it changed. */
const REREAD = 10 * 60_000
/** Schedules' list of a thread's schedules (`schedules.list`), as much of each as the board reads. */
const SCHEDULES = 'schedules.list'
const SCHEDULES_EXTENSION = 'schedules'
type Schedule = { id: string; label: string; next: number | null; paused: boolean; ended?: unknown }
/** A thread's id, as against a title: the plan names lanes by either. */
const idLike = (ref: string) => /^\d+$/.test(ref)
const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase()
const message = (error: unknown) => error instanceof Error ? error.message : String(error)

export type KnownDeps = {
  superego: DaemonApi
  live(id: string, archived?: boolean): Promise<ThreadInfo | undefined>
  worktreeOf(t: ThreadInfo): Promise<WorktreeStatus | undefined>
}

export function createKnown({ superego, live, worktreeOf }: KnownDeps) {
  /**
   * Archived lanes of plans, as last read: read again only once archived anew or said merged elsewhere
   * (`worktrees.merged`, on its worktree's facts), or every 10 minutes, not on every tick.
   */
  const archivedKnown = new Map<string, { key: string; at: number; known: Known }>()
  /** Plan lanes naming a thread that isn't here, logged once each; leads told schedules is off, once each. */
  const missing = new Set<string>()
  const schedulesOff = new Set<string>()

  /** What's known of an archived thread: how it ended, whether its worktree has work of its own and that's merged. */
  async function archivedOf(thread: ThreadInfo, at: number): Promise<Known> {
    const tree = thread.facts?.worktrees as Worktree | undefined
    const key = `${thread.archivedAt ?? ''}:${tree?.merged ?? ''}`
    const cached = archivedKnown.get(thread.id)
    if (cached && cached.key === key && at - cached.at < REREAD) return cached.known
    const status = await worktreeOf(thread)
    const ended = endedOf(thread)
    const known: Known = {
      ...(ended ? { ended } : {}),
      work: status ? hasWork(status) : null,
      ...(status ? { merged: status.merged } : {}),
    }
    archivedKnown.set(thread.id, { key, at, known })
    return known
  }

  /** A plan lane's thread, here (archived too), into `k`: its title, and how it ended or whether it's merged; else missing, for an id. */
  async function ofThread(leadThread: ThreadInfo, ref: string, inUse: ThreadInfo[], merged: Record<string, boolean>, at: number, k: Known) {
    const thread = inUse.find((t) => t.id === ref) ?? (idLike(ref) ? await live(ref, true) : undefined)
    if (thread) {
      k.title = thread.title
      k.thread = true
      if (thread.archived) Object.assign(k, { archived: true }, await archivedOf(thread, at))
      else {
        archivedKnown.delete(ref)
        if (merged[ref] !== undefined) k.merged = merged[ref]
      }
    } else if (idLike(ref)) {
      k.missing = true
      if (!missing.has(ref)) console.error(`lead: ${leadThread.id}'s plan names thread ${ref}, which isn't on this machine`)
      missing.add(ref)
    }
    return thread
  }

  /**
   * What the window can't see of the plan's lanes: each thread's title (archived ones too), how an archived one
   * ended and whether its work is merged (`merged`: the live lanes', this tick's), and a scheduled lane's next check,
   * from the lead's schedules (or its own thread's), each by its label or id. What can't be read is said on the
   * lane's row (`problems`).
   */
  return async function knownOf(leadThread: ThreadInfo, plan: Plan | undefined, inUse: ThreadInfo[], merged: Record<string, boolean>, problems: Record<string, string>) {
    const known: Record<string, Known> = {}
    if (!plan) return known
    const at = Date.now()
    const schedulesOn = superego.extensions().some((e) => e.name === SCHEDULES_EXTENSION && e.on)
    const schedulesOf = new Map<string, Promise<Schedule[]>>()
    const scheduled = (thread: string) => {
      if (!schedulesOf.has(thread)) schedulesOf.set(thread, superego.call(SCHEDULES, { thread }) as Promise<Schedule[]>)
      return schedulesOf.get(thread)!
    }
    /** A scheduled lane's schedule into `k`: its next check (null: paused) and its label; off, said once per lead. */
    const ofSchedule = async (lane: PlanLane, thread: ThreadInfo | undefined, k: Known) => {
      if (!schedulesOn) {
        k.schedulesOff = true
        if (!schedulesOff.has(leadThread.id)) console.error(`lead: ${leadThread.id}'s plan has a scheduled lane, but the schedules extension is off`)
        schedulesOff.add(leadThread.id)
        return
      }
      schedulesOff.delete(leadThread.id)
      const { ref } = lane
      const match = (list: Schedule[]) => list.find((s) => !s.ended && s.id === ref) ?? list.find((s) => !s.ended && same(s.label, lane.title ?? ref))
      const s = match(await scheduled(leadThread.id)) ?? (thread ? match(await scheduled(thread.id)) : undefined)
      if (!s) return
      k.next = s.paused ? null : s.next
      k.schedule = s.label
      if (s.id === ref) k.title ??= s.label
    }
    for (const lane of plan.waves.flatMap((w) => w.lanes)) {
      const { ref } = lane
      const k: Known = {}
      try {
        const thread = await ofThread(leadThread, ref, inUse, merged, at, k)
        if (lane.kind === 'scheduled') await ofSchedule(lane, thread, k)
      } catch (error) {
        console.error(`lead: reading ${leadThread.id}'s plan lane ${ref} failed:`, error)
        problems[ref] = `It can't be read: ${message(error)}`
      }
      known[ref] = k
    }
    return known
  }
}
