// Superego's own host tools in an Antigravity thread: the thread's portable agent tools (thread-tools', panes',
// agent-ui's, images', tasks', github's, processes', schedules', browser's), run for its `agy` over the per-thread
// local stdio MCP bridge (mcp.ts), plus Antigravity-native discovery instructions appended to its system prompt.
import type { Context } from '@earendil-works/chord/context'
import type { Agent, ToolRegistration } from '@earendil-works/pi-durable'
import {
  createMcpToolHost,
  OFFERED_TOOLS as OFFERED,
  offeredTools,
  PROMPT_SECTIONS as SECTIONS,
  renderHostPrompt,
  runTool,
  type AgentToolRuntime,
  type McpToolRunner,
  type ToolRun,
} from '@superegotools/daemon/agent-tools'
import { MCP_SERVER_NAME, type McpToolProvider } from './mcp.ts'

export { OFFERED, SECTIONS, offeredTools, runTool, type ToolRun }

/** MCP server prefixes Antigravity or ACP clients may prepend to a Superego tool name. */
const MCP_PREFIXES = [
  `mcp__${MCP_SERVER_NAME}__`,
  `mcp_${MCP_SERVER_NAME}_`,
  `${MCP_SERVER_NAME}__`,
  `${MCP_SERVER_NAME}:`,
  `${MCP_SERVER_NAME}/`,
  `${MCP_SERVER_NAME}.`,
]

/**
 * If `name` refers to one of Superego's host tools (bare or wrapped with the `superego` MCP server prefix), return
 * its canonical short Superego tool name so transcript rows use native tool renderers with no raw MCP wrappers.
 */
export function normalizeSuperegoToolName(name: string): string | undefined {
  if (OFFERED.has(name)) return name
  for (const prefix of MCP_PREFIXES) {
    if (name.startsWith(prefix)) {
      const bare = name.slice(prefix.length)
      if (bare) return bare
    }
  }
  const single = `${MCP_SERVER_NAME}_`
  if (name.startsWith(single)) {
    const bare = name.slice(single.length)
    if (OFFERED.has(bare)) return bare
  }
  return undefined
}

/**
 * What Superego appends to Antigravity's system prompt (a new session's `_meta`): Antigravity-native MCP tool
 * discovery for the thread's offered tools, then the thread's prompt sections rendered as a Superego thread's are.
 */
export function appendedPrompt(
  runtime: AgentToolRuntime,
  agent: Agent,
  tools: readonly ToolRegistration[],
  context: Context,
): Promise<string> {
  const discovery = `Superego's tools are provided by the "${MCP_SERVER_NAME}" MCP server attached to this session. `
    + 'Call them directly when the user asks to manage processes, open panes, control the browser pane, ask questions, '
    + 'show UI or images, or report tasks. '
    + `Where the instructions below name a tool by its short name, call that tool on the "${MCP_SERVER_NAME}" MCP server.`
  return renderHostPrompt(runtime, agent, tools, context, { discovery, label: 'Antigravity' })
}

/** Extract an ACP/client tool call id from MCP `_meta` when the client provides one. */
function metaCallId(meta: Record<string, unknown> | undefined): string | undefined {
  if (!meta) return undefined
  for (const key of ['toolCallId', 'acp/toolCallId', 'claudecode/toolUseId']) {
    if (typeof meta[key] === 'string' && meta[key]) return meta[key]
  }
  return undefined
}

/**
 * Build a per-turn `McpToolProvider` backed by the shared daemon `createMcpToolHost`.
 * Refuses unknown or disabled tools and converts results (including image blocks) to MCP format.
 */
export function superegoToolProvider(tools: readonly ToolRegistration[], run: McpToolRunner): McpToolProvider {
  const host = createMcpToolHost(tools, run)
  return {
    list: () => host.listTools().tools,
    call: (name, args, ctx) => host.callTool(name, args, {
      callId: metaCallId(ctx.meta),
      signal: ctx.signal,
    }),
  }
}
