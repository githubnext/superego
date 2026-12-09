// One daemon per data folder: a second one started on it, at once or later, leaves without opening anything there and
// exits 0 (a service doesn't start it again); the claim goes with a daemon that dies, and passes to a restart's successor.
import { spawn, type ChildProcess } from 'node:child_process'
import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { PROTOCOL_VERSION, type Hello } from '@superego/protocol'
import { claimDataDir } from '../src/claim.ts'
import { connectSocket, isListening } from '../src/server.ts'
import { until } from './until.ts'

const fixture = (name: string) => join(import.meta.dirname, 'fixtures/claim', name)
let dir: string
const pids: number[] = []

type Run = { child: ChildProcess; pid: number; stderr: () => string; exited: Promise<number | null> }
function run(script: string, args: string[] = []): Run {
  const child = spawn(process.execPath, [fixture(script), ...args], {
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, SUPEREGO_HOME: dir, SUPEREGO_SOCKET: '', SUPEREGO_SERVICE: '', SUPEREGO_MODEL: 'faux', SUPEREGO_LOGIN_ENV: 'off', SUPEREGO_AGENTS: join(dir, 'agents'), ANTHROPIC_API_KEY: '', OPENAI_API_KEY: '' },
  })
  let stderr = ''
  child.stderr!.on('data', (chunk) => { stderr += chunk })
  pids.push(child.pid!)
  const exited = new Promise<number | null>((resolve) => child.once('exit', (code) => resolve(code)))
  return { child, pid: child.pid!, stderr: () => stderr, exited }
}

const socket = () => join(dir, 'superego.sock')
/** The pid of the daemon answering on the folder's socket. */
async function serving(): Promise<number> {
  const { peer, socket: conn } = await connectSocket(socket())
  try { return (await peer.call<Hello>('hello', { client: 'test', version: PROTOCOL_VERSION })).machine.pid } finally { conn.destroy() }
}
const alive = (pid: number) => { try { process.kill(pid, 0); return true } catch { return false } }
const STARTING = 60_000

beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), 'superego-claim-')) })
afterEach(async () => {
  for (const pid of pids) try { process.kill(pid, 'SIGKILL') } catch { /* gone */ }
  pids.length = 0
  await rm(dir, { recursive: true, force: true })
})

it('serves one of two daemons started at once; the other exits 0 naming it. A restart hands over, and a killed one is followed', async () => {
  const [a, b] = [run('serve.ts'), run('serve.ts')]
  const code = await Promise.race([a.exited, b.exited])
  expect(code).toBe(0)
  const [winner, loser] = alive(a.pid) ? [a, b] : [b, a]
  expect(loser.stderr()).toMatch(new RegExp(`daemon ${loser.pid} not started: daemon ${winner.pid} \\(build [^)]+\\) already runs on ${dir}`))
  await until(() => isListening(socket()), STARTING)
  expect(await serving()).toBe(winner.pid)

  // `daemon restart`, with no service: it starts its successor itself, which takes the folder as it's let go.
  const { peer, socket: conn } = await connectSocket(socket())
  const hello = await peer.call<Hello>('hello', { client: 'test', version: PROTOCOL_VERSION })
  expect(await peer.call('daemon.restart', { build: hello.machine.build, interrupt: true })).toMatchObject({ restarted: true })
  conn.destroy()
  expect(await winner.exited).toBe(0)
  let successor = 0
  await until(async () => (successor = await serving().catch(() => 0)) !== 0, STARTING)
  expect(successor).not.toBe(winner.pid)
  pids.push(successor)

  // Killed outright: its claim goes with it, and the next daemon serves.
  process.kill(successor, 'SIGKILL')
  await until(() => !alive(successor), 10_000)
  const next = run('serve.ts')
  await until(async () => await serving().catch(() => 0) === next.pid, STARTING)
  next.child.kill('SIGTERM')
  expect(await next.exited).toBe(0)
}, 4 * STARTING)

it('leaves a claimed folder without opening anything in it', async () => {
  const held = claimDataDir(dir, 'b1')
  if (!('claim' in held)) throw new Error('not claimed')
  const second = run('serve.ts')
  expect(await second.exited).toBe(0)
  expect(second.stderr()).toContain(`not started: daemon ${process.pid} (build b1) already runs on ${dir}`)
  // No settings, machine id, database or pid file of its own: only the claim's.
  expect((await readdir(dir)).sort()).toEqual(['daemon.lock', 'daemon.owner'])
  held.claim.release()
}, STARTING)

it('a claim is one process at a time, and goes with one killed outright', async () => {
  const holder = run('hold.ts', [dir])
  await until(() => holder.child.stdout!.read()?.toString().includes('held'), 10_000)
  expect(claimDataDir(dir, 'b2')).toEqual({ owner: { pid: holder.pid, build: 'held' } })
  holder.child.kill('SIGKILL')
  await holder.exited
  const mine = claimDataDir(dir, 'b2')
  if (!('claim' in mine)) throw new Error('not claimed after the holder died')
  // Held in this process too: another connection here doesn't get it either.
  expect(claimDataDir(dir, 'b3')).toEqual({ owner: { pid: process.pid, build: 'b2' } })
  mine.claim.release()
  const again = claimDataDir(dir, 'b3')
  expect('claim' in again).toBe(true)
  if ('claim' in again) again.claim.release()
})
