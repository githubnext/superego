// @vitest-environment happy-dom
// A column maximized (maximized.ts, panes.tsx) is remembered per thread: another thread shown and back, it's maximized
// again; the other thread's own isn't; restored, it's gone for that thread alone.
import { createElement as h } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { fakeMachine, mountUi, testThread, type TestWindow } from '../../sdk/src/testing.ts'
import { defineUiExtension } from '../src/renderer/sdk-ui.ts'

const $ = (selector: string) => document.querySelector<HTMLElement>(selector)

let ui: TestWindow | undefined
afterEach(async () => { await ui?.unmount(); ui = undefined; localStorage.clear() })

const mail = defineUiExtension({ name: 'mail', setup: (superego) => { superego.pane('mail', { title: 'Mail', component: () => h('div', { className: 'mail-pane' }, 'Inbox') }) } })
const machine = () => fakeMachine({
  threads: [
    testThread({ id: 'mail', title: 'Mail', cwd: '/work', panes: [{ id: 'm1', kind: 'mail', params: {} }] }),
    testThread({ id: 'other', title: 'Other', cwd: '/work', panes: [{ id: 'o1', kind: 'mail', params: {} }] }),
  ],
  methods: { 'pane.focus': () => ({}) },
})
const maximized = () => $('.panes__column.is-maximized')?.dataset.column

it('keeps a thread maximized while another is shown, and restores it for that thread alone', async () => {
  ui = await mountUi({ window: true, extensions: [mail], machines: [machine()], select: { thread: 'mail' } })
  await ui.until(() => Boolean($('[data-column="m1"]')), "Mail's pane")
  await ui.registry.router.dispatch('pane.maximize', { column: 'm1' })
  await ui.until(() => maximized() === 'm1', 'the pane maximized')

  // Another thread: its own layout, nothing maximized.
  await ui.select({ thread: 'other' })
  await ui.until(() => Boolean($('[data-column="o1"]')), "Other's pane")
  expect(maximized()).toBeUndefined()

  // Back: maximized again.
  await ui.select({ thread: 'mail' })
  await ui.until(() => maximized() === 'm1', 'maximized again')

  // Kept across a reload of the window.
  expect(JSON.parse(localStorage.getItem('superego.pane.maximized.threads') ?? '{}')).toEqual({ 'local/mail': { column: 'm1', panes: ['m1'] } })

  // Restored: gone for Mail.
  await ui.registry.router.dispatch('pane.maximize', { column: 'm1' })
  await ui.until(() => maximized() === undefined, 'restored')
  await ui.select({ thread: 'other' })
  await ui.select({ thread: 'mail' })
  await ui.until(() => Boolean($('[data-column="m1"]')), "Mail's pane")
  expect(maximized()).toBeUndefined()
})

const doubleClick = (selector: string) => $(selector)!.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))

it('toggles the named column from either title and leaves thread renaming alone', async () => {
  ui = await mountUi({ window: true, extensions: [mail], machines: [machine()], select: { thread: 'mail' } })
  await ui.until(() => Boolean($('.strip__tab[data-pane="m1"]')), 'Mail tab')
  doubleClick('.strip__tab[data-pane="m1"] .strip__label')
  await ui.until(() => maximized() === 'm1', 'Mail maximized')
  doubleClick('.panes__label-text')
  await ui.until(() => !maximized(), 'Mail restored')
  // Anywhere on the pane's header, past its title too; not on its buttons.
  doubleClick('.panes__fill')
  await ui.until(() => maximized() === 'm1', 'Mail maximized from its header')
  doubleClick('.panes__close')
  doubleClick('.panes__tab')
  await ui.until(() => !maximized(), 'Mail restored from its header')
  doubleClick('.strip__tab:not([data-pane])')
  await ui.until(() => maximized() === 'thread', 'thread maximized')
  doubleClick('.thread__title')
  await ui.until(() => Boolean($('input[aria-label="Thread title"]')), 'editing the title')
  expect(maximized()).toBe('thread')
})

it('leaves narrow pane titles alone', async () => {
  ui = await mountUi({ window: true, narrow: true, extensions: [mail], machines: [machine()], select: { thread: 'mail' } })
  await ui.until(() => Boolean($('.strip--narrow .strip__tab[data-pane]')), 'narrow tabs')
  const dispatch = vi.spyOn(ui.registry.router, 'dispatch')
  doubleClick('.strip__tab[data-pane]')
  doubleClick('.panes__label-text')
  expect(dispatch.mock.calls.some(([action]) => action === 'pane.maximize')).toBe(false)
})
