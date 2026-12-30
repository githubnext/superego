// A Claude Agent thread's turn: a durable task (pi-durable's agent `runner`) that runs on the user's own `claude`
// through the Agent SDK. It attaches to the thread's Claude Code (session.ts: kept running between turns, or started for
// this one, resuming the thread's session), gives it what the user said, appends what Claude Code says and does to the
// thread's conversation as it goes, publishes the answer as it streams, and completes with its answer. The run around it
// (working, done, failed, Stop, messages queued meanwhile) is pi-durable's.
//
// Within the turn:
// - a message the user sends now (a steer) goes in at once: placed in the conversation and given to Claude Code, which
//   takes it in mid-turn, or answers it next; the turn ends once Claude Code has answered all it was given;
// - each tool call gets its row as soon as Claude Code makes it (its entry, and a live slot while it runs), so what it
//   asks about, or a subagent's work, shows under the call it's for;
// - what Claude Code asks first (`canUseTool`) waits on the user, as the thread's status says: approvals (the host's,
//   with Allow, Deny and Always), its questions (through agent-ui's question card, the thread's own `ask_user`);
// - Superego's own tools reach it over an in-process MCP server bound to this thread (tools.ts);
// - a subagent's messages (under its Agent call) become that call's steps, kept with the thread by the host;
// - what Claude Code reports of the plan's limits goes to the host (a note), its compacting to the transcript, and how
//   full its context is, as the turn ends, to the thread's facts.
import type { CanUseTool, Options, PermissionResult, SDKMessage, SDKRateLimitInfo, SettingSource } from '@anthropic-ai/claude-agent-sdk'
import type { JsonValue } from '@earendil-works/chord/json'
import { NOTE_ENTRY, type Json } from '@superegotools/protocol'
import type { Context } from '@earendil-works/chord/context'
import type { Agent, EntryId, ToolSlot, UserInput } from '@earendil-works/pi-durable'
import { AssistantEntry, defineDoc, InboxDoc, LiveDoc, placeSteers, ToolResultEntry } from '@earendil-works/pi-durable'
import type { ToolCall } from '@earendil-works/pi-ai'
import type { ToolCallRecord } from '@superegotools/daemon'
import { askAboutCall, createTurnTask, createWriteQueue, deferred, failTurn, inputsSince, openOf, type ExternalTurnRuntime } from '@superegotools/daemon/agent-runner'
import { offeredTools, runTool } from '@superegotools/daemon/agent-tools'
import { approvalOf, askUserArgs, folderRules, questionsOf, resultOf } from './asks.ts'
import { explain, missingResumeSession, NOT_INSTALLED, signedOut } from './claude.ts'
import { assistantMessage, contentOf, partialAnswer, resultText, toolCall, toolResultMessage, type Block, type StreamEvent } from './messages.ts'
import { ClaudeProcess, type ClaudeProcesses, type Content, type TurnHandlers } from './session.ts'
import { limitOf, limitSaid, SERVER, SESSION_RECOVERY_KIND, SETTING_SOURCES, type Answer, type Approval, type ClaudeAgentOptions, type QuotaRejection, type SubagentSteps } from './shared.ts'
import { appendedPrompt } from './tools.ts'

/**
 * A thread's Claude Code session: its `session_id`, resumed by every turn after the first, and the context it belongs
 * to (`head`, the reset that began it: a thread started over starts a new session). What Claude Code said of itself
 * at the session's last start, for the thread's facts. Starts empty in a fork: a fork is the thread's, not the session's.
 */
export type Session = {
  id?: string
  head?: number | null
  version?: string
  model?: string
  /** Which credential Claude Code used (`apiKeySource`): `none` when it's the user's plan sign-in. */
  auth?: string
  /** The permission mode it ran in. */
  permissionMode?: string
}
export const SessionDoc = defineDoc<Session>({
  kind: 'claude-agent.session', version: 1, scope: 'conversation', history: 'latest', fork: 'initial',
  initial: () => ({}), checkpointWhen: () => true,
})

/**
 * What a turn runs with: the user's `claude`, its environment, the settings it may load in the thread's folder
 * (`sources`), and the daemon's side of the thread.
 */
export type TurnHost = {
  /** Where the user's `claude` is; undefined when it isn't installed. */
  executable(): Promise<string | undefined>
  /** The environment it gets for `thread`'s turn (without Anthropic credentials; marked with the thread). */
  env(thread: string): Record<string, string>
  /** Superego's plugin (its skills) for Claude Code to load, if it has one: a folder. */
  plugin?: string
  /**
   * The settings Claude Code loads for a turn of the thread whose conversation it is, in `cwd`: the user's own, and the
   * folder's only once the user allowed them as they are now (project.ts).
   */
  sources(conversationId: number, cwd: string): Promise<SettingSource[]>
  /** The thread a conversation is. */
  threadOf(conversationId: number): string | undefined
  /** How the thread's profile has its Claude Agent threads run (`claudeAgent`), as of its last send. */
  options(thread: string): ClaudeAgentOptions
  /** The tool rules the user said to always allow in `cwd` (always.ts). */
  rules(cwd: string): string[]
  /** How many times one was revoked there (always.ts). */
  revocations(cwd: string): number
  /** Always allow `rules` in `cwd` from now on. */
  remember(cwd: string, rules: string[]): Promise<void>
  /** Wait for the user's answer to what Claude Code asks; rejects once `signal` aborts (the ask is withdrawn). */
  ask(approval: Approval, signal: AbortSignal): Promise<Answer>
  /** Keep a subagent's work as it stands, under its Agent call `call` (the thread's own), for the call's row. */
  subagent(thread: string, call: string, work: SubagentSteps): void
  /**
   * A place among the turns running at once on this machine (parallel.ts), once there is one: what gives it back.
   * Rejects once `signal` aborts while it waits.
   */
  place(thread: string, signal: AbortSignal): Promise<() => void>
  /** Each thread's running Claude Code (session.ts). */
  processes: ClaudeProcesses
  /** How long a thread's Claude Code waits for its next turn before it goes. */
  idleMs: number
  /** A turn ended: how full the thread's context is, as Claude Code says, and the model it ran on. */
  ran(thread: string, facts: { context: { tokens: number; max: number }; model: string; auth?: string }): void
  /** Effective `apiKeySource` Claude Code reported on `system:init`. */
  auth?(thread: string, source: string): void
  /** Live health of Superego's in-process MCP bridge for this thread. */
  toolsHealth?(thread: string, health: { status: 'connected' } | { status: 'offline'; reason: string }): void
  /** What Claude Code reported of the plan's limits (`rate_limit_event`): the user's own, on this machine. */
  limit(info: SDKRateLimitInfo): void
  /** A turn was refused by a vendor usage/rate limit: persisted on the thread before the turn ends as failed. */
  quotaRejected?(thread: string, rejection: QuotaRejection): Promise<void> | void
  /** A turn failed as Claude Code isn't signed in: the thread waits for it to be. */
  signedOut(thread: string): void
  /**
   * A tool call of the thread's Claude Code ended (one of its own, or Superego's; its subagents' too), named as the
   * transcript has it: for extensions' `toolCalls`.
   */
  ended(record: ToolCallRecord): void
}

type Runtime = ExternalTurnRuntime

/** How often the answer as it streams is published. */
const PARTIAL_MS = 100
/** How long what Claude Code asks about a call waits for the call's row, before it's shown anyway. */
const ROW_WAIT_MS = 5000
/** How much of each subagent step's result its Agent call keeps. */
const STEP_TEXT = 2000

/**
 * What the user said in this run, as Claude Code is given it: its inputs (from its first entry on; a run continued
 * without one, the user's messages since the last answer), their text and images, after the notices extensions gave
 * the thread since its last answer (`threads.notice`). The files sent with them are named by path in their text
 * (`<attachment … path="…">`), for Claude Code to read.
 */
export function inputsOf(entries: readonly { id: EntryId; kind?: string; model?: readonly unknown[] }[], first: EntryId | undefined): Content {
  return inputsSince(entries, first, contentFor)
}

/** A user message's content (pi-ai's) as Messages API blocks: its text, and its images as image blocks. */
export function contentFor(content: UserInput): Content {
  if (typeof content === 'string') return content.trim() ? [{ type: 'text', text: content }] : []
  return content.flatMap((block): Content => {
    if (block.type === 'text') return block.text.trim() ? [{ type: 'text', text: block.text }] : []
    if (block.type === 'image') return [{ type: 'image', source: { type: 'base64', media_type: block.mimeType as 'image/png', data: block.data } }]
    return []
  })
}

/** The turn task: `name` is its kind (pi-durable's agent `runner` names it). */
export function turnTask(name: string, host: TurnHost) {
  return createTurnTask(name, host, NOT_INSTALLED, runTurn)
}

/** Aborts when either does. */
const either = (a: AbortSignal, b: AbortSignal) => AbortSignal.any([a, b])

/** How long Stop waits for Claude Code to end its turn as asked, before its process goes. */
const STOP_MS = 2000
/** How long a warm process's MCP status probe waits before continuing without blocking the turn. */
const MCP_STATUS_MS = 3000

export type McpServerInfo = { name: string; status: string; source?: string; error?: string }

/**
 * Evaluate whether Superego's real in-process SDK MCP bridge connected to Claude Code.
 * Uses `source === 'sdk'` when the CLI reports `source`, so a user/project/plugin server that happens to be named
 * "superego" is never misidentified as the host bridge. Falls back to name matching only when no entry carries
 * `source` (older CLIs that predate the field).
 */
export function hostBridgeHealth(
  servers: readonly McpServerInfo[],
  { expected = true }: { expected?: boolean } = {},
): { status: 'connected' } | { status: 'offline'; reason: string } {
  if (!expected) return { status: 'connected' }
  const sdk = servers.find((s) => s.name === SERVER && s.source === 'sdk')
  const hasSource = servers.some((s) => s.source !== undefined)
  const found = sdk ?? (!hasSource ? servers.find((s) => s.name === SERVER) : undefined)
  if (!found) {
    return { status: 'offline', reason: "Superego tools didn't connect to Claude Code (host bridge missing)." }
  }
  if (found.status !== 'connected') {
    const detail = found.error ? `${found.status}: ${found.error}` : found.status
    return { status: 'offline', reason: `Superego tools didn't connect to Claude Code (${detail}).` }
  }
  return { status: 'connected' }
}

async function probeMcpServers(claude: ClaudeProcess, signal: AbortSignal): Promise<McpServerInfo[] | undefined> {
  if (signal.aborted) return undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  let onAbort: (() => void) | undefined
  try {
    return await Promise.race([
      claude.mcpServers().catch((error: unknown) => {
        if (!signal.aborted) console.error('Claude Agent: checking MCP server status failed:', error)
        return undefined
      }),
      new Promise<undefined>((resolve) => {
        timer = setTimeout(() => resolve(undefined), MCP_STATUS_MS)
        timer.unref?.()
        onAbort = () => resolve(undefined)
        signal.addEventListener('abort', onAbort, { once: true })
      }),
    ])
  } finally {
    if (timer) clearTimeout(timer)
    if (onAbort) signal.removeEventListener('abort', onAbort)
  }
}

/** What the user is asked when resuming a prior Claude Code session fails because the session is missing. */
export function recoveryApproval(sessionId: string, thread: string, reason: string, at: number, attempt = 1): Approval {
  return {
    id: `session-recovery:${sessionId}:${attempt}:${at}`,
    thread,
    at,
    tool: 'session/resume',
    kind: SESSION_RECOVERY_KIND,
    title: "Couldn't resume Claude session",
    preview: `${reason}\n\nRetry resuming the previous session, or start a fresh Claude session. This thread's transcript stays here.`,
  }
}

export type ClaudeTurnOutcome =
  | { kind: 'completed'; entryId: EntryId }
  | { kind: 'signed_out'; reason: string }
  | { kind: 'quota_rejected'; reason: string; rejection: QuotaRejection }
  | { kind: 'missing_session'; reason: string }
  | { kind: 'failed'; reason: string }

export type ClaudeAttemptFacts = {
  answer: EntryId | undefined
  failure: string | undefined
  broke: Error | undefined
  settled: boolean
  refused: SDKRateLimitInfo | undefined
  rateLimited: boolean
  notSignedIn: boolean
  didWork: boolean
  reused: boolean
  resume: string | undefined
  stderr: readonly string[]
  now: number
}

/** Classify a finished Claude Code turn attempt into a single explicit outcome. */
export function classifyClaudeOutcome(facts: ClaudeAttemptFacts): ClaudeTurnOutcome {
  let failure = facts.failure
  // Refused for the plan's limits, said as Claude Code says it; not signed in, the thread waits for it to be.
  if (facts.refused) failure = limitSaid(facts.refused, true)
  if (facts.broke) failure ??= explain(facts.broke.message)
  if (failure === undefined && facts.answer === undefined) {
    failure = `Claude Code ended without an answer${facts.stderr.length ? `: ${facts.stderr.at(-1)}` : ''}`
  } else if (facts.broke && !facts.settled && facts.stderr.length && failure !== undefined && !failure.includes(facts.stderr.at(-1)!)) {
    failure = `${failure}\n${facts.stderr.slice(-5).join('\n')}`
  }
  if (failure === undefined) return { kind: 'completed', entryId: facts.answer! }
  if (facts.notSignedIn || signedOut(failure)) return { kind: 'signed_out', reason: failure }
  if (facts.refused || facts.rateLimited) {
    const parsed = facts.refused ? limitOf(facts.refused) : undefined
    const rejection: QuotaRejection = {
      reason: failure,
      at: facts.now,
      ...(parsed?.type ? { type: parsed.type } : facts.rateLimited ? { type: 'rate_limit' } : {}),
      ...(parsed?.resetsAt !== undefined ? { resetsAt: parsed.resetsAt } : {}),
    }
    return { kind: 'quota_rejected', reason: failure, rejection }
  }
  const detail = facts.stderr.length && !failure.includes(facts.stderr.at(-1)!)
    ? `${failure}\n${facts.stderr.slice(-5).join('\n')}`
    : failure
  if (!facts.reused && facts.resume && !facts.didWork && missingResumeSession(detail)) {
    return { kind: 'missing_session', reason: detail }
  }
  return { kind: 'failed', reason: failure }
}

type ClaudeBaseOptions = Omit<Options, 'abortController' | 'canUseTool' | 'mcpServers' | 'stderr'>

async function buildClaudeTurnConfig(
  runtime: Runtime,
  executable: string,
  host: TurnHost,
  agent: Agent,
  thread: string,
  head: number | null,
  context: Context,
) {
  const choices = host.options(thread)
  // Without a folder of its own, Claude Code runs in the daemon's. What that folder may give, narrowed to what the
  // profile picks: a profile can't load a folder's settings the user hasn't allowed.
  const cwd = agent.cwd ?? process.cwd()
  const may = await host.sources(runtime.conversationId, cwd)
  const settingSources: SettingSource[] = (choices.settingSources ?? [...SETTING_SOURCES]).filter((source) => may.includes(source))
  // Superego's own tools (the server this turn gives it, which stands in for any of Claude Code's of that name), the
  // profile's, and what the user said to always allow in the folder. Superego's are allowed here, not only in
  // `canUseTool`: in `auto`, Claude Code would ask its classifier first, a model request for every call.
  const allowedTools = [`mcp__${SERVER}`, ...choices.allowedTools ?? [], ...host.rules(cwd)]
  const tools = offeredTools(agent)
  const append = await appendedPrompt(runtime, agent, tools, context, { skill: Boolean(host.plugin) })
  // The profile's mode, else the machine's (Settings), else `auto`: never one Claude Code's own settings pick, bypassing
  // included.
  const mode = choices.permissionMode ?? 'auto'
  const baseOptions = {
    pathToClaudeCodeExecutable: executable,
    env: host.env(thread),
    ...(agent.cwd ? { cwd: agent.cwd } : {}),
    includePartialMessages: true,
    permissionMode: mode,
    // The thread's model and effort (picked in the model menu; on its model, else the machine's Thinking), else its
    // profile's, else Claude Code's own.
    ...(choices.model ? { model: choices.model } : {}),
    ...(choices.effort ? { effort: choices.effort } : {}),
    // Bypassing every check only when the profile or Settings says so; never from Claude Code's own settings.
    ...(mode === 'bypassPermissions' ? { allowDangerouslySkipPermissions: true } : {}),
    allowedTools,
    ...(choices.disallowedTools?.length ? { disallowedTools: choices.disallowedTools } : {}),
    settingSources,
    systemPrompt: { type: 'preset', preset: 'claude_code', append },
    // Superego's skills: a plugin of the daemon's, for this session alone (nothing written to the user's `~/.claude`).
    ...(host.plugin ? { plugins: [{ type: 'local' as const, path: host.plugin }] } : {}),
  } satisfies ClaudeBaseOptions
  // The thread's Claude Code, as this turn would start it: the one running when it was started so (and for the session
  // this turn goes on: a thread started over starts a new one), else a new one, resuming the session. Not one from before
  // a rule was revoked there: it may have been told to allow it while it ran, which `allowedTools` doesn't show.
  const key = JSON.stringify({ ...baseOptions, env: undefined, revocations: host.revocations(cwd), head, tools: tools.map((t) => t.name) })
  return { cwd, tools, baseOptions, key }
}

type AttemptPhase =
  | { kind: 'running'; resultText: string | undefined | null }
  | { kind: 'settling'; resultText: string | undefined }
  | { kind: 'settled' }
  | { kind: 'broken'; error: Error }
  | { kind: 'aborted' }

type AttemptConfig = {
  runtime: Runtime
  host: TurnHost
  context: Context
  thread: string
  head: number | null
  session: Session | undefined
  resume: string | undefined
  prompt: Content
  cwd: string
  tools: ReturnType<typeof offeredTools>
  baseOptions: ClaudeBaseOptions
  key: string
}

async function runAttempt({ runtime, host, context, thread, head, session, resume, prompt, cwd, tools, baseOptions, key }: AttemptConfig) {
  const conversationId = runtime.conversationId
  const options = { ...baseOptions, ...(resume ? { resume } : {}) } satisfies ClaudeBaseOptions
  const { write, show, drain } = createWriteQueue(runtime, conversationId, context)

  // The answer as it streams in, published at most every PARTIAL_MS, deferred like pi's own (PROGRESS_COMMIT).
  const partial = partialAnswer()
  let model = session?.model ?? 'claude'
  let timer: ReturnType<typeof setTimeout> | undefined
  const publish = () => {
    timer = undefined
    const content = partial.take()
    if (!content?.length) return
    const message = assistantMessage(content, model)
    show((doc) => { doc.generation = { attempt: 1, message: message as never } })
  }

  // ── Tool calls: their rows, and what they report ─────────────────────────────────────────────────────────────────
  /** Tool calls by id: Claude Code's name for each, to name its result, and what it was given. */
  const calls = new Map<string, string>()
  const inputs = new Map<string, ToolCall['arguments']>()
  const made = (use: { id: string; name: string; input: unknown }) => {
    const input = use.input && typeof use.input === 'object' ? use.input as ToolCall['arguments'] : {}
    calls.set(use.id, use.name)
    inputs.set(use.id, input)
    return input
  }
  const tell = (block: { tool_use_id: string; content?: unknown; is_error?: boolean | null }) => {
    const id = block.tool_use_id
    const { name, arguments: args } = toolCall(calls.get(id) ?? '', inputs.get(id) ?? {})
    const text = resultText(block)
    host.ended({ thread, call: { id, name, args: args as Json }, result: { isError: Boolean(block.is_error), ...(text ? { text } : {}) } })
    inputs.delete(id)
  }
  /** Each call once its row is there (or it's a subagent's, which has none of its own): what asks about it waits for it. */
  const rows = new Map<string, ReturnType<typeof deferred>>()
  const row = (id: string) => rows.get(id) ?? rows.set(id, deferred()).get(id)!
  /** What each call reported for the transcript to draw it with: a Superego tool's details. */
  const details = new Map<string, JsonValue>()
  const report = (id: string, value: JsonValue) => {
    details.set(id, value)
    show((doc) => { const slot = doc.tools?.find((s) => s.callId === id); if (slot) slot.details = value })
  }
  /** Subagents' work, by their Agent call (the one in this thread's transcript); and each subagent call's Agent call. */
  const subagents = new Map<string, SubagentSteps>()
  const agentOf = new Map<string, string>()
  const workOf = (call: string) => subagents.get(call) ?? subagents.set(call, { status: 'running', steps: [], results: {} }).get(call)!
  const keep = (call: string) => host.subagent(thread, call, structuredClone(workOf(call)))

  // Claude Code sends a model message a block at a time, each as an `assistant` message of the same id: they're one
  // entry, appended when a tool call comes (so its row is there while it runs, or waits on the user), the next message,
  // a tool's result or the end.
  let pending: { id: string; blocks: Block[]; usage?: object } | undefined
  /** Messages whose usage is counted already (a message split over entries counts once). */
  const counted = new Set<string>()
  let answer: EntryId | undefined
  const flush = async (results: { block: { tool_use_id: string; content?: unknown; is_error?: boolean | null } }[] = []) => {
    const usage = pending && !counted.has(pending.id) ? pending.usage : undefined
    if (pending && usage) counted.add(pending.id)
    const message = pending ? assistantMessage(contentOf(pending.blocks), model, usage) : undefined
    pending = undefined
    if (!message && !results.length) return
    if (timer) { clearTimeout(timer); timer = undefined }
    partial.clear()
    const started = message?.content.flatMap((c) => c.type === 'toolCall' ? [c as ToolCall] : []) ?? []
    const ended = new Set(results.map(({ block }) => block.tool_use_id))
    await write(async (tx) => {
      const doc = await tx.doc(LiveDoc, conversationId)
      delete doc.generation
      if (message) {
        const entry = await tx.appendEntry(AssistantEntry, conversationId, { model: [message] })
        if (message.stopReason === 'stop') answer = entry.id
      }
      for (const { block } of results) {
        const id = block.tool_use_id
        await tx.appendEntry(ToolResultEntry, conversationId, { data: { diagnostics: [] }, model: [toolResultMessage(block, calls.get(id) ?? '', details.get(id))] })
      }
      // Running calls have a live slot, as a Superego thread's do: drawn as running, with what they report.
      const slots = [...(doc.tools ?? []).filter((s) => !ended.has(s.callId)), ...started.map((c): ToolSlot => ({ callId: c.id, name: c.name, status: 'running' }))]
      if (slots.length) doc.tools = slots
      else delete doc.tools
      return undefined
    })
    for (const call of started) row(call.id).resolve()
    for (const { block } of results) tell(block)
  }

  /** A subagent's message, under the Agent call `parent`: its text and tool calls, then their results, as that call's steps. */
  const subagent = (message: SDKMessage, parent: string) => {
    const top = agentOf.get(parent) ?? parent
    const work = workOf(top)
    if (message.type === 'assistant') {
      for (const block of message.message.content as Block[]) {
        if (block.type === 'text' && typeof block.text === 'string' && block.text.trim()) work.steps.push({ type: 'text', text: block.text })
        if (block.type === 'tool_use') {
          const use = block as { id: string; name: string; input: unknown }
          const { name, arguments: args } = toolCall(use.name, made(use))
          work.steps.push({ type: 'toolCall', id: use.id, name, arguments: args as Record<string, Json> })
          agentOf.set(use.id, top)
          // Its own call: what asks about it doesn't wait for a row of its own.
          row(use.id).resolve()
        }
      }
    } else if (message.type === 'user' && Array.isArray(message.message.content)) {
      for (const block of message.message.content) {
        if (block.type !== 'tool_result') continue
        const text = resultText(block)
        work.results[block.tool_use_id] = { text: text.length > STEP_TEXT ? `${text.slice(0, STEP_TEXT)}…` : text, isError: Boolean(block.is_error) }
        tell(block)
      }
    } else return
    keep(top)
  }

  /** Wait for a call's row before asking about it (bounded: a call the loop never saw is asked about anyway). */
  const rowOf = async (id: string, signal?: AbortSignal) => {
    if (signal?.aborted) return
    let waitTimer: ReturnType<typeof setTimeout> | undefined
    await new Promise<void>((resolve) => {
      const done = () => { clearTimeout(waitTimer); signal?.removeEventListener('abort', done); resolve() }
      waitTimer = setTimeout(done, ROW_WAIT_MS)
      signal?.addEventListener('abort', done, { once: true })
      void row(id).promise.then(done)
    })
  }

  // ── What Claude Code asks first ──────────────────────────────────────────────────────────────────────────────────
  let didWork = false
  const askQuestions = async (input: Record<string, unknown>, id: string, signal: AbortSignal): Promise<PermissionResult> => {
    const ask = tools.find((t) => t.name === 'ask_user')
    if (!ask) return { behavior: 'deny', message: "The user can't be asked questions in this thread (Superego's Agent UI is off). Ask in your answer instead." }
    const answers: Record<string, string> = {}
    for (const [index, question] of questionsOf(input).entries()) {
      const run = await runTool(ask, askUserArgs(question), {
        runtime, callId: `${id}/${index + 1}`, signal, context, details: () => {}, threadLabel: 'a Claude Agent thread',
      })
      signal.throwIfAborted()
      const said = (run.details as { answer?: unknown } | undefined)?.answer
      if (run.isError || typeof said !== 'string') return { behavior: 'deny', message: `The question couldn't be asked: ${run.content.map((c) => c.type === 'text' ? c.text : '').join('')}` }
      answers[question.question] = said
    }
    return { behavior: 'allow', updatedInput: { ...input, answers } }
  }
  const canUseTool: CanUseTool = async (toolName, input, options): Promise<PermissionResult> => {
    // Superego's own tools run as a Superego thread's do, without asking: those of the server this turn gave it.
    if (options.mcpServer?.source === 'sdk' && options.mcpServer.name === SERVER) return { behavior: 'allow', updatedInput: input }
    didWork = true
    const signal = either(options.signal, runtime.signal)
    await rowOf(options.toolUseID, signal)
    signal.throwIfAborted()
    if (toolName === 'AskUserQuestion') return askQuestions(input, options.toolUseID, signal)
    const approval = approvalOf(toolName, input, options, thread, runtime.now())
    const answer = await askAboutCall(runtime, approval.id, () => host.ask(approval, signal), context)
    if (answer.choice === 'always') await host.remember(cwd, folderRules(options.suggestions))
    return resultOf(approval, input, answer, options.suggestions)
  }

  // ── Turn state machine & steers ──────────────────────────────────────────────────────────────────────────────────
  const state: { phase: AttemptPhase } = { phase: { kind: 'running', resultText: null } }
  const end = deferred()
  /** What this turn gave Claude Code (its ids), and those it has taken in and answered (`command_lifecycle`). */
  const given = new Set<string>()
  const answered = new Set<string>()
  /** Whether Claude Code says what it did with each message (2.1.325 does): else a result ends the turn. */
  let tracked = false
  /** Steers being placed and given to Claude Code: the turn doesn't end on one half done. */
  let steering: Promise<unknown> = Promise.resolve()
  const steer = () => {
    if (state.phase.kind !== 'running' || runtime.signal.aborted) return
    steering = steering.then(async () => {
      if (state.phase.kind !== 'running') return
      let placed: Awaited<ReturnType<typeof placeSteers>> = []
      await write(async (tx) => { placed = await placeSteers(tx, conversationId, runtime.settings, runtime.now()); return undefined })
      for (const { content } of placed) {
        const blocks = contentFor(content)
        if (blocks.length) given.add(claude.send(blocks))
      }
    }).catch((error: unknown) => { if (!runtime.signal.aborted) runtime.report(error) })
  }

  let failure: string | undefined
  let refused: SDKRateLimitInfo | undefined
  let rateLimited = false
  let notSignedIn = false
  let bridgeOffline = false
  let authSource = session?.auth
  let startedSession: Session | undefined
  let committedSession = false
  let compacted: string | undefined
  const checkBridge = (servers: readonly McpServerInfo[]) => {
    const health = hostBridgeHealth(servers, { expected: tools.length > 0 })
    bridgeOffline = health.status === 'offline'
    if (health.status === 'offline') console.error(`Claude Agent: ${health.reason}`)
    host.toolsHealth?.(thread, health)
  }

  /**
   * After a result: the turn's done once Claude Code answered all it was given (a message it took in mid-turn is
   * answered with that result), or can't say what it answered. A message given too late to take in gets a turn of its
   * own from Claude Code, whose result comes next.
   */
  const settle = async () => {
    if (state.phase.kind !== 'running' || state.phase.resultText === null) return
    const resultText = state.phase.resultText
    state.phase = { kind: 'settling', resultText }
    await steering
    if (state.phase.kind !== 'settling') return
    if (tracked && [...given].some((id) => !answered.has(id))) {
      state.phase = { kind: 'running', resultText }
      steer()
      return
    }
    state.phase = { kind: 'settled' }
    const text = resultText || compacted
    if (failure === undefined && answer === undefined && text) {
      // It answered without a text of its own this turn (all tools): its result is the answer.
      await write(async (tx) => {
        answer = (await tx.appendEntry(AssistantEntry, conversationId, { model: [assistantMessage([{ type: 'text', text }], model)] })).id
        return undefined
      })
    }
    end.resolve()
  }

  const handleSystem = async (message: Extract<SDKMessage, { type: 'system' }>) => {
    if (message.subtype === 'task_notification' && message.tool_use_id && subagents.has(message.tool_use_id)) {
      // A subagent ended (one in the background too): how, and what it found, in its call's row.
      Object.assign(workOf(message.tool_use_id), { status: message.status, ...(message.summary ? { summary: message.summary } : {}) })
      keep(message.tool_use_id)
    } else if (message.subtype === 'init') {
      model = message.model
      authSource = message.apiKeySource
      const started: Session = { id: message.session_id, head, version: message.claude_code_version, model: message.model, auth: message.apiKeySource, permissionMode: message.permissionMode }
      startedSession = started
      if (!resume || message.session_id === resume) {
        await write(async (tx) => { Object.assign(await tx.doc(SessionDoc, conversationId), started); return undefined })
        committedSession = true
      }
      host.auth?.(thread, message.apiKeySource)
      checkBridge(message.mcp_servers)
    } else if (message.subtype === 'compact_boundary') {
      didWork = true
      // Claude Code's own compaction: said where it happened, as Superego says its own.
      await flush()
      const { pre_tokens: before, trigger } = message.compact_metadata
      const text = `Claude Code compacted the conversation${trigger === 'manual' ? ' as asked' : ''} (it was ${tokens(before)} tokens).`
      // Asked for (`/compact`), it's the turn's answer; on its own, a note where it happened.
      if (trigger === 'manual') compacted = text
      else await write(async (tx) => { await tx.appendEntry(conversationId, { kind: NOTE_ENTRY, data: { text } }); return undefined })
    }
  }

  const handleMessage = async (message: SDKMessage) => {
    const parent = 'parent_tool_use_id' in message ? message.parent_tool_use_id : null
    if (parent) { didWork = true; return subagent(message, parent) }
    switch (message.type) {
      case 'system':
        return handleSystem(message)
      case 'rate_limit_event':
        host.limit(message.rate_limit_info)
        if (message.rate_limit_info.status === 'rejected') refused = message.rate_limit_info
        return
      case 'stream_event':
        didWork = true
        if (state.phase.kind === 'running') state.phase = { kind: 'running', resultText: null }
        partial.see(message.event as StreamEvent)
        timer ??= setTimeout(publish, PARTIAL_MS)
        return
      case 'assistant': {
        if (state.phase.kind === 'running') state.phase = { kind: 'running', resultText: null }
        const { id, content, usage } = message.message as { id: string; content: Block[]; usage?: object }
        // Claude Code's word on a request that failed (not signed in, a limit): its result says it, as the turn's error.
        if (message.error) {
          if (message.error === 'authentication_failed') notSignedIn = true
          else if (message.error === 'rate_limit') rateLimited = true
          return
        }
        didWork = true
        if (pending && pending.id !== id) await flush()
        pending ??= { id, blocks: [] }
        pending.blocks.push(...content)
        if (usage) pending.usage = usage
        const uses = content.filter((block) => block.type === 'tool_use') as { id: string; name: string; input: unknown }[]
        for (const use of uses) made(use)
        if (uses.length) await flush()
        return
      }
      case 'user': {
        const content = message.message.content
        const results = Array.isArray(content) ? content.filter((b) => b.type === 'tool_result') : []
        if (results.length) {
          didWork = true
          await flush(results.map((block) => ({ block: block as never })))
        }
        return
      }
      case 'result': {
        await flush()
        failure = message.is_error || message.subtype !== 'success'
          ? explain(message.subtype === 'success' ? message.result : message.errors.join('\n') || message.subtype)
          : undefined
        if (message.user_message_uuid) answered.add(message.user_message_uuid)
        const text = message.subtype === 'success' && !message.is_error ? message.result : undefined
        if (state.phase.kind === 'running') state.phase = { kind: 'running', resultText: text }
        await settle()
        return
      }
      default:
        if ((message.type as string) === 'command_lifecycle') {
          const { command_uuid: id, state: lifecycleState } = message as unknown as { command_uuid?: string; state?: string }
          tracked = true
          if (id && (lifecycleState === 'completed' || lifecycleState === 'cancelled')) answered.add(id)
          // Claude Code took up a message given too late for the turn before: its result comes next.
          if (lifecycleState === 'started') {
            if (state.phase.kind === 'running') state.phase = { kind: 'running', resultText: null }
          } else if (state.phase.kind === 'running' && state.phase.resultText !== null) {
            await settle()
          }
        }
        // Status, retries, hooks, task notices…: not shown. Unknown kinds are a newer Claude Code's.
        return
    }
  }

  const handlers: TurnHandlers = {
    message: async (said) => {
      // Stopped: nothing more is kept, but the turn Claude Code was asked to end has ended once its result comes.
      if (runtime.signal.aborted) {
        if (said.type === 'result') { state.phase = { kind: 'settled' }; end.resolve() }
        return
      }
      try {
        await handleMessage(said)
      } catch (error) {
        // A write the turn couldn't make (the run ending, say): it ends here, saying why.
        if (runtime.signal.aborted) return
        state.phase = { kind: 'broken', error: error instanceof Error ? error : new Error(String(error)) }
        end.resolve()
      }
    },
    canUseTool,
    runTool: async (tool, args, callId, signal) => {
      didWork = true
      const combined = either(signal, runtime.signal)
      await rowOf(callId, combined)
      const run = await runTool(tool, args, {
        runtime, callId, signal: combined, context, details: (value) => report(callId, value), threadLabel: 'a Claude Agent thread',
      })
      if (run.details !== undefined) details.set(callId, run.details)
      return run
    },
    ended: (error) => {
      if (state.phase.kind !== 'settled') {
        state.phase = { kind: 'broken', error }
        end.resolve()
      }
    },
  }

  runtime.signal.throwIfAborted()
  const { process: claude, reused } = await host.processes.take(thread, key, (onClosed) => new ClaudeProcess({ thread, key, options, tools, onClosed }))
  let inbox
  try {
    inbox = await runtime.watchDoc(InboxDoc, conversationId, context)
    runtime.signal.throwIfAborted()
    claude.attach(handlers)
  } catch (error) {
    // Until attach, only a reused process has an idle timer.
    if (!reused) claude.close()
    inbox?.stop()
    throw error
  }
  // Stop: Claude Code is asked to end its turn, as the user would ask it; one that doesn't, or would still run messages
  // it was given, goes.
  const stop = () => {
    if (!given.size) { state.phase = { kind: 'settled' }; end.resolve(); return }
    const stopped = claude.interrupt().then(
      (queued) => { if (queued.length) claude.close() },
      (error: unknown) => {
        // Closed meanwhile (the daemon stopping, say): nothing left to stop.
        if (!claude.closed) console.error('Claude Agent: interrupting Claude Code:', error)
        claude.close()
      })
    void Promise.race([Promise.all([stopped, end.promise]), new Promise((r) => setTimeout(r, STOP_MS))]).then(() => {
      if (state.phase.kind !== 'settled') claude.close()
    })
  }
  runtime.signal.addEventListener('abort', stop, { once: true })
  try {
    inbox?.start(async () => steer())
    if (reused && tools.length > 0 && typeof claude.mcpServers === 'function') {
      const servers = await probeMcpServers(claude, runtime.signal)
      if (!runtime.signal.aborted && servers) checkBridge(servers)
    }
    if (!runtime.signal.aborted) {
      given.add(claude.send(prompt))
      // What was sent before the turn started, as steers (none, usually): given too.
      steer()
      await Promise.race([end.promise, new Promise<void>((resolve) => runtime.signal.addEventListener('abort', () => resolve(), { once: true }))])
    }
  } finally {
    if (state.phase.kind === 'running' || state.phase.kind === 'settling') state.phase = { kind: 'aborted' }
    inbox?.stop()
    runtime.signal.removeEventListener('abort', stop)
    if (timer) clearTimeout(timer)
    // Subagents still going (in the background) end with the process, which can't wait for its next turn then.
    const going = [...subagents].filter(([, work]) => work.status === 'running')
    for (const [call, work] of going) { work.status = 'stopped'; keep(call) }
    if (going.length || state.phase.kind === 'broken' || bridgeOffline) claude.close()
    if (runtime.signal.aborted) {
      // Detached once Claude Code ended the turn it was asked to stop (or goes, above).
      void Promise.race([end.promise, claude.done]).then(() => claude.detach(host.idleMs))
    } else claude.detach(host.idleMs)
  }
  runtime.signal.throwIfAborted()
  await drain()

  const broke = state.phase.kind === 'broken' ? state.phase.error : undefined
  const settled = state.phase.kind === 'settled'
  if (failure === undefined && !refused && !broke && answer === undefined) {
    console.error(`Claude Agent: Claude Code ended without an answer${claude.stderr.length ? `:\n${claude.stderr.join('\n')}` : ''}`)
  }
  const outcome = classifyClaudeOutcome({
    answer, failure, broke, settled, refused, rateLimited, notSignedIn, didWork, reused, resume,
    stderr: claude.stderr, now: runtime.now(),
  })
  return { outcome, claude, write, settled, model, authSource, startedSession, committedSession }
}

async function askSessionRecovery(
  runtime: Runtime,
  host: TurnHost,
  thread: string,
  resume: string,
  reason: string,
  attempt: number,
  context: Context,
): Promise<'retry' | 'fresh' | 'failed'> {
  console.error(`Claude Agent: resuming thread ${thread}'s session ${resume} failed:`, reason)
  try {
    const choice = await host.ask(recoveryApproval(resume, thread, reason, runtime.now(), attempt), runtime.signal)
    return choice.choice === 'deny' ? 'fresh' : 'retry'
  } catch (askError) {
    if (runtime.signal.aborted) runtime.signal.throwIfAborted()
    const err = askError instanceof Error ? askError : new Error(String(askError))
    console.error(`Claude Agent: asking for session recovery on thread ${thread} failed:`, err)
    runtime.report(err)
    await failTurn(runtime, host, `Couldn't ask for session recovery: ${err.message}`, context)
    return 'failed'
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
  let prompt = inputsOf(view.entries, live?.run?.first)
  if (!prompt.length) return failTurn(runtime, host, 'Nothing to send', context)
  const head = view.head?.id ?? null
  let resume = session?.id && session.head === head ? session.id : undefined
  const config = await buildClaudeTurnConfig(runtime, executable, host, agent, thread, head, context)

  let recoveryAttempt = 0
  for (;;) {
    const attempt = await runAttempt({ runtime, host, context, thread, head, session, resume, prompt, ...config })
    const { outcome, claude } = attempt
    switch (outcome.kind) {
      case 'signed_out':
        // A Claude Code that failed a turn isn't kept: what failed it (its sign-in, say) is read as it starts.
        claude.close()
        host.signedOut(thread)
        return failTurn(runtime, host, outcome.reason, context, await openOf(runtime, context))
      case 'quota_rejected':
        claude.close()
        await host.quotaRejected?.(thread, outcome.rejection)
        return failTurn(runtime, host, outcome.reason, context, await openOf(runtime, context))
      case 'missing_session': {
        claude.close()
        recoveryAttempt++
        const next = await askSessionRecovery(runtime, host, thread, resume!, outcome.reason, recoveryAttempt, context)
        if (next === 'failed') return
        // User explicitly chose "Start fresh": clear resume so the next iteration starts a new Claude session.
        if (next === 'fresh') resume = undefined
        // Re-read inputs in case steers were placed before the failed resume exited; never duplicate sends.
        const latest = await runtime.context(conversationId, context)
        prompt = inputsOf(latest.entries, live?.run?.first)
        continue
      }
      case 'failed':
        claude.close()
        return failTurn(runtime, host, outcome.reason, context, await openOf(runtime, context))
      case 'completed':
        if (attempt.startedSession && !attempt.committedSession) {
          await attempt.write(async (tx) => { Object.assign(await tx.doc(SessionDoc, conversationId), attempt.startedSession); return undefined })
        }
        if (attempt.settled && !claude.closed) {
          await claude.context().then(
            (usage) => host.ran(thread, { context: usage, model: attempt.model, ...(attempt.authSource ? { auth: attempt.authSource } : {}) }),
            (error: unknown) => console.error(`Claude Agent: thread ${thread}'s context usage:`, error),
          )
        }
        await runtime.commit(async () => ({ status: 'terminal', outcome: { status: 'completed', result: { entryId: outcome.entryId } } }), context)
        return
    }
  }
}

/** A count of tokens, said short: "48k", "1.2M". */
export function tokens(n: number) {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(n >= 10_000_000 ? 0 : 1).replace(/\.0$/, '')}M`
  if (n >= 1000) return `${Math.round(n / 1000)}k`
  return String(n)
}
