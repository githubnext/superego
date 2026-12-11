// One of the app's extensions failing to set up (its setup throwing, at once or later) isn't the daemon's end: it's
// logged, reported (`superego extensions`, its row in Settings → Extensions & MCP, its threads' agents), the rest work, and
// it's tried again from its row or as its switch is turned on.
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { defineApp, PROTOCOL_VERSION, type ExtensionsReport, type Hello, type SettingsSnapshot, type ThreadInfo } from '@superegotools/protocol'
import { connectSocket, defineDaemonExtension, listen, openDaemon, type DaemonExtension } from '../src/index.ts'
import { until } from './until.ts'

for (const key of ['ANTHROPIC_API_KEY', 'ANTHROPIC_OAUTH_TOKEN', 'OPENAI_API_KEY']) delete process.env[key]
const SUPEREGO = defineApp({ name: 'superego', id: 'superego' })
let dir: string
beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), 'superego-failed-setup-')) })
afterEach(async () => { await rm(dir, { recursive: true, force: true }); vi.restoreAllMocks() })

async function open(extensions: DaemonExtension[]) {
  process.env.SUPEREGO_MODEL = 'faux'
  const daemon = await openDaemon({ app: SUPEREGO, dataDir: dir, defaultCwd: dir, agentsDir: join(dir, 'agents'), extensions })
  const server = await listen(daemon, join(dir, 'superego.sock'))
  const { peer, socket } = await connectSocket(join(dir, 'superego.sock'))
  const hello = await peer.call<Hello>('hello', { client: 'test', version: PROTOCOL_VERSION })
  return { peer, hello, close: async () => { socket.destroy(); server.close(); await daemon.close() } }
}

type Row = { name: string; title?: string; failed?: string; required?: boolean }
const rowsOf = async (peer: Awaited<ReturnType<typeof open>>['peer']) => {
  const { value } = await peer.call<{ value: SettingsSnapshot }>('settings.watch', {})
  return value.sections.find((s) => s.id === 'extensions')!.data as Row[]
}

it('carries on without an extension whose setup throws, at once or later: the rest work, and what went wrong is said', async () => {
  const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
  let broken = true
  const sync = defineDaemonExtension({
    name: 'sync-fails', title: 'Fails at once',
    setup(superego) {
      if (broken) throw new Error("EPERM: operation not permitted, symlink 'C:\\skills' -> 'C:\\plugin\\skills'")
      superego.method('sync-fails.ok', () => true)
    },
  })
  const later = defineDaemonExtension({
    name: 'async-fails', title: 'Fails later', required: true,
    async setup(superego) {
      superego.method('async-fails.ok', () => true)
      await new Promise((resolve) => setTimeout(resolve, 5))
      if (broken) throw new Error('the plugin folder is read-only')
    },
  })
  const works = defineDaemonExtension({ name: 'works', setup(superego) { superego.method('works.ok', () => true) } })
  const { peer, hello, close } = await open([sync, later, works])

  // Up, and the one that set up works: the others aren't offered, nor what they registered before failing.
  expect(await peer.call('works.ok', {})).toBe(true)
  expect(hello.methods).not.toContain('async-fails.ok')
  expect(hello.extensions.map((e) => e.name)).toEqual(expect.arrayContaining(['works']))
  expect(hello.extensions.map((e) => e.name)).not.toContain('sync-fails')
  expect(hello.extensions.map((e) => e.name)).not.toContain('async-fails')
  const thread = await peer.call<ThreadInfo>('thread.start', {})
  expect(thread.id).toBeTruthy()

  // Logged, said by `superego extensions`, and on each one's row in Settings, a required one's too.
  expect(errors.mock.calls.some(([m]) => String(m).includes("Extension sync-fails didn't set up, so the daemon carries on without it: EPERM"))).toBe(true)
  const { extensions } = await peer.call<ExtensionsReport>('extension.inspect', {})
  expect(extensions.find((e) => e.name === 'sync-fails')).toMatchObject({ state: 'failed', error: expect.stringContaining('EPERM: operation not permitted') })
  expect(extensions.find((e) => e.name === 'async-fails')).toMatchObject({ state: 'failed', error: 'the plugin folder is read-only' })
  const rows = await rowsOf(peer)
  expect(rows.find((r) => r.name === 'sync-fails')).toMatchObject({ title: 'Fails at once', failed: expect.stringContaining('EPERM') })
  expect(rows.find((r) => r.name === 'async-fails')).toMatchObject({ required: true, failed: 'the plugin folder is read-only' })
  // Its threads' agents are told they don't have it, and why.
  const left = JSON.stringify(await peer.call<ExtensionsReport>('extension.inspect', { thread: thread.id }))
  expect(left).toContain('it failed to start on this machine (the plugin folder is read-only)')

  // A window declaring its UI half doesn't take its place: it's still listed as failed.
  await peer.call('extension.declare', { extensions: [{ name: 'sync-fails', title: 'Fails at once' }, { name: 'async-fails', required: true }] })
  expect((await rowsOf(peer)).find((r) => r.name === 'sync-fails')?.failed).toContain('EPERM')

  // Still broken, Try again says so, and it stays failed.
  await expect(peer.call('extensions.retry', { name: 'async-fails' })).rejects.toThrow("Fails later didn't start: the plugin folder is read-only")

  // Fixed: Try again sets it up, its row clean.
  broken = false
  await peer.call('extensions.retry', { name: 'async-fails' })
  expect(await peer.call('async-fails.ok', {})).toBe(true)
  await until(async () => (await rowsOf(peer)).every((r) => r.name !== 'async-fails'))
  // Switched off and on again, the other is tried again too.
  await peer.call('settings.set', { key: 'extensions.sync-fails', value: false })
  await peer.call('settings.set', { key: 'extensions.sync-fails', value: true })
  await until(async () => (await peer.call<Hello>('hello', { client: 'test', version: PROTOCOL_VERSION })).methods.includes('sync-fails.ok'))
  expect(await peer.call('sync-fails.ok', {})).toBe(true)
  expect((await rowsOf(peer)).find((r) => r.name === 'sync-fails')?.failed).toBeUndefined()
  const after = await peer.call<ExtensionsReport>('extension.inspect', {})
  expect(after.extensions.filter((e) => e.state === 'failed')).toEqual([])
  await expect(peer.call('extensions.retry', { name: 'sync-fails' })).rejects.toThrow('Extension sync-fails is set up already')
  await close()
})
