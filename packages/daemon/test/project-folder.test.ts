// A project's folder that isn't there yet (project-folder.ts): project.folder says whether project.create's `create`
// would make it, and project.create makes it, with its parents only under the home folder, before the project.
import { chmodSync, existsSync, mkdirSync, statSync, writeFileSync } from 'node:fs'
import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { defineApp, PROTOCOL_VERSION, type Project, type RpcPeer } from '@superegotools/protocol'
import { connectSocket, listen, openDaemon } from '../src/index.ts'

const SUPEREGO = defineApp({ name: 'superego', id: 'superego' })
let dir: string
let data: string
let user: string
const was = process.env.HOME

const open = async () => {
  process.env.SUPEREGO_MODEL = 'faux'
  const daemon = await openDaemon({ app: SUPEREGO, dataDir: data, defaultCwd: dir })
  const server = await listen(daemon, join(data, 'superego.sock'))
  const { peer, socket } = await connectSocket(join(data, 'superego.sock'))
  await peer.call('hello', { client: 'test', version: PROTOCOL_VERSION })
  return { peer, close: async () => { socket.destroy(); server.close(); await daemon.close() } }
}
const run = <T = unknown>(peer: RpcPeer, id: string, params: Record<string, unknown> = {}) => peer.call<T>('action.run', { id, params })

beforeEach(async () => {
  dir = await realpath(await mkdtemp(join(tmpdir(), 'sg-pf-')))
  data = join(dir, 'data')
  user = join(dir, 'user')
  mkdirSync(user)
  process.env.HOME = user
})
afterEach(async () => {
  process.env.HOME = was
  await rm(dir, { recursive: true, force: true })
})

it('makes a missing folder under the home folder, parents and all, from ~, and no repository in it', async () => {
  const { peer, close } = await open()
  const skippy = join(user, 'dev', 'skippy')
  await expect(run(peer, 'project.folder', { path: '~/dev/skippy' })).rejects.toMatchObject({ kind: 'not_found' })
  // Without `create`, as before: no folder, no project.
  await expect(run(peer, 'project.create', { path: '~/dev/skippy' })).rejects.toMatchObject({ kind: 'invalid' })
  expect(existsSync(skippy)).toBe(false)

  const made = await run<Project>(peer, 'project.create', { path: '~/dev/skippy', create: true })
  expect(made).toMatchObject({ name: 'skippy', paths: [skippy] })
  expect(statSync(skippy).isDirectory()).toBe(true)
  expect(existsSync(join(skippy, '.git'))).toBe(false)
  // There now: what it is as a project.
  expect(await run(peer, 'project.folder', { path: skippy })).toEqual({ root: skippy, project: made.id })
  await close()
})

it('makes one outside the home folder only where its parent is, and says why not elsewhere', async () => {
  const { peer, close } = await open()
  const beside = join(dir, 'beside')
  await expect(run(peer, 'project.folder', { path: beside })).rejects.toMatchObject({ kind: 'not_found' })
  expect(await run<Project>(peer, 'project.create', { path: beside, create: true })).toMatchObject({ paths: [beside] })

  const far = join(dir, 'elsewhere', 'deep', 'skippy')
  await expect(run(peer, 'project.folder', { path: far })).rejects.toMatchObject({ kind: 'invalid', message: expect.stringMatching(/isn't there either.*home folder/) })
  await expect(run(peer, 'project.create', { path: far, create: true })).rejects.toThrow(/home folder/)
  expect(existsSync(join(dir, 'elsewhere'))).toBe(false)
  // Nor a path from wherever the daemon runs.
  await expect(run(peer, 'project.create', { path: 'skippy', create: true })).rejects.toThrow(/full path/)
  await close()
})

it('says what is in the way: a file there, or a folder it may not write in', async () => {
  const { peer, close } = await open()
  writeFileSync(join(user, 'notes'), 'x')
  await expect(run(peer, 'project.folder', { path: '~/notes' })).rejects.toMatchObject({ kind: 'invalid', message: '~/notes is a file, not a folder' })
  await expect(run(peer, 'project.create', { path: '~/notes', create: true })).rejects.toThrow('~/notes is a file, not a folder')
  await expect(run(peer, 'project.create', { path: '~/notes/skippy', create: true })).rejects.toThrow(/is a file, not a folder|a file is in the way/)

  mkdirSync(join(user, 'locked'))
  chmodSync(join(user, 'locked'), 0o500)
  try {
    await expect(run(peer, 'project.create', { path: '~/locked/skippy', create: true })).rejects.toThrow("Couldn't make ~/locked/skippy: no permission")
  } finally {
    chmodSync(join(user, 'locked'), 0o700)
  }
  await close()
})
