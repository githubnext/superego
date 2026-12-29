// @vitest-environment happy-dom
import { createElement as h } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { fakeMachine, mountUi, testThread, type TestWindow } from '../../sdk/src/testing.ts'
import { defineUiExtension } from '../src/renderer/extension-api.ts'
import { ThreadRefCard } from '../src/renderer/thread-ref.tsx'

const thread = testThread({ id: '1' })
let ui: TestWindow
afterEach(async () => { await ui?.unmount(); vi.restoreAllMocks() })

it('shares archive failures and retries on reopening, not on error updates', async () => {
  const machine = fakeMachine({ id: 'archive', threads: [thread] })
  const cards = defineUiExtension({ name: 'cards', title: 'Cards', setup(api) {
    api.slot('overlay', () => h(ThreadRefCard, { machine: machine.id, id: 'old' }))
    api.slot('overlay', () => h(ThreadRefCard, { machine: machine.id, id: 'gone' }))
  } })
  const log = vi.spyOn(console, 'error').mockImplementation(() => {})
  const failure = new Error('Disconnected')
  const list = vi.fn().mockRejectedValueOnce(failure).mockResolvedValue([testThread({ id: 'old', title: 'Earlier' })])
  const call = machine.call
  vi.spyOn(machine, 'call').mockImplementation((method, params) => method === 'thread.list' ? list() : call(method, params))
  ui = await mountUi({ extensions: [cards], machines: [machine] })
  const first = await ui.render({ slot: 'overlay' })
  expect(first.text()).toContain('Disconnected')
  expect(log).toHaveBeenCalledWith('Archived threads:', machine.id, failure)
  expect(list).toHaveBeenCalledTimes(1)
  const next = await ui.render({ slot: 'overlay' })
  await ui.until(() => next.text().includes('Earlier'), 'retried')
  expect(next.text()).toContain('Thread gone not found')
  expect(first.text()).toContain('Earlier')
  expect(list).toHaveBeenCalledTimes(2)
})
