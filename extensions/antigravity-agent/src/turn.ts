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
import { AssistantEntry, defineDoc, LiveDoc, ToolResultEntry, type Agent, type EntryId, type ToolSlot, type UserInput } from '@earendil-works/pi-durable'
import type { AssistantMessage, Message, ToolCall } from '@earendil-works/pi-ai'
import type { ToolCallRecord } from '@superegotools/daemon'
import { askAboutCall, createTurnTask, createWriteQueue, deferred, failTurn, inputsSince, openOf, type ExternalTurnRuntime } from '@superegotools/daemon/agent-runner'
import { splitToolName, type CallDetails } from '@superegotools/mcp-servers/shared'
import type { Json } from '@superegotools/protocol'
import { AcpError, AgyProcess, authRequired, ENDED, quotaRejectionOf, supportsPromptAppend, TIMED_OUT, type AgyProcesses, type ConfigOption, type ContentBlock, type InitializeResponse, type LoadedSession, type McpServerConfig, type PermissionOption, type PermissionOutcome, type PermissionRequest, type PromptResponse, type SessionResponse, type SessionUpdate, type ToolCallInfo } from './acp.ts'
import { NOT_INSTALLED } from './agy.ts'
import { McpCallTracker } from './call-tracker.ts'
import { ThreadMcpTransport, type McpToolProvider, type McpTurnBinding } from './mcp.ts'
import { appendChunk, assistantMessage, contentText, toolCall, toolResultMessage, unwrapMcpCall } from './messages.ts'
import { MCP_SERVER_NAME, SESSION_RECOVERY_KIND, SIGN_IN, type AcpSessionMode, type AntigravityAgentOptions, type Answer, type Approval, type ApprovalMcp, type BridgeHealth, type Kept, type Mode, type QuotaRejection } from './shared.ts'
import { appendedPrompt as renderAntigravityPrompt, applyLoadedTools, BASE_OFFERED, formatLoadedExtension, forwardedName, forwardedServers, forwardedToolProvider, isReadOnly, LOAD_EXTENSION, NO_SERVERS, normalizeSuperegoToolName, notLoaded, OFFERED, offeredTools, runTool, SECTIONS, serversPrompt, superegoToolProvider, type ToolRun } from './tools.ts'

/**
 * A thread's Antigravity session: its id, resumed by every turn after the first, and the context it belongs to (`head`,
 * the reset that began it: a thread started over starts a new session). Starts empty in a fork: a fork is the
 * thread's, not the session's. `servers`: what it was last told of the thread's MCP servers (`serversPrompt`), as its
 * system prompt is only read when it's made; nothing yet, or since it compacted, when unset. `interrupted`: the last of
 * the calls Superego stopped during that it was told of (`interruptedCalls`).
 */
export type Session = { id?: string; head?: number | null; servers?: string; interrupted?: EntryId }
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

/**
 * The calls to the thread's MCP servers that Superego stopped during, after `told`: Antigravity went with Superego, so
 * its session has no result for them, only the transcript.
 */
function interruptedCalls(entries: readonly { id: EntryId; model?: readonly unknown[] }[], told: EntryId | undefined): { id: EntryId; text: string }[] {
  return entries.filter((entry) => told === undefined || entry.id > told).flatMap(({ id, model }) => ((model ?? []) as Message[]).flatMap((m) =>
    m.role === 'toolResult' && splitToolName(m.toolName) && (m.details as CallDetails | undefined)?.interrupted ? [{ id, text: contentText(m.content) }] : []))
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

/** The option to auto-select for `bypass-permissions` (`allow_once` only so global `agy` settings are never mutated). */
export function autoAllowOption(mode: Mode, options: readonly PermissionOption[]): PermissionOption | undefined {
  if (mode !== 'bypass-permissions') return undefined
  return options.find((o) => o.kind === 'allow_once')
}

/** The ACP `mode` config option corresponding to a Superego mode (`bypass-permissions` stays in `default` on warm sessions). */
export function acpMode(mode: Mode): AcpSessionMode {
  return mode === 'bypass-permissions' ? 'default' : mode
}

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
  /** What the thread's MCP servers offer this turn, by name: Superego's own tools, and each server forwarded. */
  providers: ReadonlyMap<string, McpToolProvider>
  takeProcess: () => Promise<AgyProcess>
  reportHealth: (health: BridgeHealth) => void
}

/**
 * Acquire or resume an Antigravity session on a clean process (retrying once automatically on transient transport
 * failures, then asking the user Retry vs Start fresh), commit `SessionDoc`, and apply model/effort/mode options.
 */
async function acquireSession(
  initial: AgyProcess,
  setup: SessionSetupContext,
): Promise<{ open: LoadedSession; agy: AgyProcess; unbindMcp: () => void }> {
  const { runtime, host, agent, context, thread, cwd, head, session, resume, choices, tools, providers, takeProcess, reportHealth } = setup
  const conversationId = runtime.conversationId
  let agy = initial
  let bindings: McpTurnBinding[] = []
  const unbindMcp = () => { for (const binding of bindings.splice(0)) binding.unbind() }
  const bindMcp = () => {
    unbindMcp()
    // Its transports are this turn's providers: a process is only reused with the same ones (its key).
    bindings = agy.mcps.map((mcp) => mcp.bindTurn(providers.get(mcp.name)!, runtime.signal))
  }
  const mcpServersOf = (): McpServerConfig[] => agy.mcps.map((mcp) => mcp.serverConfig)
  const retireProcess = () => {
    unbindMcp()
    agy.close()
  }
  const ensureCleanProcess = async () => {
    if (!agy.closed) return
    agy = await withAbort(takeProcess(), runtime.signal)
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
        const doc = await tx.doc(SessionDoc, conversationId)
        Object.assign(doc, { id, head } satisfies Session)
        delete doc.servers
        return undefined
      }, context)
    }
    // The model first: the levels it takes are its own.
    for (const [configId, value] of [['model', choices.model], ['thought_level', choices.effort], ['mode', acpMode(choices.mode)]] as const) {
      if (!value || current(open.options, configId) === value) continue
      const offered = open.options.find((o) => o.id === configId)?.options
      if (configId === 'thought_level' && offered && !offered.some((o) => o.value === value)) {
        console.error(`Antigravity: thread ${thread}'s model takes no thinking level ${value} (${offered.map((o) => o.value).join(', ')}): going on with ${current(open.options, configId) ?? 'its own'}`)
        continue
      }
      const changed = await withAbort(agy.client.setConfigOption(open.id, configId, value), runtime.signal)
      if (changed.configOptions) open.options = changed.configOptions
    }
    return { open, agy, unbindMcp }
  } catch (error) {
    unbindMcp()
    if (runtime.signal.aborted) {
      // Close a process aborted mid-setup rather than detaching it back into the pool.
      agy.close()
      runtime.signal.throwIfAborted()
    }
    if (providers.has(MCP_SERVER_NAME) && !agy.mcp?.verified) {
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
  // Antigravity's /compact may drop what it's told with it: that waits for the next message.
  const compacts = prompt.some((block) => block.type === 'text' && /^\/compact\b/.test(block.text))
  const interrupted = compacts ? [] : interruptedCalls(view.entries, session?.interrupted)
  // After the user's own words, so a command of Antigravity's still starts the message.
  if (interrupted.length) prompt.push({
    type: 'text',
    text: `<interrupted_calls>\nSuperego stopped during these calls. They had no result yet, and weren't sent again:\n\n${interrupted.map((call) => call.text).join('\n\n')}\n</interrupted_calls>`,
  })
  if (!prompt.length) return failTurn(runtime, host, 'Nothing to send', context)
  const head = view.head?.id ?? null
  const resume = session?.id && session.head === head ? session.id : undefined
  const choices = host.options(thread)
  const cwd = agent.cwd ?? process.cwd()
  const args = choices.sandbox ? ['--sandbox'] : []
  const tools = offeredTools(agent)
  const loadedTools = new Set(agent.tools.filter((t) => OFFERED.has(t.name)).map((t) => t.name))
  const forwarded = forwardedServers(agent)
  const servers = await serversPrompt(runtime, agent, context)

  const { write, show, drain } = createWriteQueue(runtime, conversationId, context)

  // ── Tool calls: their rows, live progress/details, and MCP correlation ───────────────────────────────────────────
  const tracker = new McpCallTracker((id, value) => {
    show((doc) => { const slot = doc.tools?.find((s) => s.callId === id); if (slot) slot.details = value })
  })
  let updates: Promise<void> = Promise.resolve()
  const queuedUpdates: SessionUpdate[] = []
  const hasQueuedClaim = () => queuedUpdates.some(
    (u) => (u.sessionUpdate === 'tool_call' || u.sessionUpdate === 'tool_call_update') && tracker.couldClaim(u as ToolCallInfo),
  )

  /** Execute one of the thread's tools (Superego's or a forwarded server's) over MCP, correlating progress/details and rich results with its ACP row. */
  const runHostTool = async (
    tool: (typeof tools)[number],
    toolArgs: Record<string, unknown>,
    callId: string,
    signal: AbortSignal,
  ): Promise<ToolRun> => {
    const combined = AbortSignal.any([signal, runtime.signal])
    await updates
    const handle = tracker.startMcp(tool.name, toolArgs, callId)
    try {
      // `tools/list` registers deferred host tools at startup because agy reads `tools/list` once on connect and the
      // loopback HTTP bridge has no `list_changed` push; dispatch stays gated here until `load_extension` unlocks them.
      if (OFFERED.has(tool.name) && !loadedTools.has(tool.name)) {
        const refused: ToolRun = {
          content: [{ type: 'text', text: notLoaded(agent, tool.name) }],
          isError: true,
        }
        handle.finish(refused)
        return refused
      }
      let run = await runTool(tool, toolArgs, {
        runtime,
        callId: handle.effectiveCallId(),
        signal: combined,
        context,
        threadLabel: 'an Antigravity thread',
        allowed: OFFERED,
        details: (value) => handle.reportDetails(value),
      })
      if (tool.name === LOAD_EXTENSION && !run.isError && run.addTools?.length) {
        const extName = typeof toolArgs.name === 'string' ? toolArgs.name : 'extension'
        const sectionKeys = Array.isArray((run.details as { sections?: unknown } | undefined)?.sections)
          ? (run.details as { sections: unknown[] }).sections.filter((s): s is string => typeof s === 'string')
          : []
        const loaded = await applyLoadedTools(runtime, agent, run.addTools, {
          allowed: BASE_OFFERED,
          sections: sectionKeys,
          persist: write,
          label: 'Antigravity',
          context,
        })
        for (const added of loaded.added) loadedTools.add(added.name)
        if (loaded.added.length) {
          run = { ...run, content: [{ type: 'text', text: formatLoadedExtension(extName, loaded.added, loaded.sections) }] }
        }
      }
      handle.finish(run)
      return run
    } catch (error) {
      handle.discard()
      throw error
    }
  }

  const provider = host.mcpTools
    ? await host.mcpTools({ thread, runtime, agent, context })
    : (tools.length ? superegoToolProvider(tools, runHostTool) : undefined)
  const providers = new Map<string, McpToolProvider>(provider ? [[MCP_SERVER_NAME, provider]] : [])
  for (const [name, offered] of forwarded) providers.set(name, forwardedToolProvider(offered, runHostTool))

  const reportHealth = (health: BridgeHealth) => {
    host.bridgeHealth?.(thread, health)
  }
  /** How a process's bridges stand, all of them each time: one that connects says nothing of the others. */
  const reportBridges = (mcps: readonly ThreadMcpTransport[], at: number) => {
    const own = mcps.find((mcp) => mcp.name === MCP_SERVER_NAME)
    const missed = mcps.filter((mcp) => mcp !== own && mcp.lastError).map((mcp) => forwardedName(mcp.name))
    reportHealth({
      ...(!own ? { state: 'unconfigured', offered: 0 }
        : own.verified ? { state: 'healthy', offered: tools.length || own.verified.count, verified: own.verified.count }
          : own.lastError ? { state: 'unhealthy', offered: tools.length, error: `Antigravity didn't connect to Superego's tools (${own.lastError})` }
            : { state: 'connecting', offered: tools.length }),
      ...(missed.length ? { missed } : {}),
      at,
    })
  }

  const key = JSON.stringify({
    executable,
    args,
    cwd,
    head,
    mcp: Boolean(provider),
    tools: host.mcpTools ? undefined : tools.map((t) => t.name).sort(),
    // Read only as it connects too: another extension's tool may take the place of one that only reads.
    readOnly: host.mcpTools ? undefined : tools.filter(isReadOnly).map((t) => t.name).sort(),
    // Whole, as Antigravity reads them only as it connects: a server's tools may change what they take, not only which.
    servers: [...forwarded].map(([name, offered]) => [name, offered.map((t) => [t.name, t.description, t.parameters])]),
  })
  const takeProcess = async () => {
    const { process: taken } = await host.processes.take(thread, key, async (onClosed) => {
      const mcps: ThreadMcpTransport[] = []
      reportHealth({ ...(provider ? { state: 'connecting', offered: tools.length } : { state: 'unconfigured', offered: 0 }), at: runtime.now() })
      try {
        for (const name of providers.keys()) {
          mcps.push(await ThreadMcpTransport.start({ thread, name, version: host.version, onHealth: ({ at }) => reportBridges(mcps, at) }))
        }
        return new AgyProcess({
          thread, key, executable, args, cwd, env: host.env(thread), version: host.version,
          mcps, onClosed,
        })
      } catch (error) {
        await Promise.all(mcps.map((mcp) => mcp.close()))
        if (provider) reportHealth({ state: 'unhealthy', offered: tools.length, error: error instanceof Error ? error.message : String(error), at: runtime.now() })
        throw error
      }
    })
    if (runtime.signal.aborted) {
      taken.close()
      runtime.signal.throwIfAborted()
    }
    return taken
  }

  let agy: AgyProcess
  try {
    agy = await withAbort(takeProcess(), runtime.signal)
  } catch (error) {
    if (runtime.signal.aborted) runtime.signal.throwIfAborted()
    return failTurn(runtime, host, `Antigravity couldn't start the turn: ${error instanceof Error ? error.message : String(error)}`, context)
  }

  let open: LoadedSession
  let unbindMcp: () => void
  try {
    ;({ open, agy, unbindMcp } = await acquireSession(agy, {
      runtime, host, agent, context, thread, cwd, head, session, resume, choices, tools, providers,
      takeProcess, reportHealth,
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
            const detail = tracker.detailsOf(c.id)
            return { callId: c.id, name: c.name, status: 'running', ...(detail !== undefined ? { details: detail } : {}) }
          }),
        ]
      }
      return undefined
    })
  }
  /** A call Antigravity made (or asks about before saying it made it): its row. */
  const see = async (info: ToolCallInfo) => {
    const { isNew, call: made } = tracker.seeAcp(info)
    if (!isNew) return made
    content.push({ type: 'toolCall', id: info.toolCallId, ...made.call })
    await flush()
    return made
  }
  /** A call ended: its result, its slot gone, and extensions told. */
  const end = async (id: string) => {
    const ended = tracker.endAcp(id)
    if (!ended) return
    const { call: made, run, details } = ended
    const result = toolResultMessage(id, made.call.name, made.info, runtime.now(), run, details)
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
  /** Flush completed MCP runs that ACP didn't claim with a `tool_call`, recording native rows directly. */
  const flushUnpaired = async () => {
    const completed = tracker.takeUnpairedCompleted()
    if (!completed.length) return
    await flush()
    for (const unpaired of completed) {
      const resultMsg = {
        role: 'toolResult' as const,
        toolCallId: unpaired.callId,
        toolName: unpaired.name,
        content: unpaired.run.content,
        ...(unpaired.run.details !== undefined ? { details: unpaired.run.details } : {}),
        isError: unpaired.run.isError,
        timestamp: runtime.now(),
      }
      await write(async (tx) => {
        const doc = await tx.doc(LiveDoc, conversationId)
        delete doc.generation
        await tx.appendEntry(AssistantEntry, conversationId, {
          model: [assistantMessage([{ type: 'toolCall', id: unpaired.callId, name: unpaired.name, arguments: unpaired.args as ToolCall['arguments'] }], model())],
        })
        await tx.appendEntry(ToolResultEntry, conversationId, { data: { diagnostics: [] }, model: [resultMsg] })
        return undefined
      })
      const text = contentText(unpaired.run.content)
      host.ended({ thread, call: { id: unpaired.callId, name: unpaired.name, args: unpaired.args as Json }, result: { isError: unpaired.run.isError, ...(text ? { text } : {}) } })
    }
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
        // A later model chunk with no queued matching ACP tool_call behind it means ACP won't claim completed unpaired MCP runs.
        if (!hasQueuedClaim()) await flushUnpaired()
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
        if (!hasQueuedClaim()) await flushUnpaired()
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
    queuedUpdates.push(said)
    updates = updates.then(async () => {
      queuedUpdates.shift()
      await handle(said)
    }).catch((error: unknown) => {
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
    // Stopped meanwhile: nothing is allowed any more, Allow all or not.
    if (runtime.signal.aborted) return CANCELLED
    try {
      const auto = autoAllowOption(choices.mode, request.options)
      if (auto) return { outcome: { outcome: 'selected', optionId: auto.optionId } }
      const merged = tracker.infoOf(request.toolCall.toolCallId) ?? request.toolCall
      const approval = approvalOf({ ...request, toolCall: merged }, thread, runtime.now())
      const answer = await askAboutCall(runtime, approval.id, () => host.ask(approval, runtime.signal), context)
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
  const told = session?.id === sessionId ? session.servers : undefined
  if (servers && !compacts && servers !== (told ?? NO_SERVERS)) prompt.push({ type: 'text', text: servers })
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
    unbindMcp()
    if (runtime.signal.aborted) {
      // Detached once Antigravity ended the turn it was asked to stop (or went).
      void Promise.race([prompted.catch(() => {}), agy.done]).then(() => agy.detach(host.idleMs))
    } else agy.detach(host.idleMs)
  }
  runtime.signal.throwIfAborted()
  await updates
  if (timer) { clearTimeout(timer); timer = undefined }
  for (const mcp of agy.mcps) mcp.settle()
  const missed = agy.mcps.filter((mcp) => mcp.lastError).map((mcp) => mcp.name)
  if (missed.length) {
    console.error(`Antigravity: thread ${thread}'s agy didn't connect to ${missed.join(', ')}`)
    reportBridges(agy.mcps, runtime.now())
  }
  // Told once it answered: a message that failed is no telling.
  const knows = compacts ? undefined : servers ?? told
  if (promptError === undefined && knows !== told) {
    await write(async (tx) => {
      const doc = await tx.doc(SessionDoc, conversationId)
      if (knows === undefined) delete doc.servers
      else doc.servers = knows
      return undefined
    })
  }
  const outcome = classifyAntigravityOutcome({ promptError, broke, response, stderr: agy.stderr, now: runtime.now() })
  // Last-resort flush for any completed MCP runs that had no later ACP update before turn end.
  await flushUnpaired()
  // What it said is kept, answer or not: the last of it with the turn's usage.
  await flush(outcome.kind === 'completed' ? response?.usage : undefined)
  // Calls it never said ended: closed as they stand.
  for (const id of tracker.openAcpIds()) await end(id)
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
  await runtime.commit(async (tx) => {
    // Told only as the turn completes: one that fails, is stopped or is cut off itself says them again.
    if (interrupted.length) (await tx.doc(SessionDoc, conversationId)).interrupted = interrupted.at(-1)!.id
    return { status: 'terminal', outcome: { status: 'completed', result: { entryId } } }
  }, context)
}
