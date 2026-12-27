// @vitest-environment happy-dom
// Stacked vs scrolling pane layout is per thread (kept via `pane.setLayout` on daemons with `pane-layout`; an older
// daemon's toggle changes the default). Threads without their own follow the app setting (`app.panes.layout`), and
// `pane.keepThread`'s `when` uses the current thread's effective layout.
import { afterEach, expect, it, vi } from 'vitest'
import { readLocalState } from '../src/renderer/local-state.ts'
import { beforeThread, columnOrder, moveColumn } from '../src/renderer/pane-order.ts'
import { FEATURES, type PaneLayout, type ThreadInfo } from '@superegotools/protocol'
import { fakeMachine, mountUi, testThread, type TestWindow } from '../../sdk/src/testing.ts'

const $ = (selector: string) => document.querySelector<HTMLElement>(selector)

let ui: TestWindow | undefined
afterEach(async () => {
  await ui?.unmount()
  ui = undefined
  beforeThread.set({})
  vi.restoreAllMocks()
  localStorage.clear()
})

function makeThreads(): ThreadInfo[] {
  return [
    testThread({ id: 'first', title: 'first', panes: [{ id: 'p1', kind: 'nothing-drawn' }] }),
    testThread({ id: 'second', title: 'second', panes: [{ id: 'p2', kind: 'nothing-drawn' }] }),
  ]
}

/** A fake machine whose `pane.setLayout` mutates its thread list and notifies watchers, like a real daemon. */
function layoutMachine(features: string[] = [...FEATURES]) {
  let list = makeThreads()
  const machine = fakeMachine({
    threads: list,
    features,
    methods: {
      'pane.setLayout': (params) => {
        const { thread, layout } = params as { thread: string; layout?: PaneLayout }
        list = list.map((t) => t.id === thread ? (layout ? { ...t, paneLayout: layout } : { ...t, paneLayout: undefined }) : t)
        machine.setThreads(list)
        return null
      },
    },
  })
  return machine
}

async function mountWith(machine: ReturnType<typeof fakeMachine>, tight = false) {
  vi.spyOn(window, 'innerWidth', 'get').mockReturnValue(tight ? 744 : 2000)
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(function (this: HTMLElement) { return this.matches('.panes') ? (tight ? 692 : 1600) : 0 })
  ui = await mountUi({ window: true, machines: [machine], select: { thread: 'first' }, tight })
  await ui.until(() => Boolean($('.panes')), 'first thread panes rendered')
  return ui
}

it('toggles pane layout per thread via pane.setLayout, leaving other threads and the default setting untouched', async () => {
  const machine = layoutMachine()
  await mountWith(machine)

  // Both threads start stacked (the default setting).
  expect($('.panes--stack')).not.toBeNull()
  expect(ui!.registry.router.offered('pane.keepThread')).toBe(false)

  // Toggle first thread to scroll via the pane.layout window action.
  await ui!.dispatch('pane.layout', {})
  await ui!.until(() => !$('.panes--stack') && Boolean($('.panes--keep')), 'first thread switched to scroll')
  expect(machine.calls.find((c) => c.params?.id === 'pane.setLayout')?.params.params).toEqual({ thread: 'first', layout: 'scroll' })
  // pane.keepThread is now offered because the current thread is scrolled.
  expect(ui!.registry.router.offered('pane.keepThread')).toBe(true)

  // Switching to the second thread: still on the default (stack), and pane.keepThread is not offered.
  await ui!.select({ thread: 'second' })
  await ui!.until(() => $('.thread__title')?.textContent === 'second' && Boolean($('.panes--stack')), 'second thread stays on default stack')
  expect(ui!.registry.router.offered('pane.keepThread')).toBe(false)

  // Changing the default setting updates threads without their own layout, without touching threads that set theirs.
  await ui!.dispatch('app.settings.set', { key: 'app.panes.layout', value: 'scroll' }, { machine: 'app' })
  await ui!.until(() => !$('.panes--stack'), 'second thread follows updated default')

  // Explicitly stack the second thread; first thread stays scroll.
  await ui!.dispatch('pane.layout', { layout: 'stack' })
  await ui!.until(() => Boolean($('.panes--stack')), 'second thread stacked')
  await ui!.select({ thread: 'first' })
  await ui!.until(() => $('.thread__title')?.textContent === 'first' && !$('.panes--stack'), 'first thread remains scroll')
})

it("toggles the default when the daemon doesn't offer pane-layout", async () => {
  const machine = layoutMachine(FEATURES.filter((f) => f !== 'pane-layout'))
  await mountWith(machine)

  expect($('.panes--stack')).not.toBeNull()
  await ui!.dispatch('pane.layout', {})
  await ui!.until(() => !$('.panes--stack'), 'switched to scroll')
  expect(machine.calls.some((c) => c.params?.id === 'pane.setLayout')).toBe(false)
  expect(ui!.registry.router.offered('pane.keepThread')).toBe(true)
  await ui!.select({ thread: 'second' })
  await ui!.until(() => $('.thread__title')?.textContent === 'second' && !$('.panes--stack'), 'second thread follows the default')
})

it('keeps the full scrolling controls but starts unpinned on a portrait tablet', async () => {
  const machine = layoutMachine()
  await mountWith(machine)
  await ui!.dispatch('pane.layout', { layout: 'scroll' })
  await ui!.unmount()

  const view = await mountWith(machine, true)
  expect($('.app.is-collapsed .app__titlebar')).not.toBeNull()
  expect($('.panes--keep')).toBeNull()
  expect($('.strip__layout')).not.toBeNull()
  expect(view.registry.router.offered('pane.keepThread')).toBe(true)
  expect($('[data-column=thread]')!.style.width).toBe('656px')
  await view.dispatch('pane.moveRight', {})
  await view.until(() => $('.strip__tab')?.dataset.pane === 'p1', 'Thread movable by default in portrait')
  await view.dispatch('pane.keepThread', {})
  await view.until(() => Boolean($('.panes--keep')), 'explicitly pinned')
  await view.dispatch('pane.keepThread', {})
  await view.until(() => Boolean($('.strip__tab:not([data-pane])[data-movable]')), 'movable Thread')
  await view.dispatch('pane.layout', { layout: 'stack' })
  await view.until(() => Boolean($('.panes--stack')), 'stacked, tight')
})

it('holds to move Thread, keeps tabs and columns together and restores its place after pinning and stacking', async () => {
  const machine = layoutMachine()
  const view = await mountWith(machine)
  await view.dispatch('pane.layout', { layout: 'scroll' })
  await view.until(() => Boolean($('.panes--keep')), 'pinned')
  const tab = () => $('.strip__tab:not([data-pane])')!
  const first = () => $('.strip__tab') === tab()
  expect(tab().hasAttribute('data-movable')).toBe(false)
  await view.dispatch('pane.keepThread', { keep: false })
  await view.until(() => tab().hasAttribute('data-movable'), 'unpinned')
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(100)
  vi.spyOn(HTMLElement.prototype, 'offsetLeft', 'get').mockImplementation(function (this: HTMLElement) { return this.matches('.strip__tab[data-pane]') ? 100 : 0 })
  const touch = (type: string, clientX = 0, pointerId = 1) => tab().dispatchEvent(new PointerEvent(type, { bubbles: true, pointerType: 'touch', isPrimary: true, pointerId, button: 0, clientX }))
  touch('pointerdown')
  touch('pointermove', 90)
  touch('pointerup', 90)
  expect(first()).toBe(true)
  touch('pointerdown')
  await view.until(() => tab().hasAttribute('data-dragged'), 'lifted')
  touch('pointermove', 90)
  touch('pointercancel')
  expect(first()).toBe(true)
  expect(tab().style.transform).toBe('')
  touch('pointerdown')
  await view.until(() => tab().hasAttribute('data-dragged'), 'lifted again')
  touch('pointermove', 90)
  touch('pointerup', 90, 2)
  expect(tab().hasAttribute('data-dragged')).toBe(true)
  touch('pointerup', 90)
  await view.until(() => !first(), 'thread last')
  expect(Number($('[data-column="thread"]')!.style.order)).toBeGreaterThan(Number($('[data-column="p1"]')!.style.order))
  await view.dispatch('pane.keepThread', { keep: true })
  await view.until(first, 'pinned left')
  await view.dispatch('pane.keepThread', { keep: false })
  await view.until(() => !first(), 'restored')
  await view.dispatch('pane.layout', { layout: 'stack' })
  await view.until(first, 'stacked left')
  await view.dispatch('pane.layout', { layout: 'scroll' })
  await view.until(() => !first(), 'restored again')
  await view.dispatch('pane.moveLeft', {})
  await view.until(first, 'moved left with keys')
  expect(machine.calls.some((c) => c.params?.id === 'pane.move')).toBe(false)
})

it('moves a pane across Thread, translating only pane changes for the daemon and undoing a failed move', () => {
  const key = 'local/cross'
  const ids = ['a', 'b', 'c']
  const row = (open = ids) => columnOrder(open, beforeThread.get()[key])
  expect(moveColumn(key, row(), 'a', 0)).toBeUndefined()
  expect(row()).toEqual(['a', 'thread', 'b', 'c'])
  expect(row(['b', 'c'])).toEqual(['thread', 'b', 'c'])
  const change = moveColumn(key, row(), 'c', 0)!
  expect(change.to).toBe(0)
  expect(row(change.panes)).toEqual(['c', 'a', 'thread', 'b'])
  change.undo()
  expect(row()).toEqual(['a', 'thread', 'b', 'c'])
  moveColumn(key, row(), 'thread', 0)
  expect(row()).toEqual(['thread', ...ids])
})

it('steps through a reordered row and focuses Thread when its right neighbour closes', async () => {
  const panes = ['a', 'b'].map((id) => ({ id, kind: 'nothing-drawn' }))
  const thread = testThread({ id: 'first', panes, paneLayout: 'scroll' })
  const machine = fakeMachine({ threads: [thread], features: [...FEATURES], methods: { 'pane.focus': () => null } })
  const view = await mountWith(machine)
  await view.dispatch('pane.keepThread', { keep: false })
  await view.until(() => !$('.panes--keep'), 'unpinned')
  await view.dispatch('pane.moveRight', {})
  await view.until(() => $('.strip__tab')?.dataset.pane === 'a', 'Thread between a and b')
  await view.dispatch('pane.next', {})
  await view.until(() => $('.strip__tab.is-focused')?.dataset.pane === 'b', 'next after Thread is b')
  machine.setThreads([{ ...thread, panes: panes.slice(0, 1) }])
  await view.until(() => Boolean($('.strip__tab.is-focused:not([data-pane])')), 'back on Thread')
  await view.dispatch('pane.moveLeft', {})
})

it.each(['pinned', 'stacked'] as const)('remembers the new left neighbour after a %s move, reload and close', async (mode) => {
  const a = { id: 'a', kind: 'nothing-drawn' }
  const b = { ...a, id: 'b' }
  const thread = testThread({ id: 'first', panes: [a, b], paneLayout: 'scroll' })
  const layout = mode === 'stacked' ? 'stack' : 'scroll'
  const machine = fakeMachine({ threads: [thread], features: [...FEATURES], methods: {
    'pane.focus': () => null,
    'pane.move': () => {
      machine.setThreads([{ ...thread, paneLayout: layout, panes: [b, a] }])
      return null
    },
  } })
  const tabs = () => Array.from(document.querySelectorAll<HTMLElement>('.strip__tab'), (tab) => tab.dataset.pane ?? 'thread').join()
  const view = await mountWith(machine)
  await view.dispatch('pane.keepThread', { keep: false })
  await view.until(() => !$('.panes--keep'), 'unpinned')
  await view.dispatch('pane.moveRight', {})
  await view.until(() => tabs() === 'a,thread,b', 'between panes')
  if (mode === 'stacked') machine.setThreads([{ ...thread, paneLayout: layout }])
  else await view.dispatch('pane.keepThread', { keep: true })
  await view.until(() => tabs() === 'thread,a,b', 'Thread fixed first')
  await view.dispatch('pane.previous', {})
  await view.until(() => $('.strip__tab.is-focused')?.dataset.pane === 'b', 'focused b')
  await view.dispatch('pane.moveLeft', {})
  await view.until(() => tabs() === 'thread,b,a', 'b moved before a')
  if (mode === 'stacked') machine.setThreads([{ ...thread, panes: [b, a] }])
  else await view.dispatch('pane.keepThread', { keep: false })
  await view.until(() => tabs() === 'b,thread,a', 'restored between panes')
  await view.unmount()
  const saved = readLocalState('pane.beforeThread', {})
  expect(saved).toEqual({ 'local/first': ['b'] })
  // Also exercise a window saved by an older build with a stale prefix.
  beforeThread.set(mode === 'stacked' ? { 'local/first': ['a'] } : saved)
  const restored = await mountWith(machine)
  await restored.dispatch('pane.keepThread', { keep: false })
  await restored.until(() => tabs() === 'b,thread,a', 'reloaded')
  machine.setThreads([{ ...thread, panes: [b] }])
  await restored.until(() => document.querySelectorAll('.strip__tab').length === 2, 'closed a')
  expect(tabs()).toBe('b,thread')
})
