// What an orchestrator (a profile that starts and watches threads of its own: Lead) needs of the daemon half's API:
// its own threads however its profile is extended (`threads.list({ mine })`), the tool call a thread is in now
// (`threads.activity`), threads started without an extension (`NewThread.without`), the default profile for a folder
// (`profiles.defaultFor`), and a settings section of its own.
import { mkdirSync, writeFileSync } from 'node:fs'
import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { defineExtension, defineTool } from '@earendil-works/pi-durable'
import { DEFAULT_PROFILE_SETTING, defineApp, obj, PROTOCOL_VERSION, type ExtensionsReport, type RpcPeer, type SettingsSnapshot, type ThreadInfo } from '@superegotools/protocol'
import { connectSocket, defineDaemonExtension, listen, openDaemon, type DaemonApi, type DaemonExtension } from '../src/index.ts'
import { callsRunning, subjectOf } from '../src/threads.ts'
import { until } from './until.ts'

for (const key of ['ANTHROPIC_API_KEY', 'ANTHROPIC_OAUTH_TOKEN', 'OPENAI_API_KEY']) delete process.env[key]
const SUPEREGO = defineApp({ name: 'superego', id: 'superego' })
let dir: string
let home: string
beforeEach(async () => {
  dir = await realpath(await mkdtemp(join(tmpdir(), 'sg-orch-')))
  home = join(dir, 'home')
})
afterEach(async () => {
  delete process.env.SUPEREGO_REPLAY_SPEED
  await rm(dir, { recursive: true, force: true })
})

async function open(extensions: DaemonExtension[] = [], model = 'faux') {
  process.env.SUPEREGO_MODEL = model
  const daemon = await openDaemon({ app: SUPEREGO, dataDir: home, defaultCwd: dir, agentsDir: join(dir, 'agents'), extensions })
  const server = await listen(daemon, join(home, 'superego.sock'))
  const { peer, socket } = await connectSocket(join(home, 'superego.sock'))
  await peer.call('hello', { client: 'test', version: PROTOCOL_VERSION })
  return { peer, daemon, close: async () => { socket.destroy(); server.close(); await daemon.close() } }
}
const find = async (peer: RpcPeer, id: string) => (await peer.call<ThreadInfo[]>('thread.list', {})).find((t) => t.id === id)
const done = (peer: RpcPeer, id: string) => until(async () => (await find(peer, id))?.status.state === 'done')
const write = (folder: string, files: Record<string, string>) => {
  for (const [path, content] of Object.entries(files)) { mkdirSync(join(folder, path, '..'), { recursive: true }); writeFileSync(join(folder, path), content) }
}

it('says the tool call a thread is in now, what it is on and since when; nothing once it ends', async () => {
  let release!: () => void
  const held = new Promise<void>((resolve) => { release = resolve })
  let api!: DaemonApi
  const slow = defineDaemonExtension({
    name: 'slow',
    setup(superego) {
      api = superego
      superego.agent(defineExtension({ name: 'slow', tools: [
        defineTool({ name: 'build', description: 'Build.', parameters: obj({}, { open: true }), async execute() { await held; return { output: [{ type: 'text', text: 'built' }] } } }),
      ] }))
    },
  })
  const turns = join(dir, 'turns.jsonl')
  const turn = (content: unknown[], stopReason: string) => JSON.stringify({ at: 0, provider: 'test', model: 'test', message: { role: 'assistant', content, stopReason } })
  mkdirSync(dir, { recursive: true })
  writeFileSync(turns, [
    turn([{ type: 'toolCall', id: 'c1', name: 'build', arguments: { command: 'pnpm build\n--verbose' } }], 'toolUse'),
    turn([{ type: 'text', text: 'Done.' }], 'stop'),
  ].join('\n') + '\n')
  process.env.SUPEREGO_REPLAY_SPEED = '0'
  const { peer, close } = await open([slow], `replay:${turns}`)
  try {
    const before = Date.now()
    const thread = await peer.call<ThreadInfo>('thread.start', { prompt: 'Build it' })
    await until(async () => (await api.threads.activity(thread.id)) !== undefined)
    const now = await api.threads.activity(thread.id)
    expect(now).toEqual({ tool: 'build', subject: 'pnpm build', command: 'pnpm build\n--verbose', since: expect.any(Number) })
    expect(now!.since).toBeGreaterThanOrEqual(before)
    // The same call keeps the time it was first seen.
    expect((await api.threads.activity(thread.id))!.since).toBe(now!.since)
    release()
    await done(peer, thread.id)
    expect(await api.threads.activity(thread.id)).toBeUndefined()
  } finally {
    release()
    await close()
  }
})

it("reads a call's subject from its arguments, and keeps when each running call was first seen", () => {
  expect(subjectOf({ command: '  git status\nmore' })).toBe('git status')
  expect(subjectOf({ file_path: '/a/b.ts', title: 'x' })).toBe('/a/b.ts')
  expect(subjectOf({ count: 3 })).toBeUndefined()
  expect(subjectOf({ command: 'x'.repeat(200) })).toHaveLength(120)
  const live = (status: string) => ({ run: { taskId: 1, inputs: [], turns: 1 }, tools: [{ callId: 'a', name: 't', status }, { callId: 'b', name: 't', status: 'pending' }] }) as never
  const first = callsRunning(live('running'), undefined, 10)
  expect([...first!]).toEqual([['a', 10]])
  expect([...callsRunning(live('waiting'), first, 20)!]).toEqual([['a', 10]])
  expect(callsRunning(live('done'), first, 30)).toBeUndefined()
  expect(callsRunning({ tools: [{ callId: 'a', name: 't', status: 'running' }] } as never, first)).toBeUndefined()
})

it('starts a thread without optional extensions for its life, and refuses a required or unknown one', async () => {
  const optional = defineDaemonExtension({ name: 'extra', setup(superego) { superego.facts(() => ({ here: true })) } })
  const needed = defineDaemonExtension({ name: 'needed', required: true })
  const { peer, close } = await open([optional, needed])
  const plain = await peer.call<ThreadInfo>('thread.start', {})
  expect(plain.facts).toEqual({ extra: { here: true } })
  const lane = await peer.call<ThreadInfo>('thread.start', { without: ['extra', 'extra'] })
  expect(lane.without).toContain('extra')
  expect(lane.facts).toBeUndefined()
  const report = await peer.call<ExtensionsReport>('extension.inspect', { thread: lane.id })
  expect(report.thread!.without).toContainEqual({ extension: 'extra', why: 'left out as this thread started' })
  await expect(peer.call('thread.start', { without: ['needed'] })).rejects.toMatchObject({ kind: 'invalid', message: expect.stringContaining('required') })
  await expect(peer.call('thread.start', { without: ['nope'] })).rejects.toMatchObject({ kind: 'invalid', message: expect.stringContaining("isn't an extension") })
  await close()
})

/** Lead's half, as a profile has it: its threads, the default profile for a folder, and a settings section. */
const lead = `import { defineDaemonExtension, obj, str } from 'superego'
export default defineDaemonExtension({
  name: 'lead',
  setup(superego) {
    superego.settings.register({ id: 'lead', title: 'Lead', settings: [{ key: 'lead.cap', title: 'Lanes at once', default: 4, type: { type: 'number' } }] })
    superego.method('lead.mine', async () => (await superego.threads.list({ mine: true })).map((t) => t.id))
    superego.method('lead.default', async ({ cwd }) => (await superego.profiles.defaultFor(cwd)) ?? null, { params: obj({ cwd: str() }) })
  },
})
`

it("lists a profile half's own threads, through extends too; says the folder's default and whether it's the half's; registers settings", async () => {
  write(join(home, 'profiles', 'lead'), { 'profile.ts': `import { defineProfile } from 'superego'\nexport default defineProfile({ extensions: ['./lead.ts'] })\n`, 'lead.ts': lead })
  write(join(home, 'profiles', 'mylead'), { 'profile.ts': `import { defineProfile } from 'superego'\nexport default defineProfile({ extends: 'user:lead' })\n` })
  write(join(home, 'profiles', 'worker'), { 'profile.ts': `import { defineProfile } from 'superego'\nexport default defineProfile({})\n` })
  let api!: DaemonApi
  const bundled = defineDaemonExtension({ name: 'bundled', setup(superego) { api = superego } })
  const { peer, close } = await open([bundled])
  const first = await peer.call<ThreadInfo>('thread.start', { cwd: dir, profile: 'lead' })
  const second = await peer.call<ThreadInfo>('thread.start', { cwd: dir, profile: 'mylead' })
  const other = await peer.call<ThreadInfo>('thread.start', { cwd: dir, profile: 'worker' })
  await peer.call<ThreadInfo>('thread.start', { cwd: dir, noProfile: true })
  const mine = await peer.call<string[]>('lead.mine', {})
  expect(mine.sort()).toEqual([first.id, second.id].sort())
  expect(mine).not.toContain(other.id)
  // A bundled extension has no threads of its own.
  await expect(api.threads.list({ mine: true })).rejects.toThrow(/only a profile's half/)

  // The folder's default: none, then one that has the half (through extends), then one that doesn't.
  expect(await peer.call('lead.default', { cwd: dir })).toBeNull()
  await peer.call('settings.set', { key: DEFAULT_PROFILE_SETTING, value: 'mylead' })
  expect(await peer.call('lead.default', { cwd: dir })).toMatchObject({ name: 'mylead', scope: 'user', mine: true })
  await peer.call('settings.set', { key: DEFAULT_PROFILE_SETTING, value: 'worker' })
  expect(await peer.call('lead.default', { cwd: dir })).toMatchObject({ name: 'worker', mine: false })
  // A bundled extension's answer has no `mine`.
  expect(await api.profiles.defaultFor(dir)).toEqual({ name: 'worker', scope: 'user', dir: join(home, 'profiles', 'worker') })

  // Its settings section is there, with its default.
  const { value } = await peer.call<{ value: SettingsSnapshot }>('settings.watch', {})
  expect(value.sections.find((s) => s.id === 'lead')).toMatchObject({ title: 'Lead' })
  expect(value.values['lead.cap']).toBe(4)
  await close()
})

it("shows the settings a profile's half declares before any thread loads it, with a picker of the machine's profiles", async () => {
  const declares = `import { defineDaemonExtension } from 'superego'
export default defineDaemonExtension({
  name: 'lead',
  settings: [{ id: 'lead', title: 'Lead', settings: [
    { key: 'lead.cap', title: 'Lanes at once', default: 4, type: { type: 'number' } },
    { key: 'lead.as', title: 'Lanes run as', default: null, type: { type: 'profile', nullLabel: "The folder's default" } },
  ] }],
  setup(superego) { superego.method('lead.as', async () => superego.settings.get('lead.as')) },
})
`
  write(join(home, 'profiles', 'lead'), { 'profile.ts': `import { defineProfile } from 'superego'\nexport default defineProfile({ extensions: ['./lead.ts'] })\n`, 'lead.ts': declares })
  write(join(home, 'profiles', 'worker'), { 'profile.ts': `import { defineProfile } from 'superego'\nexport default defineProfile({})\n` })
  // A bundled extension's, while it's set up.
  const bundled = defineDaemonExtension({ name: 'bundled', settings: [{ id: 'bundled', title: 'Bundled', settings: [{ key: 'bundled.on', title: 'On', default: true, type: { type: 'boolean' } }] }] })
  const { peer, daemon, close } = await open([bundled])
  await daemon.profilesLoaded
  const snapshot = async () => (await peer.call<{ value: SettingsSnapshot }>('settings.watch', {})).value
  let value = await snapshot()
  expect(value.sections.find((s) => s.id === 'bundled')).toMatchObject({ title: 'Bundled' })
  const section = value.sections.find((s) => s.id === 'lead')
  expect(section?.settings.find((s) => s.key === 'lead.as')).toMatchObject({
    type: 'choice', nullable: true, nullLabel: "The folder's default", options: [expect.objectContaining({ value: 'lead' }), expect.objectContaining({ value: 'worker' })],
  })
  expect(value.values['lead.cap']).toBe(4)
  await expect(peer.call('settings.set', { key: 'lead.as', value: 'nobody' })).rejects.toMatchObject({ kind: 'invalid_setting' })
  await peer.call('settings.set', { key: 'lead.as', value: 'worker' })

  // A thread loads the profile: its half reads the setting, and the section stays, once.
  await peer.call<ThreadInfo>('thread.start', { cwd: dir, profile: 'lead' })
  expect(await peer.call('lead.as', {})).toBe('worker')
  value = await snapshot()
  expect(value.sections.filter((s) => s.id === 'lead')).toHaveLength(1)
  await close()
})

it("knows a profile half's threads by their profiles' files, loaded or not: archived ones and those of a profile extending it", async () => {
  const half = `import { defineDaemonExtension, bool, obj, opt, str } from 'superego'
export default defineDaemonExtension({
  name: 'lead',
  setup(superego) {
    superego.method('lead.mine', async ({ archived }) => (await superego.threads.list({ mine: true, archived })).map((t) => t.id), { params: obj({ archived: opt(bool()) }) })
    superego.method('lead.find', async ({ cwd, name }) => (await superego.profiles.find(cwd, name)) ?? null, { params: obj({ cwd: str(), name: str() }) })
  },
})
`
  write(join(home, 'profiles', 'lead'), { 'profile.ts': `import { defineProfile } from 'superego'\nexport default defineProfile({ extensions: ['./lead.ts'] })\n`, 'lead.ts': half })
  write(join(home, 'profiles', 'mylead'), { 'profile.ts': `import { defineProfile } from 'superego'\nexport default defineProfile({ extends: 'user:lead' })\n` })
  write(join(home, 'profiles', 'worker'), { 'profile.ts': `import { defineProfile } from 'superego'\nexport default defineProfile({})\n` })
  let { peer, daemon, close } = await open()
  const old = await peer.call<ThreadInfo>('thread.start', { cwd: dir, profile: 'mylead' })
  await peer.call('thread.archive', { thread: old.id })
  await close()

  // Again: the archived thread's profile isn't loaded, only Lead's own, as a thread starts with it.
  ;({ peer, daemon, close } = await open())
  await daemon.profilesLoaded
  const lead = await peer.call<ThreadInfo>('thread.start', { cwd: dir, profile: 'lead' })
  await peer.call<ThreadInfo>('thread.start', { cwd: dir, profile: 'worker' })
  expect(await peer.call('lead.mine', {})).toEqual([lead.id])
  expect(await peer.call('lead.mine', { archived: true })).toEqual([old.id])
  expect(await peer.call('lead.find', { cwd: dir, name: 'mylead' })).toMatchObject({ name: 'mylead', mine: true })
  expect(await peer.call('lead.find', { cwd: dir, name: 'worker' })).toMatchObject({ name: 'worker', mine: false })
  expect(await peer.call('lead.find', { cwd: dir, name: 'nobody' })).toBeNull()
  await close()
})

it('keeps profiles.find and defaultFor metadata-only while profiles.resolve loads one selected profile', async () => {
  const ranMarker = join(dir, 'ran.txt')
  write(join(dir, '.superego', 'profiles', 'unapproved'), {
    'profile.ts': `import { writeFileSync } from 'node:fs'\nwriteFileSync(${JSON.stringify(ranMarker)}, 'executed')\nexport default { prompt: 'nope' }\n`,
  })
  write(join(dir, '.superego', 'profiles', 'broken'), {
    'profile.ts': 'export default {\n',
  })
  write(join(home, 'profiles', 'scoped'), {
    'profile.ts': `export default { agent: ['superego'], without: ['thread-reports'], prompt: 'scoped' }\n`,
  })
  let api!: DaemonApi
  const bundled = defineDaemonExtension({ name: 'bundled', setup(superego) { api = superego } })
  const { peer, close } = await open([bundled])
  try {
    // find and defaultFor return metadata only and never execute profile code.
    const found = await api.profiles.find(dir, 'unapproved')
    expect(found).toEqual({ name: 'unapproved', scope: 'project', dir: join(dir, '.superego', 'profiles', 'unapproved') })
    await expect(api.profiles.resolve(dir, 'unapproved')).rejects.toMatchObject({ kind: 'profile_not_allowed' })
    const { existsSync } = await import('node:fs')
    expect(existsSync(ranMarker)).toBe(false)

    // Allowed broken profile surfaces its load failure through resolve.
    await peer.call('profile.allow', { cwd: dir, name: 'broken' })
    await expect(api.profiles.resolve(dir, 'broken')).rejects.toThrow()

    // Valid profile returns agents and without exclusions; unknown returns undefined.
    expect(await api.profiles.resolve(dir, 'scoped')).toEqual({
      name: 'scoped',
      scope: 'user',
      dir: join(home, 'profiles', 'scoped'),
      agents: ['superego'],
      without: ['thread-reports'],
    })
    expect(await api.profiles.resolve(dir, 'missing')).toBeUndefined()
  } finally {
    await close()
  }
})
