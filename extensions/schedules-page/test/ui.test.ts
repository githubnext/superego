// @vitest-environment happy-dom
// Exercise the companion without loading the shipped UI or any other destination.
import { afterEach, expect, it, vi } from 'vitest'
import { fakeMachine, mountUi, testThread, type TestWindow } from '@superegotools/sdk/testing'
import page from '../src/ui.tsx'

let ui: TestWindow | undefined
afterEach(async () => { await ui?.unmount(); ui = undefined; localStorage.clear(); vi.restoreAllMocks() })
const $ = (selector: string) => document.querySelector<HTMLElement>(selector)
const row = '.psb-destination[data-destination="schedules-page"]'
const count = () => $(`${row} .psb-count`)?.textContent
const body = () => $('.schedules-page')?.textContent ?? ''
const next = new Date(2026, 11, 18, 9).getTime()
const ci = { id: 's1', thread: 't', label: 'Check release CI', said: 'Every 30 minutes', next, when: { every: 1800000, anchor: next }, paused: false }
const digest = { ...ci, label: 'Weekly blog digest', said: 'Friday at 09:00', when: { cron: '0 9 * * 5', tz: 'UTC' } }

it('counts active schedules across machines, targets the owner for actions and opens its thread', async () => {
  const local = fakeMachine({ extensions: ['schedules-page', 'schedules'], values: { 'schedules.all': [ci] }, threads: [testThread({ id: 't', title: 'Release notes' })] })
  const remote = fakeMachine({
    id: 'workbox', extensions: ['schedules'], threads: [testThread({ id: 't', title: 'December post' })], values: { 'schedules.all': [{ ...ci, id: 'old', thread: 'old', held: next, label: 'Hidden' }, digest] },
    methods: {
      'schedules.pause': (): void => remote.setValue('schedules.all', [{ ...digest, paused: true }]),
      'schedules.resume': () => { throw new Error('Schedule expired') },
      'thread.watch': () => new Promise(() => {}),
    },
  })
  ui = await mountUi({ window: true, machines: [local, remote], extensions: [page] })
  await ui.until(() => count() === '2', 'active count')
  $(row)!.click()
  await ui.until(() => body().includes('December post'), 'remote schedule')
  expect(body()).toContain('Every 30 minutes · Next')
  expect(body()).not.toContain('Hidden')
  $('.schedules-page section:last-child .superego-button')!.click()
  await ui.until(() => count() === '1' && body().includes('Paused') && !$('.schedules-page section:last-child .superego-button:disabled'), 'live pause')
  expect(remote.calls).toContainEqual({ method: 'action.run', params: expect.objectContaining({ id: 'schedules.pause', params: { id: digest.id } }) })
  const log = vi.spyOn(console, 'error').mockImplementation(() => {})
  $('.schedules-page section:last-child .superego-button')!.click()
  await ui.until(() => body().includes('Schedule expired'), 'resume failure')
  expect(log).toHaveBeenCalledWith('schedules.resume failed:', expect.any(Error))
  log.mockRestore()
  $('.schedules-page section:last-child .schedules-page__meta button')!.click()
  await ui.until(() => !$('.schedules-page') && remote.calls.some((c) => c.method === 'thread.watch' && c.params.thread === digest.thread), 'remote thread')
})

it('offers one example only when all enabled machines are empty', async () => {
  const local = fakeMachine({ extensions: ['schedules-page', 'schedules'], values: { 'schedules.all': [] } })
  const remote = fakeMachine({ id: 'workbox', extensions: ['schedules'], values: { 'schedules.all': [] } })
  ui = await mountUi({ window: true, machines: [local, remote], extensions: [page] })
  $(row)!.click()
  await ui.until(() => body().includes('Try asking in a thread'), 'first schedule')
  expect(body().match(/Remind me tomorrow/g)).toHaveLength(1)
  remote.setValue('schedules.all', [ci])
  await ui.until(() => body().includes(ci.label), 'remote schedule')
  expect(body()).not.toContain('Try asking')
  expect(body()).toContain('No schedules on this machine.')
})

it('only watches enabled machines and distinguishes empty from unreadable', async () => {
  const local = fakeMachine({ extensions: ['schedules-page'] })
  const remote = fakeMachine({ id: 'workbox', extensions: ['schedules'], values: { 'schedules.all': [] } })
  ui = await mountUi({ window: true, machines: [local, remote], extensions: [page] })
  $(row)!.click()
  await ui.until(() => body().includes('No schedules yet.'), 'empty')
  expect(body()).toContain('Schedules is off')
  expect(local.calls.some((c) => c.method === 'value.watch' && c.params.key.startsWith('schedules.'))).toBe(false)
  remote.setValue('schedules.problem', 'Unreadable file')
  await ui.until(() => body().includes('Unreadable file'), 'problem')
  expect(body()).not.toContain('No schedules yet.')
})

it('excludes held and unapproved schedules from the active count even with the page closed', async () => {
  const machine = fakeMachine({ extensions: ['schedules-page', 'schedules'], values: { 'schedules.all': [ci] } })
  ui = await mountUi({ window: true, machines: [machine], extensions: [page] })
  await ui.until(() => count() === '1', 'active schedule')
  machine.setValue('schedules.all', [{ ...ci, held: next }, { ...digest, id: 's2', command: { asks: true } }])
  await ui.until(() => count() === '0', 'inactive schedules')
  $(row)!.click()
  await ui.until(() => body().includes('Waiting for your OK'), 'inactive status')
  expect(body()).not.toContain(ci.label)
  machine.setValue('schedules.all', [{ ...ci, held: next }])
  await ui.until(() => body().includes('No schedules yet.'), 'held only')
  expect(body()).not.toContain(ci.label)
  expect($('.schedules-page .superego-button')).toBeNull()
})

it.each([
  ['schedules.all', 'initial load'], ['schedules.problem', 'initial load'],
  ['schedules.all', 'reconnect'], ['schedules.problem', 'reconnect'],
])('hides controls when %s fails on %s and restores them on retry', async (key, phase) => {
  const local = fakeMachine({ extensions: ['schedules-page', 'schedules'], values: { 'schedules.all': [ci] }, threads: [testThread({ id: 't', title: 'Release notes' })] })
  const remote = fakeMachine({ id: 'workbox', extensions: ['schedules'], values: { 'schedules.all': [digest] } })
  const failure = new Error('Request timed out')
  const log = vi.spyOn(console, 'error').mockImplementation(() => {})
  const call = remote.call
  let failing = phase === 'initial load'
  remote.call = async (method, params) => {
    if (failing && method === 'value.watch' && (params as { key: string }).key === key) throw failure
    return call(method, params)
  }
  ui = await mountUi({ window: true, machines: [local, remote], extensions: [page] })
  $(row)!.click()
  if (!failing) {
    await ui.until(() => body().includes(digest.label), 'remote schedule')
    await ui.setMachine(remote.id, { state: 'disconnected' })
    await ui.until(() => !body().includes(digest.label), 'offline')
    failing = true
    await ui.setMachine(remote.id, { state: 'connected' })
  }
  await ui.until(() => !!$('.schedules-page section:last-child [role=alert]')?.textContent?.includes(failure.message), 'subscription failure')
  expect(log).toHaveBeenCalledWith(expect.stringMatching(/^workbox: .* failed$/), failure)
  expect(body()).not.toContain(digest.label)
  expect($('.schedules-page section:last-child button')).toBeNull()
  expect(body()).toContain(ci.label)
  if (key === 'schedules.all') expect(count()).toBe('1')
  failing = false
  await ui.until(() => body().includes(digest.label) && count() === '2', 'automatic recovery')
  expect($('.schedules-page [role=alert]')).toBeNull()
  expect($('.schedules-page section:last-child .superego-button')?.textContent).toBe('Pause')
})

it.each(['schedules.all', 'schedules.problem'])('waits for a fresh %s before offering actions on fast reconnect', async key => {
  const local = fakeMachine({ extensions: ['schedules-page', 'schedules'], values: { 'schedules.all': [ci] } })
  const remote = fakeMachine({ id: 'workbox', extensions: ['schedules'], values: { 'schedules.all': [digest] } })
  let reconnecting = false
  let release: (() => void) | undefined
  const call = remote.call
  remote.call = async (method, params) => {
    if (reconnecting && method === 'value.watch' && (params as { key: string }).key === key) {
      await new Promise<void>(resolve => { release = resolve })
    }
    return call(method, params)
  }
  ui = await mountUi({ window: true, machines: [local, remote], extensions: [page] })
  $(row)!.click()
  await ui.until(() => body().includes(digest.label) && count() === '2', 'both schedules')
  await ui.setMachine(remote.id, { state: 'disconnected' })
  reconnecting = true
  await ui.setMachine(remote.id, { state: 'connected' })
  await ui.until(() => !!release, 'replacement watch')
  expect($('.schedules-page section:last-child .superego-button')).toBeNull()
  expect(body()).toContain('Loading…')
  expect(body()).toContain(ci.label)
  if (key === 'schedules.all') expect(count()).toBe('1')
  release!()
  await ui.until(() => body().includes(digest.label) && count() === '2', 'fresh schedules')
  expect($('.schedules-page section:last-child .superego-button')?.textContent).toBe('Pause')
})
