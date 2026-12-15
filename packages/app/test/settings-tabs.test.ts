// Settings' pages (renderer/settings/tabs.ts): the app's sections each on the page they name (App & CLI when they name
// none, or one the app hasn't), a machine's on its four pages by their ids (an extension's on Extensions & MCP), the
// page kept from last time (Appearance for one that's gone or from before the pages), and the search
// (renderer/settings/search.ts).
import { expect, it } from 'vitest'
import type { SectionInfo } from '@superegotools/protocol'
import { SettingsRegistry } from '@superegotools/settings'
import { registerAppSettings } from '../src/shared/app-settings.ts'
import { searchSection, searchWords } from '../src/renderer/settings/search.ts'
import { ALL, appTab, appTarget, FIRST, MACHINES, machineTarget, openTarget, readTarget, sectionPage, sectionTab } from '../src/renderer/settings/tabs.ts'

it('puts the app’s sections on their pages: Appearance, Workspace, Notifications and Shortcuts, the rest on App & CLI', async () => {
  const settings = new SettingsRegistry()
  registerAppSettings(settings, { desktop: { app: { id: 'superego', name: 'Superego' }, platform: 'darwin' } })
  settings.register({ id: 'orders', title: 'Orders', settings: [] })
  const tabs = Object.fromEntries((await settings.snapshot()).sections.map((s) => [s.id, sectionTab(s)]))
  expect(tabs).toEqual({
    appearance: 'appearance', workspace: 'workspace', hotkeys: 'hotkeys', notifications: 'notifications', 'menu-bar': 'notifications',
    retired: 'general', orders: 'general',
  })
  expect(sectionTab({ tab: 'nowhere' as never })).toBe('general')
  // The theme and the fonts on Appearance; the panes and wrapping on Workspace.
  const keys = (id: string) => (async () => (await settings.snapshot()).sections.find((s) => s.id === id)!.settings.map((s) => s.key))()
  expect(await keys('appearance')).toEqual(['app.theme', 'app.theme.contrast', 'app.font.interface', 'app.font.size', 'app.font.mono', 'app.thread.detail'])
  expect(await keys('workspace')).toEqual(['app.panes.layout', 'app.panes.keepThread', 'app.panes.mat', 'app.diffs.wrap', 'app.code.wrap', 'app.code.wrapText', 'app.files.autoSave', 'app.layout'])
})

it('puts a machine’s sections on its four pages, any it doesn’t know on Extensions & MCP', () => {
  const pages = Object.fromEntries(['model', 'model.favourites', 'providers', 'profiles', 'lead', 'claude-agent', 'antigravity-agent', 'outside', 'extensions', 'mcp-servers', 'github', 'schedules', 'canvas', 'web', 'clients', 'machine', 'storage', 'someones-extension']
    .map((id) => [id, sectionPage({ id })]))
  expect(pages).toEqual({
    model: 'models', 'model.favourites': 'models', canvas: 'models', providers: 'models',
    profiles: 'agents', lead: 'agents', 'claude-agent': 'agents', 'antigravity-agent': 'agents', outside: 'agents',
    extensions: 'extensions', 'mcp-servers': 'extensions', github: 'extensions', schedules: 'extensions', 'someones-extension': 'extensions',
    web: 'remote', clients: 'remote', machine: 'remote', storage: 'remote',
  })
})

it('opens on the page kept, a machine alone on its first, or Appearance for one gone or from before the pages', () => {
  const machines = [{ id: 'local' }, { id: '6f1c-uuid' }]
  for (const kept of [appTarget('appearance'), appTarget('workspace'), appTarget('hotkeys'), appTarget('general'), MACHINES, machineTarget('local', 'agents'), machineTarget(ALL, 'remote')]) {
    expect(openTarget(kept, machines)).toBe(kept)
  }
  // A machine's id alone (kept from before, or a link to its Providers): its Models & Providers.
  expect(openTarget('local', machines)).toBe('local#models')
  expect(openTarget('6f1c-uuid', machines)).toBe('6f1c-uuid#models')
  expect(openTarget(ALL, machines)).toBe('$all#models')
  // The old General is App & CLI now, where what named no page still goes.
  expect(appTab(openTarget('$general', machines))).toBe('general')
  for (const gone of ['app', 'gone', 'gone#models', 'local#nowhere', '$nowhere', '$nowhere#models', '', 'local#models#x']) expect(openTarget(gone, machines)).toBe(FIRST)
  expect(FIRST).toBe(appTarget('appearance'))
  expect(readTarget('local#remote')).toEqual({ machine: 'local', page: 'remote' })
  expect(readTarget(MACHINES)).toEqual({ machines: true })
  expect(appTab('local')).toBeUndefined()
})

it('finds a section by its title or page whole, else only the settings found, the same each time', () => {
  const section: SectionInfo = {
    id: 'model', title: 'Model', order: 10, ui: 'models',
    settings: [
      { key: 'agent.model', title: 'Default model', type: 'choice', options: [], default: null },
      { key: 'agent.thinking', title: 'Thinking', description: 'How hard it thinks', type: 'boolean', default: false },
      { key: 'agent.secret', title: 'Thinking budget', type: 'boolean', default: false, hidden: true },
      { key: 'agent.list', title: 'Thinking models', type: 'models', default: [] },
    ],
  }
  expect(searchWords('  Hard  THINKS ')).toEqual(['hard', 'thinks'])
  expect(searchSection(section, searchWords('model'), 'Models & Providers')).toBe(section)
  expect(searchSection(section, searchWords('providers'), 'Models & Providers')).toBe(section)
  // Only the setting found, without the section's own component; a hidden one or one with no row of its own isn't.
  const found = searchSection(section, searchWords('hard think'), 'Models & Providers')!
  expect(found.settings.map((s) => s.key)).toEqual(['agent.thinking'])
  expect(found.ui).toBeUndefined()
  expect(searchSection(section, searchWords('hard think'), 'Models & Providers')).toBe(found)
  expect(searchSection(section, searchWords('agent.thinking'), 'Models & Providers')!.settings).toHaveLength(1)
  expect(searchSection(section, searchWords('zebra'), 'Models & Providers')).toBeUndefined()
})
