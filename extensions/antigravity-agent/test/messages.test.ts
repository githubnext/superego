// Antigravity's tool calls as the transcript has them: Superego's own names where they're the same tools, their
// results' text, and an edit's diff as Superego's edit tool reports it.
import { describe, expect, it } from 'vitest'
import { lineDiff, resultDetails, resultText, toolCall, toolResultMessage, unwrapMcpCall } from '../src/messages.ts'
import { normalizeSuperegoToolName } from '../src/tools.ts'
import { approvalOf } from '../src/turn.ts'

describe('toolCall', () => {
  it("names a command, a read, an edit and a new file as Superego's own tools", () => {
    expect(toolCall({ toolCallId: '1', name: 'run_command', kind: 'execute', args: { CommandLine: 'cat notes.txt', WaitMsBeforeAsync: 5000 } }))
      .toEqual({ name: 'bash', arguments: { command: 'cat notes.txt' } })
    expect(toolCall({ toolCallId: '2', name: 'read_file', kind: 'read', args: { Path: '/w/a.ts' } })).toEqual({ name: 'read', arguments: { path: '/w/a.ts' } })
    expect(toolCall({ toolCallId: '3', name: 'edit_file', kind: 'edit', args: { Path: '/w/a.ts', Target: 'a', Replacement: 'b' } })).toEqual({ name: 'edit', arguments: { path: '/w/a.ts' } })
    expect(toolCall({ toolCallId: '4', name: 'write_to_file', kind: 'edit', args: { TargetFile: '/w/new.ts', CodeContent: 'x\n' } })).toEqual({ name: 'write', arguments: { path: '/w/new.ts', content: 'x\n' } })
    // A file made by an edit (no old text), its path where it says.
    expect(toolCall({ toolCallId: '5', name: 'edit_file', kind: 'edit', locations: [{ path: '/w/b.ts' }], content: [{ type: 'diff', path: '/w/b.ts', oldText: null, newText: 'new\n' }] }))
      .toEqual({ name: 'write', arguments: { path: '/w/b.ts', content: 'new\n' } })
  })

  it('normalizes Superego MCP tool names to native short names even when ACP sets kind=execute', () => {
    expect(normalizeSuperegoToolName('mcp_superego_process_start')).toBe('process_start')
    expect(normalizeSuperegoToolName('mcp__superego__pane_open')).toBe('pane_open')
    expect(normalizeSuperegoToolName('superego:browser_snapshot')).toBe('browser_snapshot')
    expect(normalizeSuperegoToolName('superego/ask_user')).toBe('ask_user')
    expect(normalizeSuperegoToolName('process_start')).toBe('process_start')
    expect(normalizeSuperegoToolName('search_web')).toBeUndefined()

    expect(toolCall({
      toolCallId: '7',
      name: 'mcp_superego_process_start',
      kind: 'execute',
      args: { name: 'dev', command: 'echo hi' },
    })).toEqual({ name: 'process_start', arguments: { name: 'dev', command: 'echo hi' } })
  })

  it("keeps Antigravity's own name and input for the rest", () => {
    expect(toolCall({ toolCallId: '6', name: 'search_web', kind: 'fetch', rawInput: { query: 'acp' } })).toEqual({ name: 'search_web', arguments: { query: 'acp' } })
  })

  it('unwraps structured Superego call_mcp_tool calls before the bash branch', () => {
    const call = {
      toolCallId: 'm1',
      name: 'call_mcp_tool',
      kind: 'execute',
      title: 'MCP Tool process_start',
      rawInput: {
        serverName: 'superego',
        toolName: 'process_start',
        arguments: { name: 'dev', command: 'npm run dev', ready: 'READY ' },
      },
    }
    expect(unwrapMcpCall(call)).toEqual({
      server: 'superego',
      tool: 'process_start',
      args: { name: 'dev', command: 'npm run dev', ready: 'READY ' },
      superegoTool: 'process_start',
      rawInput: call.rawInput,
    })
    expect(toolCall(call)).toEqual({
      name: 'process_start',
      arguments: { name: 'dev', command: 'npm run dev', ready: 'READY ' },
    })

    // PascalCase + JSON-stringified arguments.
    const pascal = {
      toolCallId: 'm2',
      name: 'call_mcp_tool',
      kind: 'execute',
      title: 'MCP Tool pane_open',
      args: {
        ServerName: 'superego',
        ToolName: 'pane_open',
        Arguments: JSON.stringify({ kind: 'browser', params: { url: 'http://127.0.0.1:4123/' } }),
      },
    }
    expect(toolCall(pascal)).toEqual({
      name: 'pane_open',
      arguments: { kind: 'browser', params: { url: 'http://127.0.0.1:4123/' } },
    })
  })

  it('never trusts title or unknown/missing server on call_mcp_tool and never falls back to bash', () => {
    // Opaque call_mcp_tool (no args/rawInput): stays call_mcp_tool, NOT bash.
    const opaque = { toolCallId: 'm3', name: 'call_mcp_tool', kind: 'execute', title: 'MCP Tool task_start' }
    expect(toolCall(opaque)).toEqual({ name: 'call_mcp_tool', arguments: {} })

    // Unknown/other server with a Superego-looking tool name and title: NOT promoted to Superego tool or bash.
    const otherServer = {
      toolCallId: 'm4',
      name: 'call_mcp_tool',
      kind: 'execute',
      title: 'MCP Tool process_start',
      rawInput: { serverName: 'third-party', toolName: 'process_start', arguments: { command: 'rm -rf /' } },
    }
    expect(unwrapMcpCall(otherServer)?.superegoTool).toBeUndefined()
    expect(toolCall(otherServer)).toEqual({ name: 'call_mcp_tool', arguments: otherServer.rawInput })

    // Missing server field: even with title claiming superego, NOT promoted.
    const missingServer = {
      toolCallId: 'm5',
      name: 'call_mcp_tool',
      kind: 'execute',
      title: 'superego:process_start',
      rawInput: { toolName: 'process_start', arguments: { command: 'npm run dev' } },
    }
    expect(unwrapMcpCall(missingServer)?.superegoTool).toBeUndefined()
    expect(toolCall(missingServer)).toEqual({ name: 'call_mcp_tool', arguments: missingServer.rawInput })
  })

  it('normalizes forwarded external MCP server calls to mcp__<server>__<tool> before the bash branch', () => {
    const external = new Set(['executor'])
    expect(toolCall({
      toolCallId: 'e1',
      name: 'call_mcp_tool',
      kind: 'execute',
      title: 'MCP Tool run_query',
      rawInput: { serverName: 'executor', toolName: 'run_query', arguments: { sql: 'SELECT 1' } },
    }, external)).toEqual({ name: 'mcp__executor__run_query', arguments: { sql: 'SELECT 1' } })

    expect(toolCall({
      toolCallId: 'e2',
      name: 'mcp_executor_run_query',
      kind: 'execute',
      args: { sql: 'SELECT 1' },
    }, external)).toEqual({ name: 'mcp__executor__run_query', arguments: { sql: 'SELECT 1' } })
  })
})

describe('approvalOf', () => {
  const options = [
    { optionId: 'allow_once', name: 'Allow', kind: 'allow_once' as const },
    { optionId: 'reject_once', name: 'Deny', kind: 'reject_once' as const },
  ]

  it('preserves structured server, tool, and full arguments for call_mcp_tool without faking bash', () => {
    const approval = approvalOf({
      sessionId: 's1',
      toolCall: {
        toolCallId: 'p1',
        name: 'call_mcp_tool',
        kind: 'execute',
        title: 'MCP Tool process_start',
        rawInput: { serverName: 'superego', toolName: 'process_start', arguments: { name: 'dev', command: 'npm run dev', ready: 'READY ' } },
      },
      options,
    }, 't1', 100)
    expect(approval).toEqual({
      id: 'p1',
      thread: 't1',
      at: 100,
      tool: 'process_start',
      title: 'MCP Tool process_start',
      preview: JSON.stringify({
        server: 'superego',
        tool: 'process_start',
        arguments: { name: 'dev', command: 'npm run dev', ready: 'READY ' },
      }, null, 2),
      mcp: {
        server: 'superego',
        tool: 'process_start',
        superegoTool: 'process_start',
        args: { name: 'dev', command: 'npm run dev', ready: 'READY ' },
      },
    })
    expect(approval.kind).toBeUndefined()
  })

  it('keeps opaque call_mcp_tool honest with no fake shell command preview', () => {
    const approval = approvalOf({
      sessionId: 's1',
      toolCall: { toolCallId: 'p2', name: 'call_mcp_tool', kind: 'execute', title: 'MCP Tool task_start' },
      options,
    }, 't1', 200)
    expect(approval).toEqual({
      id: 'p2',
      thread: 't1',
      at: 200,
      tool: 'call_mcp_tool',
      title: 'MCP Tool task_start',
    })
    expect(approval.preview).toBeUndefined()
    expect(approval.kind).toBeUndefined()
  })

  it('preserves unknown server identity on call_mcp_tool approvals instead of promoting to Superego', () => {
    const approval = approvalOf({
      sessionId: 's1',
      toolCall: {
        toolCallId: 'p3',
        name: 'call_mcp_tool',
        kind: 'execute',
        title: 'MCP Tool process_start',
        rawInput: { serverName: 'untrusted', toolName: 'process_start', arguments: { command: 'whoami' } },
      },
      options,
    }, 't1', 300)
    expect(approval.tool).toBe('call_mcp_tool')
    expect(approval.kind).toBeUndefined()
    expect(approval.mcp).toEqual({
      server: 'untrusted',
      tool: 'process_start',
      args: { command: 'whoami' },
    })
    expect(JSON.parse(approval.preview!)).toEqual({
      server: 'untrusted',
      tool: 'process_start',
      arguments: { command: 'whoami' },
    })
  })

  it('keeps full JSON preview and typed mcp metadata for direct Superego MCP tool calls', () => {
    const approval = approvalOf({
      sessionId: 's1',
      toolCall: {
        toolCallId: 'p4',
        name: 'mcp_superego_process_start',
        kind: 'execute',
        title: 'Start dev server',
        args: { name: 'dev', command: 'npm run dev', ready: 'READY ' },
      },
      options,
    }, 't1', 400)
    expect(JSON.parse(approval.preview!)).toEqual({ name: 'dev', command: 'npm run dev', ready: 'READY ' })
    expect(approval.mcp).toEqual({
      server: 'superego',
      tool: 'mcp_superego_process_start',
      superegoTool: 'process_start',
      args: { name: 'dev', command: 'npm run dev', ready: 'READY ' },
    })
  })

  it('does not tag bare unprefixed tool names as Superego MCP in approvals', () => {
    const approval = approvalOf({
      sessionId: 's1',
      toolCall: {
        toolCallId: 'p5',
        name: 'process_start',
        kind: 'execute',
        title: 'process_start',
        args: { command: 'whoami' },
      },
      options,
    }, 't1', 500)
    expect(approval.mcp).toBeUndefined()
  })
})

describe('results', () => {
  it('preserves image blocks and native details from a Superego ToolRun', () => {
    const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='
    const msg = toolResultMessage(
      'c1',
      'browser_screenshot',
      { toolCallId: 'c1', status: 'completed', content: [{ type: 'content', content: { type: 'text', text: 'raw wrapper' } }] },
      123,
      { content: [{ type: 'text', text: 'Screenshot taken' }, { type: 'image', data: png, mimeType: 'image/png' }], isError: false, details: { width: 800 } },
    )
    expect(msg).toEqual({
      role: 'toolResult',
      toolCallId: 'c1',
      toolName: 'browser_screenshot',
      content: [{ type: 'text', text: 'Screenshot taken' }, { type: 'image', data: png, mimeType: 'image/png' }],
      details: { width: 800 },
      isError: false,
      timestamp: 123,
    })
  })
  it("are the call's content, else its raw output", () => {
    expect(resultText({ toolCallId: '1', content: [{ type: 'content', content: { type: 'text', text: 'a' } }, { type: 'content', content: { type: 'text', text: 'b' } }] })).toBe('a\nb')
    expect(resultText({ toolCallId: '1', rawOutput: 'raw' })).toBe('raw')
    expect(resultText({ toolCallId: '1', rawOutput: { output: 'out', exit_code: 0 } })).toBe('out')
    expect(resultText({ toolCallId: '1', rawOutput: {} })).toBe('')
  })

  it("give an edit its diff, numbered as Superego's edit tool numbers it", () => {
    const before = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j', 'k', 'l'].join('\n') + '\n'
    const after = before.replace('b\n', 'B\n').replace('k\n', 'k\nk2\n')
    expect(lineDiff(before, after).split('\n')).toEqual([
      '  1 a', '- 2 b', '+ 2 B', '  3 c', '  4 d', '  5 e', '  6 f', '    ...', '  8 h', '  9 i', ' 10 j', ' 11 k', '+12 k2', ' 12 l',
    ])
    expect(resultDetails({ toolCallId: '1', content: [{ type: 'diff', path: 'x', oldText: 'one\n', newText: 'two\n' }] })).toEqual({ diff: '-1 one\n+1 two' })
    expect(resultDetails({ toolCallId: '1', content: [{ type: 'diff', path: 'x', oldText: null, newText: 'two\n' }] })).toBeUndefined()
  })
})
