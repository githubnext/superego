// @vitest-environment happy-dom
// A conversation not started yet in the window: its screen as its opener heads it (and "on <machine>" where that isn't
// this computer), and under its composer how it might open, asked once of its machine with its project's other
// conversations like it, a click sending one; nothing while that's asked or if it fails, and the draft never waits on it.
import { afterEach, expect, it, vi } from 'vitest'
import { fakeMachine, mountUi, testThread, type TestWindow } from '@superego/sdk/testing'
import { FEATURES, type Project, type ProfileRef } from '@superego/protocol'
import suggestions from '../src/ui.tsx'
import { OPENING } from '../src/shared.ts'

const $ = (selector: string) => document.querySelector<HTMLElement>(selector)
const chips = () => [...document.querySelectorAll<HTMLElement>('.thread-draft .suggestions__item')].map((el) => el.textContent)

let ui: TestWindow | undefined
afterEach(async () => { await ui?.unmount(); ui = undefined; localStorage.clear(); vi.restoreAllMocks() })

const lead: ProfileRef = { name: 'lead', scope: 'user', dir: '/profiles/lead' }
const tuna = (path: string): Project => ({ id: 'tuna', name: 'Tuna', paths: [path], settings: {}, createdAt: 0, updatedAt: 0 })
const machines = (opening: (params: unknown) => unknown) => {
  const started = testThread({ id: 'new-lead', title: 'Tuna', cwd: '/dev/tuna', profile: lead, project: { root: '/dev/tuna', name: 'Tuna', id: 'tuna' } })
  const local = fakeMachine({
    extensions: ['suggestions'], features: [...FEATURES], values: { projects: [tuna('/dev/tuna')] as never },
    threads: [], methods: { [OPENING]: opening, 'thread.start': () => started, 'thread.watch': () => new Promise(() => {}) },
  })
  const box = fakeMachine({
    id: 'box', label: 'workbox', extensions: ['suggestions'], features: [...FEATURES], values: { projects: [tuna('/home/me/tuna')] as never },
    threads: [testThread({ id: 'box-lead', title: 'Load tests', cwd: '/home/me/tuna', profile: lead, project: { root: '/home/me/tuna', name: 'Tuna', id: 'tuna' } })],
    methods: { 'thread.lastAnswer': () => ({ text: 'Load tests pass at 2k rps.' }), [OPENING]: () => ({ prompts: [] }) },
  })
  return { local, box }
}
const DRAFT = { machine: 'local', cwd: '/dev/tuna', profile: 'lead', title: 'Tuna', heading: 'Lead Tuna', note: 'workbox\'s lead: “Load tests”' }

it('heads a draft as its opener says, with the machine where it isn\'t this computer', async () => {
  const { local, box } = machines(() => ({ prompts: [] }))
  ui = await mountUi({ window: true, extensions: [suggestions], machines: [local, box] })
  await ui.dispatch('thread.draft', DRAFT)
  await ui.until(() => Boolean($('.thread-draft')), 'the draft')
  expect($('.thread-draft__title')?.textContent).toBe('Lead Tuna')
  expect($('.thread-draft__where')?.textContent).toBe('/dev/tuna · workbox\'s lead: “Load tests”')

  // On another machine, it says which; with no heading, its title.
  await ui.dispatch('thread.draft', { machine: 'box', cwd: '/home/me/tuna', title: 'Tuna' })
  await ui.until(() => $('.thread-draft__title')?.textContent === 'Tuna on workbox', 'the other draft')
  expect($('.thread-draft__where')?.textContent).toBe('~/tuna')
})

it('offers how it might open, asked once with its peers, and a click starts the thread with one', async () => {
  const { local, box } = machines(() => ({ prompts: ['Run the load tests nightly', 'Profile the indexer'] }))
  ui = await mountUi({ window: true, extensions: [suggestions], machines: [local, box] })
  await ui.dispatch('thread.draft', DRAFT)
  await ui.until(() => chips().length === 2, 'the openers')
  expect(chips()).toEqual(['Run the load tests nightly', 'Profile the indexer'])
  const asked = local.calls.filter((c) => c.method === OPENING)
  expect(asked).toEqual([{ method: OPENING, params: {
    cwd: '/dev/tuna', profile: 'lead', title: 'Tuna', peers: [{ machine: 'workbox', title: 'Load tests', answer: 'Load tests pass at 2k rps.' }],
  } }])

  // Typing hides them; emptied, they're back, not asked again.
  await ui.type('.thread-draft textarea', 'Something else')
  await ui.until(() => chips().length === 0, 'hidden while typing')
  await ui.type('.thread-draft textarea', '')
  await ui.until(() => chips().length === 2, 'back')
  expect(local.calls.filter((c) => c.method === OPENING)).toHaveLength(1)

  document.querySelectorAll<HTMLElement>('.thread-draft .suggestions__item')[1]!.click()
  await ui.until(() => local.calls.some((c) => c.params?.id === 'thread.start'), 'the thread started')
  expect(local.calls.find((c) => c.params?.id === 'thread.start')?.params.params).toEqual({ cwd: '/dev/tuna', profile: 'lead', title: 'Tuna', prompt: 'Profile the indexer' })
  await ui.until(() => !$('.thread-draft'), 'the draft gone')
})

it('shows nothing while it\'s asked or when the ask fails, logged, and the draft starts without it', async () => {
  const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
  const { local, box } = machines(() => { throw new Error('The quick model is down') })
  ui = await mountUi({ window: true, extensions: [suggestions], machines: [local, box] })
  await ui.dispatch('thread.draft', DRAFT)
  await ui.until(() => logged.mock.calls.some(([said]) => String(said).startsWith('suggestions: asking how Tuna on local might open')), 'the failure logged')
  expect(chips()).toEqual([])
  await ui.unmount()

  // An ask that never answers: the draft is there, and starts, meanwhile.
  const slow = machines(() => new Promise(() => {}))
  ui = await mountUi({ window: true, extensions: [suggestions], machines: [slow.local, slow.box] })
  await ui.dispatch('thread.draft', DRAFT)
  await ui.until(() => Boolean($('.thread-draft textarea')), 'the draft')
  expect(chips()).toEqual([])
  await ui.type('.thread-draft textarea', 'Index the notes')
  await ui.key('enter')
  await ui.until(() => slow.local.calls.some((c) => c.params?.id === 'thread.start'), 'the thread started')
})
