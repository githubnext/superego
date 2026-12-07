import { describe, expect, it } from 'vitest'
import { leaveAppImage, withoutAppImage } from '../src/main/appimage-env.ts'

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

  it('does nothing outside an AppImage', () => {
    const env = { PATH: '/usr/bin' }
    expect(leaveAppImage(env)).toBeUndefined()
    expect(env).toEqual({ PATH: '/usr/bin' })
  })
})
