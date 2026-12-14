// @vitest-environment happy-dom
import { afterEach, expect, it } from 'vitest'
import { fakeMachine, mountUi, testThread, type TestWindow } from '../../sdk/src/testing.ts'
import { defineUiExtension } from '../src/renderer/extension-api.ts'
import { useThreads } from '../src/renderer/state.tsx'

const $ = (selector: string) => document.querySelector<HTMLElement>(selector)
const sample = defineUiExtension({
  name: 'sample', experimental: 'off',
  setup(api) {
    api.destination({ id: 'review', label: 'Review', icon: '▤', count: () => useThreads('local')?.length, component: () => 'Test destination' })
    api.destination({ id: 'timers', label: 'Timers', icon: '◷', component: () => 'Test timers' })
  },
})
let ui: TestWindow | undefined
afterEach(async () => { await ui?.unmount(); ui = undefined; localStorage.clear() })

it('keeps the return thread across destinations, yields to Settings and selection, and drops disabled pages', async () => {
  const threads = [testThread({ id: 'a', title: 'Alpha' }), testThread({ id: 'b', title: 'Beta' })]
  const machine = fakeMachine({ extensions: ['sample'], threads, methods: { 'thread.watch': () => new Promise(() => {}) } })
  ui = await mountUi({ window: true, machines: [machine], extensions: [sample], select: { thread: 'a' } })
  const row = '.psb-destination[data-destination="review"]'
  const page = '.app__main [data-destination]'
  expect($(`${row} .psb-count`)?.textContent).toBe('2')
  machine.setThreads([...threads, testThread({ id: 'c' })])
  await ui.until(() => $(`${row} .psb-count`)?.textContent === '3', 'live count')
  $(row)!.click()
  await ui.until(() => $(page)?.textContent === 'Test destination', 'Review')
  expect($(`${row}.is-selected`)).toBeTruthy()
  $('.app__settings')!.click()
  await ui.until(() => !$(page) && !$(row + '.is-selected'), 'Settings')
  await ui.dispatch('app.back')
  expect($(page)?.textContent).toBe('Test destination')
  $('.psb-destination[data-destination="timers"]')!.click()
  await ui.until(() => $(page)?.textContent === 'Test timers', 'Timers')
  expect($('.destination-back')?.textContent).toContain('Alpha')
  $('.destination-back')!.click()
  await ui.until(() => $('.thread__title')?.textContent === 'Alpha', 'return to Alpha')
  $(row)!.click()
  await ui.settle()
  await ui.select({ thread: 'b' })
  expect($(page)).toBeNull()
  await ui.dispatch('app.back')
  expect($(page)?.textContent).toBe('Test destination')
  await ui.setMachine('local', { state: 'disconnected' })
  expect($(row)).toBeNull()
  expect($(page)).toBeNull()
  await ui.setMachine('local', { state: 'connected' })
  expect($(row)).toBeTruthy()
  expect($(page)).toBeNull()
})
