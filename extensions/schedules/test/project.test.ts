// @vitest-environment happy-dom
// The real slot, with neither the project page nor the Schedules destination loaded.
import { afterEach, expect, it } from 'vitest'
import { defineUiExtension, useSelection } from '@superegotools/app/ui'
import { fakeMachine, mountUi, testThread, type TestWindow } from '@superegotools/sdk/testing'
import schedules from '../src/ui.tsx'

let ui: TestWindow | undefined
afterEach(async () => { await ui?.unmount(); ui = undefined; localStorage.clear() })
const project = { id: 'site', name: 'Site', paths: ['/site'], conversations: {}, settings: {}, createdAt: 1, updatedAt: 1 }
const thread = testThread({ id: 't', project: { id: 'site', name: 'Site', root: '/site' } })
const next = new Date(2026, 11, 18, 9).getTime()
const ci = { id: 's1', thread: 't', label: 'Check release CI', next, when: { at: next }, paused: false }
const digest = { ...ci, label: 'Weekly digest', next: next + 3600000 }
const slot = { slot: 'project.section', props: { project } } as const

it('joins on machine and thread, orders across machines and acts on the owner even with identical IDs', async () => {
  let selected
  const probe = defineUiExtension({ name: 'probe', version: '1.0.0', api: '^5.83', setup(api) {
    api.slot('project.section', function Probe() { selected = useSelection().selection; return null })
  } })
  const local = fakeMachine({ label: 'Mac', colour: 1, extensions: ['schedules', 'probe'], threads: [thread, { ...thread, id: 'other' }], values: {
    'schedules.all': [digest, { ...ci, id: 's2', label: 'Review open issues', paused: true }],
  } })
  const remote = fakeMachine({ id: 'box', label: 'Workbox', colour: 2, extensions: ['schedules'], threads: [thread, testThread({ id: 'other' }), { ...thread, id: 'old', archived: true }], values: {
    'schedules.all': [ci, { ...ci, id: 's2', thread: 'other' }, { ...ci, id: 's3', held: next }, { ...ci, id: 's4', ended: { why: 'done' } }, { ...ci, id: 's5', thread: 'old' }],
  }, methods: {
    'schedules.pause': (): void => remote.setValue('schedules.all', [{ ...ci, paused: true }]),
    'schedules.resume': (): void => remote.setValue('schedules.all', [ci]),
  } })
  ui = await mountUi({ machines: [local, remote], extensions: [schedules, probe] })
  const view = await ui.render(slot)
  const labels = () => [...view.container.querySelectorAll('.project-row__title')].map((r) => r.textContent)
  await ui.until(() => labels().length === 3, 'project schedules')
  expect(labels()).toEqual([ci.label, digest.label, 'Review open issues'])
  expect(view.find('.project-row')?.textContent).toContain('Workbox')
  expect(view.container.textContent).toContain('Paused')
  await view.click('Pause')
  await ui.until(() => labels()[0] === digest.label, 'paused below active')
  await view.click('[data-machine=box] .project-section__action')
  await ui.until(() => labels()[0] === ci.label, 'resumed')
  for (const id of ['schedules.pause', 'schedules.resume']) expect(remote.calls).toContainEqual({ method: 'action.run', params: expect.objectContaining({ id, params: { id: ci.id } }) })
  await view.click('.project-row__button')
  expect(selected).toEqual({ machine: 'box', thread: 't' })
})

it('limits long lists, hides empty sections and withdraws controls on failure or disconnect', async () => {
  const off = fakeMachine({ id: 'off', extensions: [], threads: [thread] })
  const machine = fakeMachine({ extensions: ['schedules'], threads: [thread], values: { 'schedules.all': Array.from({ length: 6 }, (_, i) => ({ ...ci, id: String(i) })) } })
  ui = await mountUi({ machines: [machine, off], extensions: [schedules] })
  const view = await ui.render(slot)
  const count = () => view.container.querySelectorAll('.project-row').length
  await ui.until(() => count() === 5, 'compact')
  await view.click('Show all')
  expect(count()).toBe(6)
  machine.setValue('schedules.problem', 'Unreadable file')
  await ui.until(() => !!view.find('[role=alert]'), 'problem')
  expect(view.find('button')).toBeNull()
  machine.setValue('schedules.all', [])
  machine.setValue('schedules.problem', null)
  await ui.until(() => !view.find('section'), 'empty')
  machine.setValue('schedules.all', [ci])
  await ui.until(() => count() === 1, 'live')
  await ui.setMachine(machine.id, { state: 'disconnected' })
  expect(view.find('section')).toBeNull()
  expect(off.calls.some((c) => c.method === 'value.watch' && c.params.key.startsWith('schedules.'))).toBe(false)
})

it('waits for both fresh watches before restoring project actions', async () => {
  const machine = fakeMachine({ extensions: ['schedules'], threads: [thread], values: { 'schedules.all': [ci] } })
  const call = machine.call
  let reconnecting = false
  let release: (() => void) | undefined
  machine.call = async (method, params) => {
    if (reconnecting && method === 'value.watch' && (params as { key: string }).key === 'schedules.problem') {
      await new Promise<void>((resolve) => { release = resolve })
    }
    return call(method, params)
  }
  ui = await mountUi({ machines: [machine], extensions: [schedules] })
  const view = await ui.render(slot)
  await ui.until(() => !!view.find('button'), 'initial controls')
  await ui.setMachine(machine.id, { state: 'disconnected' })
  reconnecting = true
  await ui.setMachine(machine.id, { state: 'connected' })
  await ui.until(() => !!release, 'watch restarting')
  expect(view.find('button')).toBeNull()
  release!()
  await ui.until(() => !!view.find('button'), 'fresh controls')
})
