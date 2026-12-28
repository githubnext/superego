// @vitest-environment happy-dom
// An open pane whose extension the machine runs at another major than this window: nothing of it is drawn, and the pane
// says both versions and which side to update, as the console does; it draws again once they match.
import { afterEach, beforeEach, expect, it, vi, type MockInstance } from 'vitest'
import { createElement } from 'react'
import { defineUiExtension } from '../src/renderer/extension-api.ts'
import { fakeMachine, mountUi, testThread, type TestWindow } from '../../sdk/src/testing.ts'

let ui: TestWindow | undefined
let warned: MockInstance<typeof console.warn>
beforeEach(() => { warned = vi.spyOn(console, 'warn').mockImplementation(() => {}) })
afterEach(async () => { await ui?.unmount(); ui = undefined; vi.restoreAllMocks() })

const drawn = vi.fn()
const shell = defineUiExtension({
  name: 'shell', title: 'Shell', version: '2.0.0',
  setup(superego) {
    superego.pane('shell', { title: 'A shell', component: () => { drawn(); return createElement('p', { className: 'theirs' }, 'the shell') } })
  },
})
const pane = () => document.querySelector('[data-column="p"]')
const says = () => pane()?.querySelector('.missing-pane')?.textContent
const told = () => warned.mock.calls.map(([line]) => String(line)).filter((line) => line.includes('Shell'))

async function shown(version: string, entry = {}) {
  drawn.mockClear()
  const machine = fakeMachine({
    threads: [testThread({ id: 't', panes: [{ id: 'p', kind: 'shell' }] })], extensions: [{ name: 'shell', version }], entry,
    methods: { 'thread.watch': () => new Promise(() => {}) },
  })
  ui = await mountUi({
    window: true, extensions: [shell], machines: [machine], select: { thread: 't' },
    desktop: { 'update.get': () => ({ runtime: 'packaged', phase: 'idle', version: '0.1' }) },
  })
  await ui.until(() => Boolean(pane()), 'the pane, in its place')
}

it('says to update the machine where it runs the older one, and draws the pane once it does', async () => {
  await shown('1.5.0', { label: 'workbox', remote: { host: 'workbox' } })
  expect(says()).toContain('workbox runs Shell 1.5.0, this window 2.0.0. Update Superego test on workbox to use this pane. This ends any shells running there.')
  expect(says()).not.toContain('Check for updates')
  expect(pane()?.querySelector('.panes__label')?.textContent).toBe('Shell')
  expect(drawn).not.toHaveBeenCalled()
  expect(told()).toEqual(['local runs Shell 1.5.0, this window 2.0.0: its UI isn’t drawn there. Update the machine.'])

  await ui!.setMachine('local', { extensions: [{ name: 'shell', version: '2.1.0' }] })
  await ui!.until(() => pane()?.querySelector('.theirs')?.textContent === 'the shell', 'the pane drawn')
  expect(says()).toBeUndefined()
  expect(told()).toHaveLength(1)
})

it('says to restart the daemon where it is this computer’s', async () => {
  await shown('1.5.0')
  expect(says()).toContain('this window 2.0.0. Restart Superego test’s daemon to use this pane. This ends any shells running there.')
})

it('says to update this window where it is the older one, and how', async () => {
  await shown('3.0.0', { label: 'workbox', remote: { host: 'workbox' } })
  await ui!.until(() => Boolean(says()?.includes('Check for updates')), 'the window’s own update')
  expect(says()).toContain('workbox runs Shell 3.0.0, this window 2.0.0. Update this window to use this pane.')
  expect(drawn).not.toHaveBeenCalled()
  expect(told()).toEqual(['local runs Shell 3.0.0, this window 2.0.0: its UI isn’t drawn there. Update this window.'])
})
