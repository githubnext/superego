// Shared runtime helpers for external agent runners (Claude Code, Antigravity, …): turn concurrency (`Parallel`),
// durable turn task shell (interrupted-on-restart detection, concurrency slot, executable check, abort cleanup),
// serialized LiveDoc/transcript writes, and run-input extraction.
import { BACKGROUND_CONTEXT, type Context } from '@earendil-works/chord/context'
import type { Message, ToolCall } from '@earendil-works/pi-ai'
import {
  defineTask,
  LiveDoc,
  ToolResultEntry,
  ToolTask,
  type EntryId,
  type EntryRecord,
  type LiveState,
  type TaskRuntime,
  type ToolExecutionResult,
  type ToolHooks,
  type UserInput,
} from '@earendil-works/pi-durable'
import { NOTE_ENTRY, RpcError, type Json } from '@superegotools/protocol'
import type { DaemonApi, ThreadState } from './extension.ts'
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

/** The entries since the last assistant message before `first` (since the last of all when `first` is unset). */
export function entriesSince<Entry extends { id: EntryId; model?: readonly unknown[] }>(entries: readonly Entry[], first: EntryId | undefined): Entry[] {
  const answered = entries.findLastIndex(
    (e) => (first === undefined || e.id < first) && (e.model as Message[] | undefined)?.some((m) => m.role === 'assistant'),
  )
  return entries.slice(answered + 1)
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
  const since = entriesSince(entries, first).filter((e) => first === undefined || e.id >= first || e.kind === NOTE_ENTRY)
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

const askedMemo = (callId: string) => `asked:${callId}`
const allowedMemo = (callId: string) => `allowed:${callId}`

/** Ask the user about a call, noting durably that it waits, and that it may run before it does: a restart tells the two apart. */
export async function askAboutCall<Answer extends ApprovalAnswer>(
  runtime: ExternalTurnRuntime,
  callId: string,
  ask: () => Promise<Answer>,
  context: Context,
): Promise<Answer> {
  await runtime.memo(askedMemo(callId), true, context)
  const answer = await ask()
  if (answer.choice !== 'deny') await runtime.memo(allowedMemo(callId), true, context)
  return answer
}

/**
 * End a turn the daemon stopped during, and its open calls. The CLI's calls have no `ToolTask` of their own, so their
 * results go through its `afterTool` hooks here, as pi's own interrupted calls' do: extensions say what being cut off
 * means for their tools, and `toolCalls` hears of each.
 */
async function endInterrupted(runtime: ExternalTurnRuntime, context: Context) {
  const open = await openOf(runtime, context)
  const hooks = (await runtime.agent(context)).extensions.flatMap((extension) => extension.hooks ?? [])
    .filter((hook) => hook.task === ToolTask.definition.name).map((hook) => hook.handlers as Partial<ToolHooks>)
  const ended: { id: string; name: string; result: ToolExecutionResult }[] = []
  for (const [id, { name, arguments: args }] of open) {
    const waited = await runtime.memo(askedMemo(id), context) && !await runtime.memo(allowedMemo(id), context)
    let result: ToolExecutionResult = {
      isError: true,
      diagnostics: [waited
        ? { severity: 'error', code: 'abandoned', message: `${name} was not started: Superego stopped while it waited for your answer.` }
        : { severity: 'error', code: 'interrupted', message: INTERRUPTED }],
    }
    for (const hook of hooks) {
      try {
        result = await hook.afterTool?.({ type: 'toolCall', id, name, arguments: args }, result, runtime, context) ?? result
      } catch (error) {
        if (runtime.signal.aborted) throw error
        runtime.report(error)
      }
    }
    ended.push({ id, name, result })
  }
  await runtime.commit(async (tx) => {
    for (const { id, name, result } of ended) {
      const diagnostics = [...result.diagnostics ?? []]
      await tx.appendEntry(ToolResultEntry, runtime.conversationId, {
        data: { diagnostics },
        model: [{
          role: 'toolResult',
          toolCallId: id,
          toolName: name,
          content: [...result.output ?? [], ...diagnostics.map((d) => ({ type: 'text' as const, text: d.message }))],
          ...(result.details !== undefined ? { details: result.details } : {}),
          isError: result.isError ?? false,
          timestamp: runtime.now(),
        }],
      })
    }
    return { status: 'terminal', outcome: { status: 'failed', error: { message: INTERRUPTED } } }
  }, context)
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
        if (await runtime.memo<boolean>('ran', context)) return endInterrupted(runtime, context)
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

export type PendingApproval = {
  id: string
  thread: string
  title: string
  always?: unknown
}

export type ApprovalAnswer = {
  choice: 'allow' | 'always' | 'deny'
}

/**
 * Per-thread approval queue for external agent permissions: publishes waiting approvals in a scoped value,
 * contributes `{ kind: 'permission', msg }` status, and validates/resolves user answers.
 */
export function createApprovalQueue<Approval extends PendingApproval & Json, Answer extends ApprovalAnswer>(
  superego: Pick<DaemonApi, 'scopedValue' | 'status' | 'invalidate'>,
  options: { key: string; vendor: string },
) {
  const waiting = superego.scopedValue<Approval[]>(options.key, [])
  const answers = new Map<string, (answer: Answer) => void>()

  superego.status((thread) => {
    const first = waiting.get(thread)[0]
    return first ? { kind: 'permission', msg: first.title } : undefined
  })

  /** Publish `approval` as waiting until it's answered, or withdrawn (`signal`): the answer. */
  async function ask(approval: Approval, signal: AbortSignal): Promise<Answer> {
    signal.throwIfAborted()
    const answered = new Promise<Answer>((resolve, reject) => {
      answers.set(approval.id, resolve)
      signal.addEventListener('abort', () => reject(new Error('Withdrawn: the turn stopped')), { once: true })
    })
    waiting.update(approval.thread, (list) => [...list.filter((a) => a.id !== approval.id), approval])
    superego.invalidate()
    try {
      return await answered
    } finally {
      answers.delete(approval.id)
      const left = waiting.get(approval.thread).filter((a) => a.id !== approval.id)
      if (left.length) waiting.set(approval.thread, left)
      else waiting.delete(approval.thread)
      superego.invalidate()
    }
  }

  function answer(id: string, response: Answer): null {
    const resolve = answers.get(id)
    if (!resolve) throw new RpcError('not_found', 'That is no longer waiting')
    const approval = waiting.scopes().flatMap((scope) => waiting.get(scope)).find((a) => a.id === id)
    if (response.choice === 'always' && !approval?.always) {
      throw new RpcError('invalid', `${options.vendor} offers no "always" for this`)
    }
    // Taken now, so a second answer at the same moment (another window) is told it's no longer waiting.
    answers.delete(id)
    resolve(response)
    return null
  }

  return { ask, answer }
}

/** How often an external CLI is re-checked while threads wait for it to be signed in. */
const SIGN_IN_POLL_MS = 30_000

/**
 * Tracks threads waiting for an external CLI to be signed in: persists `signedOut` in thread state across daemon
 * restarts, contributes `{ kind: 'auth', msg }` status, polls `check` while any thread waits, and resumes waiting
 * threads once signed in.
 */
export function createAuthWait<Kept extends { signedOut?: boolean } & Json>(
  superego: Pick<DaemonApi, 'scopedValue' | 'status' | 'invalidate' | 'threads'>,
  kept: ThreadState<Kept>,
  options: {
    key: string
    label: string
    cli: string
    signInMessage: string
    check(): Promise<unknown>
    onCheckError(error: unknown): void
  },
) {
  const signedOut = superego.scopedValue<boolean>(options.key, false)
  const pendingWrites = new Set<Promise<void>>()
  let polling: ReturnType<typeof setInterval> | undefined

  const keepWaiting = (thread: string, waits: boolean) => {
    const write = kept.update(thread, (current) => {
      const { signedOut: _, ...rest } = (current ?? {}) as Record<string, unknown>
      return (waits ? { ...rest, signedOut: true } : rest) as Kept
    }).catch((error: unknown) => {
      console.error(`${options.label}: keeping whether thread ${thread} waits for ${options.cli} to be signed in failed:`, error)
    })
    pendingWrites.add(write)
    void write.finally(() => pendingWrites.delete(write))
  }

  const poll = () => {
    if (signedOut.scopes().length && !polling) {
      polling = setInterval(() => void options.check().catch(options.onCheckError), SIGN_IN_POLL_MS)
      polling.unref?.()
    } else if (!signedOut.scopes().length && polling) {
      clearInterval(polling)
      polling = undefined
    }
  }

  const wait = (thread: string) => {
    signedOut.set(thread, true)
    keepWaiting(thread, true)
    superego.invalidate()
    poll()
  }

  const clear = (thread: string) => {
    if (!signedOut.get(thread)) return
    signedOut.delete(thread)
    keepWaiting(thread, false)
    superego.invalidate()
    poll()
  }

  const isWaiting = (thread: string) => Boolean(signedOut.get(thread))

  /** The CLI is signed in now: the threads waiting for it go on. */
  async function resumeAll() {
    for (const thread of signedOut.scopes()) {
      // Sent to meanwhile (or archived), while the one before it was going on: it doesn't wait any more.
      if (!signedOut.get(thread)) continue
      clear(thread)
      try {
        await (await superego.threads.conversation(thread)).submit({ type: 'continue' }, BACKGROUND_CONTEXT)
      } catch (error) {
        console.error(`${options.label}: going on with thread ${thread} once ${options.cli} was signed in failed:`, error)
      }
    }
  }

  /**
   * The threads that waited before the daemon last stopped wait again: those still showing the turn's error (not
   * archived, nor sent to since). Any other's mark is stale, and goes.
   */
  async function restore() {
    for (const thread of await superego.threads.list()) {
      if (signedOut.get(thread.id) || !(await kept.get(thread.id))?.signedOut) continue
      if (thread.status.state === 'error') signedOut.set(thread.id, true)
      else keepWaiting(thread.id, false)
    }
    superego.invalidate()
    poll()
  }

  superego.status((thread) => (signedOut.get(thread) ? { kind: 'auth', msg: options.signInMessage } : undefined))

  async function close() {
    if (polling) { clearInterval(polling); polling = undefined }
    await Promise.all(pendingWrites)
  }

  return { wait, clear, isWaiting, resumeAll, restore, close }
}

/** Persists and clears vendor quota rejections on a thread's state, invalidating thread facts on each change. */
export function createQuotaTracker<Kept extends { quota?: Quota } & Json, Quota>(
  superego: Pick<DaemonApi, 'invalidate'>,
  kept: ThreadState<Kept>,
  label: string,
) {
  const pendingWrites = new Set<Promise<void>>()

  async function record(thread: string, rejection: Quota) {
    try {
      await kept.update(thread, (current) => ({ ...((current ?? {}) as Record<string, unknown>), quota: rejection }) as Kept)
      superego.invalidate()
    } catch (error) {
      console.error(`${label}: keeping thread ${thread}'s quota rejection failed:`, error)
    }
  }

  function clear(thread: string) {
    const write = kept.update(thread, (current) => {
      const { quota: _, ...rest } = (current ?? {}) as Record<string, unknown>
      return rest as Kept
    }).then(
      () => superego.invalidate(),
      (error: unknown) => console.error(`${label}: clearing thread ${thread}'s quota state failed:`, error),
    )
    pendingWrites.add(write)
    void write.finally(() => pendingWrites.delete(write))
  }

  const drain = () => Promise.all(pendingWrites).then(() => {})

  return { record, clear, drain }
}
