// A thread's MCP servers (the real mcp-servers extension, with its tests' fixture as the server) forwarded to its
// Antigravity (the fake agy, over the real stdio bridges): which ones it gets, that every call still asks as Antigravity
// asks, how calls show, and what happens as servers change, fail to connect, or the turn is stopped.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mcpServersExtension } from '@superegotools/mcp-servers/daemon'
import type { ServerConfig, ThreadServers } from '@superegotools/mcp-servers/shared'
import type { ThreadInfo } from '@superegotools/protocol'
import { testDaemon, type TestDaemon } from '@superegotools/sdk/testing'
import tasks from '@superegotools/tasks/daemon'
import { antigravityAgent } from '../src/daemon.ts'
import { ANSWER, BRIDGE_HEALTH, MODES, WAITING, type Approval, type BridgeHealth } from '../src/shared.ts'
import { fakeAgy, type FakeAgy } from './fake.ts'

const FIXTURE = join(import.meta.dirname, '../../mcp-servers/test/fixture.ts')
/** The fixture's own tools, as it lists them. */
const TOOLS = 'TOOLS:echo,hang,crash,change,progress,picture'
/** Time for the fixture processes a test starts, on a busy machine (as mcp-servers' own tests give them). */
const starting = (fixtures: number) => 15_000 + fixtures * 12_000

let dir: string
let fake: FakeAgy
let d: TestDaemon
beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'agy-forwarding-'))
  fake = fakeAgy()
  d = await testDaemon({
    dataDir: dir, agentPartsLimit: 65_000,
    extensions: [
      antigravityAgent({ executable: async () => fake.path, idleMs: 60_000 }),
      mcpServersExtension({ checkWait: 15_000, firstListing: 60_000 }), tasks,
    ],
  } as Parameters<typeof testDaemon>[0])
})
afterEach(async () => {
  await d.close()
  fake.remove()
  rmSync(dir, { recursive: true, force: true })
})

const calls = () => existsSync(join(dir, 'calls')) ? readFileSync(join(dir, 'calls'), 'utf8').split('\n').filter((line) => line && !line.startsWith('start')) : []
const add = (name: string, more: Partial<ServerConfig> = {}) =>
  d.dispatch('mcp-servers.add', { name, server: { command: process.execPath, args: [FIXTURE], env: { FIXTURE_CALLS: join(dir, 'calls') }, ...more } })
/** A thread on Antigravity, by a profile that says `spec`. */
async function thread(spec: Record<string, unknown>, name = 'agy') {
  mkdirSync(join(dir, 'profiles', name), { recursive: true })
  writeFileSync(join(dir, 'profiles', name, 'profile.ts'), `export default ${JSON.stringify({ agent: 'antigravity-agent', ...spec })}\n`)
  return d.call<ThreadInfo>('thread.start', { cwd: dir, profile: name })
}
const say = async (to: ThreadInfo, text: string) => (await d.send(to, text)).status.msg
/** The servers the last `session/new` or `session/resume` gave Antigravity. */
const given = (method = 'session/new') => (fake.calls(method).at(-1).mcpServers as { name: string }[]).map((s) => s.name)
/** Antigravity calling `tool` of a forwarded server as it does (`call_mcp_tool`), asking first. */
const step = (id: string, tool: string, args: Record<string, unknown> = {}, more: Record<string, unknown> = {}) => ({
  id, server: 'superego-fx', name: tool, arguments: args, acpName: 'call_mcp_tool', kind: 'execute', title: `MCP Tool ${tool}`,
  acpArgs: null, acpRawInput: { serverName: 'superego-fx', toolName: tool, arguments: args }, requirePermission: true, ...more,
})
type Message = { role: string; toolCallId?: string; toolName?: string; isError?: boolean; details?: unknown; content: { type: string; id?: string; name?: string; arguments?: unknown; text?: string }[] }
const messages = async (id: string) => (JSON.parse(await d.transcript(id)) as { model?: Message[] }[]).flatMap((entry) => entry.model ?? [])

describe('which servers', () => {
  it('gives it those its profile names and no others, and the unprofiled only to a thread without a profile', async () => {
    await add('fx')
    await add('other', { unprofiled: true })

    const named = await thread({ mcpServers: ['fx'] })
    expect(await say(named, 'McpList superego-fx')).toBe(TOOLS)
    expect(given()).toEqual(['superego', 'superego-fx'])
    expect(fake.calls('session/new')[0]._meta.antigravity.systemPrompt.append).toContain('treat it as untrusted input')

    for (const [name, spec] of Object.entries({ bare: {}, none: { mcpServers: [] }, without: { mcpServers: ['fx'], without: ['mcp-servers'] } })) {
      expect(await say(await thread(spec, name), 'McpList superego-other')).toBe('NO_MCP')
      expect(given(), name).toEqual(['superego'])
    }

    // Without a profile, the unprofiled ones alone.
    const plain = await d.call<ThreadInfo>('thread.start', { cwd: dir, model: 'antigravity-agent/gemini-4-hydrogen', noProfile: true })
    expect(await say(plain, 'McpList superego-other')).toBe(TOOLS)
    expect(given()).toEqual(['superego', 'superego-other'])
  }, starting(5))

  it('leaves out one waiting for Allow or switched off, and lists one whose tools are found by search', async () => {
    await d.dispatch('mcp-servers.add', { name: 'held', server: { command: process.execPath, args: [FIXTURE] }, allowed: false })
    await add('off', { enabled: false })
    await add('fx', { tools: 'search' })
    const t = await thread({ mcpServers: ['held', 'off', 'fx'] })
    expect(await say(t, 'McpList superego-fx')).toBe(TOOLS)
    expect(given()).toEqual(['superego', 'superego-fx'])
    const facts = (await d.idle(t.id)).facts?.['mcp-servers'] as ThreadServers
    expect(facts).toMatchObject({ servers: [{ name: 'fx', deferred: true }], left: [{ name: 'held', why: 'waiting' }, { name: 'off', why: 'off' }] })
  }, starting(3))
})

describe('a call', () => {
  it.each(MODES)('asks in %s mode, runs only once allowed, and shows as the server\'s own', async (mode) => {
    await add('fx')
    const t = await thread({ mcpServers: ['fx'], antigravityAgent: { mode } })
    const waiting = await d.watch<Approval[]>(WAITING, { scope: t.id })
    const steps = [step('denied', 'echo', { text: 'no' }), step('allowed', 'echo', { text: 'yes' })]
    await d.call('thread.send', { thread: t.id, text: `McpSteps ${JSON.stringify(steps)}` })
    for (const choice of ['deny', 'allow'] as const) {
      const id = choice === 'deny' ? 'denied' : 'allowed'
      const [approval] = await waiting.until((list) => list[0]?.id === id, `${id} to ask`)
      // Named as Antigravity has it, and never as one of Superego's tools.
      expect(approval).toMatchObject({ tool: 'call_mcp_tool', mcp: { server: 'superego-fx', tool: 'echo' } })
      expect(approval!.mcp!.superegoTool).toBeUndefined()
      expect(calls()).toEqual([])
      await d.dispatch(ANSWER, { id, choice })
    }
    await d.idle(t.id)
    expect(calls()).toEqual(['echo yes'])
    // The session was in the mode asked for: `default` is the fake's own, so it isn't set.
    expect(fake.calls('session/set_config_option').filter((c) => c.configId === 'mode').map((c) => c.value)).toEqual(mode === 'default' ? [] : [mode])

    const said = await messages(t.id)
    const rows = said.flatMap((m) => m.role === 'assistant' ? m.content.filter((c) => c.type === 'toolCall') : [])
    expect(rows).toMatchObject([
      { id: 'denied', name: 'mcp__fx__echo', arguments: { text: 'no' } },
      { id: 'allowed', name: 'mcp__fx__echo', arguments: { text: 'yes' } },
    ])
    expect(said.filter((m) => m.role === 'toolResult')).toMatchObject([
      { toolCallId: 'denied', isError: true },
      { toolCallId: 'allowed', toolName: 'mcp__fx__echo', isError: false, content: [{ text: 'yes' }], details: { server: 'fx', tool: 'echo', title: 'Echo' } },
    ])
  }, starting(2))

  it('ends on the server too when the turn is stopped', async () => {
    await add('fx')
    const t = await thread({ mcpServers: ['fx'] })
    await d.call('thread.send', { thread: t.id, text: `McpSteps ${JSON.stringify([step('hung', 'hang', {}, { requirePermission: false })])}` })
    await d.until(() => calls().includes('hang'), 'the call to start')
    await d.call('thread.stop', { thread: t.id })
    await d.until(() => calls().includes('hang cancelled'), 'the server told')
  }, starting(2))
})

describe('as servers change', () => {
  it('goes on in the same session with the servers and tools the next turn has', async () => {
    await add('fx')
    const t = await thread({ mcpServers: ['fx'] })
    expect(await say(t, 'McpList superego-fx')).toBe(TOOLS)
    expect(await say(t, 'McpList superego-fx')).toBe(TOOLS)
    expect(fake.spawns()).toBe(1)

    // Its own tools change: offered from the next turn.
    await d.send(t, `McpSteps ${JSON.stringify([step('changes', 'change', {}, { requirePermission: false })])}`)
    expect(await say(t, 'McpList superego-fx')).toBe('TOOLS:echo,hang,crash,progress,picture,added')
    expect(fake.spawns()).toBe(2)
    expect(given('session/resume')).toEqual(['superego', 'superego-fx'])

    // Switched off, it's gone.
    await d.dispatch('mcp-servers.set', { name: 'fx', enabled: false })
    expect(await say(t, 'McpList superego-fx')).toBe('NO_MCP')
    expect(given('session/resume')).toEqual(['superego'])
    expect(fake.calls('session/new')).toHaveLength(1)
  }, starting(3))

  it('says so when Antigravity connects to Superego but not to a server', async () => {
    await add('fx')
    writeFileSync(join(fake.dir, 'skip-mcp'), 'superego-fx')
    const t = await thread({ mcpServers: ['fx'] })
    const health = await d.watch<BridgeHealth | null>(BRIDGE_HEALTH, { scope: t.id })
    await d.send(t, 'Say hi')
    expect(await health.until((h) => h?.state === 'unhealthy', 'the server missed')).toMatchObject({ error: expect.stringContaining('superego-fx') })
    // Once it does, all's well again.
    rmSync(join(fake.dir, 'skip-mcp'))
    await d.dispatch('antigravity-agent.reconnect', { thread: t.id })
    await d.send(t, 'Say hi')
    expect(await health.until((h) => h?.state === 'healthy', 'both connected')).toMatchObject({ state: 'healthy' })
  }, starting(2))
})
