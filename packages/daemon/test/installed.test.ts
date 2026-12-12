// Installed extensions: a folder of ~/.superego/user-extensions or of a profile source's `extensions`, set up as a
// bundled one is, for every thread, whatever its profile; switched in Settings → Extensions & MCP, left out by `without`.
import { mkdirSync, writeFileSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { defineApp, INSTALLED_UIS, PROTOCOL_VERSION, type ExtensionsReport, type RpcPeer, type ThreadInfo } from '@superegotools/protocol'
import { connectSocket, listen, openDaemon } from '../src/index.ts'
import { until } from './until.ts'

const SUPEREGO = defineApp({ name: 'superego', id: 'superego' })
let dir: string
let home: string

const open = async () => {
  process.env.SUPEREGO_MODEL = 'faux'
  const daemon = await openDaemon({ app: SUPEREGO, dataDir: home, defaultCwd: dir })
  const server = await listen(daemon, join(home, 'superego.sock'))
  const { peer, socket } = await connectSocket(join(home, 'superego.sock'))
  await peer.call('hello', { client: 'test', version: PROTOCOL_VERSION })
  return { peer, close: async () => { socket.destroy(); server.close(); await daemon.close() } }
}

const write = (root: string, files: Record<string, string>) => {
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(join(root, path, '..'), { recursive: true })
    writeFileSync(join(root, path), content)
  }
}

/** A daemon half named `name` that gives every thread a tool, `<name>_ping`, answering `answer`. */
const half = (name: string, answer = 'pong') => `import { defineDaemonExtension, defineExtension, defineTool, obj } from 'superego'
export default defineDaemonExtension({
  name: '${name}', title: '${name}', description: 'Ping.',
  setup(superego) {
    superego.agent(defineExtension({ name: '${name}', tools: [defineTool({ name: '${name.replace(/-/g, '_')}_ping', description: 'Ping.', parameters: obj({}), async execute() { return { output: [{ type: 'text', text: '${answer}' }] } } })] }))
  },
})
`

/** The extensions a thread's agent has, once a turn configured it. */
async function agentOf(peer: RpcPeer, id: string) {
  const { value } = await peer.call<{ value: { docs: Record<string, unknown> } }>('thread.watch', { thread: id })
  return ((value.docs['pi.agent'] as { extensions?: string[] } | undefined)?.extensions) ?? []
}
const done = (peer: RpcPeer, id: string) => until(async () => (await peer.call<ThreadInfo[]>('thread.list', {})).find((s) => s.id === id)?.status.state === 'done')
/** A thread started and its turn done: its agent's extensions, and what it goes without. */
async function started(peer: RpcPeer, profile?: string) {
  const thread = await peer.call<ThreadInfo>('thread.start', { cwd: dir, prompt: 'hi', ...(profile ? { profile } : {}) })
  await done(peer, thread.id)
  const info = (await peer.call<ThreadInfo[]>('thread.list', {})).find((t) => t.id === thread.id)!
  return { agent: await agentOf(peer, thread.id), without: info.without ?? [] }
}

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'superego-installed-'))
  home = join(dir, 'home')
})
afterEach(async () => { await rm(dir, { recursive: true, force: true }) })

it("gives every thread an installed extension, whatever its profile, unless it's switched off or the profile goes without it", async () => {
  write(join(home, 'user-extensions', 'pinger'), { 'daemon.ts': half('pinger') })
  write(join(home, 'profiles', 'plain'), { 'profile.ts': `import { defineProfile } from 'superego'\nexport default defineProfile({ prompt: 'Plain.' })\n` })
  write(join(home, 'profiles', 'quiet'), { 'profile.ts': `import { defineProfile } from 'superego'\nexport default defineProfile({ without: ['pinger'] })\n` })
  const { peer, close } = await open()
  expect((await started(peer)).agent).toContain('pinger')
  expect((await started(peer, 'plain')).agent).toContain('pinger')
  const quiet = await started(peer, 'quiet')
  expect(quiet.agent).not.toContain('pinger')
  expect(quiet.without).toContain('pinger')
  const report = await peer.call<ExtensionsReport>('extension.inspect', {})
  expect(report.extensions.find((e) => e.name === 'pinger')).toMatchObject({ source: 'installed', state: 'set up', file: join(home, 'user-extensions', 'pinger', 'daemon.ts') })
  await peer.call('settings.set', { key: 'extensions.pinger', value: false })
  expect((await started(peer, 'plain')).without).toContain('pinger')
  await close()
})

it("finds them in a profile source's extensions too, the first of a name used; an agent part alone is one", async () => {
  const source = join(dir, 'mine')
  write(join(source, 'extensions', 'pinger'), { 'daemon.ts': half('pinger', 'from the source') })
  write(join(source, 'extensions', 'echo'), { 'daemon.ts': `import { defineExtension, section } from 'superego'\nexport default defineExtension({ name: 'echo', sections: [section('echo', () => 'Echo.')] })\n` })
  write(join(home, 'user-extensions', 'pinger'), { 'daemon.ts': half('pinger', 'mine') })
  write(home, { 'profile-sources.json': JSON.stringify({ sources: [source] }) })
  const { peer, close } = await open()
  const { agent } = await started(peer)
  expect(agent).toEqual(expect.arrayContaining(['pinger', 'echo']))
  const report = await peer.call<ExtensionsReport>('extension.inspect', {})
  expect(report.extensions.find((e) => e.name === 'pinger')?.file).toBe(join(home, 'user-extensions', 'pinger', 'daemon.ts'))
  await close()
})

it('sets up one installed while the daemon runs at the next turn', async () => {
  const { peer, close } = await open()
  expect((await started(peer)).agent).not.toContain('pinger')
  write(join(home, 'user-extensions', 'pinger'), { 'daemon.ts': half('pinger') })
  expect((await started(peer)).agent).toContain('pinger')
  await close()
})

it('loads one again as its files change, at the next turn; one that exports another name fails, saying why', async () => {
  const pinger = join(home, 'user-extensions', 'pinger')
  write(pinger, { 'daemon.ts': half('pinger') })
  write(join(home, 'user-extensions', 'wrong'), { 'daemon.ts': half('other') })
  const { peer, close } = await open()
  expect((await started(peer)).agent).toContain('pinger')
  const report = await peer.call<ExtensionsReport>('extension.inspect', {})
  expect(report.extensions.find((e) => e.name === 'wrong')).toMatchObject({ source: 'installed', state: 'failed', error: expect.stringMatching(/named after its folder, wrong/) })
  expect(report.extensions.find((e) => e.name === 'pinger')?.title).toBe('pinger')
  write(pinger, { 'daemon.ts': half('pinger').replace("title: 'pinger'", "title: 'Pinger'") })
  await started(peer)
  const after = await peer.call<ExtensionsReport>('extension.inspect', {})
  expect(after.extensions.find((e) => e.name === 'pinger')).toMatchObject({ state: 'set up', title: 'Pinger' })
  await close()
})

it("serves an installed extension's UI as the app's: listed for the windows, its modules from its folder", async () => {
  const notes = join(home, 'user-extensions', 'notes')
  write(notes, { 'ui.tsx': `import { defineUiExtension } from 'superego/ui'\nexport default defineUiExtension({ name: 'notes', setup() {} })\n` })
  const { peer, close } = await open()
  const globals = await peer.call<{ value: unknown }>('value.watch', { key: INSTALLED_UIS })
  const ref = { scope: 'user', name: 'notes', dir: notes, extension: true }
  expect(globals.value).toEqual([ref])
  const ui = await peer.call<{ entries: { dir: string; path: string }[] }>('profile.ui', ref)
  expect(ui.entries).toEqual([{ dir: notes, path: 'ui.tsx' }])
  const module = await peer.call<{ code: string }>('profile.module', { ...ref, path: 'ui.tsx' })
  expect(module.code).toContain("name: 'notes'")
  // Known by its name: a switch of its own, and what a thread can go without.
  const report = await peer.call<ExtensionsReport>('extension.inspect', {})
  expect(report.extensions.find((e) => e.name === 'notes')).toMatchObject({ source: 'installed', state: 'set up' })
  await close()
})

it("says what a window says is wrong with an extension's UI (a gone API called), while that window's connected", async () => {
  const asker = join(home, 'user-extensions', 'asker')
  write(asker, { 'ui.tsx': `import { defineUiExtension } from 'superego/ui'\nexport default defineUiExtension({ name: 'asker', setup(superego) { superego.asks(() => []) } })\n` })
  const { peer, close } = await open()
  const shop = join(home, 'profiles', 'shop')
  write(shop, { 'profile.ts': `import { defineProfile } from 'superego'\nexport default defineProfile({ prompt: 'Shop.' })\n` })
  await started(peer, 'shop')
  // The window's word, as it sets the UI up: by the extension's name, and a profile's own UI's by its folder.
  const window = await connectSocket(join(home, 'superego.sock'))
  await window.peer.call('hello', { client: 'window', version: PROTOCOL_VERSION })
  const word = 'Its UI didn’t start: superego.asks is gone in 5.83: use cards'
  const shopWord = 'orders didn’t start: superego.asks is gone in 5.83: use cards'
  await window.peer.call('extension.uiProblems', { extensions: { asker: [word], nobody: ['not here'] }, profiles: { [shop]: [shopWord], '/no/such/profile': ['x'] } })
  const report = await peer.call<ExtensionsReport>('extension.inspect', {})
  expect(report.extensions.find((e) => e.name === 'asker')).toMatchObject({ source: 'installed', state: 'set up', problems: [word] })
  expect(report.extensions.some((e) => e.name === 'nobody')).toBe(false)
  expect(report.profiles.find((p) => p.name === 'shop')).toMatchObject({ state: 'loaded', problems: [shopWord] })
  // Said again, it replaces what it said; gone with the window.
  await window.peer.call('extension.uiProblems', { extensions: { asker: [word, word.replace('Its UI didn’t start: ', '')] }, profiles: {} })
  expect((await peer.call<ExtensionsReport>('extension.inspect', {})).extensions.find((e) => e.name === 'asker')?.problems).toEqual([word, 'superego.asks is gone in 5.83: use cards'])
  window.socket.destroy()
  await until(async () => !(await peer.call<ExtensionsReport>('extension.inspect', {})).extensions.find((e) => e.name === 'asker')?.problems)
  await close()
})
