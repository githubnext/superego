import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest'
import { defineApp } from '@superegotools/protocol'
import { appImageCommand } from '../src/appimage.ts'
import { commandLineCommand, commandLinePath, foreignParts, homePath, installOf } from '../src/owner.ts'
import { installService, servicePath, type Run } from '../src/service.ts'

const app = defineApp({ name: 'Superego', id: 'superego', bundleId: 'com.example.superego' })
const homes: string[] = []
const home = () => { const dir = mkdtempSync(join(tmpdir(), 'superego-owner-')); homes.push(dir); return dir }
afterEach(() => { for (const dir of homes.splice(0)) rmSync(dir, { recursive: true, force: true }); vi.unstubAllEnvs() })
const run: Run = () => ({ code: 0, stdout: '', stderr: '' })

const APP = '/Applications/Superego.app'
/** The packaged app's daemon, as the app and its command line run it. */
const appDaemon = [`${APP}/Contents/MacOS/Superego`, `${APP}/Contents/Resources/app.asar/out/main/daemon.js`]
/** Folders that are there: an install that's gone runs nothing (see "a daemon that's only out of date"). */
const disk = realpathSync(mkdtempSync(join(tmpdir(), 'superego-installs-')))
afterAll(() => rmSync(disk, { recursive: true, force: true }))
const checkout = join(disk, 'dev/gh/superego')
mkdirSync(join(checkout, 'app/src'), { recursive: true })
writeFileSync(join(checkout, 'app/src/daemon.ts'), '')
/** A checkout's, as `superego daemon install` from it ran it. */
const checkoutDaemon = ['/opt/homebrew/bin/node', '--experimental-strip-types', `${checkout}/app/src/daemon.ts`]

describe('the install a command runs from', () => {
  it('is the app or checkout its code is in', () => {
    expect(installOf(appDaemon)).toBe(APP)
    expect(installOf([...appDaemon, '--flag'])).toBe(APP)
    expect(installOf(['/opt/Superego/superego', '/opt/Superego/resources/app.asar/out/main/daemon.js'])).toBe('/opt/Superego')
    expect(installOf(checkoutDaemon)).toBe(checkout)
    // The checkout's app run on its development Electron: the checkout, not the Electron.
    expect(installOf(['/Users/me/dev/superego/node_modules/.dev/Superego.app/Contents/MacOS/Superego', '/Users/me/dev/superego/app/out/main/daemon.js'])).toBe('/Users/me/dev/superego')
    expect(installOf(['/usr/bin/node', '/Users/me/dev/superego/app/bin/superego.ts', 'daemon'])).toBe('/Users/me/dev/superego')
    expect(installOf(appImageCommand('/test-home/me/Apps/Superego.AppImage', 'daemon.js'))).toBe('/test-home/me/Apps/Superego.AppImage')
    expect(installOf(['daemon'])).toBeUndefined()
  })

  it("is a checkout's real folder, however a link names it, but a link to the file alone is a copy of its own", () => {
    const linked = join(disk, 'linked')
    symlinkSync(checkout, linked)
    expect(installOf(['/usr/bin/node', join(linked, 'app/src/daemon.ts')])).toBe(checkout)
    // install-machine.sh's wrapper names the checkout as `pwd` did: through the link.
    expect(installOf(['/usr/bin/node', join(linked, 'app/bin/superego.ts')])).toBe(checkout)
    const copy = join(disk, 'copy/app/src')
    mkdirSync(copy, { recursive: true })
    symlinkSync(join(checkout, 'app/src/daemon.ts'), join(copy, 'daemon.ts'))
    expect(installOf(['/usr/bin/node', join(copy, 'daemon.ts')])).toBe(join(disk, 'copy'))
  })
})

describe('what the command line runs', () => {
  it("reads the app's script, a checkout's wrapper and a link", () => {
    const h = home()
    const path = commandLinePath(app, h)
    mkdirSync(join(h, '.local/bin'), { recursive: true })
    expect(commandLineCommand(path)).toBeUndefined()
    writeFileSync(path, `#!/bin/sh\n# Superego's command line\nELECTRON_RUN_AS_NODE=1 exec '${APP}/Contents/MacOS/Superego' '${APP}/Contents/Resources/app.asar/out/main/cli.js' "$@"\n`)
    expect(installOf(commandLineCommand(path)!)).toBe(APP)
    // scripts/install-machine.sh's, for a checkout.
    writeFileSync(path, `#!/bin/sh\nif [ -x "/m/mise" ]; then MISE_EXEC_AUTO_INSTALL=0 exec "/m/mise" exec -C "/Users/me/dev/gh/superego" -- node "/Users/me/dev/gh/superego/app/bin/superego.ts" "$@"; fi\nexec node "/Users/me/dev/gh/superego/app/bin/superego.ts" "$@"\n`)
    expect(installOf(commandLineCommand(path)!)).toBe('/Users/me/dev/gh/superego')
    rmSync(path)
    symlinkSync('/Users/me/dev/superego/app/bin/superego.ts', path)
    expect(installOf(commandLineCommand(path)!)).toBe('/Users/me/dev/superego')
  })

  it("reads a quoted AppImage's", () => {
    const h = home()
    const path = commandLinePath(app, h)
    mkdirSync(join(h, '.local/bin'), { recursive: true })
    const quote = (text: string) => `'${text.replaceAll("'", `'\\''`)}'`
    writeFileSync(path, `#!/bin/sh\nELECTRON_RUN_AS_NODE=1 exec ${appImageCommand("/test-home/me/it's/Superego.AppImage", 'cli.js').map(quote).join(' ')} "$@"\n`)
    expect(installOf(commandLineCommand(path)!)).toBe("/test-home/me/it's/Superego.AppImage")
  })
})

describe("another install's parts of this computer", () => {
  /** A Mac where a checkout installed the service and the command line, and runs the daemon. */
  function checkoutOwned() {
    const h = home()
    installService({ app, platform: 'darwin', home: h, uid: 501, run }, { command: checkoutDaemon, log: '/l' })
    mkdirSync(join(h, '.local/bin'), { recursive: true })
    writeFileSync(commandLinePath(app, h), `#!/bin/sh\nexec node "${checkout}/app/bin/superego.ts" "$@"\n`)
    return h
  }

  it('are the service, the daemon and the command line a checkout has', () => {
    const h = checkoutOwned()
    expect(foreignParts({ app, platform: 'darwin', home: h }, { ours: appDaemon, running: checkoutDaemon })).toEqual([
      { part: 'service', install: checkout, file: servicePath({ app, platform: 'darwin', home: h }), command: checkoutDaemon },
      { part: 'daemon', install: checkout, command: checkoutDaemon },
      { part: 'command-line', install: checkout, file: commandLinePath(app, h) },
    ])
  })

  it('are none when they all run this install, or there are none', () => {
    const h = home()
    expect(foreignParts({ app, platform: 'darwin', home: h }, { ours: appDaemon })).toEqual([])
    installService({ app, platform: 'darwin', home: h, uid: 501, run }, { command: appDaemon, log: '/l' })
    mkdirSync(join(h, '.local/bin'), { recursive: true })
    writeFileSync(commandLinePath(app, h), `#!/bin/sh\nELECTRON_RUN_AS_NODE=1 exec '${appDaemon[0]}' '${APP}/Contents/Resources/app.asar/out/main/cli.js' "$@"\n`)
    expect(foreignParts({ app, platform: 'darwin', home: h }, { ours: appDaemon, running: [...appDaemon] })).toEqual([])
  })

  it("include another copy of the app's daemon", () => {
    const copy = join(disk, 'Applications/Superego.app')
    mkdirSync(copy, { recursive: true })
    const other = appDaemon.map((word) => word.replace(APP, copy))
    expect(foreignParts({ app, platform: 'darwin', home: home() }, { ours: appDaemon, running: other })).toEqual([{ part: 'daemon', install: copy, command: other }])
  })

  it("leave out a daemon that's only out of date: of a temporary copy of this app, or of an install since deleted", () => {
    const at = (path: string) => appDaemon.map((word) => word.replace(APP, path))
    const translocated = '/private/var/folders/xy/abc/T/AppTranslocation/0F1E-2D3C/d/Superego.app'
    expect(installOf(at(translocated))).toBe(translocated)
    expect(foreignParts({ app, platform: 'darwin', home: home() }, { ours: appDaemon, running: at(translocated) })).toEqual([])
    expect(foreignParts({ app, platform: 'darwin', home: home() }, { ours: appDaemon, running: at(join(disk, 'Trash/Superego.app')) })).toEqual([])
    // Another app's temporary copy is another app.
    const otherApp = translocated.replace('Superego.app', 'Other.app')
    expect(foreignParts({ app, platform: 'darwin', home: home() }, { ours: appDaemon, running: at(otherApp) }).map((p) => p.install)).toEqual([otherApp])
  })

  it("are only the daemon's for a copy with a data dir of its own: the service and command line are the computer's", () => {
    const h = checkoutOwned()
    vi.stubEnv('SUPEREGO_HOME', join(h, 'test-home'))
    expect(foreignParts({ app, platform: 'darwin', home: h }, { ours: appDaemon, running: checkoutDaemon }).map((p) => p.part)).toEqual(['daemon'])
  })
})

it('says a path under the home folder as ~', () => {
  expect(homePath('/Users/me/dev/superego', '/Users/me')).toBe('~/dev/superego')
  expect(homePath('/Users/med', '/Users/me')).toBe('/Users/med')
  expect(homePath('/Applications/Superego.app', '/Users/me')).toBe('/Applications/Superego.app')
})
