// This computer's daemon as the app starts it, and which install owns it: with a service installed the app starts the
// daemon through it, as the command line does; when another install (a checkout) has the service, the daemon or the
// command line, the app says so and switches it all over to itself only when asked.
import { spawn } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { commandLinePath, installService, pidPath, serviceCommand, servicePath, socketPath } from '@superego/daemon/client'
import { defineApp } from '@superego/protocol'
import type { OwnerState } from '../src/shared/owner.ts'

vi.mock('electron', () => ({ BrowserWindow: class {}, dialog: {} }))
const { createMachines } = await import('../src/main/machines.ts')
const { createOwner } = await import('../src/main/owner.ts')

const app = defineApp({ name: 'Superego', id: 'superego', bundleId: 'com.example.superego' })
const APP = '/Applications/Superego.app'
const ours = [`${APP}/Contents/MacOS/Superego`, `${APP}/Contents/Resources/app.asar/out/main/daemon.js`]
const checkout = ['/usr/bin/node', '/Users/me/dev/gh/superego/app/src/daemon.ts']
const script = (command: string[]) => `#!/bin/sh\nELECTRON_RUN_AS_NODE=1 exec ${command.map((word) => `'${word}'`).join(' ')} "$@"\n`

let home: string
/** What the service manager (launchctl, systemctl) was asked, one line each: its runner (SUPEREGO_SERVICE_RUNNER) records it. */
let asked: () => string[]
const cleanups: (() => void)[] = []
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'superego-owner-'))
  vi.stubEnv('HOME', home)
  vi.stubEnv('SUPEREGO_HOME', undefined as never)
  vi.stubEnv('SUPEREGO_SOCKET', undefined as never)
  const log = join(home, 'asked')
  const runner = join(home, 'runner')
  writeFileSync(runner, `#!/bin/sh\necho "$@" >> '${log}'\n`)
  chmodSync(runner, 0o755)
  vi.stubEnv('SUPEREGO_SERVICE_RUNNER', runner)
  asked = () => existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n') : []
})
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup()
  vi.unstubAllEnvs()
  rmSync(home, { recursive: true, force: true })
})

describe('starting this computer\'s daemon', () => {
  it('goes through the service when one is installed, as the command line does', async () => {
    installService({ app }, { command: checkout, log: '/l' })
    const dataDir = join(home, '.superego')
    mkdirSync(dataDir, { recursive: true })
    const machines = createMachines({
      app, dataDir, headless: true,
      broadcast() {}, onEvent() {}, changed() {}, connection() {}, threads() {}, rejected() {},
    })
    cleanups.push(() => machines.stop())
    machines.start()
    await vi.waitFor(() => expect(asked().some((line) => /launchctl kickstart|systemctl --user start/.test(line))).toBe(true))
    // Nothing spawned: the service's daemon is the one this app links to.
    expect(existsSync(pidPath(dataDir))).toBe(false)
    // Let the link's wait end: something listens.
    const server = createServer((conn) => conn.destroy()).listen(socketPath(app, dataDir))
    cleanups.push(() => server.close())
    // The machines' colours, saved as it starts, before the home goes.
    await vi.waitFor(() => expect(existsSync(join(dataDir, 'this-computer.json'))).toBe(true))
  })
})

describe("another install's parts", () => {
  /** A checkout's service and command line, and its daemon running (a stand-in that goes on SIGTERM). */
  function checkoutOwned() {
    installService({ app }, { command: checkout, log: '/l' })
    mkdirSync(join(home, '.local/bin'), { recursive: true })
    writeFileSync(commandLinePath(app), '#!/bin/sh\nexec node "/Users/me/dev/gh/superego/app/bin/superego.ts" "$@"\n')
    const daemon = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' })
    cleanups.push(() => daemon.kill('SIGKILL'))
    const dataDir = join(home, '.superego')
    mkdirSync(dataDir, { recursive: true })
    const connected = (pid: number, command: string[]) => ({ state: 'connected', hello: { machine: { pid, command, build: 'b' } }, stop: vi.fn() })
    let local = connected(daemon.pid!, checkout)
    const machines = {
      daemonCommand: ours,
      local: () => local as never,
      working: () => [],
      // Linking again starts this app's daemon.
      restartLocal: vi.fn(() => { local = connected(process.pid, ours) }),
    }
    const cli = { install: vi.fn(() => writeFileSync(commandLinePath(app), script([ours[0]!, `${APP}/Contents/Resources/app.asar/out/main/cli.js`]))) }
    const states: OwnerState[] = []
    const owner = createOwner({ app, dataDir, headless: true, translocated: false, machines, cli, changed: (state) => states.push(state) })
    return { owner, machines, cli, daemon, dataDir, states }
  }

  it('are said, with where they run from', () => {
    const { owner } = checkoutOwned()
    owner.check()
    expect(owner.state).toEqual({
      foreign: [{ part: 'service', install: '/Users/me/dev/gh/superego' }, { part: 'daemon', install: '/Users/me/dev/gh/superego' }, { part: 'command-line', install: '/Users/me/dev/gh/superego' }],
      left: false, phase: 'idle',
    })
    expect(owner.daemonForeign()).toBe(true)
  })

  it("are switched over to this app when asked: the service rewritten, the other daemon stopped, the command line this app's", async () => {
    const { owner, machines, cli, daemon } = checkoutOwned()
    const exited = new Promise((resolve) => daemon.once('exit', resolve))
    await owner.use()
    expect(asked().some((line) => /launchctl bootout|systemctl --user disable --now/.test(line))).toBe(true)
    expect(serviceCommand({ app })).toEqual(ours)
    expect(readFileSync(servicePath({ app }), 'utf8')).toContain('ELECTRON_RUN_AS_NODE')
    await exited
    expect(cli.install).toHaveBeenCalled()
    expect(machines.restartLocal).toHaveBeenCalled()
    expect(owner.state).toEqual({ foreign: [], left: false, phase: 'idle' })
  })

  it('are left be when the user says so, until another install turns up', () => {
    const { owner, dataDir, states } = checkoutOwned()
    owner.check()
    owner.leave()
    expect(owner.state.left).toBe(true)
    // Kept: a new app process doesn't say it again.
    const again = createOwner({ app, dataDir, headless: true, translocated: false, machines: { daemonCommand: ours, local: () => undefined, working: () => [], restartLocal() {} }, cli: { install() {} }, changed() {} })
    again.check()
    expect(again.state.left).toBe(true)
    // Another install's command line now: said again.
    writeFileSync(commandLinePath(app), '#!/bin/sh\nexec node "/Users/me/other/app/bin/superego.ts" "$@"\n')
    again.check()
    expect(again.state.left).toBe(false)
    expect(states.at(-1)?.left).toBe(true)
  })
})
