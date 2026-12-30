// Superego's host tools for external agents (Claude Code, Antigravity, …): the portable subset of a thread's own agent
// tools (threads, Lead lanes & board, panes, agent UI, images, tasks, GitHub PRs, processes, schedules, browser), their
// prompt sections, execution against pi-durable's runtime with argument validation, progress and cancellation, and
// MCP-shaped tool listing and result conversion. Transport-agnostic: callers bind this to an in-process SDK MCP server
// or a local stdio MCP bridge without pulling vendor SDKs into the daemon.
import { randomUUID } from 'node:crypto'
import { withAbortSignal, type Context } from '@earendil-works/chord/context'
import type { JsonValue } from '@earendil-works/chord/json'
import type { ToolResultMessage } from '@earendil-works/pi-ai'
import { validateToolArguments } from '@earendil-works/pi-ai/utils/validation'
import { AgentDoc, type Agent, type TaskRuntime, type ToolExecutionApi, type ToolRegistration } from '@earendil-works/pi-durable'

/** A turn task's runtime, as host tools and prompt sections read it. */
export type AgentToolRuntime = TaskRuntime<any, any, any, any>

/**
 * The portable Superego host tools offered to external agents, by name, from the thread's own agent (those its enabled
 * extensions give it, whether eager or deferred).
 */
export const OFFERED_TOOLS: ReadonlySet<string> = new Set([
  'thread_start', 'thread_read', 'thread_send', 'thread_list', 'thread_machines', 'thread_archive',
  'lane_start', 'lane_send', 'lane_drop_note', 'lane_read', 'lane_dismiss_stall', 'lane_list', 'lane_archive', 'lane_land',
  'board_plan', 'board_ask', 'board_close', 'board_clear',
  'pane_open',
  'ask_user', 'ask_ui', 'show_ui', 'open_ui', 'update_ui',
  'show_images',
  'task_start', 'task_finish',
  'pr_view', 'pr_attach', 'pr_detach', 'pr_watch',
  'process_start', 'process_list', 'process_logs', 'process_wait', 'process_stop', 'process_restart',
  'schedule', 'schedule_list', 'schedule_cancel',
  'browser_snapshot', 'browser_click', 'browser_type', 'browser_press', 'browser_navigate', 'browser_screenshot',
  'browser_select', 'browser_hover', 'browser_scroll', 'browser_upload', 'browser_dialog', 'browser_wait',
  'browser_console', 'browser_network', 'browser_eval',
])

/**
 * The sections of a thread's prompt appended to an external agent's own: how the thread shows messages and where it
 * runs, what the offered tools need said (panes, threads, thread reports, UI blocks, images, tasks, pull request,
 * processes, schedules, browser), and the profile's own instructions, last.
 */
export const PROMPT_SECTIONS: readonly string[] = [
  'markdown', 'where', 'extensions_to_load', 'panes', 'threads', 'thread_reports', 'ui_blocks', 'images', 'task_reporting',
  'pull_request', 'processes', 'schedules', 'browser', 'instructions',
]

/**
 * The thread's offered host tools, as its agent has them now (both eager and deferred, deduplicated). Tools whose
 * extension is disabled or excluded by the profile aren't on `agent` and are never advertised.
 */
export function offeredTools(agent: Agent, allowed: ReadonlySet<string> = OFFERED_TOOLS): ToolRegistration[] {
  const seen = new Set<string>()
  return [...agent.tools, ...agent.deferred].filter(
    (tool) => allowed.has(tool.name) && !seen.has(tool.name) && seen.add(tool.name),
  )
}

/** A tool of an extension loaded on request, as the extension host defers it: `extension` is what `load_extension` loads it by. */
export type OnRequestTool = ToolRegistration & { readonly deferred: true; readonly extension: string }

/** The extension that `load_extension` loads the agent's tool `name` with; undefined for a tool that isn't one's on request. */
export const loadedBy = (agent: Agent, name: string): string | undefined =>
  (agent.extensions.flatMap((part) => part.tools ?? []).findLast((tool) => tool.name === name) as Partial<OnRequestTool> | undefined)?.extension

/**
 * The offered tools that only read, by the bundled extension that gives them: each checked in its code to change nothing,
 * here or on a machine it asks. Left out, though they look like reads: `thread_read`, `process_logs` and `process_wait`
 * mark what they read as known, so the thread isn't told of it again, and `pr_view` updates the pull request kept here.
 */
const READ_ONLY: ReadonlyMap<string, readonly string[]> = new Map([
  ['thread-tools', ['thread_list', 'thread_machines']],
  ['processes', ['process_list']],
  ['schedules', ['schedule_list']],
])
const readOnlyTools = new WeakSet<ToolRegistration>()

/** Note which of `tools` only read: the extension host's to call, with a bundled extension's as it installs them. */
export function noteReadOnly(extension: string, tools: readonly ToolRegistration[] = []): void {
  for (const tool of tools) if (READ_ONLY.get(extension)?.includes(tool.name)) readOnlyTools.add(tool)
}

/**
 * Whether a tool is one of Superego's own that only read. Known by the tool itself, never its name: another extension's
 * of that name, an MCP server's, or one that wraps it isn't.
 */
export const isReadOnly = (tool: ToolRegistration): boolean => readOnlyTools.has(tool)

/** A tool's first sentence: its summary line in the prompt. */
export const firstSentence = (text: string): string =>
  (/^[\s\S]*?[.!?](?=\s|$)/.exec(text.trim())?.[0] ?? text.trim()).replace(/\s+/g, ' ')

/** Options for rendering the prompt sections of a thread for an external agent. */
export type PromptSectionsOptions = {
  /** Section keys to render from `agent.sections`, in order. Defaults to `PROMPT_SECTIONS`. */
  sections?: readonly string[]
  /** Label used in error logs when a section fails to render. */
  label?: string
  /** Include deferred tools when evaluating section visibility (default true for eager hosts; false keeps lazy extensions gated until loaded). */
  includeDeferred?: boolean
  /** When `includeDeferred` is false, restrict visible `agent.tools` and `agent.deferred` to these tool names so non-portable extensions stay hidden. */
  allowed?: ReadonlySet<string>
}

function filterAgent(agent: Agent, allowed: ReadonlySet<string>): Agent {
  return {
    ...agent,
    tools: agent.tools.filter((t) => allowed.has(t.name)),
    deferred: agent.deferred.filter((t) => allowed.has(t.name)),
  }
}

/**
 * Render the thread's prompt sections as Superego's own threads do. With `includeDeferred` (the default), deferred tools
 * count as loaded, so their extensions' sections (Processes, Browser, …) are in from the start.
 */
export async function renderPromptSections(
  runtime: AgentToolRuntime,
  agent: Agent,
  context: Context,
  { sections = PROMPT_SECTIONS, label = 'Agent tools', includeDeferred = true, allowed }: PromptSectionsOptions = {},
): Promise<string[]> {
  const env = await runtime.env(context).catch((error: unknown) => { runtime.report(error); return undefined })
  const all = includeDeferred
    ? { ...agent, tools: [...agent.tools, ...agent.deferred] }
    : allowed
      ? filterAgent(agent, allowed)
      : agent
  const out: string[] = []
  for (const key of sections) {
    const section = agent.sections.find((s) => s.key === key)
    if (!section) continue
    try {
      const text = await section.render({ conversationId: runtime.conversationId, agent: all, env, shown: {}, read: runtime }, context)
      if (text !== undefined) out.push(section.tag === false ? text : `<${key}>\n${text}\n</${key}>`)
    } catch (error) {
      // As Superego's own threads do: a section that fails is left out, and logged.
      console.error(`${label}: the prompt section ${key} failed:`, error)
    }
  }
  return out
}

/** Options for rendering the full Superego host prompt appended to an external agent's system prompt. */
export type HostPromptOptions = PromptSectionsOptions & {
  /** Vendor-specific discovery/invocation instructions shown at the top of `<superego_tools>`. */
  discovery: string
  /** Optional vendor-specific blocks inserted after `<superego_tools>` and before the thread's prompt sections. */
  extra?: readonly string[]
}

/**
 * What Superego appends to an external agent's system prompt: a short introduction, its offered tools with
 * vendor-specific discovery instructions, any extra vendor blocks, and the thread's rendered prompt sections.
 */
export async function renderHostPrompt(
  runtime: AgentToolRuntime,
  agent: Agent,
  tools: readonly ToolRegistration[],
  context: Context,
  { discovery, extra = [], ...sectionOptions }: HostPromptOptions,
): Promise<string> {
  const parts = [
    'You are working in a Superego thread: Superego is the app showing this conversation to the user, beside others, '
      + 'with panes it can open beside it. What follows is Superego\'s, about the thread and its tools.',
  ]
  if (tools.length) {
    parts.push([
      '<superego_tools>',
      discovery,
      ...tools.map((tool) => `- ${tool.name}: ${firstSentence(tool.description)}`),
      '</superego_tools>',
    ].join('\n'))
  }
  for (const block of extra) if (block) parts.push(block)
  parts.push(...await renderPromptSections(runtime, agent, context, sectionOptions))
  return parts.join('\n\n')
}

/** What a tool call gave back: its content blocks (for MCP), error flag, optional transcript details, and deferred tools loaded by `load_extension`. */
export type ToolRun = {
  content: ToolResultMessage['content']
  isError: boolean
  details?: JsonValue
  addTools?: readonly string[]
}

/** Options for running one of a thread's tools against its durable runtime. */
export type RunToolOptions = {
  runtime: AgentToolRuntime
  callId: string
  signal: AbortSignal
  context: Context
  /** Called as the tool reports progress/live details (`api.details`). */
  details?: (value: JsonValue) => void
  /** Thread kind named in unsupported-capability errors (e.g. "a Claude Agent thread"). */
  threadLabel?: string
  /** Restrict `api.agent()` to these tool names so tools like `load_extension` only expose portable tools. */
  allowed?: ReadonlySet<string>
}

const unsupported = (what: string, threadLabel: string) => () => {
  throw new Error(`${what} isn't available to tools in ${threadLabel}`)
}

/**
 * Run one of the thread's tools as its agent would: refuse immediately if `signal` is already aborted, validate
 * arguments against the tool's schema, then run `execute` with a tool API backed by `runtime` (reporting progress via
 * `details`, cut short when `signal` aborts). Parts of pi-durable's tool API only its native tool loop supports
 * (nested tool calls, creating tasks, memos, parking until woken) are refused explicitly.
 */
export async function runTool(
  tool: ToolRegistration,
  args: Record<string, unknown>,
  { runtime, callId, signal, context, details, threadLabel = 'an external agent thread', allowed }: RunToolOptions,
): Promise<ToolRun> {
  if (signal.aborted) return { content: [{ type: 'text', text: 'Stopped' }], isError: true }
  const output: string[] = []
  let reported: JsonValue | undefined
  const call = withAbortSignal(signal, context)
  try {
    const prepared = tool.prepareArguments ? tool.prepareArguments(args) : args
    const valid = validateToolArguments(tool, {
      type: 'toolCall',
      id: callId,
      name: tool.name,
      arguments: prepared as Record<string, any>,
    })
    const env = await runtime.env(call)
    const api: ToolExecutionApi = {
      taskId: runtime.taskId,
      conversationId: runtime.conversationId,
      callId,
      // Never parked, so never woken: every call is a first run.
      wake: undefined,
      checkpoint: undefined,
      readSignal: (token, key, c) => runtime.readSignal(token, key, c),
      registry: runtime.registry,
      agent: async (c) => {
        const current = await runtime.agent(c)
        return allowed ? filterAgent(current, allowed) : current
      },
      get models() { return runtime.models },
      env,
      now: () => runtime.now(),
      output(chunk) { output.push(typeof chunk === 'string' ? chunk : new TextDecoder().decode(chunk)) },
      outputWindow: undefined,
      retainedOutput: () => ({ text: output.join(''), truncated: false }),
      diagnostic(diagnostic) { if (diagnostic.severity === 'error') output.push(`\n${diagnostic.message}`) },
      async details(value) { reported = value; details?.(value) },
      async commit(change, c, options) {
        let out: Awaited<ReturnType<typeof change>> | undefined
        await runtime.commit(async (tx) => { out = await change(tx); return undefined }, c, options)
        return out as Awaited<ReturnType<typeof change>>
      },
      memo: unsupported('A memo', threadLabel) as ToolExecutionApi['memo'],
      createTask: unsupported('Starting a task', threadLabel),
      getTask: (id, c) => runtime.getTask(id, c),
      waitForTask: (id, c) => runtime.waitForTask(id, c),
      conversation: (id, c) => runtime.conversation(id, c),
      executeTool: unsupported('Calling another tool', threadLabel),
      snapshot: runtime.snapshot.bind(runtime) as ToolExecutionApi['snapshot'],
      snapshotAsOf: runtime.snapshotAsOf.bind(runtime) as ToolExecutionApi['snapshotAsOf'],
      watchDoc: runtime.watchDoc.bind(runtime) as ToolExecutionApi['watchDoc'],
    }
    const result = await tool.execute(valid, api, call)
    if (result.kind !== undefined) throw new Error(`Parking isn't available to tools in ${threadLabel}`)
    const content = result.output ?? [{ type: 'text' as const, text: output.join('') }]
    const final = result.details ?? reported
    const addTools = result.control?.addTools?.length ? result.control.addTools : undefined
    return {
      content,
      isError: Boolean(result.isError),
      ...(final !== undefined ? { details: final } : {}),
      ...(addTools ? { addTools } : {}),
    }
  } catch (error) {
    const message = signal.aborted ? 'Stopped' : error instanceof Error ? error.message : String(error)
    return { content: [{ type: 'text', text: message }], isError: true, ...(reported !== undefined ? { details: reported } : {}) }
  }
}

const EXTENSION_SECTIONS = new Set(PROMPT_SECTIONS.filter((key) => key !== 'extensions_to_load'))

/**
 * Persist tools loaded by `load_extension` into `AgentDoc.modelTools` and render the loaded extension's prompt
 * sections against the host's allowed tool set.
 */
export async function applyLoadedTools(
  runtime: AgentToolRuntime,
  agent: Agent,
  addedNames: readonly string[],
  {
    allowed = OFFERED_TOOLS,
    sections: requestedSections = [],
    persist = (commit) => runtime.commit(commit, context),
    label = 'Agent tools',
    context,
  }: {
    allowed?: ReadonlySet<string>
    sections?: readonly string[]
    persist?: (commit: Parameters<AgentToolRuntime['commit']>[0]) => Promise<unknown>
    label?: string
    context: Context
  },
): Promise<{ added: ToolRegistration[]; sections: string[] }> {
  const addedSet = new Set(addedNames.filter((name) => allowed.has(name)))
  const seen = new Set<string>()
  const added = [...agent.tools, ...agent.deferred].filter(
    (tool) => addedSet.has(tool.name) && !seen.has(tool.name) && seen.add(tool.name),
  )
  if (!added.length) return { added: [], sections: [] }
  const names = added.map((tool) => tool.name)
  const resolved = new Set(names)
  await persist(async (tx) => {
    const state = await tx.doc(AgentDoc, runtime.conversationId)
    if (Array.isArray(state.modelTools)) {
      state.modelTools = [...new Set([...state.modelTools, ...names])]
      return undefined
    }
    const remove = (state.modelTools?.remove ?? []).filter((name) => !resolved.has(name))
    const add = [...new Set([...(state.modelTools?.add ?? []), ...names])]
    state.modelTools = { ...(remove.length ? { remove } : {}), add }
    return undefined
  })
  const sectionKeys = [...new Set(requestedSections)].filter((key) => EXTENSION_SECTIONS.has(key))
  const withAdded: Agent = {
    ...agent,
    tools: [...agent.tools.filter((tool) => !resolved.has(tool.name)), ...added],
    deferred: agent.deferred.filter((tool) => !resolved.has(tool.name)),
  }
  const sections = sectionKeys.length
    ? await renderPromptSections(runtime, withAdded, context, { sections: sectionKeys, label, includeDeferred: false, allowed })
    : []
  return { added, sections }
}

/** An MCP `tools/list` tool descriptor, compatible with both `@modelcontextprotocol/sdk` and raw JSON-RPC MCP bridges. */
export type McpToolDescriptor = {
  name: string
  description: string
  inputSchema: { type: 'object'; [key: string]: unknown }
  annotations?: { readOnlyHint: true }
}

/** An MCP `tools/call` content block. */
export type McpContentBlock =
  | { type: 'text'; text: string }
  | { type: 'image'; data: string; mimeType: string }

/** An MCP `tools/call` result, compatible with `@modelcontextprotocol/sdk`'s `CallToolResult` and raw JSON-RPC MCP bridges. */
export type McpCallResult = {
  content: McpContentBlock[]
  isError?: boolean
}

/** Convert a thread's offered tools to MCP `tools/list` descriptors. */
export function mcpToolList(tools: readonly ToolRegistration[]): McpToolDescriptor[] {
  return tools.map((tool) => ({
    name: tool.name,
    description: tool.description,
    inputSchema: { ...(tool.parameters as object), type: 'object' as const },
    ...(isReadOnly(tool) ? { annotations: { readOnlyHint: true as const } } : {}),
  }))
}

/** Convert a `ToolRun` to an MCP `tools/call` result. */
export function mcpCallResult({ content, isError }: ToolRun): McpCallResult {
  return {
    content: content.map((c) => c.type === 'image'
      ? { type: 'image' as const, data: c.data, mimeType: c.mimeType }
      : { type: 'text' as const, text: c.text }),
    ...(isError ? { isError: true } : {}),
  }
}

/** Runner callback invoked by an MCP tool host for each validated tool lookup. */
export type McpToolRunner = (
  tool: ToolRegistration,
  args: Record<string, unknown>,
  callId: string,
  signal: AbortSignal,
) => Promise<ToolRun>

/** Minimal transport-agnostic MCP tool host (for Claude's in-process SDK server and agy's local MCP bridge). */
export type McpToolHost = {
  readonly tools: readonly ToolRegistration[]
  listTools(): { tools: McpToolDescriptor[] }
  callTool(
    name: string,
    args: Record<string, unknown> | undefined,
    options: { callId?: string; signal: AbortSignal },
  ): Promise<McpCallResult>
}

/**
 * Create a transport-agnostic MCP tool host over `tools`: serves `tools/list` and dispatches `tools/call` to `run`,
 * refusing unknown or disabled tools and converting results to MCP format.
 */
export function createMcpToolHost(tools: readonly ToolRegistration[], run: McpToolRunner): McpToolHost {
  const byName = new Map(tools.map((tool) => [tool.name, tool]))
  return {
    tools,
    listTools() {
      return { tools: mcpToolList(tools) }
    },
    async callTool(name, args, { callId, signal }) {
      const tool = byName.get(name)
      if (!tool) return { isError: true, content: [{ type: 'text', text: `No tool ${name} here` }] }
      if (signal.aborted) return { isError: true, content: [{ type: 'text', text: 'Stopped' }] }
      const input = args && typeof args === 'object' && !Array.isArray(args) ? args : {}
      return mcpCallResult(await run(tool, input, callId ?? randomUUID(), signal))
    },
  }
}
