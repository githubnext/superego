// Superego's own host tools in an Antigravity thread: the thread's portable agent tools (thread-tools', panes',
// agent-ui's, images', tasks', github's, processes', schedules', browser's), run for its `agy` over the per-thread
// local stdio MCP bridge (mcp.ts), plus concise, schema-guided discovery instructions appended to its system prompt.
import type { Context } from '@earendil-works/chord/context'
import type { Agent, ToolRegistration } from '@earendil-works/pi-durable'
import {
  createMcpToolHost,
  externalMcpTools,
  firstSentence,
  OFFERED_TOOLS as OFFERED,
  offeredTools,
  PROMPT_SECTIONS as SECTIONS,
  renderPromptSections,
  runTool,
  type AgentToolRuntime,
  type McpToolRunner,
  type ToolRun,
} from '@superegotools/daemon/agent-tools'
import { MCP_SERVER_NAME, type McpToolProvider } from './mcp.ts'

export { externalMcpTools, OFFERED, SECTIONS, offeredTools, runTool, type ToolRun }

/** MCP server prefixes Antigravity or ACP clients may prepend to a Superego tool name. */
const MCP_PREFIXES = [
  `mcp__${MCP_SERVER_NAME}__`,
  `mcp_${MCP_SERVER_NAME}_`,
  `${MCP_SERVER_NAME}__`,
  `${MCP_SERVER_NAME}:`,
  `${MCP_SERVER_NAME}/`,
  `${MCP_SERVER_NAME}.`,
  `${MCP_SERVER_NAME}_`,
]

/**
 * If `name` carries an explicit `superego` MCP server prefix and resolves to a tool in `allowed`, return its canonical
 * short Superego tool name. Never matches bare unprefixed names.
 */
export function explicitSuperegoToolName(name: string, allowed: ReadonlySet<string> = OFFERED): string | undefined {
  for (const prefix of MCP_PREFIXES) {
    if (name.startsWith(prefix)) {
      const bare = name.slice(prefix.length)
      if (bare && allowed.has(bare)) return bare
    }
  }
  return undefined
}

/**
 * If `name` refers to one of Superego's host tools (bare or wrapped with the `superego` MCP server prefix), return
 * its canonical short Superego tool name so transcript rows use native tool renderers with no raw MCP wrappers.
 */
export function normalizeSuperegoToolName(name: string, allowed: ReadonlySet<string> = OFFERED): string | undefined {
  if (allowed.has(name)) return name
  return explicitSuperegoToolName(name, allowed)
}

type SchemaLike = {
  properties?: Record<string, { enum?: readonly unknown[]; type?: string }>
  required?: readonly string[]
}

/**
 * Derive a compact parameter signature from a tool's live JSON schema so Antigravity can call `call_mcp_tool`
 * directly without listing or reading `~/.gemini/antigravity-cli/mcp/superego`.
 */
export function formatToolSignature(tool: ToolRegistration): string {
  const schema = tool.parameters as SchemaLike | undefined
  const props = schema?.properties
  if (!props || typeof props !== 'object') return '()'
  const required = new Set(Array.isArray(schema.required) ? schema.required : [])
  const params = Object.entries(props).map(([name, def]) => {
    const opt = required.has(name) ? '' : '?'
    const values = Array.isArray(def?.enum) && def.enum.length > 0 && def.enum.length <= 4
      ? `: ${def.enum.map((v) => JSON.stringify(v)).join('|')}`
      : ''
    return `${name}${opt}${values}`
  })
  return `(${params.join(', ')})`
}

const TOOL_GROUPS: readonly { label: string; match: (name: string) => boolean }[] = [
  { label: 'Processes', match: (n) => n.startsWith('process_') },
  { label: 'Browser', match: (n) => n.startsWith('browser_') },
  { label: 'Panes', match: (n) => n === 'pane_open' },
  { label: 'Tasks', match: (n) => n.startsWith('task_') },
  { label: 'UI & questions', match: (n) => n === 'ask_user' || n.endsWith('_ui') || n === 'show_images' },
  { label: 'Threads', match: (n) => n.startsWith('thread_') },
  { label: 'Pull requests', match: (n) => n.startsWith('pr_') },
  { label: 'Schedules', match: (n) => n.startsWith('schedule') },
]

function formatGroupedTools(tools: readonly ToolRegistration[]): string[] {
  const buckets = new Map<string, ToolRegistration[]>()
  for (const tool of tools) {
    const group = TOOL_GROUPS.find((g) => g.match(tool.name))?.label ?? 'Other'
    const list = buckets.get(group) ?? []
    list.push(tool)
    buckets.set(group, list)
  }
  const lines: string[] = []
  for (const [label, list] of buckets) {
    lines.push(`${label}:`)
    for (const tool of list) {
      lines.push(`- ${tool.name}: ${formatToolSignature(tool)} ${firstSentence(tool.description)}`)
    }
  }
  return lines
}

/**
 * What Superego appends to Antigravity's system prompt (a new session's `_meta`): concise grouped MCP tool
 * signatures for the thread's offered tools (so Antigravity can invoke `call_mcp_tool` directly without listing
 * its local schema directory), then the thread's prompt sections rendered as a Superego thread's are.
 */
export async function appendedPrompt(
  runtime: AgentToolRuntime,
  agent: Agent,
  tools: readonly ToolRegistration[],
  context: Context,
  externalServers: ReadonlyMap<string, readonly ToolRegistration[]> = externalMcpTools(agent),
): Promise<string> {
  const parts = [
    'You are working in a Superego thread: Superego is the app showing this conversation to the user, beside others, '
      + 'with panes it can open beside it. What follows is Superego\'s, about the thread and its tools.',
  ]
  if (tools.length) {
    const discovery = `Superego's host tools are on the "${MCP_SERVER_NAME}" MCP server. `
      + 'Call them directly using the signatures below; do not list or read '
      + `\`~/.gemini/antigravity-cli/mcp/${MCP_SERVER_NAME}\` to look up schemas. `
      + `Where sections below name a tool by its short name, call it on "${MCP_SERVER_NAME}".`
    parts.push([
      '<superego_tools>',
      discovery,
      ...formatGroupedTools(tools),
      '</superego_tools>',
    ].join('\n'))
  }
  if (externalServers.size) {
    const lines = [...externalServers.entries()].map(([server, list]) =>
      `- ${server}: ${list.length} tool${list.length === 1 ? '' : 's'} (call on MCP server "${server}")`,
    )
    parts.push([
      '<mcp_servers>',
      'Additional MCP servers configured in Superego are connected directly to this session:',
      ...lines,
      '</mcp_servers>',
    ].join('\n'))
  }
  parts.push(...await renderPromptSections(runtime, agent, context, { label: 'Antigravity' }))
  return parts.join('\n\n')
}

/** Extract an ACP/client tool call id from MCP `_meta` when the client provides one. */
function metaCallId(meta: Record<string, unknown> | undefined): string | undefined {
  if (!meta) return undefined
  for (const key of ['toolCallId', 'acp/toolCallId', 'claudecode/toolUseId']) {
    if (typeof meta[key] === 'string' && meta[key]) return meta[key]
  }
  return undefined
}

function toMcpProvider(host: ReturnType<typeof createMcpToolHost>): McpToolProvider {
  return {
    list: () => host.listTools().tools,
    call: (name, args, ctx) => host.callTool(name, args, {
      callId: metaCallId(ctx.meta),
      signal: ctx.signal,
    }),
  }
}

/**
 * Build a per-turn `McpToolProvider` backed by the shared daemon `createMcpToolHost`.
 * Refuses unknown or disabled tools and converts results (including image blocks) to MCP format.
 */
export function superegoToolProvider(tools: readonly ToolRegistration[], run: McpToolRunner): McpToolProvider {
  return toMcpProvider(createMcpToolHost(tools, run))
}

/**
 * Build a per-turn `McpToolProvider` for an external Superego MCP server (`mcp__<server>__<tool>`), exposing each tool
 * under its clean short name while preserving the canonical `mcp__<server>__<tool>` registration for execution & UI.
 */
export function externalMcpProvider(server: string, tools: readonly ToolRegistration[], run: McpToolRunner): McpToolProvider {
  const prefix = `mcp__${server}__`
  return toMcpProvider(createMcpToolHost(tools, run, {
    exposeName: (tool) => (tool.name.startsWith(prefix) ? tool.name.slice(prefix.length) : tool.name),
  }))
}
