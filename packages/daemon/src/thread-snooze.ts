// Snoozing: a snoozed thread is out of the list but runs on, mounted as ever; nothing of it is stopped or told. It
// comes back (`end`) at its `until`, by a timer here (armed again as it's mounted, so a restart keeps it), or the
// moment something needs the user in it that didn't as it was snoozed (`heed`, as threads change).
import { RpcError, type SnoozeWoke, type ThreadInfo, waitingIn, wantsUser } from '@superegotools/protocol'
import type { Mounted, ThreadMeta } from './host.ts'
import { isArchived } from './thread-archive.ts'

/** setTimeout's longest wait: a later `until` is waited for in steps. */
const LONGEST_TIMER = 2 ** 31 - 1

/** What passes, needed no more: a question answered, a lane dealt with. A run's news and failures are new ever after. */
const passes = (need: string) => need.startsWith('blocked:') || need.startsWith('waiting:')

type SnoozeEntry = {
  timer?: ReturnType<typeof setTimeout>
  /**
   * What needed the user in this thread as it was snoozed (kept in its `snoozed.needs`): needing anything else wakes
   * it. What it no longer waits on (a question answered) is dropped, there too, so being asked again wakes it, a
   * restart in between or not.
   */
  baseline: string[]
}

export function createThreadSnooze({
  mounted,
  get,
  metaOf,
  info,
  updateMeta,
  onChanged,
  input,
}: {
  mounted: Map<string, Mounted>
  get(id: string): Promise<Mounted>
  metaOf(id: string): Promise<ThreadMeta>
  info(id: string, m: Mounted): ThreadInfo
  updateMeta(id: string, edit: (meta: ThreadMeta) => void): Promise<void>
  onChanged(listener: () => void): () => void
  input<A extends unknown[], R>(run: (id: string, ...args: A) => Promise<R>): (thread: string, ...args: A) => Promise<R>
}) {
  const entries = new Map<string, SnoozeEntry>()

  /**
   * What needs the user in a thread now, as `unread` and `waitingIn` decide it, as keys that say which: a question or
   * permission (`blocked:` what it asks), a failed run (`error:` its task), something new to read (`done:` its newest
   * entry worth a look), and each thing else that waits on them (`waiting:1`…). A run that ends without a word leaves
   * its `done:` as it was (`heedNews`), so a routine wake never adds one.
   */
  function needsOf(id: string, m: Mounted): string[] {
    const thread = info(id, m)
    const { status } = thread
    const wants = wantsUser(thread)
    const needs: string[] = []
    if (wants === 'blocked') needs.push(`blocked:${status.kind ?? ''}:${status.msg ?? ''}`)
    if (wants === 'error') needs.push(`error:${m.live?.runFailure?.taskId ?? ''}`)
    if (wants === 'done') needs.push(`done:${m.news ?? ''}`)
    for (let i = 1; i <= waitingIn(thread); i++) needs.push(`waiting:${i}`)
    return needs
  }

  function clearTimer(entry: SnoozeEntry | undefined) {
    if (!entry?.timer) return
    clearTimeout(entry.timer)
    delete entry.timer
  }

  function forget(id: string) {
    clearTimer(entries.get(id))
    entries.delete(id)
  }

  /** The timer for a snoozed thread's `until` (due already: it ends now), and its needs to heed; none for one that isn't. */
  function arm(id: string, m: Mounted) {
    const existing = entries.get(id)
    clearTimer(existing)
    const snoozed = m.meta.snoozed
    if (!snoozed || isArchived(m.meta)) { entries.delete(id); return }
    // As kept, once mounted; a step of a long wait leaves it as it is now.
    const entry: SnoozeEntry = existing ?? { baseline: snoozed.needs ?? [] }
    entries.set(id, entry)
    if (snoozed.until !== undefined) {
      const left = snoozed.until - Date.now()
      if (left <= 0) return void endLater(id, 'time')
      const timer = setTimeout(() => {
        delete entry.timer
        const now = mounted.get(id)
        if (now) arm(id, now)
      }, Math.min(left, LONGEST_TIMER))
      timer.unref?.()
      entry.timer = timer
    }
    heedSoon()
  }

  /** Once the change being made is told: the snoozed threads looked at (`heed`). */
  let heeding = false
  function heedSoon() {
    if (heeding || !entries.size) return
    heeding = true
    queueMicrotask(() => { heeding = false; heed() })
  }
  onChanged(heedSoon)

  /** Each snoozed thread that needs the user for something it didn't as it was snoozed comes back. */
  function heed() {
    for (const [id, entry] of entries) {
      const m = mounted.get(id)
      if (!m?.meta.snoozed || isArchived(m.meta)) { forget(id); continue }
      const needs = needsOf(id, m)
      if (needs.some((need) => !entry.baseline.includes(need))) { forget(id); endLater(id, 'needed'); continue }
      const kept = entry.baseline.filter((need) => !passes(need) || needs.includes(need))
      if (kept.length === entry.baseline.length) continue
      entry.baseline = kept
      void updateMeta(id, (meta) => {
        if (!meta.snoozed) return
        if (kept.length) meta.snoozed.needs = kept
        else delete meta.snoozed.needs
      }).catch((error) => console.error(`Thread ${id}: keeping what it no longer needs the user for while snoozed failed:`, error))
    }
  }

  /**
   * Snooze a thread (`thread.snooze`): out of the list until `until` (ms since the epoch; none: until it's needed), or
   * until it needs the user, they write to it or look at it, or it's unsnoozed. Snoozed again, it's snoozed from now,
   * until the new `until`. Refused for an archived thread (archived wins) and an extension's own (in no list anyway).
   */
  const snooze = input(async (id: string, until?: number): Promise<NonNullable<ThreadInfo['snoozed']>> => {
    const m = await get(id)
    if (isArchived(m.meta)) throw new RpcError('archived', 'This thread is archived', { hint: 'Unarchive it to snooze it.' })
    if (m.meta.hidden) throw new RpcError('invalid', "An extension's own thread is in no list to snooze it from")
    const now = Date.now()
    if (until !== undefined && !(Number.isFinite(until) && until > now)) throw new RpcError('invalid', 'until is a time to come, in ms since the epoch')
    const needs = needsOf(id, m)
    await updateMeta(id, (meta) => {
      meta.snoozed = { at: now, ...(until !== undefined ? { until } : {}), ...(needs.length ? { needs } : {}) }
      delete meta.unsnoozed
    })
    clearTimer(entries.get(id))
    entries.set(id, { baseline: needs })
    arm(id, m)
    return { at: now, ...(until !== undefined ? { until } : {}) }
  })

  /**
   * End a thread's snooze, if it's snoozed (`woke`, why: kept as `unsnoozed` until the user looks): whether it was.
   * Its timer and needs are forgotten first, so it ends once.
   */
  async function end(id: string, woke: SnoozeWoke) {
    forget(id)
    if (!(await metaOf(id)).snoozed) return false
    let ended = false
    await updateMeta(id, (meta) => {
      if (!meta.snoozed) return
      delete meta.snoozed
      meta.unsnoozed = { at: Date.now(), woke }
      ended = true
    })
    return ended
  }

  function endLater(id: string, woke: SnoozeWoke) {
    void end(id, woke).catch((error) => console.error(`Thread ${id}: ending its snooze (${woke}) failed:`, error))
  }

  /** The user looking at a thread, or writing to it: back from a snooze, and no longer saying how one ended. */
  async function lookedAt(id: string) {
    const { meta } = await get(id)
    if (!meta.snoozed && !meta.unsnoozed) return
    forget(id)
    await updateMeta(id, (meta) => { delete meta.snoozed; delete meta.unsnoozed })
  }

  /** Every snooze's timer stopped, as the daemon closes. */
  function stopAll() {
    for (const entry of entries.values()) clearTimer(entry)
    entries.clear()
  }

  return { snooze, unsnooze: (id: string) => end(String(Number(id)), 'user'), arm, forget, lookedAt, stopAll }
}
