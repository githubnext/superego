// One daemon per data folder: a second one started on it, at once or later, leaves without opening anything there and
// exits 0 (a service doesn't start it again); the claim goes with a daemon that dies, and passes to a restart's successor,
// however it closes (failing, or never finishing) and whoever starts the successor (itself, a service).
import { spawn, type ChildProcess } from 'node:child_process'
import { closeSync, openSync, readFileSync } from 'node:fs'
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { defineApp, PROTOCOL_VERSION, type Hello } from '@superegotools/protocol'
import { claimDataDir, dataDirOwner } from '../src/claim.ts'
import { socketPath } from '../src/paths.ts'
import { connectSocket, isListening } from '../src/server.ts'
import { launchdLabel, servicePath } from '../src/service.ts'
import { until } from './until.ts'

const fixture = (name: string) => join(import.meta.dirname, 'fixtures/claim', name)
let dir: string
const pids: number[] = []

type Run = { child: ChildProcess; pid: number; stderr: () => string; exited: Promise<number | null> }
const daemonEnv = () => ({ ...process.env, SUPEREGO_HOME: dir, SUPEREGO_SOCKET: '', SUPEREGO_SERVICE: '', SUPEREGO_SERVICE_RUNNER: '', SUPEREGO_MODEL: 'faux', SUPEREGO_LOGIN_ENV: 'off', SUPEREGO_AGENTS: join(dir, 'agents'), ANTHROPIC_API_KEY: '', OPENAI_API_KEY: '' })
function run(script: string, args: string[] = [], env: NodeJS.ProcessEnv = daemonEnv()): Run {
  const child = spawn(process.execPath, [fixture(script), ...args], { stdio: ['ignore', 'pipe', 'pipe'], env })
  let stderr = ''
  child.stderr!.on('data', (chunk) => { stderr += chunk })
  pids.push(child.pid!)
  const exited = new Promise<number | null>((resolve) => child.once('exit', (code) => resolve(code)))
  return { child, pid: child.pid!, stderr: () => stderr, exited }
}

const socket = () => join(dir, 'superego.sock')
/** The pid of the daemon answering on the folder's socket. */
async function serving(path = socket()): Promise<number> {
  const { peer, socket: conn } = await connectSocket(path)
  try { return (await peer.call<Hello>('hello', { client: 'test', version: PROTOCOL_VERSION })).machine.pid } finally { conn.destroy() }
}
/** Ask the daemon on `path` to restart, now. */
async function restart(path = socket()) {
  const { peer, socket: conn } = await connectSocket(path)
  const hello = await peer.call<Hello>('hello', { client: 'test', version: PROTOCOL_VERSION })
  expect(await peer.call('daemon.restart', { build: hello.machine.build, interrupt: true })).toMatchObject({ restarted: true })
  conn.destroy()
}
/** Whether the folder is free: claimed here, and let go again. */
async function free(dataDir = dir) {
  const claimed = await claimDataDir(dataDir, 'test')
  if ('claim' in claimed) claimed.claim.release()
  return 'claim' in claimed
}
const alive = (pid: number) => { try { process.kill(pid, 0); return true } catch { return false } }
const STARTING = 60_000

beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), 'superego-claim-')) })
afterEach(async () => {
  for (const pid of pids) try { process.kill(pid, 'SIGKILL') } catch { /* gone */ }
  pids.length = 0
  await rm(dir, { recursive: true, force: true })
})

it('serves one of two daemons started at once; the other leaves naming it. A restart hands over, and a killed one is followed', async () => {
  const [a, b] = [run('serve.ts'), run('serve.ts')]
  const code = await Promise.race([a.exited, b.exited])
  // Run by hand: told it failed (a service's, or a client's, is told it went well; see below).
  expect(code).toBe(1)
  const [winner, loser] = alive(a.pid) ? [a, b] : [b, a]
  expect(loser.stderr()).toMatch(new RegExp(`daemon ${loser.pid} not started: daemon ${winner.pid} \\(build [^)]+\\) already runs on ${dir}`))
  await until(() => isListening(socket()), STARTING)
  expect(await serving()).toBe(winner.pid)

  // `daemon restart`, with no service: it starts its successor itself, which takes the folder as it's let go.
  await restart()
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

it('leaves a claimed folder without opening anything in it, failing when run by hand', async () => {
  const held = await claimDataDir(dir, 'b1')
  if (!('claim' in held)) throw new Error('not claimed')
  const second = run('serve.ts')
  // Neither a service's nor started by a client (the pid file would name it): a person or a script, told it failed.
  expect(await second.exited).toBe(1)
  expect(second.stderr()).toContain(`not started: daemon ${process.pid} (build b1) already runs on ${dir}`)
  // No settings, machine id, database or pid file of its own: only the claim's.
  expect((await readdir(dir)).sort()).toEqual(['daemon.lock', 'daemon.owner'])
  held.claim.release()
}, STARTING)

it('a claim is one process at a time, and goes with one killed outright', async () => {
  const holder = run('hold.ts', [dir])
  await until(() => holder.child.stdout!.read()?.toString().includes('held'), 10_000)
  expect(await claimDataDir(dir, 'b2')).toEqual({ owner: { pid: holder.pid, build: 'held' } })
  holder.child.kill('SIGKILL')
  await holder.exited
  const mine = await claimDataDir(dir, 'b2')
  if (!('claim' in mine)) throw new Error('not claimed after the holder died')
  // Held in this process too: another connection here doesn't get it either.
  expect(await claimDataDir(dir, 'b3')).toEqual({ owner: { pid: process.pid, build: 'b2' } })
  // Nor does this process reading and closing the lock file let it go (as a POSIX lock would be).
  readFileSync(join(dir, 'daemon.lock'))
  closeSync(openSync(join(dir, 'daemon.lock'), 'r+'))
  expect(await claimDataDir(dir, 'b3')).toEqual({ owner: { pid: process.pid, build: 'b2' } })
  mine.claim.release()
  expect(await free()).toBe(true)
})

it("doesn't take a process for the owner because it has the pid a dead one had", async () => {
  const holder = run('hold.ts', [dir])
  await until(() => holder.child.stdout!.read()?.toString().includes('held'), 10_000)
  // The holder hasn't said who it is yet; the file is left by a daemon that died, whose pid this test's process has now.
  const said = JSON.parse(await readFile(join(dir, 'daemon.owner'), 'utf8')) as { started?: string }
  expect(said.started).toBeTruthy()
  await writeFile(join(dir, 'daemon.owner'), JSON.stringify({ pid: process.pid, build: 'dead', started: 'long ago' }))
  expect(dataDirOwner(dir)).toBeUndefined()
  expect(await claimDataDir(dir, 'b4')).toEqual({ owner: undefined })
  // A file of a build from before start times, naming a process alive (another user's, here: EPERM is alive).
  await writeFile(join(dir, 'daemon.owner'), JSON.stringify({ pid: 1, build: 'old' }))
  expect(dataDirOwner(dir)).toEqual({ pid: 1, build: 'old' })
  holder.child.kill('SIGKILL')
  await holder.exited
  // A loser a client started doesn't name a stale owner in the pid file: it leaves it naming itself, and goes.
  const again = run('hold.ts', [dir])
  await until(() => again.child.stdout!.read()?.toString().includes('held'), 10_000)
  await writeFile(join(dir, 'daemon.owner'), JSON.stringify({ pid: process.pid, build: 'dead', started: 'long ago' }))
  const loser = run('serve.ts')
  await writeFile(join(dir, 'daemon.pid'), String(loser.pid))
  expect(await loser.exited).toBe(0)
  expect(await readFile(join(dir, 'daemon.pid'), 'utf8')).toBe(String(loser.pid))
  expect(loser.stderr()).toContain('not started: another daemon already runs on')
}, STARTING)

for (const how of ['hang', 'reject'] as const) {
  it(`leaves the folder and exits when closing ${how === 'hang' ? 'never finishes' : 'fails'}, stopping and restarting`, async () => {
    const env = { ...daemonEnv(), CLAIM_CLOSE: how, CLAIM_CLOSE_WITHIN: '1500' }
    const first = run('serve.ts', [], env)
    await until(() => isListening(socket()), STARTING)
    first.child.kill('SIGTERM')
    expect(await first.exited).toBe(0)
    expect(first.stderr()).toContain(how === 'hang' ? "didn't finish closing in 1.5s; leaving without it" : 'failed closing; leaving anyway')
    expect(await free()).toBe(true)

    // Restarting: its successor takes the folder and serves.
    const second = run('serve.ts', [], env)
    await until(async () => await serving().catch(() => 0) === second.pid, STARTING)
    await restart()
    expect(await second.exited).toBe(0)
    let successor = 0
    await until(async () => (successor = await serving().catch(() => 0)) !== 0, STARTING)
    pids.push(successor)
    expect(successor).not.toBe(second.pid)
  }, 3 * STARTING)
}

describe('restarting through a service', () => {
  // The default instance (~/.superego of a HOME here): a service runs no other.
  const app = defineApp({ name: 'superego', id: 'superego' })
  const home = () => join(dir, '.superego')
  const serviceEnv = (extra: NodeJS.ProcessEnv = {}) => {
    const env: NodeJS.ProcessEnv = { ...daemonEnv(), HOME: dir, ...extra }
    delete env.SUPEREGO_HOME
    delete env.SUPEREGO_SOCKET
    return env
  }
  const sock = () => socketPath(app, home())

  it('under the service: lets the folder go, then exits for the service to start its successor', async () => {
    const first = run('serve.ts', [], serviceEnv({ SUPEREGO_SERVICE: 'launchd' }))
    await until(async () => await serving(sock()).catch(() => 0) === first.pid, STARTING)
    // Another started by the service meanwhile leaves, and the service is told it went well: it doesn't start it again.
    const loser = run('serve.ts', [], serviceEnv({ SUPEREGO_SERVICE: 'launchd' }))
    expect(await loser.exited).toBe(0)
    await restart(sock())
    // RESTART_EXIT: launchd and systemd start it again.
    expect(await first.exited).toBe(75)
    expect(await free(home())).toBe(true)
    const next = run('serve.ts', [], serviceEnv({ SUPEREGO_SERVICE: 'launchd' }))
    await until(async () => await serving(sock()).catch(() => 0) === next.pid, STARTING)
  }, 3 * STARTING)

  it('started on demand with a service installed: lets the folder go, then starts the service', async () => {
    // The service manager: its runner starts the daemon, as the service would, on `launchctl kickstart` or `systemctl start`.
    const runner = join(dir, 'runner.sh')
    const started = join(dir, 'started')
    const daemon = [process.execPath, fixture('serve.ts')].map((part) => `'${part}'`).join(' ')
    await writeFile(runner, `#!/bin/sh
echo "$*" >> '${join(dir, 'runner.log')}'
case "$*" in *kickstart*|*"--user start"*) SUPEREGO_SERVICE=launchd ${daemon} < /dev/null >> '${join(dir, 'service.log')}' 2>&1 & echo $! >> '${started}' ;; esac
exit 0
`)
    await chmod(runner, 0o755)
    const file = servicePath({ app, home: dir })
    await mkdir(join(file, '..'), { recursive: true })
    await writeFile(file, '')
    const first = run('serve.ts', [], serviceEnv({ SUPEREGO_SERVICE_RUNNER: runner }))
    await until(async () => await serving(sock()).catch(() => 0) === first.pid, STARTING)
    await restart(sock())
    expect(await first.exited).toBe(0)
    const successor = Number((await readFile(started, 'utf8')).trim())
    pids.push(successor)
    await until(async () => await serving(sock()).catch(() => 0) === successor, STARTING)
    expect(await readFile(join(dir, 'runner.log'), 'utf8')).toContain(process.platform === 'darwin' ? `kickstart gui/${process.getuid!()}/${launchdLabel(app)}` : 'systemctl --user start superego.service')
  }, 3 * STARTING)
})
