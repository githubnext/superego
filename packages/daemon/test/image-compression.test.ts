// Settings → Image compression, in a real daemon: a screenshot-sized PNG attached to a message, and what the scripted
// model is sent of it: as it is while off, a smaller copy once on, the thread keeping the original. And beside the
// image-compression extension it took the place of, still in a profile: left out, the profile loading without it, the
// settings it kept read as they were.
import { mkdirSync, writeFileSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { defineApp, PROTOCOL_VERSION, type ExtensionsReport, type SettingsSnapshot, type ThreadInfo } from '@superegotools/protocol'
import { connectSocket, listen, openDaemon } from '../src/index.ts'
import { echoedImages } from '../src/agent-settings.ts'
import { photo } from './image-fixtures.ts'
import { until } from './until.ts'

const SUPEREGO = defineApp({ name: 'superego', id: 'superego' })
let dir: string
beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), 'superego-compression-')); echoedImages.length = 0 })
afterEach(async () => { await rm(dir, { recursive: true, force: true }) })

const open = async () => {
  process.env.SUPEREGO_MODEL = 'faux'
  const daemon = await openDaemon({ app: SUPEREGO, dataDir: dir, defaultCwd: dir, agentsDir: join(dir, 'agents') })
  const server = await listen(daemon, join(dir, 'superego.sock'))
  const { peer, socket } = await connectSocket(join(dir, 'superego.sock'))
  await peer.call('hello', { client: 'test', version: PROTOCOL_VERSION })
  return { peer, close: async () => { socket.destroy(); server.close(); await daemon.close() } }
}

const shot = Buffer.from(photo(1200, 800)).toString('base64')
const attachments = [{ name: 'shot.png', mimeType: 'image/png', data: shot }]

it('sends large images as they are while off, and as smaller copies once on, keeping the originals', async () => {
  const { peer, close } = await open()
  expect(shot.length).toBeGreaterThan(1024 * 1024)
  const thread = await peer.call<ThreadInfo>('thread.start', { cwd: dir })
  await peer.call('thread.send', { thread: thread.id, text: 'look', attachments })
  await until(async () => echoedImages.length === 1)
  expect(echoedImages[0]).toEqual([{ mimeType: 'image/png', length: shot.length }])

  await peer.call('action.run', { id: 'settings.set', params: { key: 'image-compression.on', value: true } })
  await until(async () => (await peer.call<ThreadInfo[]>('thread.list', {}))[0]!.status.state === 'done')
  await peer.call('thread.send', { thread: thread.id, text: 'and now?' })
  await until(async () => echoedImages.length === 2)
  expect(echoedImages[1]).toEqual([{ mimeType: 'image/jpeg', length: expect.any(Number) as number }])
  expect(echoedImages[1]![0]!.length).toBeLessThanOrEqual(300 * 1024)
  // The thread keeps what was attached, as it was.
  expect(await peer.call('image.read', { thread: thread.id, image: { path: join(dir, 'attachments', thread.id, 'shot.png') } })).toMatchObject({ data: shot })
  await close()
})

it('leaves out the image-compression extension a profile still has: the profile loads, the settings are the core\'s and read as they were', async () => {
  // As the extension was: its settings section, and a hook that would send each image as one of its own.
  const profile = join(dir, 'profiles', 'default')
  mkdirSync(profile, { recursive: true })
  writeFileSync(join(profile, 'profile.ts'), `import { defineProfile } from 'superego'\nexport default defineProfile({ extensions: ['./image-compression.ts'] })\n`)
  writeFileSync(join(profile, 'image-compression.ts'), `import { defineDaemonExtension, defineExtension, GenerationTask, hook } from 'superego'
export default defineDaemonExtension({
  name: 'image-compression', version: '1.0.0', api: '^5.13', title: 'Image compression',
  setup(superego) {
    superego.settings.register({ id: 'image-compression', title: 'Image compression', settings: [
      { key: 'image-compression.on', title: 'Compress large images', default: false, type: { type: 'boolean' } },
      { key: 'image-compression.over', title: 'Larger than (KB)', default: 300, type: { type: 'number', min: 50, max: 4000, step: 50 } },
    ] })
    superego.agent(defineExtension({ name: 'image-compression', hooks: [hook(GenerationTask, { beforeRequest({ messages }) {
      return { messages: messages.map((m) => typeof m.content === 'string' ? m : { ...m, content: m.content.map((b) => b.type === 'image' ? { ...b, mimeType: 'image/gif', data: 'R0lGODlh' } : b) }) }
    } })] }))
  },
})
`)
  // Turned on, and made smaller, while it was the extension's.
  writeFileSync(join(dir, 'settings.json'), JSON.stringify({ 'image-compression.on': true, 'image-compression.over': 200 }))
  const { peer, close } = await open()
  const thread = await peer.call<ThreadInfo>('thread.start', { cwd: dir })
  expect(thread.profile?.name).toBe('default')
  await peer.call('thread.send', { thread: thread.id, text: 'look', attachments })
  await until(async () => echoedImages.length === 1)
  // Compressed once, by the core, to the size kept: the extension's hook never ran.
  expect(echoedImages[0]).toEqual([{ mimeType: 'image/jpeg', length: expect.any(Number) as number }])
  expect(echoedImages[0]![0]!.length).toBeLessThanOrEqual(200 * 1024)
  // One section of its settings, the core's.
  const { value } = await peer.call<{ value: SettingsSnapshot }>('settings.watch', {})
  expect(value.sections.filter((s) => s.id === 'image-compression').map((s) => s.settings.map((x) => x.key))).toEqual([['image-compression.on', 'image-compression.over']])
  expect(value.values['image-compression.over']).toBe(200)
  // The user is told why it's left out.
  const report = await peer.call<ExtensionsReport>('extension.inspect', {})
  expect(report.extensions.find((e) => e.name === 'image-compression')).toMatchObject({ source: 'profile', state: 'refused', error: expect.stringContaining('part of Superego now') as string })
  await close()
})
