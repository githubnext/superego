// @vitest-environment happy-dom
// All threads (⌘L, AllThreads.tsx): every thread as one flat list, newest first under day headers, each ending with
// where it lives (its project and "lane", a folder, or nothing; never "Superego") and how long ago; searching titles,
// projects and folders; ⌃P listing the projects in the sidebar's order; ⌥A bringing in the archived; ⏎ opening one and
// ⌘⏎ opening it beside the one shown.
import { afterEach, expect, it, vi } from 'vitest'
import { fakeMachine, mountUi, testThread, type TestWindow } from '../../sdk/src/testing.ts'
import { FEATURES, type Project, type ProfileRef, type ThreadInfo } from '@superegotools/protocol'
import { dayOf, folderOf } from '../src/renderer/AllThreads.tsx'

const $ = (selector: string) => document.querySelector<HTMLElement>(selector)
const $$ = (selector: string) => [...document.querySelectorAll<HTMLElement>(selector)]
/** Its lines as read: a day's header, or a row's title, where it lives and how long ago. */
const lines = () => $$('.all-threads .palette__list > li').map((li) => li.matches('.palette__group') ? `# ${li.textContent}`
  : [li.querySelector('.palette__title')?.textContent, li.querySelector('.all-threads__place')?.textContent ?? '', li.querySelector('.all-threads__ago')?.textContent ?? ''].join(' | '))
const field = '.all-threads .palette__input'

let ui: TestWindow | undefined
afterEach(async () => { await ui?.unmount(); ui = undefined; localStorage.clear(); vi.useRealTimers() })

// Local noon keeps all the recent rows under Today, even when the suite runs just after midnight.
const now = new Date(2026, 5, 10, 12).getTime()
const yesterday = new Date(2026, 5, 9, 23, 59).getTime()
const minutes = (n: number) => now - n * 60_000
const lead: ProfileRef = { name: 'lead', scope: 'user', dir: '/profiles/lead' }
const ledger: Project = { id: 'ledger', name: 'Ledger', settings: {}, conversations: { 'local-daemon': 'conv' }, conversationProfile: 'lead', createdAt: 1, updatedAt: 1, paths: ['/dev/ledger'], icon: '🧾' }
const inside = (id: string, title: string, rest: Partial<ThreadInfo> = {}) => testThread({
  id, title, cwd: '/dev/ledger', project: { root: '/dev/ledger', name: 'Ledger', id: 'ledger', icon: '🧾' }, profile: null, ...rest,
})
const outside = (id: string, title: string, root: string, rest: Partial<ThreadInfo> = {}) => testThread({ id, title, cwd: root, project: { root, name: root.split('/').at(-1)! }, profile: null, ...rest })
const threads = (): ThreadInfo[] => [
  inside('conv', 'Public site', { profile: lead, status: { state: 'blocked' }, activeAt: minutes(0), createdAt: minutes(300) }),
  inside('lane', 'Deploy to GitHub Pages', { parent: 'conv', status: { state: 'working' }, activeAt: minutes(5), createdAt: minutes(200) }),
  outside('scratch', 'What is listening on 5173?', '/home/me/dev/scratch', { activeAt: minutes(12), createdAt: minutes(100) }),
  outside('mail', 'Mail', '/home/me', { activeAt: minutes(30), createdAt: minutes(400) }),
  inside('old', 'Fix the date parsing', { activeAt: yesterday, createdAt: yesterday - 4 * 60 * 60_000 }),
]
const mount = async (methods: Record<string, (params: any) => unknown> = {}) => {
  vi.useFakeTimers({ toFake: ['Date'], now, shouldAdvanceTime: true })
  const m = fakeMachine({
    threads: threads(), features: [...FEATURES],
    values: { projects: [ledger] as never },
    methods: {
      'thread.watch': () => new Promise(() => {}),
      'pane.open': () => null,
      'profile.ui': () => ({ hash: 'none', entries: [] }),
      ...methods,
    },
    archived: [inside('gone', 'Retired idea', { archived: true, activeAt: minutes(60) })],
  })
  ui = await mountUi({ window: true, machines: [m], select: { thread: 'mail' } })
  await ui.until(() => Boolean($('.app__sidebar .psb-row')), 'the sidebar')
  return m
}

it('says the day: Today, Yesterday, the weekday, then the date', () => {
  const midnight = new Date(2026, 5, 10).getTime()
  expect(dayOf(midnight, midnight)).toBe('Today')
  expect(dayOf(midnight - 1, midnight)).toBe('Yesterday')
  expect(dayOf(now - 60_000, now)).toBe('Today')
  expect(dayOf(now - 24 * 3_600_000, now)).toBe('Yesterday')
  expect(dayOf(now - 3 * 24 * 3_600_000, now)).toBe(new Date(now - 3 * 24 * 3_600_000).toLocaleDateString(undefined, { weekday: 'long' }))
  expect(dayOf(now - 30 * 24 * 3_600_000, now)).not.toMatch(/day$/)
  // The home folder is no place; another folder is said as from home.
  expect(folderOf('/home/me')).toBeUndefined()
  expect(folderOf('/Users/me/dev/scratch')).toBe('~/dev/scratch')
})

it('lists every thread flat, newest first under day headers, each ending with where it lives', async () => {
  await mount()
  await ui!.press('mod+l')
  await ui!.until(() => lines().length === 7, 'All threads')
  expect(lines()).toEqual([
    '# Today',
    'Public site | Ledger | now',
    'Deploy to GitHub Pages | Ledger · lane | 5m',
    'What is listening on 5173? | ~/dev/scratch | 12m',
    'Mail |  | 30m',
    '# Yesterday',
    'Fix the date parsing | Ledger | 12h',
  ])
  // The one shown is lit; unread ones semibold.
  expect($('.navigator__row.is-active .palette__title')?.textContent).toBe('Mail')
  // The sidebar doesn't change.
  expect($('.app__sidebar .psb-row')).not.toBeNull()
})

it('searches titles, projects and folders; ⌃P lists the projects; ⌥A brings in the archived', async () => {
  await mount()
  await ui!.press('mod+l')
  await ui!.until(() => Boolean($(field)), 'All threads')
  await ui!.type(field, 'scratch')
  await ui!.until(() => lines()[0]?.startsWith('What is listening') === true, 'a folder found')
  await ui!.type(field, 'ledger deploy')
  await ui!.until(() => lines()[0]?.startsWith('Deploy to GitHub Pages') === true, 'a project and a title found')
  await ui!.type(field, '')
  await ui!.key('ctrl+p')
  await ui!.until(() => $$('.navigator__row--project').length === 1 && $$('.navigator__row--thread').length === 0, 'the projects alone')
  await ui!.key('ctrl+p')
  await ui!.key('alt+a')
  await ui!.until(() => lines().some((l) => l.startsWith('Retired idea')), 'the archived')
  expect($('.navigator__row.is-archived .palette__title')?.textContent).toBe('Retired idea')
})

it('opens a thread on ⏎, and beside the one shown on ⌘⏎', async () => {
  await mount()
  await ui!.press('mod+l')
  await ui!.until(() => lines().length === 7, 'All threads')
  await ui!.type(field, 'deploy')
  await ui!.until(() => lines()[0]?.startsWith('Deploy') === true, 'found')
  await ui!.key('mod+enter')
  const beside = () => ui!.calls.find((c) => c.method === 'action.run' && c.params.id === 'pane.open')?.params.params
  await ui!.until(() => !$('.all-threads') && Boolean(beside()), 'opened beside')
  expect(beside()).toMatchObject({ thread: 'mail', kind: 'thread', params: { thread: 'lane' } })
  await ui!.press('mod+l')
  await ui!.until(() => Boolean($(field)), 'again')
  await ui!.type(field, 'deploy')
  await ui!.until(() => lines()[0]?.startsWith('Deploy') === true, 'found again')
  await ui!.key('enter')
  await ui!.until(() => $('.app__titlebar')?.textContent?.includes('Deploy to GitHub Pages') === true, 'shown')
})

it('says in the window what failed once it closed: opening a thread beside the one shown', async () => {
  const error = vi.spyOn(console, 'error').mockImplementation(() => {})
  await mount({ 'pane.open': () => { throw new Error('No room beside it') } })
  await ui!.press('mod+l')
  await ui!.until(() => lines().length === 7, 'All threads')
  await ui!.type(field, 'deploy')
  await ui!.until(() => lines()[0]?.startsWith('Deploy') === true, 'found')
  await ui!.key('mod+enter')
  await ui!.until(() => !$('.all-threads') && Boolean($('.superego-dialog')?.textContent?.includes('No room beside it')), 'the failure said')
  expect($('.superego-dialog')?.textContent).toContain('All threads')
  expect($('.superego-dialog')?.textContent).toContain('Couldn’t open Deploy to GitHub Pages: No room beside it')
  expect(error).toHaveBeenCalledWith('All threads: Couldn’t open Deploy to GitHub Pages', expect.any(Error))
  error.mockRestore()
})
