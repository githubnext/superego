// scripts/install-machine.sh as it decides what's whose: --release on a Mac writes exactly the command line the app's
// Settings writes, swaps the app in beside the old one, and takes the machine over; a checkout refuses a Mac with the
// app, and another install's command line, unless asked (--checkout), and fails when another install keeps the daemon.
// Run by bash on stubs: an app whose executable answers as its CLI would, a checkout whose `node` does.
import { execFileSync } from 'node:child_process'
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { updateScript } from '@superegotools/client'
import app from '../../../app/superego.config.ts'
import { commandLine, script } from '../src/main/command-line.ts'

const SCRIPT = fileURLToPath(new URL('../../../scripts/install-machine.sh', import.meta.url))
const MACHINE_PATH = fileURLToPath(new URL('../../../scripts/machine-path.sh', import.meta.url))
const mac = process.platform === 'darwin'
const SCRIPTED = 30_000
let home: string

beforeEach(() => { home = realpathSync(mkdtempSync(join(tmpdir(), 'install-machine-'))) })
afterEach(() => {
  execFileSync('chmod', ['-R', 'u+w', home])
  rmSync(home, { recursive: true, force: true })
})

function install(args: string[], env: Record<string, string> = {}, { script = SCRIPT, input }: { script?: string; input?: string } = {}) {
  try {
    const out = execFileSync('/bin/bash', input === undefined ? [script, ...args] : ['-s', '--', ...args], {
      env: { HOME: home, PATH: '/usr/bin:/bin', ...env }, encoding: 'utf8', input, stdio: ['pipe', 'pipe', 'pipe'],
    })
    return { ok: true, out }
  } catch (error) {
    const { status, stdout, stderr } = error as { status: number; stdout: string; stderr: string }
    return { ok: false, status, out: stdout + stderr }
  }
}

/** An executable at `path`. */
function executable(path: string, text: string) {
  mkdirSync(join(path, '..'), { recursive: true })
  writeFileSync(path, text)
  chmodSync(path, 0o755)
}

/**
 * The CLI, as a stand-in: logs its arguments (after the script it runs) to ~/ran, answers `daemon status --json` with
 * `status` (on one line: the script mustn't depend on the CLI's formatting), and refuses `daemon install --replace`
 * without --now when `busy`. Given -e it's Node, as the app's executable is, run as Node.
 */
function fakeCli(status: object | 'fails', { busy = false } = {}) {
  return `#!/bin/sh
if [ "$1" = "-e" ]; then exec '${process.execPath}' "$@"; fi
shift
echo "$*" >> '${join(home, 'ran')}'
case "$*" in
  "daemon status --json") ${status === 'fails' ? `echo "superego: no status" >&2; exit 1` : `echo '${JSON.stringify(status)}'`} ;;
  ${busy ? `"daemon install --replace") echo "superego: Agents are working, so the daemon was not switched." >&2; exit 1 ;;` : ''}
esac
`
}

/** A Superego.app at `version` in `apps`, whose executable is the CLI's stand-in (see fakeCli). */
function fakeApp(apps: string, status: object | 'fails', { version = '1.2.3', busy = false } = {}) {
  const bundle = join(apps, 'Superego.app')
  mkdirSync(join(bundle, 'Contents/Resources/app.asar/out/main'), { recursive: true })
  writeFileSync(join(bundle, 'Contents/Resources/app.asar/out/main/cli.js'), '')
  writeFileSync(join(bundle, 'Contents/Info.plist'), `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict><key>CFBundleShortVersionString</key><string>${version}</string></dict></plist>
`)
  const exe = join(bundle, 'Contents/MacOS/Superego')
  executable(exe, fakeCli(status, { busy }))
  return { bundle, executable: exe, cli: join(bundle, 'Contents/Resources/app.asar/out/main/cli.js') }
}

const cliPath = () => join(home, '.local/bin/superego')
const appIn = () => join(home, 'Applications/Superego.app')
const ran = () => readFileSync(join(home, 'ran'), 'utf8').trim().split('\n')
const checkoutWrapper = '#!/bin/sh\n# Written by /Users/me/dev/superego/scripts/install-machine.sh\nexec node "/Users/me/dev/superego/app/bin/superego.ts" "$@"\n'
const appScript = (bundle: string) => script(app, [join(bundle, 'Contents/MacOS/Superego'), join(bundle, 'Contents/Resources/app.asar/out/main/cli.js')])

describe.skipIf(!mac)('--release on a Mac', () => {
  it("writes exactly the command line the app's Settings does, over a checkout's, and says so", async () => {
    const apps = join(home, "it's Applications")
    const { bundle, executable, cli } = fakeApp(apps, { running: false, foreign: [] })
    mkdirSync(join(home, '.local/bin'), { recursive: true })
    writeFileSync(cliPath(), checkoutWrapper)
    const { ok, out } = install(['--release', '1.2.3'], { SUPEREGO_APPS: apps })
    expect(ok).toBe(true)
    expect(out).toContain(`Replaced ${cliPath()}, which ran node "/Users/me/dev/superego/app/bin/superego.ts" "$@"`)
    expect(out).toContain(`Installed ${cliPath()} (Superego 1.2.3, ${bundle})`)
    expect(readFileSync(cliPath(), 'utf8')).toBe(script(app, [executable, cli]))
    // As the app reads it: its own.
    const settings = commandLine({ app, appPath: join(bundle, 'Contents/Resources/app.asar'), packaged: true, executable, home })
    expect((await settings.info()).state).toBe('installed')
  })

  it("takes another install's service over", () => {
    const apps = join(home, 'Applications')
    fakeApp(apps, { running: true, foreign: [{ part: 'service', install: '/Users/me/dev/superego' }] })
    expect(install(['--release', '1.2.3'], { SUPEREGO_APPS: apps, SUPEREGO_RESTART_NOW: '1' }).ok).toBe(true)
    expect(ran()).toEqual(['daemon status --json', 'daemon install --replace --now'])
  })

  it("takes another install's daemon over through this one's service, never stopping it outright", () => {
    const apps = join(home, 'Applications')
    fakeApp(apps, { running: true, foreign: [{ part: 'daemon', install: '/Users/me/dev/superego' }] })
    expect(install(['--release', '1.2.3'], { SUPEREGO_APPS: apps }).ok).toBe(true)
    expect(ran()).toEqual(['daemon status --json', 'daemon install --replace'])
  })

  it('fails with the CLI\'s word when agents are working in the daemon it would take over', () => {
    const apps = join(home, 'Applications')
    fakeApp(apps, { running: true, foreign: [{ part: 'daemon', install: '/Users/me/dev/superego' }] }, { busy: true })
    const { ok, out } = install(['--release', '1.2.3'], { SUPEREGO_APPS: apps })
    expect(ok).toBe(false)
    expect(out.trim().split('\n').at(-1)).toBe('superego: Agents are working, so the daemon was not switched.')
  })

  it("installs anyway when the daemon's status fails, then fails saying so", () => {
    const apps = join(home, 'Applications')
    const { bundle } = fakeApp(apps, 'fails')
    const { ok, out } = install(['--release', '1.2.3'], { SUPEREGO_APPS: apps })
    expect(ok).toBe(false)
    expect(out).toContain(`Installed ${cliPath()} (Superego 1.2.3, ${bundle})`)
    expect(out).toContain(`install-machine: couldn't tell whose daemon this computer runs (${cliPath()} daemon status failed, above)`)
  })

  describe('with a copy in each Applications', () => {
    const both = () => {
      const [a, b] = [join(home, 'Applications'), join(home, 'System Applications')]
      return { a: fakeApp(a, { running: false }).bundle, b: fakeApp(b, { running: false }).bundle, SUPEREGO_APPS: `${a}:${b}` }
    }

    it('updates the one the command line runs', () => {
      const { b, SUPEREGO_APPS } = both()
      mkdirSync(join(home, '.local/bin'), { recursive: true })
      writeFileSync(cliPath(), appScript(b))
      const { ok, out } = install(['--release', '1.2.3'], { SUPEREGO_APPS })
      expect(ok).toBe(true)
      expect(out).toBe(`Installed ${cliPath()} (Superego 1.2.3, ${b})\n`)
      expect(readFileSync(cliPath(), 'utf8')).toBe(appScript(b))
    })

    it('updates the one the service runs', () => {
      const { b, SUPEREGO_APPS } = both()
      mkdirSync(join(home, 'Library/LaunchAgents'), { recursive: true })
      writeFileSync(join(home, 'Library/LaunchAgents/com.githubnext.superego.daemon.plist'), `<array>\n    <string>${b}/Contents/MacOS/Superego</string>\n</array>\n`)
      expect(install(['--release', '1.2.3'], { SUPEREGO_APPS }).out).toBe(`Installed ${cliPath()} (Superego 1.2.3, ${b})\n`)
    })

    it('refuses to guess when nothing runs either', () => {
      const { a, b, SUPEREGO_APPS } = both()
      const { ok, out } = install(['--release', '1.2.3'], { SUPEREGO_APPS })
      expect(ok).toBe(false)
      expect(out).toBe(`install-machine: this Mac has ${a} ${b}, and its Superego runs neither: remove the one you don't use, then run this again\n`)
      expect(existsSync(cliPath())).toBe(false)
    })
  })

  describe('replacing the app', () => {
    /** The old app (1.2.3, with a file of its own), a stub `gh` that downloads 1.2.4's zip, and a stub `ps` listing `running`. */
    function setUp(running: string[] = []) {
      const apps = join(home, 'Applications')
      const old = fakeApp(apps, { running: false })
      writeFileSync(join(old.bundle, 'Contents/old'), '')
      const staged = fakeApp(join(home, 'staged'), { running: false }, { version: '1.2.4' })
      const zip = join(home, 'Superego-1.2.4-arm64.zip')
      execFileSync('ditto', ['-c', '-k', '--keepParent', staged.bundle, zip])
      const stubs = join(home, 'stubs')
      executable(join(stubs, 'gh'), `#!/bin/sh\nfor a; do d=$a; done\ncp '${zip}' "$d/"\n`)
      executable(join(stubs, 'ps'), `#!/bin/sh\n${running.map((line) => `echo '${line}'`).join('\n')}\n`)
      return { apps, bundle: old.bundle, env: { SUPEREGO_APPS: apps, PATH: `${stubs}:/usr/bin:/bin` } }
    }
    const version = (bundle: string) => execFileSync('defaults', ['read', join(bundle, 'Contents/Info.plist'), 'CFBundleShortVersionString'], { encoding: 'utf8' }).trim()

    it('puts the new copy in beside the old, swaps it in and removes the old', () => {
      const { apps, bundle, env } = setUp([`${appIn()}/Contents/MacOS/Superego ${appIn()}/Contents/Resources/app.asar/out/main/daemon.js`])
      const { ok, out } = install(['--release', '1.2.4'], env)
      expect(out).toBe(`Installed ${cliPath()} (Superego 1.2.4, ${bundle})\n`)
      expect(ok).toBe(true)
      expect(version(bundle)).toBe('1.2.4')
      expect(existsSync(join(bundle, 'Contents/old'))).toBe(false)
      expect(readdirSync(apps)).toEqual(['Superego.app'])
    })

    it('refuses while the app is open, pointing at its own updater', () => {
      const { bundle, env } = setUp([`${appIn()}/Contents/MacOS/Superego -psn_0_1`])
      const { ok, out } = install(['--release', '1.2.4'], env)
      expect(ok).toBe(false)
      expect(out).toBe(`install-machine: Superego is open on this Mac (${bundle}): update it there (Superego → Check for Updates…), or quit it and run this again\n`)
      expect(version(bundle)).toBe('1.2.3')
    })

    it("refuses an Applications folder it can't write to, leaving the app as it was", () => {
      const { apps, bundle, env } = setUp()
      chmodSync(apps, 0o555)
      const { ok, out } = install(['--release', '1.2.4'], env)
      expect(ok).toBe(false)
      expect(out).toContain(`install-machine: can't install Superego.app in ${apps}:`)
      expect(version(bundle)).toBe('1.2.3')
      expect(existsSync(join(bundle, 'Contents/old'))).toBe(true)
    })
  })
})

/**
 * A checkout of this script at `dir` (a git repo, one commit), whose `node`, `pnpm` and `mise` are stubs in ~/.local/bin
 * (machine-path.sh puts it first): node is the CLI's stand-in (see fakeCli).
 */
function fakeCheckout(dir: string, status: object | 'fails', { busy = false } = {}) {
  mkdirSync(join(dir, 'app'), { recursive: true })
  cpSync(SCRIPT, join(dir, 'scripts/install-machine.sh'))
  cpSync(MACHINE_PATH, join(dir, 'scripts/machine-path.sh'))
  writeFileSync(join(dir, 'mise.toml'), '')
  const git = (...args: string[]) => execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { stdio: 'ignore' })
  git('init', '-q')
  git('add', '.')
  git('commit', '-qm', 'one')
  const bin = join(home, '.local/bin')
  executable(join(bin, 'node'), fakeCli(status, { busy }))
  executable(join(bin, 'pnpm'), '#!/bin/sh\n')
  executable(join(bin, 'mise'), '#!/bin/sh\nif [ "$1" = exec ]; then while [ "$1" != -- ]; do shift; done; shift; exec "$@"; fi\n')
  return join(dir, 'scripts/install-machine.sh')
}

describe('a checkout', () => {
  // A Mac with both installs. The pull delivers the current installer to the old CLI's checkout.
  function upgrade(status: object = { running: true }) {
    const dir = join(home, 'dev/my checkout')
    const installer = fakeCheckout(dir, status)
    const apps = join(home, 'Applications')
    fakeApp(apps, {})
    const bin = join(home, '.local/bin')
    executable(join(bin, 'uname'), '#!/bin/sh\necho Darwin\n')
    executable(join(bin, 'git'), `#!/bin/sh
if [ "$1" = pull ] && [ -f "$HOME/new-installer" ]; then mv "$HOME/new-installer" "scripts/install-machine.sh"; fi
`)
    cpSync(installer, join(home, 'new-installer'))
    executable(installer, '#!/bin/sh\nexit 42\n')
    const wrapper = `#!/bin/sh\n# Written by ${installer} --checkout\nexec node "${dir}/app/bin/superego.ts" "$@"\n`
    const update = (input: string) => install([], { SUPEREGO_APPS: apps, PATH: `${bin}:/usr/bin:/bin` }, { input })
    // v0.17.0 connect --update generates this branch path before the pull.
    const legacyUpdate = () => update(`cd "${dir}" && git pull --ff-only && exec ./scripts/install-machine.sh`)
    return { dir, wrapper, update, legacyUpdate }
  }

  it('updates the selected SSH wrapper, not the unrelated default', () => {
    const { wrapper, update } = upgrade()
    const selected = join(home, 'custom-bin/superego')
    executable(selected, wrapper)
    executable(cliPath(), checkoutWrapper)
    const result = update(updateScript({ wrapper: '"$HOME/custom-bin/superego"' }))
    expect(readFileSync(cliPath(), 'utf8')).toBe(checkoutWrapper)
    expect(result).toMatchObject({ ok: true, out: expect.stringContaining(`Installed ${selected}`) })
    // The freshly written wrapper has both the mise invocation and the direct fallback.
    expect(update(updateScript({ wrapper: '"$HOME/custom-bin/superego"' })).ok).toBe(true)
    expect(readFileSync(selected, 'utf8')).toContain('install-machine.sh --checkout\n')
  }, SCRIPTED)

  it.each(['ssh', 'via'])('refuses a marker and executable naming different checkouts before pulling over %s', (route) => {
    const { dir, wrapper, update } = upgrade()
    const mise = `if [ -x "/bin/mise" ]; then MISE_EXEC_AUTO_INSTALL=0 exec "/bin/mise" exec -C "${dir}" -- node "/other/app/bin/superego.ts" "$@"; fi`
    for (const other of [wrapper.replace(`${dir}/app`, '/other/app'), wrapper.replace('exec node', `${mise}\nexec node`)]) {
      executable(cliPath(), other)
      const result = update(updateScript(route === 'ssh' ? { wrapper: '"$HOME/.local/bin/superego"' } : { dir }))
      expect(result).toMatchObject({ ok: false, out: expect.stringContaining('another install') })
      expect(existsSync(join(home, 'new-installer'))).toBe(true)
      expect(readFileSync(cliPath(), 'utf8')).toBe(other)
    }
  }, SCRIPTED)

  it('refuses an ambiguous SSH destination before pulling', () => {
    const { wrapper, update } = upgrade()
    executable(join(home, 'custom-bin/other'), wrapper)
    expect(update(updateScript({ wrapper: '"$HOME/custom-bin/other"' }))).toMatchObject({ ok: false, out: expect.stringContaining('install directory') })
    expect(existsSync(join(home, 'new-installer'))).toBe(true)
  }, SCRIPTED)

  it('keeps the checkout when v0.17.0 via pulls and calls the new installer without flags', () => {
    const { wrapper, legacyUpdate } = upgrade()
    executable(cliPath(), wrapper)
    const result = legacyUpdate()
    expect(result).toMatchObject({ ok: true, out: expect.stringContaining(`Installed ${cliPath()}`) })
    expect(readFileSync(cliPath(), 'utf8')).toContain('install-machine.sh --checkout\n')
    expect(ran()).toEqual(['daemon status --json', 'daemon restart'])
  }, SCRIPTED)

  it('does not let a no-flag upgrade replace a foreign service', () => {
    const { wrapper, legacyUpdate } = upgrade({ running: true, foreign: [{ part: 'service', install: '/other' }] })
    executable(cliPath(), wrapper)
    const result = legacyUpdate()
    expect(result).toMatchObject({ ok: false, out: expect.stringContaining('Not switched') })
    expect(ran()).toEqual(['daemon status --json'])
  }, SCRIPTED)

  it('does not inherit checkout intent from a mismatched marker or executable', () => {
    const { dir, wrapper, legacyUpdate } = upgrade()
    for (const other of [wrapper.replace(`${dir}/scripts`, '/other/scripts'), wrapper.replace(`${dir}/app`, '/other/app')]) {
      executable(cliPath(), other)
      expect(legacyUpdate()).toMatchObject({ ok: false, out: expect.stringContaining('this Mac has') })
      expect(readFileSync(cliPath(), 'utf8')).toBe(other)
    }
  }, SCRIPTED)

  it.skipIf(!mac)('refuses a Mac with the app, pointing at --release and --checkout', () => {
    const apps = join(home, 'Applications')
    fakeApp(apps, {})
    const { ok, out } = install([], { SUPEREGO_APPS: apps })
    expect(ok).toBe(false)
    expect(out).toBe(`install-machine: this Mac has ${join(apps, 'Superego.app')}. Update it: install-machine.sh --release. Or run this checkout instead: install-machine.sh --checkout\n`)
  })

  it("refuses another install's command line", () => {
    mkdirSync(join(home, '.local/bin'), { recursive: true })
    writeFileSync(cliPath(), script(app, ['/Applications/Superego.app/Contents/MacOS/Superego', '/Applications/Superego.app/Contents/Resources/app.asar/out/main/cli.js']))
    const { ok, out } = install([], { SUPEREGO_APPS: join(home, 'no apps') })
    expect(ok).toBe(false)
    expect(out).toBe(`install-machine: ${cliPath()} runs another install ('/Applications/Superego.app/Contents/MacOS/Superego' '/Applications/Superego.app/Contents/Resources/app.asar/out/main/cli.js' "$@"). Run this checkout instead: install-machine.sh --checkout\n`)
  })

  it("fails, once installed, when another install's service keeps the daemon", () => {
    const run = fakeCheckout(join(home, 'dev/superego'), { running: true, foreign: [{ part: 'service', install: '/opt/Superego' }] })
    const { ok, out } = install([], { SUPEREGO_APPS: join(home, 'no apps') }, { script: run })
    expect(ok).toBe(false)
    expect(out).toMatch(/^Installed /m)
    expect(out.trim().split('\n').at(-1)).toBe("install-machine: Not switched: the service runs /opt/Superego, not this checkout. Run this checkout instead: install-machine.sh --checkout")
    expect(ran()).toEqual(['daemon status --json'])
  }, SCRIPTED)

  it("takes another install's daemon over with --checkout, through this one's service", () => {
    const run = fakeCheckout(join(home, 'dev/superego'), { running: true, foreign: [{ part: 'daemon', install: '/opt/Superego' }] })
    const { ok, out } = install(['--checkout'], { SUPEREGO_APPS: join(home, 'no apps') }, { script: run })
    expect(out).toMatch(/^Installed /m)
    expect(ok).toBe(true)
    expect(ran()).toEqual(['daemon status --json', 'daemon install --replace'])
    expect(readFileSync(cliPath(), 'utf8')).toContain(`# Written by ${join(home, 'dev/superego')}/scripts/install-machine.sh --checkout\n`)
  }, SCRIPTED)

  it("names the checkout by its real path, and knows its own wrapper written through a link", () => {
    const real = join(home, 'src/superego')
    fakeCheckout(real, { running: false })
    symlinkSync(join(home, 'src'), join(home, 'dev'))
    const linked = join(home, 'dev/superego')
    writeFileSync(cliPath(), `#!/bin/sh\n# Written by ${linked}/scripts/install-machine.sh\nexec node "${linked}/app/bin/superego.ts" "$@"\n`)
    const { ok, out } = install([], { SUPEREGO_APPS: join(home, 'no apps') }, { script: join(linked, 'scripts/install-machine.sh') })
    expect(out).not.toContain('Replaced')
    expect(ok).toBe(true)
    expect(readFileSync(cliPath(), 'utf8')).toContain(`exec node "${real}/app/bin/superego.ts" "$@"`)
  }, SCRIPTED)

  it('says plainly when there is no checkout to install, read from stdin, and none can be cloned', () => {
    const bin = join(home, '.local/bin')
    executable(join(bin, 'gh'), '#!/bin/sh\nexit 1\n')
    const dir = join(home, 'dev/superego')
    const { ok, out } = install([], { SUPEREGO_APPS: join(home, 'no apps') }, { input: readFileSync(SCRIPT, 'utf8') })
    expect(ok).toBe(false)
    expect(out).toBe(`Cloning githubnext/superego into ${dir}\ninstall-machine: no checkout at ${dir}, and couldn't clone githubnext/superego there: clone it (gh repo clone githubnext/superego ${dir}), then run this again\n`)
  })

  it('says how to run it', () => {
    expect(install(['--bogus'])).toMatchObject({ ok: false, status: 2, out: 'usage: install-machine.sh [--release [version]] [--checkout]\n' })
  })
})
