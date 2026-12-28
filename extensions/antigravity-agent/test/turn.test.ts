import { describe, expect, it } from 'vitest'
import { AcpError, AUTH_REQUIRED, ENDED } from '../src/acp.ts'
import { SIGN_IN } from '../src/shared.ts'
import { acpMode, autoAllowOption, classifyAntigravityOutcome } from '../src/turn.ts'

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

describe('acpMode and autoAllowOption', () => {
  const stdOptions = [
    { optionId: 'allow', name: 'Allow', kind: 'allow_once' as const },
    { optionId: 'always', name: 'Always', kind: 'allow_always' as const },
    { optionId: 'deny', name: 'Deny', kind: 'reject_once' as const },
  ]
  const alwaysOnlyOptions = [
    { optionId: 'always', name: 'Always', kind: 'allow_always' as const },
    { optionId: 'deny', name: 'Deny', kind: 'reject_once' as const },
  ]

  it('maps bypass-permissions to ACP default while passing native ACP modes through', () => {
    expect(acpMode('bypass-permissions')).toBe('default')
    expect(acpMode('default')).toBe('default')
    expect(acpMode('accept-edits')).toBe('accept-edits')
    expect(acpMode('auto')).toBe('auto')
    expect(acpMode('plan')).toBe('plan')
  })

  it('auto-selects allow_once only in bypass-permissions and never auto-selects allow_always', () => {
    expect(autoAllowOption('bypass-permissions', stdOptions)?.optionId).toBe('allow')
    expect(autoAllowOption('bypass-permissions', alwaysOnlyOptions)).toBeUndefined()
    for (const mode of ['default', 'accept-edits', 'auto', 'plan'] as const) {
      expect(autoAllowOption(mode, stdOptions)).toBeUndefined()
    }
  })
})
