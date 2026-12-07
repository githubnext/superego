import { expect, it, vi } from 'vitest'
import { trayShows } from '../src/main/tray-host.ts'

it("shows on macOS and Windows, never asking", async () => {
  const ask = vi.fn()
  expect(await trayShows('darwin', ask)).toBe(true)
  expect(await trayShows('win32', ask)).toBe(true)
  expect(ask).not.toHaveBeenCalled()
})

it('shows on Linux only where something hosts StatusNotifierItems', async () => {
  expect(await trayShows('linux', async () => '(true,)\n')).toBe(true)
  expect(await trayShows('linux', async () => '(false,)\n')).toBe(false)
})

it('asks with dbus-send without gdbus, and takes no answer as no tray, said', async () => {
  const ask = vi.fn(async (command: string) => {
    if (command === 'gdbus') throw new Error('spawn gdbus ENOENT')
    return 'method return time=1 sender=org.freedesktop.DBus\n   boolean true\n'
  })
  expect(await trayShows('linux', ask)).toBe(true)
  const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
  expect(await trayShows('linux', async () => { throw new Error('no bus') })).toBe(false)
  expect(logged).toHaveBeenCalledWith(expect.stringMatching(/gdbus: no bus; dbus-send: no bus/))
  logged.mockRestore()
})
