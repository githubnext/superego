// Projects across machines (the daemon's project-sync.ts): a daemon that reaches another keeps their projects in step.
// The same project (same id: a committed project file's, or joined by an exact remote) has the newer of each machine's
// name, icon and settings on both, a machine that was off catching up when it's reached; a checkout or a project
// with the same remote elsewhere joins, a fork's doesn't, and a join is undone. Both daemons run here, headless.
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { connectSocket, listen, openDaemon } from '@superegotools/daemon'
import { defineApp, PROTOCOL_VERSION, type Project, type ProjectRecord, type RpcPeer } from '@superegotools/protocol'
import { machineHub, MachineStore } from '../src/index.ts'

const hubApp = defineApp({ name: 'hub', id: 'hubtest' })
const boxApp = defineApp({ name: 'box', id: 'boxtest' })
for (const key of ['ANTHROPIC_API_KEY', 'ANTHROPIC_OAUTH_TOKEN', 'OPENAI_API_KEY']) delete process.env[key]

let dir: string
const cleanups: (() => unknown)[] = []
beforeEach(async () => {
  dir = await realpath(await mkdtemp(join(tmpdir(), 'superego-psync-')))
  process.env.HUBTEST_MODEL = 'faux'
  process.env.BOXTEST_MODEL = 'faux'
})
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
  await rm(dir, { recursive: true, force: true })
  delete process.env.HUBTEST_MODEL
  delete process.env.BOXTEST_MODEL
})

const until = async (check: () => boolean | Promise<boolean>, ms = 10_000) => {
  const end = Date.now() + ms
  while (!(await check())) {
    if (Date.now() > end) throw new Error('timed out')
    await new Promise((resolve) => setTimeout(resolve, 25))
  }
}
const tick = () => new Promise((resolve) => setTimeout(resolve, 5))

/** A checkout at `path` with `origin` (none: no remote), and a committed project file if `id`. */
function checkout(path: string, origin?: string, id?: string) {
  mkdirSync(path, { recursive: true })
  execFileSync('git', ['init', '-q', path])
  if (origin) execFileSync('git', ['-C', path, 'remote', 'add', 'origin', origin])
  if (id) {
    mkdirSync(join(path, '.superego'), { recursive: true })
    writeFileSync(join(path, '.superego', 'project.json'), JSON.stringify({ id }))
  }
  return path
}

/** A daemon on a socket of its own, reaching the box when given it; and a client of it. */
async function start(name: 'hub' | 'box', box?: { socket: string }) {
  const dataDir = join(dir, name)
  let reach: Parameters<typeof openDaemon>[0]['reach']
  if (box) {
    const script = join(dir, 'splice.cjs')
    await writeFile(script, "const s = require('net').connect(process.argv[2]); process.stdin.pipe(s); s.pipe(process.stdout); s.on('close', () => process.exit(0)); s.on('error', () => process.exit(1))\n")
    const store = new MachineStore(dataDir)
    if (!store.list().length) await store.add({ label: 'Box', via: `'${process.execPath}' '${script}' '${box.socket}'` })
    await store.close()
    reach = (self) => machineHub({ app: hubApp, dataDir, self })
  }
  const daemon = await openDaemon({ app: name === 'hub' ? hubApp : boxApp, dataDir, defaultCwd: dir, agentsDir: join(dir, 'agents'), ...(reach ? { reach } : {}) })
  const socket = join(dir, `${name}.sock`)
  const server = await listen(daemon, socket)
  const { peer, socket: conn } = await connectSocket(socket)
  await peer.call('hello', { client: 'test', version: PROTOCOL_VERSION })
  const close = async () => { conn.destroy(); server.close(); await daemon.close() }
  cleanups.push(close)
  return { daemon, dataDir, socket, peer, close }
}

const run = <T = unknown>(peer: RpcPeer, id: string, params: Record<string, unknown> = {}) => peer.call<T>('action.run', { id, params })
const list = (peer: RpcPeer) => run<Project[]>(peer, 'project.list')
const one = async (peer: RpcPeer, id: string) => (await list(peer)).find((p) => p.id === id)

it('keeps a project of the same committed id in step both ways: its name, icon image and settings', async () => {
  const box = await start('box')
  const hub = await start('hub', box)
  checkout(join(dir, 'mac', 'acme'), 'git@github.com:acme/acme.git', 'acme-team')
  checkout(join(dir, 'workbox', 'acme'), 'https://github.com/acme/acme', 'acme-team')
  await hub.peer.call('thread.start', { cwd: join(dir, 'mac', 'acme') })
  await box.peer.call('thread.start', { cwd: join(dir, 'workbox', 'acme') })
  // Each has it, by its file, at its own path.
  expect(await one(hub.peer, 'acme-team')).toMatchObject({ paths: [join(dir, 'mac', 'acme')] })
  expect(await one(box.peer, 'acme-team')).toMatchObject({ paths: [join(dir, 'workbox', 'acme')] })

  // Renamed here: there too.
  await run(hub.peer, 'project.update', { id: 'acme-team', name: 'Acme', settings: { anything: 1 } })
  await until(async () => (await one(box.peer, 'acme-team'))?.name === 'Acme')
  expect(await one(box.peer, 'acme-team')).toMatchObject({ settings: { anything: 1 }, paths: [join(dir, 'workbox', 'acme')] })

  // Changed there (the newer): here too.
  await tick()
  await run(box.peer, 'project.update', { id: 'acme-team', name: 'Acme Co', settings: { profile: false } })
  await until(async () => (await one(hub.peer, 'acme-team'))?.name === 'Acme Co')
  expect((await one(hub.peer, 'acme-team'))!.settings).toEqual({ anything: 1, profile: false })

  // An image icon goes with its bytes, into the project's own folder there.
  await tick()
  const image = join(dir, 'logo.svg')
  await writeFile(image, '<svg>acme</svg>')
  await run(hub.peer, 'project.update', { id: 'acme-team', icon: image })
  const there = join(box.dataDir, 'projects', 'acme-team', 'icon.svg')
  await until(async () => (await one(box.peer, 'acme-team'))?.icon === there)
  expect(await readFile(there, 'utf8')).toBe('<svg>acme</svg>')
  // Gone here: gone there.
  await tick()
  await run(hub.peer, 'project.update', { id: 'acme-team', icon: '🦊' })
  await until(async () => (await one(box.peer, 'acme-team'))?.icon === '🦊')
  expect(existsSync(there)).toBe(false)
  expect(existsSync(join(hub.dataDir, 'projects', 'acme-team'))).toBe(false)
})

it("catches a machine that was off up when it's reached again: the newer wins", async () => {
  checkout(join(dir, 'mac', 'acme'), undefined, 'acme-team')
  checkout(join(dir, 'workbox', 'acme'), undefined, 'acme-team')
  // The hub, alone, renames it first.
  const alone = await start('hub')
  await alone.peer.call('thread.start', { cwd: join(dir, 'mac', 'acme') })
  await run(alone.peer, 'project.update', { id: 'acme-team', name: 'Old name' })
  await alone.close()
  cleanups.pop()
  await tick()
  // The box, later.
  const box = await start('box')
  await box.peer.call('thread.start', { cwd: join(dir, 'workbox', 'acme') })
  await run(box.peer, 'project.update', { id: 'acme-team', name: 'New name' })
  // Reached again: the box's is newer.
  const hub = await start('hub', box)
  await until(async () => (await one(hub.peer, 'acme-team'))?.name === 'New name')
  expect((await one(box.peer, 'acme-team'))!.name).toBe('New name')
})

it("joins a checkout with exactly the project's remote, not a fork's, and undoes it", async () => {
  const box = await start('box')
  const mac = checkout(join(dir, 'mac', 'acme'), 'git@github.com:acme/acme.git')
  const work = checkout(join(dir, 'workbox', 'acme'), 'https://github.com/acme/acme.git')
  const fork = checkout(join(dir, 'workbox', 'fork'), 'git@github.com:someone/acme.git')
  // Threads worked in both checkouts there: the box has seen them, in no project.
  await box.peer.call('thread.start', { cwd: work })
  await box.peer.call('thread.start', { cwd: fork })
  expect(await list(box.peer)).toEqual([])

  const hub = await start('hub', box)
  const made = await run<Project>(hub.peer, 'project.create', { path: mac, name: 'Acme', icon: '🚀' })
  // The box's checkout of that remote joins it: the same id, its name and icon, its own path; the fork's doesn't.
  await until(async () => (await list(box.peer)).length === 1)
  expect(await list(box.peer)).toMatchObject([{ id: made.id, name: 'Acme', icon: '🚀', paths: [work], joined: 'remote', remote: 'github.com/acme/acme' }])
  expect((await one(hub.peer, made.id))!.joined).toBeUndefined()

  // Undone there: back in no project, and not joined again by a change here.
  expect(await run(box.peer, 'project.unjoin', { id: made.id })).toBeNull()
  await run(hub.peer, 'project.update', { id: made.id, name: 'Acme Inc' })
  await new Promise((resolve) => setTimeout(resolve, 300))
  expect(await list(box.peer)).toEqual([])
  await expect(run(hub.peer, 'project.unjoin', { id: made.id })).rejects.toMatchObject({ kind: 'invalid' })

  // A path added there on purpose (superego project path add -m): it's the project's again, as asked.
  const [record] = await run<ProjectRecord[]>(hub.peer, 'project.records')
  expect(await run(box.peer, 'project.join', { project: record, path: work })).toMatchObject({ id: made.id, name: 'Acme Inc', paths: [work] })
  expect((await one(box.peer, made.id))!.joined).toBeUndefined()
})

it('joins two projects of the same remote under the first made, and undoes it, keeping them apart', async () => {
  const mac = checkout(join(dir, 'mac', 'acme'), 'git@github.com:acme/acme.git')
  const work = checkout(join(dir, 'workbox', 'acme'), 'git@github.com:acme/acme.git')
  const alone = await start('hub')
  const first = await run<Project>(alone.peer, 'project.create', { path: mac, name: 'Acme' })
  await alone.close()
  cleanups.pop()
  await tick()
  const box = await start('box')
  const later = await run<Project>(box.peer, 'project.create', { path: work, name: 'Acme there' })
  await tick()
  await run(box.peer, 'project.update', { id: later.id, settings: { anything: true } })

  // Reached: the box's takes the first's id; what was said last (the box's) wins on both.
  const hub = await start('hub', box)
  await until(async () => (await one(box.peer, first.id))?.joined === 'remote')
  expect(await one(box.peer, later.id)).toBeUndefined()
  await until(async () => (await one(hub.peer, first.id))?.name === 'Acme there')
  expect(await one(box.peer, first.id)).toMatchObject({ name: 'Acme there', paths: [work], settings: { anything: true } })

  // Undone: the box's is its own again, and stays so.
  expect(await run(box.peer, 'project.unjoin', { id: first.id })).toMatchObject({ id: later.id, paths: [work] })
  await run(hub.peer, 'project.update', { id: first.id, name: 'Acme here' })
  expect((await run<ProjectRecord[]>(box.peer, 'project.records'))[0]!.apart).toEqual([first.id])
  await new Promise((resolve) => setTimeout(resolve, 300))
  expect((await list(box.peer)).map((p) => p.id)).toEqual([later.id])
  expect((await list(hub.peer)).map((p) => p.id)).toEqual([first.id])
  expect((await one(box.peer, later.id))!.name).toBe('Acme there')
})

it("keeps each machine's own settings and conversation, whichever machine changed what last: one's never loses another's", async () => {
  checkout(join(dir, 'mac', 'acme'), undefined, 'acme-team')
  checkout(join(dir, 'workbox', 'acme'), undefined, 'acme-team')
  // Apart, each records its own lead; the box renames it after.
  const alone = await start('hub')
  await alone.peer.call('thread.start', { cwd: join(dir, 'mac', 'acme') })
  await run(alone.peer, 'project.update', { id: 'acme-team', here: { tone: 'mac-lead' }, conversation: 'mac-1' })
  await alone.close()
  cleanups.pop()
  await tick()
  const box = await start('box')
  await box.peer.call('thread.start', { cwd: join(dir, 'workbox', 'acme') })
  await run(box.peer, 'project.update', { id: 'acme-team', here: { tone: 'box-lead' }, conversation: 'box-1' })
  await tick()
  await run(box.peer, 'project.update', { id: 'acme-team', name: 'Acme' })
  const mac = (await readFile(join(dir, 'hub', 'machine-id'), 'utf8')).trim()
  const work = (await readFile(join(box.dataDir, 'machine-id'), 'utf8')).trim()
  const both = { [mac]: { tone: 'mac-lead' }, [work]: { tone: 'box-lead' } }

  // Reached: the box's name (the newer), and both leads, on both.
  const hub = await start('hub', box)
  await until(async () => (await one(hub.peer, 'acme-team'))?.name === 'Acme')
  await until(async () => JSON.stringify((await one(hub.peer, 'acme-team'))?.machineSettings) === JSON.stringify(both))
  await until(async () => Object.keys((await one(box.peer, 'acme-team'))?.machineSettings ?? {}).length === 2)
  expect((await one(box.peer, 'acme-team'))!.machineSettings).toEqual(both)
  expect((await one(box.peer, 'acme-team'))!.conversations).toEqual({ [mac]: 'mac-1', [work]: 'box-1' })
  expect((await one(hub.peer, 'acme-team'))!.conversations).toEqual({ [mac]: 'mac-1', [work]: 'box-1' })

  // A machine's own changed later, the record otherwise as it was: there too, and nothing else of it changes.
  await tick()
  await run(hub.peer, 'project.update', { id: 'acme-team', here: { tone: 'mac-lead-2' } })
  await until(async () => (await one(box.peer, 'acme-team'))?.machineSettings?.[mac]?.tone === 'mac-lead-2')
  expect(await one(box.peer, 'acme-team')).toMatchObject({ name: 'Acme', machineSettings: { [work]: { tone: 'box-lead' } }, conversations: { [mac]: 'mac-1', [work]: 'box-1' } })
  // Its conversation the same: another machine's own setting changes nothing of it.
  await tick()
  await run(hub.peer, 'project.update', { id: 'acme-team', conversation: 'mac-2' })
  await until(async () => (await one(box.peer, 'acme-team'))?.conversations?.[mac] === 'mac-2')
  expect((await one(box.peer, 'acme-team'))!.machineSettings![mac]).toEqual({ tone: 'mac-lead-2' })
})

it('keeps a project made apart from another of its remote apart', async () => {
  const mac = checkout(join(dir, 'mac', 'acme'), 'git@github.com:acme/acme.git')
  const work = checkout(join(dir, 'workbox', 'acme'), 'git@github.com:acme/acme.git')
  const box = await start('box')
  const hub = await start('hub', box)
  const first = await run<Project>(hub.peer, 'project.create', { path: mac, name: 'Acme' })
  // A separate project of the same repository, on purpose: not joined to the first.
  const apart = await run<Project>(box.peer, 'project.create', { path: work, name: 'Acme experiments', apart: [first.id] })
  await tick()
  await run(hub.peer, 'project.update', { id: first.id, name: 'Acme here' })
  await new Promise((resolve) => setTimeout(resolve, 300))
  expect((await list(box.peer)).map((p) => p.id)).toEqual([apart.id])
  expect((await list(hub.peer)).map((p) => p.id)).toEqual([first.id])
})

it("empties a machine's own settings on the other once it no longer has the project, whichever reaches which", async () => {
  for (const id of ['acme-team', 'site-team']) {
    checkout(join(dir, 'mac', id), undefined, id)
    checkout(join(dir, 'workbox', id), undefined, id)
  }
  const box = await start('box')
  const hub = await start('hub', box)
  const mac = (await readFile(join(dir, 'hub', 'machine-id'), 'utf8')).trim()
  const work = (await readFile(join(box.dataDir, 'machine-id'), 'utf8')).trim()
  for (const id of ['acme-team', 'site-team']) {
    await hub.peer.call('thread.start', { cwd: join(dir, 'mac', id) })
    await box.peer.call('thread.start', { cwd: join(dir, 'workbox', id) })
    await run(box.peer, 'project.update', { id, here: { tone: 'box-lead' } })
    await run(hub.peer, 'project.update', { id, here: { tone: 'mac-lead' } })
    await until(async () => (await one(hub.peer, id))?.machineSettings?.[work]?.tone === 'box-lead')
    await until(async () => (await one(box.peer, id))?.machineSettings?.[mac]?.tone === 'mac-lead')
  }

  // Removed from the box (which the Mac reaches): its lead there is no longer the project's; the Mac's stays.
  await run(box.peer, 'project.remove', { id: 'acme-team' })
  await until(async () => (await one(hub.peer, 'acme-team'))?.machineSettings?.[work]?.tone === undefined)
  expect((await one(hub.peer, 'acme-team'))!.machineSettings).toEqual({ [mac]: { tone: 'mac-lead' }, [work]: {} })
  // Removed from the Mac: the box's record forgets the Mac's lead.
  await run(hub.peer, 'project.remove', { id: 'site-team' })
  await until(async () => (await one(box.peer, 'site-team'))?.machineSettings?.[mac]?.tone === undefined)
  expect((await one(box.peer, 'site-team'))!.machineSettings).toEqual({ [mac]: {}, [work]: { tone: 'box-lead' } })
  expect(await one(box.peer, 'acme-team')).toBeUndefined()
  expect(await one(hub.peer, 'site-team')).toBeUndefined()
})
