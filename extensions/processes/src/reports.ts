// Reporting back: a process that ends as its `notify` says (any end, or a failure) wakes its owner thread with a
// message saying how, with its last lines. Batched per thread (until none came for 5s, 30s at most), and held while
// the thread is in a run: what goes is decided when that run ends. Not sent when the thread learnt it meanwhile (it
// waited on the process, or read its logs), nor to an archived thread; to the thread that continues one (a handoff).
// One the agent started that ends within the run that started it is never reported (daemon.ts's `ended`): it's a step of
// that run, the agent's to wait on or read. Best-effort, as thread reports are: what waits is in memory, and
// `process_wait` is the reliable way to know.
import type { ThreadInfo } from '@superegotools/protocol'

export type ReportsHost = {
  info(id: string): Promise<ThreadInfo | undefined>
  /** Whether it's in a run (its reports wait till it ends). */
  busy(thread: ThreadInfo): boolean
  /** Whether the report of process `id` is still worth sending: it's there, and its thread hasn't learnt how it ended. */
  wanted(id: string): boolean
  /** Send a thread its reports, those of each process, in order. */
  send(thread: string, processes: string[]): Promise<void>
  error(message: string, error: unknown): void
}

export type Batching = { quietMs: number; maxMs: number }
export const BATCHING: Batching = { quietMs: 5_000, maxMs: 30_000 }

/**
 * A thread's pending report batch moves through explicit phases:
 * - `batching`: collecting ended processes until `quietMs` of silence or `maxMs` since `first`
 * - `flushing`: awaiting `host.info(thread)`; records whether `idle()` arrived mid-flight
 * - `waiting-idle`: the thread was busy when checked, waiting for `idle(thread)` to retry
 */
type BatchPhase =
  | { kind: 'batching'; timer: ReturnType<typeof setTimeout> }
  | { kind: 'flushing'; endedWhileFlushing: boolean }
  | { kind: 'waiting-idle' }

type Batch = { processes: Set<string>; first: number; phase: BatchPhase }

/** Reports by thread: `report` a process's end; `idle` says a thread's run ended; `stop` drops what waits. */
export function reporter(host: ReportsHost, { quietMs, maxMs }: Batching = BATCHING) {
  const batches = new Map<string, Batch>()

  const clearPhaseTimer = (phase: BatchPhase) => {
    if (phase.kind === 'batching') clearTimeout(phase.timer)
  }

  async function flush(thread: string) {
    const batch = batches.get(thread)
    if (!batch || batch.phase.kind === 'flushing') return
    clearPhaseTimer(batch.phase)
    const flushingPhase: BatchPhase = { kind: 'flushing', endedWhileFlushing: false }
    batch.phase = flushingPhase
    const to = await host.info(thread)
    if (to?.continuedIn) { moved(thread, to.continuedIn); flushing(to.continuedIn); return }
    if (!to || to.archived) { batches.delete(thread); return }
    if (host.busy(to)) {
      batch.phase = { kind: 'waiting-idle' }
      if (flushingPhase.endedWhileFlushing) flushing(thread)
      return
    }
    batches.delete(thread)
    const ids = [...batch.processes].filter((id) => host.wanted(id))
    if (ids.length) await host.send(thread, ids)
  }
  const flushing = (thread: string) => { flush(thread).catch((error) => host.error(`couldn't report to ${thread}`, error)) }

  function moved(from: string, to: string) {
    const batch = batches.get(from)
    if (!batch || from === to) return
    batches.delete(from)
    clearPhaseTimer(batch.phase)
    const into = batches.get(to)
    if (!into) { batches.set(to, { processes: batch.processes, first: batch.first, phase: { kind: 'waiting-idle' } }); return }
    for (const id of batch.processes) into.processes.add(id)
    if (into.phase.kind === 'batching') {
      clearTimeout(into.phase.timer)
      into.phase = { kind: 'waiting-idle' }
    }
  }

  return {
    report(thread: string, process: string) {
      let batch = batches.get(thread)
      if (!batch) {
        const delay = Math.max(0, Math.min(quietMs, maxMs))
        batch = { processes: new Set([process]), first: Date.now(), phase: { kind: 'batching', timer: setTimeout(() => flushing(thread), delay) } }
        batches.set(thread, batch)
        return
      }
      batch.processes.delete(process)
      batch.processes.add(process)
      if (batch.phase.kind !== 'batching') return
      clearTimeout(batch.phase.timer)
      const delay = Math.max(0, Math.min(quietMs, batch.first + maxMs - Date.now()))
      batch.phase = { kind: 'batching', timer: setTimeout(() => flushing(thread), delay) }
    },
    idle(thread: string) {
      const batch = batches.get(thread)
      if (!batch) return
      if (batch.phase.kind === 'flushing') batch.phase.endedWhileFlushing = true
      else if (batch.phase.kind === 'waiting-idle') flushing(thread)
    },
    stop() {
      for (const batch of batches.values()) clearPhaseTimer(batch.phase)
      batches.clear()
    },
  }
}
