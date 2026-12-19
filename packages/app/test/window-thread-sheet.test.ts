// @vitest-environment happy-dom
// A phone's thread sheet (thread-sheet.tsx): tiles for what's done most at its top; its rows grouped by what they're
// for, each its name with its value under it and a › where it opens something; a chip's menu as a page of the sheet,
// with a way back; what destroys something apart at the end; what the thread has cost, said; and a project's
// conversation titled with the project's name.
import { createElement } from 'react'
import { FEATURES } from '@superegotools/protocol'
import { GitPullRequestIcon, LinkBreakIcon } from '@superegotools/ui'
import { afterEach, expect, it } from 'vitest'
import { fakeMachine, mountUi, testThread, type TestWindow } from '../../sdk/src/testing.ts'
import { defineUiExtension, type SlotProps } from '../src/renderer/extension-api.ts'
import { HeaderChip } from '../src/renderer/marks.tsx'
import { ThreadMenuItem } from '../src/renderer/thread-menu.tsx'

const $ = (selector: string) => document.querySelector<HTMLElement>(selector)
const $$ = (selector: string, within: ParentNode = document) => [...within.querySelectorAll<HTMLElement>(selector)]
const sheet = () => $('.app__sheet .thread-sheet')
const chosen: string[] = []

/** A pull request's chip, with a menu (one of which destroys something), and an action of the thread's. */
const Chip = (_: SlotProps['header.chips']) => createElement(HeaderChip, {
  title: 'acme/shop#42', label: 'Pull request', icon: GitPullRequestIcon, children: '#42',
  menu: [
    createElement(ThreadMenuItem, { key: 'show', onClick: () => chosen.push('show'), children: 'Show pull request' }),
    createElement(ThreadMenuItem, { key: 'detach', icon: LinkBreakIcon, danger: true, onClick: () => chosen.push('detach'), children: 'Detach' }),
  ],
})
const Items = (_: SlotProps['thread.menu']) => [
  createElement(ThreadMenuItem, { key: 'focus', onClick: () => chosen.push('focus'), children: 'Focus' }),
  createElement(ThreadMenuItem, { key: 'forget', danger: true, onClick: () => chosen.push('forget'), children: 'Forget it' }),
]
const prs = defineUiExtension({
  name: 'prs', version: '1.0.0',
  setup(superego) {
    superego.slot('header.chips', Chip)
    superego.slot('thread.menu', Items)
  },
})

let ui: TestWindow | undefined
afterEach(async () => { await ui?.unmount(); ui = undefined; chosen.length = 0; localStorage.clear() })

// The window's own profile (`mountUi`'s), whose extensions draw for its threads.
const profile = { scope: 'user', name: 'default', dir: '/profiles/default' } as const
const machine = (projects: unknown[] = []) => fakeMachine({
  extensions: ['prs'], features: [...FEATURES], methods: { 'thread.watch': () => new Promise(() => {}) },
  threads: [
    testThread({ id: 'lead', title: 'Ship the shop', profile, cwd: '/dev/shop', project: { root: '/dev/shop', name: 'Shop', id: 'shop' } }),
    testThread({ id: 'lane', title: 'Price ceiling', profile, parent: 'lead', cost: 22.68, cwd: '/dev/shop', project: { root: '/dev/shop', name: 'Shop', id: 'shop' } }),
  ],
  values: { projects: projects as never },
})

const openSheet = async (thread: string, title: string, projects?: unknown[]) => {
  ui = await mountUi({ window: true, machines: [machine(projects)], extensions: [prs], select: { thread }, narrow: true })
  await ui.until(() => $('.app.is-narrow .app__mobiletitle-text')?.textContent === title, 'the narrow layout')
  $('.app__mobiletitle')!.click()
  await ui.until(() => Boolean(chip()?.matches(':not(:disabled)')), 'the sheet, its chip')
  return sheet()!
}
/** The pull request chip's row, by the name its label gives it. */
const chip = () => $$('.app__sheet [data-item^="chip:"]').find((row) => row.querySelector('.thread-sheet__name')?.textContent === 'Pull request')
const names = (within: ParentNode) => $$('.thread-sheet__item', within).filter((row) => !row.closest('[hidden]')).map((row) => row.querySelector('.thread-sheet__name')?.textContent)
const group = (label: string) => sheet()!.querySelector<HTMLElement>(`.thread-sheet__main > [role="group"][aria-label="${label}"]`)!

it('puts tiles at the top, then what the thread is, what to do with it, panes, and what destroys something last', async () => {
  const at = await openSheet('lane', 'Price ceiling')
  expect($$('.thread-sheet__tile', at).map((t) => t.textContent)).toEqual(['Rename', 'Pin', 'Snooze', 'Archive'])
  // What it is and how it runs: its profile, where it came from, the chip by its label, what it has cost.
  expect(names(group('Thread'))).toEqual(['Profile', 'From', 'Pull request', 'Cost'])
  // What to do with it: none of the tiles again, extensions' actions, the commands last.
  const actions = names(group('Actions'))
  expect(actions).toContain('Focus')
  expect(actions).not.toEqual(expect.arrayContaining(['Rename', 'Pin', 'Archive', 'Snooze…']))
  expect(actions.at(-1)).toBe('Commands')
  // An action that destroys something: apart, after the panes, in red.
  const groups = $$('.thread-sheet__main > [role="group"]', at)
  expect(groups.at(-1)!.getAttribute('aria-label')).toBe('Destructive')
  expect(names(groups.at(-1)!)).toEqual(['Forget it'])
  expect(groups.at(-1)!.querySelector('.thread-sheet__item--danger')).not.toBeNull()
  groups.at(-1)!.querySelector<HTMLElement>('.thread-sheet__item')!.click()
  await ui!.until(() => !sheet(), 'the sheet closed')
  expect(chosen).toEqual(['forget'])
})

it('says a row’s value under its name, with a › where it opens something, and the cost as words', async () => {
  const at = await openSheet('lane', 'Price ceiling')
  const row = (id: string) => at.querySelector<HTMLElement>(`[data-item="${id}"]`)!
  await ui!.until(() => row('parent').querySelector('.thread-sheet__value')?.textContent === 'Ship the shop', 'its parent')
  expect(row('parent').querySelector('.thread-sheet__name')!.textContent).toBe('From')
  expect(row('parent').querySelector('.thread-sheet__chevron')).not.toBeNull()
  expect(chip()!.querySelector('.thread-sheet__value')!.textContent).toBe('#42')
  expect(chip()!.querySelector('.thread-sheet__chevron')).not.toBeNull()
  // Said, not a button.
  expect(row('cost').tagName).not.toBe('BUTTON')
  expect(row('cost').querySelector('.thread-sheet__value')!.textContent).toBe('$22.68 so far')
  // An action alone: one line, no ›.
  expect(row('copy-ref').querySelector('.thread-sheet__value, .thread-sheet__chevron')).toBeNull()
})

it("opens a chip's menu as a page of the sheet, and goes back", async () => {
  const at = await openSheet('lane', 'Price ceiling')
  // Its rows aren't among the sheet's.
  expect(names(at.querySelector('.thread-sheet__main')!)).not.toContain('Show pull request')
  chip()!.click()
  const page = () => at.querySelector<HTMLElement>(`.thread-sheet__page[data-page="${chip()!.dataset.item}"]`)!
  await ui!.until(() => !page().hidden, 'its page')
  expect(at.querySelector<HTMLElement>('.thread-sheet__main')!.hidden).toBe(true)
  expect(page().querySelector('.thread-sheet__pagehead .thread-sheet__title')!.textContent).toBe('Pull request')
  expect(page().querySelector('.thread-sheet__pagehead .thread-sheet__project')!.textContent).toBe('#42')
  expect(document.activeElement).toBe(page().querySelector('.thread-sheet__back'))
  const [rows, danger] = $$('[role="group"]', page())
  expect(names(rows!)).toEqual(['Show pull request'])
  expect(names(danger!)).toEqual(['Detach'])
  // Back: the sheet again, the focus on the chip's row.
  page().querySelector<HTMLElement>('.thread-sheet__back')!.click()
  await ui!.until(() => page().hidden && !at.querySelector<HTMLElement>('.thread-sheet__main')!.hidden, 'the sheet again')
  expect(document.activeElement).toBe(chip())
  // A row of the page does its thing and closes the sheet.
  chip()!.click()
  await ui!.until(() => !page().hidden, 'its page again')
  $$('.thread-sheet__item', page()).find((r) => r.textContent === 'Detach')!.click()
  await ui!.until(() => !sheet(), 'the sheet closed')
  expect(chosen).toEqual(['detach'])
})

it("titles a project's conversation with the project's name, not again under it", async () => {
  const projects = [{ id: 'shop', name: 'Shop', settings: {}, paths: ['/dev/shop'], conversationProfile: 'lead', createdAt: 1, updatedAt: 1, conversations: { 'local-daemon': 'lead' } }]
  const at = await openSheet('lead', 'Shop', projects)
  expect(at.querySelector('.thread-sheet__head .thread-sheet__title')!.textContent).toBe('Shop')
  expect(at.querySelector('.thread-sheet__head .thread-sheet__project')).toBeNull()
  expect(at.getAttribute('aria-label')).toBe('Shop')
})
