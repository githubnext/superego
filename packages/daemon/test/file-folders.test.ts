// file.folders: the folders in a folder on the daemon's machine, for a window's folder field (its suggestions, and
// browsing a machine whose disk the window can't see).
import { chmodSync, mkdirSync, symlinkSync, writeFileSync } from 'node:fs'
import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { defineApp, FEATURES, PROTOCOL_VERSION, type RpcPeer } from '@superegotools/protocol'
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
  const hello = await peer.call<{ features?: string[] }>('hello', { client: 'test', version: PROTOCOL_VERSION })
  return { peer, hello, close: async () => { socket.destroy(); server.close(); await daemon.close() } }
}
const list = (peer: RpcPeer, path: string, hidden?: boolean) => peer.call<{ path: string; folders: string[] }>('action.run', { id: 'file.folders', params: { path, ...(hidden ? { hidden } : {}) } })

beforeEach(async () => {
  dir = await realpath(await mkdtemp(join(tmpdir(), 'sg-fl-')))
  data = join(dir, 'data')
  user = join(dir, 'user')
  for (const name of ['dev/superego', 'dev/Ledger', 'dev/.cache', 'notes']) mkdirSync(join(user, name), { recursive: true })
  writeFileSync(join(user, 'dev', 'README.md'), '')
  symlinkSync(join(user, 'notes'), join(user, 'dev', 'notes-link'))
  symlinkSync(join(user, 'dev', 'README.md'), join(user, 'dev', 'readme-link'))
  process.env.HOME = user
})
afterEach(async () => {
  process.env.HOME = was
  await rm(dir, { recursive: true, force: true })
})

it("lists a folder's folders by name, links to folders too, from ~, the dotted ones only when asked", async () => {
  const { peer, hello, close } = await open()
  expect(FEATURES).toContain('file-folders')
  expect(hello.features).toContain('file-folders')
  expect(await list(peer, '~/dev')).toEqual({ path: join(user, 'dev'), folders: ['Ledger', 'notes-link', 'superego'] })
  expect(await list(peer, '~/dev/', true)).toEqual({ path: join(user, 'dev'), folders: ['.cache', 'Ledger', 'notes-link', 'superego'] })
  expect(await list(peer, '~')).toEqual({ path: user, folders: ['dev', 'notes'] })
  expect(await list(peer, join(user, 'notes'))).toEqual({ path: join(user, 'notes'), folders: [] })
  await close()
})

it('says why a folder can’t be listed', async () => {
  const { peer, close } = await open()
  await expect(list(peer, '~/nowhere')).rejects.toMatchObject({ kind: 'not_found', message: "~/nowhere isn't there" })
  await expect(list(peer, '~/dev/README.md')).rejects.toMatchObject({ kind: 'invalid', message: "~/dev/README.md isn't a folder" })
  if (process.getuid?.() !== 0) {
    chmodSync(join(user, 'notes'), 0o000)
    await expect(list(peer, '~/notes')).rejects.toMatchObject({ kind: 'forbidden', message: 'No permission to read ~/notes' })
    chmodSync(join(user, 'notes'), 0o755)
  }
  await close()
})
