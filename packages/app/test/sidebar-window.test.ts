// @vitest-environment happy-dom
// The window's sidebar (renderer/sidebar): a row a project, newest first or by name, saying what its conversation
// does; a row opening its conversation (this machine's) with the board beside it, or its empty conversation where
// there's none, whose first message starts it; the open project's other threads under it, every one, in the order they
// started, unread ones marked; Superego's row at the foot, its threads outside projects and their unread, opening its
// conversation; Settings under it; a row's right-click, to edit the project or its settings; and, before any project,
// the folders you've used to make one of; and New project landing in the empty conversation. Running on several
// machines: a conversation each, the one last opened shown, a line per machine named after it, its chip after; on one,
// read as on one (its machine's chip where it isn't this computer); a machine offline kept, muted. Folding a project
// to its row and word, kept, and skipped by stepping. ⌘1–⌘9 open the projects in its order.
import { createElement } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { fakeMachine, mountUi, testThread, type TestWindow } from '../../sdk/src/testing.ts'
import { defineAction as appAction, obj, str, FEATURES, type Project, type ProfileRef, type ThreadInfo } from '@superegotools/protocol'
import { defineAction, defineUiExtension, type SidebarFilter } from '../src/renderer/sdk-ui.ts'

const $ = (selector: string) => document.querySelector<HTMLElement>(selector)
const $$ = (selector: string) => [...document.querySelectorAll<HTMLElement>(selector)]
/** The sidebar, while it shows. */
const LIST = 'sidebar'
const shownSidebar = () => $('.app__sidebar .psb') ? LIST : undefined
/** The title bar's: the thread shown, a project's conversation by its project's name and then its own title. */
const title = () => `${$('.app__titlebar .titlebar__title')?.textContent ?? ''}${$('.app__titlebar .thread__title[data-title]')?.dataset.title ? ` (${$('.app__titlebar .thread__title[data-title]')!.dataset.title})` : ''}`
const row = (id: string) => $(`.psb [data-project="${id}"]`)
const names = () => $$('.psb-project .psb-row .psb-row__title').map((el) => el.textContent)
const line = (id: string) => row(id)?.querySelector('.psb-row__line')?.textContent
// The threads' lines among the projects and Pinned (not Superego's, at the foot).
const others = () => $$('.psb__body .psb-other').map((el) => el.querySelector('.psb-other__title')?.textContent ?? el.textContent)
const menuItem = (text: string) => $$('.superego-menu .superego-menu__item').find((i) => i.textContent?.includes(text))

let ui: TestWindow | undefined
afterEach(async () => { await ui?.unmount(); ui = undefined; localStorage.clear() })

const now = Date.now()
const lead: ProfileRef = { name: 'lead', scope: 'user', dir: '/profiles/lead' }
/** A project, with this machine's lead (`lead`: its thread's id; the fake machine's daemon is `local-daemon`). */
const project = (id: string, name: string, createdAt: number, lead?: string): Project =>
  ({ id, name, settings: {}, ...(lead ? { conversations: { 'local-daemon': lead } } : {}), conversationProfile: 'lead', createdAt, updatedAt: createdAt, paths: [`/dev/${id}`], icon: '🧾' })
const inside = (id: string, where: string, rest: Partial<ThreadInfo> & { profile?: ProfileRef | null } = {}) => testThread({
  id, title: id, cwd: `/dev/${where}`, project: { root: `/dev/${where}`, name: where, id: where }, createdAt: now - 60_000, activeAt: now - 60_000, profile: null, ...rest,
})
const listed = (): ThreadInfo[] => [
  inside('site-lead', 'site', { title: 'Ship the site', profile: lead }),
  inside('lane-a', 'site', { parent: 'site-lead', status: { state: 'working' } }),
  inside('lane-b', 'site', { parent: 'site-lead', status: { state: 'working' } }),
  // Earlier 1 the last active, Earlier 5 the last started.
  ...[1, 2, 3, 4, 5].map((n) => inside(`Earlier ${n}`, 'site', { activeAt: now - n * 60_000, createdAt: now - (16 - n) * 60_000 })),
  inside('tuna-lead', 'tuna', { title: 'Combo mode', profile: lead, status: { state: 'done' }, panes: [{ id: 'b1', kind: 'board' }] }),
  testThread({ id: 'loose', title: 'Loose', cwd: '/scratch', project: { root: '/scratch', name: 'scratch' }, profile: null }),
]
const machine = (projects: Project[], threadList = listed(), snoozed: ThreadInfo[] = []) => fakeMachine({
  threads: threadList, snoozed, features: [...FEATURES],
  values: { projects: projects as never, 'project.settings': [{ key: 'tone', title: 'Tone', schema: { type: 'string' } }] as never },
  methods: {
    'thread.watch': () => new Promise(() => {}),
    'thread.send': () => null,
    'pane.open': () => { if (paneFails) { paneFails = false; throw new Error('the daemon is busy') } return null },
    // Lead's own UI (its board) isn't under test.
    'profile.ui': () => ({ hash: 'none', entries: [] }),
    'project.create': () => null,
    'project.update': ({ id }: { id: string }) => projects.find((p) => p.id === id),
    'thread.start': (params: { cwd: string; title: string }) => inside('field-lead', 'field', { title: params.title, profile: lead }),
    // A project's default profile: unpicked, yours (lead), until it's picked.
    'profile.list': () => [{ name: 'lead', scope: 'user', dir: '/p/lead', allowed: true }, { name: 'scout', scope: 'user', dir: '/p/scout', allowed: true }],
    'profile.default': () => picked === undefined
      ? { root: '/dev/field', profile: 'lead', from: 'user', fallback: { profile: 'lead', from: 'user' } }
      : { root: '/dev/field', profile: picked, from: 'project', picked, fallback: { profile: 'lead', from: 'user' } },
    'profile.setDefault': ({ profile }: { profile?: string }) => { picked = profile; return null },
  },
})
let picked: string | undefined
/** The next pane.open fails, once. */
let paneFails = false
const PROJECTS = [project('tuna', 'Tuna', 1, 'tuna-lead'), project('site', 'Site', 3, 'site-lead'), project('field', 'Field notes', 2)]
/**
 * Superego's agent, as superego-agent opens its conversation on ⌘0 and from the row: a hidden thread of its own
 * (`facts['superego-agent']`), while `on`.
 */
let agentOn = true
const agent = defineUiExtension({
  name: 'superego-agent', version: '0.0.0', api: '^5.75',
  setup(superego) {
    superego.action(defineAction({ id: 'superego-agent.open', title: 'Open Superego', keys: 'mod+0', when: () => agentOn, run: (_params, c) => c.select({ machine: 'local', thread: 'agent' }) }))
  },
})
/** A row of its own among a project's settings (`project.settings`). */
const rows = defineUiExtension({
  name: 'rows', version: '0.0.0', api: '^5.97',
  setup(superego) {
    superego.slot('project.settings', ({ machine, project }) => createElement('div', { className: 'setting project-setting rows-own' }, `${project.name} on ${machine.id}`))
  },
})
/** A board opened beside a project's conversation as its row opens it (`conversation`, as Lead's), and notes that aren't. */
const board = defineUiExtension({
  name: 'board', version: '0.0.0', api: '^5.75',
  setup(superego) {
    superego.pane('board', { title: 'Board', component: () => null, conversation: true })
    superego.pane('notes', { title: 'Notes', component: () => null })
  },
})
beforeEach(() => { agentOn = true; picked = undefined; paneFails = false })
const mount = async (m = machine(PROJECTS), extensions: NonNullable<Parameters<typeof mountUi>[0]>['extensions'] = [agent, board]) => {
  ui = await mountUi({ window: true, extensions, machines: [m], select: { thread: 'loose' } })
  await ui.until(() => shownSidebar() === LIST, 'the sidebar')
  return m
}

it('lists projects in a stable order, each saying what its conversation does', async () => {
  const m = await mount()
  await ui!.until(() => names().length === 3, 'the projects')
  // Field notes has no thread: idle, after the rest, in a group of its own, dimmed.
  expect(names()).toEqual(['Site', 'Tuna', 'Field notes'])
  expect($$('.psb-idle .psb-row').map((el) => el.dataset.project)).toEqual(['field'])
  expect(row('site')?.querySelector('.psb-row__work')?.textContent).toBe('Ship the site')
  expect(row('site')?.querySelector('.psb-word')?.textContent).toBe('2 lanes working')
  expect(line('field')).toBe('Not started')
  expect(row('tuna')?.querySelector('.psb-word')?.textContent).toBe('unread')
  // Its lead's lanes under it, newest first, before its other threads (a level out on its tree); unread and at work as Threads marks them.
  expect(others()).toEqual(['lane-a', 'lane-b', 'Earlier 5', 'Earlier 4', 'Earlier 3', 'Earlier 2', 'Earlier 1'])
  expect($$('.psb-lane').map((el) => el.dataset.thread)).toEqual(['local/lane-a', 'local/lane-b'])
  expect($$('.psb-lane .superego-status')).toHaveLength(2)
  expect($$('.psb-project[data-of="site"] .psb-other').map((el) => el.style.getPropertyValue('--psb-level'))).toEqual(['2', '2', '1', '1', '1', '1', '1'])
  // Not this computer's: no chip.
  expect($$('.psb-lane .psb-chip')).toHaveLength(0)
  expect($('.psb-superego .psb-row__line')?.textContent).toBe('1 thread')

  // Something waits on you in its conversation (a decision on its board, say): it needs you.
  m.setThreads(listed().map((th) => th.id === 'site-lead' ? { ...th, facts: { waiting: 1 } } : th))
  await ui!.until(() => row('site')?.querySelector('.psb-word')?.textContent === 'needs you', 'needs you')

  // Alphabetical, from the ··· menu.
  $('.psb [aria-label="Projects options"]')!.click()
  await ui!.until(() => Boolean(menuItem('Alphabetical')), 'the sort menu')
  menuItem('Alphabetical')!.click()
  await ui!.until(() => names().join() === 'Site,Tuna,Field notes', 'by name, the idle still after the rest')
})

it("opens a project's lead with the board beside, its other threads under it; an empty lead conversation where there's none", async () => {
  const m = await mount()
  await ui!.until(() => Boolean(row('site')), "Site's row")
  row('site')!.click()
  await ui!.until(() => title().includes('Ship the site'), 'the lead shown')
  // Its title bar is the project's: its icon and name, not the plan's title, no project crumb and no profile chip.
  expect($('.app__titlebar .thread__title')?.textContent).toBe('Site')
  expect($('.app__titlebar .titlebar__icon .project-icon')?.textContent).toBe('🧾')
  expect($('.app__titlebar .titlebar__project')).toBeNull()
  expect($('.app__titlebar .thread__profile')).toBeNull()
  await ui!.until(() => m.calls.some((c) => c.method === 'action.run' && c.params.id === 'pane.open'), 'the board opened')
  expect(m.calls.filter((c) => c.params?.id === 'pane.open').map((c) => c.params.params)).toEqual([{ thread: 'site-lead', kind: 'board' }])
  // Every one of its other threads, newest started first, however recently each was active.
  expect(others().filter((o) => o.startsWith('Earlier'))).toEqual(['Earlier 5', 'Earlier 4', 'Earlier 3', 'Earlier 2', 'Earlier 1'])
  $$('.psb-other').find((el) => el.textContent?.includes('Earlier 2'))!.click()
  await ui!.until(() => title().includes('Earlier 2'), 'another thread of it shown')
  // A thread like any: its project, then its own title.
  expect($('.app__titlebar .titlebar__project')?.textContent).toBe('site')
  expect($('.app__titlebar .thread__title')?.textContent).toBe('Earlier 2')
  expect($('.app__titlebar .titlebar__icon')).toBeNull()

  // One with its board open already: not opened again.
  row('tuna')!.click()
  await ui!.until(() => title().includes('Combo mode'), "Tuna's conversation shown")
  await new Promise((resolve) => setTimeout(resolve, 50))
  expect(m.calls.filter((c) => c.params?.id === 'pane.open')).toHaveLength(1)

  // No lead here: its lead conversation, empty, and nothing started until its first message.
  row('field')!.click()
  await ui!.until(() => Boolean($('.thread-draft')), 'the lead conversation')
  expect($('.thread-draft__title')?.textContent).toBe('Field notes')
  expect(title()).toBe('Field notes')
  expect(row('field')?.classList.contains('is-selected')).toBe(true)
  expect(m.calls.some((c) => c.method === 'thread.start' || c.params?.id === 'thread.start')).toBe(false)
  await ui!.type('.thread-draft textarea', 'Index the notes')
  await ui!.key('enter')
  await ui!.until(() => m.calls.some((c) => c.params?.id === 'thread.start'), 'its thread started')
  expect(m.calls.find((c) => c.params?.id === 'thread.start')?.params.params).toEqual({ requestId: expect.any(String), cwd: '/dev/field', profile: 'lead', title: 'Field notes', prompt: 'Index the notes', conversation: true })
  // Starting until it's listed (this machine never lists it), never an empty main area.
  await ui!.until(() => $('.thread-draft__starting')?.textContent === 'Starting…', 'starting')
})

it("ignores another machine's lead", async () => {
  const projects = [{ ...project('site', 'Site', 3), conversations: { 'box-daemon': 'site-lead' } }]
  await mount(machine(projects))
  await ui!.until(() => Boolean(row('site')), "Site's row")
  expect(line('site')).toBe('Not started')
})


it('lands a project made in New project in its empty conversation', async () => {
  await mount(machine([]))
  ui!.registry.emit('project.made', { machine: 'local', project: project('field', 'Field notes', 2), joined: false })
  await ui!.until(() => Boolean($('.thread-draft')), 'the conversation')
  expect($('.thread-draft__title')?.textContent).toBe('Field notes')
  // A machine with a conversation of it already: none.
  ui!.registry.emit('project.made', { machine: 'local', project: project('tuna', 'Tuna', 1, 'tuna-lead'), joined: true })
  await new Promise((resolve) => setTimeout(resolve, 100))
  expect($('.thread-draft__title')?.textContent).toBe('Field notes')
})

it('opens the projects in its order with ⌘1–⌘9', async () => {
  await mount()
  await ui!.until(() => names().length === 3, 'the projects')
  await ui!.press('mod+2')
  await ui!.until(() => title().includes('Combo mode'), "the second, Tuna's conversation")
  await ui!.press('mod+1')
  await ui!.until(() => title().includes('Ship the site'), "the first, Site's")
  await ui!.press('mod+3')
  await ui!.until(() => $('.thread-draft__title')?.textContent === 'Field notes', "the third, Field notes' empty conversation")
  // No fourth: not offered, nothing runs.
  expect(await ui!.press('mod+4')).toBeUndefined()
  await expect(ui!.dispatch('project.goto', { index: 4 })).rejects.toThrow('The sidebar lists no project 4')
})

it('steps through it as it shows them with ⌘⇧] and ⌘⇧[, shown or hidden', async () => {
  await mount()
  await ui!.until(() => names().length === 3, 'the projects')
  const titled: Record<string, string> = { 'site-lead': 'Ship the site', 'tuna-lead': 'Combo mode' }
  const step = async (keys: string, to: string) => {
    await ui!.press(keys)
    await ui!.until(() => title().includes(titled[to] ?? to), `${keys} to ${to}`)
  }
  // From a thread it doesn't list, the first lead; then its lanes, then down its others, all of them, newest started
  // first; to the next lead.
  await step('mod+shift+]', 'site-lead')
  await step('mod+shift+]', 'lane-a')
  await step('mod+shift+]', 'lane-b')
  for (const n of [5, 4, 3, 2, 1]) await step('mod+shift+]', `Earlier ${n}`)
  await step('mod+shift+]', 'tuna-lead')
  await step('mod+shift+]', 'site-lead')
  await step('mod+shift+[', 'tuna-lead')
  // From a lane, up to its lead, down to the next.
  await ui!.select({ thread: 'lane-a' })
  await step('mod+shift+]', 'lane-b')
  await step('mod+shift+]', 'Earlier 5')
  await ui!.select({ thread: 'lane-a' })
  await step('mod+shift+[', 'site-lead')
  // Hidden, the same.
  await ui!.press('mod+/')
  await ui!.until(() => !shownSidebar(), 'the sidebar hidden')
  await step('mod+shift+[', 'tuna-lead')
  await ui!.press('mod+/')
  await ui!.until(() => shownSidebar() === LIST, 'the sidebar shown')
})

it('folds the inactive projects under an Inactive heading, kept across reloads, the one open in sight; none while focused or without any', async () => {
  const head = () => $('.psb-inactive__head')
  const twoIdle = [...PROJECTS, project('garden', 'Garden', 0)]
  await mount(machine(twoIdle))
  await ui!.until(() => names().length === 4, 'the projects')
  // After the rest, under its heading: Inactive, how many, open.
  expect(head()?.querySelector('.psb-inactive__name')?.textContent).toBe('Inactive')
  expect(head()?.querySelector('.psb-inactive__count')?.textContent).toBe('2')
  expect(head()?.getAttribute('aria-expanded')).toBe('true')
  expect(head()?.classList.contains('superego-selectable')).toBe(false)
  expect($$('.psb-inactive .psb-row').map((el) => el.dataset.project)).toEqual(['field', 'garden'])
  // A click folds them away, kept for this window across reloads (with the folds); ⌘1–⌘9 and ↑ ↓ pass them by.
  head()!.click()
  await ui!.until(() => names().join() === 'Site,Tuna', 'Inactive folded')
  expect(head()?.getAttribute('aria-expanded')).toBe('false')
  expect(head()?.querySelector('.psb-inactive__count')?.textContent).toBe('2')
  expect(JSON.parse(localStorage.getItem(Object.keys(localStorage).find((k) => k.includes('sidebar.folds'))!) ?? '[]')).toEqual(['inactive'])
  expect(await ui!.press('mod+3')).toBeUndefined()
  await ui!.select({ thread: 'tuna-lead' })
  row('tuna')!.focus()
  await ui!.key('down')
  await ui!.until(() => document.activeElement === head(), 'down from Tuna: the heading, no project under it')
  // The one whose empty conversation shows stays in sight, folded.
  await ui!.dispatch('thread.draft', { machine: 'local', cwd: '/dev/field', title: 'Field notes', heading: 'Field notes', conversation: true, profile: 'lead' })
  await ui!.until(() => names().join() === 'Site,Tuna,Field notes', 'Field notes in sight, its conversation shown')
  // → unfolds, ← folds, on the heading.
  head()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
  await ui!.until(() => names().length === 4, 'unfolded by →')
  head()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }))
  await ui!.until(() => head()?.getAttribute('aria-expanded') === 'false', 'folded by ←')
  // Focused on an inactive project: it alone, no heading.
  await ui!.dispatch('project.focus', { project: 'garden' })
  await ui!.until(() => names().join() === 'Garden', 'focused on Garden')
  expect(head()).toBeNull()
})

it('has no Inactive heading without an inactive project', async () => {
  await mount(machine(PROJECTS.filter((p) => p.id !== 'field')))
  await ui!.until(() => names().length === 2, 'the projects')
  expect($('.psb-inactive')).toBeNull()
})

it("marks the open project's unread threads", async () => {
  const threadList = listed().map((t) => t.id === 'Earlier 2' ? { ...t, status: { state: 'done' as const } } : t)
  await mount(machine(PROJECTS, threadList))
  await ui!.until(() => Boolean(row('site')), "Site's row")
  expect(row('site')?.querySelector('.psb-word')?.textContent).toBe('unread')
  row('site')!.click()
  await ui!.until(() => others().length === 7, 'its lanes and other threads')
  const unreadRows = $$('.psb-other').filter((el) => el.querySelector('.psb-other__title.is-unread'))
  expect(unreadRows.map((el) => el.querySelector('.psb-other__title')?.textContent)).toEqual(['Earlier 2'])
  expect(unreadRows[0]!.querySelector('.superego-status--done')).toBeTruthy()
  // The lanes at work marked too.
  expect($$('.psb-other .superego-status')).toHaveLength(3)
})

const stray = (id: string, state: 'done' | 'error' | 'idle', parent?: string) =>
  testThread({ id, title: id, cwd: '/scratch', project: { root: '/scratch', name: 'scratch' }, profile: null, status: { state }, ...(parent ? { parent } : {}) })

it("counts the unread outside projects on Superego's row, marked as the most pressing", async () => {
  // Outside: a finished one and a failed one, and a failed one under it (counted with its parent).
  await mount(machine(PROJECTS, [...listed(), stray('stray', 'done'), stray('broke', 'error'), stray('broke-child', 'error', 'broke')]))
  await ui!.until(() => $('.psb-superego .psb-foot__unread')?.textContent === '2 unread', 'Superego with unread')
  expect($('.psb-superego .psb-row__work')?.textContent).toBe('3 threads')
  expect($('.psb-superego .psb-foot__unread--error .superego-status--error')).toBeTruthy()
})

/** Superego's threads' lines at the foot, by title. */
const footLinesShown = () => $$('.psb-foot .psb-other').map((el) => el.querySelector('.psb-other__title')?.textContent)

it("unfolds Superego's threads under its row by its caret, the thread shown kept in sight folded, and how many more", async () => {
  const strays = Array.from({ length: 30 }, (_, i) => stray(`stray ${i}`, 'idle'))
  await mount(machine(PROJECTS, [...listed(), ...strays]))
  // Folded: only the thread shown (Loose) is in sight.
  await ui!.until(() => footLinesShown().join() === 'Loose', 'the thread shown, folded')
  expect($('.psb-superego')?.getAttribute('aria-expanded')).toBe('false')
  $('.psb-superego .psb-caret')!.click()
  await ui!.until(() => footLinesShown().length > 1, 'unfolded')
  expect($('.psb-superego')?.getAttribute('aria-expanded')).toBe('true')
  // What fits of 31, then how many more, All threads having them all.
  const more = $('.psb-foot__more')!
  expect(Number(more.textContent!.split(' ')[0])).toBe(31 - footLinesShown().length)
  expect(more.textContent).toContain('All threads')
  // A line opens its thread.
  $$('.psb-foot .psb-other').find((el) => el.textContent?.includes('stray 3'))!.click()
  await ui!.until(() => title().includes('stray 3'), 'the thread shown')
  // ← on Superego's row folds them: the one shown stays.
  $('.psb-superego')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }))
  await ui!.until(() => footLinesShown().join() === 'stray 3', 'folded, the one shown kept')
  // Kept as this window left it.
  expect(localStorage.getItem('superego.sidebar.superego.open')).toBeNull()
  $('.psb-superego')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
  await ui!.until(() => localStorage.getItem('superego.sidebar.superego.open') === 'true', 'kept unfolded')
})

it("lists a thread outside projects that another started under it at the foot, a step in, lit while it shows", async () => {
  await mount(machine(PROJECTS, [...listed(), stray('stray', 'idle'), stray('stray-child', 'idle', 'stray')]))
  await ui!.until(() => Boolean($('.psb-superego .psb-caret')), "Superego's caret")
  $('.psb-superego .psb-caret')!.click()
  await ui!.until(() => footLinesShown().includes('stray-child'), 'the child listed')
  const child = $$('.psb-foot .psb-other').find((el) => el.textContent?.includes('stray-child'))!
  expect(child.dataset.depth).toBe('1')
  expect(footLinesShown().indexOf('stray-child')).toBe(footLinesShown().indexOf('stray') + 1)
  // Counted with its parent.
  expect($('.psb-superego .psb-row__work')?.textContent).toBe('2 threads')
  child.click()
  await ui!.until(() => title().includes('stray-child') && $$('.psb-foot .psb-other.is-selected').length === 1, 'the child shown, its line lit')
  // Folded, it stays in sight alone.
  $('.psb-superego .psb-caret')!.click()
  await ui!.until(() => footLinesShown().join() === 'stray-child', 'folded, the child kept')
})

it("steps through Superego's threads under its row with ⌘⇧] and ⌘⇧[, after the projects', as they show", async () => {
  await mount(machine(PROJECTS, [...listed(), stray('stray', 'idle'), stray('stray-child', 'idle', 'stray')]))
  await ui!.until(() => Boolean($('.psb-superego .psb-caret')), "Superego's caret")
  $('.psb-superego .psb-caret')!.click()
  await ui!.until(() => footLinesShown().includes('stray-child'), 'unfolded')
  // Drawn under its row, as a project's threads are under its: the row, then its lines, then the rest of the foot.
  const foot = $$('.psb-foot__rows > *')
  const drawn = footLinesShown()
  expect(foot.indexOf($('.psb-superego')!)).toBe(0)
  expect(foot.slice(1, 1 + drawn.length).map((el) => el.querySelector('.psb-other__title')?.textContent)).toEqual(drawn)
  expect(drawn).toEqual(['Loose', 'stray', 'stray-child'])
  const step = async (keys: string, to: string) => {
    await ui!.press(keys)
    await ui!.until(() => title().includes(to), `${keys} to ${to}`)
  }
  // From the projects' last, down through its lines in the order drawn, then around to the first project's lead.
  await ui!.select({ thread: 'tuna-lead' })
  for (const to of drawn) await step('mod+shift+]', to!)
  await step('mod+shift+]', 'Ship the site')
  // And back up.
  await step('mod+shift+[', 'stray-child')
  await step('mod+shift+[', 'stray')
  // Folded, only the one shown stays drawn, and stepped to: from it, on to the first project's.
  $('.psb-superego .psb-caret')!.click()
  await ui!.until(() => footLinesShown().join() === 'stray', 'folded, the one shown kept')
  await step('mod+shift+]', 'Ship the site')
  await step('mod+shift+[', 'Combo mode')
})

it("says how many more of Superego's threads All threads has, and opens it", async () => {
  await mount(machine(PROJECTS, [...listed(), ...Array.from({ length: 40 }, (_, i) => stray(`stray ${i}`, 'idle'))]))
  await ui!.until(() => Boolean($('.psb-superego .psb-caret')), "Superego's caret")
  $('.psb-superego .psb-caret')!.click()
  await ui!.until(() => Boolean($('.psb-foot__all')), 'how many more')
  $('.psb-foot__all')!.click()
  await ui!.until(() => Boolean($('.superego-dialog, .navigator')), 'All threads')
})

it("opens Superego's conversation from its row at the foot, or ⌘0, its row lit while it shows; Settings under it", async () => {
  const m = fakeMachine({
    threads: listed(), features: [...FEATURES], values: { projects: PROJECTS as never },
    hidden: [testThread({ id: 'agent', title: 'Superego', facts: { 'superego-agent': true }, profile: null })],
    methods: { 'thread.watch': () => new Promise(() => {}), 'profile.ui': () => ({ hash: 'none', entries: [] }) },
  })
  await mount(m, [agent])
  $('.psb-superego')!.click()
  await ui!.until(() => $('.psb-superego')?.classList.contains('is-selected') === true && title().includes('Superego'), "Superego's conversation")
  // Its title bar: its mark and its name, no project.
  expect($('.app__titlebar .titlebar__icon .psb-superego__mark')).toBeTruthy()
  expect($('.app__titlebar .titlebar__project')).toBeNull()
  await ui!.select({ thread: 'loose' })
  await ui!.until(() => !$('.psb-superego')?.classList.contains('is-selected'), 'another shown')
  await ui!.press('mod+0')
  await ui!.until(() => $('.psb-superego')?.classList.contains('is-selected') === true, 'again, by ⌘0')
  // Settings: the foot's row, lit while it shows.
  $('.psb-settings')!.click()
  await ui!.until(() => Boolean($('.settings--pane')), 'Settings')
})

it("has no Superego row, and ⌘0 opens nothing, without its agent or while it's off everywhere", async () => {
  await mount(machine(PROJECTS), [])
  expect($('.psb-superego')).toBeNull()
  expect($('.psb-settings')).not.toBeNull()
  await ui!.unmount()
  agentOn = false
  await mount(machine(PROJECTS), [agent])
  expect($('.psb-superego')).toBeNull()
  await ui!.press('mod+0')
  expect(ui!.registry.router.offered('superego-agent.open')).toBe(false)
  expect($('.psb-superego')).toBeNull()
})

it("keeps the threads outside any project without Superego's agent: a plain Threads heading folds them, and how many more", async () => {
  agentOn = false
  const strays = Array.from({ length: 30 }, (_, i) => stray(`stray ${i}`, i === 2 ? 'done' : 'idle'))
  await mount(machine(PROJECTS, [...listed(), ...strays]), [agent])
  expect($('.psb-superego')).toBeNull()
  // Folded, the thread shown (Loose) still in sight, under its heading.
  await ui!.until(() => footLinesShown().join() === 'Loose', 'the thread shown, folded')
  const head = $('.psb-foot__head')!
  expect(head.querySelector('.psb-foot__name')?.textContent).toBe('Threads')
  expect(head.getAttribute('aria-expanded')).toBe('false')
  expect(head.querySelector('.psb-foot__unread')?.textContent).toBe('1 unread')
  // A click on it unfolds them, what fits and then how many more.
  head.click()
  await ui!.until(() => footLinesShown().length > 1, 'unfolded')
  expect($('.psb-foot__head')!.getAttribute('aria-expanded')).toBe('true')
  expect($('.psb-foot__more')?.textContent).toContain('All threads')
  expect(Number($('.psb-foot__more')!.textContent!.split(' ')[0])).toBe(31 - footLinesShown().length)
  // ← folds them.
  $('.psb-foot__head')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }))
  await ui!.until(() => footLinesShown().join() === 'Loose', 'folded again')
  // Collapsed, they're a group of their own, no Superego mark over them.
  await ui!.press('mod+/')
  await ui!.until(() => Boolean($('.psb-col__outside')), 'collapsed')
  expect($('.psb-col__superego')).toBeNull()
  expect($$('.psb-col__outside .psb-col__thread').length).toBe(5)
  expect($('.psb-col__outside .psb-col__more')?.textContent).toBe('+26')
})

it("says nothing of Superego's threads on its row while it has none, and no heading without its agent", async () => {
  await mount(machine(PROJECTS, listed().filter((th) => th.id !== 'loose')), [agent])
  await ui!.until(() => Boolean($('.psb-superego')), "Superego's row")
  expect($('.psb-superego .psb-row__line')).toBeNull()
  expect($('.psb-superego .psb-caret')).toBeNull()
  await ui!.unmount()
  agentOn = false
  await mount(machine(PROJECTS, listed().filter((th) => th.id !== 'loose')), [agent])
  expect($('.psb-foot__head')).toBeNull()
  expect($('.psb-settings')).not.toBeNull()
})

it("edits a project's name and icon, or its settings, from its row's right-click", async () => {
  const m = await mount(undefined, [agent, board, rows])
  await ui!.until(() => Boolean(row('field')), 'the rows')
  const menu = async () => {
    row('field')!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 }))
    await ui!.until(() => Boolean(menuItem('Edit project…')), 'the menu')
  }
  await menu()
  expect(menuItem('Project settings…')).toBeTruthy()
  await ui!.window!.click('Edit project…')
  await ui!.until(() => Boolean($('.edit-project #edit-project-icon')), 'Edit project')
  expect(($('.edit-project .new-project__identity input') as HTMLInputElement).value).toBe('Field notes')
  expect(($('#edit-project-icon') as HTMLInputElement).value).toBe('🧾')
  await ui!.type('.edit-project .new-project__identity input', 'Field guide')
  await ui!.window!.click('Save')
  await ui!.until(() => !$('.edit-project'), 'saved and closed')
  // Only what changed, on the project's machine.
  expect(m.calls.find((c) => c.params?.id === 'project.update')?.params.params).toEqual({ id: 'field', name: 'Field guide' })

  await menu()
  await ui!.window!.click('Project settings…')
  await ui!.until(() => $('.superego-dialog')?.textContent?.includes('Tone') === true, 'its settings')
  // Last, what an extension draws there itself.
  expect($('.superego-dialog .project-settings')!.lastElementChild!.textContent).toBe('Field notes on local')
  // Its default profile first: unpicked, yours; picked, the project's.
  const profile = () => $('.superego-dialog [aria-label="Default profile"]') as HTMLSelectElement | null
  await ui!.until(() => Boolean(profile()), 'its default profile')
  expect([...profile()!.options].map((o) => o.textContent)).toEqual(['Your default (lead)', 'lead (yours)', 'scout (yours)', 'None'])
  expect(profile()!.value).toBe('')
  profile()!.value = 'scout'
  profile()!.dispatchEvent(new Event('change', { bubbles: true }))
  await ui!.until(() => profile()?.value === 'scout', 'scout picked')
  expect(m.calls.find((c) => c.params?.id === 'profile.setDefault')?.params.params).toEqual({ id: 'field', profile: 'scout' })
})

it('says what a project is before there is one, and makes one of a folder used', async () => {
  const m = await mount(machine([], [testThread({ id: 'loose', title: 'Loose', cwd: '/Users/me/scratch', project: { root: '/Users/me/scratch', name: 'scratch' }, profile: null })]))
  await ui!.until(() => Boolean($('.psb-empty')), 'the empty state')
  expect($('.psb-empty p')?.textContent).toContain('A project is a folder you talk to')
  const folder = $('.psb-folder')!
  expect(folder.querySelector('.psb-folder__name')?.textContent).toBe('scratch')
  expect(folder.querySelector('.psb-folder__where')?.textContent).toBe('~')
  folder.click()
  await ui!.until(() => Boolean($('.new-project')), 'New project, on the folder')
  expect(($('.new-project .folder-field input') as HTMLInputElement).value).toBe('/Users/me/scratch')
  expect(m.calls.some((c) => c.params?.id === 'project.create')).toBe(false)
})

/**
 * Two machines: Site led on both (workbox's asking), with a side thread on workbox; Tuna with a folder on both but
 * running only here; Notes only on workbox.
 */
const twoMachines = (more: ThreadInfo[] = []) => {
  const leads = { 'local-daemon': 'site-lead', 'workbox-daemon': 'box-lead' }
  const site = { ...project('site', 'Site', 3), conversations: leads }
  const tuna = project('tuna', 'Tuna', 1, 'tuna-lead')
  const here = machine([site, tuna, project('field', 'Field notes', 2)], [
    ...listed(), inside('site-lead-2', 'site', { title: 'Older lead', profile: lead }),
  ])
  const box = fakeMachine({
    id: 'workbox', label: 'workbox', colour: 4, features: [...FEATURES],
    threads: [
      inside('box-lead', 'site', { title: 'Load tests', profile: lead, status: { state: 'blocked', kind: 'question' } }),
      inside('box-side', 'site', { title: 'Profile the daemon' }),
      // A lane of workbox's lead (an id this computer has too), and one it started.
      inside('lane-a', 'site', { title: 'Soak the daemon', parent: 'box-lead', status: { state: 'working' }, createdAt: now - 30_000 }),
      inside('box-sub', 'site', { title: 'Bench one run', parent: 'lane-a', createdAt: now - 20_000 }),
      inside('notes-lead', 'notes', { title: 'Index the notes', profile: lead }),
      inside('notes-side', 'notes', { title: 'Tag the notes' }),
      ...more,
    ],
    values: { projects: [{ ...site, paths: ['/home/site'] }, { ...tuna, paths: ['/home/tuna'] }, { ...project('notes', 'Notes', 0), paths: ['/home/notes'], conversations: { 'workbox-daemon': 'notes-lead' } }] as never },
    methods: { 'thread.watch': () => new Promise(() => {}), 'pane.open': () => null, 'profile.ui': () => ({ hash: 'none', entries: [] }) },
  })
  return { here, box }
}
const mountTwo = async (more: ThreadInfo[] = []) => {
  const { here, box } = twoMachines(more)
  ui = await mountUi({ window: true, machines: [here, box], select: { thread: 'loose' } })
  await ui.until(() => shownSidebar() === LIST && names().length === 4, 'the projects')
  return { here, box }
}
/** A project's lines per machine, as `machine: text`. */
const leadLines = (project: string) => $$(`.psb-lead[data-of="${project}"]`).map((el) => `${el.getAttribute('data-machine')}: ${el.textContent}`)
const leadLine = (project: string, machine: string) => $(`.psb-lead[data-of="${project}"][data-machine="${machine}"]`)
/** The machines' chips within, as `name (letters)`. */
const chips = (within: Element | null | undefined) => [...within?.querySelectorAll('.psb-chip') ?? []].map((el) => `${el.getAttribute('aria-label')} (${el.textContent})`)

it("lists each machine's conversation under a project running on several, opens the one last opened, and says the most pressing word", async () => {
  await mountTwo()
  // A line per machine, this computer's first, each named after its machine with its own word, its chip after it;
  // workbox's asks, so the project needs you.
  await ui!.until(() => leadLines('site').length === 2, 'a line per machine')
  expect(leadLines('site')).toEqual(['local: local2 lanes', 'workbox: workboxwoneeds you'])
  // The chip: two letters in the machine's colour, its whole name the tooltip's (and its label).
  const chip = leadLine('site', 'workbox')!.querySelector<HTMLElement>('.psb-chip')!
  expect(chip.style.color).toBe('var(--superego-machine-4)')
  expect(chip.getAttribute('aria-label')).toBe('workbox')
  // The row doesn't name a lead the lines under it do: how many machines, and its word.
  expect(line('site')).toBe('2 machinesneeds you')
  // Its other threads, workbox's named after the title; listed though another project's thread is shown.
  expect(others()).toContain('Profile the daemon')
  const side = $$('.psb-other').find((el) => el.textContent?.includes('Profile the daemon'))
  expect(chips(side)).toEqual(['workbox (wo)'])

  // The row opens this computer's lead, until workbox's is opened (here, or anywhere): then that.
  row('site')!.click()
  await ui!.until(() => title().includes('Ship the site'), "this computer's lead")
  leadLine('site', 'workbox')!.click()
  await ui!.until(() => title().includes('Load tests'), "workbox's lead")
  await ui!.select({ thread: 'loose' })
  row('site')!.click()
  await ui!.until(() => title().includes('Load tests'), "workbox's lead, opened by the row")
  // Kept for every window of the app, across reloads.
  expect(JSON.parse(localStorage.getItem(Object.keys(localStorage).find((k) => k.includes('sidebar.recent'))!) ?? '{}')).toMatchObject({ site: { machine: 'workbox', thread: 'box-lead' } })
})

it('reads a project with a folder on several machines but running on one as on one: its machine named only where it isn\'t this computer', async () => {
  const { box } = await mountTwo()
  // Tuna: a folder on workbox, but its lead and threads only here. The row is its lead; no line per machine, no chip.
  await ui!.until(() => Boolean(row('tuna')?.querySelector('.psb-row__work')), "Tuna's row")
  expect(line('tuna')).toMatch(/^Combo mode/)
  expect(leadLines('tuna')).toEqual([])
  expect(chips(row('tuna'))).toEqual([])
  expect($$('.psb-lead.is-none')).toHaveLength(0)
  // Notes: only on workbox, its chip after the name; its thread there not named again.
  expect(chips(row('notes'))).toEqual(['workbox (wo)'])
  expect(chips(row('notes')?.closest('.psb-project')?.querySelector('.psb-other'))).toEqual([])
  // ⌘⇧] from Tuna's lead: on to the next project's lead (Notes', on workbox), never a lead conversation.
  row('tuna')!.click()
  await ui!.until(() => title().includes('Combo mode'), "Tuna's lead")
  await ui!.press('mod+shift+]')
  await ui!.until(() => title().includes('Index the notes'), 'the next lead')
  expect($('.thread-draft')).toBeNull()
  expect(box.calls.some((c) => c.params?.id === 'thread.start')).toBe(false)
})

/** The row's Open on ▸ or Start on ▸, opened from its right-click: its items, each `machine: text` (disabled, marked so). */
const newLeadOn = async (project: string, menu: 'Open on' | 'Start on') => {
  rightClick(row(project)!)
  await ui!.until(() => Boolean(exactItem(menu)), `${project}'s menu`)
  exactItem(menu)!.click()
  await ui!.until(() => $$('.psb-lead-menu .superego-menu__item').length > 0, 'the machines')
  return $$('.psb-lead-menu .superego-menu__item').map((el) => `${el.dataset.machine}: ${el.textContent}${el.hasAttribute('data-disabled') ? ' (disabled)' : ''}`)
}
const leadOnItem = (machine: string) => $(`.psb-lead-menu .superego-menu__item[data-machine="${machine}"]`)!

it("starts a project's conversation on a machine from its right-click (Start on ▸), or opens the one there (Open on ▸)", async () => {
  await mountTwo()
  await ui!.until(() => Boolean(row('tuna')?.querySelector('.psb-row__work')), "Tuna's row")
  // Tuna: a folder here (its conversation) and on workbox (none), each in its colour.
  expect(await newLeadOn('tuna', 'Start on')).toEqual(['workbox: workbox'])
  expect(leadOnItem('workbox').querySelector<HTMLElement>('.psb-dot')!.style.color).toBe('var(--superego-machine-4)')
  // workbox: its empty conversation there, in its folder, naming this computer's.
  leadOnItem('workbox').click()
  await ui!.until(() => Boolean($('.thread-draft')), "Tuna's conversation on workbox")
  expect($('.thread-draft')?.textContent).toContain('Tuna on workbox')
  expect($('.thread-draft')?.textContent).toContain('On local: “Combo mode”')
  expect($('.thread-draft .start-chip')?.textContent).toBe('workbox')
  // This computer has one: that, not another.
  expect(await newLeadOn('tuna', 'Open on')).toEqual(['local: local'])
  leadOnItem('local').click()
  await ui!.until(() => title().includes('Combo mode'), "this computer's")
  // Site has one on both: each opens its own.
  expect(await newLeadOn('site', 'Open on')).toEqual(['local: local', 'workbox: workbox'])
  leadOnItem('workbox').click()
  await ui!.until(() => title().includes('Load tests'), "workbox's")
  // workbox out of reach: listed, not to be picked.
  await ui!.setMachine('workbox', { state: 'disconnected' })
  await ui!.until(() => leadLine('site', 'workbox')?.classList.contains('is-stale') === true, 'workbox offline')
  expect(await newLeadOn('tuna', 'Start on')).toEqual(['workbox: workboxoffline (disabled)'])
})

it("has one Start conversation (or Open conversation) in a project's right-click where it's on one machine", async () => {
  await mount()
  await ui!.until(() => names().length === 3, 'the projects')
  rightClick(row('field')!)
  await ui!.until(() => Boolean(exactItem('Start conversation')), "Field notes' menu")
  expect(exactItem('Start on')).toBeUndefined()
  exactItem('Start conversation')!.click()
  await ui!.until(() => $('.thread-draft__title')?.textContent === 'Field notes', 'its conversation')
  rightClick(row('tuna')!)
  await ui!.until(() => Boolean(exactItem('Open conversation')), "Tuna's menu")
  exactItem('Open conversation')!.click()
  await ui!.until(() => title().includes('Combo mode'), 'its conversation')
})

it("starts a new thread in the project from its right-click", async () => {
  await mount()
  await ui!.until(() => names().length === 3, 'the projects')
  rightClick(row('site')!)
  await ui!.until(() => Boolean(menuItem('New thread')), "Site's menu")
  // First in it.
  expect($$('.psb-row-menu .superego-menu__item')[0]?.textContent).toContain('New thread')
  menuItem('New thread')!.click()
  await ui!.until(() => Boolean($('.new-thread')), 'New thread')
  await ui!.until(() => $('.new-thread__project[aria-checked="true"]')?.dataset.project === 'site' && $('.new-thread__path')?.textContent === '/dev/site', 'in its folder')
})

it('opens a cached conversation after a cold reload and follows its machine back online', async () => {
  await mountTwo()
  await ui!.until(() => Boolean(leadLine('site', 'workbox')), 'workbox heard')
  await ui!.unmount()
  const kept = localStorage.getItem('superego.machines.heard')!
  const { here, box } = twoMachines()
  const { machine: _machine, ...entry } = box.entry
  // A reload keeps the sidebar, but workbox has not answered in this window.
  const clear = vi.spyOn(localStorage, 'clear').mockImplementation(() => {
    for (const key of Object.keys(localStorage)) localStorage.removeItem(key)
    localStorage.setItem('superego.machines.heard', kept)
  })
  try {
    ui = await mountUi({ window: true, machines: [here, { ...box, entry: { ...entry, features: [], state: 'disconnected' } }], select: { thread: 'loose' } })
  } finally { clear.mockRestore() }
  const seat = () => leadLine('site', 'workbox')!
  await ui.until(() => Boolean(seat()?.textContent?.includes('offline')), 'cached seat')
  seat().click()
  await ui.until(() => !title().includes('Loose'), 'left the local thread')
  expect($('.app__main')?.textContent).toContain('workbox is offline')
  const reconnected: string[] = []
  ui.registry.router.register(appAction({
    id: 'machine.reconnect', title: 'Reconnect', runs: 'app', expose: ['ui'], params: obj({ id: str() }),
    run({ id }) { reconnected.push(id); return null },
  }))
  await ui.window!.click('Retry')
  await ui.until(() => reconnected.includes('workbox'), 'retry the selected machine')
  const authUrl = 'https://login.tailscale.com/a/check'
  await ui.setMachine('workbox', { state: 'needs-login', errorKind: 'tailscale_auth', authUrl })
  await ui.until(() => Boolean($('.app__main')?.textContent?.includes('Sign in to Tailscale')), 'sign-in')
  await ui.setMachine('workbox', { state: 'disconnected' })
  await ui.until(() => Boolean($('.app__main')?.textContent?.includes('workbox is offline')), 'offline again')
  expect($('.app__main')?.textContent).not.toContain('Sign in')
  const watching = () => box.calls.some(({ method, params }) => method === 'thread.watch' && params.thread === 'box-lead')
  expect(watching()).toBe(false)
  await ui.setMachine('workbox', box.entry)
  await ui.until(() => title().includes('Load tests') && watching(), 'same conversation live')
  expect($('.app__main .thread__connection')).toBeNull()
})

it('offers Tailscale sign-in from a machine conversation and its other threads, even after dismissal', async () => {
  await mountTwo()
  const lead = () => leadLine('site', 'workbox')!
  const action = () => $('.thread__connection button')
  const authUrl = 'https://login.tailscale.com/a/check'
  await ui!.setMachine('workbox', { state: 'needs-login', errorKind: 'tailscale_auth', authUrl })
  await ui!.until(() => Boolean($('.machine-auth-notice')) && lead().textContent!.includes('sign in'), 'sign-in cue')
  expect(line('notes')).toBe('Index the notesworkbox · sign in')
  expect(action()).toBeNull()
  $('.machine-auth-notice .auth-notice__dismiss')!.click()
  await ui!.until(() => !$('.machine-auth-notice'), 'notice dismissed')
  lead().click()
  await ui!.until(() => title().includes('Load tests') && Boolean(action()), 'workbox conversation')
  expect(action()?.textContent).toBe('Sign in to Tailscale')
  expect($('.thread .transcript__more')).toBeNull()
  const open = vi.spyOn(window, 'open').mockImplementation(() => null)
  try {
    action()!.click()
    expect(open).toHaveBeenCalledWith(authUrl, '_blank', 'noopener,noreferrer')
  } finally { open.mockRestore() }

  $$('.psb-other').find((el) => el.textContent?.includes('Profile the daemon'))!.click()
  await ui!.until(() => title().includes('Profile the daemon') && Boolean(action()), 'ordinary thread')
  for (const patch of [{ authUrl: '' }, { authUrl: 'javascript:alert(1)' }, { state: 'disconnected' as const, authUrl }]) {
    await ui!.setMachine('workbox', patch)
    await ui!.until(() => lead().textContent!.includes('offline') && action()?.textContent === 'Retry', 'plain offline')
  }
  await ui!.setMachine('workbox', { state: 'needs-login', authUrl })
  await ui!.until(() => action()?.textContent === 'Sign in to Tailscale', 'sign-in returns')
  await ui!.setMachine('workbox', { state: 'connected' })
  await ui!.until(() => !action() && !lead().classList.contains('is-stale'), 'workbox reconnected')
  expect(lead().textContent).not.toContain('sign in')
})

it('keeps a machine offline listed, muted, and a project only there greyed, in its place', async () => {
  await mountTwo()
  await ui!.until(() => leadLines('site').length === 2, 'a line per lead')
  expect(row('notes')?.classList.contains('is-stale')).toBe(false)
  const before = names()
  const idle = $$('.psb-idle .psb-row').map((el) => el.dataset.project)
  expect(idle).toEqual(['field'])
  await ui!.setMachine('workbox', { state: 'disconnected' })
  await ui!.until(() => leadLine('site', 'workbox')?.classList.contains('is-stale') === true, "workbox's lead muted")
  expect(leadLines('site')[1]).toBe('workbox: workboxwooffline')
  // What it last said (its lead asking) isn't what the project's doing now: this computer's lead's lanes are.
  expect(row('site')?.querySelector('.psb-word')?.textContent).toBe('2 lanes working')
  expect(row('notes')?.classList.contains('is-stale')).toBe(true)
  expect(line('notes')).toBe('Index the notesworkbox · offline')
  // Its threads as last heard, Notes isn't idle: nothing moves as workbox comes and goes.
  expect(names()).toEqual(before)
  expect($$('.psb-idle .psb-row').map((el) => el.dataset.project)).toEqual(idle)
  await ui!.setMachine('workbox', { state: 'connected' })
  await ui!.until(() => row('notes')?.classList.contains('is-stale') === false, 'workbox back')
  expect(names()).toEqual(before)
})

const problem = () => $('.psb__body > .psb__problem')?.querySelector('.psb__problem-text')?.textContent

it("says a project it can't open is out of reach until it's in reach again, or dismissed", async () => {
  // Life: only on workbox, no conversation there yet.
  const box = fakeMachine({
    id: 'workbox', label: 'workbox', colour: 4, features: [...FEATURES], threads: [],
    values: { projects: [{ ...project('life', 'Life', 4), paths: ['/home/life'] }] as never },
    methods: { 'thread.watch': () => new Promise(() => {}), 'profile.ui': () => ({ hash: 'none', entries: [] }) },
  })
  ui = await mountUi({ window: true, machines: [machine(PROJECTS), box], select: { thread: 'loose' } })
  await ui.until(() => Boolean(row('life')), "Life's row")
  await ui.setMachine('workbox', { state: 'disconnected' })
  await ui.until(() => row('life')?.classList.contains('is-stale') === true, 'workbox offline')
  row('life')!.click()
  await ui.until(() => problem() === "Opening Life: Life isn't on a machine this window reaches now", 'out of reach')
  // workbox back: it's in reach, and nothing says otherwise.
  await ui.setMachine('workbox', { state: 'connected' })
  await ui.until(() => problem() === undefined, 'in reach again')
  // Out of reach again, said again; × dismisses it, though it still is.
  await ui.setMachine('workbox', { state: 'disconnected' })
  await ui.until(() => row('life')?.classList.contains('is-stale') === true, 'workbox offline again')
  row('life')!.click()
  await ui.until(() => problem() !== undefined, 'said again')
  $('.psb__body > .psb__problem .psb__problem-dismiss')!.click()
  await ui.until(() => problem() === undefined, 'dismissed')
  expect(row('life')?.classList.contains('is-stale')).toBe(true)
})

it("says a project that failed to open until it opens", async () => {
  await mount()
  await ui!.until(() => names().length === 3, 'the projects')
  // Site's board, opened beside its conversation, fails once.
  paneFails = true
  row('site')!.click()
  await ui!.until(() => problem() === 'Opening Site: the daemon is busy', 'the failure')
  row('site')!.click()
  await ui!.until(() => problem() === undefined, 'opened')
})

it("keeps a thread on the conversation profile its machine doesn't name with the others, shown or not", async () => {
  // Field notes names no conversation; two Lead threads in it (⌘N's, say), neither it.
  const threads = [...listed(), inside('plain', 'field', { title: 'Plain', profile: lead, createdAt: now - 1000 }), inside('older', 'field', { title: 'Older', profile: lead })]
  await mount(machine(PROJECTS, threads))
  await ui!.until(() => Boolean(row('field')), "Field notes' row")
  const field = () => $$('.psb-project[data-of="field"] .psb-other').map((el) => el.dataset.thread)
  const before = { lines: field(), word: line('field') }
  expect(before.lines).toEqual(['local/plain', 'local/older'])
  for (const id of ['plain', 'older', 'plain']) {
    $(`.psb-project[data-of="field"] .psb-other[data-thread="local/${id}"]`)!.click()
    await ui!.until(() => $(`.psb-project[data-of="field"] .psb-other[data-thread="local/${id}"]`)?.classList.contains('is-selected') === true, `${id} shown`)
    expect(field()).toEqual(before.lines)
    expect(line('field')).toBe(before.word)
    expect(row('field')?.querySelector('.psb-row__work')).toBeNull()
  }
})

it("folds a project to its row and word by its caret, as Threads does, skips what's folded when stepping, and keeps it", async () => {
  await mountTwo()
  await ui!.until(() => leadLines('site').length === 2, 'a line per lead')
  const caret = (id: string) => row(id)!.querySelector<HTMLElement>('.psb-caret')!
  // Field notes has nothing under it: nothing to fold.
  expect(row('field')!.querySelector('.psb-caret')).toBeNull()
  expect(caret('site').getAttribute('aria-label')).toBe('Collapse Site')
  caret('site').click()
  await ui!.until(() => leadLines('site').length === 0, 'Site folded')
  // The row and its word stay; nothing under it shows, and the row wasn't opened.
  expect(row('site')?.classList.contains('is-folded')).toBe(true)
  expect(row('site')?.getAttribute('aria-expanded')).toBe('false')
  expect(line('site')).toBe('2 machinesneeds you')
  expect($$('.psb-other[data-of="site"], .psb-project[data-of="site"] .psb-other')).toHaveLength(0)
  expect(title()).not.toContain('Ship the site')
  // Kept for this window, across reloads.
  expect(JSON.parse(localStorage.getItem(Object.keys(localStorage).find((k) => k.includes('sidebar.folds'))!) ?? '[]')).toEqual(['site'])

  // Stepping: the folded row's lead (the one it opens), none of what's folded; on to Tuna's lead.
  await ui!.press('mod+shift+]')
  await ui!.until(() => title().includes('Ship the site'), 'the folded row, as its lead')
  // The thread shown stays in sight under the fold, as Threads keeps it.
  await ui!.until(() => leadLines('site').length === 1, 'the lead shown, in sight')
  expect(row('site')?.classList.contains('is-selected')).toBe(false)
  await ui!.press('mod+shift+]')
  await ui!.until(() => title().includes('Combo mode'), "past the fold, to Tuna's lead")

  // → on the row unfolds it; ← folds it.
  row('site')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
  await ui!.until(() => leadLines('site').length === 2 && row('site')?.getAttribute('aria-expanded') === 'true', 'unfolded')
  row('site')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }))
  await ui!.until(() => leadLines('site').length === 0, 'folded again')
})

it("lists each machine's lanes under that machine's lead, its chip after them, folds them by the lead's caret, and steps through them", async () => {
  await mountTwo()
  await ui!.until(() => leadLines('site').length === 2, 'a line per lead')
  const site = $('.psb-project[data-of="site"]')!
  const lines = () => [...site.querySelectorAll<HTMLElement>('.psb-other')].map((el) => `${el.dataset.depth} ${el.querySelector('.psb-other__title')?.textContent}${el.querySelector('.psb-chip') ? ` (${el.querySelector('.psb-chip')!.textContent})` : ''}`)
  // This computer's conversation, its lanes a step in; workbox's, its lane and what that started a step further, chipped.
  expect(lines()).toEqual([
    '0 local', '1 lane-a', '1 lane-b', '0 workbox (wo)', '1 Soak the daemon (wo)', '2 Bench one run (wo)',
    '0 Profile the daemon (wo)', '0 Older lead', '0 Earlier 5', '0 Earlier 4', '0 Earlier 3', '0 Earlier 2', '0 Earlier 1',
  ])
  expect($$('.psb-lane').map((el) => el.dataset.thread)).toEqual(['local/lane-a', 'local/lane-b', 'workbox/lane-a'])
  // ⌘⇧]: workbox's lead, then its lanes as shown.
  leadLine('site', 'workbox')!.click()
  await ui!.until(() => title().includes('Load tests'), "workbox's lead")
  await ui!.press('mod+shift+]')
  await ui!.until(() => title().includes('Soak the daemon'), "down to workbox's lane")
  await ui!.press('mod+shift+]')
  await ui!.until(() => title().includes('Bench one run'), 'down to what it started')

  // Its caret folds workbox's lanes: its line stays; the thread shown, right under it.
  const caret = leadLine('site', 'workbox')!.querySelector<HTMLElement>('.psb-caret')!
  expect(caret.getAttribute('aria-label')).toBe('Collapse Load tests')
  caret.click()
  await ui!.until(() => leadLine('site', 'workbox')?.getAttribute('aria-expanded') === 'false', 'its lanes folded')
  expect(lines().slice(3, 5)).toEqual(['0 workbox (wo)', '1 Bench one run (wo)'])
  expect(title()).toContain('Bench one run')
  expect(JSON.parse(localStorage.getItem(Object.keys(localStorage).find((k) => k.includes('sidebar.folds'))!) ?? '[]')).toEqual(['thread:workbox/box-lead'])
  // Stepping skips what it hides: from workbox's lead, past its lanes.
  leadLine('site', 'workbox')!.click()
  await ui!.until(() => title().includes('Load tests') && lines().length === 11, "workbox's lead, its lanes out of sight")
  await ui!.press('mod+shift+]')
  await ui!.until(() => title().includes('Profile the daemon'), 'past the folded lanes')
  // → on its line unfolds them; ← folds them, then goes up to the project's row.
  const at = leadLine('site', 'workbox')!
  at.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
  await ui!.until(() => lines().length === 13, 'unfolded')
  leadLine('site', 'workbox')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }))
  await ui!.until(() => lines().length === 11, 'folded again')
  leadLine('site', 'workbox')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }))
  await ui!.until(() => document.activeElement === row('site'), "up to the project's row")
  // A lane's ←: up to its lead's line.
  const lane = $('.psb-lane[data-thread="local/lane-b"]')!
  lane.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }))
  await ui!.until(() => document.activeElement === leadLine('site', 'local'), "up to its lead's line")
})

const appSetting = async (key: string) => ((await window.superego.call('app', 'settings.watch', {})) as { value: { values: Record<string, unknown> } }).value.values[key]
/** The pinned threads' titles, as Pinned lists them. */
const pinnedTitles = () => $$('.psb-pinned .psb-pin-row .psb-other__title').map((el) => el.textContent)
/** A thread's line under its project, by its title. */
const otherLine = (title: string) => $$('.psb-project .psb-other').find((el) => el.querySelector('.psb-other__title')?.textContent === title)
const rightClick = (el: Element) => el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 }))
const exactItem = (text: string) => $$('.superego-menu .superego-menu__item').find((i) => i.textContent?.trim() === text)

it('lists the pinned threads above the projects, pins and unpins from a row, and steps through them first', async () => {
  await mount()
  await ui!.until(() => names().length === 3 && Boolean(otherLine('Earlier 3')), 'the projects')
  expect($('.psb-pinned')).toBeNull()

  // Right-click during the first 800 ms: opening the window isn't a swipe.
  const clock = vi.spyOn(performance, 'now').mockReturnValue(500)
  try { rightClick(otherLine('Earlier 3')!) } finally { clock.mockRestore() }
  await ui!.until(() => Boolean(exactItem('Pin')), 'its menu')
  exactItem('Pin')!.click()
  await ui!.until(() => pinnedTitles().join() === 'Earlier 3', 'pinned, in Pinned')
  expect(await appSetting('app.pins')).toEqual([{ machine: 'local', thread: 'Earlier 3' }])
  // Still under its project, in its place, a pin after it.
  expect($$('.psb-project .psb-other__title').map((el) => el.textContent).filter((o) => o?.startsWith('Earlier'))).toEqual(['Earlier 5', 'Earlier 4', 'Earlier 3', 'Earlier 2', 'Earlier 1'])
  expect(otherLine('Earlier 3')!.querySelector('.psb-pin')).not.toBeNull()
  expect(otherLine('Earlier 2')!.querySelector('.psb-pin')).toBeNull()
  // Pinned elsewhere (the title bar, the palette: the app's pins), a thread outside any project too, saying where it is.
  await ui!.dispatch('thread.pin', { machine: 'local', thread: 'loose' })
  await ui!.until(() => pinnedTitles().join() === 'Earlier 3,Loose', 'pinned from elsewhere, last')
  expect($$('.psb-pin-row .psb-other__where').map((el) => el.textContent)).toEqual(['Site', 'scratch'])
  // A project's conversation, pinned from the title bar (its row has Pin project, not this).
  await ui!.dispatch('thread.pin', { machine: 'local', thread: 'tuna-lead' })
  await ui!.until(() => pinnedTitles().join() === 'Earlier 3,Loose,Combo mode', 'its conversation pinned')
  expect(row('tuna')!.querySelector('.psb-pin')).not.toBeNull()

  // Stepping: the pinned first, then the projects', a pinned one not again.
  const step = async (to: string) => {
    await ui!.press('mod+shift+]')
    await ui!.until(() => title().includes(to), `on to ${to}`)
  }
  await ui!.select({ thread: 'loose' })
  await ui!.until(() => title().includes('Loose'), 'from a pinned thread')
  for (const to of ['Combo mode', 'Ship the site', 'lane-a', 'lane-b', 'Earlier 5', 'Earlier 4', 'Earlier 2', 'Earlier 1', 'Earlier 3']) await step(to)

  // Pinned folds by its heading, as a project does: only the thread shown stays; kept as projects' folds are.
  $('.psb-pinned__head')!.click()
  await ui!.until(() => $('.psb-pinned__head')?.getAttribute('aria-expanded') === 'false' && pinnedTitles().join() === 'Earlier 3', 'folded, the one shown in sight')
  expect(JSON.parse(localStorage.getItem(Object.keys(localStorage).find((k) => k.includes('sidebar.folds'))!) ?? '[]')).toEqual(['pinned'])
  await step('Ship the site')
  await ui!.until(() => pinnedTitles().length === 0, 'none in sight, folded')
  $('.psb-pinned__head')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
  await ui!.until(() => pinnedTitles().length === 3, 'unfolded by →')

  // Unpinned from Pinned's line: gone from both, the pin under its project too.
  rightClick($$('.psb-pin-row').find((el) => el.textContent?.includes('Earlier 3'))!)
  await ui!.until(() => Boolean(exactItem('Unpin')), 'its menu')
  exactItem('Unpin')!.click()
  await ui!.until(() => pinnedTitles().join() === 'Loose,Combo mode' && !otherLine('Earlier 3')!.querySelector('.psb-pin'), 'unpinned')
  expect(await appSetting('app.pins')).toEqual([{ machine: 'local', thread: 'loose' }, { machine: 'local', thread: 'tuna-lead' }])

  // Show pinned, from the ··· menu: the app's.
  $('.psb__actions [aria-label="Projects options"]')!.click()
  await ui!.until(() => Boolean(menuItem('Show pinned')), 'the ··· menu')
  menuItem('Show pinned')!.click()
  await ui!.until(() => !$('.psb-pinned'), 'Pinned hidden')
  expect(await appSetting('app.pins.shown')).toBe(false)
})

/** A narrowing of the sidebar, always on (as Focus's): Pinned is left out meanwhile. */
const BUSY: SidebarFilter = { title: 'Busy', shows: (thread) => thread.status.state === 'working', footer: () => 'Busy only' }
const narrowing = defineUiExtension({ name: 'narrowing', version: '0.0.0', api: '^5.13', setup: (superego) => superego.sidebarFilter(() => BUSY) })

it("narrows the projects' threads by what an extension lets through, its conversation kept; Pinned left out", async () => {
  await mount(machine(PROJECTS), [narrowing])
  await ui!.until(() => names().length === 3 && $('.psb__title')?.textContent === 'Busy', 'narrowed, saying so')
  await ui!.dispatch('thread.pin', { machine: 'local', thread: 'Earlier 3' })
  // Site's conversation heads its row; only its lanes at work under it; Tuna's conversation, though it's done.
  expect(others()).toEqual(['lane-a', 'lane-b'])
  expect(row('tuna')?.querySelector('.psb-row__work')?.textContent).toBe('Combo mode')
  expect($('.psb-pinned')).toBeNull()
  expect($('.psb__narrowed')?.textContent).toBe('Busy only')
})

it('keeps a pin on a machine offline as last heard, muted', async () => {
  await mountTwo()
  await ui!.dispatch('thread.pin', { machine: 'workbox', thread: 'box-side' })
  await ui!.dispatch('thread.pin', { machine: 'local', thread: 'Earlier 3' })
  await ui!.until(() => pinnedTitles().join() === 'Profile the daemon,Earlier 3', 'Pinned, in the order pinned')
  // Workbox offline: its pin stays, as last heard, muted; stepping passes it by.
  await ui!.setMachine('workbox', { state: 'disconnected' })
  const pinRow = (title: string) => $$('.psb-pin-row').find((el) => el.querySelector('.psb-other__title')?.textContent === title)
  await ui!.until(() => pinRow('Profile the daemon')?.classList.contains('is-stale') === true, 'muted, offline')
  expect(pinnedTitles()).toEqual(['Profile the daemon', 'Earlier 3'])
  expect(pinRow('Earlier 3')?.classList.contains('is-stale')).toBe(false)
  // Show pinned off: none.
  await window.superego.call('app', 'app.settings.set', { key: 'app.pins.shown', value: false })
  await ui!.until(() => !$('.psb-pinned'), 'Pinned hidden')
})

it("pins a project from its row's right-click: first, in the order pinned, a pin after its name; kept as an app setting", async () => {
  await mount()
  await ui!.until(() => names().length === 3, 'the projects')
  const pinProject = async (id: string, item: string) => {
    rightClick(row(id)!)
    await ui!.until(() => Boolean(exactItem(item)), `${item} in ${id}'s menu`)
    exactItem(item)!.click()
  }
  await pinProject('tuna', 'Pin project')
  await ui!.until(() => names().join() === 'Tuna,Site,Field notes', 'Tuna first')
  expect(row('tuna')!.querySelector('.psb-row__name [aria-label="Pinned project"]')).not.toBeNull()
  expect(row('site')!.querySelector('[aria-label="Pinned project"]')).toBeNull()
  // An idle one pinned leaves the idle at the bottom for the top, after the first pinned.
  await pinProject('field', 'Pin project')
  await ui!.until(() => names().join() === 'Tuna,Field notes,Site', 'Field notes pinned, second')
  expect($$('.psb-idle .psb-row')).toHaveLength(0)
  expect(await appSetting('projects.pins')).toEqual(['tuna', 'field'])
  // The thread pins are another list: Pinned (threads) has none.
  expect($('.psb-pinned')).toBeNull()
  await pinProject('tuna', 'Unpin project')
  await ui!.until(() => names().join() === 'Field notes,Site,Tuna', 'Tuna unpinned, in its place again')
  expect(await appSetting('projects.pins')).toEqual(['field'])
})

it('focuses on a project: only it and its pinned threads, a bar saying so, stepping inside it; × or Esc out', async () => {
  await mount()
  await ui!.until(() => names().length === 3, 'the projects')
  await ui!.dispatch('thread.pin', { machine: 'local', thread: 'Earlier 3' })
  await ui!.dispatch('thread.pin', { machine: 'local', thread: 'loose' })
  await ui!.until(() => pinnedTitles().length === 2, 'two threads pinned')
  rightClick(row('site')!)
  await ui!.until(() => Boolean(exactItem('Focus on project')), "Site's menu")
  exactItem('Focus on project')!.click()
  await ui!.until(() => names().join() === 'Site', 'only Site')
  expect($('.psb-focus__text')?.textContent).toBe('Focused on Site')
  expect(pinnedTitles()).toEqual(['Earlier 3'])
  // ⌘⇧] stays in it: from its last thread around to its first (Pinned's).
  await ui!.select({ thread: 'Earlier 1' })
  await ui!.press('mod+shift+]')
  await ui!.until(() => title().includes('Earlier 3'), 'around, inside the project')
  // Kept for this window, across reloads.
  expect(JSON.parse(localStorage.getItem(Object.keys(localStorage).find((k) => k.includes('sidebar.focus'))!) ?? 'null')).toBe('site')
  // ×: every project again.
  $('.psb-focus [aria-label="Show all projects"]')!.click()
  await ui!.until(() => names().length === 3 && !$('.psb-focus'), 'every project')
  // The action: the shown thread's project; Esc in the sidebar leaves it, the keyboard staying there.
  await ui!.select({ thread: 'tuna-lead' })
  await ui!.dispatch('project.focus', {})
  await ui!.until(() => names().join() === 'Tuna', 'focused on Tuna, by the action')
  row('tuna')!.focus()
  row('tuna')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
  await ui!.until(() => names().length === 3, 'Esc: every project')
  expect(document.activeElement?.closest('.psb')).toBeTruthy()
})

it('puts the keyboard in it from ⌃T, on the selected row: arrows go along the rows, ⏎ opens, ← → fold, Esc or ⌃T back to the prompt', async () => {
  await mount()
  await ui!.until(() => Boolean(otherLine('Earlier 2')), 'the projects')
  await ui!.select({ thread: 'Earlier 2' })
  await ui!.until(() => title().includes('Earlier 2') && Boolean($('.app__main .composer textarea')), 'the thread shown, its prompt')
  const prompt = () => $('.app__main .composer textarea')
  const inList = () => Boolean(document.activeElement?.closest('.app__sidebar .psb'))
  prompt()!.focus()
  await ui!.key('ctrl+t')
  await ui!.until(() => inList() && document.activeElement === otherLine('Earlier 2'), 'the selected row focused, in Projects')
  await ui!.key('down')
  await ui!.until(() => document.activeElement === otherLine('Earlier 1'), 'down a row')
  await ui!.key('enter')
  // Opened, as a click opens it: the prompt has the keyboard; ⌃T, back on its row.
  await ui!.until(() => title().includes('Earlier 1') && document.activeElement === prompt(), 'opened')
  await ui!.key('ctrl+t')
  await ui!.until(() => document.activeElement === otherLine('Earlier 1'), 'back on its row')
  // ← on a thread's line: its project's row; there, ← folds it and → unfolds it.
  await ui!.key('left')
  await ui!.until(() => document.activeElement === row('site'), "its project's row")
  await ui!.key('left')
  await ui!.until(() => row('site')?.getAttribute('aria-expanded') === 'false' && !otherLine('Earlier 2'), 'folded')
  await ui!.key('right')
  await ui!.until(() => row('site')?.getAttribute('aria-expanded') === 'true' && Boolean(otherLine('Earlier 2')), 'unfolded')
  await ui!.key('down')
  await ui!.until(() => document.activeElement === otherLine('lane-a'), 'down, its lead\'s first lane')
  // Esc: back to the prompt; ⌃T there and again: in and out.
  await ui!.key('escape')
  await ui!.until(() => document.activeElement === prompt(), 'Esc: the prompt')
  await ui!.key('ctrl+t')
  await ui!.until(() => inList() && document.activeElement === otherLine('Earlier 1'), 'in again')
  await ui!.key('ctrl+t')
  await ui!.until(() => document.activeElement === prompt(), '⌃T: back to the prompt')
  // Collapsed, in its column: on the thread's button.
  await ui!.key('mod+/')
  await ui!.until(() => !shownSidebar() && Boolean($('.app__sidebar .psb-col')), 'collapsed')
  await ui!.key('ctrl+t')
  await ui!.until(() => Boolean(document.activeElement?.closest('.app__sidebar .psb-col')), 'in the column')
})

it("nests a lead's lanes on another machine under it, that machine's chip after them, not among that machine's threads", async () => {
  const far = (thread: string) => ({ machine: 'local-daemon', thread })
  await mountTwo([
    inside('far-tuna', 'tuna', { title: 'Build on workbox', parentAt: far('tuna-lead'), quiet: true, status: { state: 'working' }, createdAt: now - 10_000 }),
    inside('far-site', 'site', { title: 'Soak far away', parentAt: far('site-lead'), quiet: true, status: { state: 'working' }, createdAt: now - 10_000 }),
  ])
  await ui!.until(() => leadLines('site').length === 2 && Boolean(otherLine('Build on workbox')), 'the lanes')
  const lines = (project: string) => [...$(`.psb-project[data-of="${project}"]`)!.querySelectorAll<HTMLElement>('.psb-other')]
    .map((el) => `${el.dataset.depth} ${el.querySelector('.psb-other__title')?.textContent}${el.querySelector('.psb-chip') ? ` (${el.querySelector('.psb-chip')!.textContent})` : ''}`)
  // Tuna still runs here alone: the row is its lead, its lane on workbox a step in, named by its chip; a lane.
  expect(leadLines('tuna')).toEqual([])
  expect(lines('tuna')).toEqual(['0 Build on workbox (wo)'])
  expect(otherLine('Build on workbox')!.classList.contains('psb-lane')).toBe(true)
  // Site: under this computer's lead, not workbox's, nor among its other threads.
  expect(lines('site').slice(0, 7)).toEqual(['0 local', '1 Soak far away (wo)', '1 lane-a', '1 lane-b', '0 workbox (wo)', '1 Soak the daemon (wo)', '2 Bench one run (wo)'])
  expect(lines('site').filter((l) => l.includes('Soak far away'))).toHaveLength(1)
  // Counted as its lead's lanes, and not as workbox's.
  expect(leadLines('site')).toEqual(['local: local3 lanes', 'workbox: workboxwoneeds you'])
  // Opened, it's workbox's thread; ⌘⇧[ goes up to its lead, here.
  otherLine('Build on workbox')!.click()
  await ui!.until(() => title().includes('Build on workbox'), 'the lane shown')
  await ui!.press('mod+shift+[')
  await ui!.until(() => title().includes('Combo mode'), "up to its lead, on this computer")
})

it('keeps the narrow drawer open when folding Inactive, Pinned, or Threads headings, and closes it on row picks', async () => {
  agentOn = false
  ui = await mountUi({ window: true, narrow: true, extensions: [agent, board], machines: [machine(PROJECTS)], select: { thread: 'loose' } })
  await ui.until(() => Boolean($('.app.is-narrow .app__mobilebar')), 'the narrow bar')
  await ui.dispatch('thread.pin', { machine: 'local', thread: 'Earlier 3' })

  const openDrawer = async () => {
    $('.app__mobilebar [aria-label="Projects"]')!.click()
    await ui!.until(() => Boolean($('.app__drawer .psb-inactive__head')) && Boolean($('.app__drawer .psb-pinned__head')) && Boolean($('.app__drawer .psb-foot__head')), 'the drawer open with headings')
  }
  await openDrawer()

  // Inactive heading: clicking it folds and unfolds without closing the drawer.
  expect($('.psb-inactive__head')?.getAttribute('aria-expanded')).toBe('true')
  $('.psb-inactive__head')!.click()
  await ui.until(() => $('.psb-inactive__head')?.getAttribute('aria-expanded') === 'false', 'Inactive folded')
  expect($('.app__drawer .psb')).not.toBeNull()
  $('.psb-inactive__head')!.click()
  await ui.until(() => $('.psb-inactive__head')?.getAttribute('aria-expanded') === 'true', 'Inactive unfolded')
  expect($('.app__drawer .psb')).not.toBeNull()

  // Pinned heading: clicking it folds without closing the drawer.
  expect($('.psb-pinned__head')?.getAttribute('aria-expanded')).toBe('true')
  $('.psb-pinned__head')!.click()
  await ui.until(() => $('.psb-pinned__head')?.getAttribute('aria-expanded') === 'false', 'Pinned folded')
  expect($('.app__drawer .psb')).not.toBeNull()

  // Threads heading (no Superego agent): clicking it toggles without closing the drawer.
  expect($('.psb-foot__head')?.getAttribute('aria-expanded')).toBe('false')
  $('.psb-foot__head')!.click()
  await ui.until(() => $('.psb-foot__head')?.getAttribute('aria-expanded') === 'true', 'Threads unfolded')
  expect($('.app__drawer .psb')).not.toBeNull()

  // Clicking a project row closes the drawer.
  row('site')!.click()
  await ui.until(() => !$('.app__drawer .psb'), 'drawer closed after picking a project')
})

function drag(row: HTMLElement, text: string, files: File[] = [], internal = false) {
  const types = ['text/plain', ...(files.length ? ['Files'] : []), ...(internal ? ['application/x-superego-internal'] : [])]
  const dataTransfer = { types, files, getData: () => text }
  return row.dispatchEvent(Object.assign(new Event('drop', { bubbles: true, cancelable: true }), { dataTransfer }))
}
const typed = () => ($('.dock textarea, .thread-draft textarea') as HTMLTextAreaElement | null)?.value
const picture = () => new File(['abc'], 'photo.png', { type: 'image/png' })

it('drops into the named machine and its thread, or an empty conversation, without sending', async () => {
  const { here, box } = await mountTwo()
  expect(drag(row('field')!, 'ignore', [], true)).toBe(true)
  expect(drag(row('field')!, 'ignore', [new File(['pdf'], 'file.pdf', { type: 'application/pdf' })])).toBe(true)
  expect(drag(row('field')!, 'first')).toBe(false)
  await ui!.until(() => typed() === 'first', 'empty conversation')
  expect(document.activeElement).toBe($('.thread-draft textarea'))
  drag(row('field')!, 'https://example.org', [picture()])
  await ui!.until(() => !!$('.thread-draft .attachment'), 'picture')
  drag(leadLine('site', 'workbox')!, 'remote')
  await ui!.until(() => typed() === 'remote', 'remote conversation')
  drag($('.psb [data-thread="workbox/lane-a"]')!, 'lane')
  await ui!.until(() => typed() === 'lane', 'remote lane')
  drag($('.psb [data-thread="local/lane-a"]')!, 'local')
  await ui!.until(() => typed() === 'local', 'same id here')
  drag(row('field')!, 'second')
  await ui!.until(() => typed() === 'first\n\nsecond', 'append')
  expect($('.thread-draft .attachment')).toBeTruthy()
  expect([...here.calls, ...box.calls].filter((c) => ['thread.start', 'thread.send'].includes(String(c.params.id)))).toEqual([])
})

it('keeps staged thread images across navigation, preferring pixels over browser text', async () => {
  await mount()
  await ui!.until(() => !!row('site'), 'site')
  drag(row('site')!, 'data:image/png;base64,YWJj')
  await ui!.until(() => !!$('.dock .attachment'), 'inline browser image')
  row('tuna')!.click()
  await ui!.until(() => !$('.dock .attachment'), 'other thread')
  drag(row('site')!, 'URL', [picture()])
  await ui!.until(() => $$('.dock .attachment').length === 2, 'both attachments')
  expect(typed()).toBe('')
})

it('reports unreadable files and does not redirect a late read to the next conversation', async () => {
  await mount()
  await ui!.until(() => !!row('site'), 'site')
  const big = Object.defineProperty(picture(), 'size', { value: 21 * 1024 * 1024 })
  drag(row('site')!, '', [big])
  await ui!.until(() => document.body.textContent?.includes('larger than 20 MB') === true, 'read error')
  let reader!: FileReader
  const read = vi.spyOn(FileReader.prototype, 'readAsDataURL').mockImplementation(function (this: FileReader) { reader = this })
  try {
    drag(row('site')!, '', [picture()])
    await ui!.until(() => !!reader, 'read started')
    drag(row('tuna')!, 'elsewhere')
    await ui!.until(() => typed() === 'elsewhere', 'navigated')
    await ui!.until(() => document.body.textContent?.includes('destination changed') === true, 'cancelled read')
    reader.onload?.call(reader, new ProgressEvent('load') as ProgressEvent<FileReader>)
    await Promise.resolve()
    expect($('.composer__reading')).toBeNull()
    expect($('.dock .attachment')).toBeNull()
    expect(typed()).toBe('elsewhere')
  } finally { read.mockRestore() }
})

it.each(['site', 'sketch'])('keeps rapid drops together until an explicit send to %s', async (id) => {
  const m = await mount(machine([...PROJECTS, project('sketch', 'Sketch', 0)]))
  await ui!.until(() => !!row(id), 'project')
  const sent = () => m.calls.filter((c) => ['thread.send', 'thread.start'].includes(String(c.params.id)))
  const finish: (() => void)[] = []
  const original = FileReader.prototype.readAsDataURL
  const read = vi.spyOn(FileReader.prototype, 'readAsDataURL').mockImplementation(function (this: FileReader, file) {
    finish.push(() => original.call(this, file))
  })
  try {
    drag(row(id)!, 'first')
    drag(row(id)!, '', [picture()])
    drag(row(id)!, 'second')
    drag(row(id)!, '', [new File(['def'], 'other.png', { type: 'image/png' })])
    await ui!.until(() => finish.length === 2 && typed() === 'first\n\nsecond', 'both batches')
    expect($('.composer__reading')).toBeTruthy()
    expect($('.composer__send')?.matches(':disabled')).toBe(true)
    await ui!.key('enter')
    finish[1]!()
    await ui!.key('ctrl+enter')
    expect(sent()).toEqual([])
    finish[0]!()
    await ui!.until(() => !$('.composer__reading'), 'reads complete')
    expect($$('.attachment__name').map((el) => el.textContent)).toEqual(['photo.png', 'other.png'])
    expect(sent()).toEqual([])
    await ui!.key('enter')
    await ui!.until(() => sent().length === 1, 'explicit send')
    expect(sent()[0]?.params.params).toMatchObject({ [id === 'site' ? 'text' : 'prompt']: 'first\n\nsecond', attachments: [{ name: 'photo.png' }, { name: 'other.png' }] })
    await ui!.until(() => !$('.composer__files') && !typed(), 'cleared')
  } finally { read.mockRestore() }
})

it.each(['click', 'drop'])('reports a drop superseded before mount by a %s and never replays it', async (via) => {
  await mount()
  await ui!.until(() => !!row('field'), 'project')
  drag(row('field')!, 'never delivered')
  if (via === 'click') row('site')!.click()
  else drag(row('site')!, 'here')
  await ui!.until(() => document.body.textContent?.includes('destination changed') === true, 'superseded')
  await ui!.until(() => typed() === (via === 'click' ? '' : 'here'), 'second destination')
  row('field')!.click()
  await ui!.until(() => !!$('.thread-draft textarea'), 'back')
  expect(typed()).toBe('')
})

it.each(['error', 'abort'] as const)('unblocks a draft after a reader %s without sending it', async (event) => {
  const m = await mount()
  await ui!.until(() => !!row('site'), 'project')
  drag(row('site')!, 'still here')
  await ui!.until(() => typed() === 'still here', 'draft')
  let reader!: FileReader
  const read = vi.spyOn(FileReader.prototype, 'readAsDataURL').mockImplementation(function (this: FileReader) { reader = this })
  try {
    drag($('.dock')!, '', [picture()])
    await ui!.key('enter')
    expect($('.composer__reading')).toBeTruthy()
    reader.dispatchEvent(new ProgressEvent(event))
    await ui!.until(() => !!$('.composer__error') && !$('.composer__reading'), 'read failed')
    expect(typed()).toBe('still here')
    expect(m.calls.some((c) => c.params.id === 'thread.send')).toBe(false)
    await ui!.key('enter')
    await ui!.until(() => typed() === '' && !$('.composer__error'), 'sent')
    expect(m.calls.find((c) => c.params.id === 'thread.send')?.params.params).not.toHaveProperty('attachments')
  } finally { read.mockRestore() }
})

it('ends a project with its snoozed threads, to All threads’ Snoozed; marks one back by itself; offers Snooze on a line', async () => {
  const back = listed().map((t) => t.id === 'Earlier 2' ? { ...t, unsnoozed: { at: now - 60_000, woke: 'needed' as const } } : t)
  const away = [inside('napping', 'site', { snoozed: { at: now - 60_000, until: now + 3 * 60 * 60_000 } }), inside('dozing', 'site', { snoozed: { at: now - 30_000 } })]
  await mount(machine(PROJECTS, back, away))
  await ui!.until(() => Boolean(otherLine('Earlier 2')), 'the projects')
  // Not listed under its project, but counted at its end.
  expect(others()).not.toContain('napping')
  await ui!.until(() => $('[data-of="site"] .psb-snoozed')?.textContent === '2 snoozed', 'counted')
  expect($('[data-of="tuna"] .psb-snoozed')).toBeNull()
  // Back by itself, as it needs you: a bell, saying so; the rest unmarked.
  expect(otherLine('Earlier 2')!.querySelector('.snooze-back[data-woke="needed"]')?.getAttribute('aria-label')).toBe('Back from snooze: needs you')
  expect(otherLine('Earlier 3')!.querySelector('.snooze-back')).toBeNull()
  // A line's right-click: Snooze ▸, before Archive.
  const clock = vi.spyOn(performance, 'now').mockReturnValue(500)
  try { rightClick(otherLine('Earlier 3')!) } finally { clock.mockRestore() }
  await ui!.until(() => Boolean(exactItem('Archive')), 'its menu')
  const items = $$('.psb-thread-menu .superego-menu__item').map((i) => i.textContent?.trim())
  expect(items.indexOf('Snooze')).toBe(items.indexOf('Archive') - 1)
  await ui!.key('escape')
  // The count opens All threads on the snoozed, the soonest back first.
  $('[data-of="site"] .psb-snoozed__link')!.click()
  await ui!.until(() => $$('.navigator [role=option] .palette__title').map((el) => el.textContent).join() === 'napping,dozing', 'the snoozed, in All threads')
  expect($$('.navigator .all-threads__ago').map((el) => el.textContent).at(-1)).toBe('until needed')
})
