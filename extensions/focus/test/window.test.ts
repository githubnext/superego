// @vitest-environment happy-dom
// Focus in the window, the sidebar drawn whole: a thread focused from its line's menu and ⌘⌥F; focus mode (⌘⇧F, or the
// head's ◎) narrowing the projects' threads to them and what needs you, ⌘⇧] and ⌘⇧[ stepping through
// what's shown; sub-threads following their parent in; archived threads leaving; and nothing narrowed where focus is
// switched off.
import { afterEach, expect, it } from 'vitest'
import { fakeMachine, mountUi, testDaemon, testThread, type TestDaemon, type TestWindow } from '@superegotools/sdk/testing'
import { FEATURES, type Project, type Status, type ThreadInfo } from '@superegotools/protocol'
import focus from '../src/ui.tsx'
import { about, FOCUSED, ON } from '../src/shared.ts'

const $ = (selector: string) => document.querySelector<HTMLElement>(selector)
const $$ = (selector: string) => [...document.querySelectorAll<HTMLElement>(selector)]
const titled = () => $('.thread__title')?.textContent
const rows = () => $$('.psb-project .psb-other')
const titles = () => rows().map((li) => li.querySelector('.psb-other__title')?.textContent)
const rowOf = (title: string) => rows().find((li) => li.querySelector('.psb-other__title')?.textContent === title)
const rightClick = (el: HTMLElement) => el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 10, clientY: 10, button: 2 }))
const menuItem = (text: string) => $$('.superego-menu .superego-menu__item').find((i) => i.querySelector('.superego-menu__text')?.textContent === text)
const heading = () => $('.psb__title')?.textContent
const appSetting = async (key: string) => ((await window.superego.call('app', 'settings.watch', {})) as { value: { values: Record<string, unknown> } }).value.values[key]
const focused = async () => ((await appSetting(FOCUSED)) as { thread: string }[] | undefined ?? []).map((f) => f.thread).sort()
const set = (key: string, value: unknown) => window.superego.call('app', 'app.settings.set', { key, value })

let ui: TestWindow | undefined
let daemon: TestDaemon | undefined
// A Mac's keys: ⌘ is ⌘.
Object.defineProperty(navigator, 'platform', { value: 'MacIntel', configurable: true })
afterEach(async () => {
  await ui?.unmount(); ui = undefined
  await daemon?.close(); daemon = undefined
})

const now = Date.now()
const status = (state: Status['state'], kind?: 'question'): Status => ({ state, ...(kind ? { kind } : {}) })
// Two projects, home the newer: newest first, the sidebar's order. The transcript of the thread shown never comes: only
// the sidebar is under test.
const home = { root: '/home', name: 'home', id: 'home' }
const site = { root: '/site', name: 'site', id: 'site' }
const projects: Project[] = [
  { id: 'home', name: 'home', settings: {}, paths: ['/home'], createdAt: 2, updatedAt: 2 },
  { id: 'site', name: 'site', settings: {}, paths: ['/site'], createdAt: 1, updatedAt: 1 },
]
const listed = (): ThreadInfo[] => [
  testThread({ id: 'mine', title: 'Mine', createdAt: now, activeAt: now, cwd: '/home', project: home }),
  testThread({ id: 'asks', title: 'Asks', createdAt: now - 1000, activeAt: now - 1000, status: status('blocked', 'question'), cwd: '/home', project: home }),
  testThread({ id: 'rest', title: 'Rest', createdAt: now - 2000, activeAt: now - 2000, cwd: '/home', project: home }),
  testThread({ id: 'also', title: 'Also mine', createdAt: now - 3000, activeAt: now - 3000, cwd: '/site', project: site }),
  testThread({ id: 'broke', title: 'Broke', createdAt: now - 4000, activeAt: now - 4000, status: status('error'), cwd: '/home', project: home }),
  testThread({ id: 'other', title: 'Other', createdAt: now - 5000, activeAt: now - 5000, cwd: '/site', project: site }),
]
const fake = () => fakeMachine({ threads: listed(), extensions: ['focus'], features: [...FEATURES], values: { projects: projects as never }, methods: { 'thread.watch': () => new Promise(() => {}) } })
const mount = (machine = fake(), select = 'mine') => mountUi({ window: true, extensions: [focus], machines: [machine], select: { thread: select } })

it('focuses a thread from its row menu and ⌘⌥F, and unfocuses it; marked while the mode is off', async () => {
  ui = await mount()
  await ui.until(() => Boolean(rowOf('Also mine')), 'the threads listed')
  rightClick(rowOf('Also mine')!)
  await ui.until(() => Boolean(menuItem('Focus')), 'Focus in the row menu')
  menuItem('Focus')!.click()
  await ui.until(async () => (await focused()).join() === 'also', 'focused from the menu')
  await ui.until(() => Boolean(rowOf('Also mine')?.querySelector('.focus-glyph')), 'marked')
  expect(rowOf('Mine')?.querySelector('.focus-glyph')).toBeNull()
  await ui.key('mod+alt+f')
  await ui.until(async () => (await focused()).join() === 'also,mine', 'the thread shown focused, from ⌘⌥F')
  rightClick(rowOf('Also mine')!)
  await ui.until(() => Boolean(menuItem('Unfocus')), 'Unfocus in its menu now')
  menuItem('Unfocus')!.click()
  await ui.until(async () => (await focused()).join() === 'mine', 'unfocused')
  await ui.key('mod+alt+f')
  await ui.until(async () => (await focused()).length === 0, 'and the one shown, from ⌘⌥F')
})

it('narrows the list to what is in focus and what needs you, steps through only that, and widens again', async () => {
  ui = await mount()
  await set(FOCUSED, [{ machine: 'local', thread: 'mine' }, { machine: 'local', thread: 'also' }])
  await ui.until(() => titles().length === 6 && heading() === 'Projects', 'everything, the mode off')
  await ui.key('mod+shift+f')
  await ui.until(() => heading() === 'Focus' && titles().join() === 'Mine,Asks,Broke,Also mine', 'in focus, and what needs you, under their projects')
  expect($('.focus-more')?.textContent).toBe('Show 2 more')
  expect($('.focus-button')?.getAttribute('aria-pressed')).toBe('true')
  // The ◎ is among the sidebar head's buttons (`sidebar.heading`), before its ⌕.
  expect($('.psb__head .psb__actions .focus-button')?.nextElementSibling?.classList.contains('psb__find')).toBe(true)
  // ⌘⇧] and ⌘⇧[ go through the rows shown.
  await ui.until(() => titled() === 'Mine', 'the thread shown')
  for (const next of ['Asks', 'Broke', 'Also mine', 'Mine']) {
    await ui.key('mod+shift+]')
    await ui.until(() => titled() === next, `down to ${next}`)
  }
  await ui.key('mod+shift+[')
  await ui.until(() => titled() === 'Also mine', 'up, around the end')
  $('.focus-more')!.click()
  await ui.until(() => heading() === 'Projects' && titles().length === 6, 'Show 2 more: everything again')
  expect(await appSetting(ON)).toBe(false)
})

it('says how to focus with nothing in focus, and still shows what needs you', async () => {
  ui = await mount()
  await ui.until(() => titles().length === 6, 'the threads listed')
  await ui.key('mod+shift+f')
  // The thread shown stays shown, as it does in a folded project.
  await ui.until(() => titles().join() === 'Mine,Asks,Broke', 'only what needs you, and the thread shown')
  expect($('.focus-empty')?.textContent).toBe('Nothing in focus. Right-click a thread and choose Focus.')
})

it('turns focus mode on and off from the heading\'s ◎, a click each', async () => {
  ui = await mount()
  await ui.until(() => titles().length === 6 && Boolean($('.focus-button')), 'the ◎ in the heading')
  expect($('.focus-button')?.getAttribute('aria-pressed')).toBe('false')
  $('.focus-button')!.click()
  await ui.until(() => heading() === 'Focus' && $('.focus-button')?.getAttribute('aria-pressed') === 'true', 'on, the ◎ lit')
  expect(await appSetting(ON)).toBe(true)
  expect($('.superego-menu')).toBeNull()
  $('.focus-button')!.click()
  await ui.until(() => heading() === 'Projects' && titles().length === 6 && $('.focus-button')?.getAttribute('aria-pressed') === 'false', 'off again')
  expect(await appSetting(ON)).toBe(false)
})

/** The test daemon's folder made a project: the sidebar lists its threads. */
const inProject = (path: string) => daemon!.call('action.run', { id: 'project.create', params: { path } })

// A test daemon is given focus's `about`, as the app's daemon lists it: the machine has focus, until it's switched off.
it('takes a thread\'s sub-threads in with it, and one it starts later; an archived one leaves', async () => {
  daemon = await testDaemon({ model: 'echo', extensions: [about] })
  const parent = await daemon.thread(undefined, { title: 'parent' })
  await inProject(parent.cwd)
  await daemon.call('thread.start', { title: 'earlier', parent: parent.id })
  await daemon.thread(undefined, { title: 'loose' })
  ui = await mountUi({ window: true, extensions: [focus], machines: [daemon], select: { thread: parent.id } })
  await ui.until(() => titles().length === 3, 'the threads listed')
  await ui.key('mod+alt+f')
  await ui.until(async () => (await focused()).length === 2, 'the parent focused, and the thread it started with it')
  const later = await daemon.call<ThreadInfo>('thread.start', { title: 'later', parent: parent.id })
  await ui.until(async () => (await focused()).includes(later.id), 'one it starts later joins')
  await ui.key('mod+shift+f')
  await ui.until(() => titles().join() === 'parent,later,earlier' || titles().join() === 'parent,earlier,later', 'the family alone')
  expect(rowOf('loose')).toBeUndefined()
  await daemon.call('thread.archive', { thread: later.id })
  await ui.until(async () => !(await focused()).includes(later.id), 'archived, it leaves the set')
})

it('narrows nothing where focus is switched off', async () => {
  daemon = await testDaemon({ model: 'echo', extensions: [about] })
  const one = await daemon.thread(undefined, { title: 'one' })
  await inProject(one.cwd)
  await daemon.thread(undefined, { title: 'two' })
  ui = await mountUi({ window: true, extensions: [focus], machines: [daemon], select: { thread: one.id } })
  await ui.until(() => titles().length === 2 && Boolean($('.focus-button')), 'listed, focus there')
  await set(FOCUSED, [{ machine: 'local', thread: one.id }])
  await ui.key('mod+shift+f')
  await ui.until(() => titles().join() === 'one', 'narrowed')
  await daemon.call('settings.set', { key: 'extensions.focus', value: false })
  await ui.until(() => titles().length === 2 && heading() === 'Projects' && !$('.focus-button'), 'switched off: everything, no ◎')
})
