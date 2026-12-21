// Claude Opus 5.6 and Sonnet 5.6 (pi 1.11.0): offered with an Anthropic key, and a thread set on one runs on it.
// Nothing is asked of Anthropic: the key is a placeholder.
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { SettingsRegistry } from '@superegotools/settings'
import { createAgentSettings, KEYS } from '../src/agent-settings.ts'
import { createAuthFlows } from '../src/auth-flows.ts'

let done: (() => Promise<void>) | undefined
afterEach(async () => { await done?.(); done = undefined })

it.each(['claude-opus-5-6', 'claude-sonnet-5-6'])('offers and resolves anthropic/%s', async (id) => {
  const dir = await mkdtemp(join(tmpdir(), 'superego-anthropic-models-'))
  await writeFile(join(dir, 'auth.json'), JSON.stringify({ anthropic: { type: 'api_key', key: 'sk-ant-test' } }))
  const settings = new SettingsRegistry()
  const agent = await createAgentSettings(settings, dir, { name: 'superego', id: 'anthropicmodelstest' } as never, createAuthFlows())
  done = async () => { await agent.close(); await rm(dir, { recursive: true, force: true }) }

  expect(agent.models.getModel('anthropic', id)).toMatchObject({ id, provider: 'anthropic', api: 'anthropic-messages', reasoning: true })
  expect(agent.catalog().models.map((m) => m.value)).toContain(`anthropic/${id}`)
  await settings.set(KEYS.model, `anthropic/${id}`)
  expect(agent.resolve().model).toEqual({ provider: 'anthropic', modelId: id })
})
