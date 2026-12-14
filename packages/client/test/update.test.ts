import { execFileSync } from 'node:child_process'
import { chmodSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { defineApp } from '@superegotools/protocol'
import { controlPath } from '../src/ssh.ts'
import { sshLinkArgs } from '../src/transports.ts'
import type { MachineConfig } from '../src/shared.ts'
import { installServiceOn, runUpdate, serviceCommand, updateCommand, updateScript, wrapperOf } from '../src/update.ts'

const app = defineApp({ name: 'Superego', id: 'superego' })
const machine = (patch: Partial<MachineConfig>): MachineConfig => ({ id: 'm', label: 'mbp', target: 'mbp', enabled: true, ...patch })
// Git as a machine with no config of its own runs it: not the user's (which may sign each commit with gpg, or pull by
// rebasing).
const gitEnv = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' }
const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd, encoding: 'utf8', env: gitEnv })
/**
 * What the tests running the update script may take. The script runs git status and a pull (git starts half a dozen
 * processes for one) and the install script; on a busy machine each process takes a second or more to start.
 */
const SCRIPTED = 60_000

describe('updating a machine', () => {
  let origin: string
  let clone: string
  let home: string
  // An origin that has moved on since the machine cloned it (at the tag one), and that clone; its install script says
  // what it got. Made once, and the clone copied for each test: each git run takes a second or more on a busy machine.
  beforeAll(() => {
    origin = mkdtempSync(join(tmpdir(), 'superego-update-origin-'))
    mkdirSync(join(origin, 'scripts'), { recursive: true })
    writeFileSync(join(origin, 'scripts/install-machine.sh'), '#!/bin/bash\necho "installed $(git rev-parse --short HEAD) now=${SUPEREGO_RESTART_NOW:-} args=$*"\n')
    chmodSync(join(origin, 'scripts/install-machine.sh'), 0o755)
    writeFileSync(join(origin, 'scripts/machine-path.sh'), 'PATH="$HOME/bin:$PATH"; export PATH\n')
    git(origin, 'init', '-q', '-b', 'main')
    git(origin, 'add', '-A')
    git(origin, 'commit', '-qm', 'one')
    git(origin, 'tag', 'one')
    git(origin, 'tag', 'v0.1.0')
    writeFileSync(join(origin, 'NEW'), 'x')
    git(origin, 'add', '-A')
    git(origin, 'commit', '-qm', 'two')
    git(origin, 'tag', 'v0.2.0')
    clone = mkdtempSync(join(tmpdir(), 'superego-update-clone-'))
    git(clone, 'clone', '-q', origin, 'superego')
    git(join(clone, 'superego'), 'reset', '-q', '--hard', 'one')
  }, 60_000)
  afterAll(() => { for (const dir of [origin, clone]) rmSync(dir, { recursive: true, force: true }) })
  beforeEach(() => { home = mkdtempSync(join(tmpdir(), 'superego-update-')) })
  afterEach(() => rmSync(home, { recursive: true, force: true }))

  /** The machine's checkout, cloned at one, and the wrapper install-machine.sh writes, naming it. */
  const cloned = () => {
    const checkout = join(home, 'dev/superego')
    cpSync(join(clone, 'superego'), checkout, { recursive: true })
    mkdirSync(join(home, '.local/bin'), { recursive: true })
    writeFileSync(join(home, '.local/bin/superego'), `#!/bin/bash\n# Written by ${checkout}/scripts/install-machine.sh\nexec node "${checkout}/app/bin/superego.ts" "$@"\n`)
    return checkout
  }

  // The script as a machine runs it, POSIX sh: bash in POSIX mode, which is what macOS's /bin/sh is, without /bin/sh
  // starting bash in turn (a second start that can stall for seconds on a busy machine).
  // On `path`, else the system's.
  const run = (script: string, path = '/usr/bin:/bin') => {
    try { return { ok: true, out: execFileSync('/bin/bash', ['--posix', '-c', script], { env: { HOME: home, PATH: path }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }) } }
    catch (error) { return { ok: false, out: String((error as { stderr: string }).stderr) } }
  }

  it('finds the checkout from the wrapper, pulls, and runs its install script', () => {
    const checkout = cloned()
    const { ok, out } = run(updateScript({ wrapper: wrapperOf('~/.local/bin/superego connect --start') }, true))
    expect(ok).toBe(true)
    expect(out).toContain(`Updating ${checkout}`)
    expect(out).toContain(`installed ${git(checkout, 'rev-parse', '--short', 'HEAD').trim()} now=1`)
    expect(readFileSync(join(checkout, 'NEW'), 'utf8')).toBe('x')
  }, SCRIPTED)

  it('moves a checkout at a release tag to the newest tag, and runs its install script for a release', () => {
    const checkout = cloned()
    git(checkout, 'checkout', '-q', '--detach', 'v0.1.0')
    const { ok, out } = run(updateScript({ dir: checkout }))
    expect(ok).toBe(true)
    expect(out).toContain(`Updating ${checkout} to v0.2.0`)
    expect(out).toContain(`installed ${git(origin, 'rev-parse', '--short', 'v0.2.0').trim()} now= args=--release`)
  }, SCRIPTED)

  it('updates a release app by the install script from GitHub', () => {
    mkdirSync(join(home, '.local/bin'), { recursive: true })
    writeFileSync(join(home, '.local/bin/superego'), "#!/bin/bash\n# Written by scripts/install-machine.sh --release\nELECTRON_RUN_AS_NODE=1 exec '/x/Superego.app/Contents/MacOS/Superego' x \"$@\"\n")
    writeFileSync(join(home, '.local/bin/gh'), '#!/bin/bash\necho "echo fetched $1 $4; echo now=\\$SUPEREGO_RESTART_NOW args=\\$*"\n')
    chmodSync(join(home, '.local/bin/gh'), 0o755)
    const { ok, out } = run(updateScript({ wrapper: wrapperOf('~/.local/bin/superego connect --start') }, true))
    expect(ok).toBe(true)
    expect(out).toContain('fetched api repos/githubnext/superego/contents/scripts/install-machine.sh\nnow=1 args=--release')
  })

  it("updates the app by the install script from GitHub, its command line written by its Settings", () => {
    mkdirSync(join(home, '.local/bin'), { recursive: true })
    writeFileSync(join(home, '.local/bin/superego'), "#!/bin/sh\n# Superego's command line, installed from its Settings: the copy inside the app, so it updates with it.\nELECTRON_RUN_AS_NODE=1 exec '/Applications/Superego.app/Contents/MacOS/Superego' '/Applications/Superego.app/Contents/Resources/app.asar/out/main/cli.js' \"$@\"\n")
    writeFileSync(join(home, '.local/bin/gh'), '#!/bin/bash\necho "echo fetched $1 $4; echo args=\\$*"\n')
    chmodSync(join(home, '.local/bin/gh'), 0o755)
    const { ok, out } = run(updateScript({ wrapper: wrapperOf('~/.local/bin/superego connect --start') }))
    expect(ok).toBe(true)
    expect(out).toContain('fetched api repos/githubnext/superego/contents/scripts/install-machine.sh\nargs=--release')
  })

  it('says the app updates itself on a Mac without gh (set up from the website)', () => {
    mkdirSync(join(home, '.local/bin'), { recursive: true })
    writeFileSync(join(home, '.local/bin/superego'), "#!/bin/sh\n# Superego's command line, installed from its Settings: the copy inside the app, so it updates with it.\nELECTRON_RUN_AS_NODE=1 exec '/Applications/Superego.app/Contents/MacOS/Superego' '/Applications/Superego.app/Contents/Resources/app.asar/out/main/cli.js' \"$@\"\n")
    // Not where Homebrew puts gh on this machine, if it does, nor the system's gh (a Linux machine's, a CI runner's):
    // a PATH of only what the script runs until then.
    const script = updateScript({ wrapper: wrapperOf('~/.local/bin/superego connect --start') }).replace('/opt/homebrew/bin:/usr/local/bin:', '')
    const bin = join(home, 'bin')
    mkdirSync(bin)
    for (const tool of ['grep', 'sed']) symlinkSync(execFileSync('/bin/sh', ['-c', `command -v ${tool}`], { encoding: 'utf8' }).trim(), join(bin, tool))
    expect(run(script, bin)).toEqual({ ok: false, out: 'superego update: Superego there is the app, which updates itself: open it there (Superego → Check for Updates…)\n' })
  })

  it.each(['dir', 'wrapper'])('keeps --checkout on a branch through %s', (route) => {
    const checkout = cloned()
    writeFileSync(join(home, '.local/bin/superego'), `#!/bin/sh\n# Written by ${checkout}/scripts/install-machine.sh --checkout\nexec node "${checkout}/app/bin/superego.ts" "$@"\n`)
    const { ok, out } = run(updateScript(route === 'dir' ? { dir: checkout } : { wrapper: wrapperOf('~/.local/bin/superego connect --start') }))
    expect(ok).toBe(true)
    expect(out).toContain(`Updating ${checkout}`)
    expect(out).toMatch(/installed \w+ now= args=--checkout\n/)
  }, SCRIPTED)

  it.each(['dir', 'wrapper'])('leaves an explicit checkout at a release tag untouched through %s', (route) => {
    const checkout = cloned()
    git(checkout, 'checkout', '-q', '--detach', 'v0.1.0')
    writeFileSync(join(home, '.local/bin/superego'), `#!/bin/sh\n# Written by ${checkout}/scripts/install-machine.sh --checkout\nexec node "${checkout}/app/bin/superego.ts" "$@"\n`)
    const result = run(updateScript(route === 'dir' ? { dir: checkout } : { wrapper: wrapperOf('~/.local/bin/superego') }))
    expect(result).toMatchObject({ ok: false, out: expect.stringContaining('--checkout') })
    expect(git(checkout, 'rev-parse', 'HEAD')).toBe(git(origin, 'rev-parse', 'one'))
  }, SCRIPTED)

  it('refuses a checkout with changes, a pull that fails, and a wrapper it did not write', () => {
    const checkout = cloned()
    writeFileSync(join(checkout, 'scripts/install-machine.sh'), '#!/bin/bash\necho changed\n')
    expect(run(updateScript({ dir: checkout }))).toMatchObject({ ok: false, out: expect.stringContaining('has uncommitted changes') })
    git(checkout, 'checkout', '--', '.')
    git(checkout, 'remote', 'set-url', 'origin', join(home, 'gone'))
    expect(run(updateScript({ dir: checkout }))).toMatchObject({ ok: false, out: expect.stringContaining('git pull failed') })
    writeFileSync(join(home, '.local/bin/superego'), '#!/bin/bash\nexec superego "$@"\n')
    expect(run(updateScript({ wrapper: wrapperOf('~/.local/bin/superego') }))).toMatchObject({ ok: false, out: expect.stringContaining('was not written by scripts/install-machine.sh') })
  }, SCRIPTED)

  it.each([undefined, '/tmp/a path 50%'])('uses link arguments for update and install with data dir %s', (dataDir) => {
    const config = machine({ command: '~/.local/bin/superego connect --start' })
    const control = dataDir && controlPath(dataDir, config.target)
    const update = updateCommand(config, app, false, dataDir)
    const command = update.args.at(-1)!
    expect(command).toMatch(/^sh -c '/)
    expect(command).toContain('$HOME/.local/bin/superego')
    expect(update).toEqual({ program: 'ssh', args: sshLinkArgs(config.target, command, control) })
    expect(serviceCommand(config, app, dataDir)).toEqual({ program: 'ssh', args: sshLinkArgs(config.target, `sh -c 'exec "$HOME/.local/bin/superego" daemon install'`, control) })
  })

  it('asks connect for --update through via', () => {
    expect(updateCommand(machine({ via: "ssh -J jump box 'superego connect --start'" }), app, true, home).args[1]).toBe("ssh -J jump box 'superego connect --update --now'")
    expect(() => updateCommand(machine({ via: 'docker exec -i box nc localhost 9' }), app)).toThrow(/Can't tell how to run the update/)
  })

  it('passes the output on as it goes, and fails with the last thing it said', async () => {
    const stub = join(home, 'stub.sh')
    writeFileSync(stub, 'case "$*" in *--update*) echo pulling; echo installing >&2; [ -n "$FAIL" ] && { echo "superego update: git pull failed in /x" >&2; echo trailing; exit 1; }; exit 0;; esac\n')
    let said = ''
    await runUpdate(machine({ via: `sh ${stub} connect --start` }), app, { onOutput: (text) => { said += text } })
    expect(said).toContain('pulling')
    expect(said).toContain('installing')
    await expect(runUpdate(machine({ via: `FAIL=1 sh ${stub} connect --start` }), app, { onOutput: () => {} }))
      .rejects.toMatchObject({ kind: 'update_failed', message: 'git pull failed in /x' })
  })

  it('installs the service there the way the machine is reached, saying what it said', async () => {
    expect(serviceCommand(machine({ via: "ssh -J jump box 'superego connect --start'" }), app, home).args[1]).toBe("ssh -J jump box 'superego daemon install'")
    expect(() => serviceCommand(machine({ via: 'docker exec -i box nc localhost 9' }), app)).toThrow(/run superego daemon install there/)
    const stub = join(home, 'stub.sh')
    writeFileSync(stub, 'case "$*" in *"daemon install"*) [ -n "$FAIL" ] && { echo "superego: no service manager here" >&2; exit 1; }; echo "Installed the systemd service."; exit 0;; esac; exit 2\n')
    await expect(installServiceOn(machine({ via: `sh ${stub} connect --start` }), app)).resolves.toBe('Installed the systemd service.')
    await expect(installServiceOn(machine({ via: `FAIL=1 sh ${stub} connect` }), app)).rejects.toMatchObject({ kind: 'install_failed', message: 'superego: no service manager here' })
  })
})
