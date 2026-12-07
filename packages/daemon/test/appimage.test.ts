import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { describe, expect, it } from 'vitest'
import { appImageCommand, leaveAppImage, withoutAppImage } from '../src/appimage.ts'

const MOUNT = '/tmp/.mount_SupereXyZ'

/** The environment as an AppImage's runtime and AppRun leave it, on top of `before`. */
function asAppImage(before: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return {
    ...before,
    APPIMAGE: '/home/me/Apps/Superego-0.12.0-linux-x64.AppImage', APPDIR: MOUNT, ARGV0: './Superego.AppImage', OWD: '/home/me',
    PATH: `${MOUNT}:${MOUNT}/usr/sbin:${before.PATH}`,
    XDG_DATA_DIRS: `${MOUNT}/usr/share/${before.XDG_DATA_DIRS ? `:${before.XDG_DATA_DIRS}` : ''}:/usr/share/gnome:/usr/local/share/:/usr/share/`,
    LD_LIBRARY_PATH: `${MOUNT}/usr/lib${before.LD_LIBRARY_PATH ? `:${before.LD_LIBRARY_PATH}` : ''}`,
    GSETTINGS_SCHEMA_DIR: `${MOUNT}/usr/share/glib-2.0/schemas${before.GSETTINGS_SCHEMA_DIR ? `:${before.GSETTINGS_SCHEMA_DIR}` : ''}`,
  }
}

describe('withoutAppImage', () => {
  it('takes out what the AppImage added, and keeps the rest', () => {
    const before = { HOME: '/home/me', PATH: '/home/me/.local/share/mise/shims:/usr/bin:/bin', LD_LIBRARY_PATH: '/opt/lib', SHELL: '/bin/zsh' }
    const clean = withoutAppImage(asAppImage(before))
    expect(clean).toEqual({ ...before, XDG_DATA_DIRS: '/usr/share/gnome:/usr/local/share/:/usr/share/' })
  })

  it('drops a list the AppImage made from nothing', () => {
    const clean = withoutAppImage(asAppImage({ PATH: '/usr/bin' }))
    expect(clean.LD_LIBRARY_PATH).toBeUndefined()
    expect(clean.GSETTINGS_SCHEMA_DIR).toBeUndefined()
    expect('LD_LIBRARY_PATH' in clean).toBe(false)
    expect(clean.PATH).toBe('/usr/bin')
  })

  it('keeps entries that only look like the mount', () => {
    const clean = withoutAppImage({ APPDIR: MOUNT, PATH: `${MOUNT}:${MOUNT}-other/bin:/usr/bin` })
    expect(clean.PATH).toBe(`${MOUNT}-other/bin:/usr/bin`)
  })

  it('leaves an environment that is not an AppImage\'s as it is', () => {
    const env = { PATH: '/usr/bin', APPIMAGE: '/x.AppImage', OWD: '/home/me' }
    expect(withoutAppImage(env)).toBe(env)
  })
})

describe('leaveAppImage', () => {
  it('cleans the environment in place and says where the AppImage is', () => {
    const env = asAppImage({ PATH: '/usr/bin', TERM: 'xterm' })
    expect(leaveAppImage(env)).toBe('/home/me/Apps/Superego-0.12.0-linux-x64.AppImage')
    expect(env).toEqual({ PATH: '/usr/bin', TERM: 'xterm', XDG_DATA_DIRS: '/usr/share/gnome:/usr/local/share/:/usr/share/' })
  })

  it('has what it starts from the AppImage extracted too, when it runs extracted (no FUSE)', () => {
    const env: NodeJS.ProcessEnv = { ...asAppImage({ PATH: '/usr/bin' }), APPDIR: '/tmp/appimage_extracted_019bf41159c0ee06b267e3fe4543917f' }
    expect(leaveAppImage(env)).toBe('/home/me/Apps/Superego-0.12.0-linux-x64.AppImage')
    expect(env.APPIMAGE_EXTRACT_AND_RUN).toBe('1')
    expect(leaveAppImage(asAppImage({ PATH: '/usr/bin' }))).toBeDefined()
    const mounted = asAppImage({ PATH: '/usr/bin' })
    leaveAppImage(mounted)
    expect(mounted.APPIMAGE_EXTRACT_AND_RUN).toBeUndefined()
  })

  it('does nothing outside an AppImage', () => {
    const env = { PATH: '/usr/bin' }
    expect(leaveAppImage(env)).toBeUndefined()
    expect(env).toEqual({ PATH: '/usr/bin' })
  })
})

describe('appImageCommand', () => {
  it('runs the entry in the mount with the arguments, as if run by its path', () => {
    // A mount as the runtime makes it, and Node standing in for the Electron that AppRun runs with the arguments.
    const mount = mkdtempSync(join(tmpdir(), 'appimage-'))
    const main = join(mount, 'resources/app.asar/out/main')
    mkdirSync(main, { recursive: true })
    writeFileSync(join(main, 'cli.js'), 'console.log(JSON.stringify({ argv: process.argv.slice(1), execArgv: process.execArgv, url: import.meta.url }))')
    writeFileSync(join(main, 'package.json'), '{"type":"module"}')
    try {
      const [file, ...args] = appImageCommand('/home/me/Apps/Superego.AppImage', 'cli.js')
      expect(file).toBe('/home/me/Apps/Superego.AppImage')
      // AppRun adds no --no-sandbox of its own when the arguments have one.
      expect(args).toContain('--no-sandbox')
      const out = execFileSync(process.execPath, [...args, 'thread', 'list', '--json'], { env: { ...process.env, APPDIR: mount }, encoding: 'utf8' })
      expect(JSON.parse(out)).toEqual({ argv: [join(main, 'cli.js'), 'thread', 'list', '--json'], execArgv: [], url: pathToFileURL(join(main, 'cli.js')).href })
    } finally {
      rmSync(mount, { recursive: true, force: true })
    }
  })
})
