// `superego daemon status` and `daemon install` when another install runs this computer's daemon: one started from a
// link to this checkout's daemon.ts in another folder, which owner.ts tells apart as another install by its path.
import { spawn } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, expect, it } from 'vitest'
import { homePath, installService } from '@superegotools/daemon/client'
import app from '../../../app/superego.config.ts'
import { env, starting, superego, superegoJson, until, useHome } from './harness.ts'

const checkout = fileURLToPath(new URL('../../..', import.meta.url)).replace(/\/$/, '')
const links = realpathSync(mkdtempSync(join(tmpdir(), 'superego-other-')))
const other = join(links, 'other')
mkdirSync(join(other, 'app/src'), { recursive: true })
symlinkSync(join(checkout, 'app/src/daemon.ts'), join(other, 'app/src/daemon.ts'))
afterAll(() => rmSync(links, { recursive: true, force: true }))

useHome()

it("says the daemon is another install's, with how to switch, and won't replace it unasked", async () => {
  spawn(process.execPath, [join(other, 'app/src/daemon.ts')], { env: env(), detached: true, stdio: 'ignore' }).unref()
  await until(async () => (await superegoJson(['daemon', 'status'])).running === true)

  const status = await superegoJson(['daemon', 'status'])
  expect(status.install).toBe(checkout)
  expect(status.foreign).toEqual([{ part: 'daemon', install: other, command: expect.any(Array), fix: 'superego daemon install --replace' }])
  const said = await superego(['daemon', 'status'])
  expect(said).toContain(`The daemon runs ${other}, not this install (${homePath(checkout)}). Switch: superego daemon install --replace`)
  expect(said).not.toContain('An update is installed')

  await expect(superego(['daemon', 'install'])).rejects.toThrow(`This computer's daemon runs ${other}.\nReplace with this install's: superego daemon install --replace`)
  expect((await superegoJson(['daemon', 'status'])).pid).toBe(status.pid)

  // Stopped (as no client of that install is about to start it again), the next command starts this install's.
  await superego(['daemon', 'stop'])
  expect((await superegoJson(['threads']))).toEqual([])
  expect((await superegoJson(['daemon', 'status'])).foreign).toEqual([])
}, starting(2))

it('says nothing of other installs when all of it is this one', async () => {
  const said = await superego(['daemon', 'status'])
  expect(said).toMatch(/^Running: pid \d+, build \S+, .*\n$/)
})

it("says the service's last run failed, not that it keeps failing: one bad exit is no pattern", async () => {
  // A home of its own, with this install's service in it, whose manager (the runner) says its last run exited 1.
  const elsewhere = realpathSync(mkdtempSync(join(tmpdir(), 'superego-service-')))
  try {
    const ok = () => ({ code: 0, stdout: '', stderr: '' })
    installService({ app, home: elsewhere, user: 'me', uid: 501, run: ok }, { command: [process.execPath, join(checkout, 'app/src/daemon.ts')], log: '/l' })
    const runner = join(elsewhere, 'runner')
    writeFileSync(runner, `#!/bin/sh\ncase "$1" in\n  launchctl) printf '\\tstate = not running\\n\\truns = 2\\n\\tlast exit code = 1\\n' ;;\n  systemctl) printf 'MainPID=0\\nNRestarts=1\\nResult=exit-code\\nExecMainStatus=1\\n' ;;\nesac\n`)
    chmodSync(runner, 0o755)
    // The default instance (in ~/.superego), as only it has a service.
    const said = await superego(['daemon', 'status'], undefined, undefined, { HOME: elsewhere, SUPEREGO_HOME: '', SUPEREGO_SOCKET: '', SUPEREGO_SERVICE_RUNNER: runner })
    expect(said).toBe("Not running.\nThe service's last run failed (exit 1). See ~/.superego/daemon.log; reinstall it: superego daemon install\n")
  } finally { rmSync(elsewhere, { recursive: true, force: true }) }
})
