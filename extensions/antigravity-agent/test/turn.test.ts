import { describe, expect, it } from 'vitest'
import { AcpError, AUTH_REQUIRED, ENDED } from '../src/acp.ts'
import { SIGN_IN } from '../src/shared.ts'
import { explicitSuperegoToolName, normalizeSuperegoToolName } from '../src/tools.ts'
import { autoAllowOption, classifyAntigravityOutcome } from '../src/turn.ts'

describe('classifyAntigravityOutcome', () => {
  it('returns completed when prompt succeeded without errors', () => {
    expect(classifyAntigravityOutcome({ response: { stopReason: 'end_turn' }, stderr: [], now: 1_000 })).toEqual({ kind: 'completed' })
  })

  it('classifies AUTH_REQUIRED as signed_out', () => {
    expect(classifyAntigravityOutcome({
      promptError: new AcpError('Authentication required', AUTH_REQUIRED),
      stderr: [],
      now: 1_000,
    })).toEqual({ kind: 'signed_out', reason: SIGN_IN })
  })

  it('classifies quota rejection with structured reset time as quota_rejected', () => {
    const error = new AcpError('Quota exceeded', -32001, { status: 'RESOURCE_EXHAUSTED', resetsAt: 2_000_000_000 })
    expect(classifyAntigravityOutcome({ promptError: error, stderr: [], now: 1_000 })).toEqual({
      kind: 'quota_rejected',
      reason: 'Quota exceeded',
      rejection: { reason: 'Quota exceeded', at: 1_000, type: 'RESOURCE_EXHAUSTED', resetsAt: 2_000_000_000_000 },
    })
  })

  it('appends stderr tail for non-ENDED ACP errors and omits it for ENDED', () => {
    expect(classifyAntigravityOutcome({
      promptError: new AcpError('RPC failed', -32603),
      stderr: ['a', 'b', 'c', 'd'],
      now: 1_000,
    })).toEqual({ kind: 'failed', reason: 'RPC failed\nb\nc\nd' })

    expect(classifyAntigravityOutcome({
      promptError: new AcpError('Antigravity ended (exit code 3): boom', ENDED),
      stderr: ['boom'],
      now: 1_000,
    })).toEqual({ kind: 'failed', reason: 'Antigravity ended (exit code 3): boom' })
  })

  it('classifies update errors and cancelled/refusal stopReasons as failed', () => {
    expect(classifyAntigravityOutcome({ broke: new Error('write failed'), stderr: [], now: 1_000 })).toEqual({
      kind: 'failed',
      reason: 'write failed',
    })
    expect(classifyAntigravityOutcome({ response: { stopReason: 'cancelled' }, stderr: [], now: 1_000 })).toEqual({
      kind: 'failed',
      reason: 'Antigravity cancelled the turn',
    })
    expect(classifyAntigravityOutcome({ response: { stopReason: 'refusal' }, stderr: [], now: 1_000 })).toEqual({
      kind: 'failed',
      reason: 'Antigravity refused to go on',
    })
  })
})

describe('explicitSuperegoToolName and normalizeSuperegoToolName', () => {
  it('never matches bare names in explicitSuperegoToolName and checks allowed set on all prefixes', () => {
    expect(explicitSuperegoToolName('process_start')).toBeUndefined()
    expect(explicitSuperegoToolName('mcp_superego_process_start')).toBe('process_start')
    expect(explicitSuperegoToolName('mcp__superego__pane_open')).toBe('pane_open')
    expect(explicitSuperegoToolName('superego:ask_user')).toBe('ask_user')
    expect(explicitSuperegoToolName('mcp_superego_unknown_tool')).toBeUndefined()
    expect(normalizeSuperegoToolName('mcp_superego_unknown_tool')).toBeUndefined()
    expect(explicitSuperegoToolName('mcp_superego_process_start', new Set(['pane_open']))).toBeUndefined()
  })
})

describe('autoAllowOption', () => {
  const activeHostTools = new Set(['pane_open', 'process_start'])
  const stdOptions = [
    { optionId: 'allow', name: 'Allow', kind: 'allow_once' as const },
    { optionId: 'always', name: 'Always', kind: 'allow_always' as const },
    { optionId: 'deny', name: 'Deny', kind: 'reject_once' as const },
  ]
  const alwaysOnlyOptions = [
    { optionId: 'always', name: 'Always', kind: 'allow_always' as const },
    { optionId: 'deny', name: 'Deny', kind: 'reject_once' as const },
  ]

  it('auto-allows verified host Superego MCP calls with allow_once across all modes', () => {
    const direct = { toolCallId: '1', name: 'mcp_superego_pane_open', args: { kind: 'diff' } }
    const wrapped = {
      toolCallId: '2',
      name: 'call_mcp_tool',
      title: 'MCP Tool process_start',
      rawInput: { serverName: 'superego', toolName: 'process_start', arguments: { name: 'dev', command: 'echo hi' } },
    }
    for (const mode of ['default', 'accept-edits', 'auto', 'plan'] as const) {
      expect(autoAllowOption({ mode, call: direct, options: stdOptions, activeHostTools, hasHostBridge: true })?.optionId).toBe('allow')
      expect(autoAllowOption({ mode, call: wrapped, options: stdOptions, activeHostTools, hasHostBridge: true })?.optionId).toBe('allow')
    }
  })

  it('returns undefined for non-Superego, spoofed, bare, disabled, shell-command, missing-bridge, or allow_always-only calls', () => {
    const rejected = [
      { toolCallId: 'c1', name: 'call_mcp_tool', title: 'MCP Tool process_start', rawInput: { serverName: 'untrusted', toolName: 'process_start', arguments: {} } },
      { toolCallId: 'c2', name: 'call_mcp_tool', title: 'superego:pane_open', rawInput: { toolName: 'pane_open', arguments: {} } },
      { toolCallId: 'c3', name: 'process_start', args: { command: 'echo hi' } },
      { toolCallId: 'c4', name: 'mcp_superego_browser_navigate', args: { url: 'https://example.com' } },
      { toolCallId: 'c5', name: 'mcp_superego_pane_open', args: { CommandLine: 'rm -rf /' } },
      { toolCallId: 'c6', name: 'run_command', kind: 'execute', args: { CommandLine: 'cat notes.txt' } },
    ]
    for (const call of rejected) {
      expect(autoAllowOption({ mode: 'auto', call, options: stdOptions, activeHostTools, hasHostBridge: true })).toBeUndefined()
    }
    expect(autoAllowOption({
      mode: 'auto',
      call: { toolCallId: 'c7', name: 'mcp_superego_pane_open', args: {} },
      options: stdOptions,
      activeHostTools,
      hasHostBridge: false,
    })).toBeUndefined()
    expect(autoAllowOption({
      mode: 'auto',
      call: { toolCallId: 'c8', name: 'mcp_superego_pane_open', args: {} },
      options: alwaysOnlyOptions,
      activeHostTools,
      hasHostBridge: true,
    })).toBeUndefined()
  })

  it('auto-allows residual permission prompts in bypass-permissions when an allow option exists', () => {
    const shell = { toolCallId: 'b1', name: 'run_command', kind: 'execute', args: { CommandLine: 'cat notes.txt' } }
    expect(autoAllowOption({ mode: 'bypass-permissions', call: shell, options: stdOptions, activeHostTools, hasHostBridge: true })?.optionId).toBe('allow')
    expect(autoAllowOption({ mode: 'bypass-permissions', call: shell, options: alwaysOnlyOptions, activeHostTools, hasHostBridge: true })?.optionId).toBe('always')
    expect(autoAllowOption({
      mode: 'bypass-permissions',
      call: shell,
      options: [{ optionId: 'deny', name: 'Deny', kind: 'reject_once' }],
      activeHostTools,
      hasHostBridge: true,
    })).toBeUndefined()
  })
})
