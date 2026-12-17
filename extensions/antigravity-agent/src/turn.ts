// An Antigravity thread's turn: a durable task (pi-durable's agent `runner`) that runs on the user's own `agy` over
// ACP. It attaches to the thread's `agy acp` (acp.ts: kept running between turns, or started for this one), goes on with
// the thread's session there (resumed in a new process, or a new session: with Superego's part of the prompt
// appended), sets its model, thinking level and mode as picked, gives it what the user said, appends what Antigravity
// says and does to the thread's conversation as it goes, publishes the answer as it streams, and completes with its
// answer. The run around it (working, done, failed, Stop, messages queued meanwhile) is pi-durable's.
//
// Within the turn:
// - each tool call gets its row as soon as Antigravity makes it (its entry, and a live slot while it runs), and its
//   result once it ends;
// - what Antigravity asks first (`session/request_permission`) waits on the user, as the thread's status says (the
//   host's approvals, with Allow, Deny and, when it offers it, Always);
// - Stop asks Antigravity to end its turn (`session/cancel`); what it asked meanwhile is answered cancelled;
// - "Authentication required" leaves the thread waiting for `agy` to be signed in (the host's).
import type { Context } from '@earendil-works/chord/context'
import type { JsonValue } from '@earendil-works/chord/json'
import { AssistantEntry, defineDoc, LiveDoc, ToolResultEntry, type Agent, type EntryId, type ToolSlot, type UserInput } from '@earendil-works/pi-durable'
import type { AssistantMessage, ToolCall } from '@earendil-works/pi-ai'
import type { ToolCallRecord } from '@superegotools/daemon'
import { createTurnTask, createWriteQueue, deferred, failTurn, inputsSince, openOf, type ExternalTurnRuntime, type TranscriptCall } from '@superegotools/daemon/agent-runner'
import type { Json } from '@superegotools/protocol'
import { AcpError, AgyProcess, authRequired, ENDED, quotaRejectionOf, supportsPromptAppend, TIMED_OUT, type AgyProcesses, type ConfigOption, type ContentBlock, type InitializeResponse, type LoadedSession, type McpServerConfig, type PermissionOption, type PermissionOutcome, type PermissionRequest, type PromptResponse, type SessionResponse, type SessionUpdate, type ToolCallInfo } from './acp.ts'
import { NOT_INSTALLED } from './agy.ts'
import { ThreadMcpTransport, type McpBridgeEvent, type McpToolProvider, type McpTurnBinding } from './mcp.ts'
import { appendChunk, assistantMessage, contentText, toolCall, toolResultMessage, unwrapMcpCall } from './messages.ts'
import { MCP_SERVER_NAME, SESSION_RECOVERY_KIND, SIGN_IN, type AntigravityAgentOptions, type Answer, type Approval, type ApprovalMcp, type BridgeHealth, type Kept, type Mode, type QuotaRejection } from './shared.ts'
import { appendedPrompt as renderAntigravityPrompt, normalizeSuperegoToolName, offeredTools, runTool, SECTIONS, superegoToolProvider, type ToolRun } from './tools.ts'

/**
 * A thread's Antigravity session: its id, resumed by every turn after the first, and the context it belongs to (`head`,
 * the reset that began it: a thread started over starts a new session). Starts empty in a fork: a fork is the
 * thread's, not the session's.
 */
export type Session = { id?: string; head?: number | null }
export const SessionDoc = defineDoc<Session>({
  kind: 'antigravity-agent.session', version: 1, scope: 'conversation', history: 'latest', fork: 'initial',
  initial: () => ({}), checkpointWhen: () => true,
})

/** What a turn runs with: the user's `agy`, its environment, and the daemon's side of the thread. */
export type TurnHost = {
  /** Where the user's `agy` is; undefined when it isn't installed. */
  executable(): Promise<string | undefined>
  /** The environment it gets for `thread`'s turn (marked with the thread). */
  env(thread: string): Record<string, string>
  /** The thread a conversation is. */
  threadOf(conversationId: number): string | undefined
  /** How the thread runs: its profile's `antigravityAgent` with its own model and effort, and the mode it runs in. */
  options(thread: string): AntigravityAgentOptions & { mode: Mode }
  /** Wait for the user's answer to what Antigravity asks; rejects once `signal` aborts (the ask is withdrawn). */
  ask(approval: Approval, signal: AbortSignal): Promise<Answer>
  /** A place among the turns running at once on this machine, once there is one: what gives it back. */
  place(thread: string, signal: AbortSignal): Promise<() => void>
  /** Each thread's running `agy` (acp.ts). */
  processes: AgyProcesses
  /** How long a thread's `agy` waits for its next turn before it goes. */
  idleMs: number
  /** Superego's version, as `agy` is told it. */
  version: string
  /** A turn ended: what the thread keeps of it (its session, model, context, title). */
  ran(thread: string, kept: Kept): void
  /** A turn failed as `agy` isn't signed in: the thread waits for it to be. */
  signedOut(thread: string): void
  /** A turn was refused by a vendor usage/rate limit: persisted on the thread before the turn ends as failed. */
  quotaRejected?(thread: string, rejection: QuotaRejection): Promise<void> | void
  /** A tool call of the thread's Antigravity ended, named as the transcript has it: for extensions' `toolCalls`. */
  ended(record: ToolCallRecord): void
  /** Optional per-turn MCP tool provider override (primarily for tests); defaults to Superego's shared host tools. */
  mcpTools?(params: { thread: string; runtime: TurnRuntime; agent: Agent; context: Context }): Promise<McpToolProvider | undefined> | McpToolProvider | undefined
  /** Internal MCP host-tool bridge health transitions for this thread (verified `tools/list`, errors, reset on reconnect). */
  bridgeHealth?(thread: string, health: BridgeHealth): void
}

export type TurnRuntime = ExternalTurnRuntime
type Runtime = TurnRuntime
type Call = TranscriptCall

/** How often the answer as it streams is published. */
const PARTIAL_MS = 100
/** How long Stop waits for Antigravity to end its turn as asked, before its process goes. */
const STOP_MS = 2000

/**
 * What the user said in this run, as ACP content: its inputs (from its first entry on; a run continued without one,
 * the user's messages since the last answer), their text and images, after the notices extensions gave the thread
 * since its last answer.
 */
export function inputsOf(entries: readonly { id: EntryId; kind?: string; model?: readonly unknown[] }[], first: EntryId | undefined): ContentBlock[] {
  return inputsSince(entries, first, contentFor)
}

/** A user message's content (pi-ai's) as ACP's: its text, and its images. */
export function contentFor(content: UserInput): ContentBlock[] {
  if (typeof content === 'string') return content.trim() ? [{ type: 'text', text: content }] : []
  return content.flatMap((block): ContentBlock[] => {
    if (block.type === 'text') return block.text.trim() ? [{ type: 'text', text: block.text }] : []
    if (block.type === 'image') return [{ type: 'image', data: block.data, mimeType: block.mimeType }]
    return []
  })
}

export { SECTIONS }

/** What Superego appends to Antigravity's system prompt (a new session's `_meta`): native MCP discovery and the thread's sections. */
export async function appendedPrompt(runtime: Runtime, agent: Agent, context: Context, tools = offeredTools(agent)): Promise<string> {
  return renderAntigravityPrompt(runtime, agent, tools, context)
}

/** The turn task: `name` is its kind (pi-durable's agent `runner` names it). */
export function turnTask(name: string, host: TurnHost) {
  return createTurnTask(name, host, NOT_INSTALLED, runTurn)
}

/** A session as this process has it, from what ACP said of it. */
function loaded(response: SessionResponse, id = response.sessionId): LoadedSession {
  const tier = response._meta?.antigravity?.tier?.name
  return { id, options: response.configOptions ?? [], ...(tier ? { tier } : {}) }
}

const current = (options: readonly ConfigOption[], id: string) => options.find((o) => o.id === id)?.currentValue

/** The option the user's answer picks, of those Antigravity offered: undefined when none fits. */
export function optionFor(options: readonly PermissionOption[], { choice }: Answer): PermissionOption | undefined {
  const of = (kind: PermissionOption['kind']) => options.find((o) => o.kind === kind)
  if (choice === 'always') return of('allow_always')
  if (choice === 'allow') return of('allow_once') ?? of('allow_always')
  return of('reject_once') ?? of('reject_always')
}

function wrappedMcpApproval(
  call: ToolCallInfo,
  wrapped: NonNullable<ReturnType<typeof unwrapMcpCall>>,
  thread: string,
  at: number,
  always: PermissionOption | undefined,
): Approval {
  const structured = Boolean(wrapped.server || wrapped.tool || wrapped.args !== undefined)
  const previewObj = structured
    ? {
        ...(wrapped.server ? { server: wrapped.server } : {}),
        ...(wrapped.tool ? { tool: wrapped.tool } : {}),
        ...(wrapped.args !== undefined ? { arguments: wrapped.args } : {}),
      }
    : wrapped.rawInput
  const preview = Object.keys(previewObj).length ? JSON.stringify(previewObj, null, 2) : undefined
  const tool = wrapped.superegoTool ?? 'call_mcp_tool'
  const fallbackTitle = wrapped.server && wrapped.tool ? `${wrapped.server}:${wrapped.tool}` : 'call_mcp_tool'
  const mcp: ApprovalMcp | undefined = structured
    ? {
        ...(wrapped.server ? { server: wrapped.server } : {}),
        ...(wrapped.tool ? { tool: wrapped.tool } : {}),
        ...(wrapped.superegoTool ? { superegoTool: wrapped.superegoTool } : {}),
        ...(wrapped.args !== undefined ? { args: wrapped.args as { [key: string]: Json } } : {}),
      }
    : undefined
  return {
    id: call.toolCallId, thread, at, tool, title: call.title ?? fallbackTitle,
    ...(preview ? { preview } : {}), ...(always ? { always: always.name ?? 'Always allow' } : {}),
    ...(mcp ? { mcp } : {}),
  }
}

/** What Antigravity asks, as the user is asked it. */
export function approvalOf(request: PermissionRequest, thread: string, at: number): Approval {
  const call = request.toolCall
  const always = request.options.find((o) => o.kind === 'allow_always')
  const wrapped = unwrapMcpCall(call)
  if (wrapped) return wrappedMcpApproval(call, wrapped, thread, at, always)
  const { name, arguments: args } = toolCall(call)
  const command = name === 'bash' && typeof args.command === 'string' ? args.command : undefined
  const input = call.args ?? call.rawInput
  const preview = command ?? (input && typeof input === 'object' && Object.keys(input).length ? JSON.stringify(input, null, 2) : undefined)
  const canonicalName = call.name ? normalizeSuperegoToolName(call.name) : undefined
  const mcp: ApprovalMcp | undefined = canonicalName
    ? {
        ...(call.name && call.name !== canonicalName ? { server: MCP_SERVER_NAME } : {}),
        tool: call.name ?? canonicalName,
        superegoTool: canonicalName,
        ...(input && typeof input === 'object' && !Array.isArray(input) ? { args: input as { [key: string]: Json } } : {}),
      }
    : undefined
  return {
    id: call.toolCallId, thread, at, tool: call.name ?? name, title: call.title ?? command ?? name,
    ...(preview ? { preview } : {}), ...(call.kind ? { kind: call.kind } : {}), ...(always ? { always: always.name ?? 'Always allow' } : {}),
    ...(mcp ? { mcp } : {}),
  }
}

/** What the user is asked when resuming a prior Antigravity session fails for a non-auth reason. */
export function recoveryApproval(sessionId: string, thread: string, reason: string, at: number, attempt = 1): Approval {
  return {
    id: `session-recovery:${sessionId}:${attempt}:${at}`,
    thread,
    at,
    tool: 'session/resume',
    kind: SESSION_RECOVERY_KIND,
    title: "Couldn't resume Antigravity session",
    preview: `${reason}\n\nRetry resuming the previous session, or start a fresh Antigravity session. This thread's transcript stays here.`,
  }
}

/** Whether an error from `session/resume` is a transient transport failure worth one automatic retry. */
function isTransportFailure(error: unknown): boolean {
  return error instanceof AcpError && (error.code === ENDED || error.code === TIMED_OUT)
}

/** Wait for `promise`, rejecting promptly as soon as `signal` aborts. */
function withAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(signal.reason instanceof Error ? signal.reason : new Error('Aborted'))
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason instanceof Error ? signal.reason : new Error('Aborted'))
    signal.addEventListener('abort', onAbort, { once: true })
    promise.then(
      (value) => { signal.removeEventListener('abort', onAbort); resolve(value) },
      (error) => { signal.removeEventListener('abort', onAbort); reject(error) },
    )
  })
}

const CANCELLED: PermissionOutcome = { outcome: { outcome: 'cancelled' } }

/** An ACP failure, as the turn says it. */
function said(error: unknown, stderr: readonly string[]) {
  if (error instanceof AcpError) return error.code === ENDED || !stderr.length ? error.message : `${error.message}\n${stderr.slice(-3).join('\n')}`
  return error instanceof Error ? error.message : String(error)
}

export type AntigravityTurnOutcome =
  | { kind: 'completed' }
  | { kind: 'signed_out'; reason: string }
  | { kind: 'quota_rejected'; reason: string; rejection: QuotaRejection }
  | { kind: 'failed'; reason: string }

/** Classify an Antigravity turn's result (prompt error, update error, or stopReason) into one explicit outcome. */
export function classifyAntigravityOutcome(facts: {
  promptError?: unknown
  broke?: Error
  response?: PromptResponse
  stderr: readonly string[]
  now: number
}): AntigravityTurnOutcome {
  if (facts.promptError !== undefined) {
    if (authRequired(facts.promptError)) return { kind: 'signed_out', reason: SIGN_IN }
    const quota = quotaRejectionOf(facts.promptError, facts.now)
    if (quota) return { kind: 'quota_rejected', reason: quota.reason, rejection: quota }
    return { kind: 'failed', reason: said(facts.promptError, facts.stderr) }
  }
  if (facts.broke) return { kind: 'failed', reason: facts.broke.message }
  if (facts.response?.stopReason === 'cancelled') return { kind: 'failed', reason: 'Antigravity cancelled the turn' }
  if (facts.response?.stopReason === 'refusal') return { kind: 'failed', reason: 'Antigravity refused to go on' }
  return { kind: 'completed' }
}

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical)
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value as Record<string, unknown>).sort().map((k) => [k, canonical((value as Record<string, unknown>)[k])]))
  }
  return value
}

function sameArgs(a: unknown, b: unknown) {
  try { return JSON.stringify(canonical(a ?? {})) === JSON.stringify(canonical(b ?? {})) } catch { return false }
}

type SessionSetupContext = {
  runtime: Runtime
  host: TurnHost
  agent: Agent
  context: Context
  thread: string
  cwd: string
  head: number | null
  session: Session | undefined
  resume: string | undefined
  choices: AntigravityAgentOptions & { mode: Mode }
  tools: ReturnType<typeof offeredTools>
  provider: McpToolProvider | undefined
  takeProcess: () => Promise<{ process: AgyProcess; reused: boolean }>
  syncReusedHealth: (agy: AgyProcess, reused: boolean) => void
  reportHealth: (health: BridgeHealth) => void
}

/**
 * Acquire or resume an Antigravity session on a clean process (retrying once automatically on transient transport
 * failures, then asking the user Retry vs Start fresh), commit `SessionDoc`, and apply model/effort/mode options.
 */
async function acquireSession(
  initial: { agy: AgyProcess; reused: boolean },
  setup: SessionSetupContext,
): Promise<{ open: LoadedSession; agy: AgyProcess; mcpBinding: McpTurnBinding | undefined }> {
  const { runtime, host, agent, context, thread, cwd, head, session, resume, choices, tools, provider, takeProcess, syncReusedHealth, reportHealth } = setup
  const conversationId = runtime.conversationId
  let agy = initial.agy
  let reused = initial.reused
  let mcpBinding: McpTurnBinding | undefined
  const bindMcp = () => {
    mcpBinding?.unbind()
    mcpBinding = provider && agy.mcp ? agy.mcp.bindTurn(provider, runtime.signal) : undefined
  }
  const mcpServersOf = (): McpServerConfig[] => agy.mcp ? [agy.mcp.serverConfig] : []
  const retireProcess = () => {
    mcpBinding?.unbind()
    agy.close()
  }
  const ensureCleanProcess = async () => {
    if (!agy.closed) return
    ;({ process: agy, reused } = await withAbort(takeProcess(), runtime.signal))
    syncReusedHealth(agy, reused)
    bindMcp()
  }

  try {
    bindMcp()
    let init: InitializeResponse | undefined
    let found = resume ? agy.sessions.get(resume) : undefined
    if (found) init = await withAbort(agy.ready, runtime.signal)
    if (!found && resume) {
      let retriedTransport = false
      let attempt = 0
      while (!found) {
        try {
          await ensureCleanProcess()
          init = await withAbort(agy.ready, runtime.signal)
          found = loaded(await withAbort(agy.client.resumeSession(resume, cwd, mcpServersOf()), runtime.signal), resume)
        } catch (error) {
          if (authRequired(error) || quotaRejectionOf(error)) throw error
          if (runtime.signal.aborted) runtime.signal.throwIfAborted()
          // Always retire a wedged/failed process (including on TIMED_OUT) before retrying or starting fresh.
          retireProcess()
          // Transient transport failure before any prompt was sent: at most one automatic retry on a fresh process.
          // If that retry fails (including initialize failure), fall through to human recovery.
          if (isTransportFailure(error) && !retriedTransport) {
            retriedTransport = true
            console.error(`Antigravity: resuming thread ${thread}'s session ${resume} hit a transport failure, retrying:`, said(error, agy.stderr))
            continue
          }
          const detail = said(error, agy.stderr)
          console.error(`Antigravity: resuming thread ${thread}'s session ${resume} failed:`, detail)
          attempt++
          let answer: Answer
          try {
            answer = await host.ask(recoveryApproval(resume, thread, detail, runtime.now(), attempt), runtime.signal)
          } catch (askError) {
            // Withdrawn because the turn was stopped: leave SessionDoc intact and abort cleanly.
            if (runtime.signal.aborted) runtime.signal.throwIfAborted()
            const err = askError instanceof Error ? askError : new Error(String(askError))
            console.error(`Antigravity: asking for session recovery on thread ${thread} failed:`, err)
            runtime.report(err)
            throw new Error(`Couldn't ask for session recovery: ${err.message}`)
          }
          // User explicitly chose "Start fresh": process was already retired above, so session/new uses a clean one.
          if (answer.choice === 'deny') break
        }
      }
    }
    if (!found) {
      await ensureCleanProcess()
      init = await withAbort(agy.ready, runtime.signal)
      const append = supportsPromptAppend(init) ? await withAbort(appendedPrompt(runtime, agent, context, tools), runtime.signal) : undefined
      found = loaded(await withAbort(agy.client.newSession(cwd, append, mcpServersOf()), runtime.signal))
    }
    const open = found
    agy.sessions.set(open.id, open)
    // Never commit a stale SessionDoc if Stop arrived during setup.
    runtime.signal.throwIfAborted()
    if (open.id !== session?.id || session.head !== head) {
      const id = open.id
      await runtime.commit(async (tx) => {
        runtime.signal.throwIfAborted()
        Object.assign(await tx.doc(SessionDoc, conversationId), { id, head } satisfies Session)
        return undefined
      }, context)
    }
    // The model first: the levels it takes are its own.
    for (const [configId, value] of [['model', choices.model], ['thought_level', choices.effort], ['mode', choices.mode]] as const) {
      if (!value || current(open.options, configId) === value) continue
      const offered = open.options.find((o) => o.id === configId)?.options
      if (configId === 'thought_level' && offered && !offered.some((o) => o.value === value)) {
        console.error(`Antigravity: thread ${thread}'s model takes no thinking level ${value} (${offered.map((o) => o.value).join(', ')}): going on with ${current(open.options, configId) ?? 'its own'}`)
        continue
      }
      const changed = await withAbort(agy.client.setConfigOption(open.id, configId, value), runtime.signal)
      if (changed.configOptions) open.options = changed.configOptions
    }
    return { open, agy, mcpBinding }
  } catch (error) {
    mcpBinding?.unbind()
    if (runtime.signal.aborted) {
      // Close a process aborted mid-setup rather than detaching it back into the pool.
      agy.close()
      runtime.signal.throwIfAborted()
    }
    if (provider && !agy.mcp?.verified) {
      reportHealth({ state: 'unhealthy', offered: tools.length, error: agy.mcp?.lastError ?? said(error, agy.stderr), at: runtime.now() })
    }
    // An `agy` that couldn't start the turn isn't kept: what failed it (its sign-in, say) is read as it starts.
    agy.close()
    throw Object.assign(new Error('setup'), { cause: error, stderr: agy.stderr })
  }
}

async function runTurn(runtime: Runtime, executable: string, host: TurnHost, context: Context) {
  const conversationId = runtime.conversationId
  const thread = host.threadOf(conversationId) ?? String(conversationId)
  const [view, live, session, agent] = await Promise.all([
    runtime.context(conversationId, context),
    runtime.snapshot(LiveDoc, conversationId, context),
    runtime.snapshot(SessionDoc, conversationId, context),
    runtime.agent(context),
  ])
  const prompt = inputsOf(view.entries, live?.run?.first)
  if (!prompt.length) return failTurn(runtime, host, 'Nothing to send', context)
  const head = view.head?.id ?? null
  const resume = session?.id && session.head === head ? session.id : undefined
  const choices = host.options(thread)
  const cwd = agent.cwd ?? process.cwd()
  const args = choices.sandbox ? ['--sandbox'] : []
  const tools = offeredTools(agent)

  const { write, show, drain } = createWriteQueue(runtime, conversationId, context)

  // ── Tool calls: their rows, live progress/details, and MCP correlation ───────────────────────────────────────────
  /** Tool calls by ACP id: what Antigravity said of each, as the transcript names it, whether it ended, and whether paired with an MCP run. */
  const calls = new Map<string, { info: ToolCallInfo; call: Call; done: boolean; paired: boolean }>()
  /** Live and final native renderer details reported by Superego host tools, keyed by ACP `toolCallId`. */
  const callDetails = new Map<string, JsonValue>()
  /** Completed Superego host-tool runs (preserving rich content such as images, and details), keyed by ACP `toolCallId`. */
  const mcpRuns = new Map<string, ToolRun>()
  /** Active MCP host-tool executions not yet paired with an ACP `tool_call` row. */
  const inFlightMcp: { name: string; args: Record<string, unknown>; pairedId?: string; latestDetails?: JsonValue }[] = []
  let updates: Promise<void> = Promise.resolve()
  let flushPending: ((usage?: PromptResponse['usage']) => Promise<void>) | undefined
  let currentModel = () => choices.model ?? 'antigravity'

  const reportDetails = (id: string, value: JsonValue) => {
    callDetails.set(id, value)
    show((doc) => { const slot = doc.tools?.find((s) => s.callId === id); if (slot) slot.details = value })
  }

  /** Find an open, unpaired ACP call matching an incoming MCP `tools/call`. */
  const findOpenAcpCall = (name: string, args: Record<string, unknown>, hintedId: string): string | undefined => {
    const hinted = calls.get(hintedId)
    if (hinted && !hinted.done && !hinted.paired) return hintedId
    let fallback: string | undefined
    for (const [id, entry] of calls) {
      if (entry.done || entry.paired || entry.call.name !== name) continue
      if (sameArgs(entry.call.arguments, args)) return id
      fallback ??= id
    }
    return fallback
  }

  /** Execute one of Superego's host tools over MCP, correlating progress/details and rich results with its ACP row. */
  const runHostTool = async (
    tool: (typeof tools)[number],
    toolArgs: Record<string, unknown>,
    callId: string,
    signal: AbortSignal,
  ): Promise<ToolRun> => {
    const combined = AbortSignal.any([signal, runtime.signal])
    await updates
    const matchedId = findOpenAcpCall(tool.name, toolArgs, callId)
    if (matchedId) calls.get(matchedId)!.paired = true
    const inflight: (typeof inFlightMcp)[number] = { name: tool.name, args: toolArgs, ...(matchedId ? { pairedId: matchedId } : {}) }
    if (!matchedId) inFlightMcp.push(inflight)
    try {
      const run = await runTool(tool, toolArgs, {
        runtime,
        callId: inflight.pairedId ?? callId,
        signal: combined,
        context,
        threadLabel: 'an Antigravity thread',
        details: (value) => {
          inflight.latestDetails = value
          if (inflight.pairedId) reportDetails(inflight.pairedId, value)
        },
      })
      if (!inflight.pairedId) await updates
      if (inflight.pairedId) {
        mcpRuns.set(inflight.pairedId, run)
        if (run.details !== undefined) callDetails.set(inflight.pairedId, run.details)
      } else if (!runtime.signal.aborted) {
        // ACP did not emit a `tool_call` update for this MCP call: record one native Superego row directly.
        await flushPending?.()
        const syntheticId = callId
        const resultMsg = {
          role: 'toolResult' as const,
          toolCallId: syntheticId,
          toolName: tool.name,
          content: run.content,
          ...(run.details !== undefined ? { details: run.details } : {}),
          isError: run.isError,
          timestamp: runtime.now(),
        }
        await write(async (tx) => {
          const doc = await tx.doc(LiveDoc, conversationId)
          delete doc.generation
          await tx.appendEntry(AssistantEntry, conversationId, {
            model: [assistantMessage([{ type: 'toolCall', id: syntheticId, name: tool.name, arguments: toolArgs as ToolCall['arguments'] }], currentModel())],
          })
          await tx.appendEntry(ToolResultEntry, conversationId, { data: { diagnostics: [] }, model: [resultMsg] })
          return undefined
        })
        const text = contentText(run.content)
        host.ended({ thread, call: { id: syntheticId, name: tool.name, args: toolArgs as Json }, result: { isError: run.isError, ...(text ? { text } : {}) } })
      }
      return run
    } finally {
      const idx = inFlightMcp.indexOf(inflight)
      if (idx >= 0) inFlightMcp.splice(idx, 1)
    }
  }

  const provider = host.mcpTools
    ? await host.mcpTools({ thread, runtime, agent, context })
    : (tools.length ? superegoToolProvider(tools, runHostTool) : undefined)

  const reportHealth = (health: BridgeHealth) => {
    host.bridgeHealth?.(thread, health)
  }
  const onBridgeEvent = (event: McpBridgeEvent) => {
    if (event.kind === 'verified') {
      reportHealth({ state: 'healthy', offered: tools.length || event.count, verified: event.count, at: event.at })
    } else {
      reportHealth({ state: 'unhealthy', offered: tools.length, error: event.error, at: event.at })
    }
  }

  const key = JSON.stringify({
    executable,
    args,
    cwd,
    head,
    mcp: Boolean(provider),
    tools: host.mcpTools ? undefined : tools.map((t) => t.name),
  })
  const takeProcess = async () => {
    const taken = await host.processes.take(thread, key, async (onClosed) => {
      let mcp: ThreadMcpTransport | undefined
      if (provider) {
        reportHealth({ state: 'connecting', offered: tools.length, at: runtime.now() })
        try {
          mcp = await ThreadMcpTransport.start({ thread, version: host.version, onHealth: onBridgeEvent })
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error)
          reportHealth({ state: 'unhealthy', offered: tools.length, error: message, at: runtime.now() })
          throw error
        }
      }
      try {
        return new AgyProcess({
          thread, key, executable, args, cwd, env: host.env(thread), version: host.version,
          ...(mcp ? { mcp } : {}), onClosed,
        })
      } catch (error) {
        await mcp?.close()
        throw error
      }
    })
    if (runtime.signal.aborted) {
      taken.process.close()
      runtime.signal.throwIfAborted()
    }
    return taken
  }

  if (!provider) reportHealth({ state: 'unconfigured', offered: 0, at: runtime.now() })

  let agy: AgyProcess
  let reused: boolean
  try {
    ;({ process: agy, reused } = await withAbort(takeProcess(), runtime.signal))
  } catch (error) {
    if (runtime.signal.aborted) runtime.signal.throwIfAborted()
    return failTurn(runtime, host, `Antigravity couldn't start the turn: ${error instanceof Error ? error.message : String(error)}`, context)
  }

  const syncReusedHealth = (proc: AgyProcess, isReused: boolean) => {
    if (!provider || !proc.mcp) return
    proc.mcp.setHealthListener(onBridgeEvent)
    if (isReused) {
      if (proc.mcp.verified) {
        reportHealth({ state: 'healthy', offered: tools.length || proc.mcp.verified.count, verified: proc.mcp.verified.count, at: proc.mcp.verified.at })
      } else if (proc.mcp.lastError) {
        reportHealth({ state: 'unhealthy', offered: tools.length, error: proc.mcp.lastError, at: runtime.now() })
      } else {
        reportHealth({ state: 'connecting', offered: tools.length, at: runtime.now() })
      }
    }
  }
  syncReusedHealth(agy, reused)

  let open: LoadedSession
  let mcpBinding: McpTurnBinding | undefined
  try {
    ;({ open, agy, mcpBinding } = await acquireSession({ agy, reused }, {
      runtime, host, agent, context, thread, cwd, head, session, resume, choices, tools, provider,
      takeProcess, syncReusedHealth, reportHealth,
    }))
  } catch (wrapped) {
    if (runtime.signal.aborted) runtime.signal.throwIfAborted()
    const setupError = wrapped instanceof Error && 'cause' in wrapped ? wrapped.cause : wrapped
    const setupStderr = wrapped instanceof Error && 'stderr' in wrapped ? (wrapped as { stderr: readonly string[] }).stderr : agy.stderr
    if (authRequired(setupError)) {
      host.signedOut(thread)
      return failTurn(runtime, host, SIGN_IN, context)
    }
    const quota = quotaRejectionOf(setupError, runtime.now())
    if (quota) {
      await host.quotaRejected?.(thread, quota)
      return failTurn(runtime, host, quota.reason, context)
    }
    return failTurn(runtime, host, `Antigravity couldn't start the turn: ${said(setupError, setupStderr)}`, context)
  }
  const sessionId = open.id

  const model = () => current(open.options, 'model') ?? choices.model ?? 'antigravity'
  currentModel = model
  /** What Antigravity has said since its last entry: text and thinking, then the tool calls that end it. */
  let content: AssistantMessage['content'] = []
  let timer: ReturnType<typeof setTimeout> | undefined
  const publish = () => {
    timer = undefined
    if (!content.length) return
    const message = assistantMessage(structuredClone(content), model())
    show((doc) => { doc.generation = { attempt: 1, message: message as never } })
  }

  // ── Tool calls: their rows, and their results ────────────────────────────────────────────────────────────────────
  let answer: EntryId | undefined
  /** Append what was said since the last entry, as an entry (its tool calls getting their live slots). */
  const flush = async (usage?: PromptResponse['usage']) => {
    if (timer) { clearTimeout(timer); timer = undefined }
    if (!content.length) return
    const message = assistantMessage(content, model(), usage)
    content = []
    const started = message.content.flatMap((c) => c.type === 'toolCall' ? [c] : [])
    await write(async (tx) => {
      const doc = await tx.doc(LiveDoc, conversationId)
      delete doc.generation
      const entry = await tx.appendEntry(AssistantEntry, conversationId, { model: [message] })
      if (message.stopReason === 'stop') answer = entry.id
      if (started.length) {
        doc.tools = [
          ...doc.tools ?? [],
          ...started.map((c): ToolSlot => {
            const detail = callDetails.get(c.id)
            return { callId: c.id, name: c.name, status: 'running', ...(detail !== undefined ? { details: detail } : {}) }
          }),
        ]
      }
      return undefined
    })
  }
  flushPending = flush
  /** A call Antigravity made (or asks about before saying it made it): its row. */
  const pairWithInFlight = (toolCallId: string, made: { call: Call; paired: boolean }) => {
    if (made.paired) return
    const pendingMcp = inFlightMcp.find((m) => !m.pairedId && m.name === made.call.name && sameArgs(m.args, made.call.arguments))
      ?? inFlightMcp.find((m) => !m.pairedId && m.name === made.call.name)
    if (pendingMcp) {
      pendingMcp.pairedId = toolCallId
      made.paired = true
      if (pendingMcp.latestDetails !== undefined) callDetails.set(toolCallId, pendingMcp.latestDetails)
    }
  }
  const see = async (info: ToolCallInfo) => {
    const known = calls.get(info.toolCallId)
    if (known) {
      merge(known.info, info)
      known.call = toolCall(known.info)
      pairWithInFlight(info.toolCallId, known)
      return known
    }
    const parsed = toolCall(info)
    const made = { info: { ...info }, call: parsed, done: false, paired: false }
    // Pair with an already-running MCP host tool call if it arrived slightly before ACP `tool_call`.
    pairWithInFlight(info.toolCallId, made)
    calls.set(info.toolCallId, made)
    content.push({ type: 'toolCall', id: info.toolCallId, ...made.call })
    await flush()
    return made
  }
  /** A call ended: its result, its slot gone, and extensions told. */
  const end = async (id: string) => {
    const made = calls.get(id)
    if (!made || made.done) return
    made.done = true
    const run = mcpRuns.get(id)
    const result = toolResultMessage(id, made.call.name, made.info, runtime.now(), run, callDetails.get(id))
    await write(async (tx) => {
      await tx.appendEntry(ToolResultEntry, conversationId, { data: { diagnostics: [] }, model: [result] })
      const doc = await tx.doc(LiveDoc, conversationId)
      const slots = (doc.tools ?? []).filter((s) => s.callId !== id)
      if (slots.length) doc.tools = slots
      else delete doc.tools
      return undefined
    })
    const text = contentText(result.content)
    host.ended({ thread, call: { id, name: made.call.name, args: made.call.arguments as Json }, result: { isError: result.isError, ...(text ? { text } : {}) } })
  }

  // ── What Antigravity says, one update at a time ──────────────────────────────────────────────────────────────────
  let context_: Kept['context']
  let title: string | undefined
  let broke: Error | undefined
  const handle = async (update: SessionUpdate) => {
    switch (update.sessionUpdate) {
      case 'agent_message_chunk':
      case 'agent_thought_chunk': {
        const chunk = (update as { content?: { type?: string; text?: string } }).content
        if (chunk?.type !== 'text' || !chunk.text) break
        // Said after a tool call: a message of its own, after the call's row.
        appendChunk(content, update.sessionUpdate === 'agent_message_chunk' ? 'text' : 'thinking', chunk.text)
        timer ??= setTimeout(publish, PARTIAL_MS)
        break
      }
      case 'tool_call':
      case 'tool_call_update': {
        const info = update as ToolCallInfo
        await see(info)
        if (info.status === 'completed' || info.status === 'failed') await end(info.toolCallId)
        break
      }
      case 'usage_update': {
        const { used, size } = update as { used?: number; size?: number }
        if (typeof used === 'number' && typeof size === 'number') context_ = { tokens: used, max: size }
        break
      }
      case 'session_info_update': {
        const said = (update as { title?: unknown }).title
        if (typeof said === 'string' && said) title = said
        break
      }
      case 'config_option_update': {
        const options = (update as { configOptions?: ConfigOption[] }).configOptions
        if (Array.isArray(options)) open.options = options
        break
      }
      default:
        // Commands it offers, plans, modes…: not shown. Unknown kinds are a newer agy's.
        break
    }
  }
  const update = (said: SessionUpdate) => {
    if (runtime.signal.aborted) return
    updates = updates.then(() => handle(said)).catch((error: unknown) => {
      if (runtime.signal.aborted) return
      broke ??= error instanceof Error ? error : new Error(String(error))
    })
  }

  // ── What Antigravity asks first ──────────────────────────────────────────────────────────────────────────────────
  const permission = async (request: PermissionRequest): Promise<PermissionOutcome> => {
    if (runtime.signal.aborted) return CANCELLED
    // Its row first, so what's asked about shows under it; surface any non-abort error rather than dropping it.
    const seen = updates.then(() => see(request.toolCall))
    updates = seen.then(() => {}, (error: unknown) => {
      if (runtime.signal.aborted) return
      const err = error instanceof Error ? error : new Error(String(error))
      console.error(`Antigravity: recording permission tool row on thread ${thread} failed:`, err)
      runtime.report(err)
      broke ??= err
    })
    // Still ask permission even if rendering the preview row failed.
    await seen.catch(() => {})
    try {
      const merged = calls.get(request.toolCall.toolCallId)?.info ?? request.toolCall
      const answer = await host.ask(approvalOf({ ...request, toolCall: merged }, thread, runtime.now()), runtime.signal)
      const option = optionFor(request.options, answer)
      if (!option) console.error(`Antigravity: no option of ${request.options.map((o) => o.kind).join(', ')} answers ${answer.choice}`)
      return option ? { outcome: { outcome: 'selected', optionId: option.optionId } } : CANCELLED
    } catch (error) {
      // Withdrawn: the turn stopped.
      if (runtime.signal.aborted) return CANCELLED
      const err = error instanceof Error ? error : new Error(String(error))
      console.error(`Antigravity: asking permission on thread ${thread} failed:`, err)
      runtime.report(err)
      broke ??= err
      // Ask Antigravity to end the turn so it doesn't wait forever after a cancelled permission outcome.
      agy.client.cancel(sessionId)
      return CANCELLED
    }
  }

  // ── The turn ─────────────────────────────────────────────────────────────────────────────────────────────────────
  agy.attach(sessionId, { update, permission })
  const prompted = agy.client.prompt(sessionId, prompt)
  // Stop: Antigravity is asked to end its turn; one that doesn't, goes.
  const stopped = deferred()
  const stop = () => {
    agy.client.cancel(sessionId)
    stopped.resolve()
    const gone = setTimeout(() => agy.close(), STOP_MS)
    gone.unref?.()
    void prompted.then(() => clearTimeout(gone), () => clearTimeout(gone))
  }
  runtime.signal.addEventListener('abort', stop, { once: true })
  let response: PromptResponse | undefined
  let promptError: unknown
  try {
    response = await Promise.race([prompted, stopped.promise.then(() => undefined)])
  } catch (error) {
    promptError = error
  } finally {
    runtime.signal.removeEventListener('abort', stop)
    // Unbind immediately so no stale MCP tool calls can execute after the turn ends or is stopped.
    mcpBinding?.unbind()
    if (runtime.signal.aborted) {
      // Detached once Antigravity ended the turn it was asked to stop (or went).
      void Promise.race([prompted.catch(() => {}), agy.done]).then(() => agy.detach(host.idleMs))
    } else agy.detach(host.idleMs)
  }
  runtime.signal.throwIfAborted()
  await updates
  if (timer) { clearTimeout(timer); timer = undefined }
  if (provider && !agy.mcp?.verified) {
    reportHealth({
      state: 'unhealthy',
      offered: tools.length,
      error: agy.mcp?.lastError ?? "Antigravity didn't connect to Superego's tools (tools/list was not called)",
      at: runtime.now(),
    })
  }
  const outcome = classifyAntigravityOutcome({ promptError, broke, response, stderr: agy.stderr, now: runtime.now() })
  // What it said is kept, answer or not: the last of it with the turn's usage.
  await flush(outcome.kind === 'completed' ? response?.usage : undefined)
  // Calls it never said ended: closed as they stand.
  for (const [id, made] of calls) if (!made.done) await end(id)
  if (outcome.kind === 'completed' && answer === undefined) {
    // It ended on a tool call, or said nothing: an answer of no words, with the turn's usage.
    await write(async (tx) => {
      answer = (await tx.appendEntry(AssistantEntry, conversationId, { model: [assistantMessage([{ type: 'text', text: '' }], model(), response?.usage)] })).id
      return undefined
    })
  }
  await drain()
  host.ran(thread, {
    sessionId, model: model(), ...(current(open.options, 'thought_level') ? { effort: current(open.options, 'thought_level')! } : {}),
    ...(context_ ? { context: context_ } : {}), ...(title ? { title } : {}), ...(open.tier ? { tier: open.tier } : {}),
  })
  if (outcome.kind !== 'completed') {
    // An `agy` that failed a turn isn't kept: what failed it is read again as the next one starts.
    agy.close()
    if (outcome.kind === 'signed_out') host.signedOut(thread)
    if (outcome.kind === 'quota_rejected') await host.quotaRejected?.(thread, outcome.rejection)
    return failTurn(runtime, host, outcome.reason, context, await openOf(runtime, context))
  }
  const entryId = answer!
  await runtime.commit(async () => ({ status: 'terminal', outcome: { status: 'completed', result: { entryId } } }), context)
}

/** What an update says of a call, over what was known: only what it says. */
function merge(into: ToolCallInfo, update: ToolCallInfo) {
  for (const [key, value] of Object.entries(update)) if (value !== undefined && key !== 'sessionUpdate') (into as Record<string, unknown>)[key] = value
}
