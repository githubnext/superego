// @vitest-environment happy-dom
// The @ menu's thread rows, in the window drawn whole over two machines: each thread by its status, its title (a
// project's conversation by its project's name, its machine after), its project's icon and name, what it is there
// (a lane), its machine where that's another, and how long ago; a lead found by its project's name and by its own
// title, a thread by its machine's name; and a row for the threads past the menu's, which offers them alone.
import { afterEach, expect, it } from 'vitest'
import { FEATURES, type Project, type ThreadInfo } from '@superegotools/protocol'
import { fakeMachine, mountUi, testThread, type TestWindow } from '@superegotools/sdk/testing'
import threads from '@superegotools/threads/ui'
import mentionsUi from '../src/ui.tsx'

const $ = (selector: string) => document.querySelector<HTMLElement>(selector)
const $$ = (selector: string) => [...document.querySelectorAll<HTMLElement>(selector)]
/** The menu's rows as read: its title, what's after it, and how long ago. */
const words = (part: Element | null) => [...part?.childNodes ?? []].filter((node) => !(node instanceof Element && node.matches('.project-icon'))).map((node) => node.textContent).join('')
const rows = () => $$('.completions__item').map((item) => ['.completions__label', '.completions__detail', '.completions__end']
  .map((part) => words(item.querySelector(part))).filter(Boolean).join(' | '))
const box = () => $('.composer textarea') as HTMLTextAreaElement

let ui: TestWindow | undefined
afterEach(async () => { await ui?.unmount(); ui = undefined; localStorage.clear() })

const now = Date.now()
const minutes = (n: number) => now - n * 60_000
const site = { root: '/dev/site', name: 'Site', id: 'site', icon: '🦊' }
const project: Project = { id: 'site', name: 'Site', settings: {}, conversations: { 'local-daemon': 'lead' }, conversationProfile: 'lead', createdAt: 1, updatedAt: 1, paths: ['/dev/site'], icon: '🦊' }
const at = (id: string, title: string, ago: number, rest: Partial<ThreadInfo> = {}) => testThread({ id, title, cwd: '/dev/site', project: site, profile: null, activeAt: minutes(ago), ...rest })
const here = [
  at('lead', 'Linux & Windows support', 3, { status: { state: 'blocked' } }),
  at('lane', 'Port the shell', 20, { parent: 'lead', status: { state: 'working' } }),
  at('notes', 'Release notes', 90),
  at('mine', 'Scratch', 0, { project: { root: '/home/me', name: 'me' }, cwd: '/home/me' }),
]
const there = [
  at('far', 'Wayland clipboard', 45, { parentAt: { machine: 'local-daemon', thread: 'lead' } }),
  at('box', 'Dashboards', 200, { project: { root: '/srv/ops', name: 'ops' }, cwd: '/srv/ops' }),
  ...Array.from({ length: 4 }, (_, i) => at(`old${i}`, `Old idea ${i}`, 3000 + i, { project: { root: '/srv/ops', name: 'ops' }, cwd: '/srv/ops' })),
]
const methods = { 'thread.watch': () => new Promise(() => {}), 'profile.ui': () => ({ hash: 'none', entries: [] }) }

const mount = async (remote: ThreadInfo[] = there, projects: Project[] = []) => {
  const local = fakeMachine({ id: 'local', label: 'Mac', threads: here, features: [...FEATURES], values: { projects: [project] as never }, methods })
  const workbox = fakeMachine({ id: 'workbox', label: 'workbox', threads: remote, features: [...FEATURES], values: { projects: projects as never }, methods })
  ui = await mountUi({ window: true, extensions: [threads, mentionsUi], machines: [local, workbox], select: { thread: 'mine' } })
  await ui.until(() => Boolean(box()), 'the composer')
}

it('draws each thread so it can be told apart, a lead as its project, and offers the rest alone', async () => {
  await mount()
  await ui!.type('.composer textarea', '@')
  await ui!.until(() => rows().length === 6, 'the menu')
  // What waits on you and what works first, then the most recent; past five, a row for the rest.
  expect(rows()).toEqual([
    'Site | Lead · Mac | 3m',
    'Port the shell | Site · lane | 20m',
    'Wayland clipboard | Site · lane on workbox | 45m',
    'Release notes | Site | 1h',
    'Dashboards | ops on workbox | 3h',
    '4 more threads',
  ])
  // Each with its status and its project's icon.
  expect($$('.completions__icon .superego-status').map((g) => [...g.classList].find((c) => c.startsWith('superego-status--')))).toEqual([
    'superego-status--question', 'superego-status--working', 'superego-status--idle', 'superego-status--idle', 'superego-status--idle',
  ])
  expect($$('.completions__detail .project-icon').map((icon) => icon.textContent)).toEqual(['🦊', '🦊', '🦊', '🦊', ''])

  // The rest, taken: threads alone.
  await ui!.key('up')
  await ui!.key('enter')
  await ui!.until(() => box().value === '@thread:' && rows().length === 9, 'every thread')
  expect(rows().at(-1)).toMatch(/^Old idea 3 \| ops on workbox \| /)
})

it('finds a lead by its project and by its own title, and a thread by its machine', async () => {
  await mount()
  await ui!.type('.composer textarea', '@site')
  await ui!.until(() => rows()[0]?.startsWith('Site |') === true, 'the lead first')
  expect(rows().slice(0, 4)).toEqual([
    'Site | Lead · Mac | 3m',
    'Port the shell | Site · lane | 20m',
    'Wayland clipboard | Site · lane on workbox | 45m',
    'Release notes | Site | 1h',
  ])
  await ui!.type('.composer textarea', '@linux')
  await ui!.until(() => rows().length === 1, 'the lead by its title')
  expect(rows()[0]).toBe('Site | Lead · Mac | 3m')
  await ui!.key('tab')
  await ui!.until(() => box().value === '@thread:lead ', 'the lead taken')

  await ui!.type('.composer textarea', '@workb')
  await ui!.until(() => rows().length === 6, "workbox's threads")
  expect(rows().slice(0, 2)).toEqual(['Wayland clipboard | Site · lane on workbox | 45m', 'Dashboards | ops on workbox | 3h'])
  await ui!.key('enter')
  await ui!.until(() => box().value === '@thread:workbox/far ', 'taken with its machine')
})

it('distinguishes leads by machine when a remote thread shares the local lead’s id', async () => {
  const conversations = { 'local-daemon': 'lead', 'workbox-daemon': '42' }
  await mount([at('42', 'Build queue', 1), at('lead', 'Regular thread', 2)], [{ ...project, conversations }])
  await ui!.type('.composer textarea', '@thread:lead')
  await ui!.until(() => rows().length === 3, 'both leads and the ordinary thread matching by id')
  expect(rows()).toEqual(['Site | Lead · Mac | 3m', 'Site | Lead · workbox | 1m', 'Regular thread | Site on workbox | 2m'])
  await ui!.key('down')
  await ui!.key('enter')
  await ui!.until(() => box().value === '@thread:workbox/42 ', 'the remote lead taken')
})
