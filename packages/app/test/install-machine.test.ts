// scripts/install-machine.sh as it decides what's whose: --release on a Mac writes exactly the command line the app's
// Settings writes, and takes the machine over; a checkout refuses a Mac with the app, and another install's command
// line, unless asked (--checkout). Run by bash on stubs: an app whose executable answers as its CLI would.
import { execFileSync } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import app from '../../../app/superego.config.ts'
import { commandLine, script } from '../src/main/command-line.ts'

const SCRIPT = fileURLToPath(new URL('../../../scripts/install-machine.sh', import.meta.url))
const mac = process.platform === 'darwin'
let home: string

beforeEach(() => { home = mkdtempSync(join(tmpdir(), 'install-machine-')) })
afterEach(() => rmSync(home, { recursive: true, force: true }))

function install(args: string[], env: Record<string, string> = {}) {
  try {
    const out = execFileSync('/bin/bash', [SCRIPT, ...args], {
      env: { HOME: home, PATH: '/usr/bin:/bin', ...env }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
    })
    return { ok: true, out }
  } catch (error) {
    const { status, stdout, stderr } = error as { status: number; stdout: string; stderr: string }
    return { ok: false, status, out: stdout + stderr }
  }
}

/** A Superego.app at version 1.2.3 in `apps`, whose executable logs its arguments and answers `daemon status --json` with `status`. */
function fakeApp(apps: string, status: object) {
  const bundle = join(apps, 'Superego.app')
  mkdirSync(join(bundle, 'Contents/MacOS'), { recursive: true })
  mkdirSync(join(bundle, 'Contents/Resources/app.asar/out/main'), { recursive: true })
  writeFileSync(join(bundle, 'Contents/Resources/app.asar/out/main/cli.js'), '')
  writeFileSync(join(bundle, 'Contents/Info.plist'), `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict><key>CFBundleShortVersionString</key><string>1.2.3</string></dict></plist>
`)
  const executable = join(bundle, 'Contents/MacOS/Superego')
  writeFileSync(executable, `#!/bin/sh\nshift\necho "$*" >> '${join(home, 'ran')}'\nif [ "$*" = "daemon status --json" ]; then cat <<'JSON'\n${JSON.stringify(status, null, 2)}\nJSON\nfi\n`)
  chmodSync(executable, 0o755)
  return { bundle, executable, cli: join(bundle, 'Contents/Resources/app.asar/out/main/cli.js') }
}

const cliPath = () => join(home, '.local/bin/superego')
const ran = () => readFileSync(join(home, 'ran'), 'utf8').trim().split('\n')
const checkoutWrapper = '#!/bin/sh\n# Written by /Users/me/dev/superego/scripts/install-machine.sh\nexec node "/Users/me/dev/superego/app/bin/superego.ts" "$@"\n'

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
})

describe('a checkout', () => {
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

  it('says how to run it', () => {
    expect(install(['--bogus'])).toMatchObject({ ok: false, status: 2, out: 'usage: install-machine.sh [--release [version]] [--checkout]\n' })
  })
})
