import { describe, expect, it, vi } from 'vitest'
import { createModels } from '@earendil-works/pi-ai'
import { BACKGROUND_CONTEXT as ctx } from '@earendil-works/chord/context'
import { createRegistry, defineExtension, Harness, MemoryStorage } from '@earendil-works/pi-durable'
import { classifyClaudeOutcome, hostBridgeHealth, turnTask, type ClaudeAttemptFacts, type TurnHost } from '../src/turn.ts'

describe('classifyClaudeOutcome', () => {
  const base = (overrides: Partial<ClaudeAttemptFacts> = {}): ClaudeAttemptFacts => ({
    answer: undefined,
    failure: undefined,
    broke: undefined,
    settled: true,
    refused: undefined,
    rateLimited: false,
    notSignedIn: false,
    didWork: false,
    reused: false,
    resume: undefined,
    stderr: [],
    now: 1_000,
    ...overrides,
  })

  it('returns completed when an answer exists without failure', () => {
    expect(classifyClaudeOutcome(base({ answer: 42 as never }))).toEqual({ kind: 'completed', entryId: 42 })
  })

  it('classifies missing answer with stderr tail as failed', () => {
    expect(classifyClaudeOutcome(base({ stderr: ['line 1', 'fatal boom'] }))).toEqual({
      kind: 'failed',
      reason: 'Claude Code ended without an answer: fatal boom',
    })
  })

  it('classifies authentication failure as signed_out', () => {
    expect(classifyClaudeOutcome(base({ failure: 'Invalid API key', notSignedIn: true }))).toEqual({
      kind: 'signed_out',
      reason: 'Invalid API key',
    })
  })

  it('classifies rate-limited assistant error as quota_rejected', () => {
    expect(classifyClaudeOutcome(base({ failure: 'Too many requests', rateLimited: true }))).toEqual({
      kind: 'quota_rejected',
      reason: 'Too many requests',
      rejection: { reason: 'Too many requests', at: 1_000, type: 'rate_limit' },
    })
  })

  it('classifies missing resumed session before work as missing_session, and as failed once work began', () => {
    const missing = base({
      resume: 'sess-1',
      broke: new Error('Claude Code process exited with code 1'),
      settled: false,
      stderr: ['No conversation found with session ID: sess-1'],
    })
    expect(classifyClaudeOutcome(missing)).toEqual({
      kind: 'missing_session',
      reason: 'Claude Code process exited with code 1\nNo conversation found with session ID: sess-1',
    })
    expect(classifyClaudeOutcome({ ...missing, didWork: true }).kind).toBe('failed')
    expect(classifyClaudeOutcome({ ...missing, reused: true }).kind).toBe('failed')
  })
})

describe('hostBridgeHealth', () => {
  it('identifies the real SDK host bridge and avoids misidentifying custom servers named "superego"', () => {
    expect(hostBridgeHealth([{ name: 'superego', status: 'connected', source: 'sdk' }])).toEqual({ status: 'connected' })

    // A custom user/project server named "superego" connected, while the real SDK host bridge is missing -> offline.
    expect(hostBridgeHealth([{ name: 'superego', status: 'connected', source: 'user' }])).toEqual({
      status: 'offline',
      reason: "Superego tools didn't connect to Claude Code (host bridge missing).",
    })

    // A custom project server named "superego" failed, while the real SDK host bridge is connected -> healthy.
    expect(hostBridgeHealth([
      { name: 'superego', status: 'failed', source: 'project', error: 'bad command' },
      { name: 'superego', status: 'connected', source: 'sdk' },
    ])).toEqual({ status: 'connected' })

    // Missing host bridge entirely -> offline.
    expect(hostBridgeHealth([{ name: 'linear', status: 'connected', source: 'user' }])).toEqual({
      status: 'offline',
      reason: "Superego tools didn't connect to Claude Code (host bridge missing).",
    })

    // Real SDK host bridge failed with error -> offline with status and error detail.
    expect(hostBridgeHealth([{ name: 'superego', status: 'failed', source: 'sdk', error: 'transport closed' }])).toEqual({
      status: 'offline',
      reason: "Superego tools didn't connect to Claude Code (failed: transport closed).",
    })

    // Older CLI without `source` on any entry: falls back to matching by name.
    expect(hostBridgeHealth([{ name: 'superego', status: 'connected' }])).toEqual({ status: 'connected' })
    expect(hostBridgeHealth([{ name: 'superego', status: 'failed' }])).toEqual({
      status: 'offline',
      reason: "Superego tools didn't connect to Claude Code (failed).",
    })

    // No host tools expected -> connected.
    expect(hostBridgeHealth([], { expected: false })).toEqual({ status: 'connected' })
  })
})

it.each([false, true])('Stop during take closes only a new Claude process (reused: %s)', async (reused) => {
  let taking!: () => void
  const taken = new Promise<void>((resolve) => { taking = resolve })
  let stopped!: () => void
  const abort = new Promise<void>((resolve) => { stopped = resolve })
  const process = { attach: vi.fn(), close: vi.fn(), send: vi.fn() }
  const host = {
    executable: async () => '/unused', env: () => ({}), sources: async () => [],
    threadOf: () => '1', options: () => ({}), rules: () => [], revocations: () => 0,
    place: async (_thread: string, signal: AbortSignal) => {
      signal.addEventListener('abort', stopped)
      return () => {}
    },
    processes: { take: async () => { taking(); await abort; return { process, reused } } },
  } as unknown as TurnHost
  const registry = createRegistry()
  registry.install(defineExtension({ name: 'test', tasks: [turnTask('test.turn', host)] }))
  const harness = await Harness.open(new MemoryStorage(), { registry, models: createModels({ credentials: { get: async () => undefined } as never }) }, ctx)
  harness.resume()
  try {
    const conversation = await harness.createConversation({ ownership: { kind: 'ownerless' }, agent: { runner: 'test.turn' } }, ctx)
    await conversation.submit({ type: 'input', content: 'hello' }, ctx)
    await taken
    await conversation.abort(ctx)
    expect(process.attach).not.toHaveBeenCalled()
    expect(process.send).not.toHaveBeenCalled()
    expect(process.close).toHaveBeenCalledTimes(reused ? 0 : 1)
  } finally { await harness.close(ctx) }
})

it('Stop during warm-process MCP status probe aborts cleanly without sending or closing the process', async () => {
  let probing!: () => void
  const probed = new Promise<void>((resolve) => { probing = resolve })
  const process = {
    attach: vi.fn(),
    detach: vi.fn(),
    close: vi.fn(),
    send: vi.fn(),
    interrupt: vi.fn(async () => []),
    done: new Promise<void>(() => {}),
    mcpServers: vi.fn(() => { probing(); return new Promise<never>(() => {}) }),
  }
  const host = {
    executable: async () => '/unused', env: () => ({}), sources: async () => [],
    threadOf: () => '1', options: () => ({}), rules: () => [], revocations: () => 0,
    place: async () => () => {},
    idleMs: 1000,
    processes: { take: async () => ({ process, reused: true }) },
  } as unknown as TurnHost
  const registry = createRegistry()
  registry.install(defineExtension({
    name: 'test',
    tasks: [turnTask('test.turn', host)],
    tools: [{ name: 'pane_open', description: 'open', parameters: { type: 'object', properties: {} }, execute: async () => ({ output: [] }) } as never],
  }))
  const harness = await Harness.open(new MemoryStorage(), { registry, models: createModels({ credentials: { get: async () => undefined } as never }) }, ctx)
  harness.resume()
  try {
    const conversation = await harness.createConversation({ ownership: { kind: 'ownerless' }, agent: { runner: 'test.turn' } }, ctx)
    await conversation.submit({ type: 'input', content: 'hello' }, ctx)
    await probed
    await conversation.abort(ctx)
    expect(process.mcpServers).toHaveBeenCalledTimes(1)
    expect(process.send).not.toHaveBeenCalled()
    expect(process.interrupt).not.toHaveBeenCalled()
    expect(process.close).not.toHaveBeenCalled()
  } finally { await harness.close(ctx) }
})
