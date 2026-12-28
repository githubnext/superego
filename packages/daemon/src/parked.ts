// The tool calls parked on a signal (pi-durable's): they hold nothing in this process and outlive it, so what an
// extension shows of them, and how it answers them, comes from their tasks as they're stored (`superego.parked`).
import { ToolTask, type Harness, type SignalResult, type SignalToken, type TaskId, type TaskRecord, type ToolExecutionApi, type ToolTaskCheckpoint } from '@earendil-works/pi-durable'
import type { Json } from '@superegotools/protocol'
import { context } from './host.ts'

/** A tool call parked on a signal: its task, the key it sleeps on, and what it parked with. */
export type ParkedCall<C = Json> = { readonly task: number; readonly key: string; readonly checkpoint: C }

/** The tool calls parked on one kind of signal (`superego.parked`). */
export type ParkedCalls<C, T> = {
  /** Those waiting now, in the order they were made. */
  list(): ParkedCall<C>[]
  /**
   * Wake one of them with `value`, kept before this resolves: `delivered` once, `invalid` for a value the signal's schema
   * refuses, else (answered already, or its run stopped) `closed` or `duplicate`.
   */
  signal(call: ParkedCall<C>, value: T): Promise<SignalResult>
}

export type Parked = Awaited<ReturnType<typeof openParked>>

/**
 * (API ^5.102) Whether the call a tool runs for can park: a call of Superego's own agent. One in another kind of
 * agent's turn (Claude Agent's, Antigravity's) can't, and waits in `execute` instead.
 */
export async function canPark(api: Pick<ToolExecutionApi, 'taskId' | 'getTask'>, context: Parameters<ToolExecutionApi['getTask']>[1]): Promise<boolean> {
  return (await api.getTask(api.taskId, context))?.kind === ToolTask.definition.name
}

type Wait = { signal: string; call: ParkedCall }

/** What a task waits for, parked: nothing once it's aborted or a signal it listed came, though it hasn't woken yet. */
function waitsOf({ id, kind, state, abortRequested, memos }: TaskRecord<unknown, unknown, unknown>): Wait[] {
  if (kind !== ToolTask.definition.name || state.status !== 'sleeping' || abortRequested) return []
  const at = state.checkpoint as ToolTaskCheckpoint
  if (at.phase !== 'parked') return []
  const signals = state.signals ?? []
  // Where pi-durable keeps a signal's value in the task's record; read there, as a commit's observer can't ask.
  if (signals.some(({ signal, key }) => memos?.[`pi.signal.${signal}/${key}`] !== undefined)) return []
  return signals.map(({ signal, key }) => ({ signal, call: { task: id, key, checkpoint: at.checkpoint as Json } }))
}

/** Follow the calls parked in `harness`, those from before this process too: opened before it resumes. */
export async function openParked(harness: Harness) {
  const parked = new Map<number, Wait[]>()
  const listeners = new Set<(wait: Wait) => void>()
  for (const { record } of (await harness.inspect(context)).tasks) {
    const waits = waitsOf(record)
    if (waits.length) parked.set(record.id, waits)
  }
  harness.observeCommits({
    advance({ changes }) {
      for (const change of changes) {
        if (change.type !== 'task') continue
        const { id } = change.value
        const was = parked.get(id)
        const waits = waitsOf(change.value)
        if (waits.length) parked.set(id, waits)
        else parked.delete(id)
        if (Boolean(was) === waits.length > 0) continue
        // Told after the commit, which an observer must not hold up.
        for (const wait of was ?? waits) queueMicrotask(() => { for (const listener of listeners) listener(wait) })
      }
    },
    end() {},
  })
  return {
    calls<C extends Json, T>(token: SignalToken<T>): ParkedCalls<C, T> {
      const list = () => [...parked].sort(([a], [b]) => a - b).flatMap(([, waits]) => waits.filter((w) => w.signal === token.name).map((w) => w.call as ParkedCall<C>))
      return {
        list,
        signal: async (call, value) => list().some((c) => c.task === call.task && c.key === call.key)
          ? harness.signal(call.task as TaskId, token, call.key, value, context) : 'closed',
      }
    },
    /** Hear each call as it parks on `token`, and as it stops waiting; what's returned stops it. */
    onChange(token: SignalToken<unknown>, listener: (call: ParkedCall) => void): () => void {
      const hear = ({ signal, call }: Wait) => { if (signal === token.name) listener(call) }
      listeners.add(hear)
      return () => { listeners.delete(hear) }
    },
  }
}
