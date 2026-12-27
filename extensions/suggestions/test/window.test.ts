// @vitest-environment happy-dom
// A conversation not started yet in the window: its screen as its opener heads it (and "on <machine>" where that isn't
// this computer), and under its composer how it might open, asked once of its machine with its project's other
// conversations like it, a click sending one; nothing while that's asked or if it fails, and the draft never waits on it.
import { afterEach, expect, it, vi } from 'vitest'
import { fakeMachine, mountUi, testThread, type TestWindow } from '@superegotools/sdk/testing'
import { FEATURES, type Project, type ProfileRef } from '@superegotools/protocol'
import suggestions from '../src/ui.tsx'
import { NEXT, OPENING, OTHER_MACHINES } from '../src/shared.ts'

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
  // Other machines' conversations go with the ask once the user lets them.
  await ui.dispatch('app.settings.set', { key: OTHER_MACHINES, value: true })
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
  // Away and back a moment later: kept, not asked again.
  await ui.select({ thread: 'nothing' })
  await ui.until(() => !$('.thread-draft'), 'away')
  await ui.dispatch('thread.draft', DRAFT)
  await ui.until(() => chips().length === 2, 'back again')
  expect(local.calls.filter((c) => c.method === OPENING)).toHaveLength(1)

  document.querySelectorAll<HTMLElement>('.thread-draft .suggestions__item')[1]!.click()
  await ui.until(() => local.calls.some((c) => c.params?.id === 'thread.start'), 'the thread started')
  expect(local.calls.find((c) => c.params?.id === 'thread.start')?.params.params).toEqual({ requestId: expect.any(String), cwd: '/dev/tuna', profile: 'lead', title: 'Tuna', prompt: 'Profile the indexer' })
  // Starting until it's listed (this machine never lists it).
  await ui.until(() => $('.thread-draft__starting')?.textContent === 'Starting…', 'starting')
})

it("leaves out other machines' conversations unless the user lets them go, and asks nothing of a machine from before openers", async () => {
  const { local, box } = machines(() => ({ prompts: ['Profile the indexer'] }))
  ui = await mountUi({ window: true, extensions: [suggestions], machines: [local, box] })
  await ui.dispatch('thread.draft', DRAFT)
  await ui.until(() => chips().length === 1, 'the openers')
  expect(local.calls.filter((c) => c.method === OPENING).map((c) => c.params)).toEqual([{ cwd: '/dev/tuna', profile: 'lead', title: 'Tuna' }])
  expect(box.calls.some((c) => c.method === 'thread.lastAnswer')).toBe(false)
  await ui.unmount()

  const before = fakeMachine({
    extensions: [{ name: 'suggestions', version: '2.3.0', api: '^5.40' }], features: [...FEATURES], values: { projects: [tuna('/dev/tuna')] as never },
    threads: [], methods: { [OPENING]: () => ({ prompts: ['Profile the indexer'] }) },
  })
  ui = await mountUi({ window: true, extensions: [suggestions], machines: [before] })
  await ui.dispatch('thread.draft', DRAFT)
  await ui.until(() => Boolean($('.thread-draft textarea')), 'the draft')
  await new Promise((resolve) => setTimeout(resolve, 50))
  expect(before.calls.some((c) => c.method === OPENING)).toBe(false)
  expect($('.suggestions__failed')).toBeNull()
})

it('says faintly when the ask fails, logged, shows nothing while it\'s asked, and the draft starts without it', async () => {
  const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
  const { local, box } = machines(() => { throw new Error('The quick model is down') })
  ui = await mountUi({ window: true, extensions: [suggestions], machines: [local, box] })
  await ui.dispatch('thread.draft', DRAFT)
  await ui.until(() => logged.mock.calls.some(([said]) => String(said).startsWith('suggestions: asking how Tuna on local might open')), 'the failure logged')
  await ui.until(() => Boolean($('.thread-draft .suggestions__failed')), 'the failure said')
  expect($('.suggestions__failed')?.textContent).toBe('Couldn’t suggest openers')
  expect($('.suggestions__failed')?.title).toContain('The quick model is down')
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

it('shows and logs when suggesting next prompts in a thread fails, and hides it while typing or once prompts arrive', async () => {
  const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
  const thread = testThread({ id: 't1', title: 'Work', cwd: '/dev/tuna' })
  const local = fakeMachine({
    extensions: ['suggestions'], features: [...FEATURES],
    threads: [thread],
    values: { [NEXT]: { t1: { prompts: [], failed: 'OpenCode Go: Request failed' } } },
  })
  ui = await mountUi({ window: true, extensions: [suggestions], machines: [local] })
  await ui.select({ thread: 't1' })
  await ui.until(() => Boolean($('.dock__above .suggestions__failed')), 'the thread suggestion failure')
  expect($('.dock__above .suggestions__failed')?.textContent).toBe('Couldn’t suggest prompts: OpenCode Go: Request failed')
  expect($('.dock__above .suggestions__failed')?.title).toBe('OpenCode Go: Request failed')
  expect(logged).toHaveBeenCalledWith(expect.stringContaining('suggestions: asking for thread t1'), 'OpenCode Go: Request failed')

  await ui.type('.dock textarea', 'Drafting')
  await ui.until(() => !$('.dock__above .suggestions__failed'), 'hidden while typing')
  await ui.type('.dock textarea', '')
  await ui.until(() => Boolean($('.dock__above .suggestions__failed')), 'shown again')

  local.setValue(NEXT, { prompts: [{ text: 'Run the tests' }] }, 't1')
  await ui.until(() => !$('.dock__above .suggestions__failed') && Boolean($('.dock__above .suggestions__item')), 'replaced by prompts')
})
