// The app's own settings, declared once for the desktop and a browser (shared/app-settings.ts).
import { expect, it, vi } from 'vitest'
import { MemorySettingsStore, SettingsRegistry } from '@superegotools/settings'
import { DIFF_WRAP, HIDE_DOCK, KEYMAP, MENU_BAR, registerAppSettings, RETIRED_SETTINGS, retiredAppSettings, TEXT_SIZE } from '../src/shared/app-settings.ts'

const keys = async (settings: SettingsRegistry) => (await settings.snapshot()).sections.flatMap((s) => s.settings.map((setting) => setting.key))

it('gives a browser the same Appearance and Keyboard as the desktop, and the desktop its Menu bar', async () => {
  const web = new SettingsRegistry()
  registerAppSettings(web)
  const desktop = new SettingsRegistry()
  registerAppSettings(desktop, { desktop: { app: { id: 'superego', name: 'Superego' }, platform: 'darwin' } })
  expect(await keys(web)).toContain(TEXT_SIZE)
  expect(await keys(web)).toContain(KEYMAP)
  expect(await keys(web)).toContain(DIFF_WRAP)
  expect(web.get(DIFF_WRAP)).toBe(false)
  expect(await keys(web)).not.toContain(MENU_BAR)
  expect(await keys(desktop)).toEqual([...await keys(web), MENU_BAR, HIDE_DOCK])
})

it('keeps the Dock icon until the menu bar has Superego', async () => {
  const desktop = new SettingsRegistry()
  registerAppSettings(desktop, { desktop: { app: { id: 'superego', name: 'Superego' }, platform: 'darwin' } })
  await desktop.set(MENU_BAR, false)
  await expect(desktop.set(HIDE_DOCK, true)).rejects.toThrow(/Needs “Show in menu bar”/)
})

it('has no tray to choose under WSLg: off, and it says why', async () => {
  const wslg = new SettingsRegistry()
  registerAppSettings(wslg, { desktop: { app: { id: 'superego', name: 'Superego' }, platform: 'linux', wslg: true } })
  expect(wslg.get(MENU_BAR)).toBe(false)
  await expect(wslg.set(MENU_BAR, true)).rejects.toThrow(/Windows doesn’t show the tray icons of Linux apps/)
  const linux = new SettingsRegistry()
  registerAppSettings(linux, { desktop: { app: { id: 'superego', name: 'Superego' }, platform: 'linux' } })
  await linux.set(MENU_BAR, true)
  expect(linux.get(MENU_BAR)).toBe(true)
})

it("takes the retired settings out once, the Projects sidebar's pins copied to the core's", async () => {
  expect(retiredAppSettings({ 'app.font.size': 'lg' })).toBeUndefined()
  expect(retiredAppSettings({ 'app.rail': ['ego'], 'app.sort': 'name', 'app.sort.group': true, 'app.font.size': 'lg' })).toEqual({ 'app.font.size': 'lg' })
  expect(retiredAppSettings({ 'projects-sidebar.pins': ['site'] })).toEqual({ 'projects.pins': ['site'] })
  expect(retiredAppSettings({ 'projects-sidebar.pins': ['site'], 'projects.pins': ['tuna'] })).toEqual({ 'projects.pins': ['tuna'] })
  expect(retiredAppSettings({ 'projects-sidebar.pins': ['site'], 'projects.pins': [] })).toEqual({ 'projects.pins': ['site'] })
  // As the app's settings are registered, from what's stored.
  const store = new MemorySettingsStore()
  await store.save({ 'app.rail': ['ego'], 'projects-sidebar.pins': ['site'], [TEXT_SIZE]: 'lg' })
  const settings = new SettingsRegistry(store)
  registerAppSettings(settings)
  await settings.close()
  expect(store.load()).toEqual({ [TEXT_SIZE]: 'lg', 'projects.pins': ['site'] })
  expect(settings.get(TEXT_SIZE)).toBe('lg')
})

it("says why the retired settings couldn't be taken out, for the windows to show", async () => {
  const error = vi.spyOn(console, 'error').mockImplementation(() => {})
  const store = new MemorySettingsStore({ 'app.rail': ['ego'] })
  store.save = () => Promise.reject(new Error('disk full'))
  const settings = new SettingsRegistry(store)
  registerAppSettings(settings)
  await vi.waitFor(() => expect(error).toHaveBeenCalled())
  const section = (await settings.snapshot()).sections.find((s) => s.id === RETIRED_SETTINGS)
  expect(section?.data).toEqual({ problem: 'disk full' })
  error.mockRestore()
})
