import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { describe, expect, it } from 'vitest'
import { appImageCommand, appImageExtracted, fuseMissing, leaveAppImage, withoutAppImage } from '../src/appimage.ts'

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
    const before = { HOME: '/home/me', PATH: '/home/me/.local/share/mise/shims:/usr/bin:/bin', LD_LIBRARY_PATH: '/opt/lib', SHELL: '/bin/zsh', XDG_DATA_DIRS: '/home/me/.local/share/flatpak/exports/share:/usr/share' }
    expect(withoutAppImage(asAppImage(before))).toEqual(before)
  })

  it('gives each list back as the user had it, however many starts added to it', () => {
    const before = { PATH: '/usr/bin::/bin', XDG_DATA_DIRS: '/usr/share/ubuntu:/usr/local/share/:/usr/share/:/var/lib/snapd/desktop' }
    // The app, then the daemon it started from the AppImage, then that daemon's successor: an older build cleaned
    // only the mount's entries, so AppRun's system folders piled up at the end.
    let env = asAppImage(before)
    for (let i = 0; i < 2; i++) env = asAppImage({ ...env, XDG_DATA_DIRS: env.XDG_DATA_DIRS!.replace(`${MOUNT}/usr/share/:`, '') })
    expect(env.XDG_DATA_DIRS!.split('/usr/share/gnome').length).toBe(4)
    expect(withoutAppImage(env)).toMatchObject(before)
  })

  it('drops a list the AppImage made from nothing', () => {
    const clean = withoutAppImage(asAppImage({ PATH: '/usr/bin' }))
    expect(clean.LD_LIBRARY_PATH).toBeUndefined()
    expect(clean.XDG_DATA_DIRS).toBeUndefined()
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
    expect(env).toEqual({ PATH: '/usr/bin', TERM: 'xterm' })
  })

  it('adds nothing of its own, run extracted or not: what the user set is theirs', () => {
    const env: NodeJS.ProcessEnv = { ...asAppImage({ PATH: '/usr/bin' }), APPDIR: '/tmp/appimage_extracted_019bf41159c0ee06b267e3fe4543917f' }
    expect(appImageExtracted(env)).toBe(true)
    expect(leaveAppImage(env)).toBe('/home/me/Apps/Superego-0.12.0-linux-x64.AppImage')
    expect(env.APPIMAGE_EXTRACT_AND_RUN).toBeUndefined()
    const theirs = { ...asAppImage({ PATH: '/usr/bin' }), APPIMAGE_EXTRACT_AND_RUN: '1' }
    expect(appImageExtracted(theirs)).toBe(false)
    leaveAppImage(theirs)
    expect(theirs.APPIMAGE_EXTRACT_AND_RUN).toBe('1')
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
    const mount = realpathSync(mkdtempSync(join(tmpdir(), 'appimage-')))
    const main = join(mount, 'resources/app.asar/out/main')
    mkdirSync(main, { recursive: true })
    writeFileSync(join(main, 'cli.js'), 'console.log(JSON.stringify({ argv: process.argv.slice(1), execArgv: process.execArgv, url: import.meta.url }))')
    writeFileSync(join(main, 'package.json'), '{"type":"module"}')
    try {
      const command = appImageCommand('/home/me/Apps/Superego.AppImage', 'cli.js')
      // Mounted, whatever the environment says, and with nothing of what started it (withoutInherited).
      expect(command.slice(0, 2)).toEqual(['/bin/bash', '-c'])
      expect(command.slice(3, 5)).toEqual(['bash', '/home/me/Apps/Superego.AppImage'])
      const args = command.slice(5)
      // AppRun adds no --no-sandbox of its own when the arguments have one.
      expect(args).toContain('--no-sandbox')
      const out = execFileSync(process.execPath, [...args, 'thread', 'list', '--json'], { env: { ...process.env, APPDIR: mount }, encoding: 'utf8' })
      expect(JSON.parse(out)).toEqual({ argv: [join(main, 'cli.js'), 'thread', 'list', '--json'], execArgv: [], url: pathToFileURL(join(main, 'cli.js')).href })
    } finally {
      rmSync(mount, { recursive: true, force: true })
    }
  })
})

describe('fuseMissing', () => {
  it('finds a setuid-root fusermount on the PATH, as the AppImage runtime does', () => {
    const dir = mkdtempSync(join(tmpdir(), 'fuse-'))
    try {
      // Setuid, but not root's: the runtime wouldn't take it.
      writeFileSync(join(dir, 'fusermount3'), '#!/bin/sh\n', { mode: 0o4755 })
      expect(fuseMissing({ PATH: dir }, '/')).toBe("There's no fusermount on the PATH")
      expect(fuseMissing({ PATH: dir, FUSERMOUNT_PROG: join(dir, 'fusermount3') }, '/')).toBeUndefined()
      expect(fuseMissing({ PATH: '/usr/bin:/bin' }, join(dir, 'no-fuse'))).toBe(`There's no ${join(dir, 'no-fuse')}`)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
