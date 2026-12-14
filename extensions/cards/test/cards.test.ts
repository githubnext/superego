// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import { FEATURES } from '@superegotools/protocol'
import { defineUiExtension, type Card } from '@superegotools/app/ui'
import { fakeMachine, mountUi, testThread, type TestWindow } from '@superegotools/sdk/testing'
import cards from '../src/ui.tsx'

const $ = (selector: string) => document.querySelector<HTMLElement>(selector)
const button = (label: string) => [...document.querySelectorAll('button')].find(b => b.textContent === label || b.getAttribute('aria-label') === label)
const count = () => $('.psb-destination[data-destination="cards"] .psb-count')?.textContent
const title = () => $('.cards-focus h2')?.textContent
let ui: TestWindow
const picks: number[] = []
afterEach(async () => { await ui.unmount(); localStorage.clear(); picks.length = 0 })
const now = Date.now()
const question: Card = {
  key: 'q', version: '1', at: now - 120000, kind: 'Question', waits: true, tone: 'ask',
  title: 'Publish Superego 0.18.0 from b6003036?',
  face: [{ type: 'markdown', text: 'Extension API 5.83 replaces asks with cards. The SDK is now on npm.' },
    { type: 'kv', items: [{ label: 'Release notes', value: 'b6003036' }, { label: 'SDK', value: '@superegotools/sdk' }] }],
  options: [{ label: 'Publish 0.18.0' }, { label: 'Hold for now' }], pick: async i => { picks.push(i) },
}
const sample = defineUiExtension({
  name: 'sample', setup(api) {
    api.cards(({ machine }) => machine.id === 'local' ? [question] : [
      { key: 'p', version: '1', at: now, kind: 'Proof', title: 'Sidebar layout', face: [] },
      { ...question, at: now - 300000, title: 'Which demo should lead the homepage?', reply: { placeholder: 'Reply', send: async () => {} } },
    ])
  },
})
const remote = () => fakeMachine({ id: 'remote', features: [...FEATURES], threads: [testThread({ id: 'a', title: '', profile: null })] })
async function setup(methods = {}) {
  const local = fakeMachine({ features: [...FEATURES], extensions: ['cards'], threads: [testThread({ id: 'a', title: 'Release 0.18.0', project: { id: 'app', name: 'Superego', root: '/app' }, profile: null })],
    values: { projects: [{ id: 'app', name: 'Superego', settings: {}, conversations: {}, createdAt: 1, updatedAt: 5, paths: ['/app'] }] },
    methods: { ...methods, 'thread.watch': () => new Promise(() => {}) } })
  ui = await mountUi({ window: true, machines: [local, remote()], extensions: [cards, sample] })
  await ui.until(() => count() === '3', 'all open')
  $('.psb-destination[data-destination="cards"]')!.click()
  await ui.until(() => title() === question.title, 'waiting first')
  return local
}

it('steps across machines, protecting inputs and waiting cards, and opens the source thread', async () => {
  const local = await setup()
  expect($('.cards-face')?.textContent).toContain('The SDK')
  expect(button('Dismiss')).toBeUndefined()
  expect(button('Done')).toBeUndefined()
  button('Next')!.click()
  await ui.until(() => !!$('.cards-reply input'), 'second question')
  await ui.type('.cards-reply input', 'Unsent')
  const right = () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight' }))
  right()
  await ui.settle()
  expect(title()).toContain('Which demo')
  $('.cards-reply input')!.blur()
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', metaKey: true }))
  await ui.settle()
  expect(title()).toContain('Which demo')
  right()
  await ui.until(() => title() === 'Sidebar layout', 'newer non-waiting proof')
  button('Previous')!.click()
  await ui.until(() => !!title()?.includes('Which demo'), 'reply again')
  expect(document.querySelector<HTMLInputElement>('.cards-reply input')?.value).toBe('Unsent')
  button('Next')!.click()
  await ui.until(() => title() === 'Sidebar layout', 'proof again')
  expect($('.cards-source')?.textContent).toContain('work')
  button('Next')!.click()
  await ui.until(() => title() === question.title, 'wrap')
  $('.cards-source')!.click()
  await ui.until(() => !$('.cards-page'), 'thread')
  expect(local.deck('app').history).toEqual([])
})

it('saves for later, restores, then shows the submitted answer read-only', async () => {
  const local = await setup()
  $('.cards-actions .superego-button--ghost')!.click()
  await ui.until(() => count() === '2', 'live count')
  button('Later1')!.click()
  await ui.until(() => !!button('Restore'), 'saved')
  button('Restore')!.click()
  await ui.until(() => count() === '3' && !!$('.cards-empty'), 'restored')
  button('Open3')!.click()
  await ui.until(() => title() === question.title, 'open again')
  button('Hold for now')!.click()
  await ui.until(() => count() === '2', 'answered')
  expect(picks).toEqual([1])
  expect(local.deck('app').history[0]?.answer?.label).toBe('Hold for now')
  button('History')!.click()
  await ui.until(() => !!$('.cards-outcome'), 'history')
  expect($('.cards-outcome')?.textContent).toBe('Answered: Hold for now')
  expect($('.cards-actions')).toBeNull()
  expect(button('Restore')).toBeUndefined()
})

it('surfaces a history failure and retries without leaving the page', async () => {
  let failed = false
  await setup({ 'deck.history': () => {
    if (failed) return []
    failed = true
    throw new Error('Unavailable')
  } })
  const log = vi.spyOn(console, 'error').mockImplementation(() => {})
  try {
    button('History')!.click()
    await ui.until(() => !!button('Retry'), 'history error')
    expect($('.cards-error')?.textContent).toContain('Unavailable')
    expect(log).toHaveBeenCalled()
    button('Retry')!.click()
    await ui.until(() => $('.cards-empty')?.textContent === 'No finished cards yet.', 'empty history')
    expect($('.cards-error')).toBeNull()
  } finally { log.mockRestore() }
})

it('runs the producer’s ending action and keeps failed actions available to retry', async () => {
  let attempts = 0
  const review = defineUiExtension({ name: 'review', setup(api) {
    api.cards(() => [{ key: 'review', version: '1', at: now, title: 'Review changes', kind: 'Proof', face: [],
      actions: [{ id: 'accept', label: 'Accept', ends: true, run: async () => {
        if (!attempts++) throw new Error('Try again')
      } }],
    }])
  } })
  const machine = fakeMachine({ extensions: ['cards'], threads: [testThread({ id: 'a', profile: null })] })
  ui = await mountUi({ window: true, machines: [machine], extensions: [cards, review] })
  await ui.until(() => count() === '1', 'review')
  $('.psb-destination[data-destination="cards"]')!.click()
  await ui.until(() => !!button('Accept'), 'action')
  expect(button('Done')).toBeUndefined()
  const log = vi.spyOn(console, 'error').mockImplementation(() => {})
  try {
    button('Accept')!.click()
    await ui.until(() => !!$('.cards-error'), 'error')
    expect($('.cards-error')?.textContent).toContain('Try again')
    expect(log).toHaveBeenCalled()
    button('Accept')!.click()
    await ui.until(() => !!$('.cards-empty'), 'accepted')
    expect(machine.deck('thread-a').history[0]?.how).toBe('done')
  } finally { log.mockRestore() }
})

it('a stale Restore only forgets Later at the displayed version, never an answer', async () => {
  const local = await setup()
  button('Later')!.click()
  await ui.until(() => !!button('Later1'), 'saved')
  button('Later1')!.click()
  await ui.until(() => !!button('Restore'), 'later card')
  const key = 'a/sample/q'
  // The other window's answer reaches the daemon just ahead of Restore.
  vi.spyOn(local, 'setValue').mockImplementationOnce(() => {})
  await local.call('deck.end', { project: 'app', how: 'answered', card: {
    key, version: '1', thread: 'a', extension: 'sample', title: question.title, kind: 'Question', at: now, face: [],
  } })
  button('Restore')!.click()
  await ui.settle()
  expect(local.calls).toContainEqual({ method: 'deck.forget', params: { project: 'app', key, version: '1' } })
  expect(local.deck('app').ended[key]?.how).toBe('answered')
  expect(count()).toBe('2')
})

it('keeps replies and forms per machine while stepping, dropping changed and finished versions', async () => {
  const drafts = defineUiExtension({ name: 'drafts', setup(api) {
    api.cards(({ machine, thread }) => [{ key: 'q', version: thread.title, at: machine.id === 'local' ? now : now - 1,
      title: `${machine.id} ${thread.title}`, kind: 'Question', waits: true,
      face: [{ type: 'text', id: 'name' }], form: { send: async () => {} }, reply: { placeholder: 'Reply', send: async () => {} },
    }])
  } })
  const thread = (title: string) => testThread({ id: 'a', title, profile: null })
  const local = fakeMachine({ extensions: ['cards'], threads: [thread('one')] })
  const other = fakeMachine({ id: 'other', threads: [thread('one')] })
  ui = await mountUi({ window: true, machines: [local, other], extensions: [cards, drafts] })
  await ui.until(() => count() === '2', 'both questions')
  $('.psb-destination[data-destination="cards"]')!.click()
  await ui.until(() => title() === 'local one', 'local')
  expect(document.querySelectorAll('.cards-focus')).toHaveLength(1)
  const fields = ['.cards-reply input', '.cards-face input']
  const values = () => fields.map(selector => document.querySelector<HTMLInputElement>(selector)?.value)
  await ui.type(fields[1]!, 'name')
  button('Next')!.click()
  await ui.until(() => title() === 'other one', 'other')
  expect(values()).toEqual(['', ''])
  button('Previous')!.click()
  await ui.until(() => title() === 'local one', 'back')
  expect(values()).toEqual(['', 'name'])
  local.setThreads([thread('two')])
  await ui.until(() => title() === 'local two', 'new version')
  expect(values()).toEqual(['', ''])
  await ui.type(fields[1]!, 'second')
  button('Submit')!.click()
  await ui.until(() => count() === '1', 'finished')
  await local.call('deck.reopen', { project: 'thread-a', key: 'a/drafts/q' })
  await ui.until(() => !!button('Previous'), 'reopened')
  button('Previous')!.click()
  await ui.until(() => title() === 'local two', 'returned')
  expect(values()).toEqual(['', ''])
})

it('keeps the history cursor and snapshot when projectless threads reorder', async () => {
  const history = vi.fn(({ project }) => [{ key: project, version: '1', title: project, kind: 'Proof', at: now, face: [], how: 'done', endedAt: project === 'thread-a' ? 2 : 1 }])
  const threads = ['a', 'b'].map(id => testThread({ id, profile: null }))
  const local = fakeMachine({ extensions: ['cards'], threads, methods: { 'deck.history': history } })
  ui = await mountUi({ window: true, machines: [local], extensions: [cards] })
  await ui.until(() => !!$('.psb-destination[data-destination="cards"]'), 'destination')
  $('.psb-destination[data-destination="cards"]')!.click()
  await ui.until(() => !!button('History'), 'tabs')
  button('History')!.click()
  await ui.until(() => title() === 'thread-a', 'first')
  button('Next')!.click()
  await ui.until(() => title() === 'thread-b', 'second')
  local.setThreads([...threads].reverse())
  await ui.settle()
  expect(history).toHaveBeenCalledTimes(2)
  expect(title()).toBe('thread-b')
})
