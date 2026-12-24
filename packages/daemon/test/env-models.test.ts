// The models a machine with keys by these names will have (env-models.ts), before there is one: as a fresh Superego there
// says them itself, from the names alone.
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { defineApp, PROTOCOL_VERSION, type ModelCatalog, type PlaceDescription } from '@superegotools/protocol'
import { modelsWith } from '../src/env-models.ts'
import { connectSocket, defineDaemonExtension, listen, openDaemon, type DaemonApi, type DaemonExtension } from '../src/index.ts'

let dir: string
const kept = { ...process.env }
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'superego-env-models-'))
  // This computer's keys are no matter here, nor its ~/.aws.
  for (const name of Object.keys(process.env)) if (/_API_KEY$|_TOKEN$|^AWS_|^AZURE_|^GOOGLE_|^CLOUDFLARE_/.test(name)) delete process.env[name]
  process.env.HOME = dir
})
afterEach(async () => {
  for (const name of Object.keys(process.env)) if (!(name in kept)) delete process.env[name]
  Object.assign(process.env, kept)
  await rm(dir, { recursive: true, force: true })
})

async function open(extensions: DaemonExtension[] = []) {
  const daemon = await openDaemon({ app: defineApp({ name: 'superego', id: 'envmodels' }), dataDir: dir, defaultCwd: dir, agentsDir: join(dir, 'agents'), extensions, secrets: 'file' })
  const server = await listen(daemon, join(dir, 'd.sock'))
  const { peer, socket } = await connectSocket(join(dir, 'd.sock'))
  await peer.call('hello', { client: 'test', version: PROTOCOL_VERSION })
  return { peer, close: async () => { socket.destroy(); server.close(); await daemon.close() } }
}

it('says what a fresh Superego with those keys says: its models, their thinking, favourites and default', async () => {
  for (const names of [['OPENROUTER_API_KEY'], ['OPENAI_API_KEY', 'ANTHROPIC_API_KEY', 'MISTRAL_API_KEY'], ['CLOUDFLARE_API_KEY'], ['CLOUDFLARE_API_KEY', 'CLOUDFLARE_ACCOUNT_ID']]) {
    for (const name of names) process.env[name] = 'x'
    const { peer, close } = await open()
    const there = await peer.call<ModelCatalog>('agent.models', {})
    await close()
    for (const name of names) delete process.env[name]
    const { agents: _, ...said } = there
    expect(await modelsWith(names), names.join()).toEqual(said.models.length ? said : undefined)
  }
}, 30_000)

it('goes by names alone, whatever this computer has, and says nothing when none is a provider\'s', async () => {
  const some = await modelsWith(['OPENROUTER_API_KEY', 'DATABASE_URL'])
  expect(some!.models.length).toBeGreaterThan(5)
  expect(new Set(some!.models.map((m) => m.group))).toEqual(new Set(['OpenRouter']))
  expect(some!.models.map((m) => m.value)).toContain(some!.default.model)
  process.env.OPENAI_API_KEY = 'here'
  expect(await modelsWith(['OPENROUTER_API_KEY'])).toEqual(some)
  expect(await modelsWith(['DATABASE_URL', 'GITHUB_TOKEN'])).toBeUndefined()
  // A Claude subscription's isn't a key Superego uses, there either.
  expect(await modelsWith(['ANTHROPIC_OAUTH_TOKEN'])).toBeUndefined()
})

it('fills in what a place says of the keys there, for the window as any catalogue', async () => {
  let describe: Parameters<DaemonApi['place']>[0]['describe'] = () => ({})
  const vms = defineDaemonExtension({ name: 'vms', version: '1.0.0', api: '^5.96', setup(superego) {
    superego.place({
      id: 'vms', label: 'New VM', kind: { icon: 'cloud', noun: 'VM' }, starting: '', failed: '', offer: () => true, describe: (at) => describe(at),
      prepare: async () => { throw new Error('no') }, discard: async () => {},
    })
  } })
  const { peer, close } = await open([vms])
  const said = () => peer.call<PlaceDescription>('place.describe', { cwd: dir, place: 'vms' })
  describe = () => ({ note: 'main', models: { env: ['OPENROUTER_API_KEY', 'MISTRAL_API_KEY'], about: 'Key from the superego environment' } })
  expect(await said()).toEqual({
    note: 'main',
    models: { from: 'keys', catalog: await modelsWith(['OPENROUTER_API_KEY', 'MISTRAL_API_KEY']), about: { OpenRouter: 'Key from the superego environment', Mistral: 'Key from the superego environment' } },
  })
  // None a provider's: known once it's up.
  describe = () => ({ note: 'main', models: { env: ['DATABASE_URL'] } })
  expect(await said()).toEqual({ note: 'main' })
  const whole = { catalog: { models: [], default: { thinking: null } }, from: 'machine' as const }
  describe = () => ({ models: whole })
  expect(await said()).toEqual({ models: whole })
  await close()
})
