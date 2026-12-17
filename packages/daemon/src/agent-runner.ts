// Shared runtime helpers for external agent runners (Claude Code, Antigravity, …): turn concurrency (`Parallel`),
// durable turn task shell (interrupted-on-restart detection, concurrency slot, executable check, abort cleanup),
// serialized LiveDoc/transcript writes, and run-input extraction.
import type { Context } from '@earendil-works/chord/context'
import type { Message, ToolCall } from '@earendil-works/pi-ai'
import {
  defineTask,
  LiveDoc,
  ToolResultEntry,
  type EntryId,
  type EntryRecord,
  type LiveState,
  type TaskRuntime,
  type UserInput,
} from '@earendil-works/pi-durable'
import { NOTE_ENTRY, type Json } from '@superegotools/protocol'
import type { ToolCallRecord } from './index.ts'

export type ExternalTurnCheckpoint = { phase: 'run' }
export type ExternalTurnResult = { entryId: EntryId }
export type ExternalTurnRuntime = TaskRuntime<Record<string, never>, ExternalTurnCheckpoint, ExternalTurnResult, object>
export type ExternalTurnTx = Parameters<Parameters<ExternalTurnRuntime['commit']>[0]>[0]
export type TranscriptCall = Pick<ToolCall, 'name' | 'arguments'>

export const INTERRUPTED = 'Interrupted: Superego stopped during this turn. Send again to go on.'
export const STOPPED = 'Stopped'

/** A promise with its resolve, for coordinating turn events. */
export function deferred() {
  let resolve!: () => void
  const promise = new Promise<void>((r) => { resolve = r })
  return { promise, resolve }
}

/**
 * How many external-agent turns run at once on a machine: a turn takes a place before it starts its CLI, and gives it
 * back as it ends. Over the limit (Settings), turns wait their turn, oldest first, and their threads say so while they
 * wait. Keeps many background threads from using up one plan's rate limits together.
 */
export class Parallel {
  #limit: () => number
  #changed: () => void
  #label: string
  #running = new Map<symbol, string>()
  #waiting: { place: symbol; thread: string; start(): void }[] = []

  /** `limit`: how many may run at once, read as places free up; `changed`: who waits changed (for threads' status). */
  constructor(limit: () => number, changed: () => void, label: string) {
    this.#limit = limit
    this.#changed = changed
    this.#label = label
  }

  /**
   * A place for one of `thread`'s turns, once there's one: what gives it back (again does nothing). Rejects once
   * `signal` aborts while it waits (the turn was stopped).
   */
  async take(thread: string, signal: AbortSignal): Promise<() => void> {
    signal.throwIfAborted()
    const place = Symbol(thread)
    const release = () => { if (this.#running.delete(place)) this.pump() }
    if (!this.#waiting.length && this.#running.size < this.#limited()) {
      this.#running.set(place, thread)
      return release
    }
    await new Promise<void>((resolve, reject) => {
      const waiting = { place, thread, start: resolve }
      this.#waiting.push(waiting)
      signal.addEventListener('abort', () => {
        const at = this.#waiting.indexOf(waiting)
        if (at < 0) return
        this.#waiting.splice(at, 1)
        this.#changed()
        reject(signal.reason instanceof Error ? signal.reason : new Error('Stopped while waiting for its turn'))
      }, { once: true })
      this.#changed()
    })
    return release
  }

  /** Start what waits, as places free up (one given back, or the limit raised). */
  pump() {
    let started = false
    while (this.#waiting.length && this.#running.size < this.#limited()) {
      const next = this.#waiting.shift()!
      this.#running.set(next.place, next.thread)
      next.start()
      started = true
    }
    if (started) this.#changed()
  }

  /** What `thread` waits on, when one of its turns waits for a place: "Waiting: 3 <label> threads are running". */
  waitingFor(thread: string): string | undefined {
    if (!this.#waiting.some((w) => w.thread === thread)) return undefined
    const n = this.#running.size
    return `Waiting: ${n} ${this.#label} ${n === 1 ? 'thread is' : 'threads are'} running`
  }

  #limited() { return Math.max(1, Math.floor(this.#limit()) || 1) }
}

/**
 * User inputs for this run: entries from `first` on (or since the last assistant message when `first` is unset), plus
 * any extension notices (`NOTE_ENTRY`) since the last assistant message, converted with `convert`.
 */
export function inputsSince<Block>(
  entries: readonly { id: EntryId; kind?: string; model?: readonly unknown[] }[],
  first: EntryId | undefined,
  convert: (content: UserInput) => Block[],
): Block[] {
  const answered = entries.findLastIndex(
    (e) => (first === undefined || e.id < first) && (e.model as Message[] | undefined)?.some((m) => m.role === 'assistant'),
  )
  const since = entries.slice(answered + 1).filter((e) => first === undefined || e.id >= first || e.kind === NOTE_ENTRY)
  return since.flatMap((entry) => ((entry.model ?? []) as Message[]).flatMap((m) => m.role === 'user' ? convert(m.content) : []))
}

/** The tool calls of this run (from its first entry on) that have no result: cut off by a stop or a restart. */
export function openCalls(entries: readonly EntryRecord[], first: EntryId | undefined): Map<string, TranscriptCall> {
  const open = new Map<string, TranscriptCall>()
  for (const entry of entries) {
    if (first !== undefined && entry.id < first) continue
    for (const message of (entry.model ?? []) as Message[]) {
      if (message.role === 'assistant') {
        for (const c of message.content) {
          if (c.type === 'toolCall') open.set(c.id, { name: c.name, arguments: c.arguments })
        }
      }
      if (message.role === 'toolResult') open.delete(message.toolCallId)
    }
  }
  return open
}

/** This run's open calls, to close (`appendClosed`), so none stays drawn as waiting. */
export async function openOf(runtime: ExternalTurnRuntime, context: Context): Promise<Map<string, TranscriptCall>> {
  const conversationId = runtime.conversationId
  const [view, live] = await Promise.all([
    runtime.context(conversationId, context),
    runtime.snapshot(LiveDoc, conversationId, context),
  ])
  return openCalls(view.entries, live?.run?.first)
}

/** A result for each of `open`'s calls, saying `why` it ended. */
export async function appendClosed(tx: ExternalTurnTx, runtime: ExternalTurnRuntime, open: Map<string, TranscriptCall>, why: string) {
  for (const [id, { name }] of open) {
    await tx.appendEntry(ToolResultEntry, runtime.conversationId, {
      data: { diagnostics: [] },
      model: [{
        role: 'toolResult',
        toolCallId: id,
        toolName: name,
        content: [{ type: 'text', text: why }],
        isError: true,
        timestamp: runtime.now(),
      }],
    })
  }
}

export type ExternalTurnHostBase = {
  executable(): Promise<string | undefined>
  threadOf(conversationId: ExternalTurnRuntime['conversationId']): string | undefined
  place(thread: string, signal: AbortSignal): Promise<() => void>
  ended(record: ToolCallRecord): void
}

/** Tell extensions' `toolCalls` of `open`'s calls, closed as errors saying `why`. */
export function tellClosed(
  host: Pick<ExternalTurnHostBase, 'threadOf' | 'ended'>,
  runtime: ExternalTurnRuntime,
  open: Map<string, TranscriptCall>,
  why: string,
) {
  const thread = host.threadOf(runtime.conversationId)
  if (!thread) return
  for (const [id, { name, arguments: args }] of open) {
    host.ended({ thread, call: { id, name, args: args as Json }, result: { isError: true, text: why } })
  }
}

/** End the turn without an answer, saying why: the run fails with it (its open calls, if given, closed first). */
export async function failTurn(
  runtime: ExternalTurnRuntime,
  host: Pick<ExternalTurnHostBase, 'threadOf' | 'ended'>,
  message: string,
  context: Context,
  open?: Map<string, TranscriptCall>,
) {
  await runtime.commit(async (tx) => {
    if (open) await appendClosed(tx, runtime, open, message)
    return { status: 'terminal', outcome: { status: 'failed', error: { message } } }
  }, context)
  if (open) tellClosed(host, runtime, open, message)
}

/**
 * Serialized commit queue for a turn: every write lands in order, one at a time, so a deferred partial never lands
 * after the entry that replaced it.
 */
export function createWriteQueue(
  runtime: ExternalTurnRuntime,
  conversationId: ExternalTurnRuntime['conversationId'],
  context: Context,
) {
  let queue: Promise<unknown> = Promise.resolve()
  const write = (
    commit: Parameters<ExternalTurnRuntime['commit']>[0],
    options?: Parameters<ExternalTurnRuntime['commit']>[2],
  ) => {
    const next = queue.then(() => runtime.commit(commit, context, options))
    // Keep the queue moving; callers handle `next`'s own rejection.
    queue = next.catch(() => {})
    return next
  }
  /** A write of what's shown live only: deferred, and refused once Stop came (expected: the run is ending). */
  const show = (change: (live: LiveState) => void) => {
    void write(async (tx) => { change(await tx.doc(LiveDoc, conversationId)); return undefined }, { persistence: { kind: 'deferred' } })
      .catch((error: unknown) => { if (!runtime.signal.aborted) runtime.report(error) })
  }
  return { write, show, drain: () => queue }
}

/**
 * Durable turn task shell shared by external-agent runners: detects daemon restart mid-turn, takes a concurrency slot,
 * resolves the CLI executable, runs the vendor turn, and closes any open tool calls on abort.
 */
export function createTurnTask<Host extends ExternalTurnHostBase>(
  name: string,
  host: Host,
  notInstalledMessage: string,
  run: (runtime: ExternalTurnRuntime, executable: string, host: Host, context: Context) => Promise<void>,
) {
  return defineTask<Record<string, never>, ExternalTurnCheckpoint, ExternalTurnResult>({
    name,
    version: 1,
    initial: () => ({ phase: 'run' }),
    phases: {
      run: async (_task, runtime, context) => {
        // The daemon stopped during this turn (a crash, or a clean stop), and its CLI with it: what it did is kept,
        // the rest isn't replayed. Known by the memo the turn leaves as it starts.
        if (await runtime.memo<boolean>('ran', context)) {
          return failTurn(runtime, host, INTERRUPTED, context, await openOf(runtime, context))
        }
        // Its place among the turns running at once first: a restart while it waits for one just waits again.
        const thread = host.threadOf(runtime.conversationId) ?? String(runtime.conversationId)
        const release = await host.place(thread, runtime.signal)
        try {
          await runtime.memo('ran', true, context)
          const executable = await host.executable().catch((error: Error) => error)
          if (executable instanceof Error) return failTurn(runtime, host, executable.message, context)
          if (!executable) return failTurn(runtime, host, notInstalledMessage, context)
          await run(runtime, executable, host, context)
        } finally {
          release()
        }
      },
    },
    abort: async (_task, runtime, context) => {
      // The running invocation stopped the CLI (its signal); what it streamed is the generation's to keep. Calls it
      // left open (waiting on an approval, say) end as stopped.
      const open = await openOf(runtime, context)
      await runtime.commit(async (tx) => {
        await appendClosed(tx, runtime, open, STOPPED)
        return { status: 'terminal', outcome: { status: 'aborted' } }
      }, context)
      tellClosed(host, runtime, open, STOPPED)
    },
  })
}
