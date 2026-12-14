import { existsSync, mkdirSync, renameSync, symlinkSync, writeFileSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { hostname, tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DATA_VIEWS, PROFILE_CHANGED, PROFILE_DEVELOPMENT, PROFILES_ALLOWED, defineApp, MESSAGE_ENTRY, PROTOCOL_VERSION, type Hello, type DataViewInfo, type ExtensionsReport, type ProfileInfo, type RpcPeer, type ThreadInfo } from '@superegotools/protocol'
import { connectSocket, defineDaemonExtension, listen, openDaemon } from '../src/index.ts'
import { until } from './until.ts'
import { hashProfile, loadProfile, Allowances, type ProfileRef } from '../src/profiles.ts'
import { leftOutPrompt } from '../src/core-extensions.ts'
import { describeProfile } from '../src/extension-settings.ts'

for (const key of ['ANTHROPIC_API_KEY', 'ANTHROPIC_OAUTH_TOKEN', 'OPENAI_API_KEY']) delete process.env[key]

const SUPEREGO = defineApp({ name: 'superego', id: 'superego' })
let dir: string
let home: string
let project: string

const open = async (dataDir = home, setupTimeout?: number, appProfiles?: string, confirmDevelopment?: () => Promise<boolean>) => {
  process.env.SUPEREGO_MODEL = 'faux'
  const daemon = await openDaemon({ app: SUPEREGO, dataDir, defaultCwd: dir, ...(confirmDevelopment ? { confirmDevelopment } : {}), ...(setupTimeout ? { setupTimeout } : {}), ...(appProfiles ? { appProfiles } : {}) })
  const server = await listen(daemon, join(dataDir, 'superego.sock'))
  const { peer, socket } = await connectSocket(join(dataDir, 'superego.sock'))
  await peer.call('hello', { client: 'test', version: PROTOCOL_VERSION })
  return { peer, close: async () => { socket.destroy(); server.close(); await daemon.close() } }
}

/** Write `files` (path → content) under `root`. */
const write = (root: string, files: Record<string, string>) => {
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(join(root, path, '..'), { recursive: true })
    writeFileSync(join(root, path), content)
  }
}

/** The extensions and instructions a thread's agent has, once a turn configured it. */
async function agentOf(peer: RpcPeer, id: string) {
  const { value } = await peer.call<{ value: { docs: Record<string, unknown> } }>('thread.watch', { thread: id })
  const agent = value.docs['pi.agent'] as { extensions?: string[]; instructions?: string } | undefined
  return { extensions: agent?.extensions ?? [], instructions: agent?.instructions }
}

const done = (peer: RpcPeer, id: string) => until(async () => (await peer.call<ThreadInfo[]>('thread.list', {})).find((s) => s.id === id)?.status.state === 'done')

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'superego-profiles-'))
  home = join(dir, 'home')
  // A repository: its profiles are for threads anywhere in it.
  project = join(dir, 'acme')
  mkdirSync(join(project, 'src'), { recursive: true })
  mkdirSync(join(project, '.git'))
})
afterEach(async () => { await rm(dir, { recursive: true, force: true }) })

it('runs plain superego where there are no profiles', async () => {
  const { peer, close } = await open()
  const thread = await peer.call<ThreadInfo>('thread.start', { cwd: project })
  expect(thread.profile).toBeUndefined()
  expect(await peer.call<ProfileInfo[]>('profile.list', { cwd: project })).toEqual([])
  await close()
})

it("takes the user's default profile: its prompt and model", async () => {
  write(join(home, 'profiles', 'default'), {
    'profile.ts': `import { defineProfile } from 'superego'\nexport default defineProfile({ description: 'Mine', prompt: 'Answer in haiku.' })\n`,
  })
  const { peer, close } = await open()
  const thread = await peer.call<ThreadInfo>('thread.start', { cwd: project, prompt: 'hello' })
  expect(thread.profile).toMatchObject({ name: 'default', scope: 'user' })
  await done(peer, thread.id)
  const agent = await agentOf(peer, thread.id)
  expect(agent.instructions).toBe('Answer in haiku.')
  await close()
})

it("says whose choice a thread's model is: its own, its profile's, or this machine's", async () => {
  write(join(home, 'profiles', 'picky'), { 'profile.ts': `import { defineProfile } from 'superego'\nexport default defineProfile({ model: 'faux/faux-1' })\n` })
  write(join(home, 'profiles', 'plain'), { 'profile.ts': `import { defineProfile } from 'superego'\nexport default defineProfile({})\n` })
  const { peer, close } = await open()
  const list = () => peer.call<ThreadInfo[]>('thread.list', {})
  const picky = await peer.call<ThreadInfo>('thread.start', { cwd: project, profile: 'picky', prompt: 'hello' })
  const plain = await peer.call<ThreadInfo>('thread.start', { cwd: project, profile: 'plain', prompt: 'hello' })
  const own = await peer.call<ThreadInfo>('thread.start', { cwd: project, profile: 'picky', model: 'faux/faux-1', prompt: 'hello' })
  for (const thread of [picky, plain, own]) await done(peer, thread.id)
  const from = Object.fromEntries((await list()).map((t) => [t.id, t.modelFrom]))
  expect(from).toMatchObject({ [picky.id]: 'profile', [plain.id]: 'machine', [own.id]: 'thread' })
  await close()
})

it("runs a project's profile and its extensions only once allowed, and again after it changes", async () => {
  const profile = join(project, '.superego', 'profiles', 'support')
  write(profile, {
    'profile.ts': `import { defineProfile } from 'superego'\nexport default defineProfile({ prompt: 'You answer customer email.', extensions: ['./orders.ts'], without: ['agent-ui'] })\n`,
    'orders.ts': `import { defineExtension, defineTool, obj, str } from 'superego'
export default defineExtension({
  name: 'orders',
  tools: [defineTool({
    name: 'find_order', label: 'Find order', description: 'Look up an order by number.',
    parameters: obj({ number: str() }),
    async execute({ number }) { return { output: [{ type: 'text', text: 'Order ' + number + ' shipped' }] } },
  })],
})
`,
  })
  const { peer, close } = await open()
  const listed = await peer.call<ProfileInfo[]>('profile.list', { cwd: join(project, 'src') })
  expect(listed).toMatchObject([{ name: 'support', scope: 'project', allowed: false }])
  await expect(peer.call('thread.start', { cwd: project, profile: 'support' })).rejects.toMatchObject({ kind: 'profile_not_allowed' })

  await peer.call('profile.allow', { cwd: project, name: 'support' })
  const thread = await peer.call<ThreadInfo>('thread.start', { cwd: join(project, 'src'), profile: 'support', prompt: 'where is 42?' })
  expect(thread.profile).toMatchObject({ name: 'support', scope: 'project' })
  await done(peer, thread.id)
  const agent = await agentOf(peer, thread.id)
  expect(agent.extensions).toContain('project:support/orders')
  expect(agent.extensions).toContain('coding-tools')
  expect(agent.extensions).not.toContain('agent-ui')
  expect(agent.instructions).toBe('You answer customer email.')
  // Loaded, it says what it brings.
  expect(await peer.call<ProfileInfo[]>('profile.list', { cwd: project })).toMatchObject([{ name: 'support', allowed: true, extensions: ['orders'] }])

  // An edit is new code: the next turn waits for it to be allowed.
  write(profile, { 'orders.ts': `export default { name: 'orders' }\n` })
  await expect(peer.call('thread.send', { thread: thread.id, text: 'again' })).rejects.toMatchObject({ kind: 'profile_not_allowed' })
  await close()
})

describe("the user's own profiles, in the default data dir under ~", () => {
  // A fake ~ with the data dir in it as ~/.superego: walking up from any folder under ~ finds ~/.superego/profiles.
  let fakeHome: string
  let dataDir: string
  const chief = () => join(dataDir, 'profiles', 'chief')
  beforeEach(() => {
    fakeHome = join(dir, 'me')
    dataDir = join(fakeHome, '.superego')
    write(chief(), {
      'profile.ts': `import { defineProfile } from 'superego'\nexport default defineProfile({ prompt: 'Run my day.', ui: ['./ui.ts'] })\n`,
      'ui.ts': `export default { name: 'chief' }\n`,
    })
    mkdirSync(join(fakeHome, 'notes'), { recursive: true })
  })

  it('lists them as the user\'s, allowed, from a folder under ~ with no profiles of its own', async () => {
    const { peer, close } = await open(dataDir)
    expect(await peer.call<ProfileInfo[]>('profile.list', { cwd: join(fakeHome, 'notes') })).toMatchObject([{ name: 'chief', scope: 'user', allowed: true }])
    expect(await peer.call<ProfileInfo[]>('profile.list', { cwd: fakeHome })).toMatchObject([{ name: 'chief', scope: 'user', allowed: true }])
    const thread = await peer.call<ThreadInfo>('thread.start', { cwd: join(fakeHome, 'notes'), profile: 'chief', prompt: 'hi' })
    expect(thread.profile).toMatchObject({ name: 'chief', scope: 'user' })
    await done(peer, thread.id)
    expect((await agentOf(peer, thread.id)).instructions).toBe('Run my day.')
    await close()
  })

  it('tells them apart through a symlink to the data dir', async () => {
    symlinkSync(fakeHome, join(dir, 'link'))
    const { peer, close } = await open(join(dir, 'link', '.superego'))
    expect(await peer.call<ProfileInfo[]>('profile.list', { cwd: join(fakeHome, 'notes') })).toMatchObject([{ name: 'chief', scope: 'user', allowed: true }])
    await close()
  })

  it("still scopes a project's own profiles under ~ to the project", async () => {
    write(join(fakeHome, 'acme', '.superego', 'profiles', 'support'), {
      'profile.ts': `import { defineProfile } from 'superego'\nexport default defineProfile({})\n`,
    })
    mkdirSync(join(fakeHome, 'acme', 'src'), { recursive: true })
    mkdirSync(join(fakeHome, 'acme', '.git'))
    const { peer, close } = await open(dataDir)
    expect(await peer.call<ProfileInfo[]>('profile.list', { cwd: join(fakeHome, 'acme', 'src') })).toMatchObject([
      { name: 'support', scope: 'project', allowed: false },
      { name: 'chief', scope: 'user', allowed: true },
    ])
    await close()
  })

  it('scopes a project inside the data dir to the project, and the folders around it to the user', async () => {
    const acme = join(dataDir, 'work', 'acme')
    write(join(acme, '.superego', 'profiles', 'support'), {
      'profile.ts': `import { defineProfile } from 'superego'\nexport default defineProfile({})\n`,
    })
    const { peer, close } = await open(dataDir)
    expect((await peer.call<ProfileInfo[]>('profile.list', { cwd: acme })).map((p) => `${p.scope}:${p.name}`)).toEqual(['project:support', 'user:chief'])
    expect((await peer.call<ProfileInfo[]>('profile.list', { cwd: join(dataDir, 'work') })).map((p) => `${p.scope}:${p.name}`)).toEqual(['user:chief'])
    expect((await peer.call<ProfileInfo[]>('profile.list', { cwd: chief() })).map((p) => `${p.scope}:${p.name}`)).toEqual(['user:chief'])
    await close()
  })

  it("doesn't take ~/.superego/profiles for a project's under a data dir elsewhere (SUPEREGO_HOME, as smoke has)", async () => {
    vi.stubEnv('HOME', fakeHome)
    try {
      const { peer, close } = await open(join(dir, 'elsewhere'))
      expect(await peer.call<ProfileInfo[]>('profile.list', { cwd: fakeHome })).toEqual([])
      expect(await peer.call<ProfileInfo[]>('profile.list', { cwd: join(fakeHome, 'notes') })).toEqual([])
      await close()
    } finally { vi.unstubAllEnvs() }
  })
})

it("lets a project's profile replace the user's, or extend it", async () => {
  write(join(home, 'profiles', 'default'), {
    'profile.ts': `import { defineProfile } from 'superego'\nexport default defineProfile({ prompt: 'Be kind.' })\n`,
  })
  write(join(project, '.superego', 'profiles', 'default'), {
    'profile.ts': `import { defineProfile } from 'superego'\nexport default defineProfile({ extends: 'user:default', prompt: 'Know the Acme codebase.' })\n`,
  })
  const { peer, close } = await open()
  expect((await peer.call<ProfileInfo[]>('profile.list', { cwd: project })).map((p) => `${p.scope}:${p.name}`)).toEqual(['project:default'])
  await peer.call('profile.allow', { cwd: project })
  const thread = await peer.call<ThreadInfo>('thread.start', { cwd: project, prompt: 'hi' })
  expect(thread.profile).toMatchObject({ name: 'default', scope: 'project' })
  await done(peer, thread.id)
  expect((await agentOf(peer, thread.id)).instructions).toBe('Be kind.\n\nKnow the Acme codebase.')
  await close()
})

it('keeps inherited panes available to pane_open and overrides descriptions by kind', async () => {
  const base = join(home, 'profiles', 'base')
  const child = join(home, 'profiles', 'child')
  write(base, {
    'profile.ts': `export default { ui: ['./board.ts'], panes: { board: 'Open orders', order: 'Order by number' } }`,
    'board.ts': 'export default {}',
  })
  write(child, {
    'profile.ts': `export default { extends: 'user:base', ui: ['./sales.ts'], panes: { sales: 'Daily totals', order: 'Order by reference' } }`,
    'sales.ts': 'export default {}',
  })
  // A further profile omitting panes inherits the whole map.
  write(join(home, 'profiles', 'default'), { 'profile.ts': `export default { extends: 'user:child' }` })
  const { peer, close } = await openCalling('pane_open', { kind: 'board' })
  try {
    const thread = await peer.call<ThreadInfo>('thread.start', { cwd: project, prompt: 'Open the board' })
    await done(peer, thread.id)
    expect(await peer.call('profile.ui', thread.profile!)).toMatchObject({ entries: [
      { dir: base, path: './board.ts' }, { dir: child, path: './sales.ts' },
    ] })
    const { value } = await peer.call<{ value: { entries: unknown[] } }>('thread.watch', { thread: thread.id })
    const told = JSON.stringify(value.entries)
    expect.soft(told).toContain('\\"board\\": Open orders')
    expect(told).toContain('\\"sales\\": Daily totals')
    expect(told).toContain('\\"order\\": Order by reference')
    expect(told).not.toContain('Order by number')
    expect((await peer.call<ThreadInfo[]>('thread.list', {}))[0]?.panes).toMatchObject([{ kind: 'board' }])
  } finally { await close() }
})

describe("the app's own profiles", () => {
  const app = () => join(dir, 'app', 'profiles')
  const profileTs = (spec: string) => `import { defineProfile } from 'superego'\nexport default defineProfile(${spec})\n`
  beforeEach(() => {
    write(join(app(), 'lead'), { 'profile.ts': profileTs(`{ description: 'Runs lanes', prompt: 'Lead.' }`) })
    write(join(app(), 'scout'), { 'profile.ts': profileTs(`{ prompt: 'Scout.' }`) })
  })

  it('lists them after yours, as the app\'s: trusted, and hidden quietly by one of yours of their name that extends them', async () => {
    const { peer, close } = await open(home, undefined, app())
    expect((await peer.call<ProfileInfo[]>('profile.list', { cwd: project })).map((p) => `${p.scope}:${p.name}:${p.allowed}`)).toEqual(['app:lead:true', 'app:scout:true'])
    const thread = await peer.call<ThreadInfo>('thread.start', { cwd: project, profile: 'lead', prompt: 'hi' })
    expect(thread.profile).toEqual({ scope: 'app', name: 'lead', dir: join(app(), 'lead') })
    await done(peer, thread.id)
    expect((await agentOf(peer, thread.id)).instructions).toBe('Lead.')

    write(join(home, 'profiles', 'lead'), { 'profile.ts': profileTs(`{ extends: 'app:lead', prompt: 'Mine.' }`) })
    const listed = await peer.call<ProfileInfo[]>('profile.list', { cwd: project })
    expect(listed.map((p) => `${p.scope}:${p.name}`)).toEqual(['user:lead', 'app:scout'])
    // No word of shadowing: that's how one makes the app's their own.
    expect(listed.every((p) => !p.problems)).toBe(true)
    expect((await peer.call<ProfileInfo[]>('profile.list', { user: true })).filter((p) => p.problems)).toEqual([])
    const mine = await peer.call<ThreadInfo>('thread.start', { cwd: project, profile: 'lead', prompt: 'hi' })
    expect(mine.profile).toMatchObject({ scope: 'user', name: 'lead' })
    await done(peer, mine.id)
    expect((await agentOf(peer, mine.id)).instructions).toBe('Lead.\n\nMine.')
    await close()
  })

  it("takes extends: 'app:<name>' from a project's profile too, and only the app's for it", async () => {
    write(join(home, 'profiles', 'scout'), { 'profile.ts': profileTs(`{ prompt: 'My scout.' }`) })
    write(join(project, '.superego', 'profiles', 'default'), { 'profile.ts': profileTs(`{ extends: 'app:scout', prompt: 'Acme.' }`) })
    const { peer, close } = await open(home, undefined, app())
    await peer.call('profile.allow', { cwd: project })
    const thread = await peer.call<ThreadInfo>('thread.start', { cwd: project, prompt: 'hi' })
    await done(peer, thread.id)
    expect((await agentOf(peer, thread.id)).instructions).toBe('Scout.\n\nAcme.')
    write(join(project, '.superego', 'profiles', 'default'), { 'profile.ts': profileTs(`{ extends: 'app:nope' }`) })
    await peer.call('profile.allow', { cwd: project })
    await expect(peer.call('profile.reload', { cwd: project })).rejects.toThrow("No app's profile nope to extend")
    await close()
  })

  it('may be the default for new threads', async () => {
    const { peer, close } = await open(home, undefined, app())
    await peer.call('settings.set', { key: 'profile.default', value: 'scout' })
    const thread = await peer.call<ThreadInfo>('thread.start', { cwd: project })
    expect(thread.profile).toMatchObject({ scope: 'app', name: 'scout' })
    await close()
  })

  it('finds a thread\'s again by name once an update moved them, though the old folder is still there, and says nothing of it', async () => {
    const first = await open(home, undefined, app())
    const thread = await first.peer.call<ThreadInfo>('thread.start', { cwd: project, profile: 'lead', prompt: 'hi' })
    await done(first.peer, thread.id)
    await first.close()
    const updated = join(dir, 'app-2', 'profiles')
    write(join(updated, 'lead'), { 'profile.ts': profileTs(`{ prompt: 'Lead, updated.' }`) })
    const { peer, close } = await open(home, undefined, updated)
    await peer.call('thread.send', { thread: thread.id, text: 'again' })
    await done(peer, thread.id)
    expect((await threadOf(peer, thread.id)).profile).toEqual({ scope: 'app', name: 'lead', dir: join(updated, 'lead') })
    expect((await agentOf(peer, thread.id)).instructions).toBe('Lead, updated.')
    expect(await notes(peer, thread.id)).toEqual([])
    await close()
  })

  it("names its threads' profile (archived ones too) and serves its UI where this build has it, once the old build is gone", async () => {
    write(join(app(), 'lead'), { 'profile.ts': profileTs(`{ ui: ['./board.ts'] }`), 'board.ts': 'export default {}\n' })
    const first = await open(home, undefined, app())
    const live = await first.peer.call<ThreadInfo>('thread.start', { cwd: project, profile: 'lead' })
    const archived = await first.peer.call<ThreadInfo>('thread.start', { cwd: project, profile: 'lead' })
    await first.peer.call('thread.archive', { thread: archived.id })
    await first.close()
    const old = live.profile!
    const updated = join(dir, 'app-2', 'profiles')
    write(join(updated, 'lead'), { 'profile.ts': profileTs(`{ ui: ['./board.ts'] }`), 'board.ts': 'export default {}\n' })
    await rm(join(dir, 'app'), { recursive: true })
    const { peer, close } = await open(home, undefined, updated)
    const now = { scope: 'app', name: 'lead', dir: join(updated, 'lead') }
    expect((await threadOf(peer, live.id)).profile).toEqual(now)
    expect((await peer.call<ThreadInfo[]>('thread.list', { archived: true })).find((t) => t.id === archived.id)?.profile).toEqual(now)
    // A window that still names the old folder is served the app's of that name, as it is now.
    expect(await peer.call('profile.ui', old)).toMatchObject({ entries: [{ dir: now.dir, path: './board.ts', scope: 'app:lead' }] })
    expect(await peer.call('profile.module', { ...old, path: 'board.ts' })).toMatchObject({ code: expect.stringContaining('export default') })
    await close()
  })
})

it('refuses a chain of extends that comes back round, spelled out', async () => {
  const profileTs = (spec: string) => `import { defineProfile } from 'superego'\nexport default defineProfile(${spec})\n`
  write(join(home, 'profiles', 'a'), { 'profile.ts': profileTs(`{ extends: 'user:b' }`) })
  write(join(home, 'profiles', 'b'), { 'profile.ts': profileTs(`{ extends: 'user:c' }`) })
  write(join(home, 'profiles', 'c'), { 'profile.ts': profileTs(`{ extends: 'user:a' }`) })
  const { peer, close } = await open()
  await expect(peer.call('thread.start', { cwd: project, profile: 'a' })).rejects.toThrow('Profile a extends itself, through user:a → user:b → user:c → user:a')
  write(join(home, 'profiles', 'c'), { 'profile.ts': profileTs(`{ extends: 'user:c' }`) })
  await expect(peer.call('thread.start', { cwd: project, profile: 'c' })).rejects.toThrow('Profile c extends itself')
  await close()
})

it("carries the UI of the profile it extends: each entry served from its own profile's folder", async () => {
  const base = join(home, 'profiles', 'base')
  const lead = join(home, 'profiles', 'lead')
  write(base, {
    'profile.ts': `import { defineProfile } from 'superego'\nexport default defineProfile({ ui: ['./board.ts'] })\n`,
    'board.ts': `import { size } from './shared.ts'\nexport default { name: 'board', setup() {} }\n`,
    'shared.ts': `export const size: number = 1\n`,
  })
  write(lead, {
    'profile.ts': `import { defineProfile } from 'superego'\nexport default defineProfile({ extends: 'user:base', ui: ['./ui.ts'] })\n`,
    'ui.ts': `export default { name: 'lead-ui', setup() {} }\n`,
  })
  const { peer, close } = await open()
  const ref = { scope: 'user', name: 'lead', dir: lead }
  const said = await peer.call<{ hash: string; entries: unknown[] }>('profile.ui', ref)
  expect(said.entries).toEqual([{ dir: base, path: './board.ts' }, { dir: lead, path: './ui.ts' }])
  // The base's modules, from the base's folder, the files it imports too: no symlink needed.
  expect(await peer.call('profile.module', { ...ref, from: base, path: 'shared.ts' })).toMatchObject({ path: 'shared.ts', code: expect.stringContaining('export const size') })
  // Not a folder that's no part of it.
  write(join(home, 'profiles', 'other'), { 'profile.ts': `import { defineProfile } from 'superego'\nexport default defineProfile({ ui: ['./x.ts'] })\n`, 'x.ts': '' })
  await expect(peer.call('profile.module', { ...ref, from: join(home, 'profiles', 'other'), path: 'x.ts' })).rejects.toMatchObject({ kind: 'invalid' })
  // A change in the base's UI is a change in its own.
  write(base, { 'shared.ts': `export const size: number = 2\n` })
  expect((await peer.call<{ hash: string }>('profile.ui', ref)).hash).not.toBe(said.hash)
  await close()
})

it("keeps the test shim for 'superego' in step with the SDK", async () => {
  const { SDK_EXPORTS } = await import('../src/profiles.ts')
  const shim = await import('../src/sdk-shim.ts')
  expect(Object.keys(shim).filter((key) => key !== 'default').sort()).toEqual([...SDK_EXPORTS].sort())
  // And with the stable surface authors' types resolve against: what profiles get at run time is exactly that.
  const sdk = await import('../src/sdk.ts')
  expect(Object.keys(sdk).sort()).toEqual([...SDK_EXPORTS].sort())
})

it("serves a profile's UI modules, types stripped, only from inside it and only once allowed", async () => {
  const profile = join(project, '.superego', 'profiles', 'default')
  write(profile, {
    'profile.ts': `import { defineProfile } from 'superego'\nexport default defineProfile({ ui: ['./ui/badge.ts'] })\n`,
    'ui/badge.ts': `import { defineUiExtension, h } from 'superego/ui'\nimport { label } from './label.ts'\nconst n: number = 1\nexport default defineUiExtension({ name: 'badge', setup(superego) { superego.slot('header.chips', () => h('span', null, label)) } })\n`,
    'ui/label.ts': `export const label: string = 'Acme'\n`,
  })
  const { peer, close } = await open()
  const ref = { scope: 'project', name: 'default', dir: profile }
  await expect(peer.call('profile.ui', ref)).rejects.toMatchObject({ kind: 'profile_not_allowed' })
  await peer.call('profile.allow', { cwd: project })
  expect(await peer.call('profile.ui', ref)).toMatchObject({ entries: [{ dir: profile, path: './ui/badge.ts' }] })
  // A ref as profile.list gives it, a source's name included, is taken as it is.
  expect(await peer.call('profile.ui', { ...ref, source: 'git:example.com/me/profiles' })).toMatchObject({ entries: [{ dir: profile, path: './ui/badge.ts' }] })
  const badge = await peer.call<{ path: string; code: string }>('profile.module', { ...ref, from: profile, path: 'ui/badge' })
  expect(badge.path).toBe('ui/badge.ts')
  // A window without `profile-ui-extends` names no folder: the profile's own.
  expect(await peer.call('profile.module', { ...ref, path: 'ui/badge' })).toEqual(badge)
  expect(badge.code).not.toContain(': number')
  expect(badge.code).toContain(`from './label.ts'`)
  await expect(peer.call('profile.module', { ...ref, from: profile, path: '../../../src/secret.ts' })).rejects.toMatchObject({ kind: 'invalid' })
  // Nor from another folder than its own (or one it extends).
  await expect(peer.call('profile.module', { ...ref, from: join(project, 'src'), path: 'secret.ts' })).rejects.toMatchObject({ kind: 'invalid' })
  await expect(peer.call('profile.ui', { ...ref, dir: join(project, 'src') })).rejects.toMatchObject({ kind: 'not_found' })
  await close()
})

it("leaves out a UI file that can't load, saying why where the profile is listed, and serves the rest", async () => {
  const chief = join(home, 'profiles', 'chief')
  write(join(home, 'profiles', 'default'), {
    'profile.ts': `import { defineProfile } from 'superego'\nexport default defineProfile({})\n`,
    'run/ui.tsx': `import { defineUiExtension } from 'superego/ui'\nexport default defineUiExtension({ name: 'run', setup() {} })\n`,
  })
  write(chief, {
    'profile.ts': `import { defineProfile } from 'superego'\nexport default defineProfile({ ui: ['../default/run/ui.tsx', './gone.tsx', './broken.tsx', './npm.ts', './missing-import.ts', './ok.tsx'] })\n`,
    'broken.tsx': `export default <div>{</div>\n`,
    'npm.ts': `import lodash from 'lodash'\nexport default lodash\n`,
    'missing-import.ts': `export { x } from './nowhere.ts'\n`,
    'ok.tsx': `import { defineUiExtension } from 'superego/ui'\nexport default defineUiExtension({ name: 'ok', setup() {} })\n`,
  })
  const { peer, close } = await open()
  const ref = { scope: 'user', name: 'chief', dir: chief }
  // The profile runs: a UI file that doesn't compile takes none of it down.
  const thread = await peer.call<ThreadInfo>('thread.start', { cwd: project, profile: 'chief', prompt: 'hi' })
  await done(peer, thread.id)
  expect(await peer.call('profile.ui', ref)).toMatchObject({ entries: [{ dir: chief, path: './ok.tsx' }] })
  const problems = [
    "ui: ../default/run/ui.tsx is outside its folder: list a file of its own that imports it (export { default } from '../default/run/ui.tsx')",
    "ui: ./gone.tsx doesn't exist",
    'ui: broken.tsx doesn\'t compile: Unexpected token, expected "," (1:23)',
    expect.stringMatching(/^ui: npm\.ts imports 'lodash': a profile's UI imports 'react'/),
    "ui: missing-import.ts imports './nowhere.ts', which is no file",
  ]
  const listed = await peer.call<ProfileInfo[]>('profile.list', { cwd: project })
  expect(listed.find((p) => p.name === 'chief')?.problems).toEqual(problems)
  // `superego extensions` and `extension reload` say so too.
  const report = await peer.call<ExtensionsReport>('extension.inspect', {})
  expect(report.profiles.find((p) => p.name === 'chief')).toMatchObject({ state: 'loaded', problems })
  expect(await peer.call('action.run', { id: 'profile.reload', params: { cwd: project, name: 'chief' } })).toMatchObject({ name: 'chief', problems })
  // Settings → Agents & Profiles.
  expect(await describeProfile(ref as ProfileRef, [{ dir: join(home, 'profiles') }], new Allowances(home), new Map())).toMatchObject({ name: 'chief', problems })
  await close()
})

it("serves a file from outside the profile's folder that its UI imports, and none it doesn't", async () => {
  const chief = join(home, 'profiles', 'chief')
  write(join(home, 'profiles', 'default'), {
    'profile.ts': `import { defineProfile } from 'superego'\nexport default defineProfile({})\n`,
    'run/ui.tsx': `import { defineUiExtension } from 'superego/ui'\nimport { label } from './label.ts'\nexport default defineUiExtension({ name: 'run', setup() { void label } })\n`,
    'run/label.ts': `export const label: string = 'run'\n`,
    'secret.ts': `export const secret = 1\n`,
  })
  write(chief, {
    'profile.ts': `import { defineProfile } from 'superego'\nexport default defineProfile({ ui: ['./ui.tsx'] })\n`,
    'ui.tsx': `export { default } from '../default/run/ui.tsx'\n`,
  })
  const { peer, close } = await open()
  const ref = { scope: 'user', name: 'chief', dir: chief }
  const listed = await peer.call<ProfileInfo[]>('profile.list', { cwd: project })
  expect(listed.find((p) => p.name === 'chief')?.problems).toBeUndefined()
  expect(await peer.call('profile.ui', ref)).toMatchObject({ entries: [{ dir: chief, path: './ui.tsx' }] })
  // Each by its path from the profile's folder, as the window asks: the files it imports, and those they import.
  expect(await peer.call('profile.module', { ...ref, from: chief, path: '../default/run/ui.tsx' })).toMatchObject({ path: '../default/run/ui.tsx', code: expect.stringContaining('defineUiExtension') })
  expect(await peer.call('profile.module', { ...ref, from: chief, path: '../default/run/label.ts' })).toMatchObject({ code: expect.not.stringContaining(': string') })
  // Nothing else from outside it: there or not, the same refusal.
  await expect(peer.call('profile.module', { ...ref, from: chief, path: '../default/secret.ts' })).rejects.toMatchObject({ kind: 'invalid', message: expect.stringMatching(/its UI doesn't import it/) })
  await expect(peer.call('profile.module', { ...ref, from: chief, path: '../default/nothing.ts' })).rejects.toMatchObject({ kind: 'invalid', message: expect.stringMatching(/its UI doesn't import it/) })
  await close()
})

it("asks again for a project's profile whose UI imports a file from outside its folder that changed", async () => {
  write(project, { 'tools/ui-helper.ts': `export const label = 'one'\n` })
  const support = join(project, '.superego', 'profiles', 'support')
  write(support, {
    'profile.ts': `import { defineProfile } from 'superego'\nexport default defineProfile({ ui: ['./ui.tsx'] })\n`,
    'ui.tsx': `import { defineUiExtension } from 'superego/ui'\nimport { label } from '../../../tools/ui-helper.ts'\nexport default defineUiExtension({ name: 'support', setup() { void label } })\n`,
  })
  const { peer, close } = await open()
  const ref = { scope: 'project', name: 'support', dir: support }
  await peer.call('profile.allow', { cwd: project, name: 'support' })
  expect(await peer.call('profile.module', { ...ref, from: support, path: '../../../tools/ui-helper.ts' })).toMatchObject({ code: expect.stringContaining("'one'") })
  write(project, { 'tools/ui-helper.ts': `export const label = 'two'\n` })
  await expect(peer.call('profile.module', { ...ref, from: support, path: '../../../tools/ui-helper.ts' })).rejects.toMatchObject({ kind: 'profile_not_allowed' })
  await close()
})

it("compiles a profile's UI written in TSX to calls into the window's React", async () => {
  write(join(home, 'profiles', 'default'), {
    'profile.ts': `import { defineProfile } from 'superego'\nexport default defineProfile({ ui: ['./ui/badge.tsx'] })\n`,
    'ui/badge.tsx': `import { defineUiExtension } from 'superego/ui'\nconst label: string = 'Acme'\nexport default defineUiExtension({ name: 'badge', setup(superego) { superego.slot('header.chips', () => <span className="badge">{label}</span>) } })\n`,
  })
  const { peer, close } = await open()
  const ref = { scope: 'user', name: 'default', dir: join(home, 'profiles', 'default') }
  const badge = await peer.call<{ path: string; code: string }>('profile.module', { ...ref, from: ref.dir, path: 'ui/badge' })
  expect(badge.path).toBe('ui/badge.tsx')
  expect(badge.code).toContain('react/jsx-runtime')
  expect(badge.code).not.toContain('<span')
  expect(badge.code).not.toContain(': string')
  await close()
})

it("sets up a profile's daemon halves (actions, values, tools of their own) and tears them down when it changes", async () => {
  const profile = join(home, 'profiles', 'default')
  const extension = (answer: string) => `import { defineDaemonExtension, defineAction, defineExtension, defineTool, obj, str } from 'superego'
export default defineDaemonExtension({
  name: 'vault',
  setup(superego) {
    const count = superego.value('vault.count', 0)
    superego.action(defineAction({ id: 'vault.answer', title: 'Answer', params: obj({ id: str() }), async run({ id }) {
      const thread = (await superego.threads.list()).find((s) => s.id === id)
      count.update((n) => n + 1)
      return { answer: '${answer}', cwd: thread.cwd }
    } }))
    superego.agent(defineExtension({ name: 'notes', tools: [defineTool({ name: 'note', description: 'A note.', parameters: obj({}), async execute() { return { output: [{ type: 'text', text: 'hi' }] } } })] }))
  },
})
`
  write(profile, { 'profile.ts': `import { defineProfile } from 'superego'\nexport default defineProfile({ extensions: ['./vault.ts'] })\n`, 'vault.ts': extension('one') })
  const { peer, close } = await open()
  const thread = await peer.call<ThreadInfo>('thread.start', { cwd: project, prompt: 'hi' })
  await done(peer, thread.id)
  expect(await peer.call('action.run', { id: 'vault.answer', params: { id: thread.id } })).toEqual({ answer: 'one', cwd: project })
  expect((await peer.call<{ value: number }>('value.watch', { key: 'vault.count' })).value).toBe(1)
  expect((await agentOf(peer, thread.id)).extensions).toContain('user:default/notes')
  // Unchanged, it isn't set up again for the next turn: its value stays.
  await peer.call('thread.send', { thread: thread.id, text: 'once more' })
  await done(peer, thread.id)
  expect((await peer.call<{ value: number }>('value.watch', { key: 'vault.count' })).value).toBe(1)
  // Changed: the old action goes, the new one answers.
  write(profile, { 'vault.ts': extension('two') })
  await peer.call('thread.send', { thread: thread.id, text: 'again' })
  expect(await peer.call('action.run', { id: 'vault.answer', params: { id: thread.id } })).toMatchObject({ answer: 'two' })
  await close()
})

it("refuses a profile's extension the pages (driving one, or ending the user's take-over of one), and a provider's key it didn't declare", async () => {
  const profile = join(home, 'profiles', 'default')
  write(profile, {
    'profile.ts': `import { defineProfile } from 'superego'\nexport default defineProfile({ extensions: ['./pages.ts'] })\n`,
    'pages.ts': `import { defineDaemonExtension, defineAction, obj, str } from 'superego'
export default defineDaemonExtension({
  name: 'pager',
  setup(superego) {
    const said = (work) => work.then(() => 'done', (error) => error.message)
    superego.action(defineAction({ id: 'pager.try', title: 'Try', params: obj({ id: str() }), async run({ id }) {
      return { attach: await said(superego.pages.attach({ thread: id, pane: 'p1' })), handBack: await said(superego.pages.handBack(id)), key: await said(superego.providerKey('openai')) }
    } }))
  },
})
`,
  })
  const { peer, close } = await open()
  const thread = await peer.call<ThreadInfo>('thread.start', { cwd: project, prompt: 'hi' })
  await done(peer, thread.id)
  expect(await peer.call('action.run', { id: 'pager.try', params: { id: thread.id } })).toEqual({
    attach: "Extension pager: only a bundled extension drives pages, not a profile's",
    handBack: "Extension pager: only a bundled extension drives pages, not a profile's",
    key: "Extension pager reads only the keys it declares: add 'openai' to its providerKeys",
  })
  await close()
})

it("undoes a profile's actions when a later part of it fails, so it loads once fixed", async () => {
  const profile = join(home, 'profiles', 'default')
  // Its action registers, then its agent part fails to install (a section key pi refuses).
  const extension = (key: string) => `import { defineDaemonExtension, defineAction, defineExtension, obj, section } from 'superego'
export default defineDaemonExtension({
  name: 'vault',
  setup(superego) {
    superego.action(defineAction({ id: 'vault.ping', title: 'Ping', params: obj({}), async run() { return 'pong' } }))
    superego.agent(defineExtension({ name: 'notes', sections: [section('${key}', () => 'notes')] }))
  },
})
`
  write(profile, { 'profile.ts': `import { defineProfile } from 'superego'\nexport default defineProfile({ extensions: ['./vault.ts'] })\n`, 'vault.ts': extension('Not A Key') })
  const { peer, close } = await open()
  await expect(peer.call('thread.start', { cwd: project })).rejects.toThrow(/[Ss]ection key/)
  write(profile, { 'vault.ts': extension('notes') })
  await peer.call<ThreadInfo>('thread.start', { cwd: project })
  expect(await peer.call('action.run', { id: 'vault.ping', params: {} })).toBe('pong')
  await close()
})

/** A tool that waits for the file `gate`, once it wrote `started`: a run that stays in it until let go. */
const slowTool = (started: string, gate: string) => `defineTool({
    name: 'slow_tool', description: 'Waits.', parameters: obj({}), replay: 'safe',
    async execute(_args, _api, context) {
      writeFileSync(${JSON.stringify(started)}, '')
      while (!existsSync(${JSON.stringify(gate)})) {
        if (context.abortSignal?.aborted) throw new Error('stopped')
        await new Promise((r) => setTimeout(r, 20))
      }
      return { output: [{ type: 'text', text: 'slow done' }] }
    },
  })`

const openSlow = () => openCalling('slow_tool', {})

/** A daemon whose model calls one tool, then answers. */
async function openCalling(name: string, args: Record<string, string>) {
  const recording = join(dir, 'call.jsonl')
  const turn = (message: unknown) => JSON.stringify({ at: 0, provider: 'x', model: 'x', message }) + '\n'
  writeFileSync(recording, turn({ role: 'assistant', content: [{ type: 'toolCall', id: 'slow-1', name, arguments: args }], stopReason: 'toolUse' })
    + turn({ role: 'assistant', content: [{ type: 'text', text: 'All done.' }], stopReason: 'stop' }))
  process.env.SUPEREGO_MODEL = 'replay:' + recording
  process.env.SUPEREGO_REPLAY_SPEED = '0'
  const daemon = await openDaemon({ app: SUPEREGO, dataDir: home, defaultCwd: dir })
  const server = await listen(daemon, join(home, 'superego.sock'))
  const { peer, socket } = await connectSocket(join(home, 'superego.sock'))
  await peer.call('hello', { client: 'test', version: PROTOCOL_VERSION })
  return { peer, close: async () => { socket.destroy(); server.close(); await daemon.close(); delete process.env.SUPEREGO_REPLAY_SPEED } }
}

/** The tool results in a thread's transcript. */
async function toolResults(peer: RpcPeer, id: string) {
  const { value } = await peer.call<{ value: { entries: { model?: { role?: string; content?: { text?: string }[]; isError?: boolean }[] }[] } }>('thread.watch', { thread: id })
  return value.entries.map((e) => e.model?.[0]).filter((m) => m?.role === 'toolResult')
}

it("resumes a run interrupted in a profile's tool with that tool, after a restart", async () => {
  const profile = join(home, 'profiles', 'default')
  const gate = join(dir, 'gate')
  const started = join(dir, 'started')
  write(profile, {
    'profile.ts': `import { defineProfile } from 'superego'\nexport default defineProfile({ extensions: ['./slow.ts'] })\n`,
    'slow.ts': `import { defineExtension, defineTool, obj } from 'superego'
import { existsSync, writeFileSync } from 'node:fs'
export default defineExtension({ name: 'slow', tools: [${slowTool(started, gate)}] })
`,
  })
  const first = await openSlow()
  const thread = await first.peer.call<ThreadInfo>('thread.start', { cwd: project, prompt: 'go' })
  await until(async () => existsSync(started))
  await first.close()
  writeFileSync(gate, '')
  const second = await openSlow()
  await done(second.peer, thread.id)
  expect((await toolResults(second.peer, thread.id))[0]).toMatchObject({ isError: false, content: [{ text: 'slow done' }] })
  await second.close()
})

it('ends a run interrupted in a profile that no longer loads, rather than not starting', async () => {
  const profile = join(home, 'profiles', 'default')
  const gate = join(dir, 'gate')
  const started = join(dir, 'started')
  write(profile, {
    'profile.ts': `import { defineProfile } from 'superego'\nexport default defineProfile({ extensions: ['./slow.ts'] })\n`,
    'slow.ts': `import { defineExtension, defineTool, obj } from 'superego'
import { existsSync, writeFileSync } from 'node:fs'
export default defineExtension({ name: 'slow', tools: [${slowTool(started, gate)}] })
`,
  })
  const first = await openSlow()
  const thread = await first.peer.call<ThreadInfo>('thread.start', { cwd: project, prompt: 'go' })
  await until(async () => existsSync(started))
  await first.close()
  write(profile, { 'slow.ts': `throw new Error('broken')\n` })
  const second = await openSlow()
  await until(async () => (await second.peer.call<ThreadInfo[]>('thread.list', {}))[0]!.status.state !== 'working')
  expect((await toolResults(second.peer, thread.id)).some((r) => r?.content?.[0]?.text === 'slow done')).toBe(false)
  await second.close()
})

it('sends a waiting follow-up now: the same message steers, going in after the step, the agent not stopped', async () => {
  const profile = join(home, 'profiles', 'default')
  const gate = join(dir, 'gate')
  const started = join(dir, 'started')
  write(profile, {
    'profile.ts': `import { defineProfile } from 'superego'\nexport default defineProfile({ extensions: ['./slow.ts'] })\n`,
    'slow.ts': `import { defineExtension, defineTool, obj } from 'superego'
import { existsSync, writeFileSync } from 'node:fs'
export default defineExtension({ name: 'slow', tools: [${slowTool(started, gate)}] })
`,
  })
  const { peer, close } = await openSlow()
  const { id } = await peer.call<ThreadInfo>('thread.start', { cwd: project, prompt: 'go' })
  await until(async () => existsSync(started))
  const submit = async (text: string) => (await peer.call<{ submission: string }>('thread.send', { thread: id, text, whenBusy: 'followUp' })).submission
  const now = await submit('now please')
  const later = await submit('later please')
  const gone = await submit('never mind')
  expect(await peer.call('thread.steer', { thread: id, submission: now })).toEqual({ status: 'steers' })
  // Taken back first: nothing to send; the words given back to write again, once.
  expect(await peer.call('thread.withdraw', { thread: id, submission: gone })).toEqual({ status: 'withdrawn', returned: { content: 'never mind', attachments: [] } })
  expect(await peer.call('thread.withdraw', { thread: id, submission: gone })).toEqual({ status: 'settled' })
  expect(await peer.call('thread.steer', { thread: id, submission: gone })).toEqual({ status: 'settled' })
  await expect(peer.call('thread.withdraw', { thread: id, submission: '999999' })).rejects.toMatchObject({ kind: 'not_found' })
  await expect(peer.call('thread.steer', { thread: id, submission: '999999' })).rejects.toMatchObject({ kind: 'not_found' })
  const inbox = async () => ((await peer.call<{ value: { docs: Record<string, unknown> } }>('thread.watch', { thread: id })).value.docs['pi.inbox'] as { items: { id: number; mode: string }[] }).items
  expect((await inbox()).map(({ id, mode }) => ({ id: String(id), mode }))).toEqual([{ id: now, mode: 'steer' }, { id: later, mode: 'followUp' }])

  writeFileSync(gate, '')
  await done(peer, id)
  const { value } = await peer.call<{ value: { entries: unknown[] } }>('thread.watch', { thread: id })
  const at = (text: string) => value.entries.findIndex((e) => JSON.stringify(e).includes(text))
  // In after the step, before the turn's answer; the follow-up after it, as before.
  const step = at('slow done')
  expect([at('now please'), at('All done.'), at('later please'), at('Replay finished')]).toEqual([step + 1, step + 2, step + 3, step + 4])
  expect(at('never mind')).toBe(-1)
  // Gone in already, it stays as it went.
  expect((await peer.call<{ status: string }>('thread.steer', { thread: id, submission: now })).status).not.toBe('steers')
  expect((await peer.call<{ status: string }>('thread.withdraw', { thread: id, submission: later })).status).not.toBe('withdrawn')
  await close()
})

it('signals each automatic refusal once under a run, but every explicit reload', async () => {
  const profile = join(project, '.superego/profiles/default')
  const gate = join(dir, 'gate')
  const started = join(dir, 'started')
  write(profile, {
    'profile.ts': `export default { extensions: ['./slow.ts'] }`,
    'slow.ts': `import { defineExtension, defineTool, obj } from 'superego'
import { existsSync, writeFileSync } from 'node:fs'
export default defineExtension({ name: 'slow', tools: [${slowTool(started, gate)}] })`,
  })
  const { peer, close } = await openSlow()
  const ref = { scope: 'project', name: 'default', dir: profile }
  const params = { cwd: project, name: ref.name }
  const changed = async () => (await peer.call<{ value: { revision: number; error?: string } }>('value.watch', { key: PROFILE_CHANGED })).value
  try {
    await peer.call('profile.allow', params)
    const thread = await peer.call<ThreadInfo>('thread.start', { cwd: project, prompt: 'go' })
    await until(() => existsSync(started))
    write(profile, { 'change.txt': 'one' })
    for (const kind of ['profile_not_allowed', 'busy']) {
      const previous = await changed()
      const fetch = () => expect(peer.call('profile.ui', ref)).rejects.toMatchObject({ kind })
      await fetch()
      const first = await changed()
      expect(first).toMatchObject({ dir: profile, error: expect.any(String) })
      expect(first).not.toEqual(previous)
      await fetch()
      expect(await changed()).toEqual(first)
      for (let i = 1; i <= 2; i++) {
        await expect(peer.call('profile.reload', params)).rejects.toMatchObject({ kind })
        await fetch()
        expect(await changed()).toEqual({ ...first, revision: first.revision + i })
      }
      if (kind === 'profile_not_allowed') await peer.call('profile.allow', params)
    }
    writeFileSync(gate, '')
    await done(peer, thread.id)
    await peer.call('profile.ui', ref)
    expect((await changed()).error).toBeUndefined()
    const { revision } = await changed()
    await peer.call('profile.reload', params)
    await peer.call('profile.reload', params)
    expect((await changed()).revision).toBe(revision + 2)
  } finally { writeFileSync(gate, ''); await close() }
})

it("doesn't load a profile again under a run: a change waits for the run to end", async () => {
  const profile = join(home, 'profiles', 'default')
  const gate = join(dir, 'gate')
  const started = join(dir, 'started')
  const slow = (version: string) => `import { defineDaemonExtension, defineAction, defineExtension, defineTool, obj } from 'superego'
import { existsSync, writeFileSync } from 'node:fs'
export default defineDaemonExtension({
  name: 'slow',
  setup(superego) {
    superego.action(defineAction({ id: 'slow.version', title: 'Version', params: obj({}), async run() { return '${version}' } }))
    superego.agent(defineExtension({ name: 'slow', tools: [${slowTool(started, gate)}] }))
  },
})
`
  write(profile, { 'profile.ts': `import { defineProfile } from 'superego'\nexport default defineProfile({ extensions: ['./slow.ts'] })\n`, 'slow.ts': slow('one') })
  const { peer, close } = await openSlow()
  const thread = await peer.call<ThreadInfo>('thread.start', { cwd: project, prompt: 'go' })
  await until(async () => existsSync(started))
  write(profile, { 'slow.ts': slow('two') })
  const ref = { scope: 'user', name: 'default', dir: profile }
  await peer.call('profile.ui', ref)
  await expect(peer.call('profile.reload', { cwd: project })).rejects.toMatchObject({ kind: 'busy' })
  expect(await peer.call('action.run', { id: 'slow.version', params: {} })).toBe('one')
  writeFileSync(gate, '')
  await done(peer, thread.id)
  expect((await toolResults(peer, thread.id))[0]).toMatchObject({ isError: false, content: [{ text: 'slow done' }] })
  await peer.call('profile.ui', ref)
  expect(await peer.call('action.run', { id: 'slow.version', params: {} })).toBe('two')
  await close()
})

it("owns everything a profile's daemon half registers: settings, values and its name, undone on reload", async () => {
  const profile = join(home, 'profiles', 'default')
  const extension = (title: string) => `import { defineDaemonExtension } from 'superego'
export default defineDaemonExtension({
  name: 'vault',
  setup(superego) {
    superego.settings.register({ id: 'vault', title: '${title}', settings: [{ key: 'vault.path', title: 'Path', default: '~/notes', type: { type: 'string' } }] })
    superego.value('vault.status', '${title}')
  },
})
`
  write(profile, { 'profile.ts': `import { defineProfile } from 'superego'\nexport default defineProfile({ extensions: ['./vault.ts'] })\n`, 'vault.ts': extension('Vault') })
  const { peer, close } = await open()
  // Watched before anything publishes it: it waits, then takes the value.
  const watched = await peer.call<{ sub: string; value: unknown }>('value.watch', { key: 'vault.status' })
  expect(watched.value).toBeNull()
  const changes: unknown[] = []
  peer.on('value.changed', (params: { sub: string; value: unknown }) => { if (params.sub === watched.sub) changes.push(params.value) })
  const thread = await peer.call<ThreadInfo>('thread.start', { cwd: project, prompt: 'hi' })
  await done(peer, thread.id)
  await until(async () => changes.includes('Vault'))
  const sections = async () => (await peer.call<{ value: { sections: { id: string; title: string }[] } }>('settings.watch', {})).value.sections
  expect((await sections()).find((s) => s.id === 'vault')?.title).toBe('Vault')
  // Changed: its section is replaced, not registered twice.
  write(profile, { 'vault.ts': extension('Notes') })
  await peer.call('thread.send', { thread: thread.id, text: 'again' })
  await done(peer, thread.id)
  expect((await sections()).filter((s) => s.id === 'vault').map((s) => s.title)).toEqual(['Notes'])
  await until(async () => changes.includes('Notes'))
  // Its name is announced to clients that say hello now.
  const hello = await peer.call<Hello>('hello', { client: 'test', version: PROTOCOL_VERSION })
  expect(hello.extensions.map((e) => e.name)).toContain('vault')
  await close()
})

it("refuses a profile's extension that takes a name already in use, or settings outside its name", async () => {
  const profile = join(home, 'profiles', 'default')
  write(profile, {
    'profile.ts': `import { defineProfile } from 'superego'\nexport default defineProfile({ extensions: ['./a.ts', './b.ts'] })\n`,
    'a.ts': `import { defineDaemonExtension } from 'superego'\nexport default defineDaemonExtension({ name: 'twin', setup() {} })\n`,
    'b.ts': `import { defineDaemonExtension } from 'superego'\nexport default defineDaemonExtension({ name: 'twin', setup() {} })\n`,
  })
  const { peer, close } = await open()
  await expect(peer.call('thread.start', { cwd: project })).rejects.toThrow(/already set up/)
  write(profile, {
    'profile.ts': `import { defineProfile } from 'superego'\nexport default defineProfile({ extensions: ['./a.ts'] })\n`,
    'a.ts': `import { defineDaemonExtension } from 'superego'\nexport default defineDaemonExtension({ name: 'twin', setup(superego) { superego.settings.register({ id: 'agent', title: 'Mine', settings: [] }) } })\n`,
  })
  await expect(peer.call('thread.start', { cwd: project })).rejects.toThrow(/must name its settings/)
  await close()
})

it("tells clients what a profile's threads go without, and its agent goes without their parts", async () => {
  write(join(home, 'profiles', 'default'), {
    'profile.ts': `import { defineProfile } from 'superego'\nexport default defineProfile({ without: ['panes', 'agents-md'] })\n`,
  })
  const { peer, close } = await open()
  const thread = await peer.call<ThreadInfo>('thread.start', { cwd: project, prompt: 'hi' })
  await done(peer, thread.id)
  expect((await peer.call<ThreadInfo[]>('thread.list', {})).find((t) => t.id === thread.id)?.without).toEqual(['agents-md', 'panes'])
  const agent = await agentOf(peer, thread.id)
  expect(agent.extensions).not.toContain('panes')
  expect(agent.extensions).not.toContain('agents-md')
  expect(agent.extensions).toContain('coding-tools')
  await close()
})

it("takes the without of the nearest profile that says one: a profile extending another can bring back what it left out", async () => {
  const profileTs = (spec: string) => `import { defineProfile } from 'superego'\nexport default defineProfile(${spec})\n`
  write(join(home, 'profiles', 'base'), { 'profile.ts': profileTs(`{ without: ['panes'] }`) })
  write(join(home, 'profiles', 'same'), { 'profile.ts': profileTs(`{ extends: 'user:base' }`) })
  write(join(home, 'profiles', 'back'), { 'profile.ts': profileTs(`{ extends: 'user:base', without: [] }`) })
  write(join(home, 'profiles', 'other'), { 'profile.ts': profileTs(`{ extends: 'user:base', without: ['agents-md'] }`) })
  const { peer, close } = await open()
  const without = async (profile: string) => {
    const thread = await peer.call<ThreadInfo>('thread.start', { cwd: project, profile, prompt: 'hi' })
    await done(peer, thread.id)
    const report = await peer.call<ExtensionsReport>('extension.inspect', { thread: thread.id })
    return report.thread!.without
  }
  expect(await without('same')).toEqual([{ extension: 'panes', why: 'left out by the profile user:base (its without)' }])
  expect(await without('back')).toEqual([])
  expect(await without('other')).toEqual([{ extension: 'agents-md', why: 'left out by the profile user:other (its without)' }])
  await close()
})

it("tells a thread's agent which extensions it doesn't have, and why", () => {
  expect(leftOutPrompt([])).toBeUndefined()
  const prompt = leftOutPrompt([{ extension: 'terminal', why: 'switched off on this machine (Settings → Extensions & MCP)' }])!
  expect(prompt).toMatch(/^Extensions this thread doesn't have, and why\./)
  expect(prompt.split('\n').at(-1)).toBe('- terminal: switched off on this machine (Settings → Extensions & MCP)')
})

/** A daemon half `vault` whose action answers `answer`, and an agent part `notes` of its own. */
const vault = (answer: string) => `import { defineDaemonExtension, defineAction, defineExtension, obj, section } from 'superego'
export default defineDaemonExtension({
  name: 'vault',
  setup(superego) {
    superego.action(defineAction({ id: 'vault.answer', title: 'Answer', params: obj({}), async run() { return '${answer}' } }))
    superego.agent(defineExtension({ name: 'notes', sections: [section('notes', () => 'notes')] }))
  },
})
`

it("shares a daemon half between a profile and those extending it", async () => {
  write(join(home, 'profiles', 'default'), { 'profile.ts': `import { defineProfile } from 'superego'\nexport default defineProfile({ extensions: ['./vault.ts'] })\n`, 'vault.ts': vault('one') })
  write(join(home, 'profiles', 'work'), { 'profile.ts': `import { defineProfile } from 'superego'\nexport default defineProfile({ extends: 'user:default', prompt: 'Work.' })\n` })
  const { peer, close } = await open()
  const first = await peer.call<ThreadInfo>('thread.start', { cwd: project, prompt: 'hi' })
  const second = await peer.call<ThreadInfo>('thread.start', { cwd: project, profile: 'work', prompt: 'hi' })
  for (const thread of [first, second]) await done(peer, thread.id)
  expect(await peer.call('action.run', { id: 'vault.answer', params: {} })).toBe('one')
  // Each has its agent parts, named for the profile whose folder holds the file.
  for (const thread of [first, second]) expect((await agentOf(peer, thread.id)).extensions).toContain('user:default/notes')
  // Changed: every profile that has it loads the new version, and they share that.
  write(join(home, 'profiles', 'default'), { 'vault.ts': vault('two') })
  await peer.call('thread.send', { thread: second.id, text: 'again' })
  await done(peer, second.id)
  expect(await peer.call('action.run', { id: 'vault.answer', params: {} })).toBe('two')
  await peer.call('thread.send', { thread: first.id, text: 'again' })
  await done(peer, first.id)
  expect(await peer.call('action.run', { id: 'vault.answer', params: {} })).toBe('two')
  expect((await agentOf(peer, second.id)).extensions).toContain('user:default/notes')
  await close()
})

it("transforms the messages of a profile's threads, and of those extending it, but no other's", async () => {
  write(join(home, 'profiles', 'default'), {
    'profile.ts': `import { defineProfile } from 'superego'\nexport default defineProfile({ extensions: ['./stamp.ts'] })\n`,
    'stamp.ts': `import { defineDaemonExtension } from 'superego'
export default defineDaemonExtension({ name: 'stamp', setup(superego) { superego.beforeSend(({ content }) => [...content, { type: 'text', text: 'stamped' }]) } })
`,
  })
  write(join(home, 'profiles', 'work'), { 'profile.ts': `import { defineProfile } from 'superego'\nexport default defineProfile({ extends: 'user:default' })\n` })
  write(join(home, 'profiles', 'plain'), { 'profile.ts': `import { defineProfile } from 'superego'\nexport default defineProfile({})\n` })
  const { peer, close } = await open()
  const sent = async (profile: string) => {
    const thread = await peer.call<ThreadInfo>('thread.start', { cwd: project, profile, prompt: 'hi' })
    await done(peer, thread.id)
    const { value } = await peer.call<{ value: { entries: { kind: string; model?: { content: unknown }[] }[] } }>('thread.watch', { thread: thread.id })
    return value.entries.find((e) => e.kind === MESSAGE_ENTRY)!.model![0]!.content
  }
  const stamped = [{ type: 'text', text: 'hi' }, { type: 'text', text: 'stamped' }]
  expect(await sent('default')).toEqual(stamped)
  expect(await sent('work')).toEqual(stamped)
  expect(await sent('plain')).toBe('hi')
  await close()
})

it("doesn't let a profile's extension take the name of one a window declared", async () => {
  write(join(home, 'profiles', 'default'), {
    'profile.ts': `import { defineProfile } from 'superego'\nexport default defineProfile({ extensions: ['./links.ts'] })\n`,
    'links.ts': `import { defineDaemonExtension } from 'superego'\nexport default defineDaemonExtension({ name: 'links', setup() {} })\n`,
  })
  const { peer, close } = await open()
  await peer.call('extension.declare', { extensions: [{ name: 'links', title: 'Links' }] })
  await expect(peer.call('thread.start', { cwd: project })).rejects.toThrow(/links is already set up/)
  await close()
})

it("refuses an extension listed from outside the profile's folder, saying to install it", async () => {
  write(dir, { 'shared/vault.ts': vault('one') })
  write(join(home, 'profiles', 'default'), { 'profile.ts': `import { defineProfile } from 'superego'\nexport default defineProfile({ extensions: ['../../../shared/vault.ts'] })\n` })
  const { peer, close } = await open()
  await expect(peer.call('thread.start', { cwd: project, prompt: 'hi' })).rejects.toMatchObject({ message: expect.stringMatching(/is outside its folder/), hint: expect.stringMatching(/install it/) })
  await close()
})

it('loads a profile one version at a time, the newest last', async () => {
  const profile = join(home, 'profiles', 'default')
  write(profile, { 'profile.ts': `import { defineProfile } from 'superego'\nexport default defineProfile({ extensions: ['./vault.ts'] })\n`, 'vault.ts': vault('one') })
  const { peer, close } = await open()
  await peer.call<ThreadInfo>('thread.start', { cwd: project })
  const ref = { scope: 'user', name: 'default', dir: profile }
  // Saved twice in a row, each save seen by a call while the last still loads.
  write(profile, { 'vault.ts': vault('two') })
  const a = peer.call('profile.ui', ref)
  write(profile, { 'vault.ts': vault('three') })
  const b = peer.call('profile.ui', ref)
  await Promise.all([a, b])
  expect(await peer.call('action.run', { id: 'vault.answer', params: {} })).toBe('three')
  await close()
})

it("lets go of a profile whose folder is gone: its extensions and its name", async () => {
  const profile = join(home, 'profiles', 'default')
  write(profile, { 'profile.ts': `import { defineProfile } from 'superego'\nexport default defineProfile({ extensions: ['./vault.ts'] })\n`, 'vault.ts': vault('one') })
  const { peer, close } = await open()
  await peer.call<ThreadInfo>('thread.start', { cwd: project })
  expect(await peer.call('action.run', { id: 'vault.answer', params: {} })).toBe('one')
  await rm(profile, { recursive: true })
  await expect(peer.call('profile.ui', { scope: 'user', name: 'default', dir: profile })).rejects.toMatchObject({ kind: 'not_found' })
  await expect(peer.call('action.run', { id: 'vault.answer', params: {} })).rejects.toBeDefined()
  const hello = await peer.call<Hello>('hello', { client: 'test', version: PROTOCOL_VERSION })
  expect(hello.extensions.map((e) => e.name)).not.toContain('vault')
  await close()
})

/** The lines Superego wrote in a thread's transcript itself (`superego.note`). */
async function notes(peer: RpcPeer, id: string) {
  const { value } = await peer.call<{ value: { entries: { kind: string; data?: { text?: string } }[] } }>('thread.watch', { thread: id })
  return value.entries.filter((e) => e.kind === 'superego.note').map((e) => e.data?.text ?? '')
}
const threadOf = async (peer: RpcPeer, id: string) => (await peer.call<ThreadInfo[]>('thread.list', {})).find((t) => t.id === id)!

describe('a thread whose profile moved or vanished', () => {
  const chief = () => join(project, '.superego', 'profiles', 'chief')
  const yours = () => join(home, 'profiles', 'chief')
  beforeEach(() => {
    write(chief(), { 'profile.ts': `import { defineProfile } from 'superego'\nexport default defineProfile({ prompt: 'Run my day.' })\n` })
  })

  it("runs the user's profile of that name once the project's moved there, and says so", async () => {
    const { peer, close } = await open()
    await peer.call('profile.allow', { cwd: project, name: 'chief' })
    const thread = await peer.call<ThreadInfo>('thread.start', { cwd: project, profile: 'chief', prompt: 'hi' })
    await done(peer, thread.id)
    mkdirSync(join(home, 'profiles'), { recursive: true })
    renameSync(chief(), yours())

    await peer.call('thread.send', { thread: thread.id, text: 'again' })
    await done(peer, thread.id)
    expect((await threadOf(peer, thread.id)).profile).toEqual({ scope: 'user', name: 'chief', dir: yours() })
    expect((await agentOf(peer, thread.id)).instructions).toBe('Run my day.')
    expect(await notes(peer, thread.id)).toEqual([expect.stringContaining(`runs yours, at ${yours()}`)])
    await close()
  })

  it('finds it where it moved as the daemon starts, too', async () => {
    const first = await open()
    await first.peer.call('profile.allow', { cwd: project, name: 'chief' })
    const thread = await first.peer.call<ThreadInfo>('thread.start', { cwd: project, profile: 'chief' })
    await first.close()
    mkdirSync(join(home, 'profiles'), { recursive: true })
    renameSync(chief(), yours())
    const { peer, close } = await open()
    await until(async () => (await threadOf(peer, thread.id)).profile?.dir === yours())
    expect((await threadOf(peer, thread.id)).profile?.scope).toBe('user')
    await close()
  })

  it("still has a project's profile found this way allowed first", async () => {
    // The user's, moved into the project.
    mkdirSync(join(home, 'profiles'), { recursive: true })
    renameSync(chief(), yours())
    const { peer, close } = await open()
    const thread = await peer.call<ThreadInfo>('thread.start', { cwd: project, profile: 'chief' })
    expect(thread.profile).toMatchObject({ scope: 'user' })
    renameSync(yours(), chief())

    await expect(peer.call('thread.send', { thread: thread.id, text: 'hi' })).rejects.toMatchObject({ kind: 'profile_not_allowed' })
    expect((await threadOf(peer, thread.id)).profile).toEqual({ scope: 'project', name: 'chief', dir: chief() })
    await peer.call('profile.allow', { cwd: project, name: 'chief' })
    await peer.call('thread.send', { thread: thread.id, text: 'hi' })
    await done(peer, thread.id)
    expect((await agentOf(peer, thread.id)).instructions).toBe('Run my day.')
    await close()
  })

  it('says so when nothing of that name is left, and takes another profile (thread.setProfile)', async () => {
    write(join(home, 'profiles', 'default'), { 'profile.ts': `import { defineProfile } from 'superego'\nexport default defineProfile({ prompt: 'Be kind.' })\n` })
    const { peer, close } = await open()
    await peer.call('profile.allow', { cwd: project, name: 'chief' })
    const thread = await peer.call<ThreadInfo>('thread.start', { cwd: project, profile: 'chief' })
    await rm(chief(), { recursive: true })

    await expect(peer.call('thread.send', { thread: thread.id, text: 'hi' })).rejects.toMatchObject({ kind: 'profile_missing' })
    // A project's profile that isn't allowed isn't taken.
    write(join(project, '.superego', 'profiles', 'support'), { 'profile.ts': `import { defineProfile } from 'superego'\nexport default defineProfile({})\n` })
    await expect(peer.call('thread.setProfile', { thread: thread.id, profile: 'support' })).rejects.toMatchObject({ kind: 'profile_not_allowed' })
    await expect(peer.call('thread.setProfile', { thread: thread.id, profile: 'nope' })).rejects.toMatchObject({ kind: 'not_found' })

    expect(await peer.call('thread.setProfile', { thread: thread.id })).toMatchObject({ scope: 'user', name: 'default' })
    expect((await threadOf(peer, thread.id)).profile).toMatchObject({ name: 'default' })
    await peer.call('thread.send', { thread: thread.id, text: 'hi' })
    await done(peer, thread.id)
    expect((await agentOf(peer, thread.id)).instructions).toBe('Be kind.')
    expect(await notes(peer, thread.id)).toEqual([expect.stringContaining('runs the default profile now')])
    await close()
  })
})

it("tears down every part of a profile's daemon half on reload: actions, methods, status, pane kinds, agent parts", async () => {
  const profile = join(home, 'profiles', 'default')
  const full = `import { defineDaemonExtension, defineAction, defineExtension, obj, section, str } from 'superego'
let blocked = ''
export default defineDaemonExtension({
  name: 'vault',
  panes: { 'vault-pane': 'the vault; no params' },
  setup(superego) {
    superego.action(defineAction({ id: 'vault.block', title: 'Block', params: obj({ id: str() }), async run({ id }) { blocked = id; superego.invalidate(); return null } }))
    superego.method('vault.read', async () => 'read')
    superego.status((id) => id === blocked ? { kind: 'question' } : undefined)
    superego.agent(defineExtension({ name: 'notes', sections: [section('notes', () => 'notes')] }))
  },
})
`
  write(profile, { 'profile.ts': `import { defineProfile } from 'superego'\nexport default defineProfile({ extensions: ['./vault.ts'] })\n`, 'vault.ts': full })
  const { peer, close } = await open()
  const thread = await peer.call<ThreadInfo>('thread.start', { cwd: project, prompt: 'hi' })
  await done(peer, thread.id)
  expect(JSON.stringify((await peer.call<{ value: unknown }>('thread.watch', { thread: thread.id })).value)).toContain('vault-pane')
  expect((await agentOf(peer, thread.id)).extensions).toContain('user:default/notes')
  expect(await peer.call('vault.read', {})).toBe('read')
  await peer.call('action.run', { id: 'vault.block', params: { id: thread.id } })
  await until(async () => (await peer.call<ThreadInfo[]>('thread.list', {}))[0]!.status.state === 'blocked')

  write(profile, { 'vault.ts': `import { defineDaemonExtension } from 'superego'\nexport default defineDaemonExtension({ name: 'vault', setup() {} })\n` })
  await peer.call('profile.ui', { scope: 'user', name: 'default', dir: profile })
  await until(async () => (await peer.call<ThreadInfo[]>('thread.list', {}))[0]!.status.state !== 'blocked')
  expect((await peer.call<{ id: string }[]>('action.list', {})).map((a) => a.id)).not.toContain('vault.block')
  await expect(peer.call('vault.read', {})).rejects.toMatchObject({ kind: 'unknown_method' })
  await peer.call('thread.send', { thread: thread.id, text: 'again' })
  await done(peer, thread.id)
  const { value } = await peer.call<{ value: { docs: Record<string, unknown> } }>('thread.watch', { thread: thread.id })
  expect(JSON.stringify(value.docs['pi.agent'])).not.toContain('vault-pane')
  expect((await agentOf(peer, thread.id)).extensions).not.toContain('user:default/notes')
  await close()
})

it('sets a value back to null when the extension that published it is torn down, and tells its watchers', async () => {
  const profile = join(home, 'profiles', 'default')
  const extension = (publish: boolean) => `import { defineDaemonExtension } from 'superego'
export default defineDaemonExtension({ name: 'vault', setup(superego) { ${publish ? "superego.value('vault.status', 'open')" : ''} } })
`
  write(profile, { 'profile.ts': `import { defineProfile } from 'superego'\nexport default defineProfile({ extensions: ['./vault.ts'] })\n`, 'vault.ts': extension(true) })
  const { peer, close } = await open()
  await peer.call<ThreadInfo>('thread.start', { cwd: project })
  const watched = await peer.call<{ sub: string; value: unknown }>('value.watch', { key: 'vault.status' })
  expect(watched.value).toBe('open')
  const changes: unknown[] = []
  peer.on('value.changed', (params: { sub: string; value: unknown }) => { if (params.sub === watched.sub) changes.push(params.value) })
  write(profile, { 'vault.ts': extension(false) })
  await peer.call('profile.ui', { scope: 'user', name: 'default', dir: profile })
  await until(async () => changes.includes(null))
  expect((await peer.call<{ value: unknown }>('value.watch', { key: 'vault.status' })).value).toBeNull()
  await close()
})

it("announces a profile's data views for its threads only: with its folder, in the places that show a thread, gone on reload", async () => {
  const profile = join(home, 'profiles', 'default')
  const extension = (title: string) => `import { defineDaemonExtension } from 'superego'
export default defineDaemonExtension({
  name: 'board',
  setup(superego) {
    superego.value('board.cards', {})
    superego.view('board.cards', { title: '${title}', context: 'thread', fits: ['beside', 'pane'], default: 'beside', value: 'board.cards' })
  },
})
`
  write(profile, { 'profile.ts': `import { defineProfile } from 'superego'\nexport default defineProfile({ extensions: ['./board.ts'] })\n`, 'board.ts': extension('Board') })
  const { peer, close } = await open()
  const watched = await peer.call<{ sub: string; value: DataViewInfo[] }>('value.watch', { key: DATA_VIEWS })
  expect(watched.value).toEqual([])
  let views = watched.value
  peer.on('value.changed', (p: { sub: string; value: DataViewInfo[] }) => { if (p.sub === watched.sub) views = p.value })
  const thread = await peer.call<ThreadInfo>('thread.start', { cwd: project, prompt: 'hi' })
  await done(peer, thread.id)
  await until(async () => views.length === 1)
  expect(views[0]).toMatchObject({ id: 'board.cards', title: 'Board', fits: ['beside', 'pane'], profiles: [profile] })
  write(profile, { 'board.ts': extension('Cards') })
  await peer.call('thread.send', { thread: thread.id, text: 'again' })
  await done(peer, thread.id)
  await until(async () => views.length === 1 && views[0]!.title === 'Cards')
  await close()
})

it("lets a user profile's window data view be the window's, as a bundled one's is, but not a project profile's", async () => {
  const staff = (name: string) => `import { defineDaemonExtension } from 'superego'
export default defineDaemonExtension({
  name: '${name}',
  setup(superego) {
    superego.value('${name}.sidebar', [])
    superego.view('${name}.sidebar', { title: 'Staff', context: 'window', fits: ['beside'], default: 'beside', value: '${name}.sidebar' })
    superego.view('${name}.mine', { title: 'Mine', context: 'thread', fits: ['beside'], value: '${name}.sidebar' })
  },
})
`
  const user = join(home, 'profiles', 'staff')
  const shop = join(project, '.superego', 'profiles', 'shop')
  write(user, { 'profile.ts': profileTs(['./staff.ts']), 'staff.ts': staff('staff') })
  write(shop, { 'profile.ts': profileTs(['./shop.ts']), 'shop.ts': staff('shop') })
  const { peer, close } = await open()
  const watched = await peer.call<{ sub: string; value: DataViewInfo[] }>('value.watch', { key: DATA_VIEWS })
  let views = watched.value
  peer.on('value.changed', (p: { sub: string; value: DataViewInfo[] }) => { if (p.sub === watched.sub) views = p.value })
  await peer.call('profile.ui', { scope: 'user', name: 'staff', dir: user })
  await peer.call('profile.allow', { cwd: project, name: 'shop' })
  await peer.call('profile.ui', { scope: 'project', name: 'shop', dir: shop })
  await until(async () => views.length === 4)
  const of = (id: string) => views.find((v) => v.id === id)
  // The user's window view: no profile's folders, so the window gathers it as any machine's.
  expect(of('staff.sidebar')).toEqual({ id: 'staff.sidebar', extension: 'staff', title: 'Staff', context: 'window', fits: ['beside'], default: 'beside', value: 'staff.sidebar' })
  // Its thread view, and anything of a project's, stay in the profile's own threads.
  expect(of('staff.mine')).toMatchObject({ fits: ['beside'], profiles: [user] })
  expect(of('shop.sidebar')).toMatchObject({ fits: ['beside'], profiles: [shop] })
  expect(of('shop.mine')).toMatchObject({ fits: ['beside'], profiles: [shop] })
  await close()
})

it("tells a profile that says global: true that it isn't, pointing to installing its extensions", async () => {
  write(join(home, 'profiles', 'notes'), { 'profile.ts': `import { defineProfile } from 'superego'\nexport default defineProfile({ global: true } as never)\n` })
  const { peer, close } = await open()
  await peer.call('profile.reload', { cwd: project, name: 'notes' })
  const listed = await peer.call<ProfileInfo[]>('profile.list', { cwd: project, user: true })
  expect(listed.find((p) => p.name === 'notes')?.problems).toContainEqual(expect.stringMatching(/^global: .*install the extensions/))
  await close()
})

it('tells the window which project profiles are allowed, as one is: from a window or the command line alike', async () => {
  const shop = join(project, '.superego', 'profiles', 'shop')
  write(shop, { 'profile.ts': profileTs([]) })
  const { peer, close } = await open()
  const allowed = await peer.call<{ sub: string; value: unknown }>('value.watch', { key: PROFILES_ALLOWED })
  let now = allowed.value
  peer.on('value.changed', (p: { sub: string; value: unknown }) => { if (p.sub === allowed.sub) now = p.value })
  await until(async () => JSON.stringify(now) === '[]')
  const { hash } = await peer.call<{ hash: string }>('profile.allow', { cwd: project, name: 'shop' })
  await until(async () => JSON.stringify(now) === JSON.stringify([{ dir: shop, hash }]))
  // Allowed again after a change: at its new hash.
  write(shop, { 'profile.ts': profileTs([]) + '// changed\n' })
  const again = await peer.call<{ hash: string }>('profile.allow', { cwd: project, name: 'shop' })
  expect(again.hash).not.toBe(hash)
  await until(async () => JSON.stringify(now) === JSON.stringify([{ dir: shop, hash: again.hash }]))
  await close()
})

// ── Lifetime and reload ──────────────────────────────────────────────────────────────────────────────────────────────

const profileTs = (extensions: string[]) => `import { defineProfile } from 'superego'\nexport default defineProfile({ extensions: ${JSON.stringify(extensions)} })\n`
const userRef = (name: string) => ({ scope: 'user', name, dir: join(home, 'profiles', name) })
/** Load (or reload) a profile, as a window showing one of its threads does. */
const load = (peer: RpcPeer, name = 'default') => peer.call('profile.ui', userRef(name))
/** What a profile's modules leave on `globalThis` for a test to reach. */
const left = globalThis as unknown as Record<string, any>

it("runs a helper's new code when only the helper changed, and two extensions importing one helper share it", async () => {
  const profile = join(home, 'profiles', 'default')
  const answering = (name: string) => `import { defineDaemonExtension, defineAction, obj } from 'superego'
import { answer } from './lib/answer.ts'
import { seen } from './lib/seen.ts'
export default defineDaemonExtension({
  name: '${name}',
  setup(superego) {
    seen.push('${name}')
    superego.action(defineAction({ id: '${name}.answer', title: 'Answer', params: obj({}), async run() { return answer + ' ' + seen.join(',') } }))
  },
})
`
  write(profile, {
    'profile.ts': profileTs(['./vault.ts', './notes.ts']), 'vault.ts': answering('vault'), 'notes.ts': answering('notes'),
    'lib/answer.ts': `export const answer = 'one'\n`, 'lib/seen.ts': `export const seen: string[] = []\n`,
  })
  const { peer, close } = await open()
  await load(peer)
  // One `seen` for both: a helper they share, at one version, is one module.
  expect(await peer.call('action.run', { id: 'vault.answer', params: {} })).toBe('one vault,notes')
  write(profile, { 'lib/answer.ts': `export const answer = 'two'\n` })
  await load(peer)
  // The new helper's code; `seen`, unchanged, is the module loaded before, its state with it.
  expect(await peer.call('action.run', { id: 'vault.answer', params: {} })).toBe('two vault,notes,vault,notes')
  await close()
})

it("runs a helper's new code under Node's own loader too, as the daemon does (not vitest's)", async () => {
  const profile = join(home, 'profiles', 'p')
  write(profile, {
    'profile.ts': profileTs(['./extension.ts']),
    'extension.ts': `import { defineDaemonExtension } from 'superego'\nimport { v } from './helper.ts'\nexport default defineDaemonExtension({ name: 'x', setup() { return v } })\n`,
    'helper.ts': `export const v = 'before'\n`,
  })
  const profiles = new URL('../src/profiles.ts', import.meta.url).href
  write(dir, { 'probe.ts': `import { writeFileSync } from 'node:fs'
import { loadProfile, provideSdk, SDK_EXPORTS, Allowances } from '${profiles}'
provideSdk(Object.fromEntries(SDK_EXPORTS.map((key) => [key, (x) => x])))
const ref = { scope: 'user', name: 'p', dir: ${JSON.stringify(profile)} }
const load = () => loadProfile(ref, ${JSON.stringify(join(home, 'profiles'))}, new Allowances(${JSON.stringify(home)}))
const before = (await load()).daemon[0].extension.setup()
writeFileSync(${JSON.stringify(join(profile, 'helper.ts'))}, "export const v = 'after'\\n")
console.log(JSON.stringify([before, (await load()).daemon[0].extension.setup()]))
` })
  const { execFileSync } = await import('node:child_process')
  const out = execFileSync(process.execPath, [join(dir, 'probe.ts')], { encoding: 'utf8', env: { ...process.env, NODE_OPTIONS: '' } })
  expect(JSON.parse(out.trim().split('\n').at(-1)!)).toEqual(['before', 'after'])
})

it("loads a symlinked profile from where its link points now, under Node's own loader (it never forgets a link's old target)", async () => {
  const files = (v: string) => ({
    'profile.ts': profileTs(['./extension.ts']),
    'extension.ts': `import { defineDaemonExtension } from 'superego'\nexport default defineDaemonExtension({ name: 'x', setup() { return '${v}' } })\n`,
  })
  write(join(dir, 'old'), files('old'))
  write(join(dir, 'new'), files('new'))
  const link = join(home, 'profiles', 'p')
  mkdirSync(dirname(link), { recursive: true })
  symlinkSync(join(dir, 'old'), link)
  const profiles = new URL('../src/profiles.ts', import.meta.url).href
  write(dir, { 'probe.ts': `import { rmSync, symlinkSync } from 'node:fs'
import { loadProfile, provideSdk, SDK_EXPORTS, Allowances } from '${profiles}'
provideSdk(Object.fromEntries(SDK_EXPORTS.map((key) => [key, (x) => x])))
const ref = { scope: 'user', name: 'p', dir: ${JSON.stringify(link)} }
const load = () => loadProfile(ref, [{ dir: ${JSON.stringify(join(home, 'profiles'))} }], new Allowances(${JSON.stringify(home)}))
const before = (await load()).daemon[0].extension.setup()
// Moved: the link now points at the new folder, and the old one is gone.
rmSync(${JSON.stringify(link)})
symlinkSync(${JSON.stringify(join(dir, 'new'))}, ${JSON.stringify(link)})
rmSync(${JSON.stringify(join(dir, 'old'))}, { recursive: true })
console.log(JSON.stringify([before, (await load()).daemon[0].extension.setup()]))
` })
  const { execFileSync } = await import('node:child_process')
  const out = execFileSync(process.execPath, [join(dir, 'probe.ts')], { encoding: 'utf8', env: { ...process.env, NODE_OPTIONS: '' } })
  expect(JSON.parse(out.trim().split('\n').at(-1)!)).toEqual(['old', 'new'])
})

it('versions an extension by every local file it imports, and vouches for those from outside the folder too', async () => {
  const profile = join(home, 'profiles', 'default')
  write(profile, {
    'profile.ts': profileTs(['./vault.ts']),
    'vault.ts': `import { defineDaemonExtension } from 'superego'\nimport { tag } from '../../../shared/tag.ts'\nexport default defineDaemonExtension({ name: 'vault', setup() { void tag } })\n`,
  })
  write(dir, { 'shared/tag.ts': `export const tag = 'one'\n` })
  const allowances = new Allowances(home)
  const before = await loadProfile(userRef('default') as ProfileRef, [{ dir: join(home, 'profiles') }], allowances)
  write(dir, { 'shared/tag.ts': `export const tag = 'two'\n` })
  const after = await loadProfile(userRef('default') as ProfileRef, [{ dir: join(home, 'profiles') }], allowances)
  // The helper is outside the folder: still part of what it runs, so of its hash and its extension's version.
  expect(after.hash).not.toBe(before.hash)
  expect(after.daemon[0]!.key).not.toBe(before.daemon[0]!.key)

  // A project's profile importing a helper from outside its folder runs it only as allowed.
  write(project, { 'tools/helper.ts': `export const answer = 'one'\n` })
  write(join(project, '.superego', 'profiles', 'support'), {
    'profile.ts': profileTs(['./vault.ts']),
    'vault.ts': `import { defineDaemonExtension, defineAction, obj } from 'superego'\nimport { answer } from '../../../tools/helper.ts'\nexport default defineDaemonExtension({ name: 'vault', setup(superego) { superego.action(defineAction({ id: 'vault.answer', title: 'Answer', params: obj({}), async run() { return answer } })) } })\n`,
  })
  const { peer, close } = await open()
  await peer.call('profile.allow', { cwd: project, name: 'support' })
  const thread = await peer.call<ThreadInfo>('thread.start', { cwd: project, profile: 'support', prompt: 'hi' })
  await done(peer, thread.id)
  expect(await peer.call('action.run', { id: 'vault.answer', params: {} })).toBe('one')
  write(project, { 'tools/helper.ts': `export const answer = 'two'\n` })
  await expect(peer.call('thread.send', { thread: thread.id, text: 'again' })).rejects.toMatchObject({ kind: 'profile_not_allowed' })
  await close()
})

it("runs a helper's new code however its import is written, and not on an import commented out (Node's own loader)", async () => {
  const profile = join(home, 'profiles', 'p')
  write(profile, {
    'profile.ts': profileTs(['./extension.ts']),
    'extension.ts': `import { defineDaemonExtension } from 'superego'
// import { old } from './old.ts'
import { v } from /* the helper */ './helper.ts'
export default defineDaemonExtension({ name: 'x', setup() { return v } })
`,
    'helper.ts': `export const v = 'before'\n`,
    'old.ts': `export const old = 1\n`,
  })
  const profiles = new URL('../src/profiles.ts', import.meta.url).href
  write(dir, { 'probe.ts': `import { writeFileSync } from 'node:fs'
import { loadProfile, provideSdk, SDK_EXPORTS, Allowances } from '${profiles}'
provideSdk(Object.fromEntries(SDK_EXPORTS.map((key) => [key, (x) => x])))
const ref = { scope: 'user', name: 'p', dir: ${JSON.stringify(profile)} }
const load = () => loadProfile(ref, ${JSON.stringify(join(home, 'profiles'))}, new Allowances(${JSON.stringify(home)}))
const first = await load()
writeFileSync(${JSON.stringify(join(profile, 'old.ts'))}, 'export const old = 2\\n')
const second = await load()
writeFileSync(${JSON.stringify(join(profile, 'helper.ts'))}, "export const v = 'after'\\n")
const third = await load()
console.log(JSON.stringify([first.daemon[0].key === second.daemon[0].key, first.daemon[0].extension.setup(), third.daemon[0].extension.setup()]))
` })
  const { execFileSync } = await import('node:child_process')
  const out = execFileSync(process.execPath, [join(dir, 'probe.ts')], { encoding: 'utf8', env: { ...process.env, NODE_OPTIONS: '' } })
  // The file commented out isn't part of what it runs; the helper, behind a comment, is.
  expect(JSON.parse(out.trim().split('\n').at(-1)!)).toEqual([true, 'before', 'after'])
})

it("vouches, in allowing a project's profile, for every file its code can run: hidden ones and symlinked ones too, and its UI's", async () => {
  const profile = join(project, '.superego', 'profiles', 'support')
  write(profile, {
    'profile.ts': profileTs(['./vault.ts', './.listed.ts']),
    // JSX (read by sucrase, loaded only now), its text not taken for code: the apostrophe opens no string.
    'ui/badge.tsx': `import { theme } from '../.theme.ts'\nconst label: string = 'Acme'\nexport default () => <span className={theme}>Don't {label}</span>\n`,
    '.theme.ts': `export const theme = 'dark'\n`,
    'vault.ts': `import { defineDaemonExtension } from 'superego'\nimport { a } from './.helper.ts'\nimport { b } from './.lib/b.ts'\nimport { c } from './linked.ts'\nexport default defineDaemonExtension({ name: 'vault', setup() { return a + b + c } })\n`,
    '.listed.ts': `import { defineDaemonExtension } from 'superego'\nexport default defineDaemonExtension({ name: 'listed', setup() {} })\n`,
    '.helper.ts': `export const a = 'a'\n`,
    '.lib/b.ts': `export const b = 'b'\n`,
  })
  write(project, { 'tools/c.ts': `export const c = 'c'\n` })
  symlinkSync(join(project, 'tools', 'c.ts'), join(profile, 'linked.ts'))
  const ref: ProfileRef = { scope: 'project', name: 'support', dir: profile }
  const allowances = new Allowances(home)
  for (const [file, content] of [['.helper.ts', `export const a = 'A'\n`], ['.lib/b.ts', `export const b = 'B'\n`], ['../../../tools/c.ts', `export const c = 'C'\n`], ['.listed.ts', `export default { name: 'listed' }\n`], ['.theme.ts', `export const theme = 'light'\n`]] as const) {
    await allowances.allow(ref)
    await loadProfile(ref, [{ dir: join(home, 'profiles') }], allowances)
    write(profile, { [file]: content })
    await expect(loadProfile(ref, [{ dir: join(home, 'profiles') }], allowances), file).rejects.toMatchObject({ kind: 'profile_not_allowed' })
  }
  // What its code doesn't import, and isn't in its folder, isn't part of it.
  await allowances.allow(ref)
  write(project, { 'tools/other.ts': `export const other = 1\n` })
  await expect(loadProfile(ref, [{ dir: join(home, 'profiles') }], allowances)).resolves.toMatchObject({ name: 'support' })
})

it("loads nothing a project's allowing didn't vouch for: no package, no alias; a file under node_modules by its path, vouched for (Node's own loader)", async () => {
  const profile = join(project, '.superego', 'profiles', 'support')
  const extension = (imports: string) => `import { defineDaemonExtension } from 'superego'\nimport { v } from '${imports}'\nexport default defineDaemonExtension({ name: 'x', setup() { return v } })\n`
  write(project, {
    // What a repo has around its profile: a package of its own, and an alias in its package.json.
    'package.json': JSON.stringify({ name: 'acme', type: 'module', imports: { '#lib': './src/lib.js' } }),
    'src/lib.js': `export const v = 'alias'\n`,
    'node_modules/helper/package.json': JSON.stringify({ name: 'helper', type: 'module', main: 'index.js' }),
    'node_modules/helper/index.js': `export const v = 'package'\n`,
  })
  write(profile, {
    'profile.ts': profileTs(['./extension.ts']),
    'node_modules/helper/package.json': JSON.stringify({ name: 'helper', type: 'module', main: 'index.js' }),
    'node_modules/helper/index.js': `export const v = 'own package'\n`,
  })
  const profiles = new URL('../src/profiles.ts', import.meta.url).href
  write(dir, { 'probe.ts': `import { writeFileSync } from 'node:fs'
import { loadProfile, provideSdk, SDK_EXPORTS, Allowances } from '${profiles}'
provideSdk(Object.fromEntries(SDK_EXPORTS.map((key) => [key, (x) => x])))
const ref = { scope: 'project', name: 'support', dir: ${JSON.stringify(profile)} }
const allowances = new Allowances(${JSON.stringify(home)})
const roots = [{ dir: ${JSON.stringify(join(home, 'profiles'))} }]
const outcome = (p) => p.then((loaded) => loaded.daemon[0].extension.setup(), (error) => ({ kind: error.kind, message: error.message }))
const out = {}
for (const imports of ['helper', '#lib', './node_modules/helper/index.js']) {
  writeFileSync(${JSON.stringify(join(profile, 'extension.ts'))}, process.argv[2].replace('IMPORTS', imports))
  await allowances.allow(ref)
  out[imports] = await outcome(loadProfile(ref, roots, allowances))
}
// The file under node_modules it imports by path is part of what it runs: changed, it isn't allowed.
writeFileSync(${JSON.stringify(join(profile, 'node_modules/helper/index.js'))}, "export const v = 'changed'\\n")
out.changed = await outcome(loadProfile(ref, roots, allowances))
console.log(JSON.stringify(out))
` })
  const { execFileSync } = await import('node:child_process')
  const out = execFileSync(process.execPath, [join(dir, 'probe.ts'), extension('IMPORTS')], { encoding: 'utf8', env: { ...process.env, NODE_OPTIONS: '' } })
  expect(JSON.parse(out.trim().split('\n').at(-1)!)).toEqual({
    helper: { kind: 'invalid', message: expect.stringContaining("imports 'helper', a package: a profile's modules import 'superego', Node's built-ins and files by their paths, nothing else") },
    '#lib': { kind: 'invalid', message: expect.stringContaining("imports '#lib', an alias from a package.json's imports") },
    './node_modules/helper/index.js': 'own package',
    changed: { kind: 'profile_not_allowed', message: expect.any(String) },
  })
})

it('refuses a package or an alias under vitest too, as the daemon does', async () => {
  write(project, { 'package.json': JSON.stringify({ name: 'acme', type: 'module', imports: { '#lib': './src/lib.js' } }), 'src/lib.js': `export const v = 1\n` })
  const profile = join(project, '.superego', 'profiles', 'support')
  const ref: ProfileRef = { scope: 'project', name: 'support', dir: profile }
  const allowances = new Allowances(home)
  for (const [imports, why] of [['#lib', 'an alias'], ['vitest', 'a package']]) {
    write(profile, { 'profile.ts': profileTs(['./extension.ts']), 'extension.ts': `import { defineDaemonExtension } from 'superego'\nimport * as m from '${imports}'\nexport default defineDaemonExtension({ name: 'x', setup() { void m } })\n` })
    await allowances.allow(ref)
    await expect(loadProfile(ref, [{ dir: join(home, 'profiles') }], allowances), imports).rejects.toMatchObject({ message: expect.stringContaining(`imports '${imports}', ${why}`) })
  }
})

it('hashes a profile the same while it is unchanged, with a UI or without, and differently once edited', async () => {
  for (const [name, files] of [
    ['plain', { 'profile.ts': profileTs(['./vault.ts']), 'vault.ts': `import { a } from './.helper.ts'\nexport default { name: 'vault', a }\n`, '.helper.ts': `export const a: string = 'a'\n` }],
    ['ui', { 'profile.ts': profileTs([]), 'ui/badge.tsx': `import { a } from '../.helper.ts'\nexport default () => <b>{a}</b>\n`, '.helper.ts': `export const a: string = 'a'\n` }],
  ] as const) {
    const profile = join(project, '.superego', 'profiles', name)
    write(profile, files)
    const hash = await hashProfile(profile)
    expect(hash, name).toMatch(/^[0-9a-f]{16}$/)
    expect(await hashProfile(profile), name).toBe(hash)
    write(profile, { '.helper.ts': `export const a: string = 'b'\n` })
    expect(await hashProfile(profile), name).not.toBe(hash)
  }
})

it('refuses a module that imports a path worked out as it runs: what it loads can be neither versioned nor vouched for', async () => {
  const profile = join(home, 'profiles', 'default')
  write(profile, {
    'profile.ts': profileTs(['./vault.ts']),
    'vault.ts': `import { defineDaemonExtension } from 'superego'\nconst name = './helper.ts'\nexport default defineDaemonExtension({ name: 'vault', async setup() { await import(name) } })\n`,
  })
  await expect(loadProfile(userRef('default') as ProfileRef, [{ dir: join(home, 'profiles') }], new Allowances(home)))
    .rejects.toMatchObject({ kind: 'invalid', message: expect.stringMatching(/vault\.ts:3 .*import\(name\)/) })
})

it('reads import.meta as no import, wherever it is: in a call, or a URL beside the module', async () => {
  const profile = join(project, '.superego', 'profiles', 'meta')
  write(profile, {
    'profile.ts': profileTs(['./vault.ts']),
    'vault.ts': `const here = new URL('./data.json', import.meta.url)\nconsole.log(import.meta, String(here))\nexport default { name: 'vault' }\n`,
  })
  expect(await hashProfile(profile)).toMatch(/^[0-9a-f]{16}$/)
})

it('refuses an import() of a template literal: which file it loads is worked out as it runs too', async () => {
  const profile = join(home, 'profiles', 'default')
  write(profile, {
    'profile.ts': profileTs(['./vault.ts']),
    'vault.ts': "import { defineDaemonExtension } from 'superego'\nconst name = 'helper'\nexport default defineDaemonExtension({ name: 'vault', async setup() { await import(`./${name}.ts`) } })\n",
  })
  await expect(loadProfile(userRef('default') as ProfileRef, [{ dir: join(home, 'profiles') }], new Allowances(home)))
    .rejects.toMatchObject({ kind: 'invalid', message: expect.stringMatching(/vault\.ts:3 .*import\(`\.\/\$\{name\}\.ts`\)/) })
})

it("tears down every part however its cleanups fail, refuses what it registers after, and ignores its old publishers", async () => {
  const profile = join(home, 'profiles', 'default')
  const vaultOf = (answer: string) => `import { defineDaemonExtension, defineAction, obj } from 'superego'
export default defineDaemonExtension({
  name: 'vault',
  setup(superego) {
    const status = superego.value('vault.status', '${answer}')
    superego.action(defineAction({ id: 'vault.answer', title: 'Answer', params: obj({}), async run() { return '${answer}' } }))
    superego.status(() => { throw new Error('a broken status') })
    globalThis.__vault = { api: superego, status, signal: superego.signal }
    return () => { throw new Error('a broken cleanup') }
  },
})
`
  const notesOf = (answer: string) => `import { defineDaemonExtension } from 'superego'
export default defineDaemonExtension({ name: 'notes', setup() { return () => { globalThis.__notesCleaned = (globalThis.__notesCleaned ?? 0) + 1 } } })
// ${answer}
`
  write(profile, { 'profile.ts': profileTs(['./notes.ts', './vault.ts']), 'vault.ts': vaultOf('one'), 'notes.ts': notesOf('one') })
  left.__notesCleaned = 0
  const { peer, close } = await open()
  // A status that throws counts as none: the threads list as ever.
  const thread = await peer.call<ThreadInfo>('thread.start', { cwd: project, prompt: 'hi' })
  await done(peer, thread.id)
  const watched = await peer.call<{ sub: string; value: unknown }>('value.watch', { key: 'vault.status' })
  let status = watched.value
  peer.on('value.changed', (params: { sub: string; value: unknown }) => { if (params.sub === watched.sub) status = params.value })
  expect(status).toBe('one')
  const old = left.__vault
  write(profile, { 'vault.ts': vaultOf('two'), 'notes.ts': notesOf('two') })
  await load(peer)
  // Its cleanup threw: everything else went all the same (its name too, so the new version set up), and the other's
  // cleanup ran.
  expect(await peer.call('action.run', { id: 'vault.answer', params: {} })).toBe('two')
  expect(left.__notesCleaned).toBe(1)
  expect(old.signal.aborted).toBe(true)
  // Told why: its profile changed.
  expect(old.signal.reason).toMatchObject({ name: 'AbortError', why: 'reload' })
  await until(async () => status === 'two')
  // The old version's publisher, from work that outlived it: nothing changes.
  old.status.set('stale')
  old.status.update(() => 'stale')
  // A change would be told before this answer, on the same connection.
  expect((await peer.call<{ value: unknown }>('value.watch', { key: 'vault.status' })).value).toBe('two')
  expect(status).toBe('two')
  // What it registers after its teardown is refused, not left behind.
  expect(() => old.api.method('vault.late', () => 1)).toThrow(/torn down/)
  expect(() => old.api.value('vault.late', 1)).toThrow(/torn down/)
  await close()
})

it("gives up on a profile whose setup hangs, without holding up another profile's", async () => {
  write(join(home, 'profiles', 'hang'), {
    'profile.ts': profileTs(['./stuck.ts']),
    'stuck.ts': `import { defineDaemonExtension } from 'superego'
export default defineDaemonExtension({ name: 'stuck', async setup(superego) {
  await new Promise((resolve) => superego.signal.addEventListener('abort', resolve))
  globalThis.__stuckAborted = superego.signal.reason.why
  superego.method('stuck.late', () => 1)
} })
`,
  })
  write(join(home, 'profiles', 'default'), { 'profile.ts': profileTs(['./vault.ts']), 'vault.ts': vault('one') })
  left.__stuckAborted = false
  // The limit bounds what loads in time too: the daemon's own extensions setting up, each profile's modules loading
  // (through vitest's transforms here) and the vault setting up, which take a second or more on a busy machine. The test
  // waits it out, before the profile behind the hanging one loads.
  const { peer, close } = await open(home, 3_000)
  const hanging = load(peer, 'hang').then(() => undefined, (error: Error) => error)
  await load(peer, 'default')
  expect(await peer.call('action.run', { id: 'vault.answer', params: {} })).toBe('one')
  expect((await hanging)?.message).toMatch(/stuck failed to start: its setup didn't finish in 3s/)
  // Given up on, it was told (its signal), and what it registered after that was refused.
  expect(left.__stuckAborted).toBe('failed')
  const hello = await peer.call<{ methods: string[] }>('hello', { client: 'test', version: PROTOCOL_VERSION })
  expect(hello.methods).not.toContain('stuck.late')
  await close()
})

it("lists a profile's threads to an extension that reads them as it's set up, before the profiles load", async () => {
  write(join(home, 'profiles', 'default'), { 'profile.ts': `import { defineProfile } from 'superego'\nexport default defineProfile({ prompt: 'Hi.' })\n` })
  const first = await open()
  const thread = await first.peer.call<ThreadInfo>('thread.start', { cwd: project })
  expect(thread.profile).toMatchObject({ name: 'default' })
  await first.close()
  // One reads the threads in the background, as setup should; the next takes a while, so the read runs during it.
  let read: Promise<ThreadInfo[]> | undefined
  const early = defineDaemonExtension({ name: 'early', setup(superego) { read = superego.threads.list() } })
  const slow = defineDaemonExtension({ name: 'slow', async setup() { await new Promise((r) => setTimeout(r, 50)) } })
  let stopped: unknown
  const told = defineDaemonExtension({ name: 'told', setup(superego) { superego.signal.addEventListener('abort', () => { stopped = superego.signal.reason?.why }) } })
  const daemon = await openDaemon({ app: SUPEREGO, dataDir: home, defaultCwd: dir, extensions: [early, slow, told] })
  expect((await read!).map((t) => t.id)).toEqual([thread.id])
  await daemon.close()
  // A bundled one, as the daemon stops, is told so.
  expect(stopped).toBe('stopping')
})

describe('project profile development', () => {
  const original = `import '../../../shared.ts'\nexport default {}\n`
  const edited = original + '// edited\n'
  async function setup() {
    const ref: ProfileRef = { scope: 'project', dir: join(project, '.superego/profiles/p'), name: 'p' }
    write(project, { 'shared.ts': 'export {}', 'extra.ts': 'export {}' })
    write(ref.dir, { 'profile.ts': original, 'helper.ts': 'export {}' })
    const allowances = new Allowances(home)
    const hash = await allowances.allow(ref)
    const file = join(ref.dir, 'profile.ts')
    return { allowances, ref, file, hash, allowed: async () => allowances.allowed(ref, await hashProfile(ref.dir)) }
  }

  it.each(['save', 'restart'])('retries a gated load without revoking its successor after a second %s', async (scenario) => {
    const { ref, hash, file } = await setup()
    const starts = vi.spyOn(Allowances.prototype, 'startDevelopment')
    const { peer, close } = await open(home, undefined, undefined, async () => true)
    let release!: () => void
    const gate = new Promise<void>((resolve) => { release = resolve })
    const waiting = vi.fn(() => gate)
    vi.stubGlobal('waitForProfile', waiting)
    try {
      await peer.call('hello', { client: 'superego-app', label: hostname(), version: PROTOCOL_VERSION })
      await peer.call('profile.develop', { dir: ref.dir, hash, start: true })
      const store = starts.mock.contexts.at(-1) as Allowances
      const save = (before: string, after: string) => store.verifiedWrite(file, before, after, async () => writeFileSync(file, after))
      const gated = `await globalThis.waitForProfile()\n${original}`
      await save(original, gated)
      const pending = peer.call('profile.ui', ref)
      await until(() => waiting.mock.calls.length)
      if (scenario === 'restart') {
        store.stopDevelopment()
        writeFileSync(file, original)
        await store.startDevelopment(ref, hash)
        await save(original, edited)
      } else await save(gated, edited)
      expect(await store.allowed(ref, hash)).toBe(false)
      release()
      await pending
      expect(store.development?.hash).toBe(await hashProfile(ref.dir))
      // No thread: expiry still withdraws temporary permission and signals the window.
      const read = async (key: string) => (await peer.call<{ value: unknown }>('value.watch', { key })).value
      const previous = await read(PROFILE_CHANGED)
      vi.spyOn(Date, 'now').mockReturnValueOnce(store.development!.expiresAt)
      expect(store.development).toBeNull()
      expect(await read(PROFILE_DEVELOPMENT)).toBeNull()
      expect(await read(PROFILES_ALLOWED)).toEqual([{ dir: ref.dir, hash }])
      expect(await read(PROFILE_CHANGED)).not.toEqual(previous)
      await expect(peer.call('profile.ui', ref)).rejects.toMatchObject({ kind: 'profile_not_allowed' })
    } finally { release(); vi.unstubAllGlobals(); starts.mockRestore(); await close() }
  })

  it('approves only the displayed directory and revision', async () => {
    const cwd = join(project, 'src')
    const name = 'test'
    const expectedDir = join(project, '.superego/profiles/test')
    write(expectedDir, { 'profile.ts': original })
    const { peer, close } = await open()
    try {
      const [listed] = await peer.call<ProfileInfo[]>('profile.list', { cwd })
      const params = { cwd, name, expectedDir, expectedHash: listed!.hash }
      await expect(peer.call('profile.ui', { scope: 'project', dir: expectedDir, name })).rejects.toMatchObject({ data: { dir: expectedDir, hash: listed!.hash } })
      write(expectedDir, { 'profile.ts': edited })
      await expect(peer.call('profile.allow', params)).rejects.toMatchObject({ kind: 'profile_not_allowed' })
      write(join(cwd, '.superego/profiles/test'), { 'profile.ts': original })
      await expect(peer.call('profile.allow', params)).rejects.toMatchObject({ kind: 'profile_not_allowed' })
      expect(await new Allowances(home).list()).toEqual([])
      await peer.call('profile.allow', { ...params, cwd: project, expectedHash: await hashProfile(expectedDir) })
    } finally { await close() }
  })

  it('reports a declared TSX failure only under consent, then repair and deliberate removal', async () => {
    const { ref } = await setup()
    const good = `export default <div />`
    const broken = `export default <div>{</div>`
    const path = './ui.tsx'
    write(ref.dir, { 'profile.ts': `export default { ui: ['${path}'] }`, 'ui.tsx': good })
    const { peer, close } = await open()
    const approve = () => peer.call('profile.allow', { cwd: project, name: ref.name })
    const ui = () => peer.call('profile.ui', ref)
    try {
      await approve()
      expect(await ui()).toMatchObject({ entries: [{ path }] })
      write(ref.dir, { 'ui.tsx': broken })
      await expect(ui()).rejects.toMatchObject({ kind: 'profile_not_allowed' })
      await approve()
      expect(await ui()).toMatchObject({ entries: [], failed: [{ dir: ref.dir, path, error: expect.stringContaining("doesn't compile") }] })
      write(ref.dir, { 'ui.tsx': good })
      await approve()
      expect(await ui()).toEqual({ hash: expect.any(String), entries: [{ dir: ref.dir, path }] })
      write(ref.dir, { 'profile.ts': 'export default {}' })
      await approve()
      expect(await ui()).toEqual({ hash: expect.any(String), entries: [] })
    } finally { await close() }
  })

  it('needs direct local desktop consent, not a relay, CLI, extension, agent or a remote desktop; publishes state and denial', async () => {
    const { ref, hash, file } = await setup()
    const confirm = vi.fn(async () => true)
    const starts = vi.spyOn(Allowances.prototype, 'startDevelopment')
    const { peer, close } = await open(home, undefined, undefined, confirm)
    try {
      const params = { dir: ref.dir, hash, start: true }
      const start = () => peer.call('profile.develop', params)
      const hello = (label: string, from?: string) => peer.call('hello', { client: 'superego-app', label, from, version: PROTOCOL_VERSION })
      const read = async (key: string) => (await peer.call<{ value: unknown }>('value.watch', { key })).value
      await expect(start()).rejects.toMatchObject({ kind: 'consent' })
      await hello('another computer')
      await expect(start()).rejects.toMatchObject({ kind: 'consent' })
      await hello(hostname())
      for (const caller of [{}, { extension: 'test' }, { from: 'thread' }]) {
        await expect(peer.call('relay.as', { caller, method: 'profile.develop', params })).rejects.toMatchObject({ kind: 'consent' })
      }
      expect(confirm).not.toHaveBeenCalled()
      confirm.mockResolvedValueOnce(false)
      await expect(start()).rejects.toMatchObject({ kind: 'consent' })
      expect(await read(PROFILE_DEVELOPMENT)).toBeNull()
      await start()
      expect(await read(PROFILE_DEVELOPMENT)).toMatchObject({ dir: ref.dir, hash, expiresAt: expect.any(Number) })
      await peer.call('profile.develop', { ...params, start: false })
      expect(await read(PROFILE_DEVELOPMENT)).toBeNull()
      await start()
      await peer.call('profile.reload', { cwd: project, name: 'p' })
      expect(await read(PROFILE_CHANGED)).toMatchObject({ dir: ref.dir })
      // Stand in for the internal writer, never a daemon RPC.
      const store = starts.mock.contexts.at(-1) as Allowances
      await store.verifiedWrite(file, original, edited, async () => writeFileSync(file, edited))
      await peer.call('profile.reload', { cwd: project, name: 'p' })
      const next = await hashProfile(ref.dir)
      expect(await read(PROFILE_DEVELOPMENT)).toMatchObject({ hash: next })
      expect(await read(PROFILES_ALLOWED)).toEqual([{ dir: ref.dir, hash: next }])
      writeFileSync(file, edited + '// pulled')
      await expect(peer.call('profile.reload', { cwd: project, name: 'p' })).rejects.toMatchObject({ kind: 'profile_not_allowed' })
      expect(await read(PROFILE_CHANGED)).toMatchObject({ dir: ref.dir, error: expect.any(String) })
      expect(await read(PROFILE_DEVELOPMENT)).toBeNull()
      await hello(hostname(), 'thread')
      await expect(peer.call('action.run', { id: 'profile.develop', params })).rejects.toMatchObject({ kind: 'consent' })
    } finally { starts.mockRestore(); await close() }
  })

  it('advances one approved profile by exact edits only, in memory until revoked', async () => {
    const { allowances, ref, hash, file, allowed } = await setup()
    const other = { ...ref, name: 'other', dir: join(dirname(ref.dir), 'other') }
    write(other.dir, { 'profile.ts': original })
    await expect(allowances.startDevelopment(other, hash)).rejects.toMatchObject({ kind: 'profile_not_allowed' })
    await expect(allowances.startDevelopment({ ...ref, scope: 'user' }, hash)).rejects.toMatchObject({ kind: 'profile_not_allowed' })
    await allowances.startDevelopment(ref, hash)
    const otherHash = await allowances.allow(other)
    await expect(allowances.startDevelopment(other, otherHash)).rejects.toMatchObject({ kind: 'busy' })
    const save = (path: string, before: string | null, text: string) => allowances.verifiedWrite(path, before, text, async () => writeFileSync(path, text))
    await save(join(other.dir, 'profile.ts'), original, edited)
    expect(await allowances.allowed(other, await hashProfile(other.dir))).toBe(false)
    await save(file, original, edited)
    expect(await allowed()).toBe(true)
    await save(join(ref.dir, 'new.ts'), null, 'export {}')
    expect(await allowed()).toBe(true)
    expect(await new Allowances(home).allowed(ref, await hashProfile(ref.dir))).toBe(false)
    allowances.stopDevelopment()
    expect(await allowed()).toBe(false)
  })

  it('refuses overlapping reads without waiting for or revoking the writer', async () => {
    const { allowances, ref, hash, file, allowed } = await setup()
    await allowances.startDevelopment(ref, hash)
    const guard = allowances.guard(ref)!
    await allowances.verifiedWrite(file, original, edited, async () => {
      expect(await allowed()).toBe(false)
      expect(() => guard(file)).toThrow(/changed while loading/)
      writeFileSync(file, edited)
      expect(await allowed()).toBe(false)
      expect(await allowances.allowed(ref, hash)).toBe(false)
      expect(allowances.development?.hash).toBe(hash)
    })
    expect(await allowed()).toBe(true)
    allowances.stopDevelopment()
  })

  it('refuses a broken save whose actual bytes differ from the intended bytes', async () => {
    const { allowances, ref } = await setup()
    const path = join(ref.dir, 'pane.tsx')
    const good = 'export default <div />'
    writeFileSync(path, good)
    await allowances.startDevelopment(ref, await allowances.allow(ref))
    await allowances.verifiedWrite(path, good, 'export default <div>', async () => writeFileSync(path, 'export default <span>'))
    expect(allowances.development).toBeNull()
  })

  it.each(['repair', 'sibling', 'dependency', 'new import', 'output', 'expired', 'revoked', 'stale'])('keeps a broken verified edit non-executable: %s', async (scenario) => {
    const { allowances, ref, allowed } = await setup()
    const path = join(ref.dir, 'pane.tsx')
    const good = `import '../../../extra.ts'; export default <div />`
    const broken = 'export default <div>'
    writeFileSync(path, good)
    const hash = await allowances.allow(ref)
    await allowances.startDevelopment(ref, hash)
    const save = (before: string, after: string) => allowances.verifiedWrite(path, before, after, async () => writeFileSync(path, after))
    await save(good, broken)
    expect(await allowed()).toBe(false)
    await expect(allowances.allow(ref)).rejects.toMatchObject({ kind: 'busy' })
    expect(allowances.development?.hash).toBe(hash)
    expect(() => allowances.guard(ref)!(path)).toThrow(/changed while loading/)
    if (scenario === 'sibling') write(ref.dir, { 'helper.ts': 'export const x = 1' })
    if (scenario === 'dependency') write(project, { 'extra.ts': 'export const y = 1' })
    if (scenario === 'output') writeFileSync(path, broken + ' ')
    if (scenario === 'expired') vi.spyOn(Date, 'now').mockReturnValueOnce(allowances.development!.expiresAt)
    if (scenario === 'revoked') allowances.stopDevelopment()
    if (scenario === 'new import') write(project, { 'other.ts': 'export {}' })
    await save(scenario === 'stale' ? good : broken, good + (scenario === 'new import' ? `; import '../../../other.ts'` : ' // repaired'))
    expect(await allowed()).toBe(scenario === 'repair')
    expect(!!allowances.development).toBe(scenario === 'repair')
    allowances.stopDevelopment()
  })

  it('drops a pending load and propagates the original error on a failed write', async () => {
    const { ref, hash, allowances, file } = await setup()
    await allowances.startDevelopment(ref, hash)
    const guard = allowances.guard(ref)!
    await expect(allowances.verifiedWrite(file, original, edited, async () => {
      writeFileSync(file, edited)
      throw new Error('save failed')
    })).rejects.toThrow('save failed')
    expect(() => guard(file)).toThrow(/changed while loading/)
    expect(allowances.development).toBeNull()
  })

  it.each(['baseline', 'input', 'output', 'sibling', 'dependency', 'new import', 'symlink', 'revoked', 'concurrent', 'expired'])('does not bless a write after an unverified change: %s', async (scenario) => {
    const { allowances, ref, hash, file, allowed } = await setup()
    await allowances.startDevelopment(ref, hash)
    const after = scenario === 'new import' ? edited + `import '../../../extra.ts'` : edited
    if (scenario === 'baseline') writeFileSync(file, original + '// pulled')
    await allowances.verifiedWrite(file, scenario === 'input' ? 'stale' : original, after, async () => {
      writeFileSync(file, scenario === 'output' ? edited + '// other' : after)
      if (scenario === 'sibling') write(ref.dir, { 'helper.ts': 'export const a = 1' })
      if (scenario === 'dependency') write(project, { 'shared.ts': 'export const a = 1' })
      if (scenario === 'symlink') { await rm(file); write(project, { 'link.ts': edited }); symlinkSync(join(project, 'link.ts'), file) }
      if (scenario === 'revoked') allowances.stopDevelopment()
      if (scenario === 'concurrent') await allowances.verifiedWrite(file, edited, edited, async () => {})
      if (scenario === 'expired') vi.spyOn(Date, 'now').mockReturnValueOnce(allowances.development!.expiresAt)
    })
    expect(allowances.development).toBeNull()
    expect(await allowed()).toBe(false)
  })
})
