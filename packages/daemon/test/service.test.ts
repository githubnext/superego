import { lstatSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pidPath } from '../src/paths.ts'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { defineApp } from '@superegotools/protocol'
import {
  installService, keepsRunning, launchdLabel, launchdPlist, RESTART_EXIT, restartVia, saveRestartEnv, serviceCommand, serviceHealth, serviceInstalled, servicePath, startDaemon, startService, stopServiceAsync, systemdUnit, takeService,
  takeRestartEnv, uninstallService, type Run,
} from '../src/service.ts'

vi.mock('node:fs', async (original) => {
  const fs = await original<typeof import('node:fs')>()
  return { ...fs, lstatSync: vi.fn(fs.lstatSync) }
})

it('rejects unsupported platforms without manager calls', () => {
  const context = { app, platform: 'win32' as const, home: home(), ...recorder() }
  expect(() => uninstallService(context)).toThrow(/No service manager known for win32/)
  expect(() => installService(context, { command: ['/daemon'], log: '/log' })).toThrow(/No service manager known for win32/)
  expect(context.calls).toEqual([])
})

const app = defineApp({ name: 'Superego', id: 'superego', bundleId: 'com.example.superego' })
const homes: string[] = []
const home = () => { const dir = mkdtempSync(join(tmpdir(), 'superego-service-')); homes.push(dir); return dir }
afterEach(() => { for (const dir of homes.splice(0)) rmSync(dir, { recursive: true, force: true }) })

/** Records every system command instead of running it; `answers` says what some of them print. */
function recorder(answers: Record<string, { code?: number; stdout?: string }> = {}) {
  const calls: string[] = []
  const run: Run = (command, args) => {
    const line = [command, ...args].join(' ')
    calls.push(line)
    const answer = Object.entries(answers).find(([prefix]) => line.startsWith(prefix))?.[1]
    return { code: answer?.code ?? 0, stdout: answer?.stdout ?? '', stderr: '' }
  }
  return { calls, run }
}

describe('service files', () => {
  it('writes a systemd user unit that restarts the daemon and says which service it runs under', () => {
    const unit = systemdUnit(app, { command: ['/usr/bin/node', '/home/me/.superego/bin/app/main/daemon.js'], env: { PATH: '/usr/bin:/my dir/bin', SUPEREGO_SERVICE: 'systemd' } })
    expect(unit).toContain('ExecStart=/usr/bin/node /home/me/.superego/bin/app/main/daemon.js\n')
    expect(unit).toContain('Environment="PATH=/usr/bin:/my dir/bin"')
    expect(unit).toContain('Environment=SUPEREGO_SERVICE=systemd')
    // A stop stays stopped; a crash, or a restart's own exit code, brings it back.
    expect(unit).toContain('Restart=on-failure')
    expect(unit).toContain(`RestartForceExitStatus=${RESTART_EXIT}`)
    expect(unit).not.toContain('Restart=always')
    expect(unit).toContain('WantedBy=default.target')
  })

  it('escapes what systemd would expand: $ only on ExecStart, % everywhere', () => {
    const unit = systemdUnit(app, { command: ['/bin/x', '50%', '$HOME'], env: { KEY: 'a$b c%d' } })
    expect(unit).toContain('ExecStart=/bin/x "50%%" "$$HOME"')
    expect(unit).toContain('Environment="KEY=a$b c%%d"')
  })

  it('writes a launchd agent that keeps the daemon alive, escaping XML', () => {
    const plist = launchdPlist(app, { command: ['/usr/local/bin/node', '/Users/me/a&b/daemon.js'], env: { PATH: '/usr/bin' }, log: '/Users/me/.superego/daemon.log' })
    expect(plist).toContain('<key>Label</key><string>com.example.superego.daemon</string>')
    expect(plist).toContain('<string>/Users/me/a&amp;b/daemon.js</string>')
    expect(plist).toMatch(/<key>KeepAlive<\/key>\s*<dict>\s*<key>SuccessfulExit<\/key><false\/>/)
    expect(plist).toContain('<key>PATH</key><string>/usr/bin</string>')
    expect(plist).toContain('<key>StandardErrorPath</key><string>/Users/me/.superego/daemon.log</string>')
  })
})

describe('installing a service', () => {
  it('on Linux: writes the unit under the home, enables it and turns lingering on', () => {
    const h = home()
    const { calls, run } = recorder({ 'loginctl show-user': { stdout: 'Linger=yes\n' } })
    const result = installService({ app, platform: 'linux', home: h, user: 'me', run }, { command: ['/usr/bin/node', '/d/daemon.js'], log: '/d/log' })
    expect(result).toMatchObject({ kind: 'systemd', lingering: true, notes: [] })
    expect(result.file).toBe(join(h, '.config/systemd/user/superego.service'))
    expect(readFileSync(result.file, 'utf8')).toContain('Environment=SUPEREGO_SERVICE=systemd')
    expect(calls).toEqual(['systemctl --user daemon-reload', 'systemctl --user enable superego.service', 'loginctl enable-linger me'])
    expect(serviceInstalled({ app, platform: 'linux', home: h })).toBe(true)
  })

  it('on Linux: says so when lingering cannot be turned on', () => {
    const { run } = recorder({ 'loginctl enable-linger': { code: 1 }, 'loginctl show-user': { stdout: 'Linger=no\n' } })
    const result = installService({ app, platform: 'linux', home: home(), user: 'me', run }, { command: ['/n'], log: '/l' })
    expect(result.lingering).toBe(false)
    expect(result.notes[0]).toContain('loginctl enable-linger me')
  })

  it('on Linux without a user service manager: fails with that', () => {
    const { run } = recorder({ 'systemctl --user daemon-reload': { code: 1 } })
    expect(() => installService({ app, platform: 'linux', home: home(), user: 'me', run }, { command: ['/n'], log: '/l' })).toThrow(/systemctl --user is not available/)
  })

  it('on macOS: writes the agent under LaunchAgents without loading it', () => {
    const h = home()
    const { calls, run } = recorder()
    const result = installService({ app, platform: 'darwin', home: h, uid: 501, run }, { command: ['/n', '/d.js'], log: '/l' })
    expect(result).toMatchObject({ kind: 'launchd', lingering: null })
    expect(result.file).toBe(join(h, 'Library/LaunchAgents/com.example.superego.daemon.plist'))
    expect(readFileSync(result.file, 'utf8')).toContain('<key>SUPEREGO_SERVICE</key><string>launchd</string>')
    expect(calls).toEqual([])
  })

  it('a copy with its own data dir is not what a service runs', () => {
    process.env.SUPEREGO_HOME = '/somewhere'
    try {
      const h = home()
      expect(() => installService({ app, platform: 'linux', home: h, run: recorder().run }, { command: ['/n'], log: '/l' })).toThrow(/default instance/)
      expect(serviceInstalled({ app, platform: 'linux', home: h })).toBe(false)
    } finally {
      delete process.env.SUPEREGO_HOME
    }
  })

  it('starts the daemon through the service, and only when one is installed', () => {
    const h = home()
    const linux = recorder()
    expect(startService({ app, platform: 'linux', home: h, run: linux.run })).toBe(false)
    installService({ app, platform: 'linux', home: h, user: 'me', run: linux.run }, { command: ['/n'], log: '/l' })
    linux.calls.length = 0
    expect(startService({ app, platform: 'linux', home: h, run: linux.run })).toBe(true)
    expect(linux.calls).toEqual(['systemctl --user start superego.service'])

    const mac = recorder({ 'launchctl print': { code: 113 } })
    installService({ app, platform: 'darwin', home: h, uid: 501, run: mac.run }, { command: ['/n'], log: '/l' })
    expect(startService({ app, platform: 'darwin', home: h, uid: 501, run: mac.run })).toBe(true)
    expect(mac.calls).toEqual([`launchctl print gui/501/${launchdLabel(app)}`, `launchctl bootstrap gui/501 ${servicePath({ app, platform: 'darwin', home: h })}`])
    const loaded = recorder()
    startService({ app, platform: 'darwin', home: h, uid: 501, run: loaded.run })
    expect(loaded.calls[1]).toBe(`launchctl kickstart gui/501/${launchdLabel(app)}`)
  })

  it('removes it, stopping its daemon', () => {
    const h = home()
    const { calls, run } = recorder()
    installService({ app, platform: 'linux', home: h, user: 'me', run }, { command: ['/n'], log: '/l' })
    calls.length = 0
    expect(uninstallService({ app, platform: 'linux', home: h, user: 'me', run })).toBe(true)
    expect(existsSync(servicePath({ app, platform: 'linux', home: h }))).toBe(false)
    expect(calls).toEqual(['systemctl --user stop superego.service', 'systemctl --user disable superego.service', 'systemctl --user daemon-reload'])
    expect(uninstallService({ app, platform: 'linux', home: h, user: 'me', run })).toBe(false)
  })
})

describe('what a service runs', () => {
  const command = ['/Applications/Super ego.app/Contents/MacOS/Superego', '/a&b/50%/$HOME/"daemon".js']

  it('is read back from the unit or the plist as it was written', () => {
    const h = home()
    const { run } = recorder()
    for (const platform of ['linux', 'darwin'] as const) {
      expect(serviceCommand({ app, platform, home: h })).toBeUndefined()
      installService({ app, platform, home: h, user: 'me', run }, { command, log: '/l' })
      expect(serviceCommand({ app, platform, home: h })).toEqual(command)
    }
  })
})

describe('starting the daemon', () => {
  it('goes through the service when one is installed, and spawns nothing', () => {
    const h = home()
    const dataDir = home()
    const mac = recorder({ 'launchctl print': { code: 113 } })
    installService({ app, platform: 'darwin', home: h, uid: 501, run: mac.run }, { command: ['/n'], log: '/l' })
    const starting = startDaemon({ app, platform: 'darwin', home: h, uid: 501, run: mac.run }, dataDir, ['/no/such/program'], {})
    expect(mac.calls).toContain(`launchctl bootstrap gui/501 ${servicePath({ app, platform: 'darwin', home: h })}`)
    // Waited on as long as a daemon may take to start, until it names itself as it claims the data folder.
    expect(starting()).toBe(true)
    expect(existsSync(pidPath(dataDir))).toBe(false)
    // Named, then gone (it lost the folder, or crashed): not waited on any longer.
    writeFileSync(pidPath(dataDir), String(process.pid))
    expect(starting()).toBe(true)
    writeFileSync(pidPath(dataDir), '999999999')
    expect(starting()).toBe(false)
  })

  it("stops waiting once the service's job fails, and says so: not a run that failed before it was started", async () => {
    const h = home()
    const dataDir = home()
    // Loaded, its last run failed already (run 3); then started again, run 4 fails too.
    let job = '\truns = 3\n\tlast exit code = 1\n'
    const calls: string[] = []
    const run: Run = (command, args) => {
      const line = [command, ...args].join(' ')
      calls.push(line)
      return { code: 0, stdout: line.startsWith('launchctl print') ? job : '', stderr: '' }
    }
    const context = { app, platform: 'darwin' as const, home: h, uid: 501, run }
    installService(context, { command: ['/no/such/node'], log: '/l' })
    const said = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const starting = startDaemon(context, dataDir, ['/no/such/program'], {})
      expect(calls).toContain(`launchctl kickstart gui/501/${launchdLabel(app)}`)
      await new Promise((done) => setTimeout(done, 700))
      expect(starting()).toBe(true)
      job = '\truns = 4\n\tlast exit code = 127\n'
      await vi.waitFor(() => expect(starting()).toBe(false), { timeout: 2000 })
      expect(said).toHaveBeenCalledWith(expect.stringContaining('failed to start (exit 127)'))
    } finally { said.mockRestore() }
  })

  it('spawns the command given when there is no service, or it could not be started', () => {
    const h = home()
    for (const answers of [{}, { launchctl: { code: 5 } }] as Record<string, { code: number }>[]) {
      const dataDir = home()
      const mac = recorder(answers)
      if (Object.keys(answers).length) {
        mkdirSync(join(h, 'Library/LaunchAgents'), { recursive: true })
        writeFileSync(servicePath({ app, platform: 'darwin', home: h }), '')
      }
      startDaemon({ app, platform: 'darwin', home: h, uid: 501, run: mac.run }, dataDir, [process.execPath, '-e', ''], {})
      expect(Number(readFileSync(pidPath(dataDir), 'utf8'))).toBeGreaterThan(0)
    }
  })
})

describe("the service's health", () => {
  const launchd = (stdout: string, code = 0) => {
    const h = home()
    const mac = recorder({ 'launchctl print': { code, stdout } })
    installService({ app, platform: 'darwin', home: h, uid: 501, run: mac.run }, { command: ['/n'], log: '/l' })
    return { app, platform: 'darwin' as const, home: h, uid: 501, run: mac.run }
  }

  it('is unknown with no service', () => {
    expect(serviceHealth({ app, platform: 'darwin', home: home(), run: recorder().run })).toBeUndefined()
  })

  it("is failing under launchd when its last run ended badly and it doesn't run the daemon", () => {
    const failing = launchd('\tstate = not running\n\truns = 471\n\tlast exit code = 1\n')
    expect(serviceHealth(failing)).toEqual({ failing: true, runs: 471, lastExit: '1' })
    expect(serviceHealth(launchd('\tstate = spawn scheduled\n\truns = 3\n\tlast exit code = 78: EX_CONFIG\n'))).toMatchObject({ failing: true, lastExit: '78' })
    expect(serviceHealth(launchd('\truns = 2\n\tlast exit code = (never exited)\n\tlast terminating signal = Killed: 9\n'))).toMatchObject({ failing: true, lastExit: 'Killed: 9' })
  })

  it('is fine under launchd running the daemon, after a restart or a stop, or not loaded', () => {
    expect(serviceHealth(launchd('\tpid = 4242\n\truns = 9\n\tlast exit code = 1\n'), 4242)).toEqual({ failing: false, runs: 9, lastExit: '1' })
    expect(serviceHealth(launchd(`\truns = 2\n\tlast exit code = ${RESTART_EXIT}\n`))?.failing).toBe(false)
    expect(serviceHealth(launchd('\truns = 1\n\tlast exit code = 0\n'))?.failing).toBe(false)
    expect(serviceHealth(launchd('\truns = 1\n\tlast exit code = (never exited)\n\tlast terminating signal = Terminated: 15\n'))?.failing).toBe(false)
    expect(serviceHealth(launchd('', 113))).toEqual({ failing: false })
  })

  it('is failing under systemd when its last run\'s result is not success', () => {
    const h = home()
    const linux = (stdout: string) => {
      const box = recorder({ 'systemctl --user show': { stdout } })
      installService({ app, platform: 'linux', home: h, user: 'me', run: box.run }, { command: ['/n'], log: '/l' })
      return { app, platform: 'linux' as const, home: h, run: box.run }
    }
    expect(serviceHealth(linux('MainPID=0\nNRestarts=12\nResult=exit-code\nExecMainStatus=1\n'))).toEqual({ failing: true, runs: 13, lastExit: '1' })
    expect(serviceHealth(linux('MainPID=0\nNRestarts=4\nResult=signal\nExecMainStatus=9\n'))).toMatchObject({ failing: true, lastExit: 'signal 9' })
    expect(serviceHealth(linux('MainPID=77\nNRestarts=0\nResult=success\nExecMainStatus=0\n'), 77)).toEqual({ failing: false, runs: 1, lastExit: '0' })
  })
})

describe('restarting', () => {
  it("takes the service's mark out of the daemon's environment: what it starts wasn't started by the service", () => {
    const env: NodeJS.ProcessEnv = { SUPEREGO_SERVICE: 'systemd', PATH: '/bin' }
    expect(takeService(app, env)).toBe('systemd')
    expect(env).toEqual({ PATH: '/bin' })
    expect(takeService(app, env)).toBe(null)
    expect(takeService(app, { SUPEREGO_SERVICE: 'launchd' })).toBe('launchd')
    expect(takeService(app, { SUPEREGO_SERVICE: 'cron' })).toBe(null)
    // A copy of its own (a test's daemon, a second instance) started from what the service runs: not the service's.
    expect(takeService(app, { SUPEREGO_SERVICE: 'systemd', SUPEREGO_HOME: '/tmp/x' })).toBe(null)
  })

  it('under a service, leaves it to the service; with one installed, starts it; else, or when that fails, spawns', () => {
    const h = home()
    const nothing = recorder()
    expect(restartVia({ app, platform: 'linux', home: h, run: nothing.run }, null)).toBe('self')
    expect(nothing.calls).toEqual([])
    expect(restartVia({ app, platform: 'linux', home: h, run: nothing.run }, 'systemd')).toBe('manager')
    expect(nothing.calls).toEqual([])

    installService({ app, platform: 'linux', home: h, user: 'me', run: recorder().run }, { command: ['/n'], log: '/l' })
    const started = recorder()
    expect(restartVia({ app, platform: 'linux', home: h, run: started.run }, null)).toBe('service')
    expect(started.calls).toEqual(['systemctl --user start superego.service'])
    const failed = recorder({ 'systemctl --user start': { code: 1 } })
    expect(restartVia({ app, platform: 'linux', home: h, run: failed.run }, null)).toBe('self')
  })

  it('leaves the restart\'s environment for the successor a service starts, once', async () => {
    const dir = home()
    await saveRestartEnv(dir, { ANTHROPIC_API_KEY: 'k', SSH_AUTH_SOCK: '/run/agent' })
    expect(statSync(join(dir, 'restart-env.json')).mode & 0o777).toBe(0o600)
    expect(takeRestartEnv(dir)).toEqual({ ANTHROPIC_API_KEY: 'k', SSH_AUTH_SOCK: '/run/agent' })
    expect(existsSync(join(dir, 'restart-env.json'))).toBe(false)
    expect(takeRestartEnv(dir)).toEqual({})
  })
})

describe('keepsRunning, as hello reports it', () => {
  it('is nothing for a daemon no service started: it ends with the machine', async () => {
    expect(await keepsRunning(app, null)).toEqual({ service: null, afterLogout: false })
  })

  it('under systemd it is whether the user lingers', async () => {
    expect(await keepsRunning(app, 'systemd', { user: 'me', run: recorder({ 'loginctl show-user me': { stdout: 'Linger=yes\n' } }).run })).toEqual({ service: 'systemd', afterLogout: true })
    expect(await keepsRunning(app, 'systemd', { user: 'me', run: recorder({ 'loginctl show-user me': { stdout: 'Linger=no\n' } }).run })).toEqual({ service: 'systemd', afterLogout: false })
    expect(await keepsRunning(app, 'systemd', { user: 'me', run: recorder({ 'loginctl show-user me': { code: 1 } }).run })).toEqual({ service: 'systemd', afterLogout: null })
  })

  it('under launchd it is not known: the agent lasts as long as the login session', async () => {
    expect(await keepsRunning(app, 'launchd')).toEqual({ service: 'launchd', afterLogout: null })
  })
})

describe.each(['linux', 'darwin'] as const)('service removal on %s', (platform) => {
  const fixture = () => {
    const context = { app, platform, home: home(), ...recorder() }
    const { file } = installService(context, { command: ['/daemon'], log: '/log' })
    context.calls.length = 0
    return { context, file }
  }

  it('reports inaccessible files before contacting the manager', () => {
    const { context } = fixture()
    vi.mocked(lstatSync).mockImplementationOnce(() => { throw Object.assign(new Error('EACCES'), { code: 'EACCES' }) })
    expect(() => uninstallService(context)).toThrow(/EACCES/)
    expect(context.calls).toEqual([])
  })

  it('refuses a dangling link before contacting the manager', () => {
    const { context, file } = fixture()
    rmSync(file)
    vi.mocked(lstatSync).mockReturnValueOnce({ isFile: () => false, isSymbolicLink: () => true } as ReturnType<typeof lstatSync>)
    expect(() => uninstallService(context)).toThrow(/regular file/)
    expect(context.calls).toEqual([])
  })

  it.each(['SUPEREGO_HOME', 'SUPEREGO_SOCKET'])('refuses %s before touching the default service', async (key) => {
    const { context, file } = fixture()
    const original = readFileSync(file)
    vi.stubEnv(key, '/other')
    try {
      expect(() => uninstallService(context)).toThrow(/default instance/)
      await expect(stopServiceAsync(context)).rejects.toThrow(/default instance/)
      expect(context.calls).toEqual([])
      expect(readFileSync(file)).toEqual(original)
    } finally { vi.unstubAllEnvs() }
  })

  it('retains the file on timeout with an unreachable manager, then retries', () => {
    const { context, file } = fixture()
    const run: Run = (_, args) => ({ code: 1, stdout: '', stderr: args.includes('show') || args.includes('print') ? 'offline' : 'ETIMEDOUT' })
    expect(() => uninstallService({ ...context, run })).toThrow(/ETIMEDOUT.*offline/)
    expect(existsSync(file)).toBe(true)
    expect(uninstallService(context)).toBe(true)
  })

  it('keeps the file when the job still runs', () => {
    const { context, file } = fixture()
    const { run } = recorder({ 'launchctl bootout': { code: 5 }, 'launchctl print': { stdout: 'pid = 123' },
      'systemctl --user stop': { code: 1 }, 'systemctl --user show': { stdout: 'ActiveState=active\nMainPID=123\n' } })
    expect(() => uninstallService({ ...context, run })).toThrow(/123/)
    expect(existsSync(file)).toBe(true)
  })

  it('accepts a verified inactive or unloaded job after a failed stop', () => {
    const { context } = fixture()
    const { run, calls } = recorder({ 'launchctl bootout': { code: 5 }, 'launchctl print': { code: 113 },
      'systemctl --user stop': { code: 1 }, 'systemctl --user show': { stdout: 'ActiveState=inactive\nMainPID=0\n' } })
    expect(uninstallService({ ...context, run })).toBe(true)
    expect(calls[1]).toMatch(/show|print/)
  })
})

it.each(['disable', 'daemon-reload'])('reports partial systemd %s failure', (step) => {
  const context = { app, platform: 'linux' as const, home: home(), ...recorder() }
  const { file } = installService(context, { command: ['/daemon'], log: '/log' })
  const run: Run = (_, args) => ({ code: Number(args.includes(step)), stdout: '', stderr: 'denied' })
  expect(() => uninstallService({ ...context, run })).toThrow(step === 'disable' ? /could not disable.*kept.*denied/i : /removed.*daemon-reload.*denied/i)
  expect(existsSync(file)).toBe(step === 'disable')
})
