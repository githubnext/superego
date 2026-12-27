// Antigravity's turn as a thread's transcript has it: what ACP streams (text, thoughts, tool calls and their updates)
// becomes pi-ai's assistant and tool-result messages, its tools named as Superego's own where they're the same (a
// command is `bash`, a file read `read`, an edit `edit` with its diff, a new file `write`), so the transcript draws
// their rows as it does for any thread.
import type { JsonValue } from '@earendil-works/chord/json'
import type { AssistantMessage, ToolCall, ToolResultMessage } from '@earendil-works/pi-ai'
import type { ToolRun } from '@superegotools/daemon/agent-tools'
import type { PromptUsage, ToolCallContent, ToolCallInfo } from './acp.ts'
import { MCP_SERVER_NAME } from './mcp.ts'
import { normalizeSuperegoToolName, OFFERED } from './tools.ts'

/** The provider and API an Antigravity thread's messages name. */
export const PROVIDER = 'antigravity-agent'

type Args = ToolCall['arguments']
const record = (value: unknown): Record<string, unknown> => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
const text = (value: unknown) => typeof value === 'string' ? value : undefined

/** What a call was given: Antigravity's `args`, else ACP's `rawInput`. */
const inputOf = (call: ToolCallInfo) => record(call.args ?? call.rawInput)

/** Parsed arguments object from an MCP wrapper (plain object or JSON-encoded object string). */
function mcpArgsOf(value: unknown): Record<string, unknown> | undefined {
  if (value && typeof value === 'object' && !Array.isArray(value)) return value as Record<string, unknown>
  if (typeof value === 'string' && value.trim()) {
    try {
      const parsed = JSON.parse(value)
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed as Record<string, unknown>
    } catch { /* keep opaque */ }
  }
  return undefined
}

export type UnwrappedMcpCall = {
  /** Structured MCP server name from input fields (never inferred from `call.title`). */
  server?: string
  /** Structured MCP tool name from input fields (never inferred from `call.title`). */
  tool?: string
  /** Structured MCP tool arguments object when present. */
  args?: Record<string, unknown>
  /** Canonical Superego short tool name ONLY when `server === 'superego'` and `tool` is an offered Superego tool. */
  superegoTool?: string
  /** Original raw input object from `call.args ?? call.rawInput`. */
  rawInput: Record<string, unknown>
}

/**
 * Unwrap Antigravity's `call_mcp_tool` ACP wrapper using ONLY structured input fields (never trusting `call.title`
 * or promoting bare tool names without an explicit `server === 'superego'` field).
 */
export function unwrapMcpCall(call: ToolCallInfo, allowed: ReadonlySet<string> = OFFERED): UnwrappedMcpCall | undefined {
  if (call.name !== 'call_mcp_tool') return undefined
  const rawInput = inputOf(call)
  const server = text(rawInput.serverName) ?? text(rawInput.ServerName) ?? text(rawInput.server_name)
    ?? text(rawInput.server) ?? text(rawInput.Server) ?? text(rawInput.mcpServer) ?? text(rawInput.mcp_server)
  const tool = text(rawInput.toolName) ?? text(rawInput.ToolName) ?? text(rawInput.tool_name)
    ?? text(rawInput.tool) ?? text(rawInput.Tool) ?? text(rawInput.name) ?? text(rawInput.Name)
  const args = mcpArgsOf(
    rawInput.arguments ?? rawInput.Arguments ?? rawInput.args ?? rawInput.Args
      ?? rawInput.input ?? rawInput.Input ?? rawInput.params ?? rawInput.Params
      ?? rawInput.toolInput ?? rawInput.tool_input,
  )
  const superegoTool = server === MCP_SERVER_NAME && tool ? normalizeSuperegoToolName(tool, allowed) : undefined
  return {
    ...(server ? { server } : {}),
    ...(tool ? { tool } : {}),
    ...(args !== undefined ? { args } : {}),
    ...(superegoTool ? { superegoTool } : {}),
    rawInput,
  }
}
/** The file a call is about: by any of the names Antigravity's tools give it, else its first location. */
function pathOf(call: ToolCallInfo, input = inputOf(call)) {
  for (const key of ['Path', 'AbsolutePath', 'TargetFile', 'FilePath', 'File', 'path', 'file_path', 'filePath']) {
    const value = text(input[key])
    if (value) return value
  }
  return call.locations?.[0]?.path
}
const diffOf = (call: ToolCallInfo) => call.content?.find((c): c is Extract<ToolCallContent, { type: 'diff' }> => c.type === 'diff' && typeof (c as { newText?: unknown }).newText === 'string')

/** Normalize a direct MCP tool name belonging to a forwarded external server to canonical `mcp__<server>__<tool>`. */
function normalizeExternalMcpName(name: string, externalServers: ReadonlySet<string>): string | undefined {
  for (const server of externalServers) {
    for (const prefix of [`mcp__${server}__`, `mcp_${server}_`, `${server}__`, `${server}:`, `${server}/`, `${server}.`]) {
      if (name.startsWith(prefix) && name.length > prefix.length) {
        return `mcp__${server}__${name.slice(prefix.length)}`
      }
    }
  }
  return undefined
}

/**
 * A tool call as the transcript has it: Superego's name and argument names where the tool is the same as one of ours
 * (by ACP's `kind`, or Antigravity's own name), else Antigravity's name and what it was given.
 */
export function toolCall(call: ToolCallInfo, externalServers?: ReadonlySet<string>): Pick<ToolCall, 'name' | 'arguments'> {
  // Handle Antigravity's `call_mcp_tool` wrapper BEFORE the `kind === 'execute'` -> `bash` branch so MCP calls
  // are never misclassified as shell commands with `call.title` as a fake command line.
  const wrapped = unwrapMcpCall(call)
  if (wrapped) {
    if (wrapped.superegoTool) return { name: wrapped.superegoTool, arguments: (wrapped.args ?? {}) as Args }
    if (wrapped.server && externalServers?.has(wrapped.server) && wrapped.tool) {
      return { name: `mcp__${wrapped.server}__${wrapped.tool}`, arguments: (wrapped.args ?? {}) as Args }
    }
    return { name: 'call_mcp_tool', arguments: wrapped.rawInput as Args }
  }
  const input = inputOf(call)
  const name = call.name ?? call.title ?? 'tool'
  const superego = normalizeSuperegoToolName(name)
  if (superego) return { name: superego, arguments: input as Args }
  const external = externalServers?.size ? normalizeExternalMcpName(name, externalServers) : undefined
  if (external) return { name: external, arguments: input as Args }
  const kind = call.kind
  if (kind === 'execute' || name === 'run_command') {
    const command = text(input.CommandLine) ?? text(input.command) ?? text(input.Command) ?? call.title
    if (command) return { name: 'bash', arguments: { command, ...(text(input.Cwd) ? { cwd: input.Cwd as string } : {}) } }
  }
  const path = pathOf(call, input)
  if (path && (kind === 'read' || name === 'read_file' || name === 'view_file')) return { name: 'read', arguments: { path } }
  if (path && (kind === 'edit' || /^(edit|write|create|replace)_?/.test(name))) {
    const diff = diffOf(call)
    const created = /write|create/.test(name) || (diff !== undefined && !diff.oldText)
    if (created) {
      const content = diff?.newText ?? text(input.CodeContent) ?? text(input.Content) ?? text(input.content)
      return { name: 'write', arguments: { path, ...(content !== undefined ? { content } : {}) } }
    }
    return { name: 'edit', arguments: { path } }
  }
  return { name, arguments: input as Args }
}

/** A call's result as text: what its content says, else its raw output. */
export function resultText(call: ToolCallInfo): string {
  const parts = (call.content ?? []).flatMap((c) => c.type === 'content' && typeof (c as { content?: { text?: unknown } }).content?.text === 'string' ? [(c as { content: { text: string } }).content.text] : [])
  if (parts.length) return parts.join('\n')
  const diff = diffOf(call)
  if (diff) return `Edited ${diff.path}`
  const raw = call.rawOutput
  if (raw === undefined || raw === null) return ''
  if (typeof raw === 'string') return raw
  const output = record(raw).output
  if (typeof output === 'string') return output
  const json = JSON.stringify(raw)
  return json === '{}' ? '' : json
}

/** A call's result content blocks: text and images from ACP content, else a single text block. */
export function resultContent(call: ToolCallInfo): ToolResultMessage['content'] {
  const blocks: ToolResultMessage['content'] = []
  for (const entry of call.content ?? []) {
    if (entry.type !== 'content') continue
    const c = (entry as { content?: { type?: unknown; text?: unknown; data?: unknown; mimeType?: unknown } }).content
    if (c?.type === 'image' && typeof c.data === 'string' && typeof c.mimeType === 'string') {
      blocks.push({ type: 'image', data: c.data, mimeType: c.mimeType })
    } else if (typeof c?.text === 'string') {
      blocks.push({ type: 'text', text: c.text })
    }
  }
  if (blocks.length) return blocks
  return [{ type: 'text', text: resultText(call) }]
}

/** Extract plain text from a `ToolResultMessage`'s content blocks (for `toolCalls` records). */
export function contentText(content: ToolResultMessage['content']): string {
  return content.flatMap((c) => c.type === 'text' ? [c.text] : []).join('\n')
}

/** What a call's row draws with: an edit's diff, as Superego's own edit tool reports it. */
export function resultDetails(call: ToolCallInfo): JsonValue | undefined {
  const diff = diffOf(call)
  if (!diff || !diff.oldText) return undefined
  return { diff: lineDiff(diff.oldText, diff.newText) }
}

/**
 * A tool-result message for a call, as it ended. When `run` is given (a Superego host tool executed over MCP),
 * its rich content (including image blocks) and native renderer `details` take precedence over ACP's wrapper.
 */
export function toolResultMessage(
  id: string,
  name: string,
  call: ToolCallInfo,
  timestamp = Date.now(),
  run?: ToolRun,
  extraDetails?: JsonValue,
): ToolResultMessage {
  const content = run ? run.content : resultContent(call)
  const details = run?.details ?? extraDetails ?? resultDetails(call)
  const isError = run ? (run.isError || call.status === 'failed') : call.status === 'failed'
  return {
    role: 'toolResult', toolCallId: id, toolName: name, content,
    ...(details !== undefined ? { details } : {}), isError, timestamp,
  }
}

type Content = AssistantMessage['content']

/** An assistant message of Antigravity's, with its turn's usage when it's the last. Its cost isn't known (a plan): 0. */
export function assistantMessage(content: Content, model: string, usage: PromptUsage = {}, timestamp = Date.now()): AssistantMessage {
  const input = usage.inputTokens ?? 0
  const output = (usage.outputTokens ?? 0) + (usage.thoughtTokens ?? 0)
  const cacheRead = usage.cachedReadTokens ?? 0
  const cacheWrite = usage.cachedWriteTokens ?? 0
  return {
    role: 'assistant', content, api: PROVIDER as AssistantMessage['api'], provider: PROVIDER, model,
    usage: { input, output, cacheRead, cacheWrite, totalTokens: usage.totalTokens ?? input + output + cacheRead + cacheWrite, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
    stopReason: content.some((c) => c.type === 'toolCall') ? 'toolUse' : 'stop',
    timestamp,
  }
}

/** The text and thinking of a message as it streams: a chunk goes on the last block of its kind, or starts one. */
export function appendChunk(content: Content, kind: 'text' | 'thinking', chunk: string) {
  const last = content.at(-1)
  if (kind === 'text' && last?.type === 'text') last.text += chunk
  else if (kind === 'thinking' && last?.type === 'thinking') last.thinking += chunk
  else content.push(kind === 'text' ? { type: 'text', text: chunk } : { type: 'thinking', thinking: chunk })
}

/** Lines of context around each change. */
const CONTEXT = 4
/** Past this many lines changed between them, two texts are said as all removed and all added. */
const DIFF_CELLS = 4_000_000

/**
 * The diff between two texts as Superego's edit tool reports it: `+N line` added (numbered in the new text), `-N line`
 * removed and ` N line` context (numbered in the old), ` ...` between hunks.
 */
export function lineDiff(before: string, after: string): string {
  const a = before.split('\n')
  const b = after.split('\n')
  if (a.at(-1) === '' && b.at(-1) === '') { a.pop(); b.pop() }
  let start = 0
  while (start < a.length && start < b.length && a[start] === b[start]) start++
  let endA = a.length
  let endB = b.length
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) { endA--; endB-- }
  // The changed middle, as an edit script (an LCS's): same, removed, added.
  const ops: ('=' | '-' | '+')[] = []
  const midA = a.slice(start, endA)
  const midB = b.slice(start, endB)
  if (midA.length * midB.length > DIFF_CELLS) ops.push(...midA.map(() => '-' as const), ...midB.map(() => '+' as const))
  else {
    const m = midA.length
    const n = midB.length
    const lcs = Array.from({ length: m + 1 }, () => new Uint32Array(n + 1))
    for (let i = m - 1; i >= 0; i--) for (let j = n - 1; j >= 0; j--) lcs[i]![j] = midA[i] === midB[j] ? lcs[i + 1]![j + 1]! + 1 : Math.max(lcs[i + 1]![j]!, lcs[i]![j + 1]!)
    let i = 0
    let j = 0
    while (i < m || j < n) {
      // Removed before added, as a diff reads.
      if (i < m && j < n && midA[i] === midB[j]) { ops.push('='); i++; j++ } else if (i < m && (j === n || lcs[i + 1]![j]! >= lcs[i]![j + 1]!)) { ops.push('-'); i++ } else { ops.push('+'); j++ }
    }
  }
  const script = [...Array<'='>(start).fill('='), ...ops, ...Array<'='>(a.length - endA).fill('=')]
  const width = String(Math.max(a.length, b.length)).length
  const num = (n: number) => String(n).padStart(width, ' ')
  // Which context lines show: those within CONTEXT of a change.
  const changed = script.map((op) => op !== '=')
  const near = script.map((_, at) => changed.slice(Math.max(0, at - CONTEXT), at + CONTEXT + 1).some(Boolean))
  const out: string[] = []
  let oldN = 1
  let newN = 1
  let skipped = false
  script.forEach((op, at) => {
    if (op === '=') {
      if (near[at]) {
        if (skipped && out.length) out.push(` ${''.padStart(width, ' ')} ...`)
        skipped = false
        out.push(` ${num(oldN)} ${a[oldN - 1]}`)
      } else skipped = true
      oldN++
      newN++
    } else if (op === '-') {
      if (skipped && out.length) out.push(` ${''.padStart(width, ' ')} ...`)
      skipped = false
      out.push(`-${num(oldN)} ${a[oldN - 1]}`)
      oldN++
    } else {
      if (skipped && out.length) out.push(` ${''.padStart(width, ' ')} ...`)
      skipped = false
      out.push(`+${num(newN)} ${b[newN - 1]}`)
      newN++
    }
  })
  return out.join('\n')
}
