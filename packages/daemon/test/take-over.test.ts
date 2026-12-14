// Taking this computer's daemon over from another install: the service written over the other's (never none), only a
// process known to be the daemon signalled, and a daemon that won't stop failing it.
import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { defineApp } from '@superegotools/protocol'
import { installService, launchdLabel, serviceCommand, servicePath, type Run } from '../src/service.ts'
import { isAlive, takeOver } from '../src/take-over.ts'

const app = defineApp({ name: 'Superego', id: 'superego', bundleId: 'com.example.superego' })
const theirs = ['/usr/bin/node', '/Users/me/dev/superego/app/src/daemon.ts']
const ours = ['/Applications/Superego.app/Contents/MacOS/Superego', '/Applications/Superego.app/Contents/Resources/app.asar/out/main/daemon.js']

const dirs: string[] = []
const children: ChildProcess[] = []
afterEach(() => {
  for (const child of children.splice(0)) child.kill('SIGKILL')
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})
const temp = () => { const dir = mkdtempSync(join(tmpdir(), 'superego-take-over-')); dirs.push(dir); return dir }

/** A process standing in for a daemon; `stubborn` ignores SIGTERM. */
async function daemon(stubborn = false): Promise<number> {
  const child = spawn(process.execPath, ['-e', `${stubborn ? "process.on('SIGTERM', () => {});" : ''} console.log('up'); setInterval(() => {}, 1000)`], { stdio: ['ignore', 'pipe', 'ignore'] })
  children.push(child)
  await new Promise((done) => child.stdout!.once('data', done))
  return child.pid!
}

/** A Mac whose service another install wrote: each launchctl command recorded with what the service ran just then. */
function mac(print = 113, bootout = 0) {
  const home = temp()
  const dataDir = temp()
  const calls: { line: string; service: string[] | undefined }[] = []
  const run: Run = (command, args) => {
    const line = [command, ...args].join(' ')
    calls.push({ line, service: serviceCommand(context) })
    return { code: line.startsWith('launchctl print') ? print : args[0] === 'bootout' ? bootout : 0, stdout: '', stderr: '' }
  }
  const context = { app, platform: 'darwin' as const, home, uid: 501, run }
  installService(context, { command: theirs, log: '/l' })
  return { context, dataDir, calls, service: { command: ours, log: join(dataDir, 'daemon.log') } }
}

describe('taking the daemon over', () => {
  it.each([0, 1])('refuses a failed bootout when print returns %i (idle or unknown)', async (code) => {
    const { context, dataDir, calls, service } = mac(code, 5)
    await expect(takeOver(context, { dataDir, service, working: 0, now: false })).rejects.toThrow(/launchd.*exit 5/)
    expect(calls.map(({ line }) => line.split(' ')[1])).toEqual(['print', 'bootout', 'print'])
  })

  it('bootstraps after failed bootout only with a confirmed absent job', async () => {
    const { context, dataDir, calls, service } = mac(113, 5)
    await takeOver(context, { dataDir, service, working: 0, now: false })
    expect(calls.at(-1)?.line).toContain('bootstrap')
  })

  it("writes this install's service over the other's before stopping theirs: there's always one to start", async () => {
    const { context, dataDir, calls, service } = mac()
    const pid = await daemon()
    await takeOver(context, { dataDir, service, pid, working: 0, now: false })
    expect(isAlive(pid)).toBe(false)
    const target = `gui/501/${launchdLabel(app)}`
    expect(calls.map((call) => call.line)).toEqual([`launchctl print ${target}`, `launchctl bootout ${target}`, `launchctl print ${target}`, `launchctl bootstrap gui/501 ${servicePath(context)}`])
    // Ours from the moment theirs is stopped.
    expect(calls.slice(1).every((call) => JSON.stringify(call.service) === JSON.stringify(ours))).toBe(true)
    expect(existsSync(servicePath(context))).toBe(true)
  })

  it("signals the folder's owner only when it's the daemon that said so, never a process a stale file names", async () => {
    const { context, dataDir, service } = mac()
    // Left by a daemon long gone, its pid since another process's (one started later than it said); and a hello's pid
    // that's gone.
    const unrelated = await daemon()
    writeFileSync(join(dataDir, 'daemon.owner'), JSON.stringify({ pid: unrelated, build: 'b', started: 'Mon Jan  1 00:00:00 2001' }))
    await takeOver(context, { dataDir, service, pid: 999_999_999, working: 0, now: false })
    expect(isAlive(unrelated)).toBe(true)

    // Written by a daemon that said nothing of when it started: taken for it while it lives.
    const owner = await daemon()
    writeFileSync(join(dataDir, 'daemon.owner'), JSON.stringify({ pid: owner, build: 'b' }))
    await takeOver(context, { dataDir, service, working: 0, now: false })
    expect(isAlive(owner)).toBe(false)
  })

  it("fails while the other daemon won't stop, and doesn't start this install's beside it", async () => {
    const { context, dataDir, calls, service } = mac()
    const pid = await daemon(true)
    await expect(takeOver(context, { dataDir, service, pid, working: 0, now: false, wait: 500 })).rejects.toThrow(`The other daemon (pid ${pid}) is still running`)
    expect(calls.some((call) => call.line.startsWith('launchctl bootstrap'))).toBe(false)
    // The service is this install's still: the next client starts it.
    expect(serviceCommand(context)).toEqual(ours)
  })

  it('refuses while agents work, unless told to go ahead', async () => {
    const { context, dataDir, calls, service } = mac()
    const pid = await daemon()
    await expect(takeOver(context, { dataDir, service, pid, working: 2, now: false, hint: 'Use --now' })).rejects.toMatchObject({ kind: 'busy', message: "2 agents are working in the other install's daemon.", hint: 'Use --now' })
    expect(calls).toEqual([])
    expect(serviceCommand(context)).toEqual(theirs)
    expect(isAlive(pid)).toBe(true)
    await takeOver(context, { dataDir, service, pid, working: 2, now: true })
    expect(isAlive(pid)).toBe(false)
  })
})
