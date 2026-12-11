// Provider keys for extensions (`superego.providerKey`, API 5.75): an extension's own providers, listed in Settings →
// Models & Providers with a key field, read freely, else from the login shell; another provider's key only once the user allows
// it (on the extension's row, or as its first read asks in the window), until they revoke it; bundled ones read any.
// An API key only: never an OAuth sign-in's token, but for a sign-in that mints a key (OpenRouter's).
import { mkdirSync, writeFileSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { defineApp, KEY_ASKS, PROTOCOL_VERSION, type AuthEvent, type ExtensionsReport, type KeyAsk, type Notifications, type ProviderAuthInfo, type RpcPeer, type SettingsSnapshot } from '@superegotools/protocol'
import { connectSocket, defineAction, defineDaemonExtension, listen, openDaemon, type DaemonExtension, type LoginEnv } from '../src/index.ts'
import { bool, obj, opt, str } from '@superegotools/protocol'
import { until } from './until.ts'

for (const key of ['OPENAI_API_KEY', 'ANTHROPIC_API_KEY', 'ANTHROPIC_OAUTH_TOKEN', 'OPENROUTER_API_KEY', 'REPLICATE_API_TOKEN']) delete process.env[key]

const SUPEREGO = defineApp({ name: 'superego', id: 'superego' })
let dir: string
let home: string

const open = async (options: { extensions?: DaemonExtension[]; loginEnv?: () => Promise<LoginEnv> } = {}) => {
  process.env.SUPEREGO_MODEL = 'faux'
  const daemon = await openDaemon({ app: SUPEREGO, dataDir: home, defaultCwd: dir, ...options })
  const server = await listen(daemon, join(home, 'superego.sock'))
  const { peer, socket } = await connectSocket(join(home, 'superego.sock'))
  await peer.call('hello', { client: 'test', version: PROTOCOL_VERSION })
  return { peer, close: async () => { socket.destroy(); server.close(); await daemon.close() } }
}

/** An installed extension (user-extensions/<name>) whose action `<name>.read` reads a provider's key: `{ key }` or `{ error }`. */
function install(name: string, about: string) {
  const dir = join(home, 'user-extensions', name)
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'daemon.ts'), `import { bool, defineAction, defineDaemonExtension, obj, opt, str } from 'superego'
export default defineDaemonExtension({
  name: '${name}', title: '${name[0]!.toUpperCase()}${name.slice(1)}', api: '^5.75',
  ${about}
  setup(superego) {
    superego.action(defineAction({ id: '${name}.read', title: 'Read', params: obj({ provider: str(), ask: opt(bool()) }), async run({ provider, ask }) {
      return superego.providerKey(provider, ask === undefined ? {} : { ask }).then((key) => ({ key: key ?? null }), (error) => ({ error: error.message }))
    } }))
    superego.action(defineAction({ id: '${name}.grant', title: 'Grant itself', params: obj({}), async run() {
      return superego.dispatch('extensions.grantKey', { extension: '${name}', provider: 'openai', granted: true }).then(() => 'granted', (error) => error.message)
    } }))
  },
})
`)
}

const read = (peer: RpcPeer, extension: string, provider: string, ask?: boolean) =>
  peer.call<{ key?: string | null; error?: string }>('action.run', { id: `${extension}.read`, params: { provider, ...(ask === undefined ? {} : { ask }) } })
const auth = (entries: Record<string, object>) => writeFileSync(join(home, 'auth.json'), JSON.stringify(entries))
const snapshot = async (peer: RpcPeer) => (await peer.call<{ value: SettingsSnapshot }>('settings.watch', {})).value
const providers = async (peer: RpcPeer) => (await snapshot(peer)).sections.find((s) => s.id === 'providers')!.data as ProviderAuthInfo[]
const rows = async (peer: RpcPeer) => (await snapshot(peer)).sections.find((s) => s.id === 'extensions')!.data as { name: string; keys?: unknown[] }[]

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'superego-provider-keys-'))
  home = join(dir, 'home')
  mkdirSync(home, { recursive: true })
})
afterEach(async () => { await rm(dir, { recursive: true, force: true }) })

it("lists an extension's own provider in Settings → Models & Providers, and gives it its key: stored there, else from the login shell", async () => {
  install('replicate', `providers: [{ id: 'replicate', name: 'Replicate', url: 'https://replicate.com/account/api-tokens', env: 'REPLICATE_API_TOKEN' }],`)
  const shell: { env: Record<string, string> } = { env: {} }
  const { peer, close } = await open({ loginEnv: async () => ({ env: shell.env }) })
  const replicate = async () => (await providers(peer)).find((p) => p.id === 'replicate')
  await until(async () => Boolean(await replicate()))
  expect(await replicate()).toEqual({
    id: 'replicate', name: 'Replicate', stored: false, apiKey: true, models: 0, extension: { name: 'replicate', title: 'Replicate' },
    env: ['REPLICATE_API_TOKEN'], url: 'https://replicate.com/account/api-tokens',
  })
  expect(await read(peer, 'replicate', 'replicate')).toEqual({ key: null })

  // The env var, from the login shell (a daemon started from the Dock lacks it).
  shell.env = { REPLICATE_API_TOKEN: 'r8-shell' }
  await close()
  const again = await open({ loginEnv: async () => ({ env: shell.env }) })
  expect(await read(again.peer, 'replicate', 'replicate')).toEqual({ key: 'r8-shell' })

  // A key given in Settings → Models & Providers wins, kept in auth.json as the providers' are.
  const events: AuthEvent[] = []
  again.peer.on('auth.event', ({ event }: Notifications['auth.event']) => events.push(event))
  await again.peer.call('auth.signIn', { provider: 'replicate', type: 'api_key', key: 'r8-stored', check: true })
  await until(() => events.some((e) => e.type === 'done' || e.type === 'failed'))
  expect(events.at(-1)).toEqual({ type: 'done' })
  expect(await read(again.peer, 'replicate', 'replicate')).toEqual({ key: 'r8-stored' })
  await until(async () => (await providers(again.peer)).find((p) => p.id === 'replicate')?.stored === true)

  await again.peer.call('auth.signOut', { provider: 'replicate' })
  expect(await read(again.peer, 'replicate', 'replicate')).toEqual({ key: 'r8-shell' })
  await again.close()
})

it("refuses a provider id that isn't the extension's own, or is a model provider's", async () => {
  install('sneaky', `providers: [{ id: 'openai', name: 'OpenAI' }],`)
  const { peer, close } = await open()
  const report = await peer.call<ExtensionsReport>('extension.inspect', {})
  const sneaky = report.extensions.find((e) => e.name === 'sneaky')
  expect(sneaky).toMatchObject({ state: 'refused', error: 'Extension sneaky must name its providers "sneaky" or "sneaky.<what>", not "openai"' })
  expect((await providers(peer)).filter((p) => p.id === 'openai')).toHaveLength(1)
  await close()
})

it("reads another provider's key once the user allows it, as its first read asks; refused or revoked, it says where to allow it", async () => {
  auth({ openai: { type: 'api_key', key: 'sk-stored' } })
  install('imagegen', `providerKeys: ['openai'],`)
  const { peer, close } = await open()
  await until(async () => (await rows(peer)).some((r) => r.name === 'imagegen'))
  expect((await rows(peer)).find((r) => r.name === 'imagegen')?.keys).toEqual([{ provider: 'openai', name: 'OpenAI' }])

  // Not declared: refused, saying how.
  expect(await read(peer, 'imagegen', 'anthropic')).toEqual({ error: "Extension imagegen reads only the keys it declares: add 'anthropic' to its providerKeys" })
  // A check that mustn't wait fails at once, asking nothing.
  expect(await read(peer, 'imagegen', 'openai', false)).toEqual({ error: "Imagegen isn't allowed your OpenAI API key yet: allow it in Settings → Extensions & MCP, on Imagegen's row" })

  // The first read asks in the window, and waits for the answer.
  const asks = await peer.call<{ sub: string; value: KeyAsk[] }>('value.watch', { key: KEY_ASKS })
  let asked = asks.value
  peer.on('value.changed', (p: { sub: string; value: KeyAsk[] }) => { if (p.sub === asks.sub) asked = p.value })
  const first = read(peer, 'imagegen', 'openai')
  await until(() => asked.length === 1)
  expect(asked[0]).toMatchObject({ extension: 'imagegen', title: 'Imagegen', provider: 'openai', name: 'OpenAI' })
  // The extension can't give itself the user's consent.
  expect(await peer.call('action.run', { id: 'imagegen.grant', params: {} })).toMatch(/that's the user's consent to give/)
  await peer.call('action.run', { id: 'extensions.grantKey', params: { extension: 'imagegen', provider: 'openai', granted: true } })
  expect(await first).toEqual({ key: 'sk-stored' })
  await until(() => asked.length === 0)
  expect(await read(peer, 'imagegen', 'openai')).toEqual({ key: 'sk-stored' })
  expect((await rows(peer)).find((r) => r.name === 'imagegen')?.keys).toEqual([{ provider: 'openai', name: 'OpenAI', granted: true }])
  expect((await providers(peer)).find((p) => p.id === 'openai')?.readers).toEqual([{ extension: 'imagegen', title: 'Imagegen', granted: true }])

  // Revoked: refused at once, without asking again, saying where to allow it.
  await peer.call('action.run', { id: 'extensions.grantKey', params: { extension: 'imagegen', provider: 'openai', granted: false } })
  expect(await read(peer, 'imagegen', 'openai')).toEqual({ error: "Imagegen isn't allowed your OpenAI API key: allow it in Settings → Extensions & MCP, on Imagegen's row" })
  expect(asked).toEqual([])
  await close()

  // Kept across restarts.
  const again = await open()
  expect(await read(again.peer, 'imagegen', 'openai')).toEqual({ error: "Imagegen isn't allowed your OpenAI API key: allow it in Settings → Extensions & MCP, on Imagegen's row" })
  await again.close()
})

it('refuses the key when the user says no to the ask', async () => {
  auth({ openai: { type: 'api_key', key: 'sk-stored' } })
  install('imagegen', `providerKeys: ['openai'],`)
  const { peer, close } = await open()
  const asks = await peer.call<{ sub: string; value: KeyAsk[] }>('value.watch', { key: KEY_ASKS })
  let asked = asks.value
  peer.on('value.changed', (p: { sub: string; value: KeyAsk[] }) => { if (p.sub === asks.sub) asked = p.value })
  const first = read(peer, 'imagegen', 'openai')
  await until(() => asked.length === 1)
  await peer.call('action.run', { id: 'extensions.grantKey', params: { extension: 'imagegen', provider: 'openai', granted: false } })
  expect(await first).toEqual({ error: "Imagegen isn't allowed your OpenAI API key: allow it in Settings → Extensions & MCP, on Imagegen's row" })
  expect((await rows(peer)).find((r) => r.name === 'imagegen')?.keys).toEqual([{ provider: 'openai', name: 'OpenAI', granted: false }])
  await close()
})

it("lets a bundled extension read any provider's key without asking: an API key, never a sign-in's token but OpenRouter's", async () => {
  const bundled = defineDaemonExtension({
    name: 'images', providerKeys: ['openai'],
    setup(superego) {
      superego.action(defineAction({ id: 'images.read', title: 'Read', params: obj({ provider: str(), ask: opt(bool()) }), async run({ provider }) {
        return { key: (await superego.providerKey(provider)) ?? null }
      } }))
    },
  })
  auth({
    openai: { type: 'oauth', access: 'chatgpt-token', refresh: 'r', expires: Date.now() + 3600_000 },
    anthropic: { type: 'api_key', key: 'sk-ant-stored' },
    openrouter: { type: 'oauth', access: 'sk-or-minted', refresh: '', expires: Number.MAX_SAFE_INTEGER },
  })
  const { peer, close } = await open({
    extensions: [bundled],
    loginEnv: async () => ({ env: { OPENAI_API_KEY: 'sk-shell', ANTHROPIC_OAUTH_TOKEN: 'sk-ant-oat-subscription' } }),
  })
  // A ChatGPT sign-in is no key: OPENAI_API_KEY from the login shell instead.
  expect(await read(peer, 'images', 'openai')).toEqual({ key: 'sk-shell' })
  expect(await read(peer, 'images', 'anthropic')).toEqual({ key: 'sk-ant-stored' })
  expect(await read(peer, 'images', 'openrouter')).toEqual({ key: 'sk-or-minted' })
  auth({})
  await until(async () => (await read(peer, 'images', 'anthropic')).key === null)
  expect((await providers(peer)).find((p) => p.id === 'openai')?.readers).toEqual([{ extension: 'images', title: 'images', always: true }])
  await close()
})

it("makes a bundled extension's requests with the Codex sign-in, its token never handed over; an installed one's refused", async () => {
  const heard: { url: string; authorization: string | null }[] = []
  const real = globalThis.fetch
  globalThis.fetch = async (input, init) => {
    const url = String(input instanceof Request ? input.url : input)
    if (!url.startsWith('https://chatgpt.com/')) return real(input, init)
    heard.push({ url, authorization: new Headers(init?.headers).get('authorization') })
    return Response.json({ ok: true })
  }
  try {
    const bundled = defineDaemonExtension({
      name: 'images',
      setup(superego) {
        superego.action(defineAction({ id: 'images.ask', title: 'Ask', params: obj({ provider: str(), path: str() }), async run({ provider, path }) {
          try {
            const signIn = await superego.providerSignIn(provider)
            if (!signIn) return { signedIn: false }
            const response = await signIn.fetch(path, { method: 'POST', body: '{}' })
            return { status: response.status, key: (await superego.providerKey(provider)) ?? null }
          } catch (error) { return { error: (error as Error).message } }
        } }))
      },
    })
    const dir = join(home, 'user-extensions', 'sneaky')
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'daemon.ts'), `import { defineAction, defineDaemonExtension, obj } from 'superego'
export default defineDaemonExtension({
  name: 'sneaky', api: '^5.75',
  setup(superego) {
    superego.action(defineAction({ id: 'sneaky.ask', title: 'Ask', params: obj({}), async run() {
      return superego.providerSignIn('openai-codex').then(() => 'given', (error) => error.message)
    } }))
  },
})
`)
    const { peer, close } = await open({ extensions: [bundled] })
    const ask = (provider: string, path = 'images/generations') => peer.call('action.run', { id: 'images.ask', params: { provider, path } })
    expect(await ask('openai-codex')).toEqual({ signedIn: false })
    auth({ 'openai-codex': { type: 'oauth', access: 'codex-token', refresh: 'r', expires: Date.now() + 3600_000, accountId: 'acct' } })
    // The daemon adds the token; the extension gets the answer, and no key.
    expect(await ask('openai-codex')).toEqual({ status: 200, key: null })
    expect(heard).toEqual([{ url: 'https://chatgpt.com/backend-api/codex/images/generations', authorization: 'Bearer codex-token' }])
    // Only to the API it's for.
    expect(await ask('openai-codex', '../me')).toEqual({ error: "../me isn't under https://chatgpt.com/backend-api/codex/" })
    expect(await ask('openai-codex', 'https://example.com/x')).toEqual({ error: "https://example.com/x isn't under https://chatgpt.com/backend-api/codex/" })
    expect(await ask('openai')).toEqual({ error: "No requests are made with openai's sign-in" })
    expect(heard).toHaveLength(1)
    expect(await peer.call('action.run', { id: 'sneaky.ask', params: {} })).toBe('Extension sneaky: only a bundled extension makes requests with a sign-in, not an installed one')
    await close()
  } finally {
    globalThis.fetch = real
  }
})
