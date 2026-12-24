// The machines' threads as the window lists them, given the jobs there are for them (protocol's away.ts): a job that
// asks or failed is the thread's status, whatever its own is; and a start that has become a thread somewhere goes, once
// that one is listed, whoever had it shown going on to it. Pure (tests in test/away-threads.test.ts).
import { isStart, placeKey, type Job, type ThreadInfo, type ThreadPlace } from '@superegotools/protocol'
import type { MachineEntry } from '../shared/bridge.ts'

type Lists = Record<string, ThreadInfo[] | undefined>

/** A thread with its job's say: waiting on the user while the job asks, failed as it did. One at work leaves it as it is (`doingOf` says it). */
export function withJob(thread: ThreadInfo, job: Job | undefined): ThreadInfo {
  if (!job || job.state === 'running') return thread
  const had = over.get(thread)
  if (had?.job === job) return had.as
  const as: ThreadInfo = {
    ...thread,
    status: job.state === 'asking' ? { state: 'blocked', kind: 'question', msg: job.title } : { state: 'error', msg: job.detail ? `${job.title}: ${job.detail}` : job.title },
  }
  over.set(thread, { job, as })
  return as
}
/** What each thread is with its job, kept so one that hasn't changed is the same object. */
const over = new WeakMap<ThreadInfo, { job: Job; as: ThreadInfo }>()

/** A start and the thread it became. */
export type Arrival = { start: ThreadPlace; to: ThreadPlace }

/**
 * The lists as shown. A start that became a thread (`movedTo`) stays until that one is listed, so nothing's ever missing
 * in between; then it's `arriving`, for the window to hand over what it has of it (what's typed to it, its pin), and
 * once that's done (`handed`, by its `placeKey`) it's left out for good, `moved` saying where it is, though that one's
 * archived since. One already gone over as this window first heard of it (not in `waited`) is left out from the start.
 */
export function asShown(threads: Lists, jobs: Readonly<Record<string, Job>>, handed: ReadonlySet<string> = new Set(), waited: ReadonlySet<string> = new Set()): { threads: Lists; moved: ReadonlyMap<string, ThreadPlace>; arriving: Arrival[] } {
  const moved = new Map<string, ThreadPlace>()
  const arriving: Arrival[] = []
  const next: Lists = {}
  let changed = false
  for (const [machine, list] of Object.entries(threads)) {
    if (!list) { next[machine] = list; continue }
    const kept = list.flatMap((thread) => {
      const to = thread.movedTo
      const key = placeKey({ machine, thread: thread.id })
      if (to) {
        const there = threads[to.machine]?.some((t) => t.id === to.thread)
        if (handed.has(key) || (!there && !waited.has(key))) { moved.set(key, to); return [] }
        if (there) arriving.push({ start: { machine, thread: thread.id }, to })
      }
      return [withJob(thread, jobs[key])]
    })
    const same = kept.length === list.length && kept.every((t, i) => t === list[i])
    next[machine] = same ? list : kept
    if (!same) changed = true
  }
  return { threads: changed ? next : threads, moved, arriving }
}

export type Doing = 'starting' | 'waking' | 'archiving'

/**
 * What's being done about a thread now, in a word, for its row: its job at work, else its machine on its way up for it (the thread it
 * belongs to, or one something's held for: `held`).
 */
export function doingOf(machine: Pick<MachineEntry, 'state' | 'thread'> | undefined, thread: Pick<ThreadInfo, 'id'>, job: Job | undefined, held: boolean): Doing | undefined {
  if (job?.state === 'running' && job.what !== 'delete') return job.what === 'archive' ? 'archiving' : 'starting'
  if (!job && machine?.state === 'waking' && (machine.thread === thread.id || held)) return 'waking'
  return undefined
}

/** A start the user gave up: listed still, for a window to take its messages back, or for what's left of its machine to be deleted (`delete`). */
export const isCancelled = (thread: ThreadInfo, job: Job | undefined) =>
  isStart(thread.id) && !thread.movedTo && (job ? job.what === 'delete' : thread.status.state === 'idle')
