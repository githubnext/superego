// The packaged AppImage's own runtime and AppRun (electron-builder's), as `pnpm package` made it in app/dist on this
// Linux machine: what its processes' environment is and how it's cleaned, that what Superego runs from it is mounted
// (never the shared, self-deleting extraction), and the installed `superego` script with FUSE and without. Skipped
// where there's no AppImage built (anywhere but Linux, and until `pnpm package`), or no FUSE to mount it.
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { appImageCommand, fuseMissing, leaveAppImage } from '@superegotools/daemon/client'
import { defineApp } from '@superegotools/protocol'
import { withoutAppImage } from '../../daemon/src/appimage.ts'
import { script } from '../src/main/command-line.ts'

const appImage = join(import.meta.dirname, '../../../app/dist', `Superego-linux-${process.arch}.AppImage`)
const runs = process.platform === 'linux' && existsSync(appImage) && !fuseMissing()
const home = mkdtempSync(join(tmpdir(), 'appimage-runtime-'))
afterAll(() => rmSync(home, { recursive: true, force: true }))

/** A user's environment: nothing of a Superego it may run in. */
const USER: NodeJS.ProcessEnv = {
  HOME: home, PATH: '/usr/local/bin:/usr/bin:/bin', LANG: 'C.UTF-8', SUPEREGO_HOME: join(home, 'superego'),
  XDG_DATA_DIRS: '/usr/share/ubuntu:/usr/local/share/:/usr/share/:/var/lib/snapd/desktop',
}

/** `code` (CommonJS) run as Node from the AppImage, mounted, in `env`. */
function inAppImage(code: string, env: NodeJS.ProcessEnv, extra: string[] = []) {
  const [file, ...args] = appImageCommand(appImage, 'cli.js')
  const at = args.indexOf('-e')
  args[at + 1] = code
  return { file: file!, args: [...args, ...extra], env: { ...env, ELECTRON_RUN_AS_NODE: '1' } }
}

const envIn = (env: NodeJS.ProcessEnv): NodeJS.ProcessEnv => {
  const { file, args, env: withNode } = inAppImage('process.stdout.write(JSON.stringify(process.env))', env)
  return JSON.parse(execFileSync(file, args, { env: withNode, encoding: 'utf8' })) as NodeJS.ProcessEnv
}

describe.skipIf(!runs)('the AppImage, as built', () => {
  it("gives the user's lists back once left, from AppRun's environment and from one it started", () => {
    const first = envIn(USER)
    expect(first.APPDIR).toMatch(/^\/tmp\/\.mount_/)
    expect(first.XDG_DATA_DIRS).toBe(`${first.APPDIR}/usr/share/:${USER.XDG_DATA_DIRS}:/usr/share/gnome:/usr/local/share/:/usr/share/`)
    const { ELECTRON_RUN_AS_NODE: _, ...clean } = withoutAppImage(first)
    expect(clean).toMatchObject({ PATH: USER.PATH, XDG_DATA_DIRS: USER.XDG_DATA_DIRS })
    for (const key of ['LD_LIBRARY_PATH', 'GSETTINGS_SCHEMA_DIR', 'APPIMAGE', 'APPDIR', 'ARGV0', 'OWD']) expect(clean).not.toHaveProperty(key)
    // Started from a process that left it (the daemon's successor, from the daemon): the same again.
    const second = envIn(clean)
    leaveAppImage(second)
    expect(second).toMatchObject({ PATH: USER.PATH, XDG_DATA_DIRS: USER.XDG_DATA_DIRS })
    // No XDG_DATA_DIRS of the user's: none after.
    const { XDG_DATA_DIRS: _dirs, ...none } = USER
    expect(withoutAppImage(envIn(none))).not.toHaveProperty('XDG_DATA_DIRS')
  })

  it("runs mounted whatever APPIMAGE_EXTRACT_AND_RUN says, so one exiting takes nothing from another", async () => {
    const env = { ...USER, APPIMAGE_EXTRACT_AND_RUN: '1' }
    // A long-lived one (the daemon, the app), then a short one (the command line) while it runs.
    const long = inAppImage('process.stdout.write(process.env.APPDIR + "\\n"); setInterval(() => {}, 1000)', env)
    const daemon = spawn(long.file, long.args, { env: long.env, stdio: ['ignore', 'pipe', 'inherit'] })
    try {
      const appDir = await new Promise<string>((resolve) => daemon.stdout.once('data', (data: Buffer) => resolve(String(data).trim())))
      expect(appDir).toMatch(/^\/tmp\/\.mount_/)
      const short = inAppImage('process.stdout.write(process.env.APPDIR)', env)
      const other = execFileSync(short.file, short.args, { env: short.env, encoding: 'utf8' })
      expect(other).toMatch(/^\/tmp\/\.mount_/)
      expect(other).not.toBe(appDir)
      expect(existsSync(join(appDir, 'resources/app.asar'))).toBe(true)
    } finally {
      daemon.kill()
    }
  })

  it("lets the mount of the one that started it go: a daemon doesn't keep the app's", async () => {
    // The app (or an old daemon, or the command line), starting a daemon from the AppImage and then quitting.
    const daemon = inAppImage('setInterval(() => {}, 1000)', USER)
    const app = inAppImage([
      `const [file, args, env] = JSON.parse(process.argv.at(-1))`,
      `const child = require('node:child_process').spawn(file, args, { env, detached: true, stdio: 'ignore' })`,
      `child.unref()`,
      `process.stdout.write(JSON.stringify({ mount: process.env.APPDIR, pid: child.pid }))`,
    ].join('; '), USER, [JSON.stringify([daemon.file, daemon.args, daemon.env])])
    const { mount, pid } = JSON.parse(execFileSync(app.file, app.args, { env: app.env, encoding: 'utf8' })) as { mount: string; pid: number }
    try {
      const mounted = (dir: string) => readFileSync('/proc/mounts', 'utf8').includes(` ${dir} `)
      const theirs = async () => {
        for (let i = 0; i < 50; i++) {
          const found = /(?:^|\0)APPDIR=([^\0]*)/.exec(readFileSync(`/proc/${pid}/environ`, 'utf8'))?.[1]
          if (found && mounted(found)) return found
          await new Promise((resolve) => setTimeout(resolve, 100))
        }
        throw new Error("The daemon's mount never came")
      }
      const own = await theirs()
      expect(own).not.toBe(mount)
      // Nothing of the app's mount open in the daemon: unmounting is lazy, so a file of it open would keep it (and the
      // AppImage file it's from, replaced by an update) alive however the mount table looks.
      const opened = () => readdirSync(`/proc/${pid}/fd`).map((fd) => { try { return readlinkSync(`/proc/${pid}/fd/${fd}`) } catch { return '' } })
      expect(opened().filter((target) => target === mount || target.startsWith(`${mount}/`))).toEqual([])
      expect(opened()).toContain(own)
      expect(mounted(own)).toBe(true)
    } finally {
      process.kill(pid)
    }
  })

  it('has the installed command print only its own output, and fail plainly without FUSE', () => {
    const bin = join(home, 'superego')
    writeFileSync(bin, script(defineApp({ name: 'Superego', id: 'superego' }), appImageCommand(appImage, 'cli.js')), { mode: 0o755 })
    const out = execFileSync(bin, ['unread', '--json'], { env: USER, encoding: 'utf8' })
    expect(JSON.parse(out)).toEqual({ count: 0, threads: [] })
    // No fusermount the runtime could use: it says why, and the command fails.
    const failed = spawnSync(bin, ['unread', '--json'], { env: { ...USER, FUSERMOUNT_PROG: '/bin/false' }, encoding: 'utf8' })
    expect(failed.status).not.toBe(0)
    expect(failed.stdout + failed.stderr).toContain('Cannot mount AppImage, please check your FUSE setup')
  })
})
