// The default profile: what a thread that names none starts with. The explicit choice first (a profile, or none), then
// the project's default (picked for it on this machine, else its own profile named `default`), then the user's (the
// `profile.default` setting, else theirs named `default`), else none.
import { execFileSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { mkdtemp, readFile, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { DEFAULT_PROFILE_SETTING, defineApp, PROJECT_PROFILES, PROTOCOL_VERSION, type ProfileDefault, type RpcPeer, type ThreadInfo } from '@superego/protocol'
import { connectSocket, listen, openDaemon } from '../src/index.ts'
import { until } from './until.ts'

for (const key of ['ANTHROPIC_API_KEY', 'ANTHROPIC_OAUTH_TOKEN', 'OPENAI_API_KEY']) delete process.env[key]

const SUPEREGO = defineApp({ name: 'superego', id: 'superego' })
let dir: string
let home: string
let project: string

const open = async () => {
  process.env.SUPEREGO_MODEL = 'faux'
  const daemon = await openDaemon({ app: SUPEREGO, dataDir: home, defaultCwd: dir })
  const server = await listen(daemon, join(home, 'superego.sock'))
  const { peer, socket } = await connectSocket(join(home, 'superego.sock'))
  await peer.call('hello', { client: 'test', version: PROTOCOL_VERSION })
  return { peer, close: async () => { socket.destroy(); server.close(); await daemon.close() } }
}

const profile = (root: string, name: string) => {
  mkdirSync(join(root, name), { recursive: true })
  writeFileSync(join(root, name, 'profile.ts'), `import { defineProfile } from 'superego'\nexport default defineProfile({ description: '${name}' })\n`)
}
const mine = (name: string) => profile(join(home, 'profiles'), name)
const projects = (name: string) => profile(join(project, '.superego', 'profiles'), name)
const run = (peer: RpcPeer, id: string, params: Record<string, unknown>) => peer.call('action.run', { id, params })
/** What a thread started in `cwd` runs, by name ('none' for none), with `params`. */
const startsWith = async (peer: RpcPeer, cwd: string, params: Record<string, unknown> = {}) =>
  (await peer.call<ThreadInfo>('thread.start', { cwd, ...params })).profile?.name ?? 'none'

beforeEach(async () => {
  dir = await realpath(await mkdtemp(join(tmpdir(), 'sg-dp-')))
  home = join(dir, 'home')
  project = join(dir, 'acme')
  mkdirSync(join(project, 'src'), { recursive: true })
  execFileSync('git', ['init', '-q', project])
})
afterEach(async () => { await rm(dir, { recursive: true, force: true }) })

it('starts a thread on the explicit choice, then the project\'s default, then yours, then none', async () => {
  const { peer, close } = await open()
  const src = join(project, 'src')
  const said = (cwd: string) => run(peer, 'profile.default', { cwd }) as Promise<ProfileDefault>

  // Nothing anywhere: none.
  expect(await said(src)).toMatchObject({ root: project, from: 'none', fallback: { from: 'none' } })
  expect(await startsWith(peer, src)).toBe('none')

  // Yours named default, then the one you pick.
  mine('default'); mine('lead'); mine('scout')
  expect(await said(src)).toMatchObject({ profile: 'default', from: 'user' })
  expect(await startsWith(peer, src)).toBe('default')
  await peer.call('settings.set', { key: DEFAULT_PROFILE_SETTING, value: 'lead' })
  expect(await said(src)).toMatchObject({ profile: 'lead', from: 'user' })
  expect(await startsWith(peer, src)).toBe('lead')

  // The project's own default (once allowed) wins over yours.
  projects('default')
  await run(peer, 'profile.allow', { cwd: project, name: 'default' })
  expect(await said(src)).toMatchObject({ profile: 'default', from: 'project' })
  expect((await peer.call<ThreadInfo>('thread.start', { cwd: src })).profile).toMatchObject({ name: 'default', scope: 'project' })

  // One picked for the project here wins over that, from anywhere in it; kept by the project's folder.
  await run(peer, 'profile.setDefault', { project: src, profile: 'scout' })
  expect(await said(project)).toMatchObject({ root: project, profile: 'scout', from: 'project', picked: 'scout', fallback: { profile: 'default', from: 'project' } })
  expect(await startsWith(peer, src)).toBe('scout')
  expect(JSON.parse(await readFile(join(home, 'project-profiles.json'), 'utf8'))).toEqual({ [project]: 'scout' })
  // Another folder is another project: yours there.
  expect(await startsWith(peer, dir)).toBe('lead')

  // The explicit choice wins over every default: a profile, or none.
  expect(await startsWith(peer, src, { profile: 'lead' })).toBe('lead')
  expect(await startsWith(peer, src, { noProfile: true })).toBe('none')
  await expect(peer.call('thread.start', { cwd: src, profile: 'lead', noProfile: true })).rejects.toMatchObject({ kind: 'invalid' })

  // None picked for the project: none, whatever yours is.
  await run(peer, 'profile.setDefault', { project, noProfile: true })
  expect(await said(src)).toMatchObject({ from: 'project', picked: null })
  expect(await startsWith(peer, src)).toBe('none')

  // Unpicked: as it was without.
  await run(peer, 'profile.setDefault', { project })
  expect(await said(src)).toMatchObject({ profile: 'default', from: 'project' })
  expect((await said(src)).picked).toBeUndefined()
  await close()
})

it('refuses a default that names a profile not there, saying whose it is', async () => {
  mine('lead')
  const { peer, close } = await open()
  // Only yours can be your default.
  await expect(peer.call('settings.set', { key: DEFAULT_PROFILE_SETTING, value: 'nope' })).rejects.toMatchObject({ kind: 'invalid_setting' })
  await expect(run(peer, 'profile.setDefault', { project, profile: 'nope' })).rejects.toMatchObject({ kind: 'not_found' })

  await peer.call('settings.set', { key: DEFAULT_PROFILE_SETTING, value: 'lead' })
  await run(peer, 'profile.setDefault', { project, profile: 'lead' })
  await rm(join(home, 'profiles', 'lead'), { recursive: true })
  await expect(peer.call('thread.start', { cwd: project })).rejects.toMatchObject({ kind: 'not_found', message: "This project's default profile, lead, isn't here" })
  await run(peer, 'profile.setDefault', { project })
  await expect(peer.call('thread.start', { cwd: project })).rejects.toMatchObject({ kind: 'not_found', message: "Your default profile, lead, isn't here" })
  // Named, or none, it starts all the same.
  expect(await startsWith(peer, project, { noProfile: true })).toBe('none')
  await close()
})

it("tells windows each project's pick as it changes", async () => {
  mine('lead')
  const { peer, close } = await open()
  const watched = await peer.call<{ sub: string; value: unknown }>('value.watch', { key: PROJECT_PROFILES })
  let now = watched.value
  peer.on('value.changed', (p: { sub: string; value: unknown }) => { if (p.sub === watched.sub) now = p.value })
  await until(async () => JSON.stringify(now) === '{}')
  await run(peer, 'profile.setDefault', { project, profile: 'lead' })
  await until(async () => JSON.stringify(now) === JSON.stringify({ [project]: 'lead' }))
  await run(peer, 'profile.setDefault', { project, noProfile: true })
  await until(async () => JSON.stringify(now) === JSON.stringify({ [project]: null }))
  await close()
})

it('runs an existing thread on the default where it is, or none, when it changes profile', async () => {
  mine('lead'); mine('scout')
  const { peer, close } = await open()
  await peer.call('settings.set', { key: DEFAULT_PROFILE_SETTING, value: 'lead' })
  const thread = await peer.call<ThreadInfo>('thread.start', { cwd: project, profile: 'scout' })
  expect(await run(peer, 'thread.setProfile', { thread: thread.id })).toMatchObject({ name: 'lead' })
  expect(await run(peer, 'thread.setProfile', { thread: thread.id, noProfile: true })).toBeNull()
  await close()
})
