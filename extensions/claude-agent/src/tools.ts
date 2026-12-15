// Superego's own tools in a Claude Agent thread: the thread's own agent tools (thread-tools', panes', agent-ui's,
// images', tasks', github's, processes', schedules', browser's), the same ones a Superego thread has, run for its
// Claude Code over an in-process MCP server bound to the thread, so `thread_start` starts a child of this thread,
// `pane_open` opens beside it, `ask_user` waits in its question card. And what Superego says of itself in a thread's
// prompt, appended to Claude Code's own.
//
// Pi-only, for now: the coding tools (Claude Code has its own), skills (Claude Code reads its own `.claude/skills`, and
// gets Superego's `superego` skill as a plugin: plugin.ts), AGENTS.md (it reads `CLAUDE.md`), the MCP servers of
// Settings and profiles (passing them on is a later wave), the Superego agent's setup tools (the Superego agent's
// thread isn't a Claude Agent one), and every other extension's agent parts: their tools may need more of pi-durable's
// tool runtime than this gives (nested calls, tasks of their own), and their hooks don't run in Claude Code's loop.
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js'
import type { McpSdkServerConfigWithInstance } from '@anthropic-ai/claude-agent-sdk'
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
import { PLUGIN } from './plugin.ts'
import { SERVER } from './shared.ts'

export { OFFERED, SECTIONS, offeredTools, runTool, type ToolRun }

/** A tool's name in Claude Code: on the `superego` server. */
export const mcpName = (name: string) => `mcp__${SERVER}__${name}`

/**
 * What Superego appends to Claude Code's system prompt: its tools, a line each (MCP tools reach the model through
 * ToolSearch, so it has to know to load them), then the thread's sections, rendered as a Superego thread's are.
 */
export function appendedPrompt(
  runtime: AgentToolRuntime,
  agent: Agent,
  tools: readonly ToolRegistration[],
  context: Context,
  { skill = false }: {
    /** Claude Code has Superego's skill (its plugin's): the command line is worth a line. */
    skill?: boolean
  } = {},
): Promise<string> {
  const discovery = `Superego's tools are MCP tools on the "${SERVER}" server: ${mcpName('<name>')}. They are deferred: load one with ToolSearch `
    + `("select:${mcpName('<name>')}") before its first use. Where these instructions name one by its short name, they mean it.`
  const extra = skill
    ? [[
        '<superego_cli>',
        `The \`superego\` command line works from Bash here, for scripting Superego (threads, actions, profiles, extensions); what it starts or sends is signed as this thread's. The ${PLUGIN}:superego skill says how. For the user (questions, panes, UI), use the tools above.`,
        '</superego_cli>',
      ].join('\n')]
    : []
  return renderHostPrompt(runtime, agent, tools, context, { discovery, extra, label: 'Claude Agent' })
}

/**
 * The in-process MCP server Claude Code gets Superego's tools from, for one turn: `run` runs a call, by the tool's
 * name, as the tool call `callId` of Claude Code's (its `tool_use` id, so its row in the transcript is that call's).
 */
export function superegoServer(tools: readonly ToolRegistration[], run: McpToolRunner): McpSdkServerConfigWithInstance {
  const host = createMcpToolHost(tools, run)
  const instance = new McpServer({ name: SERVER, version: '1.0.0' }, { capabilities: { tools: {} } })
  instance.server.setRequestHandler(ListToolsRequestSchema, async () => host.listTools())
  instance.server.setRequestHandler(CallToolRequestSchema, async ({ params }, { signal }) => {
    // Claude Code says which of its calls this is.
    const said = params._meta?.['claudecode/toolUseId']
    return host.callTool(params.name, params.arguments, { callId: typeof said === 'string' ? said : undefined, signal })
  })
  return { type: 'sdk', name: SERVER, instance }
}
