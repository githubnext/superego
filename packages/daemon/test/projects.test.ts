// Projects (projects.ts): made explicitly, or a repository with a committed .superego/project.json; the user's own
// record over that file; a thread's project by its root; the actions, the live value, and the daemon SDK.
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { mkdtemp, readFile, realpath, rm } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { defineApp, MACHINE_PROJECTS_DIR, NOTE_ENTRY, normalizeRemote, obj, projectIconKind, PROJECT_SETTINGS, PROJECTS, PROTOCOL_VERSION, str, type ExtensionsReport, type Project, type ProjectClone, type ProjectSettingInfo, type RpcPeer, type SettingsSnapshot, type ThreadInfo } from '@superegotools/protocol'
import { connectSocket, defineDaemonExtension, listen, openDaemon, type DaemonApi, type DaemonExtension } from '../src/index.ts'
import { cloneFolderName, inferProjectsDir } from '../src/project-clone.ts'
import { until } from './until.ts'

for (const key of ['ANTHROPIC_API_KEY', 'ANTHROPIC_OAUTH_TOKEN', 'OPENAI_API_KEY']) delete process.env[key]

const SUPEREGO = defineApp({ name: 'superego', id: 'superego' })
let dir: string
let home: string
let repo: string

const open = async (extensions: DaemonExtension[] = []) => {
  process.env.SUPEREGO_MODEL = 'faux'
  const daemon = await openDaemon({ app: SUPEREGO, dataDir: home, defaultCwd: dir, extensions })
  const server = await listen(daemon, join(home, 'superego.sock'))
  const { peer, socket } = await connectSocket(join(home, 'superego.sock'))
  await peer.call('hello', { client: 'test', version: PROTOCOL_VERSION })
  return { peer, close: async () => { socket.destroy(); server.close(); await daemon.close() } }
}
const run = <T = unknown>(peer: RpcPeer, id: string, params: Record<string, unknown> = {}) => peer.call<T>('action.run', { id, params })
const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-C', cwd, ...args], { stdio: 'pipe' })
const repoFile = (root: string, file: Record<string, unknown>) => {
  mkdirSync(join(root, '.superego'), { recursive: true })
  writeFileSync(join(root, '.superego', 'project.json'), JSON.stringify(file))
}
/** A profile of the user's own, named `name`. */
const mine = (name: string) => {
  mkdirSync(join(home, 'profiles', name), { recursive: true })
  writeFileSync(join(home, 'profiles', name, 'profile.ts'), "import { defineProfile } from 'superego'\nexport default defineProfile({})\n")
}
/** The notes in a thread (what the core and extensions told the user there), by their text. */
const notes = async (peer: RpcPeer, thread: string) =>
  (await peer.call<{ value: { entries: { kind: string; data?: { text?: string } }[] } }>('thread.watch', { thread })).value.entries.filter((e) => e.kind === NOTE_ENTRY).map((e) => e.data?.text)
const projectOf = async (peer: RpcPeer, cwd: string) => (await peer.call<ThreadInfo>('thread.start', { cwd })).project

beforeEach(async () => {
  dir = await realpath(await mkdtemp(join(tmpdir(), 'sg-pr-')))
  home = join(dir, 'home')
  repo = join(dir, 'acme')
  mkdirSync(join(repo, 'src'), { recursive: true })
  execFileSync('git', ['init', '-q', repo])
})
afterEach(async () => { await rm(dir, { recursive: true, force: true }) })

it('makes a project of a folder, keeps it, and gives its threads its id, name and icon', async () => {
  git(repo, 'remote', 'add', 'origin', 'git@github.com:acme/acme.git')
  const plain = join(dir, 'notes')
  mkdirSync(plain)
  let { peer, close } = await open()

  // Outside any project: as before, by folder.
  expect(await projectOf(peer, join(repo, 'src'))).toEqual({ root: repo, name: 'acme' })
  expect(await run(peer, 'project.list')).toEqual([])

  // Made from a folder in the repository: its main checkout, its remote.
  const made = await run<Project>(peer, 'project.create', { path: join(repo, 'src'), name: 'Acme', icon: '🚀' })
  expect(made).toMatchObject({ name: 'Acme', icon: '🚀', remote: 'github.com/acme/acme', paths: [repo], settings: {} })
  expect(made.repo).toBeUndefined()
  await expect(run(peer, 'project.create', { path: repo })).rejects.toMatchObject({ kind: 'exists' })
  expect(await projectOf(peer, join(repo, 'src'))).toEqual({ root: repo, name: 'Acme', id: made.id, icon: '🚀' })
  expect(await run(peer, 'project.get', { path: join(repo, 'src') })).toMatchObject({ id: made.id })
  expect(await run(peer, 'project.get', { path: plain })).toBeNull()

  // A worktree's thread is the main checkout's, so the project's.
  git(repo, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'first')
  git(repo, 'worktree', 'add', '-q', join(dir, 'acme-wt'))
  expect((await projectOf(peer, join(dir, 'acme-wt'))).id).toBe(made.id)

  // Renamed, an icon by name, a path more, and back.
  await run(peer, 'project.update', { id: made.id, name: 'Acme Inc', icon: 'rocket-launch', settings: { anything: 1 } })
  const thread = await peer.call<ThreadInfo>('thread.start', { cwd: repo })
  expect(thread.project).toEqual({ root: repo, name: 'Acme Inc', id: made.id, icon: 'rocket-launch' })
  expect((await run<Project>(peer, 'project.addPath', { id: made.id, path: plain })).paths).toEqual([repo, plain])
  expect((await projectOf(peer, plain)).id).toBe(made.id)
  expect((await run<Project>(peer, 'project.removePath', { id: made.id, path: plain })).paths).toEqual([repo])
  await expect(run(peer, 'project.removePath', { id: made.id, path: repo })).rejects.toMatchObject({ kind: 'invalid' })

  // Kept across a restart, in projects.json.
  await close()
  ;({ peer, close } = await open())
  const kept = JSON.parse(await readFile(join(home, 'projects.json'), 'utf8')) as { projects: { id: string; name: string }[] }
  expect(kept.projects).toMatchObject([{ id: made.id, name: 'Acme Inc', paths: [repo], settings: { anything: 1 } }])
  expect((await peer.call<ThreadInfo[]>('thread.list', {})).find((t) => t.id === thread.id)?.project).toMatchObject({ id: made.id, name: 'Acme Inc' })

  // Removed: its threads stay, outside any project.
  await run(peer, 'project.remove', { id: made.id })
  expect(await run(peer, 'project.list')).toEqual([])
  expect((await peer.call<ThreadInfo[]>('thread.list', {})).find((t) => t.id === thread.id)?.project).toEqual({ root: repo, name: 'acme' })
  await expect(run(peer, 'project.get', { id: made.id })).rejects.toMatchObject({ kind: 'not_found' })
  await close()
})

it("takes a repository with a committed project file for a project, the user's own record over the file", async () => {
  repoFile(repo, { id: 'acme-team', name: 'Acme', icon: 'icon.svg', settings: { lead: true, profile: 'lead' } })
  writeFileSync(join(repo, '.superego', 'icon.svg'), '<svg/>')
  // The profiles its settings name, the project's default (yours: no project profile to allow).
  mine('lead'); mine('other')
  const { peer, close } = await open()

  // Seen where a thread starts: its id is the file's, its name and icon (by its full path) the file's.
  const project = await projectOf(peer, join(repo, 'src'))
  expect(project).toEqual({ root: repo, name: 'Acme', id: 'acme-team', icon: join(repo, '.superego', 'icon.svg') })
  const [listed] = await run<Project[]>(peer, 'project.list')
  expect(listed).toMatchObject({ id: 'acme-team', name: 'Acme', paths: [repo], repo, settings: { lead: true, profile: 'lead' } })

  // The user's rename, icon and settings win; the file is left as it is.
  await run(peer, 'project.update', { id: 'acme-team', name: 'Mine', icon: '🦊', settings: { lead: false } })
  repoFile(repo, { id: 'acme-team', name: 'Acme 2', icon: 'icon.svg', settings: { lead: true, profile: 'other' } })
  expect(await run(peer, 'project.get', { id: 'acme-team' })).toMatchObject({ name: 'Mine', icon: '🦊', settings: { lead: false, profile: 'other' } })
  expect(JSON.parse(await readFile(join(repo, '.superego', 'project.json'), 'utf8')).name).toBe('Acme 2')
  // An icon of the user's unset: the file's again.
  expect(await run(peer, 'project.update', { id: 'acme-team', icon: null })).toMatchObject({ icon: join(repo, '.superego', 'icon.svg') })

  // Removed: not taken for one again where its file is, until added back.
  await run(peer, 'project.remove', { id: 'acme-team' })
  expect((await projectOf(peer, repo)).id).toBeUndefined()
  expect(await run(peer, 'project.list')).toEqual([])
  expect(await run(peer, 'project.create', { path: repo })).toMatchObject({ id: 'acme-team', name: 'Acme 2', repo })

  // A second checkout of it joins the project by its id.
  const other = join(dir, 'acme-2')
  mkdirSync(other)
  execFileSync('git', ['init', '-q', other])
  repoFile(other, { id: 'acme-team' })
  expect((await projectOf(peer, other)).id).toBe('acme-team')
  expect((await run<Project>(peer, 'project.get', { id: 'acme-team' })).paths).toEqual([repo, other])
  await close()
})

it('refuses a project file that is wrong, saying why', async () => {
  repoFile(repo, { id: '!', name: 'Bad' })
  mine('lead')
  const { peer, close } = await open()
  await peer.call('settings.set', { key: 'profile.default', value: 'lead' })
  // A thread there starts all the same, on your default, outside any project, and says why in it.
  const thread = await peer.call<ThreadInfo>('thread.start', { cwd: repo })
  expect(thread.project.id).toBeUndefined()
  expect(thread.profile?.name).toBe('lead')
  expect(await notes(peer, thread.id)).toEqual([expect.stringContaining('its id must be')])
  await expect(run(peer, 'project.get', { path: repo })).rejects.toMatchObject({ kind: 'invalid', message: expect.stringContaining('its id must be') })
  await expect(run(peer, 'project.create', { path: repo })).rejects.toMatchObject({ kind: 'invalid' })
  await close()
})

it("keeps an image icon in the project's own folder", async () => {
  const image = join(dir, 'logo.png')
  writeFileSync(image, 'png')
  const { peer, close } = await open()
  const made = await run<Project>(peer, 'project.create', { path: repo, icon: image })
  expect(made.icon).toBe(join(home, 'projects', made.id, 'icon.png'))
  expect(await readFile(made.icon!, 'utf8')).toBe('png')
  await expect(run(peer, 'project.update', { id: made.id, icon: 'logo.png' })).rejects.toMatchObject({ kind: 'invalid' })
  await run(peer, 'project.remove', { id: made.id })
  expect(existsSync(join(home, 'projects', made.id))).toBe(false)
  await close()
})

it('takes an icon image sent whole, and gives a window the image it can draw', async () => {
  const { peer, close } = await open()
  const data = Buffer.from('<svg/>').toString('base64')
  await expect(run(peer, 'project.create', { path: repo, icon: '🚀', image: { name: 'logo.svg', data } })).rejects.toMatchObject({ kind: 'invalid' })
  await expect(run(peer, 'project.create', { path: repo, image: { name: 'logo.txt', data } })).rejects.toThrow(/An icon image is \.png/)
  const made = await run<Project>(peer, 'project.create', { path: repo, image: { name: 'Logo.SVG', data } })
  expect(made.icon).toBe(join(home, 'projects', made.id, 'icon.svg'))
  expect(await run(peer, 'project.icon', { id: made.id })).toEqual({ type: 'image/svg+xml', data })
  // Another image replaces it; an emoji has none to give.
  const png = Buffer.from('png').toString('base64')
  expect((await run<Project>(peer, 'project.update', { id: made.id, image: { name: 'a.png', data: png } })).icon).toBe(join(home, 'projects', made.id, 'icon.png'))
  expect(existsSync(join(home, 'projects', made.id, 'icon.svg'))).toBe(false)
  expect(await run(peer, 'project.icon', { id: made.id })).toEqual({ type: 'image/png', data: png })
  await expect(run(peer, 'project.update', { id: made.id, image: { name: 'big.png', data: Buffer.alloc(1024 * 1024 + 1).toString('base64') } })).rejects.toThrow(/up to 1 MB/)
  await run(peer, 'project.update', { id: made.id, icon: '🦊' })
  await expect(run(peer, 'project.icon', { id: made.id })).rejects.toMatchObject({ kind: 'not_found' })
  await close()
})

it("gives a project file's icon image only from its .superego folder", async () => {
  repoFile(repo, { id: 'acme-team', icon: 'icon.png' })
  writeFileSync(join(repo, '.superego', 'icon.png'), 'png')
  const { peer, close } = await open()
  await run(peer, 'project.create', { path: repo })
  expect(await run(peer, 'project.icon', { id: 'acme-team' })).toEqual({ type: 'image/png', data: Buffer.from('png').toString('base64') })
  writeFileSync(join(repo, 'secret.png'), 'secret')
  repoFile(repo, { id: 'acme-team', icon: '../secret.png' })
  await run(peer, 'project.list')
  await expect(run(peer, 'project.icon', { id: 'acme-team' })).rejects.toThrow(/outside \.superego/)
  await close()
})

it('tells windows the projects as they change', async () => {
  const { peer, close } = await open()
  const watched = await peer.call<{ sub: string; value: unknown }>('value.watch', { key: PROJECTS })
  let now = watched.value as Project[]
  peer.on('value.changed', (p: { sub: string; value: unknown }) => { if (p.sub === watched.sub) now = p.value as Project[] })
  expect(now).toEqual([])
  const made = await run<Project>(peer, 'project.create', { path: repo })
  await until(async () => now.length === 1 && now[0]!.name === 'acme')
  await run(peer, 'project.update', { id: made.id, name: 'Renamed' })
  await until(async () => now[0]?.name === 'Renamed')
  await close()
})

it("gives extensions the projects, new ones as they're made, and settings of their own", async () => {
  let api: DaemonApi | undefined
  const created: string[] = []
  const lead = defineDaemonExtension({
    name: 'lead', version: '1.0.0', api: '^5.41',
    setup(superego) {
      api = superego
      superego.projectSetting({ key: 'lead', title: 'Lead thread', schema: obj({ profile: str() }) })
      superego.projects.onCreated((project) => { created.push(project.id) })
      superego.thread({ starting: (draft) => { if (draft.project) created.push(`started in ${draft.project.name}`) } })
    },
  })
  const { peer, close } = await open([lead])
  const settings = await peer.call<{ value: ProjectSettingInfo[] }>('value.watch', { key: PROJECT_SETTINGS })
  // The core's own first: the profile a project's conversation starts with, no extension's to declare.
  expect(settings.value).toMatchObject([{ key: 'conversationProfile', title: 'Conversation profile', extension: 'core' }, { key: 'lead', title: 'Lead thread', extension: 'lead' }])
  expect(() => api!.projectSetting({ key: 'profile', title: 'x', schema: str() })).toThrow(/core's own/)
  expect(() => api!.projectSetting({ key: 'conversationProfile', title: 'x', schema: str() })).toThrow(/core's own/)

  const made = await run<Project>(peer, 'project.create', { path: repo, name: 'Acme' })
  expect(created).toEqual([made.id])
  expect(api!.projects.list().map((p) => p.id)).toEqual([made.id])
  expect((await api!.projects.of(join(repo, 'src')))?.id).toBe(made.id)

  // Its setting checked against its schema; others' taken as they are.
  await expect(run(peer, 'project.update', { id: made.id, settings: { lead: { profile: 3 } } })).rejects.toMatchObject({ kind: 'invalid_params' })
  expect((await api!.projects.update(made.id, { settings: { lead: { profile: 'lead' }, other: 'x' } })).settings).toEqual({ lead: { profile: 'lead' }, other: 'x' })
  expect(api!.projects.get(made.id).settings).toEqual({ lead: { profile: 'lead' }, other: 'x' })
  await peer.call('thread.start', { cwd: repo })
  expect(created).toContain('started in Acme')
  await close()
})

it('lets an extension declare a project setting again and withdraw it: an old withdraw leaves the new one, all go at teardown', async () => {
  let api: DaemonApi | undefined
  const lead = defineDaemonExtension({ name: 'lead', version: '1.0.0', api: '^5.66', setup(superego) { api = superego } })
  const { peer, close } = await open([lead])
  const watched = await peer.call<{ sub: string; value: ProjectSettingInfo[] }>('value.watch', { key: PROJECT_SETTINGS })
  const theirs = (settings: ProjectSettingInfo[]) => settings.filter((s) => s.extension !== 'core')
  let now = theirs(watched.value)
  peer.on('value.changed', (p: { sub: string; value: unknown }) => { if (p.sub === watched.sub) now = theirs(p.value as ProjectSettingInfo[]) })
  const first = api!.projectSetting({ key: 'on', title: 'Runs on', schema: str() })
  const second = api!.projectSetting({ key: 'on', title: 'Runs on, again', schema: str() })
  await until(async () => now.some((s) => s.title === 'Runs on, again'))
  // The first declaration's withdraw, called late, leaves the one that replaced it.
  first()
  await new Promise((r) => setTimeout(r, 50))
  expect(now.map((s) => s.title)).toEqual(['Runs on, again'])
  second()
  await until(async () => now.length === 0)
  // Declared after being withdrawn, and still there until the extension goes.
  api!.projectSetting({ key: 'on', title: 'Runs on, once more', schema: str() })
  await until(async () => now.some((s) => s.title === 'Runs on, once more'))
  const report = await peer.call<ExtensionsReport>('extension.inspect', {})
  expect(report.extensions.find((e) => e.name === 'lead')?.registered['project settings']).toEqual(['on'])
  await close()
})

it("offers a profile project setting as a profile's name, and retires a setting of an extension's own once it's moved there", async () => {
  mkdirSync(home, { recursive: true })
  writeFileSync(join(home, 'settings.json'), JSON.stringify({ 'lanes.profile': 'plain', 'lanes.cap': 3 }))
  let api: DaemonApi | undefined
  const lanes = defineDaemonExtension({
    name: 'lanes', version: '1.0.0', api: '^5.81',
    settings: [{ id: 'lanes', title: 'Lanes', settings: [{ key: 'lanes.cap', title: 'At once', type: { type: 'number' }, default: 4 }] }],
    setup(superego) {
      api = superego
      superego.projectSetting({ key: 'lanesProfile', title: 'Lanes run as', profile: { nullLabel: "The folder's default" } })
    },
  })
  const { peer, close } = await open([lanes])
  const settings = await peer.call<{ value: ProjectSettingInfo[] }>('value.watch', { key: PROJECT_SETTINGS })
  expect(settings.value.find((s) => s.key === 'lanesProfile')).toEqual({
    key: 'lanesProfile', title: 'Lanes run as', extension: 'lanes', profile: { nullLabel: "The folder's default" }, schema: { type: 'string', minLength: 1 },
  })
  const made = await run<Project>(peer, 'project.create', { path: repo, name: 'Acme' })
  await expect(run(peer, 'project.update', { id: made.id, settings: { lanesProfile: 3 } })).rejects.toMatchObject({ kind: 'invalid_params' })
  // Any name: profiles differ from machine to machine.
  expect((await run<Project>(peer, 'project.update', { id: made.id, settings: { lanesProfile: 'plain' } })).settings).toEqual({ lanesProfile: 'plain' })

  // Its own only, and only one no section declares.
  await expect(api!.settings.retire('other.profile')).rejects.toThrow(/must name its settings/)
  await expect(api!.settings.retire('lanes.cap')).rejects.toThrow(/is declared/)
  expect(await api!.settings.retire('lanes.profile')).toBe('plain')
  expect(await api!.settings.retire('lanes.profile')).toBeUndefined()
  expect(JSON.parse(readFileSync(join(home, 'settings.json'), 'utf8'))).toEqual({ 'lanes.cap': 3 })
  await close()
})

it("keeps each machine's own settings apart from the shared ones, and says what a folder would be", async () => {
  git(repo, 'remote', 'add', 'origin', 'git@github.com:acme/acme.git')
  let api: DaemonApi | undefined
  const lead = defineDaemonExtension({
    name: 'lead', version: '1.0.0', api: '^5.54',
    setup(superego) {
      api = superego
      superego.projectSetting({ key: 'runsOn', title: 'Lead thread', schema: str(), machine: true })
    },
  })
  const { peer, close } = await open([lead])
  const me = api!.machine.id
  expect(me).toBe((await readFile(join(home, 'machine-id'), 'utf8')).trim())
  const settings = await peer.call<{ value: ProjectSettingInfo[] }>('value.watch', { key: PROJECT_SETTINGS })
  expect(settings.value.filter((s) => s.extension !== 'core')).toMatchObject([{ key: 'runsOn', machine: true }])

  // A folder before it's a project: its root and remote; after, the project it's in.
  expect(await run(peer, 'project.folder', { path: join(repo, 'src') })).toEqual({ root: repo, remote: 'github.com/acme/acme', originUrl: 'git@github.com:acme/acme.git' })
  const made = await run<Project>(peer, 'project.create', { path: repo, name: 'Acme', apart: ['elsewhere'] })
  expect(await run(peer, 'project.folder', { path: repo })).toEqual({ root: repo, remote: 'github.com/acme/acme', originUrl: 'git@github.com:acme/acme.git', project: made.id })
  // Made apart from another project of the repository: never joined to it by its remote.
  expect((await run<{ id: string; apart?: string[] }[]>(peer, 'project.records')).find((r) => r.id === made.id)?.apart).toEqual(['elsewhere'])

  // This machine's own, without touching what's shared (nor when it changed).
  const shared = made.updatedAt
  const set = await run<Project>(peer, 'project.update', { id: made.id, here: { runsOn: 't1' } })
  expect(set).toMatchObject({ settings: {}, machineSettings: { [me]: { runsOn: 't1' } }, updatedAt: shared })
  expect(api!.projects.get(made.id).machineSettings).toEqual({ [me]: { runsOn: 't1' } })
  const [record] = await run<{ machineSettings: Record<string, { settings: unknown; updatedAt: number }> }[]>(peer, 'project.records')
  expect(record!.machineSettings[me]).toMatchObject({ settings: { runsOn: 't1' } })
  // Each machine's own is set as its own, a shared one as shared.
  await expect(run(peer, 'project.update', { id: made.id, settings: { runsOn: 't2' } })).rejects.toMatchObject({ kind: 'invalid' })
  await expect(run(peer, 'project.update', { id: made.id, here: { profile: 'x' } })).rejects.toMatchObject({ kind: 'invalid' })
  // Unset.
  expect((await api!.projects.update(made.id, { here: { runsOn: null } })).machineSettings).toEqual({ [me]: {} })
  await close()
})

it("reports a failing onCreated as that extension's problem, and makes the project all the same", async () => {
  const sloppy = defineDaemonExtension({
    name: 'sloppy', version: '1.0.0', api: '^5.41',
    setup(superego) {
      superego.projects.onCreated(() => { throw new Error('no lead today') })
      superego.projects.onCreated(async () => { throw new Error('nor later') })
    },
  })
  const { peer, close } = await open([sloppy])
  const made = await run<Project>(peer, 'project.create', { path: repo, name: 'Acme' })
  expect(made.name).toBe('Acme')
  const report = async () => (await peer.call<ExtensionsReport>('extension.inspect', {})).extensions.find((e) => e.name === 'sloppy')
  await until(async () => (await report())?.problems?.length === 2)
  expect((await report())!.problems).toEqual([
    'projects.onCreated failed for project Acme: no lead today', 'projects.onCreated failed for project Acme: nor later',
  ])
  await close()
})

it("takes each machine's own settings from a project it joins by its remote, though this machine's record is newer", async () => {
  git(repo, 'remote', 'add', 'origin', 'git@github.com:acme/acme.git')
  const { peer, close } = await open()
  const made = await run<Project>(peer, 'project.create', { path: repo, name: 'Acme here' })
  const me = (await readFile(join(home, 'machine-id'), 'utf8')).trim()
  await run(peer, 'project.update', { id: made.id, here: { runsOn: 'mac-lead' } })
  // Workbox's, made first (so this one joins it), but said of longer ago.
  const theirs = {
    id: 'acme-there', name: 'Acme there', remote: 'github.com/acme/acme', settings: { anything: true }, createdAt: 1, updatedAt: 1,
    machineSettings: { box: { settings: { runsOn: 'box-lead' }, updatedAt: 1 } },
  }
  expect(await run<Project>(peer, 'project.join', { project: theirs })).toMatchObject({
    id: 'acme-there', name: 'Acme here', settings: {}, joined: 'remote',
    machineSettings: { [me]: { runsOn: 'mac-lead' }, box: { runsOn: 'box-lead' } },
  })
  await close()
})

it('drops the panes an older version pinned to a project, from projects.json and from another machine\'s record', async () => {
  let { peer, close } = await open()
  const made = await run<Project>(peer, 'project.create', { path: repo })
  await close()
  const path = join(home, 'projects.json')
  const file = JSON.parse(await readFile(path, 'utf8')) as { projects: Record<string, unknown>[] }
  file.projects[0]!.pins = [{ id: 'p1', kind: 'terminal', title: 'pnpm dev' }]
  writeFileSync(path, JSON.stringify(file))
  ;({ peer, close } = await open())
  const [record] = await run<{ id: string; updatedAt: number }[]>(peer, 'project.records')
  expect(record).not.toHaveProperty('pins')
  const theirs = { ...record!, name: 'Theirs', pins: [{ id: 'p2', kind: 'diff' }], updatedAt: record!.updatedAt + 1 }
  const joined = await run<Project>(peer, 'project.join', { project: theirs })
  expect(joined).toMatchObject({ id: made.id, name: 'Theirs' })
  expect(joined).not.toHaveProperty('pins')
  await run(peer, 'project.update', { id: made.id, name: 'Saved' })
  await close()
  expect(JSON.parse(await readFile(path, 'utf8')).projects[0]).not.toHaveProperty('pins')
})

it('keeps a problem an extension reports after its setup, once for the same words, for Settings and `superego extensions`', async () => {
  let api: DaemonApi | undefined
  const telling = defineDaemonExtension({ name: 'telling', version: '1.0.0', api: '^5.60', setup(superego) { api = superego } })
  const { peer, close } = await open([telling])
  const report = async () => (await peer.call<ExtensionsReport>('extension.inspect', {})).extensions.find((e) => e.name === 'telling')
  expect((await report())!.problems).toBeUndefined()
  api!.problem('Moving the leads failed: disk full')
  api!.problem('Moving the leads failed: disk full')
  api!.problem('  ')
  expect((await report())!.problems).toEqual(['Moving the leads failed: disk full', 'Something went wrong (no message given)'])
  await close()
})

it('reads icons and remotes as projects keep them', () => {
  expect(projectIconKind('🚀')).toBe('emoji')
  expect(projectIconKind('rocket-launch')).toBe('name')
  expect(projectIconKind('icon.png')).toBe('image')
  expect(projectIconKind('/Users/me/logo.svg')).toBe('image')
  for (const url of ['git@github.com:mikker/superego.git', 'https://github.com/mikker/superego.git', 'ssh://git@GitHub.com:22/mikker/superego/', 'https://user:token@github.com/mikker/superego']) {
    expect(normalizeRemote(url)).toBe('github.com/mikker/superego')
  }
  expect(normalizeRemote('/srv/git/acme.git')).toBeUndefined()
  expect(normalizeRemote('file:///srv/git/acme.git')).toBeUndefined()
})

it("says what's wrong with projects.json, and saves nothing over it", async () => {
  mkdirSync(home, { recursive: true })
  writeFileSync(join(home, 'projects.json'), '{ nope')
  mine('lead')
  const { peer, close } = await open()
  await peer.call('settings.set', { key: 'profile.default', value: 'lead' })
  // Threads start all the same, as if no project picked anything, and say so in them.
  const thread = await peer.call<ThreadInfo>('thread.start', { cwd: repo })
  expect(thread.profile?.name).toBe('lead')
  expect(await notes(peer, thread.id)).toEqual([expect.stringContaining("Projects can't be read here")])
  await expect(run(peer, 'project.list')).rejects.toMatchObject({ kind: 'invalid', message: expect.stringContaining("isn't JSON") })
  await expect(run(peer, 'project.create', { path: repo })).rejects.toMatchObject({ kind: 'invalid' })
  expect((await projectOf(peer, repo)).id).toBeUndefined()
  expect(await readFile(join(home, 'projects.json'), 'utf8')).toBe('{ nope')
  await close()
})

it("works out a project's conversation profile: its setting, else lead where it's there, else the project's default", async () => {
  const { peer, close } = await open()
  const made = await run<Project>(peer, 'project.create', { path: repo, name: 'Acme' })
  const watched = await peer.call<{ sub: string; value: Project[] }>('value.watch', { key: PROJECTS })
  let now = watched.value
  peer.on('value.changed', (p: { sub: string; value: unknown }) => { if (p.sub === watched.sub) now = p.value as Project[] })
  // No profile at all: none, plain Superego.
  expect(made.conversationProfile).toBeUndefined()
  // The user's default, where there's no lead.
  mine('writer')
  await peer.call('settings.set', { key: 'profile.default', value: 'writer' })
  await until(async () => now[0]?.conversationProfile === 'writer')
  // The project's own default over the user's.
  mine('coder')
  await run(peer, 'profile.setDefault', { id: made.id, profile: 'coder' })
  await until(async () => now[0]?.conversationProfile === 'coder')
  // Lead, once it's there, over any default.
  mine('lead')
  await run(peer, 'project.update', { id: made.id, name: 'Acme again' })
  expect((await run<Project>(peer, 'project.get', { id: made.id })).conversationProfile).toBe('lead')
  // The project's setting over all of them.
  await run(peer, 'project.update', { id: made.id, settings: { conversationProfile: 'writer' } })
  expect((await run<Project>(peer, 'project.get', { id: made.id })).conversationProfile).toBe('writer')
  await close()
})

it("names a project's conversation on this machine: a top-level thread on its conversation profile, while none live is named", async () => {
  const { peer, close } = await open()
  const made = await run<Project>(peer, 'project.create', { path: repo, name: 'Acme' })
  const me = (await readFile(join(home, 'machine-id'), 'utf8')).trim()
  const named = async () => (await run<Project>(peer, 'project.get', { id: made.id })).conversations?.[me]
  // Outside the project: nothing.
  await peer.call('thread.start', { cwd: dir, conversation: true })
  expect(await named()).toBeUndefined()
  // Its first at its top level, on its conversation profile (none here), started as its conversation: it, told watchers
  // before `thread.start` answers (a window never lists it as another thread of the project first).
  const watched = await peer.call<{ sub: string; value: Project[] }>('value.watch', { key: PROJECTS })
  let now = watched.value
  peer.on('value.changed', (p: { sub: string; value: unknown }) => { if (p.sub === watched.sub) now = p.value as Project[] })
  const first = await peer.call<ThreadInfo>('thread.start', { cwd: join(repo, 'src'), conversation: true })
  expect(now.find((p) => p.id === made.id)?.conversations?.[me]).toBe(first.id)
  expect(await named()).toBe(first.id)
  // Not another while that one's there, nor a thread it started, nor one on another profile.
  await peer.call('thread.start', { cwd: repo, conversation: true })
  await peer.call('thread.start', { cwd: repo, parent: first.id, conversation: true })
  mine('other')
  const other = await peer.call<ThreadInfo>('thread.start', { cwd: repo, profile: 'other', conversation: true })
  expect(other.profile?.name).toBe('other')
  expect(await named()).toBe(first.id)
  // Archived, the next one started as it is it; it travels with the project (`project.records`), when it changed with it.
  await peer.call('thread.archive', { thread: first.id })
  const next = await peer.call<ThreadInfo>('thread.start', { cwd: repo, conversation: true })
  expect(await named()).toBe(next.id)
  const [record] = await run<{ machineSettings: Record<string, { conversation?: string }> }[]>(peer, 'project.records')
  expect(record!.machineSettings[me]).toMatchObject({ settings: {}, conversation: next.id })
  // Named outright, and forgotten; a thread's id, not an empty one.
  await run(peer, 'project.update', { id: made.id, conversation: first.id })
  expect(await named()).toBe(first.id)
  await expect(run(peer, 'project.update', { id: made.id, conversation: ' ' })).rejects.toMatchObject({ kind: 'invalid' })
  await run(peer, 'project.update', { id: made.id, conversation: null })
  expect(await named()).toBeUndefined()
  await close()
})

it("names as the conversation only the window's empty conversation as it starts, or one on a profile picked for conversations as it runs", async () => {
  let api: DaemonApi | undefined
  const grab = defineDaemonExtension({ name: 'grab', version: '1.0.0', api: '^5.74', setup(superego) { api = superego } })
  const { peer, close } = await open([grab])
  const made = await run<Project>(peer, 'project.create', { path: repo, name: 'Acme' })
  const me = (await readFile(join(home, 'machine-id'), 'utf8')).trim()
  const named = async () => (await run<Project>(peer, 'project.get', { id: made.id })).conversations?.[me]
  // An extension's thread (a schedule's, say) on the project's default profile: not as it starts, nor as it runs.
  const scheduled = await api!.threads.start({ cwd: repo, prompt: 'Nightly check' })
  await until(async () => (await peer.call<ThreadInfo[]>('thread.list', {})).find((t) => t.id === scheduled.id)?.status.state !== 'working')
  expect(await named()).toBeUndefined()
  // Asking to be it doesn't make an extension's thread it, nor the command line's.
  await api!.threads.start({ cwd: repo, conversation: true } as never)
  await peer.call('action.run', { id: 'thread.start', params: { cwd: repo, conversation: true }, exposure: 'cli' })
  expect(await named()).toBeUndefined()
  // The user's from a window (⌘N, New thread… on the project's row), on the project's default: not as it starts, nor
  // as it runs.
  const plain = await peer.call<ThreadInfo>('thread.start', { cwd: repo, prompt: 'Look around' })
  await until(async () => (await peer.call<ThreadInfo[]>('thread.list', {})).find((t) => t.id === plain.id)?.status.state !== 'working')
  expect(await named()).toBeUndefined()
  // The project's empty conversation, started: it.
  const users = await peer.call<ThreadInfo>('thread.start', { cwd: repo, conversation: true })
  expect(await named()).toBe(users.id)
  // Archived, the extension's thread running again doesn't take it over: the project's default is no pick.
  await peer.call('thread.archive', { thread: users.id })
  await api!.threads.send(scheduled.id, 'Again')
  await until(async () => (await peer.call<ThreadInfo[]>('thread.list', {})).find((t) => t.id === scheduled.id)?.status.state !== 'working')
  expect(await named()).toBe(users.id)
  // On a profile picked for conversations (Lead, here): an extension's thread started while one's named isn't it, but
  // runs to be once that one's archived.
  mine('lead')
  const lead = await peer.call<ThreadInfo>('thread.start', { cwd: repo, profile: 'lead', conversation: true })
  expect(await named()).toBe(lead.id)
  const other = await api!.threads.start({ cwd: repo, profile: 'lead' })
  expect(await named()).toBe(lead.id)
  await peer.call('thread.archive', { thread: lead.id })
  await api!.threads.send(other.id, 'Go on')
  await until(async () => await named() === other.id)
  await close()
})

it("never makes a thread started with `conversation: false` its project's, as it runs or in what takes its place", async () => {
  let api: DaemonApi | undefined
  const { peer, close } = await open([defineDaemonExtension({ name: 'grab', version: '1.0.0', api: '^5.74', setup(superego) { api = superego } })])
  const made = await run<Project>(peer, 'project.create', { path: repo, name: 'Acme' })
  const me = (await readFile(join(home, 'machine-id'), 'utf8')).trim()
  const named = async () => (await run<Project>(peer, 'project.get', { id: made.id })).conversations?.[me]
  const idle = (id: string) => until(async () => (await peer.call<ThreadInfo[]>('thread.list', {})).find((t) => t.id === id)?.status.state === 'done')
  mine('lead')
  const first = await peer.call<ThreadInfo>('thread.start', { cwd: repo, profile: 'lead', conversation: false, prompt: 'Go' })
  await idle(first.id)
  await peer.call('thread.send', { thread: first.id, text: 'Go on' })
  await idle(first.id)
  const { created } = await peer.call<{ created: ThreadInfo }>('thread.replace', { thread: first.id, cwd: repo, profile: 'lead', conversation: true, prompt: 'Afresh' })
  await idle(created.id)
  const { thread } = await peer.call<{ thread: string }>('thread.handoff', { thread: created.id })
  await idle(thread)
  expect(await named()).toBeUndefined()
  // Beside it, nor is what an extension starts by itself (a schedule's), once it runs.
  const scheduled = await api!.threads.start({ cwd: repo, profile: 'lead', prompt: 'Nightly check' })
  await idle(scheduled.id)
  expect(await named()).toBeUndefined()
  // With it put away, one that didn't say so, on the same profile, is it once it runs.
  await peer.call('thread.archive', { thread })
  await peer.call('thread.archive', { thread: created.id })
  const other = await peer.call<ThreadInfo>('thread.start', { cwd: repo, profile: 'lead', prompt: 'Go' })
  await until(async () => await named() === other.id)
  await close()
})

it("works a project's conversation profile out again as a lead profile appears on disk, when the profiles are listed or a thread starts", async () => {
  const { peer, close } = await open()
  const made = await run<Project>(peer, 'project.create', { path: repo, name: 'Acme' })
  const watched = await peer.call<{ sub: string; value: Project[] }>('value.watch', { key: PROJECTS })
  let now = watched.value
  peer.on('value.changed', (p: { sub: string; value: unknown }) => { if (p.sub === watched.sub) now = p.value as Project[] })
  expect(made.conversationProfile).toBeUndefined()
  mine('lead')
  await run(peer, 'profile.list', { cwd: repo })
  await until(async () => now[0]?.conversationProfile === 'lead')
  await close()
})

it("moves the lead threads an older daemon kept (every machine's leadThread) to their conversations, once, and takes another machine's from its record", async () => {
  mkdirSync(home, { recursive: true })
  writeFileSync(join(home, 'projects.json'), JSON.stringify({
    projects: [
      {
        id: 'acme', name: 'Acme', settings: { leadThread: 'shared-old', other: 1 }, createdAt: 1, updatedAt: 2, paths: [repo],
        machineSettings: {
          mac: { settings: { leadThread: 't1', runsOn: 'box' }, updatedAt: 3 },
          box: { settings: { leadThread: 'b1' }, updatedAt: 4 },
          // Named already: kept over the old setting.
          pi: { settings: { leadThread: 'p-old' }, conversation: 'p1', updatedAt: 5 },
          gone: { settings: {}, updatedAt: 6 },
        },
      },
    ],
  }))
  const logged: string[] = []
  const log = console.log
  console.log = (...args: unknown[]) => { logged.push(args.join(' ')) }
  let { peer, close } = await open()
  console.log = log
  expect(logged).toContain("Projects: acme's lead threads are their conversations now")
  const project = await run<Project>(peer, 'project.get', { id: 'acme' })
  expect(project).toMatchObject({
    settings: { other: 1 }, conversations: { mac: 't1', box: 'b1', pi: 'p1' },
    machineSettings: { mac: { runsOn: 'box' }, box: {}, pi: {}, gone: {} },
  })
  // Kept so, when each last changed as it was: another machine's newer word still wins.
  const stored = JSON.parse(await readFile(join(home, 'projects.json'), 'utf8')) as { projects: { machineSettings: Record<string, unknown> }[] }
  expect(stored.projects[0]!.machineSettings).toEqual({
    mac: { settings: { runsOn: 'box' }, conversation: 't1', updatedAt: 3 }, box: { settings: {}, conversation: 'b1', updatedAt: 4 },
    pi: { settings: {}, conversation: 'p1', updatedAt: 5 }, gone: { settings: {}, updatedAt: 6 },
  })
  // Workbox's newer word on its own: its conversation and settings, as it says them.
  await run(peer, 'project.join', { project: { id: 'acme', settings: {}, createdAt: 1, updatedAt: 1, machineSettings: { box: { settings: { runsOn: 'pi' }, conversation: 'b2', updatedAt: 9 } } } })
  expect(await run<Project>(peer, 'project.get', { id: 'acme' })).toMatchObject({ conversations: { mac: 't1', box: 'b2', pi: 'p1' }, machineSettings: { box: { runsOn: 'pi' } } })
  await expect(run(peer, 'project.join', { project: { id: 'acme', settings: {}, createdAt: 1, updatedAt: 1, machineSettings: { box: { settings: {}, conversation: 3, updatedAt: 10 } } } }))
    .rejects.toMatchObject({ kind: 'invalid' })
  // A machine not upgraded yet: its lead threads are moved as they come, and at the same time as ours, the side that
  // names a conversation wins (an old daemon's copy, without, doesn't undo the move).
  await run(peer, 'project.join', {
    project: {
      id: 'acme', settings: { leadThread: 'shared-again' }, createdAt: 1, updatedAt: 1, machineSettings: {
        mac: { settings: { leadThread: 't1', runsOn: 'box' }, updatedAt: 3 },
        old: { settings: { leadThread: 'o1' }, updatedAt: 7 },
        gone: { settings: {}, conversation: 'g1', updatedAt: 6 },
      },
    },
  })
  const merged = await run<Project>(peer, 'project.get', { id: 'acme' })
  expect(merged.conversations).toEqual({ mac: 't1', box: 'b2', pi: 'p1', old: 'o1', gone: 'g1' })
  expect(merged.machineSettings).toMatchObject({ mac: { runsOn: 'box' }, old: {} })
  expect(merged.machineSettings!.old).toEqual({})
  // Its old shared word, newer than ours: taken, without the lead thread.
  await run(peer, 'project.join', { project: { id: 'acme', settings: { leadThread: 'x', other: 2 }, createdAt: 1, updatedAt: 50 } })
  expect((await run<Project>(peer, 'project.get', { id: 'acme' })).settings).toEqual({ other: 2 })
  await close()
  // Once: nothing to move the next time.
  logged.length = 0
  console.log = (...args: unknown[]) => { logged.push(args.join(' ')) }
  ;({ peer, close } = await open())
  console.log = log
  expect(logged.filter((l) => l.includes('lead threads'))).toEqual([])
  await close()
})

describe('cloning a project onto this machine', () => {
  /** A repository with a commit, pushed to a bare one (`dir/origin/acme.git`): what a clone is made from. */
  const bare = () => {
    const origin = join(dir, 'origin', 'acme.git')
    mkdirSync(dirname(origin), { recursive: true })
    execFileSync('git', ['init', '-q', '--bare', origin])
    writeFileSync(join(repo, 'README.md'), 'acme\n')
    git(repo, 'add', '.')
    git(repo, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'first')
    git(repo, 'remote', 'add', 'origin', origin)
    git(repo, 'push', '-q', 'origin', 'HEAD:main')
    execFileSync('git', ['--git-dir', origin, 'symbolic-ref', 'HEAD', 'refs/heads/main'])
    return origin
  }
  const record = (extra: Record<string, unknown> = {}) => ({ id: 'acme-proj', name: 'Acme', icon: '🚀', settings: { anything: 1 }, createdAt: 1, updatedAt: 5, ...extra })

  it('is a setting of this machine, the folder clones go in', async () => {
    const { peer, close } = await open()
    const { value } = await peer.call<{ value: SettingsSnapshot }>('settings.watch', {})
    const section = value.sections.find((s) => s.id === 'machine')!
    expect(section.settings.map((s) => s.key)).toEqual(['machine.name', MACHINE_PROJECTS_DIR])
    expect(value.values[MACHINE_PROJECTS_DIR]).toBe('')
    expect(await peer.call<{ features: string[] }>('hello', { client: 'test', version: PROTOCOL_VERSION })).toMatchObject({ features: expect.arrayContaining(['project-clone']) })

    // Unset, no projects: home.
    expect(await run(peer, 'project.cloneTarget', { name: 'Acme Inc', url: 'git@github.com:acme/widgets.git' }))
      .toEqual({ path: join(homedir(), 'widgets'), dir: homedir(), configured: false })
    // Unset: the folder most projects are in.
    for (const name of ['a', 'b']) {
      mkdirSync(join(dir, 'code', name), { recursive: true })
      await run(peer, 'project.create', { path: join(dir, 'code', name) })
    }
    await run(peer, 'project.create', { path: repo })
    expect(await run(peer, 'project.cloneTarget', { name: 'Acme Inc' })).toEqual({ path: join(dir, 'code', 'acme-inc'), dir: join(dir, 'code'), configured: false })
    // Set: that, `~` expanded.
    await peer.call('settings.set', { key: MACHINE_PROJECTS_DIR, value: '~/dev' })
    expect(await run(peer, 'project.cloneTarget', { name: 'Acme', url: 'https://github.com/acme/acme.git/' }))
      .toEqual({ path: join(homedir(), 'dev', 'acme'), dir: join(homedir(), 'dev'), configured: true })
    await peer.call('settings.set', { key: MACHINE_PROJECTS_DIR, value: dir })
    // A path given: that one.
    expect(await run(peer, 'project.cloneTarget', { name: 'Acme', path: join(dir, 'elsewhere', 'x') })).toEqual({ path: join(dir, 'elsewhere', 'x'), dir: join(dir, 'elsewhere'), configured: true })
    // A checkout of it there: the same repository, by its remote or its URL; anything else, a conflict; an empty folder is free.
    git(repo, 'remote', 'add', 'origin', 'git@github.com:acme/acme.git')
    expect(await run(peer, 'project.cloneTarget', { name: 'Acme', remote: 'github.com/acme/acme' })).toMatchObject({ path: repo, existing: 'same-repo' })
    expect(await run(peer, 'project.cloneTarget', { name: 'Acme', url: 'git@github.com:acme/acme.git' })).toMatchObject({ path: repo, existing: 'same-repo' })
    expect(await run(peer, 'project.cloneTarget', { name: 'Acme', remote: 'github.com/acme/other' })).toMatchObject({ path: repo, existing: 'conflict' })
    expect(await run(peer, 'project.cloneTarget', { name: 'Acme', remote: 'github.com/acme/acme', id: 'not-it' })).toMatchObject({ existing: 'conflict' })
    expect(await run(peer, 'project.cloneTarget', { name: 'Code', remote: 'github.com/acme/acme' })).toMatchObject({ path: join(dir, 'code'), existing: 'conflict' })
    mkdirSync(join(dir, 'empty'))
    expect(await run(peer, 'project.cloneTarget', { name: 'Empty' })).toEqual({ path: join(dir, 'empty'), dir, configured: true })
    await close()
  })

  it("tells a folder's origin as git has it", async () => {
    const { peer, close } = await open()
    expect(await run(peer, 'project.folder', { path: repo })).toEqual({ root: repo })
    git(repo, 'remote', 'add', 'origin', 'ssh://git@github.com:2222/acme/acme.git')
    expect(await run(peer, 'project.folder', { path: repo })).toEqual({ root: repo, remote: 'github.com/acme/acme', originUrl: 'ssh://git@github.com:2222/acme/acme.git' })
    await close()
  })

  it("clones a project into this machine's projects folder, as that project", async () => {
    const origin = bare()
    const { peer, close } = await open()
    mkdirSync(join(dir, 'dev'))
    await peer.call('settings.set', { key: MACHINE_PROJECTS_DIR, value: join(dir, 'dev') })
    const cloned = await run<ProjectClone>(peer, 'project.clone', { project: record({ remote: 'github.com/acme/acme' }), url: origin })
    const dest = join(dir, 'dev', 'acme')
    expect(cloned).toEqual({ path: dest, attached: false, project: expect.objectContaining({ id: 'acme-proj', name: 'Acme', icon: '🚀', remote: 'github.com/acme/acme', settings: { anything: 1 }, paths: [dest] }) })
    expect(readFileSync(join(dest, 'README.md'), 'utf8')).toBe('acme\n')
    expect(git(dest, 'remote', 'get-url', 'origin').toString().trim()).toBe(origin)
    expect((await run<Project[]>(peer, 'project.list')).map((p) => [p.id, p.paths])).toEqual([['acme-proj', [dest]]])
    expect((await projectOf(peer, dest)).id).toBe('acme-proj')

    // Again: the checkout there is taken as it is.
    expect(await run<ProjectClone>(peer, 'project.clone', { project: record(), url: origin })).toMatchObject({ path: dest, attached: true, project: { id: 'acme-proj', paths: [dest] } })
    await close()
  })

  it('takes a checkout of it at the folder given as it is, by its remote', async () => {
    git(repo, 'remote', 'add', 'origin', 'git@github.com:acme/acme.git')
    writeFileSync(join(repo, 'mine.txt'), 'untouched')
    const { peer, close } = await open()
    const attached = await run<ProjectClone>(peer, 'project.clone', { project: record({ remote: 'github.com/acme/acme' }), url: 'https://nowhere.invalid/acme.git', path: repo })
    expect(attached).toMatchObject({ path: repo, attached: true, project: { id: 'acme-proj', name: 'Acme', paths: [repo] } })
    expect(readFileSync(join(repo, 'mine.txt'), 'utf8')).toBe('untouched')
    await close()
  })

  it("refuses a folder that's something else, and says why git couldn't clone", async () => {
    const { peer, close } = await open()
    git(repo, 'remote', 'add', 'origin', 'git@github.com:acme/other.git')
    writeFileSync(join(repo, 'mine.txt'), 'untouched')
    await expect(run(peer, 'project.clone', { project: record({ remote: 'github.com/acme/acme' }), url: 'git@github.com:acme/acme.git', path: repo }))
      .rejects.toMatchObject({ kind: 'invalid', message: expect.stringContaining("already exists and isn't a checkout of Acme") })
    writeFileSync(join(dir, 'file'), 'x')
    await expect(run(peer, 'project.clone', { project: record(), url: 'git@github.com:acme/acme.git', path: join(dir, 'file') })).rejects.toMatchObject({ kind: 'invalid' })
    await expect(run(peer, 'project.clone', { project: { id: 'x' }, url: 'u', path: join(dir, 'y') })).rejects.toMatchObject({ kind: 'invalid' })

    // A clone that fails: git's own word, nothing left behind, never waiting on a prompt.
    const dest = join(dir, 'missing')
    const failed = run(peer, 'project.clone', { project: record(), url: join(dir, 'no-such.git'), path: dest })
    await expect(failed).rejects.toMatchObject({ kind: 'failed', message: expect.stringMatching(/^Couldn't clone .*no-such\.git into .*missing: .*does not exist/) })
    expect(String(await failed.catch((e: Error) => e.message)).includes('Cloning into')).toBe(false)
    expect(existsSync(dest)).toBe(false)
    // One that would ask for credentials fails instead.
    const server = createServer((_req, res) => { res.writeHead(401, { 'WWW-Authenticate': 'Basic realm="git"' }); res.end() })
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/acme.git`
    await expect(run(peer, 'project.clone', { project: record(), url, path: dest })).rejects.toMatchObject({ kind: 'failed', message: expect.stringContaining('terminal prompts disabled') })
    server.close()
    expect(existsSync(dest)).toBe(false)
    expect(await run(peer, 'project.list')).toEqual([])
    await close()
  })
})

it('works out where projects are kept, and what a clone is called', () => {
  expect(inferProjectsDir([], '/home/u')).toBeUndefined()
  expect(inferProjectsDir(['/home/u/dev/a', '/home/u/dev/b', '/home/u/work/c', '/home/u'], '/home/u')).toBe('/home/u/dev')
  expect(inferProjectsDir(['/home/u/work/c', '/home/u/dev/a'], '/home/u')).toBe('/home/u/work')
  expect(cloneFolderName('git@github.com:acme/widgets.git', 'X')).toBe('widgets')
  expect(cloneFolderName('https://github.com/acme/widgets/', 'X')).toBe('widgets')
  expect(cloneFolderName('git@host:widgets.git', 'X')).toBe('widgets')
  expect(cloneFolderName(undefined, 'Acme Inc!')).toBe('acme-inc')
  expect(cloneFolderName('..', '')).toBe('project')
})

describe('removing a project with optional folder deletion', () => {
  it('keeps the folder on disk by default, and deletes it only when deleteFolders is true', async () => {
    const first = join(dir, 'keep-me')
    const second = join(dir, 'delete-me')
    mkdirSync(first)
    mkdirSync(second)
    writeFileSync(join(first, 'note.txt'), 'stays')
    writeFileSync(join(second, 'note.txt'), 'goes')
    const { peer, close } = await open()

    const kept = await run<Project>(peer, 'project.create', { path: first, name: 'Keep' })
    await run(peer, 'project.remove', { id: kept.id })
    expect(existsSync(first)).toBe(true)
    expect(readFileSync(join(first, 'note.txt'), 'utf8')).toBe('stays')

    const doomed = await run<Project>(peer, 'project.create', { path: second, name: 'Doomed' })
    await run(peer, 'project.remove', { id: doomed.id, deleteFolders: true })
    expect(existsSync(second)).toBe(false)
    expect(await run(peer, 'project.list')).toEqual([])
    await close()
  })

  it('refuses to delete /, home, or a folder containing Superego dataDir, leaving the project intact', async () => {
    const { peer, close } = await open()

    // `dir` contains `home` (the daemon's dataDir).
    const parentOfData = await run<Project>(peer, 'project.create', { path: dir, name: 'DataParent' })
    await expect(run(peer, 'project.remove', { id: parentOfData.id, deleteFolders: true }))
      .rejects.toMatchObject({ kind: 'invalid', message: expect.stringContaining("Superego's data folder") })
    expect(existsSync(dir)).toBe(true)
    expect(await run<Project>(peer, 'project.get', { id: parentOfData.id })).toMatchObject({ id: parentOfData.id })
    // Removing without deleteFolders still works.
    await run(peer, 'project.remove', { id: parentOfData.id })

    // Home directory.
    const userHome = await run<Project>(peer, 'project.create', { path: homedir(), name: 'Home' })
    await expect(run(peer, 'project.remove', { id: userHome.id, deleteFolders: true }))
      .rejects.toMatchObject({ kind: 'invalid', message: expect.stringContaining('home folder') })
    expect(existsSync(homedir())).toBe(true)
    await run(peer, 'project.remove', { id: userHome.id })

    // Root `/`.
    const rootProj = await run<Project>(peer, 'project.create', { path: '/', name: 'Root' })
    await expect(run(peer, 'project.remove', { id: rootProj.id, deleteFolders: true }))
      .rejects.toMatchObject({ kind: 'invalid', message: expect.stringContaining('Refusing to delete') })
    await run(peer, 'project.remove', { id: rootProj.id })

    await close()
  })
})
