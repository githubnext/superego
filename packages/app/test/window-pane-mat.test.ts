// @vitest-environment happy-dom
// The mat: the room beside a thread with no pane open, where a pane would open. It leads with the first suggestion by
// order (one of a kind the thread can't open left out), names the rest with the pane menu's other kinds, and falls back
// to the ask and the pane picker's key with none; its corner hides it for every thread, with an undo; it shows only
// where a pane's least fits beside the thread, and never with a pane open or on a phone.
import { afterEach, expect, it, vi } from 'vitest'
import { createElement, Fragment, type ComponentType } from 'react'
import { defineUiExtension, type PaneSuggestion } from '../src/renderer/extension-api.ts'
import { useValue } from '../src/renderer/client.ts'
import { fakeMachine, mountUi, testThread, type TestWindow } from '../../sdk/src/testing.ts'

const $ = (selector: string) => document.querySelector<HTMLElement>(selector)
const $$ = (selector: string) => [...document.querySelectorAll<HTMLElement>(selector)]
const width = (selector: string) => parseFloat($(selector)?.style.width ?? '')

let ui: TestWindow | undefined
afterEach(async () => {
  await ui?.unmount()
  ui = undefined
  vi.restoreAllMocks()
  localStorage.clear()
})

const Nothing: ComponentType = () => null
/** Pane kinds to suggest and offer: three in the pane menu, one (`hidden`) not. */
const kinds = defineUiExtension({
  name: 'kinds',
  setup(superego) {
    superego.pane('pr', { title: 'Pull request', component: Nothing })
    superego.pane('browser', { title: 'Browser', component: Nothing, menu: true })
    superego.pane('diff', { title: 'Changes', component: Nothing, menu: true })
    superego.pane('files', { title: 'Files', component: Nothing, menu: true })
  },
})
/** Suggestions in the order the bundled ones take: a pull request, a dev server (once `test.server` says), the changes. */
const suggesting = (say: { pr?: boolean; changes?: boolean; unknown?: boolean }) => defineUiExtension({
  name: 'suggesting',
  setup(superego) {
    // Registered out of order: the order says which leads.
    if (say.changes) superego.paneSuggestion(() => ({ kind: 'diff', title: 'Changes', detail: createElement(Fragment, null, '3 files ', createElement('b', null, '+25')) }), { order: 30 })
    if (say.unknown) superego.paneSuggestion(() => ({ kind: 'nowhere', title: 'Nowhere' }), { order: 1 })
    superego.paneSuggestion(({ machine }) => {
      const url = useValue<string | null>(machine, 'test.server')
      return url ? { kind: 'browser', title: 'Browser', params: { url }, detail: new URL(url).host } satisfies PaneSuggestion : undefined
    }, { order: 20 })
    if (say.pr) superego.paneSuggestion(() => ({ kind: 'pr', title: '#142', params: { url: 'https://github.com/o/r/pull/142' }, detail: 'Approved' }), { order: 10 })
  },
})

/** A window `windowWidth` wide whose pane row has `row` for its columns, showing `alone` (no panes) or `paned`. */
async function shown({ row = 1300, say = {}, narrow = false, thread = 'alone', server = null, refuse }: {
  row?: number; say?: Parameters<typeof suggesting>[0]; narrow?: boolean; thread?: string; server?: string | null
  /** Why opening a pane fails, when it does. */
  refuse?: string
} = {}) {
  vi.spyOn(window, 'innerWidth', 'get').mockReturnValue(row + 300)
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(function (this: HTMLElement) { return this.matches('.panes') ? row : 0 })
  const machine = fakeMachine({
    threads: [testThread({ id: 'alone', title: 'alone' }), testThread({ id: 'paned', title: 'paned', panes: [{ id: 'p1', kind: 'files' }] })],
    values: { 'test.server': server },
    methods: { 'pane.open': () => { if (refuse) throw new Error(refuse); return null } },
  })
  ui = await mountUi({ window: true, narrow, extensions: [kinds, suggesting(say)], machines: [machine], select: { thread } })
  await ui.until(() => Boolean($('.panes > [data-column="thread"]')) && (narrow || $('.thread__title')?.textContent === thread), 'the thread shown')
  await ui.settle()
  return machine
}

const lead = () => $('.pane-mat__lead .pane-mat__title')?.textContent
const rest = () => $$('.pane-mat__name').map((b) => b.textContent)

it('leads with the pull request, then names the rest and the pane menu’s other kinds', async () => {
  const machine = await shown({ say: { pr: true, changes: true, unknown: true }, server: 'http://localhost:5173/' })
  await ui!.until(() => lead() === '#142', 'the pull request leads')
  // A suggestion of a kind the thread can't open isn't offered; one suggested isn't named again from the menu.
  expect(rest()).toEqual(['Browser', 'Changes', 'Files'])
  expect($('.pane-mat__lead .pane-mat__detail')?.textContent).toBe('Approved')
  // Beside it, the thread as beside a pane: half the room, no narrower than 640; the mat the rest of the row.
  expect(width('.panes > [data-column="thread"]')).toBe(640)
  expect(width('.pane-mat')).toBe(1300 - 640 - 2 * 8)

  await ui!.window!.click('.pane-mat__lead')
  await ui!.until(() => machine.calls.some((c) => c.method === 'action.run' && c.params.id === 'pane.open'), 'the pull request opened')
  expect(machine.calls.find((c) => c.params?.id === 'pane.open')!.params.params).toEqual({ thread: 'alone', kind: 'pr', params: { url: 'https://github.com/o/r/pull/142' } })
})

it('says on the mat when what it offers fails to open', async () => {
  const error = vi.spyOn(console, 'error').mockImplementation(() => {})
  await shown({ say: { pr: true }, refuse: 'The thread is archived.' })
  await ui!.until(() => lead() === '#142', 'the pull request leads')
  await ui!.window!.click('.pane-mat__lead')
  await ui!.until(() => Boolean($('.pane-mat__failed')), 'the failure said')
  expect($('.pane-mat__failed')!.textContent).toBe("Couldn't open #142: The thread is archived.")
  expect($('.pane-mat__failed')!.getAttribute('role')).toBe('alert')
  expect(error).toHaveBeenCalledWith('The mat: open #142 failed:', expect.anything())
})

it('leads with a dev server once one says where it is, then with the changes once it stops', async () => {
  const machine = await shown({ say: { changes: true } })
  await ui!.until(() => lead() === 'Changes', 'the changes lead')
  expect($('.pane-mat__lead .pane-mat__detail')?.innerHTML).toBe('3 files <b>+25</b>')
  machine.setValue('test.server', 'http://localhost:4321/')
  await ui!.until(() => lead() === 'Browser', 'the dev server leads')
  expect($('.pane-mat__lead .pane-mat__detail')?.textContent).toBe('localhost:4321')
  expect(rest()).toEqual(['Changes', 'Files'])
  await ui!.window!.click('Files')
  await ui!.until(() => machine.calls.some((c) => c.params?.id === 'pane.open'), 'a name opens its pane')
  expect(machine.calls.find((c) => c.params?.id === 'pane.open')!.params.params).toEqual({ thread: 'alone', kind: 'files' })
  machine.setValue('test.server', null)
  await ui!.until(() => lead() === 'Changes', 'the changes lead again')
})

it('falls back to the ask and the pane picker with nothing of the thread’s own; the ask fills the composer, unsent', async () => {
  const machine = await shown()
  await ui!.until(() => Boolean($('.pane-mat')), 'the mat')
  expect($('.pane-mat__lead')).toBeNull()
  expect($('.pane-mat__rest')).toBeNull()
  expect($('.pane-mat__pick')?.textContent).toContain('Open a pane')
  await ui!.window!.click('Ask the agent to show its work here')
  await ui!.until(() => ($('.composer textarea') as HTMLTextAreaElement | null)?.value.includes('Show me your work in a pane.') === true, 'the ask in the composer')
  expect(machine.calls.some((c) => c.method === 'thread.send')).toBe(false)
})

it('hides from its corner for every thread, with an undo', async () => {
  await shown()
  await ui!.until(() => Boolean($('.pane-mat')), 'the mat')
  await ui!.window!.click('.pane-mat__hide')
  await ui!.until(() => !$('.pane-mat') && $('.pane-mat-notice')?.textContent?.includes('Mat hidden') === true, 'hidden, and said')
  expect(width('.panes > [data-column="thread"]')).toBe(1300 - 8)
  await ui!.window!.click('Undo')
  await ui!.until(() => Boolean($('.pane-mat')) && !$('.pane-mat-notice'), 'back')
})

it('gives way where a pane’s least doesn’t fit beside the thread, beside a pane, and on a phone', async () => {
  await shown({ row: 740 })
  await ui!.settle()
  expect($('.pane-mat')).toBeNull()
  expect(width('.panes > [data-column="thread"]')).toBe(740 - 8)
  await ui!.unmount()
  vi.restoreAllMocks()

  await shown({ thread: 'paned' })
  expect($('.pane-mat')).toBeNull()
  await ui!.unmount()
  vi.restoreAllMocks()

  await shown({ narrow: true })
  expect($('.panes--narrow')).not.toBeNull()
  expect($('.pane-mat')).toBeNull()
})
