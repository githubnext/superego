// @vitest-environment happy-dom
// The sidebar collapsed (sidebar/collapsed.tsx), and the shell around it: ⌘/ and the button after the window's buttons
// going between open and collapsed; a group per project, its icon opening its conversation and a button per thread
// (its glyph, else a dot; past five, "+N" opening the sidebar; a right-click its row's menu); Superego's group over ⚙ at the foot. Settings shown,
// no project row lit. Next and previous project going down the sidebar's rows, each at its conversation.
import { createElement } from 'react'
import { afterEach, expect, it } from 'vitest'
import { fakeMachine, mountUi, testThread, type TestWindow } from '../../sdk/src/testing.ts'
import { FEATURES, type Project, type ProfileRef, type ThreadInfo } from '@superegotools/protocol'
import { defineAction, defineUiExtension, ThreadMenuItem } from '../src/renderer/sdk-ui.ts'
import { shownThreads } from '../src/renderer/sidebar/collapsed.tsx'
import type { At } from '../src/renderer/sidebar/model.ts'

const $ = (selector: string) => document.querySelector<HTMLElement>(selector)
const $$ = (selector: string) => [...document.querySelectorAll<HTMLElement>(selector)]
/** The title bar's: the thread shown, a project's conversation by its project's name and then its own title. */
const title = () => `${$('.app__titlebar .titlebar__title')?.textContent ?? ''}${$('.app__titlebar .thread__title[data-title]')?.dataset.title ? ` (${$('.app__titlebar .thread__title[data-title]')!.dataset.title})` : ''}`
const group = (id: string) => $(`.psb-col [data-project="${id}"]`)
const buttons = (id: string) => [...group(id)?.querySelectorAll<HTMLElement>('.psb-col__thread') ?? []].map((b) => b.getAttribute('aria-label'))

let ui: TestWindow | undefined
afterEach(async () => { await ui?.unmount(); ui = undefined; localStorage.clear() })

const now = Date.now()
const lead: ProfileRef = { name: 'lead', scope: 'user', dir: '/profiles/lead' }
const project = (id: string, name: string, createdAt: number, conversation?: string): Project =>
  ({ id, name, settings: {}, ...(conversation ? { conversations: { 'local-daemon': conversation } } : {}), conversationProfile: 'lead', createdAt, updatedAt: createdAt, paths: [`/dev/${id}`], icon: '🧾' })
const inside = (id: string, where: string, rest: Partial<ThreadInfo> = {}) => testThread({
  id, title: id, cwd: `/dev/${where}`, project: { root: `/dev/${where}`, name: where, id: where }, createdAt: now - 60_000, activeAt: now - 60_000, profile: null, ...rest,
})
const threads = (): ThreadInfo[] => [
  inside('site-lead', 'site', { title: 'Ship the site', profile: lead }),
  inside('lane-a', 'site', { parent: 'site-lead', status: { state: 'working' } }),
  inside('lane-b', 'site', { parent: 'site-lead', status: { state: 'blocked', msg: 'Which domain?' } }),
  ...[1, 2, 3, 4, 5].map((n) => inside(`Earlier ${n}`, 'site', { createdAt: now - (16 - n) * 60_000 })),
  inside('tuna-lead', 'tuna', { title: 'Combo mode', profile: lead, status: { state: 'done' } }),
  testThread({ id: 'loose', title: 'Loose', cwd: '/scratch', project: { root: '/scratch', name: 'scratch' }, profile: null }),
]
const PROJECTS = [project('tuna', 'Tuna', 1, 'tuna-lead'), project('site', 'Site', 3, 'site-lead'), project('field', 'Field notes', 2)]
/** Superego's agent, as superego-agent opens its conversation: a hidden thread of its own (`facts['superego-agent']`). */
const agent = defineUiExtension({
  name: 'superego-agent', version: '0.0.0', api: '^5.75',
  setup(superego) {
    superego.destination({ id: 'review', label: 'Review', icon: '▤', component: () => 'Review' })
    superego.slot('thread.menu', () => createElement(ThreadMenuItem, { onClick: () => {}, children: 'Badge it' }))
    superego.action(defineAction({ id: 'superego-agent.open', title: 'Open Superego', keys: 'mod+0', run: (_params, c) => c.select({ machine: 'local', thread: 'agent' }) }))
  },
})
const mount = async () => {
  const m = fakeMachine({
    threads: threads(), extensions: ['superego-agent'], features: [...FEATURES], values: { projects: PROJECTS as never },
    hidden: [testThread({ id: 'agent', title: 'Superego', facts: { 'superego-agent': true }, profile: null })],
    methods: { 'thread.watch': () => new Promise(() => {}), 'pane.open': () => null, 'thread.archive': () => { throw new Error('The disk is full') }, 'profile.ui': () => ({ hash: 'none', entries: [] }) },
  })
  ui = await mountUi({ window: true, extensions: [agent], machines: [m], select: { thread: 'loose' } })
  await ui.until(() => $$('.psb-row').length >= 3, 'the sidebar')
  return m
}

it('shows five of a group’s threads, the one shown among them, and how many more', () => {
  const at = (id: string): At => ({ machine: 'local', thread: testThread({ id, title: id }) })
  const list = ['a', 'b', 'c', 'd', 'e', 'f', 'g'].map(at)
  expect(shownThreads(list, undefined).shown.map((t) => t.thread.id)).toEqual(['a', 'b', 'c', 'd', 'e'])
  expect(shownThreads(list, undefined).more).toBe(2)
  expect(shownThreads(list, { machine: 'local', thread: 'g' }).shown.map((t) => t.thread.id)).toEqual(['a', 'b', 'c', 'd', 'g'])
  expect(shownThreads(list.slice(0, 3), undefined)).toEqual({ shown: list.slice(0, 3), more: 0 })
})

it('keeps Superego and its threads ahead of destinations, with Settings last', async () => {
  await mount()
  // Its thread shown (Loose) kept in sight under its row, as a project's are.
  expect($$('.psb-foot__rows > *')).toEqual([$('.psb-superego'), $('.psb-foot .psb-other')!.closest('.psb-foot__rows > *'), $('.psb-destination'), $('.psb-settings')])
  await ui!.press('mod+/')
  await ui!.until(() => Boolean($('.psb-col')), 'collapsed')
  expect($$('.psb-col__foot button').map((b) => b.getAttribute('aria-label'))).toEqual(['Superego test', 'Loose', 'Review', 'Settings'])
})

it('collapses to a column of groups from ⌘/ and the button after the window’s buttons, and back', async () => {
  await mount()
  const button = () => $('.app__sidebar-button')!
  expect(button().getAttribute('aria-label')).toBe('Collapse sidebar')
  await ui!.press('mod+/')
  await ui!.until(() => Boolean($('.psb-col')) && !$('.psb-row'), 'collapsed')
  expect($('.app')!.classList.contains('is-collapsed')).toBe(true)
  expect(button().getAttribute('aria-label')).toBe('Expand sidebar')
  // A group per project, in the sidebar's order, the idle last.
  expect($$('.psb-col__list .psb-col__group').map((g) => g.dataset.project)).toEqual(['site', 'tuna', 'field'])
  expect(group('field')!.classList.contains('is-idle')).toBe(true)
  // Its threads: the lanes, then the others; five, then how many more.
  expect(buttons('site')).toEqual(['lane-a', 'lane-b', 'Earlier 5', 'Earlier 4', 'Earlier 3'])
  expect(group('site')!.querySelector('.psb-col__more')?.textContent).toBe('+2')
  // Asking and working marked by their glyph; one with nothing to say, a dot.
  expect(group('site')!.querySelector('[data-thread="local/lane-b"] .superego-status')).not.toBeNull()
  expect(group('site')!.querySelector('[data-thread="local/Earlier 5"] .superego-status')).toBeNull()
  // Superego's group at the foot (its thread outside projects), over ⚙.
  expect($$('.psb-col__foot .psb-col__superego .psb-col__thread').map((b) => b.getAttribute('aria-label'))).toEqual(['Loose'])
  expect($('.psb-col__foot .psb-col__settings')).not.toBeNull()
  button().click()
  await ui!.until(() => Boolean($('.psb-row')) && !$('.psb-col'), 'open again')
})

it('opens a thread, a project’s conversation, Superego and Settings from the column; +N opens the sidebar', async () => {
  await mount()
  await ui!.press('mod+/')
  await ui!.until(() => Boolean(group('site')), 'collapsed')
  group('site')!.querySelector<HTMLElement>('[data-thread="local/lane-b"]')!.click()
  await ui!.until(() => title().includes('lane-b'), 'the lane')
  expect(group('site')!.querySelector('[data-thread="local/lane-b"]')!.classList.contains('is-on')).toBe(true)
  expect(group('site')!.classList.contains('is-open')).toBe(true)
  group('tuna')!.querySelector<HTMLElement>('.psb-col__project')!.click()
  await ui!.until(() => title().includes('Combo mode'), "Tuna's conversation")
  $('.psb-col__superego .psb-col__project')!.click()
  await ui!.until(() => title().includes('Superego') && $('.psb-col__superego')!.classList.contains('is-open'), "Superego's conversation")
  $('.psb-col__settings')!.click()
  await ui!.until(() => Boolean($('.settings--pane')) && $('.psb-col__settings')!.classList.contains('is-on'), 'Settings')
  expect($$('.psb-col .is-open, .psb-col .is-on').filter((el) => !el.matches('.psb-col__settings'))).toEqual([])
  $('.psb-col__more')!.click()
  await ui!.until(() => Boolean($('.psb-row')), 'the sidebar open')
})

it('offers a thread’s menu on a right-click of its button, in a project and at the foot, as its row does', async () => {
  await mount()
  const menuOf = async (el: HTMLElement) => {
    el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 }))
    await ui!.until(() => Boolean($('.psb-thread-menu .superego-menu__item')), 'its menu')
    const items = $$('.psb-thread-menu .superego-menu__item')
    return { labels: items.map((item) => item.textContent), pick: (label: string) => items.find((item) => item.textContent === label)!.click() }
  }
  const closed = () => ui!.until(() => !$('.psb-thread-menu'), 'its menu closed')
  const row = await menuOf($('.psb-other[data-thread="local/lane-b"]')!)
  expect(row.labels).toEqual(expect.arrayContaining(['Pin', 'Badge it', 'Snooze']))
  await ui!.key('escape')
  await closed()

  await ui!.press('mod+/')
  await ui!.until(() => Boolean(group('site')), 'collapsed')
  const button = await menuOf($('.psb-col__thread[data-thread="local/lane-b"]')!)
  expect(button.labels).toEqual(row.labels)
  // It acts on that thread, without opening it.
  button.pick('Pin')
  await closed()
  expect(title()).toContain('Loose')
  const again = await menuOf($('.psb-col__thread[data-thread="local/lane-b"]')!)
  expect(again.labels).toContain('Unpin')
  await ui!.key('escape')
  await closed()

  // One that fails says so in the window, the column having no room for it.
  const foot = await menuOf($('.psb-col__foot .psb-col__thread[data-thread="local/loose"]')!)
  foot.pick(foot.labels.find((label) => label?.startsWith('Archive'))!)
  await ui!.until(() => document.body.textContent!.includes('Archiving Loose: The disk is full'), 'why it failed')
})

it("opens an idle project's empty conversation from its icon, its group open and lit, as its row would be", async () => {
  await mount()
  await ui!.press('mod+/')
  await ui!.until(() => Boolean(group('field')), 'collapsed')
  expect(group('field')!.classList.contains('is-idle')).toBe(true)
  group('field')!.querySelector<HTMLElement>('.psb-col__project')!.click()
  await ui!.until(() => $('.thread-draft__title')?.textContent === 'Field notes', 'its empty conversation')
  // On a sheet, as a thread is.
  expect($('.app__main > .sheet > .thread-draft')).not.toBeNull()
  expect(group('field')!.classList.contains('is-open')).toBe(true)
  expect(group('field')!.classList.contains('is-idle')).toBe(false)
  const icon = group('field')!.querySelector('.psb-col__project')!
  expect(icon.classList.contains('is-on')).toBe(true)
  expect(icon.getAttribute('aria-current')).toBe('true')
  // No other group lit with it.
  expect($$('.psb-col__list .psb-col__group.is-open').map((g) => g.dataset.project)).toEqual(['field'])
})

it('lights no row while Settings shows beside the sidebar', async () => {
  await mount()
  await ui!.select({ thread: 'site-lead' })
  await ui!.until(() => $('.psb [data-project="site"]')?.classList.contains('is-selected') === true, 'its row lit')
  $('.psb-settings')!.click()
  await ui!.until(() => Boolean($('.settings--pane')), 'Settings')
  expect($$('.psb .superego-list-item.is-selected').map((el) => el.className.includes('psb-settings'))).toEqual([true])
})

it('goes to the next and previous project in the sidebar’s order, each at its conversation', async () => {
  await mount()
  await ui!.select({ thread: 'lane-a' })
  await ui!.dispatch('project.next')
  await ui!.until(() => title().includes('Combo mode'), 'Tuna, next after Site')
  await ui!.dispatch('project.previous')
  await ui!.until(() => title().includes('Ship the site'), 'Site again, at its conversation')
  await ui!.dispatch('project.previous')
  await ui!.until(() => $('.app__main')?.textContent?.includes('Field notes') === true, 'around to Field notes, its empty conversation')
})

it("dots a project's icon as its row's word says: needs you (anything waiting on you, seen or not), or unread", async () => {
  const m = await mount()
  await ui!.press('mod+/')
  await ui!.until(() => Boolean(group('site')), 'collapsed')
  const badge = (id: string) => group(id)!.querySelector('.psb-col__badge')?.className.replace('psb-col__badge ', '')
  // Site: a lane asks, unseen. Tuna: its conversation's done, unseen.
  expect(badge('site')).toBe('psb-col__badge--blocked')
  expect(badge('tuna')).toBe('psb-col__badge--done')
  expect(badge('field')).toBeUndefined()
  // Tuna's conversation seen, but a decision waits on you in it: it needs you.
  m.setThreads(threads().map((th) => th.id === 'tuna-lead' ? { ...th, status: { state: 'idle' }, facts: { waiting: 1 } } : th))
  await ui!.until(() => badge('tuna') === 'psb-col__badge--blocked', 'Tuna needs you')
})

it("draws Superego's mark bare while it has no threads of its own", async () => {
  const m = await mount()
  await ui!.press('mod+/')
  await ui!.until(() => Boolean($('.psb-col__superego')), 'collapsed')
  expect($('.psb-col__superego')!.classList.contains('is-bare')).toBe(false)
  m.setThreads(threads().filter((th) => th.id !== 'loose'))
  await ui!.until(() => $('.psb-col__superego')!.classList.contains('is-bare'), 'bare')
})
