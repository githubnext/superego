import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { hostname, tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { defineApp, PROFILE_CHANGED, PROFILE_DEVELOPMENT, PROTOCOL_VERSION, type ProfileDevelopment, type ThreadInfo } from '@superegotools/protocol'
import { connectSocket, listen, openDaemon } from '../src/index.ts'
import { hashProfile } from '../src/profiles.ts'
import { until } from './until.ts'

const original = '\uFEFFexport default {}\r\n// first\r\n'
const edited = original.replace('first', 'second')
let dir: string
beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), 'profile-write-')) })
afterEach(async () => { vi.unstubAllEnvs(); await rm(dir, { recursive: true, force: true }) })

async function setup(calls: { name: string; arguments: object }[] = []) {
  const cwd = join(dir, 'repo')
  const profile = join(cwd, '.superego/profiles/p')
  const path = join(profile, 'profile.ts')
  mkdirSync(profile, { recursive: true })
  writeFileSync(path, original)
  const recording = join(dir, 'turns.jsonl')
  const turn = (part: object, stopReason: string) => JSON.stringify({ at: 0, provider: 'x', model: 'x', message: { role: 'assistant', content: [part], stopReason } }) + '\n'
  writeFileSync(recording, calls.map((call, i) => turn({ type: 'toolCall', id: `c${i}`, ...call }, 'toolUse')).join('') + turn({ type: 'text', text: 'done' }, 'stop'))
  vi.stubEnv('SUPEREGO_MODEL', `replay:${recording}`)
  vi.stubEnv('SUPEREGO_REPLAY_SPEED', '0')
  const daemon = await openDaemon({ app: defineApp({ name: 'superego', id: 'superego' }), dataDir: join(dir, 'home'), defaultCwd: cwd, confirmDevelopment: async () => true })
  const sock = join(dir, 'daemon.sock')
  const server = await listen(daemon, sock)
  const { peer, socket } = await connectSocket(sock)
  const hello = { client: 'superego-app', label: hostname(), version: PROTOCOL_VERSION }
  await peer.call('hello', hello)
  const { hash } = await peer.call<{ hash: string }>('profile.allow', { cwd, name: 'p' })
  const { id: thread } = await peer.call<ThreadInfo>('thread.start', { cwd, noProfile: true })
  await peer.call('profile.reload', { cwd, name: 'p' })
  const watch = { thread, path }
  const { sub, content: before, editor } = await peer.call<{ sub: string; content: string; editor?: boolean }>('file.watch', watch)
  expect(editor).toBe(true)
  await peer.call('action.run', { id: 'profile.develop', params: { dir: profile, hash, start: true } })
  const read = async <T>(key: string) => (await peer.call<{ value: T }>('value.watch', { key })).value
  const active = () => read<ProfileDevelopment | null>(PROFILE_DEVELOPMENT)
  const close = async () => { socket.destroy(); server.close(); await daemon.close() }
  return { peer, close, active, read, path, cwd, profile, sock, hello, params: { ...watch, sub, before, content: edited } }
}

it('saves the watched input, reloads, and surfaces a broken edit', async () => {
  const { peer, params, active, profile, close, read } = await setup()
  try {
    const revision = async () => (await read<{ revision: number }>(PROFILE_CHANGED)).revision
    const was = await revision()
    await peer.call('file.saveEditor', params)
    await until(async () => await revision() >= was + 2) // save, then reload
    expect((await active())?.hash).toBe(await hashProfile(profile))
    await peer.call('file.saveEditor', { ...params, before: edited, content: 'export default {' })
    await until(async () => !!(await read<{ error?: string }>(PROFILE_CHANGED))?.error)
    expect(await active()).toBeNull()
  } finally { await close() }
})

it.each(['cli', 'rpc', 'relay', 'spoof', 'closed', 'external'])('does not advance consent: %s', async (scenario) => {
  const { peer, params, active, profile, path, close, sock, hello } = await setup()
  try {
    const plain = { thread: params.thread, path, content: edited }
    if (scenario === 'cli') await peer.call('action.run', { id: 'file.write', exposure: 'cli', params: plain })
    if (scenario === 'rpc') await peer.call('file.write', plain)
    if (scenario === 'relay') await peer.call('relay.as', { caller: {}, method: 'file.saveEditor', params })
    if (scenario === 'spoof') {
      const other = await connectSocket(sock)
      try {
        await other.peer.call('hello', hello)
        const { sub } = await other.peer.call<{ sub: string }>('file.watch', { thread: params.thread, path })
        await other.peer.call('file.saveEditor', { ...params, sub })
      } finally { other.socket.destroy() }
    }
    if (scenario === 'closed') { await peer.call('unwatch', { sub: params.sub }); await peer.call('file.saveEditor', params) }
    if (scenario === 'external') { writeFileSync(path, '// pulled'); await peer.call('file.saveEditor', params) }
    expect(readFileSync(path, 'utf8')).toBe(['closed', 'spoof', 'relay'].includes(scenario) ? original : edited)
    if (['cli', 'rpc', 'external'].includes(scenario)) expect((await active())?.hash).not.toBe(await hashProfile(profile))
  } finally { await close() }
})

it.each(['edit', 'write', 'create', 'bash', 'external', 'other project'])('native replay: %s', async (scenario) => {
  const file = scenario === 'create' ? 'helper.ts' : 'profile.ts'
  const path = `.superego/profiles/p/${file}`
  const call = scenario === 'edit' ? { name: 'edit', arguments: { path, edits: [{ oldText: 'first', newText: 'second' }] } }
    : scenario === 'bash' ? { name: 'bash', arguments: { command: `printf '%s' '${edited}' > ${path}` } }
      : { name: 'write', arguments: { path: scenario === 'other project' ? join(dir, 'repo', path) : path, content: edited } }
  const { peer, active, profile, cwd, close } = await setup([call])
  try {
    if (scenario === 'external') writeFileSync(join(profile, file), '// pulled')
    const { id } = await peer.call<ThreadInfo>('thread.start', { cwd: scenario === 'other project' ? dir : cwd, noProfile: true, prompt: 'go' })
    await until(async () => (await peer.call<ThreadInfo[]>('thread.list', {})).find((t) => t.id === id)?.status.state === 'done')
    expect(readFileSync(join(profile, file), 'utf8')).toBe(edited)
    expect((await active())?.hash === await hashProfile(profile)).toBe(['edit', 'write', 'create'].includes(scenario))
  } finally { await close() }
})
