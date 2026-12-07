// Which updater a released app updates itself with, by platform: Squirrel.Mac's, the AppImage's, or none.
import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ app: {}, autoUpdater: {}, dialog: {}, net: {} }))
const { updaterFor } = await import('../src/main/app-updates.ts')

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
