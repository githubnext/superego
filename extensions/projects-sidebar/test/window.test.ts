// @vitest-environment happy-dom
// The Projects sidebar in the window, beside Threads: a row a project, newest first or by name, saying what its lead
// does; a row opening its lead (this machine's) with the board beside it, or its empty lead
// conversation where there's none, whose first message starts it; the open project's other threads under it,
// every one, in the order they started, unread ones marked; the foot, the threads outside projects and their unread, to Threads; the
// Threads rail dot, beside it, only for those; a row's right-click, to edit the project or its settings; and, before
// any project, the folders you've used to make one of; and New project landing in the lead conversation. Running on
// several machines: a lead each, the one last opened shown, a line per machine's lead, each named by a chip after its
// title; on one, read as on one (its machine's chip where it isn't this computer); a machine offline kept, muted.
// Folding a project to its row and word, kept, and skipped by stepping.
import { afterEach, expect, it } from 'vitest'
import { fakeMachine, mountUi, testThread, type TestWindow } from '@superego/sdk/testing'
import { FEATURES, type Project, type ProfileRef, type ThreadInfo } from '@superego/protocol'
import { defineUiExtension, type SidebarFilter } from '@superego/app/ui'
import threads from '@superego/threads/ui'
import sidebar from '../src/ui.tsx'
import { BOARD, LIST } from '../src/shared.ts'

const $ = (selector: string) => document.querySelector<HTMLElement>(selector)
const $$ = (selector: string) => [...document.querySelectorAll<HTMLElement>(selector)]
const rail = (label: string) => $(`.app__rail [aria-label="${label}"]`)!
const shownSidebar = () => $('.app__sidebar')?.getAttribute('data-sidebar')
const title = () => $('.app__titlebar .titlebar__title')?.textContent ?? ''
const row = (id: string) => $(`.psb [data-project="${id}"]`)
const names = () => $$('.psb-row .psb-row__title').map((el) => el.textContent)
const line = (id: string) => row(id)?.querySelector('.psb-row__line')?.textContent
const others = () => $$('.psb-other').map((el) => el.querySelector('.psb-other__title')?.textContent ?? el.textContent)
const menuItem = (text: string) => $$('.superego-menu .superego-menu__item').find((i) => i.textContent?.includes(text))

let ui: TestWindow | undefined
afterEach(async () => { await ui?.unmount(); ui = undefined; localStorage.clear() })

const now = Date.now()
const lead: ProfileRef = { name: 'lead', scope: 'user', dir: '/profiles/lead' }
/** A project, with this machine's lead (`lead`: its thread's id; the fake machine's daemon is `local-daemon`). */
const project = (id: string, name: string, createdAt: number, lead?: string): Project =>
  ({ id, name, settings: {}, ...(lead ? { machineSettings: { 'local-daemon': { leadThread: lead } } } : {}), createdAt, updatedAt: createdAt, paths: [`/dev/${id}`], icon: '🧾' })
const inside = (id: string, where: string, rest: Partial<ThreadInfo> & { profile?: ProfileRef | null } = {}) => testThread({
  id, title: id, cwd: `/dev/${where}`, project: { root: `/dev/${where}`, name: where, id: where }, createdAt: now - 60_000, activeAt: now - 60_000, profile: null, ...rest,
})
const listed = (): ThreadInfo[] => [
  inside('site-lead', 'site', { title: 'Ship the site', profile: lead }),
  inside('lane-a', 'site', { parent: 'site-lead', status: { state: 'working' } }),
  inside('lane-b', 'site', { parent: 'site-lead', status: { state: 'working' } }),
  // Earlier 1 the last active, Earlier 5 the last started.
  ...[1, 2, 3, 4, 5].map((n) => inside(`Earlier ${n}`, 'site', { activeAt: now - n * 60_000, createdAt: now - (16 - n) * 60_000 })),
  inside('tuna-lead', 'tuna', { title: 'Combo mode', profile: lead, status: { state: 'done' } }),
  testThread({ id: 'loose', title: 'Loose', cwd: '/scratch', project: { root: '/scratch', name: 'scratch' }, profile: null }),
]
const machine = (projects: Project[], threadList = listed()) => fakeMachine({
  threads: threadList, extensions: ['projects-sidebar'], features: [...FEATURES],
  values: { projects: projects as never, [BOARD]: {}, 'project.settings': [{ key: 'tone', title: 'Tone', schema: { type: 'string' } }] as never },
  methods: {
    'thread.watch': () => new Promise(() => {}),
    'pane.open': () => null,
    // Lead's own UI (its board) isn't under test.
    'profile.ui': () => ({ hash: 'none', entries: [] }),
    'project.create': () => null,
    'project.update': ({ id }: { id: string }) => projects.find((p) => p.id === id),
    'thread.start': (params: { cwd: string; title: string }) => inside('field-lead', 'field', { title: params.title, profile: lead }),
  },
})
const PROJECTS = [project('tuna', 'Tuna', 1, 'tuna-lead'), project('site', 'Site', 3, 'site-lead'), project('field', 'Field notes', 2)]
const mount = async (m = machine(PROJECTS)) => {
  ui = await mountUi({ window: true, extensions: [threads, sidebar], machines: [m], select: { thread: 'loose' } })
  await ui.until(() => Boolean(rail('Projects')), 'the Projects rail button')
  rail('Projects').click()
  await ui.until(() => shownSidebar() === LIST, 'the Projects sidebar')
  return m
}

it('lists projects in a stable order, each saying what its lead does', async () => {
  const m = await mount()
  await ui!.until(() => names().length === 3, 'the projects')
  // Field notes has no thread: idle, after the rest, in a group of its own, dimmed.
  expect(names()).toEqual(['Site', 'Tuna', 'Field notes'])
  expect($$('.psb-idle .psb-row').map((el) => el.dataset.project)).toEqual(['field'])
  expect(row('site')?.querySelector('.psb-row__work')?.textContent).toBe('Ship the site')
  expect(row('site')?.querySelector('.psb-word')?.textContent).toBe('2 lanes working')
  expect(line('field')).toBe('No lead yet')
  expect(row('tuna')?.querySelector('.psb-word')?.textContent).toBe('has news')
  // Its lead's lanes under it, newest first, before its other threads (set apart); unread and at work as Threads marks them.
  expect(others()).toEqual(['lane-a', 'lane-b', 'Earlier 5', 'Earlier 4', 'Earlier 3', 'Earlier 2', 'Earlier 1'])
  expect($$('.psb-lane').map((el) => el.dataset.thread)).toEqual(['local/lane-a', 'local/lane-b'])
  expect($$('.psb-lane .superego-status')).toHaveLength(2)
  expect($$('.psb-other.is-after-lanes').map((el) => el.dataset.thread)).toEqual(['local/Earlier 5'])
  // Not this computer's: no chip.
  expect($$('.psb-lane .psb-chip')).toHaveLength(0)
  expect($('.psb-foot')?.textContent).toBe('1 thread outside projects')

  // A decision open on the board: it needs you.
  m.setValue(BOARD, { decisions: [{ id: 'd', question: 'Where?', options: [], about: [], at: now }] }, 'site-lead')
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
  await ui!.until(() => m.calls.some((c) => c.method === 'action.run' && c.params.id === 'pane.open'), 'the board opened')
  expect(m.calls.find((c) => c.params?.id === 'pane.open')?.params.params).toEqual({ thread: 'site-lead', kind: 'lead-board' })
  // Every one of its other threads, newest started first, however recently each was active.
  expect(others().filter((o) => o.startsWith('Earlier'))).toEqual(['Earlier 5', 'Earlier 4', 'Earlier 3', 'Earlier 2', 'Earlier 1'])
  $$('.psb-other').find((el) => el.textContent?.includes('Earlier 2'))!.click()
  await ui!.until(() => title().includes('Earlier 2'), 'another thread of it shown')

  // No lead here: its lead conversation, empty, and nothing started until its first message.
  row('field')!.click()
  await ui!.until(() => Boolean($('.thread-draft')), 'the lead conversation')
  expect($('.thread-draft__title')?.textContent).toBe('Lead Field notes')
  expect(title()).toBe('Field notes')
  expect(row('field')?.classList.contains('is-selected')).toBe(true)
  expect(m.calls.some((c) => c.method === 'thread.start' || c.params?.id === 'thread.start')).toBe(false)
  await ui!.type('.thread-draft textarea', 'Index the notes')
  await ui!.key('enter')
  await ui!.until(() => m.calls.some((c) => c.params?.id === 'thread.start'), 'its thread started')
  expect(m.calls.find((c) => c.params?.id === 'thread.start')?.params.params).toEqual({ cwd: '/dev/field', profile: 'lead', title: 'Field notes', prompt: 'Index the notes' })
  // Starting until it's listed (this machine never lists it), never an empty main area.
  await ui!.until(() => $('.thread-draft__starting')?.textContent === 'Starting…', 'starting')
})

it("ignores another machine's lead and a lead from before leads were each machine's", async () => {
  const projects = [{ ...project('site', 'Site', 3), settings: { leadThread: 'site-lead' }, machineSettings: { 'box-daemon': { leadThread: 'site-lead' } } }]
  await mount(machine(projects))
  await ui!.until(() => Boolean(row('site')), "Site's row")
  expect(line('site')).toBe('No lead yet')
})

it('lands a project made in New project in its empty lead conversation', async () => {
  const m = machine([])
  ui = await mountUi({ window: true, extensions: [threads, sidebar], machines: [m], select: { thread: 'loose' } })
  await ui.until(() => Boolean(rail('Projects')), 'the Projects rail button')
  ui.registry.emit('project.made', { machine: 'local', project: project('field', 'Field notes', 2), joined: false })
  await ui.until(() => Boolean($('.thread-draft')), 'the lead conversation')
  expect($('.thread-draft__title')?.textContent).toBe('Lead Field notes')
  // A machine with a lead of it already: none.
  ui.registry.emit('project.made', { machine: 'local', project: project('tuna', 'Tuna', 1, 'tuna-lead'), joined: true })
  await new Promise((resolve) => setTimeout(resolve, 100))
  expect($('.thread-draft__title')?.textContent).toBe('Lead Field notes')
})

it('steps through it as it shows them with ⌘⇧] and ⌘⇧[, shown or hidden; Threads by its own order', async () => {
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
  // Threads: its own rows, the lanes under their lead too.
  rail('Threads').click()
  await ui!.until(() => shownSidebar() === 'threads.list', 'Threads')
  await ui!.select({ thread: 'site-lead' })
  await step('mod+shift+]', 'lane-')
})

it("marks the open project's unread threads as the Threads list does", async () => {
  const threadList = listed().map((t) => t.id === 'Earlier 2' ? { ...t, status: { state: 'done' as const } } : t)
  await mount(machine(PROJECTS, threadList))
  await ui!.until(() => Boolean(row('site')), "Site's row")
  expect(row('site')?.querySelector('.psb-word')?.textContent).toBe('has news')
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
const badge = () => $('.app__rail .threads-rail__badge')?.className.match(/threads-rail__badge--(\w+)/)?.[1]

it("leaves the projects' unread out of the Threads dot while it shows", async () => {
  // Tuna's lead has news; outside, nothing unread but the thread shown.
  await mount()
  await ui!.until(() => row('tuna')?.querySelector('.psb-word')?.textContent === 'has news', "Tuna's news")
  expect($('.psb-foot')?.textContent).toBe('1 thread outside projects')
  expect(badge()).toBeUndefined()
  // The sidebar hidden: the dot marks everything unread again.
  rail('Projects').click()
  await ui!.until(() => badge() === 'done', 'the dot for Tuna')
  rail('Projects').click()
  await ui!.until(() => badge() === undefined, 'no dot beside Projects')
})

it('counts the unread outside projects in the foot, marked as the most pressing, and the Threads dot for them', async () => {
  // Outside: a finished one and a failed one, and a failed one under it (counted with its parent).
  await mount(machine(PROJECTS, [...listed(), stray('stray', 'done'), stray('broke', 'error'), stray('broke-child', 'error', 'broke')]))
  await ui!.until(() => $('.psb-foot__unread')?.textContent === '2 unread', 'the foot with unread')
  expect($('.psb-foot__count')?.textContent).toBe('3 outside projects')
  expect($('.psb-foot .psb-foot__unread--error .superego-status--error')).toBeTruthy()
  await ui!.until(() => badge() === 'error', 'the dot for what is outside')
})

it('goes to Threads from the foot', async () => {
  await mount()
  await ui!.until(() => Boolean($('.psb-foot__button')), 'the foot')
  $('.psb-foot__button')!.click()
  await ui!.until(() => shownSidebar() === 'threads.list', 'Threads')
})

it("edits a project's name and icon, or its settings, from its row's right-click", async () => {
  const m = await mount()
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
})

it('says what a project is before there is one, and makes one of a folder used', async () => {
  const m = await mount(machine([], [testThread({ id: 'loose', title: 'Loose', cwd: '/Users/me/scratch', project: { root: '/Users/me/scratch', name: 'scratch' }, profile: null })]))
  await ui!.until(() => Boolean($('.psb-empty')), 'the empty state')
  expect($('.psb-empty p')?.textContent).toContain('A project is a folder with a lead')
  const folder = $('.psb-folder')!
  expect(folder.querySelector('.psb-folder__name')?.textContent).toBe('scratch')
  expect(folder.querySelector('.psb-folder__where')?.textContent).toBe('~')
  folder.click()
  await ui!.until(() => Boolean($('.new-project')), 'New project, on the folder')
  expect(($('.new-project .folder-field input') as HTMLInputElement).value).toBe('/Users/me/scratch')
  expect(m.calls.some((c) => c.params?.id === 'project.create')).toBe(false)
})

it('comes up the first time a project is made, and only then', async () => {
  const m = machine([])
  ui = await mountUi({ window: true, extensions: [threads, sidebar], machines: [m], select: { thread: 'loose' } })
  await ui.until(() => Boolean(rail('Projects')), 'the Projects rail button')
  expect(shownSidebar()).toBe('threads.list')
  m.setValue('projects', [project('site', 'Site', 1)] as never)
  await ui.until(() => shownSidebar() === LIST, 'the Projects sidebar, on the first project')
  rail('Threads').click()
  await ui.until(() => shownSidebar() === 'threads.list', 'Threads again')
  m.setValue('projects', [project('site', 'Site', 1), project('app', 'App', 2)] as never)
  await new Promise((resolve) => setTimeout(resolve, 100))
  expect(shownSidebar()).toBe('threads.list')
})

/**
 * Two machines: Site led on both (workbox's asking), with a side thread on workbox; Tuna with a folder on both but
 * running only here; Notes only on workbox.
 */
const twoMachines = (more: ThreadInfo[] = []) => {
  const leads = { 'local-daemon': { leadThread: 'site-lead' }, 'workbox-daemon': { leadThread: 'box-lead' } }
  const site = { ...project('site', 'Site', 3), machineSettings: leads }
  const tuna = project('tuna', 'Tuna', 1, 'tuna-lead')
  const here = machine([site, tuna, project('field', 'Field notes', 2)], [
    ...listed(), inside('site-lead-2', 'site', { title: 'Older lead', profile: lead }),
  ])
  const box = fakeMachine({
    id: 'workbox', label: 'workbox', colour: 4, extensions: ['projects-sidebar'], features: [...FEATURES],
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
    values: { projects: [{ ...site, paths: ['/home/site'] }, { ...tuna, paths: ['/home/tuna'] }, { ...project('notes', 'Notes', 0), paths: ['/home/notes'], machineSettings: { 'workbox-daemon': { leadThread: 'notes-lead' } } }] as never, [BOARD]: {} },
    methods: { 'thread.watch': () => new Promise(() => {}), 'pane.open': () => null, 'profile.ui': () => ({ hash: 'none', entries: [] }) },
  })
  return { here, box }
}
const mountTwo = async (more: ThreadInfo[] = []) => {
  const { here, box } = twoMachines(more)
  ui = await mountUi({ window: true, extensions: [threads, sidebar], machines: [here, box], select: { thread: 'loose' } })
  await ui.until(() => Boolean(rail('Projects')), 'the Projects rail button')
  rail('Projects').click()
  await ui.until(() => shownSidebar() === LIST, 'the Projects sidebar')
  await ui.until(() => names().length === 4, 'the projects')
  return { here, box }
}
/** A project's lines per machine, as `machine: text`. */
const leadLines = (project: string) => $$(`.psb-lead[data-of="${project}"]`).map((el) => `${el.getAttribute('data-machine')}: ${el.textContent}`)
const leadLine = (project: string, machine: string) => $(`.psb-lead[data-of="${project}"][data-machine="${machine}"]`)
/** The machines' chips within, as `name (letters)`. */
const chips = (within: Element | null | undefined) => [...within?.querySelectorAll('.psb-chip') ?? []].map((el) => `${el.getAttribute('aria-label')} (${el.textContent})`)

it("lists each machine's lead under a project running on several, opens the one last opened, and says the most pressing word", async () => {
  await mountTwo()
  // A line per machine's lead, this computer's first, each with its own word, the machine after the title; workbox's
  // asks, so the project needs you.
  await ui!.until(() => leadLines('site').length === 2, 'a line per lead')
  expect(leadLines('site')).toEqual(['local: Ship the site2 lanes', 'workbox: Load testswoneeds you'])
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
  expect(JSON.parse(localStorage.getItem(Object.keys(localStorage).find((k) => k.includes('projects-sidebar.recent'))!) ?? '{}')).toMatchObject({ site: { machine: 'workbox', thread: 'box-lead' } })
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

/** The row's New lead on ▸, opened from its right-click: its items, each `machine: text` (disabled, marked so). */
const newLeadOn = async (project: string) => {
  rightClick(row(project)!)
  await ui!.until(() => Boolean(exactItem('New lead on')), `${project}'s menu`)
  exactItem('New lead on')!.click()
  await ui!.until(() => $$('.psb-lead-menu .superego-menu__item').length > 0, 'the machines')
  return $$('.psb-lead-menu .superego-menu__item').map((el) => `${el.dataset.machine}: ${el.textContent}${el.hasAttribute('data-disabled') ? ' (disabled)' : ''}`)
}
const leadOnItem = (machine: string) => $(`.psb-lead-menu .superego-menu__item[data-machine="${machine}"]`)!

it("starts a lead on a machine from a project's right-click (New lead on ▸), or opens the one there", async () => {
  await mountTwo()
  await ui!.until(() => Boolean(row('tuna')?.querySelector('.psb-row__work')), "Tuna's row")
  // Tuna: a folder here (its lead) and on workbox (none), each in its colour, the one with a lead saying so.
  expect(await newLeadOn('tuna')).toEqual(['local: localhas a lead✓', 'workbox: workbox'])
  expect(leadOnItem('workbox').querySelector<HTMLElement>('.psb-dot')!.style.color).toBe('var(--superego-machine-4)')
  // workbox: its empty lead conversation there, in its folder, naming this computer's lead.
  leadOnItem('workbox').click()
  await ui!.until(() => Boolean($('.thread-draft')), "Tuna's lead conversation on workbox")
  expect($('.thread-draft')?.textContent).toContain('Lead Tuna on workbox')
  expect($('.thread-draft')?.textContent).toContain("local's lead: “Combo mode”")
  expect($('.thread-draft .start-chip')?.textContent).toBe('workbox')
  // This computer has one: that lead, not another.
  await newLeadOn('tuna')
  leadOnItem('local').click()
  await ui!.until(() => title().includes('Combo mode'), "this computer's lead")
  // Site has a lead on both: each opens its own.
  expect(await newLeadOn('site')).toEqual(['local: localhas a lead✓', 'workbox: workboxhas a lead✓'])
  leadOnItem('workbox').click()
  await ui!.until(() => title().includes('Load tests'), "workbox's lead")
  // workbox out of reach: listed, not to be picked.
  await ui!.setMachine('workbox', { state: 'disconnected' })
  await ui!.until(() => leadLine('site', 'workbox')?.classList.contains('is-stale') === true, 'workbox offline')
  expect(await newLeadOn('tuna')).toEqual(['local: localhas a lead✓', 'workbox: workboxoffline (disabled)'])
})

it("has one New lead (or Open lead) in a project's right-click where it's on one machine", async () => {
  await mount()
  await ui!.until(() => names().length === 3, 'the projects')
  rightClick(row('field')!)
  await ui!.until(() => Boolean(exactItem('New lead')), "Field notes' menu")
  expect(exactItem('New lead on')).toBeUndefined()
  exactItem('New lead')!.click()
  await ui!.until(() => $('.thread-draft__title')?.textContent === 'Lead Field notes', 'its lead conversation')
  rightClick(row('tuna')!)
  await ui!.until(() => Boolean(exactItem('Open lead')), "Tuna's menu")
  exactItem('Open lead')!.click()
  await ui!.until(() => title().includes('Combo mode'), 'its lead')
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
  expect(leadLines('site')[1]).toBe('workbox: Load testswooffline')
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
  expect(JSON.parse(localStorage.getItem(Object.keys(localStorage).find((k) => k.includes('projects-sidebar.folded'))!) ?? '[]')).toEqual(['site'])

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
  // This computer's lead, its lanes a step in; workbox's, its lane and what that started a step further, chipped.
  expect(lines()).toEqual([
    '0 Ship the site', '1 lane-a', '1 lane-b', '0 Load tests (wo)', '1 Soak the daemon (wo)', '2 Bench one run (wo)',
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
  expect(lines().slice(3, 5)).toEqual(['0 Load tests (wo)', '1 Bench one run (wo)'])
  expect(title()).toContain('Bench one run')
  expect(JSON.parse(localStorage.getItem(Object.keys(localStorage).find((k) => k.includes('projects-sidebar.folded'))!) ?? '[]')).toEqual(['thread:workbox/box-lead'])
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

it('lists the pinned threads above the projects, pins and unpins from a row, shares them with Threads, and steps through them first', async () => {
  await mount()
  await ui!.until(() => names().length === 3 && Boolean(otherLine('Earlier 3')), 'the projects')
  expect($('.psb-pinned')).toBeNull()

  // A thread's line: Pin, from its right-click.
  rightClick(otherLine('Earlier 3')!)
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
  // A project's row on one machine is its lead: Pin lead.
  rightClick(row('tuna')!)
  await ui!.until(() => Boolean(exactItem('Pin lead')), "the row's menu")
  exactItem('Pin lead')!.click()
  await ui!.until(() => pinnedTitles().join() === 'Earlier 3,Loose,Combo mode', 'its lead pinned')
  expect(row('tuna')!.querySelector('.psb-pin')).not.toBeNull()

  // Threads' Pinned: the same.
  rail('Threads').click()
  await ui!.until(() => shownSidebar() === 'threads.list' && $$('.threads-pinned .threads__title').map((el) => el.textContent).join() === 'Earlier 3,Loose,Combo mode', "Threads' Pinned the same")
  rail('Projects').click()
  await ui!.until(() => shownSidebar() === LIST && pinnedTitles().length === 3, 'back')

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
  expect(JSON.parse(localStorage.getItem(Object.keys(localStorage).find((k) => k.includes('projects-sidebar.folded'))!) ?? '[]')).toEqual(['pinned'])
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

  // Show pinned, from the ··· menu: the app's, Threads' too.
  $('.psb__actions [aria-label="Projects options"]')!.click()
  await ui!.until(() => Boolean(menuItem('Show pinned')), 'the ··· menu')
  menuItem('Show pinned')!.click()
  await ui!.until(() => !$('.psb-pinned'), 'Pinned hidden')
  expect(await appSetting('app.pins.shown')).toBe(false)
})

/** A narrowing of Threads' list, always on (as Focus's): Threads' Pinned is left out meanwhile. */
const BUSY: SidebarFilter = { title: 'Busy', shows: (thread) => thread.status.state === 'working' }
const narrowing = defineUiExtension({ name: 'narrowing', version: '0.0.0', api: '^5.13', setup: (superego) => superego.sidebarFilter(() => BUSY) })

it("keeps Pinned whatever narrows Threads' list, and a pin on a machine offline as last heard, muted", async () => {
  const { here, box } = twoMachines()
  ui = await mountUi({ window: true, extensions: [threads, sidebar, narrowing], machines: [here, box], select: { thread: 'loose' } })
  await ui.until(() => Boolean(rail('Projects')), 'the Projects rail button')
  rail('Projects').click()
  await ui.until(() => shownSidebar() === LIST && names().length === 4, 'the Projects sidebar')
  await ui.dispatch('thread.pin', { machine: 'workbox', thread: 'box-side' })
  await ui.dispatch('thread.pin', { machine: 'local', thread: 'Earlier 3' })
  // Threads' list is narrowed (no Pinned there); Projects' Pinned has both, in the order they were pinned.
  await ui.until(() => pinnedTitles().join() === 'Profile the daemon,Earlier 3', 'Pinned, narrowed or not')
  // Workbox offline: its pin stays, as last heard, muted; stepping passes it by.
  await ui.setMachine('workbox', { state: 'disconnected' })
  const pinRow = (title: string) => $$('.psb-pin-row').find((el) => el.querySelector('.psb-other__title')?.textContent === title)
  await ui.until(() => pinRow('Profile the daemon')?.classList.contains('is-stale') === true, 'muted, offline')
  expect(pinnedTitles()).toEqual(['Profile the daemon', 'Earlier 3'])
  expect(pinRow('Earlier 3')?.classList.contains('is-stale')).toBe(false)
  // Show pinned off: none.
  await window.superego.call('app', 'app.settings.set', { key: 'app.pins.shown', value: false })
  await ui.until(() => !$('.psb-pinned'), 'Pinned hidden')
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
  expect(await appSetting('projects-sidebar.pins')).toEqual(['tuna', 'field'])
  // The thread pins are another list: Pinned (threads) has none.
  expect($('.psb-pinned')).toBeNull()
  await pinProject('tuna', 'Unpin project')
  await ui!.until(() => names().join() === 'Field notes,Site,Tuna', 'Tuna unpinned, in its place again')
  expect(await appSetting('projects-sidebar.pins')).toEqual(['field'])
})

it('focuses on a project: only it and its pinned threads, a bar saying so, stepping inside it, Threads narrowed too; × or Esc out', async () => {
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
  // The foot (threads outside projects) is out of it.
  expect($('.psb-foot')).toBeNull()
  // ⌘⇧] stays in it: from its last thread around to its first (Pinned's).
  await ui!.select({ thread: 'Earlier 1' })
  await ui!.press('mod+shift+]')
  await ui!.until(() => title().includes('Earlier 3'), 'around, inside the project')
  // Threads: narrowed to it too, saying so.
  rail('Threads').click()
  await ui!.until(() => shownSidebar() === 'threads.list' && $('.threads__head > span')?.textContent === 'Site', 'Threads focused too')
  expect($$('.threads-row .threads__title').map((el) => el.textContent)).not.toContain('Combo mode')
  expect($('.psb-focus-foot')?.textContent).toContain('Show all projects')
  rail('Projects').click()
  await ui!.until(() => shownSidebar() === LIST, 'Projects again')
  // Kept for this window, across reloads.
  expect(JSON.parse(localStorage.getItem(Object.keys(localStorage).find((k) => k.includes('projects-sidebar.focus'))!) ?? 'null')).toBe('site')
  // ×: every project again.
  $('.psb-focus [aria-label="Show all projects"]')!.click()
  await ui!.until(() => names().length === 3 && !$('.psb-focus'), 'every project')
  // The action: the shown thread's project; Esc in the sidebar leaves it, the keyboard staying there.
  await ui!.select({ thread: 'tuna-lead' })
  await ui!.dispatch('projects-sidebar.focus', {})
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
  const inList = () => document.activeElement?.closest('.app__sidebar')?.getAttribute('data-sidebar') === LIST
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
  // Hidden, shown first: Projects, the sidebar the window shows, not Threads.
  await ui!.key('mod+/')
  await ui!.until(() => !shownSidebar(), 'hidden')
  await ui!.key('ctrl+t')
  await ui!.until(() => shownSidebar() === LIST && inList(), 'shown, and in it')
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
  expect(lines('site').slice(0, 7)).toEqual(['0 Ship the site', '1 Soak far away (wo)', '1 lane-a', '1 lane-b', '0 Load tests (wo)', '1 Soak the daemon (wo)', '2 Bench one run (wo)'])
  expect(lines('site').filter((l) => l.includes('Soak far away'))).toHaveLength(1)
  // Counted as its lead's lanes, and not as workbox's.
  expect(leadLines('site')).toEqual(['local: Ship the site3 lanes', 'workbox: Load testswoneeds you'])
  // Opened, it's workbox's thread; ⌘⇧[ goes up to its lead, here.
  otherLine('Build on workbox')!.click()
  await ui!.until(() => title().includes('Build on workbox'), 'the lane shown')
  await ui!.press('mod+shift+[')
  await ui!.until(() => title().includes('Combo mode'), "up to its lead, on this computer")
})
