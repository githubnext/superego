// @vitest-environment happy-dom
// On a phone, in a thread: a ghost button at the composer footer's right end counting what ⌘. goes through (the one shown left out, in its
// scope), a tap going to the next as ⌘. does; nothing with nothing to go to, nor on a wider window.
import { afterEach, expect, it } from 'vitest'
import { fakeMachine, mountUi, testThread, type TestWindow } from '@superegotools/sdk/testing'
import type { Status } from '@superegotools/protocol'
import unread from '../src/ui.tsx'
import { SCOPE } from '../src/shared.ts'

const $ = (selector: string) => document.querySelector<HTMLElement>(selector)
const pill = () => $('.dock__footer-end > .unread-next:last-child')
const title = () => $('.app.is-narrow .app__mobiletitle-text')?.textContent

let ui: TestWindow | undefined
afterEach(async () => { await ui?.unmount(); ui = undefined; localStorage.clear() })

const at = (id: string, root: string, activeAt: number, status: Status) =>
  testThread({ id, title: id, cwd: root, createdAt: activeAt, activeAt, project: { root, name: root.slice(1) }, status })
const watch = { 'thread.watch': () => new Promise(() => {}) }
const threads = [
  at('here', '/app', 50, { state: 'done' }),
  at('fix', '/app', 40, { state: 'error', msg: 'Tests failed' }),
  at('quiet', '/app', 30, { state: 'idle' }),
  at('site', '/site', 20, { state: 'blocked', kind: 'question' }),
]

it('counts the unread but the one shown, and a tap goes to the next, as ⌘. does', async () => {
  ui = await mountUi({ window: true, narrow: true, extensions: [unread], machines: [fakeMachine({ threads, methods: watch })], select: { thread: 'here' } })
  await ui.until(() => title() === 'here', 'the thread shown')
  await ui.until(() => pill()?.textContent === '2 unread', 'the pill, counting fix and site')
  pill()!.click()
  // The fake machine marks nothing seen: `here` is unread still, `fix` (shown) left out.
  await ui.until(() => title() === 'fix' && pill()?.textContent === '2 unread', 'here and site')
  pill()!.click()
  await ui.until(() => title() === 'site', 'on to site, past the read one')
})

it("counts and goes through the project shown only, where ⌘. is set to", async () => {
  ui = await mountUi({ window: true, narrow: true, extensions: [unread], machines: [fakeMachine({ threads, methods: watch })], select: { thread: 'here' } })
  await ui.dispatch('app.settings.set', { key: SCOPE, value: 'project' }, { machine: 'app' })
  await ui.until(() => pill()?.textContent === '1 unread', 'only fix, in /app')
  pill()!.click()
  await ui.until(() => title() === 'fix' && pill()?.textContent === '1 unread', 'fix shown, here left in /app')
  pill()!.click()
  await ui.until(() => title() === 'here', 'around to here, not out to site')
})

it('stays at the right end, after Stop, while the agent works', async () => {
  const working = { 'thread.watch': () => ({ sub: 'w', value: { entries: [], docs: { 'pi.live': { run: { id: 'r1' } } } } }) }
  ui = await mountUi({ window: true, narrow: true, extensions: [unread], machines: [fakeMachine({ threads, methods: working })], select: { thread: 'here' } })
  await ui.until(() => Boolean($('.dock__footer-end .composer__stop')) && pill()?.textContent === '2 unread', 'Stop, then the count')
})

it('shows nothing with nothing unread, nor on a wider window', async () => {
  ui = await mountUi({ window: true, narrow: true, extensions: [unread], machines: [fakeMachine({ threads: [threads[0]!, threads[2]!], methods: watch })], select: { thread: 'here' } })
  await ui.until(() => title() === 'here' && Boolean($('.dock')), 'the thread and its composer')
  expect(pill()).toBeNull()
  await ui.unmount()
  ui = await mountUi({ window: true, extensions: [unread], machines: [fakeMachine({ threads, methods: watch })], select: { thread: 'here' } })
  await ui.until(() => $('.app__titlebar .thread__title')?.textContent === 'here' && Boolean($('.dock')), 'the thread, wide')
  expect(pill()).toBeNull()
  // ⌘. still goes on there.
  await ui.key('mod+.')
  await ui.until(() => $('.app__titlebar .thread__title')?.textContent === 'fix', 'the next unread, by its keys')
})
