// @vitest-environment happy-dom
import { FEATURES } from '@superegotools/protocol'
import { afterEach, expect, it, vi } from 'vitest'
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

it('keeps the covered thread visible but unlit through folds and returns past the whole destination chain', async () => {
  const project = { id: 'work', name: 'Work', root: '/work' }
  const threads = [testThread({ id: 'a', title: 'Alpha', project }), testThread({ id: 'b', title: 'Beta', project })]
  const machine = fakeMachine({ extensions: ['sample'], features: [...FEATURES], threads, methods: { 'thread.watch': () => new Promise(() => {}) },
    values: { projects: [{ ...project, paths: ['/work'], settings: {}, createdAt: 1, updatedAt: 1 }] } })
  ui = await mountUi({ window: true, machines: [machine], extensions: [sample], select: { thread: 'b' } })
  await ui.select({ thread: 'a' })
  $('.psb-project .psb-caret')!.click()
  await ui.until(() => document.querySelectorAll('.psb-project .psb-other').length === 1, 'project folded')
  const line = '.psb-project .psb-other'
  expect($(line + '.is-selected')?.textContent).toContain('Alpha')
  for (const id of ['review', 'timers']) {
    $(`.psb-destination[data-destination="${id}"]`)!.click()
    await ui.until(() => Boolean($(`.app__main [data-destination="${id}"]`)), id)
    expect($(line)?.textContent).toContain('Alpha')
    expect($(line + '.is-selected')).toBeNull()
  }
  $('.destination-back')!.click()
  await ui.until(() => Boolean($(line + '.is-selected')), 'Alpha again')
  await ui.dispatch('app.back')
  expect($(line + '.is-selected')?.textContent).toContain('Beta')
})

it('warns on duplicate destinations and continues bundled setup with the first registration', async () => {
  const second = defineUiExtension({ name: 'second', setup(api) {
    api.destination({ id: 'review', label: 'Duplicate', icon: '!', component: () => null })
    api.destination({ id: 'later', label: 'Later', icon: '+', component: () => null })
  } })
  const warn = vi.spyOn(console, 'warn')
  try {
    ui = await mountUi({ window: true, machines: [fakeMachine({ extensions: ['sample', 'second'] })], extensions: [sample, second] })
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('second: destination review is already drawn by sample'))
    expect(document.querySelectorAll('.psb-destination[data-destination="review"]')).toHaveLength(1)
    expect($('.psb-destination[data-destination="review"]')?.textContent).toContain('Review')
    expect($('.psb-destination[data-destination="later"]')).toBeTruthy()
  } finally { warn.mockRestore() }
})

it('keeps an empty conversation’s project visible under folded Inactive without selecting it', async () => {
  const project = { id: 'work', name: 'Work', paths: ['/work'], settings: {}, conversationProfile: 'lead', createdAt: 1, updatedAt: 1 }
  const machine = fakeMachine({ extensions: ['sample'], features: [...FEATURES], values: { projects: [project] } })
  ui = await mountUi({ window: true, machines: [machine], extensions: [sample] })
  await ui.dispatch('thread.draft', { machine: 'local', cwd: '/work', title: 'Work', conversation: true, profile: 'lead' })
  $('.psb-inactive__head')!.click()
  await ui.until(() => Boolean($('.psb-inactive__head[aria-expanded="false"]')), 'Inactive folded')
  expect($('.psb-row[data-project="work"].is-selected')).toBeTruthy()
  $('.psb-destination[data-destination="review"]')!.click()
  await ui.until(() => Boolean($('.destination-back')), 'Review')
  expect($('.psb-row[data-project="work"]')?.classList.contains('is-selected')).toBe(false)
})

it('renders the narrow destination header as a mobile title button and returns to the previous thread on click', async () => {
  const threads = [testThread({ id: 'a', title: 'Alpha' })]
  const machine = fakeMachine({ extensions: ['sample'], threads, methods: { 'thread.watch': () => new Promise(() => {}) } })
  ui = await mountUi({ window: true, machines: [machine], extensions: [sample], select: { thread: 'a' }, narrow: true })
  await ui.until(() => $('.app.is-narrow .app__mobiletitle-text')?.textContent === 'Alpha', 'narrow thread')
  $('.app__mobilebar [aria-label="Projects"]')!.click()
  await ui.until(() => Boolean($('.psb-destination[data-destination="review"]')), 'drawer open')
  $('.psb-destination[data-destination="review"]')!.click()
  await ui.until(() => $('.app__mobilebar .app__mobiletitle-text')?.textContent === 'Review', 'destination title')
  const titleBtn = $('.app__mobilebar button.app__mobiletitle')!
  expect(titleBtn.classList.contains('superego-button')).toBe(false)
  expect(titleBtn.classList.contains('app__barbutton')).toBe(false)
  expect(document.querySelectorAll('.app__mobilebar .app__barbutton')).toHaveLength(2)
  titleBtn.click()
  await ui.until(() => $('.app__mobilebar .app__mobiletitle-text')?.textContent === 'Alpha', 'returned to Alpha')
})

it("titles a project's conversation with the project's name in the narrow bar, as the title bar wide does", async () => {
  const threads = [testThread({ id: 'lead', title: 'Refactor sweep', cwd: '/dev/site', project: { root: '/dev/site', name: 'Site', id: 'site' } }), testThread({ id: 'other', title: 'Other' })]
  const machine = fakeMachine({ extensions: ['sample'], features: [...FEATURES], threads, methods: { 'thread.watch': () => new Promise(() => {}) },
    values: { projects: [{ id: 'site', name: 'Site', settings: {}, paths: ['/dev/site'], conversationProfile: 'lead', createdAt: 1, updatedAt: 1, conversations: { 'local-daemon': 'lead' } }] as never } })
  ui = await mountUi({ window: true, machines: [machine], extensions: [sample], select: { thread: 'lead' }, narrow: true })
  await ui.until(() => $('.app.is-narrow .app__mobiletitle-text')?.textContent === 'Site', "the project's name")
  await ui.select({ thread: 'other' })
  await ui.until(() => $('.app__mobiletitle-text')?.textContent === 'Other', "another thread's own title")
})

it("marks another machine in the narrow bar's title by its short name, a project's conversation too, and opens the sheet from it", async () => {
  const watch = { 'thread.watch': () => new Promise(() => {}) }
  const project = { root: '/dev/site', name: 'Site', id: 'site' }
  const here = fakeMachine({ threads: [testThread({ id: 'near', title: 'Near' })], methods: watch })
  const box = fakeMachine({ id: 'workbox', colour: 4, features: [...FEATURES], methods: watch,
    threads: [testThread({ id: 'lead', title: 'Refactor sweep', cwd: '/dev/site', project }), testThread({ id: 'far', title: 'A long title' })],
    values: { projects: [{ id: 'site', name: 'Site', settings: {}, paths: ['/dev/site'], conversationProfile: 'lead', createdAt: 1, updatedAt: 1, conversations: { 'workbox-daemon': 'lead' } }] as never } })
  // Another whose name starts the same: the mark tells them apart, as the sidebar's.
  const station = fakeMachine({ id: 'workstation', methods: watch, threads: [] })
  ui = await mountUi({ window: true, machines: [here, box, station], extensions: [sample], select: { machine: 'workbox', thread: 'lead' }, narrow: true })
  const mark = () => $('button.app__mobiletitle > .psb-chip')
  await ui.until(() => $('.app__mobiletitle-text')?.textContent === 'Site' && Boolean(mark()), "the project's name, marked")
  expect(mark()!.textContent).toBe('wb')
  expect(mark()!.style.color).toBe('var(--superego-machine-4)')
  expect($('.app__mobiletitle')!.getAttribute('aria-label')).toBe("Site on workbox: the thread's tools")
  await ui.select({ machine: 'workbox', thread: 'far' })
  await ui.until(() => $('.app__mobiletitle-text')?.textContent === 'A long title', 'its other thread')
  expect(mark()!.textContent).toBe('wb')
  mark()!.click()
  await ui.until(() => Boolean($('.thread-sheet')), 'the sheet, from the mark')
  // On the machine the page is from, unmarked, as in the sidebar.
  await ui.select({ machine: 'local', thread: 'near' })
  await ui.until(() => $('.app__mobiletitle-text')?.textContent === 'Near', 'a thread here')
  expect(mark()).toBeNull()
})
