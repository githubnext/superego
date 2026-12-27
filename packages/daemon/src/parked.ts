// The tool calls parked on a signal (pi-durable's): they hold nothing in this process and outlive it, so what an
// extension shows of them, and how it answers them, comes from their tasks as they're stored (`superego.parked`).
import { ToolTask, type Harness, type SignalResult, type SignalToken, type TaskId, type TaskRecord, type ToolTaskCheckpoint } from '@earendil-works/pi-durable'
import type { Json } from '@superegotools/protocol'
import { context } from './host.ts'

/** A tool call parked on a signal: its task, the key it sleeps on, and what it parked with. */
export type ParkedCall<C = Json> = { readonly task: number; readonly key: string; readonly checkpoint: C }

/** The tool calls parked on one kind of signal (`superego.parked`). */
export type ParkedCalls<C, T> = {
  /** Those parked now, in the order they were made. */
  list(): ParkedCall<C>[]
  /** Wake one with `value`, kept before this resolves: `delivered` once; a second is a `duplicate`, or `closed` once the call ended. */
  signal(call: ParkedCall<C>, value: T): Promise<SignalResult>
}

export type Parked = Awaited<ReturnType<typeof openParked>>

/** Follow the calls parked in `harness`, those from before this process too: opened before it resumes. */
export async function openParked(harness: Harness) {
  const parked = new Map<number, { signal: string; call: ParkedCall }[]>()
  const listeners = new Set<(signal: string, call: ParkedCall) => void>()
  const waitsOf = ({ id, kind, state }: TaskRecord<unknown, unknown, unknown>) => {
    if (kind !== ToolTask.definition.name || state.status !== 'sleeping') return []
    const at = state.checkpoint as ToolTaskCheckpoint
    return at.phase === 'parked' ? (state.signals ?? []).map(({ signal, key }) => ({ signal, call: { task: id, key, checkpoint: at.checkpoint as Json } })) : []
  }
  // Asleep as the scheduler has it: not one whose signal came before the last process ended, which wakes as it resumes.
  for (const { record, state } of (await harness.inspect(context)).tasks) {
    const waits = state.kind === 'sleeping' ? waitsOf(record) : []
    if (waits.length) parked.set(record.id, waits)
  }
  harness.observeCommits({
    advance({ changes }) {
      for (const change of changes) {
        if (change.type !== 'task') continue
        // Written again while it sleeps, its signal came or it was aborted: either way it's no longer waiting.
        const was = parked.get(change.value.id)
        const waits = was ? [] : waitsOf(change.value)
        if (was) parked.delete(change.value.id)
        else if (waits.length) parked.set(change.value.id, waits)
        // Told after the commit, which an observer must not hold up.
        for (const { signal, call } of was ?? waits) queueMicrotask(() => { for (const listener of listeners) listener(signal, call) })
      }
    },
    end() {},
  })
  return {
    calls<C extends Json, T>(token: SignalToken<T>): ParkedCalls<C, T> {
      return {
        list: () => [...parked].sort(([a], [b]) => a - b).flatMap(([, waits]) => waits.filter((w) => w.signal === token.name).map((w) => w.call as ParkedCall<C>)),
        signal: (call, value) => harness.signal(call.task as TaskId, token, call.key, value, context),
      }
    },
    /** Hear each call as it parks on `token`, and as it stops waiting; what's returned stops it. */
    onChange(token: SignalToken<unknown>, listener: (call: ParkedCall) => void): () => void {
      const hear = (signal: string, call: ParkedCall) => { if (signal === token.name) listener(call) }
      listeners.add(hear)
      return () => { listeners.delete(hear) }
    },
  }
}
