// @vitest-environment happy-dom
import { afterEach, expect, it } from 'vitest'
import { EXTENSION_API } from '@superegotools/protocol'
import { fakeMachine, mountUi, testThread, type TestWindow } from '../../sdk/src/testing.ts'

let ui: TestWindow
const profile = { name: 'lead', dir: '/lead', scope: 'user' as const }
const thread = testThread({ id: 't', profile, panes: [{ id: 'p', kind: 'board' }] })
const issue = () => document.querySelector('.pane-issue')?.textContent

afterEach(async () => { await ui?.unmount() })

it.each([
  ['packaged', 'idle', 'Check for updates'],
  ['packaged', 'ready', 'Restart to update'],
  ['web', 'off', 'Reload'],
  ['dev', 'off', 'Rebuild and restart'],
  ['checkout', 'off', 'pnpm build'],
])('offers recovery for an incompatible window (%s, %s)', async (runtime, phase, action) => {
  const machine = fakeMachine({ threads: [thread], methods: {
    'thread.watch': () => new Promise(() => {}),
    'profile.ui': () => ({ hash: 'v1', entries: [] }),
  } })
  ui = await mountUi({
    window: true, machines: [machine], select: { thread: 't' },
    desktop: { 'update.get': () => ({ runtime, phase, version: '0.1' }) },
  })
  if (runtime === 'web') window.superego.web = true
  const install = (api: string) => ui.registry.installProfile('local', profile, [{ name: 'lead', api, setup() {} }])
  install(`^${Number(EXTENSION_API.split('.')[0]) + 1}`)
  await ui.until(() => !!issue()?.includes(action), 'this window needs an update')
  expect(issue()).toContain(EXTENSION_API)
  expect(issue()).not.toContain('Retry')
  install('^1')
  await ui.until(() => !!issue()?.includes('update the extension'), 'the extension is behind instead')
  expect(issue()).not.toContain(action)
  install(EXTENSION_API)
  await ui.until(() => !issue(), 'the setup failure cleared')
})
