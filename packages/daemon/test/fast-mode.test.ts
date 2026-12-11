// Fast mode: shown, and asked for, only with a default model whose provider has one (OpenAI's priority tier); never for
// another provider's, nor another kind of agent's (Claude Agent's Opus), whose rows would otherwise speak for OpenAI.
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { SettingsRegistry } from '@superegotools/settings'
import { createAgentSettings, KEYS, type AgentSettings } from '../src/agent-settings.ts'
import { createAuthFlows } from '../src/auth-flows.ts'

let done: (() => Promise<void>) | undefined
afterEach(async () => { vi.unstubAllGlobals(); await done?.(); done = undefined })

async function signedIn(providers = ['openai', 'anthropic']) {
  const dir = await mkdtemp(join(tmpdir(), 'superego-fast-'))
  await writeFile(join(dir, 'auth.json'), JSON.stringify(Object.fromEntries(providers.map((id) => [id, { type: 'api_key', key: `sk-${id}-test` }]))))
  const settings = new SettingsRegistry()
  const agent: AgentSettings = await createAgentSettings(settings, dir, { name: 'superego', id: 'fasttest' } as never, createAuthFlows())
  const claude = { kind: 'claude-agent', title: 'Claude Agent', profile: 'claude', models: [{ value: 'claude-agent/opus', label: 'Opus', thinking: ['low', 'medium', 'high'] }] }
  agent.useKinds({ menus: () => [claude], known: (model) => model.startsWith('claude-agent/'), unavailable: async () => undefined })
  done = async () => { await agent.close(); await rm(dir, { recursive: true, force: true }) }
  const fast = async () => (await settings.snapshot()).sections.find((s) => s.id === 'model')!.settings.find((s) => s.key === KEYS.fast)!
  /** The body of the request a model's turn would send (answered with a refusal, so it goes no further). */
  const sent = async (provider: string) => {
    const bodies: Record<string, unknown>[] = []
    vi.stubGlobal('fetch', async (_url: unknown, init?: RequestInit) => {
      bodies.push(JSON.parse(String(init?.body)))
      return new Response('{"error":{"message":"no"}}', { status: 400, headers: { 'content-type': 'application/json' } })
    })
    const model = agent.models.getModels(provider)[0]!
    await agent.models.completeSimple(model, { messages: [{ role: 'user', content: 'hi', timestamp: Date.now() }] }, { maxRetries: 0 } as never)
    vi.unstubAllGlobals()
    expect(bodies).toHaveLength(1)
    return bodies[0]!
  }
  return { agent, settings, fast, sent }
}

it('shows Fast mode with an OpenAI model, and asks OpenAI for its priority tier', async () => {
  const { agent, settings, fast, sent } = await signedIn()
  const gpt = agent.offered('openai').find((m) => m.api === 'openai-responses')!
  await settings.set(KEYS.model, `openai/${gpt.id}`)
  expect(await fast()).toMatchObject({ description: 'Faster replies from OpenAI, at a higher price.' })
  expect((await fast()).hidden).toBeUndefined()

  expect(await sent('openai')).not.toHaveProperty('service_tier')
  await settings.set(KEYS.fast, true)
  expect(await sent('openai')).toMatchObject({ service_tier: 'priority' })
  // Another provider's requests never carry it.
  expect(await sent('anthropic')).not.toHaveProperty('service_tier')
})

it("hides Fast mode with an Anthropic model, and doesn't ask OpenAI for it then", async () => {
  const { agent, settings, fast, sent } = await signedIn()
  await settings.set(KEYS.fast, true)
  await settings.set(KEYS.model, `anthropic/${agent.offered('anthropic')[0]!.id}`)
  expect((await fast()).hidden).toBe(true)
  // A thread that picked an OpenAI model goes at its usual speed: the switch was for the default's provider.
  expect(await sent('openai')).not.toHaveProperty('service_tier')
  expect(await sent('anthropic')).not.toHaveProperty('service_tier')
})

it("hides Fast mode with Claude Agent's Opus, though Superego's own threads would fall back to OpenAI", async () => {
  // Only OpenAI signed in: Superego's own threads, given no model, run on OpenAI.
  const { agent, settings, fast, sent } = await signedIn(['openai'])
  await settings.set(KEYS.fast, true)
  await settings.set(KEYS.model, 'claude-agent/opus')
  expect(agent.resolve().model?.provider).toBe('openai')
  expect((await fast()).hidden).toBe(true)
  expect(await sent('openai')).not.toHaveProperty('service_tier')
})
