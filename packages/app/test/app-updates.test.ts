// Which updater a released app updates itself with, by platform: Squirrel.Mac's, the AppImage's, or none.
import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ app: {}, autoUpdater: {}, dialog: {}, net: {} }))
const { updaterFor, updatePublicKey } = await import('../src/main/app-updates.ts')
const { UPDATE_PUBLIC_KEY } = await import('../src/update-key.ts')
const { generateUpdateKey } = await import('../src/update-signature.ts')

describe('updaterFor', () => {
  it('is Squirrel.Mac on macOS', () => {
    expect(updaterFor('darwin', undefined)).toBe('squirrel')
  })

  it('is the AppImage updater on Linux, run as an AppImage', () => {
    expect(updaterFor('linux', '/home/me/Apps/Superego-linux-x64.AppImage')).toBe('appimage')
  })

  it("is none on Linux from the tar.gz (there's no AppImage to replace), nor elsewhere", () => {
    expect(updaterFor('linux', undefined)).toBeUndefined()
    expect(updaterFor('win32', undefined)).toBeUndefined()
    expect(updaterFor('win32', 'C:\\Superego.AppImage')).toBeUndefined()
  })
})

describe('updatePublicKey', () => {
  const app = { name: 'Superego', id: 'superego' } as never
  const throwaway = generateUpdateKey().publicKey

  it('is the key built in, unless a build that isn\'t a release\'s is given a test key', () => {
    expect(updatePublicKey(app, false)).toBe(UPDATE_PUBLIC_KEY)
    process.env.SUPEREGO_UPDATE_KEY = throwaway
    expect(updatePublicKey(app, false)).toBe(throwaway)
    // Not passed on to what the app starts.
    expect(process.env.SUPEREGO_UPDATE_KEY).toBeUndefined()
  })

  it('a release\'s build never takes another key', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    process.env.SUPEREGO_UPDATE_KEY = throwaway
    expect(updatePublicKey(app, true)).toBe(UPDATE_PUBLIC_KEY)
    expect(error).toHaveBeenCalledWith(expect.stringContaining('SUPEREGO_UPDATE_KEY is ignored by a release\'s build'))
    error.mockRestore()
  })
})
