// @vitest-environment happy-dom
// A project's page (page.tsx), in a window, with Project pages on (its machine running it): opened from its row, a place back and forward reach; its
// header (name, folder, what extensions say of it, its machines), its conversation's line, its pins (the newest record's,
// each opening beside the conversation; moved, unpinned and added from the page), the sections extensions draw
// (`project.section`, in their order around its Threads), and a pane's ··· pinning it to its project.
import { afterEach, expect, it, vi } from 'vitest'
import { fakeMachine, mountUi, testThread, type TestWindow } from '@superegotools/sdk/testing'
import { FEATURES, type Project, type ProfileRef, type ThreadInfo } from '@superegotools/protocol'
import { createElement } from 'react'
import { defineUiExtension, ProjectFact, ProjectSection, ProjectSectionRow } from '@superegotools/app/ui'
import projectPages from '../src/ui.tsx'

const $ = (selector: string) => document.querySelector<HTMLElement>(selector)
const $$ = (selector: string) => [...document.querySelectorAll<HTMLElement>(selector)]
const rightClick = (el: Element) => el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 }))
const item = (text: string) => $$('.superego-menu .superego-menu__item').find((i) => i.textContent?.trim() === text)
const title = () => $('.app__titlebar .titlebar__title')?.textContent ?? ''

let ui: TestWindow | undefined
afterEach(async () => { await ui?.unmount(); ui = undefined; localStorage.clear() })

const now = Date.now()
const lead: ProfileRef = { name: 'lead', scope: 'user', dir: '/profiles/lead' }
const inside = (id: string, rest: Partial<ThreadInfo> & { profile?: ProfileRef | null } = {}) => testThread({
  id, title: id, cwd: '/dev/site', project: { root: '/dev/site', name: 'site', id: 'site' }, createdAt: now - 60_000, activeAt: now - 60_000, profile: null, ...rest,
})
const site = (more: Partial<Project> = {}): Project => ({
  id: 'site', name: 'Site', settings: {}, conversations: { 'local-daemon': 'site-lead' }, createdAt: 1, updatedAt: 5, paths: ['/dev/site'], ...more,
})
const threads = () => [
  inside('site-lead', { title: 'Ship the site', profile: lead, status: { state: 'done', msg: 'Landed the header' } }),
  inside('lane-a', { title: 'Lane A', parent: 'site-lead', status: { state: 'working' }, activeAt: now - 1000 }),
  inside('older', { title: 'Older', activeAt: now - 3 * 3600_000 }),
  inside('newer', { title: 'Newer', activeAt: now - 120_000, panes: [{ id: 'n1', kind: 'notes', params: { path: 'plan.md' }, title: 'Plan' }] }),
]
/** A machine with Site; `on`: running Project pages (else it's switched off there, its UI set up in the window all the same). */
const machine = (project: Project, on = true) => fakeMachine({
  ...(on ? { extensions: ['project-pages'] } : {}), threads: threads(), features: [...FEATURES], values: { projects: [project] as never },
  methods: {
    'thread.watch': () => new Promise(() => {}),
    'profile.ui': () => ({ hash: 'none', entries: [] }),
    'pane.open': ({ kind }: { kind: string }) => ({ id: `${kind}-1`, kind }),
    'pane.focus': () => null,
    'project.pin': () => project, 'project.unpin': () => project, 'project.movePin': () => project,
  },
})
/** Notes, a pane kind its pane menu offers; and what the page's slots get, drawn. */
const extension = defineUiExtension({
  name: 'page-bits', version: '0.0.0', api: '^5.82',
  setup(superego) {
    superego.pane('notes', { title: 'Notes', component: () => null, menu: true })
    superego.slot('project.facts', ({ project }) => createElement(ProjectFact, { title: 'its version', children: `${project.name} v2` }))
    superego.slot('project.section', ({ project, machines }) => createElement(ProjectSection, {
      title: 'Reviews', count: 1, children: createElement(ProjectSectionRow, { title: `${project.id} on ${machines.map((m) => m.id).join()}`, onClick() {} }),
    }), { order: 10 })
    superego.slot('project.section', () => createElement(ProjectSection, { title: 'Later', children: createElement(ProjectSectionRow, { title: 'last', onClick() {} }) }), { order: 90 })
  },
})
/** A card waiting on the user in Older, for the sidebar's On deck. */
const asker = defineUiExtension({
  name: 'asker', version: '0.0.0', api: '^5.82',
  setup(superego) {
    superego.cards(({ thread }) => thread.id !== 'older' ? [] : [{ key: 'q', version: '1', at: now - 1000, kind: 'Question', title: 'Which?', face: [], waits: true }])
  },
})
const actions = (m: ReturnType<typeof fakeMachine>, id: string) => m.calls.filter((c) => c.method === 'action.run' && c.params.id === id).map((c) => c.params.params)

it("opens from its row: its header, its conversation, then the sections in their order, its Threads among them; back and forward reach it", async () => {
  const m = machine(site())
  ui = await mountUi({ window: true, machines: [m], extensions: [projectPages, extension], select: { thread: 'older' } })
  await ui.until(() => Boolean($('.psb [data-project="site"]')), "Site's row")
  $('.psb [data-project="site"]')!.click()
  await ui.until(() => $('.project-page')?.dataset.project === 'site', "Site's page")
  expect(title()).toBe('Site')
  expect($('.project-page__name')?.textContent).toBe('Site')
  expect($('.project-page__path')?.textContent).toBe('/dev/site')
  expect($$('.project-page__facts .project-fact').map((f) => f.textContent)).toEqual(['Site v2'])
  // The conversation: its title and where it stands.
  expect($('.project-convo__title')?.textContent).toBe('Ship the site')
  expect($('.project-convo__status')?.textContent).toContain('Done: Landed the header')
  // Sections around its Threads by their order; Threads lists every thread but the conversation, newest first.
  expect($$('.project-section .project-section__title > span:first-child').map((h) => h.textContent)).toEqual(['Reviews', 'Threads', 'Later'])
  expect($('.project-section .project-row__title')?.textContent).toBe('site on local')
  const rows = $$('.project-section[aria-label="Threads"] .project-row__button')
  expect(rows.map((r) => r.querySelector('.project-row__title')?.textContent)).toEqual(['Lane A', 'Newer', 'Older'])
  expect(rows[0]!.querySelector('.project-badge')?.textContent).toBe('lane')
  expect(rows[0]!.querySelector('.project-row__detail')?.textContent).toBe('Working')

  // A thread from it, then back to the page and forward again.
  rows[2]!.click()
  await ui.until(() => !$('.project-page') && $('.app__titlebar .thread__title')?.textContent === 'Older', 'the thread')
  await ui.dispatch('app.back')
  await ui.until(() => $('.project-page')?.dataset.project === 'site', 'back on the page')
  await ui.dispatch('app.forward')
  await ui.until(() => !$('.project-page'), 'forward to the thread')
  // The conversation from its line.
  await ui.select({ project: 'site' })
  await ui.until(() => Boolean($('.project-convo')), 'the page again')
  $('.project-convo')!.click()
  await ui.until(() => $('.app__titlebar .thread__title')?.textContent === 'Site', 'its conversation, titled as the project')
})

it('lists the newest record’s pins, each opening beside the conversation, moved and unpinned from its right-click; Pin a pane adds one', async () => {
  const pins = [{ id: 'p1', kind: 'notes', params: { path: 'plan.md' }, title: 'Plan' }, { id: 'p2', kind: 'notes', params: { path: 'ideas.md' } }]
  // workbox's record is the newer: its pins are the project's.
  const here = machine(site({ pins: [{ id: 'old', kind: 'notes', title: 'Old' }], updatedAt: 5 }))
  const box = fakeMachine({ extensions: ['project-pages'], id: 'workbox', label: 'workbox', features: [...FEATURES], threads: [], values: { projects: [site({ pins, updatedAt: 9, conversations: {} })] as never }, methods: { 'thread.watch': () => new Promise(() => {}), 'profile.ui': () => ({ hash: 'none', entries: [] }) } })
  ui = await mountUi({ window: true, machines: [here, box], extensions: [projectPages, extension] })
  await ui.select({ project: 'site' })
  await ui.until(() => $$('.project-pin[data-pin]').length === 2, 'the pins')
  expect($$('.project-pin[data-pin]').map((p) => p.textContent)).toEqual(['Plan', 'Notes'])
  expect($('.project-prompt [aria-label=Machine]')?.textContent).toBe('local')

  $('.project-pin[data-pin="p1"]')!.click()
  await ui.until(() => actions(here, 'pane.focus').length === 1, 'opened and brought forward')
  expect(actions(here, 'pane.open')).toEqual([{ thread: 'site-lead', kind: 'notes', params: { path: 'plan.md' }, title: 'Plan' }])
  expect($('.app__titlebar .thread__title')?.textContent).toBe('Site')

  await ui.select({ project: 'site' })
  await ui.until(() => Boolean($('.project-pin[data-pin="p2"]')), 'the page again')
  rightClick($('.project-pin[data-pin="p2"]')!)
  await ui.until(() => Boolean(item('Move left')), "the pin's menu")
  expect(item('Move right')?.hasAttribute('data-disabled')).toBe(true)
  item('Move left')!.click()
  await ui.until(() => actions(here, 'project.movePin').length === 1, 'moved')
  expect(actions(here, 'project.movePin')).toEqual([{ id: 'site', pin: 'p2', to: 0 }])
  await ui.until(() => !$('.project-pin-menu'), 'its menu closed')
  rightClick($('.project-pin[data-pin="p1"]')!)
  await ui.until(() => Boolean(item('Unpin')), "the pin's menu")
  item('Unpin')!.click()
  await ui.until(() => actions(here, 'project.unpin').length === 1, 'unpinned')
  expect(actions(here, 'project.unpin')).toEqual([{ id: 'site', pin: 'p1' }])

  $('.project-pin--add')!.click()
  await ui.until(() => Boolean($('.project-pin-menu [data-kind="notes"]')), 'the panes to pin')
  $('.project-pin-menu [data-kind="notes"]')!.click()
  await ui.until(() => actions(here, 'project.pin').length === 1, 'pinned')
  expect(actions(here, 'project.pin')).toEqual([{ id: 'site', kind: 'notes' }])
})

it("pins a pane to its thread's project from its ···, or unpins it once it is", async () => {
  const m = machine(site())
  ui = await mountUi({ window: true, machines: [m], extensions: [projectPages, extension], select: { thread: 'newer' } })
  const pinItem = async () => {
    await ui!.until(() => Boolean($('[data-column="n1"] .panes__more button')), "the pane's ···")
    $('[data-column="n1"] .panes__more button')!.click()
    await ui!.until(() => Boolean($('.superego-menu [data-pin]')), 'its menu')
    return $('.superego-menu [data-pin]')!
  }
  const pin = await pinItem()
  expect(pin.textContent).toBe('Pin to project')
  pin.click()
  await ui.until(() => actions(m, 'project.pin').length === 1, 'pinned')
  expect(actions(m, 'project.pin')).toEqual([{ id: 'site', kind: 'notes', params: { path: 'plan.md' }, title: 'Plan' }])
  await ui.unmount()

  const pinned = machine(site({ pins: [{ id: 'p1', kind: 'notes', params: { path: 'plan.md' }, title: 'Plan' }] }))
  ui = await mountUi({ window: true, machines: [pinned], extensions: [projectPages, extension], select: { thread: 'newer' } })
  const unpin = await pinItem()
  expect(unpin.textContent).toBe('Unpin from project')
  unpin.click()
  await ui.until(() => actions(pinned, 'project.unpin').length === 1, 'unpinned')
  expect(actions(pinned, 'project.unpin')).toEqual([{ id: 'site', pin: 'p1' }])
})

it('opens from ⌘1 and the collapsed column too, and lists Site under On deck while a card waits on you there', async () => {
  const m = machine(site())
  ui = await mountUi({ window: true, machines: [m], extensions: [projectPages, extension, asker], select: { thread: 'older' } })
  await ui.until(() => Boolean($('.psb [data-project="site"]')), "Site's row")
  await ui.press('mod+1')
  await ui.until(() => $('.project-page')?.dataset.project === 'site', 'its page, from ⌘1')
  await ui.until(() => Boolean($('.psb-deck-row[data-deck="site"]')), 'On deck in the sidebar')
  await ui.select({ thread: 'older' })
  await ui.press('mod+/')
  await ui.until(() => Boolean($('.psb-col [data-project="site"] .psb-col__project')), 'collapsed')
  $('.psb-col [data-project="site"] .psb-col__project')!.click()
  await ui.until(() => $('.project-page')?.dataset.project === 'site', 'its page, from its icon')
})

it('with Project pages off (its machine not running it), the row opens the conversation; no page, no On deck, no Pin to project', async () => {
  const m = machine(site(), false)
  ui = await mountUi({ window: true, machines: [m], extensions: [projectPages, extension, asker], select: { thread: 'newer' } })
  await ui.until(() => Boolean($('.psb [data-project="site"]')), "Site's row")
  // A pane's ···: no Pin to project.
  await ui.until(() => Boolean($('[data-column="n1"] .panes__more button')), "the pane's ···")
  $('[data-column="n1"] .panes__more button')!.click()
  await ui.until(() => Boolean($('.superego-menu')), 'its menu')
  expect($('.superego-menu [data-pin]')).toBeNull()
  $('.psb [data-project="site"]')!.click()
  await ui.until(() => $('.app__titlebar .thread__title')?.textContent === 'Site', 'its conversation, titled as the project')
  expect($('.project-page')).toBeNull()
  // A card waits on you in Site: no group for it.
  await ui.settle()
  expect($('.psb-deck')).toBeNull()
  // A page asked for shows nothing.
  await ui.select({ project: 'site' })
  expect($('.project-page')).toBeNull()
})

const promptBox = '.project-prompt textarea'
const enter = (init: KeyboardEventInit = {}) => $(promptBox)!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, ...init }))
const send = () => $('.project-prompt .composer__send') as HTMLButtonElement

async function onBox(existing: boolean, deliver: () => unknown) {
  const here = machine(site())
  const project = site({ paths: ['/box/site'], conversations: existing ? { 'box-daemon': 'chosen' } : {}, conversationProfile: 'custom' })
  const box = fakeMachine({ id: 'box', label: 'Studio', colour: 4, features: [...FEATURES], extensions: ['project-pages'],
    values: { projects: [project] as never }, threads: [inside('decoy', { profile: lead }), ...(existing ? [inside('chosen')] : [])],
    methods: {
      'thread.watch': () => new Promise(() => {}), 'thread.send': deliver,
      'thread.start': () => {
        const made = inside('created')
        box.setThreads([made])
        box.setValue('projects', [{ ...project, conversations: { 'box-daemon': made.id } }] as never)
        return made
      },
    },
  })
  ui = await mountUi({ window: true, machines: [here, box], extensions: [projectPages] })
  await ui.select({ project: 'site' })
  const picker = () => $('.project-prompt [aria-label=Machine]')
  await ui.until(() => !!picker(), 'machine picker')
  picker()!.click()
  const studio = () => $$('.machine-menu [role=menuitemradio]').find((el) => el.textContent?.includes('Studio'))
  await ui.until(() => !!studio(), 'Studio')
  studio()!.click()
  await ui.until(() => picker()?.textContent === 'Studio', 'selected Studio')
  expect(picker()?.querySelector<HTMLElement>('.superego-machine')?.style.color).toContain('--superego-machine-4')
  await ui.type(promptBox, 'Review\nthis')
  return { here, box, window: ui }
}

it('sends once to the named conversation on the selected machine, not a thread with the lead profile', async () => {
  let finish!: () => void
  const pending = new Promise<void>((resolve) => { finish = resolve })
  const { here, box, window } = await onBox(true, () => pending)
  expect($('.project-convo[aria-label^="Open conversation on Studio:"] .project-convo__role')?.textContent).toBe('')
  expect(enter({ shiftKey: true })).toBe(true)
  expect(enter({ isComposing: true })).toBe(true)
  await window.settle()
  expect(actions(box, 'thread.send')).toEqual([])
  enter(); enter()
  await window.until(() => send().disabled, 'pending')
  finish()
  await window.until(() => !$('.project-page'), 'the conversation')
  await window.until(() => box.calls.some((c) => c.method === 'thread.watch' && c.params.thread === 'chosen'), 'watching the selected lead')
  expect(actions(box, 'thread.send')).toEqual([{ thread: 'chosen', text: 'Review\nthis', requestId: expect.any(String) }])
  expect(actions(box, 'thread.start')).toEqual([])
  expect(actions(here, 'thread.send')).toEqual([])
})

it('starts the missing conversation with the prompt and that machine’s project profile', async () => {
  const { box, window } = await onBox(false, () => null)
  send().click()
  await window.until(() => !$('.project-page'), 'created conversation')
  await window.until(() => box.calls.some((c) => c.method === 'thread.watch' && c.params.thread === 'created'), 'watching the new lead')
  expect(actions(box, 'thread.start')).toEqual([{ conversation: true, prompt: 'Review\nthis', cwd: '/box/site', profile: 'custom', title: 'Site' }])
  expect(actions(box, 'thread.send')).toEqual([])
})

it('keeps the failed prompt and does not fall back to another machine on disconnect', async () => {
  const { here, box, window } = await onBox(true, () => { throw new Error('Delivery failed') })
  send().click()
  await window.until(() => !!$('.project-prompt [role=alert]'), 'delivery error')
  expect($('.project-prompt [role=alert]')?.textContent).toContain('Delivery failed')
  expect(send().disabled).toBe(false)
  await window.setMachine('box', { state: 'disconnected' })
  await window.until(() => send().disabled, 'offline')
  expect($('.project-prompt')?.textContent).toContain('Studio')
  expect(($(promptBox) as HTMLTextAreaElement).value).toBe('Review\nthis')
  enter()
  await window.settle()
  expect(actions(box, 'thread.send')).toHaveLength(1)
  expect(actions(here, 'thread.send')).toEqual([])
})

it('defaults to a reachable machine and leaves the prompt behind when changing projects', async () => {
  const { here, window } = await onBox(true, () => null)
  here.setValue('projects', [site(), site({ id: 'docs', name: 'Docs', paths: ['/docs'], conversations: {} })] as never)
  await window.select({ project: 'docs' })
  await window.until(() => $('.project-page')?.dataset.project === 'docs', 'Docs')
  expect(($(promptBox) as HTMLTextAreaElement).value).toBe('')
  expect($('.project-prompt [aria-label=Machine]')).toBeNull()
  await window.setMachine('local', { state: 'disconnected' })
  await window.select({ project: 'site' })
  await window.until(() => $('.project-prompt [aria-label=Machine]')?.textContent === 'Studio', 'online Studio')
})

it('names each lead by machine and opens the chosen one', async () => {
  const machines = [
    { id: 'local', label: 'This computer', colour: 1, title: 'Project prompt' },
    { id: 'mbp', label: 'mbp', colour: 6, title: 'Ship mobile layout' },
    { id: 'workbox', label: 'workbox', colour: 2, title: 'Lifecycle fixes' },
  ].map(({ id, label, colour, title }) => {
    const project = site({ conversations: { [`${id}-daemon`]: 'talk' } })
    return fakeMachine({ id, label, colour, extensions: ['project-pages'], features: [...FEATURES],
      values: { projects: [project] as never }, methods: { 'thread.watch': () => new Promise(() => {}), 'profile.ui': () => ({ hash: 'none', entries: [] }) },
      threads: [inside('talk', { profile: lead, title })],
    })
  })
  ui = await mountUi({ window: true, machines, extensions: [projectPages] })
  await ui.select({ project: 'site' })
  await ui.until(() => $$('.project-convo').length === 3, 'three leads')
  expect($$('.project-convo__machine').map((el) => el.textContent)).toEqual(['This computer', 'mbp', 'workbox'])
  expect($$('.project-convo__role').map((el) => el.textContent)).toEqual(['Lead', 'Lead', 'Lead'])
  const row = $('.project-convo[aria-label^="Open lead on mbp:"]')!
  expect(row.querySelector<HTMLElement>('.project-convo__dot')?.style.color).toContain('--superego-machine-6')
  row.click()
  await ui.until(() => machines[1]!.calls.some((c) => c.method === 'thread.watch' && c.params.thread === 'talk'), 'opened on mbp')
})

const plan = { id: 'plan', kind: 'notes', title: 'Plan', params: { path: 'plan.md' } }

it('opens a single-machine pin directly, without a machine picker', async () => {
  const here = machine(site({ pins: [plan] }))
  ui = await mountUi({ window: true, machines: [here], extensions: [projectPages, extension] })
  await ui.select({ project: 'site' })
  await ui.until(() => !!$('.project-pin[data-pin]'), 'the pin')
  expect($('.project-pin--picker, .project-pin__dot')).toBeNull()
  $('.project-pin[data-pin]')!.click()
  await ui.until(() => actions(here, 'pane.focus').length === 1, 'focus')
  expect(actions(here, 'pane.focus')).toEqual([{ thread: 'site-lead', pane: 'notes-1' }])
})

const remote = (id: string, list: ThreadInfo[], conversation?: string) => fakeMachine({
  id, label: id, colour: id === 'mbp' ? 6 : 2, extensions: ['project-pages'], features: [...FEATURES], threads: list,
  values: { projects: [site({ conversations: conversation ? { [`${id}-daemon`]: conversation } : {} })] as never },
  methods: {
    'thread.watch': () => new Promise(() => {}), 'profile.ui': () => ({ hash: 'none', entries: [] }),
    'pane.open': () => ({ id: 'remote-plan', kind: 'notes' }), 'pane.focus': () => null,
  },
})

it.each(['chosen', 'newest'])('opens and focuses on the selected machine’s %s thread', async (thread) => {
  const here = machine(site({ pins: [plan] }))
  const mbp = remote('mbp', [inside('chosen'), inside('newest', { activeAt: now - 100 }), inside('child', { parent: 'newest', activeAt: now })], thread === 'chosen' ? thread : undefined)
  const box = remote('workbox', [inside('other')])
  ui = await mountUi({ window: true, machines: [here, mbp, box], extensions: [projectPages, extension] })
  await ui.select({ project: 'site' })
  await ui.until(() => !!$('.project-pin--picker'), 'split pin')
  expect($('.project-pin[data-pin]')?.title).toBe('Open Plan on local')
  expect($('.project-pin[data-pin]')?.getAttribute('aria-label')).toBe('Open Plan on local')
  $('.project-pin--picker')!.click()
  await ui.until(() => !!item('mbp'), 'picker')
  expect(item('localDefault')).toBeTruthy()
  expect(item('mbp')?.querySelector<HTMLElement>('.project-pin__dot')?.style.color).toContain('--superego-machine-6')
  item('mbp')!.click()
  await ui.until(() => actions(mbp, 'pane.focus').length === 1, 'remote focus')
  expect(actions(mbp, 'pane.open')).toEqual([{ thread, kind: 'notes', title: 'Plan', params: plan.params }])
  expect(actions(mbp, 'pane.focus')).toEqual([{ thread, pane: 'remote-plan' }])
  expect(actions(here, 'pane.open')).toEqual([])
  expect(actions(box, 'pane.open')).toEqual([])
})

it('disables offline, empty and unsupported destinations rather than falling back', async () => {
  const here = machine(site({ pins: [plan] }))
  const mbp = remote('mbp', [inside('chosen', { profile: lead })])
  const box = remote('workbox', [])
  const studio = remote('Studio', [inside('other')])
  ui = await mountUi({ window: true, machines: [here, mbp, box, studio], extensions: [projectPages], profile: { ref: lead, extensions: [extension] } })
  await ui.installProfile('mbp', lead, [extension])
  await ui.select({ project: 'site' })
  await ui.until(() => !!$('.project-pin--picker'), 'split pin')
  $('.project-pin--picker')!.click()
  await ui.until(() => !!item('mbp'), 'online mbp')
  await ui.setMachine('mbp', { state: 'disconnected' })
  await ui.until(() => !!item('mbpOffline'), 'offline while open')
  for (const label of ['mbpOffline', 'workboxNo thread', 'StudioPane unavailable']) {
    expect(item(label)?.hasAttribute('data-disabled'), label).toBe(true)
    item(label)!.click()
  }
  await ui.settle()
  for (const m of [here, mbp, box, studio]) expect(actions(m, 'pane.open')).toEqual([])
})

it.each([true, false])('stages a sidebar image in the chosen machine’s page prompt (existing: %s)', async (existing) => {
  const { box, window } = await onBox(existing, () => null)
  if (!existing) await window.type(promptBox, '')
  const files = [new File(['abc'], 'photo.png', { type: 'image/png' })]
  const dataTransfer = { types: ['Files', 'text/plain'], files, getData: () => 'https://example.org' }
  let finish!: () => void
  const original = FileReader.prototype.readAsDataURL
  const read = vi.spyOn(FileReader.prototype, 'readAsDataURL').mockImplementation(function (this: FileReader, file) {
    finish = () => original.call(this, file)
  })
  try {
    $('.psb [data-project="site"]')!.dispatchEvent(Object.assign(new Event('drop', { bubbles: true, cancelable: true }), { dataTransfer }))
    files.length = 0
    await window.until(() => !!$('.project-prompt .composer__reading'), 'reading')
    expect(send().disabled).toBe(true)
    await window.key('enter')
    send().click()
    finish()
  } finally { read.mockRestore() }
  await window.until(() => !!$('.project-prompt .attachment'), 'image preview')
  expect(document.activeElement).toBe($(promptBox))
  expect([...actions(box, 'thread.start'), ...actions(box, 'thread.send')]).toEqual([])
  send().click()
  await window.until(() => !$('.project-page'), 'conversation')
  const delivered = actions(box, existing ? 'thread.send' : 'thread.start')[0]
  if (!existing) expect(delivered).not.toHaveProperty('prompt')
  expect(delivered).toMatchObject({
    ...(existing ? { thread: 'chosen', text: 'Review\nthis' } : { conversation: true }),
    attachments: [{ name: 'photo.png', mimeType: 'image/png', data: 'YWJj' }],
  })
})

it('opens the central prompt for a text drop and restores the draft after leaving', async () => {
  const here = machine(site())
  ui = await mountUi({ window: true, machines: [here], extensions: [projectPages], select: { thread: 'older' } })
  const row = () => $('.psb [data-project="site"]')!
  await ui.until(() => !!row(), 'Site')
  for (const text of ['first', 'second']) {
    const dataTransfer = { types: ['text/plain'], files: [], getData: () => text }
    row().dispatchEvent(Object.assign(new Event('drop', { bubbles: true, cancelable: true }), { dataTransfer }))
    await ui.until(() => ($(promptBox) as HTMLTextAreaElement)?.value.endsWith(text), 'focused prompt')
    expect(document.activeElement).toBe($(promptBox))
    if (text === 'first') await ui.select({ machine: 'local', thread: 'older' })
  }
  expect(($(promptBox) as HTMLTextAreaElement).value).toBe('first\n\nsecond')
  expect([...actions(here, 'thread.start'), ...actions(here, 'thread.send')]).toEqual([])
})
