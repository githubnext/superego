// @vitest-environment happy-dom
// Panes of a thread whose machine sleeps, in the window: every place that offers panes lists what it would awake, asking
// the machine nothing; one picked wakes it, saying so where the pane will be, and opens once it's up, once, in its own
// thread; why not, where the pane would have been. A thread nothing can wake offers none, and says why.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createElement } from 'react'
import type { Pane, ThreadInfo } from '@superegotools/protocol'
import { defineWindowAction } from '../src/renderer/actions.tsx'
import { defineUiExtension } from '../src/renderer/extension-api.ts'
import { dropUnsaved, keepUnsaved, unsavedKey } from '../src/renderer/unsaved-files.tsx'
import { mountUi, type TestWindow } from '../../sdk/src/testing.ts'
import { $, $$, asked, box, home, inFarm, vm } from './away-fakes.ts'

let ui: TestWindow | undefined
beforeEach(() => { vi.spyOn(console, 'error').mockImplementation(() => {}) })
afterEach(async () => { await ui?.unmount(); ui = undefined; vi.restoreAllMocks(); localStorage.clear() })

/** Two kinds in the pane menu, a shortcut for one, a chip (which waits for the machine), and one kind of a version the machine hasn't got. */
const notes = defineUiExtension({
  name: 'notes', version: '1.0.0', api: '^5.75',
  setup(superego) {
    superego.slot('header.chips', () => createElement('span', { className: 'chip-of-theirs' }, 'chip'))
    superego.pane('notes', { title: 'Notes', menu: true, component: () => createElement('span', { className: 'pane-of-theirs' }, 'the notes') })
    superego.pane('board', { title: 'Board', menu: true, component: () => createElement('span', { className: 'pane-of-theirs' }, 'the board') })
    superego.action(defineWindowAction({
      id: 'notes.show', title: 'Show notes', keys: 'mod+alt+j', when: (c) => Boolean(c.selection),
      run: (_p, c) => c.dispatch('pane.open', { thread: c.selection!.thread, kind: 'notes' }, { machine: c.selection!.machine, source: 'notes' }),
    }))
  },
})
const other = defineUiExtension({
  name: 'other', version: '2.0.0', api: '^5.75',
  setup(superego) { superego.pane('others', { title: 'Others', menu: true, component: () => null }) },
})

/** A VM asleep, and this computer, which wakes it when `up` is called, or fails to with `refuse`. */
async function asleep({ panes = [], narrow = false, state = 'asleep' as const, thread: rest = {} }: { panes?: Pane[]; narrow?: boolean; state?: 'asleep' | 'waking'; thread?: Partial<ThreadInfo> } = {}) {
  let thread = inFarm('12', 'Fix the offline earnings', { copy: { at: 1 }, ...(panes.length ? { panes } : {}), ...rest as object }, '/home/me/farm')
  let opened = 0
  const waits: { resolve(value: null): void; reject(error: Error): void }[] = []
  const machine = vm({
    state, threads: [thread], entry: { extensions: [{ name: 'notes', version: '1.0.0' }, { name: 'other', version: '1.0.0' }] },
    methods: { 'pane.open': ({ kind, params }: { kind: string; params?: never }) => {
      const same = thread.panes?.find((p) => p.kind === kind && JSON.stringify(p.params) === JSON.stringify(params))
      const pane = same ?? { id: `real${++opened}`, kind, ...(params ? { params } : {}) }
      if (!same) machine.setThreads([thread = { ...thread, panes: [...thread.panes ?? [], pane] }])
      return pane
    } },
  })
  const here = home({ threads: [inFarm('1', 'Here')], methods: { 'machine.wake': () => new Promise((resolve, reject) => { waits.push({ resolve, reject }) }) } })
  ui = await mountUi({ window: true, narrow, extensions: [notes, other], machines: [here, machine], select: { machine: 'vm', thread: '12' } })
  await ui.until(() => Boolean(box()), 'the thread')
  return {
    machine, here,
    wakes: () => asked(here.calls, 'machine.wake').length,
    opens: () => asked(machine.calls, 'pane.open'),
    async up() {
      const { copy: _, ...live } = thread
      machine.setThreads([thread = live])
      await ui!.setMachine('vm', { state: 'connected', sleep: undefined })
      for (const wait of waits.splice(0)) wait.resolve(null)
      await ui!.settle()
    },
    async fail(why: string) {
      await ui!.setMachine('vm', { state: 'asleep', sleep: { since: 1, problem: why } })
      for (const wait of waits.splice(0)) wait.reject(new Error(why))
      await ui!.settle()
    },
  }
}
const columns = () => $$('.panes > [data-column]:not([data-column="thread"])')
const listed = () => $$('.pane-picker .palette__list li').map((li) => li.textContent)
const picker = async () => { await ui!.key('mod+shift+p'); await ui!.until(() => Boolean($('.pane-picker .palette__input')), 'the pane picker') }

it('lists the panes of a thread asleep as awake, in the header’s menu and ⌘⇧P, waking nothing; its other slots wait', async () => {
  const at = await asleep()
  await ui!.until(() => Boolean($('.thread__panes')), 'the pane menu')
  $('.thread__panes')!.click()
  await ui!.until(() => $$('.pane-open-menu .superego-menu__item').length > 0, 'it open')
  const menu = $$('.pane-open-menu .superego-menu__item').map((i) => i.textContent)
  expect(menu).toEqual(expect.arrayContaining(['Notes', 'Board']))
  // One the machine runs at another major isn't there awake either.
  expect(menu).not.toContain('Others')
  await ui!.key('escape')
  await picker()
  expect(listed()).toEqual(menu)
  expect($('.chip-of-theirs')).toBeNull()
  expect([at.wakes(), at.opens()]).toEqual([0, []])
  await ui!.key('escape')
  // Taken out of the menu from there, as awake.
  await ui!.dispatch('layout.place', { view: 'board', place: 'pane', on: false, machine: 'vm', thread: '12' })
  await picker()
  expect(listed()).toEqual(menu.filter((title) => title !== 'Board'))
  await ui!.key('escape')
  await at.up()
  await picker()
  expect(listed()).toEqual(menu.filter((title) => title !== 'Board'))
  expect(at.wakes()).toBe(0)
})

it('wakes the machine for a pane picked, saying so where it will be, and opens it once however often it’s picked', async () => {
  const at = await asleep()
  for (let i = 0; i < 2; i++) {
    await picker()
    await ui!.type('.pane-picker .palette__input', 'notes')
    await ui!.key('enter')
    await ui!.until(() => columns().length === 1, 'its place')
  }
  // Its shortcut too: the same pane.
  await ui!.key('mod+alt+j')
  await ui!.settle()
  expect(columns().map((c) => c.querySelector('.panes__label')?.textContent)).toEqual(['Notes'])
  expect($('.pane-asleep')?.textContent).toBe('Waking…')
  expect([at.wakes(), at.opens()]).toEqual([1, []])
  await ui!.setMachine('vm', { state: 'waking' })
  await at.up()
  await ui!.until(() => $('.pane-of-theirs')?.textContent === 'the notes', 'the pane')
  expect(columns().map((c) => c.dataset.column)).toEqual(['real1'])
  expect(at.opens()).toEqual([{ thread: '12', kind: 'notes' }])
  // The keyboard goes from its place into it.
  await ui!.until(() => Boolean($('[data-column="real1"]')?.contains(document.activeElement)), 'the focus in it')
})

it('opens it in the thread it was picked in, whatever thread is shown by then, and leaves the keyboard there', async () => {
  const at = await asleep({ state: 'waking' })
  await ui!.dispatch('pane.pick', {})
  await ui!.until(() => listed().includes('Board'), 'the panes, on its way up')
  await ui!.type('.pane-picker .palette__input', 'board')
  await ui!.key('enter')
  await ui!.until(() => columns().length === 1, 'its place')
  await ui!.select({ machine: 'local', thread: '1' })
  await ui!.until(() => $('.thread__title')?.textContent === 'Here', 'another thread')
  expect(columns()).toEqual([])
  box().focus()
  await at.up()
  expect(at.opens()).toEqual([{ thread: '12', kind: 'board' }])
  expect(columns()).toEqual([])
  expect(document.activeElement).toBe(box())
  await ui!.select({ machine: 'vm', thread: '12' })
  await ui!.until(() => $('.pane-of-theirs')?.textContent === 'the board', 'the pane in its thread')
  expect(columns()).toHaveLength(1)
})

it('says why the machine couldn’t be woken where the pane would be, to try again or close', async () => {
  const at = await asleep()
  await ui!.key('mod+alt+j')
  await ui!.until(() => columns().length === 1, 'its place')
  await at.fail('Cubicle says no')
  await ui!.until(() => Boolean($('.pane-asleep [role="alert"]')?.textContent?.includes('Cubicle says no')), 'why not')
  expect(at.opens()).toEqual([])
  $('.pane-asleep button')!.click()
  await ui!.until(() => $('.pane-asleep')?.textContent === 'Waking…', 'tried again')
  expect(at.wakes()).toBe(2)
  // Closed meanwhile, it isn't opened.
  await ui!.window!.click('button[aria-label="Close Notes"]')
  await ui!.until(() => columns().length === 0, 'closed')
  await at.up()
  expect(at.opens()).toEqual([])
  expect(columns()).toEqual([])
})

it('wakes for one open already in its own place, and says there why it couldn’t', async () => {
  const at = await asleep({ panes: [{ id: 'p1', kind: 'notes' }] })
  await ui!.key('mod+alt+j')
  await ui!.until(() => $('.pane-asleep')?.textContent === 'Waking…', 'waking there')
  expect(columns().map((c) => c.dataset.column)).toEqual(['p1'])
  await at.fail('Cubicle says no')
  await ui!.until(() => Boolean($('.pane-asleep [role="alert"]')?.textContent?.includes('Cubicle says no')), 'why not')
  $('.pane-asleep button')!.click()
  await ui!.settle()
  await at.up()
  await ui!.until(() => Boolean($('.pane-of-theirs')), 'the pane')
  expect(columns().map((c) => c.dataset.column)).toEqual(['p1'])
})

it('keeps edits not yet saved drawn while the machine is woken for their pane', async () => {
  keepUnsaved({ machine: 'vm', thread: '12', path: 'a.md', pane: 'p1', text: 'mine', disk: '', write: async () => {}, read: async () => '' })
  await asleep({ panes: [{ id: 'p1', kind: 'notes' }] })
  await ui!.key('mod+alt+j')
  await ui!.settle()
  expect($('.pane-of-theirs')?.textContent).toBe('the notes')
  expect($('.pane-asleep')).toBeNull()
  dropUnsaved(unsavedKey('vm', '12', 'a.md'))
})

it('lists them in the phone’s sheet, and opens one from there', async () => {
  const at = await asleep({ narrow: true })
  $('.app__mobiletitle')!.click()
  await ui!.until(() => Boolean($('.thread-sheet [data-item="pane:notes"]')), 'its row')
  expect(at.wakes()).toBe(0)
  $('.thread-sheet [data-item="pane:notes"]')!.click()
  await ui!.until(() => $('.pane-asleep')?.textContent === 'Waking…', 'its place')
  await at.up()
  await ui!.until(() => $('.pane-of-theirs')?.textContent === 'the notes', 'the pane')
})

it('offers none where nothing can be woken, and says why', async () => {
  const gone = inFarm('kept.vm.9', 'Gone', { archived: true, copy: { at: 1, ended: { title: 'The VM is gone' } } })
  const here = home({ threads: [inFarm('start.7', 'Being made', { status: { state: 'working' } })], archived: [gone] })
  ui = await mountUi({ window: true, extensions: [notes], machines: [here, vm({ state: 'disconnected', entry: { copied: true, sleep: undefined } })], select: { machine: 'vm', thread: '12' } })
  const says = async () => { await ui!.until(() => Boolean(box()) || Boolean($('.thread__title')), 'the thread'); await picker(); const words = $('.pane-picker')!.textContent; await ui!.key('escape'); await ui!.until(() => !$('.pane-picker'), 'shut'); return words }
  expect(await says()).toContain('The VM is offline')
  await ui.select({ thread: 'start.7' })
  await ui.until(() => $('.thread__title')?.textContent === 'Being made', 'the start')
  expect(await says()).toContain('Not started yet')
  await ui.select({ thread: 'kept.vm.9' })
  await ui.until(() => $('.thread__title')?.textContent === 'Gone', 'the one kept')
  expect(await says()).toContain('The VM is gone')
  expect($('.thread__panes')).toBeNull()
})
