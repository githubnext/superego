// @vitest-environment happy-dom
// Stacked vs scrolling pane layout is per thread (kept via `pane.setLayout` on daemons with `pane-layout`; an older
// daemon's toggle changes the default). Threads without their own follow the app setting (`app.panes.layout`), and
// `pane.keepThread`'s `when` uses the current thread's effective layout.
import { afterEach, expect, it, vi } from 'vitest'
import { FEATURES, type PaneLayout, type ThreadInfo } from '@superegotools/protocol'
import { fakeMachine, mountUi, testThread, type TestWindow } from '../../sdk/src/testing.ts'

const $ = (selector: string) => document.querySelector<HTMLElement>(selector)

let ui: TestWindow | undefined
afterEach(async () => {
  await ui?.unmount()
  ui = undefined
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
  vi.spyOn(window, 'innerWidth', 'get').mockReturnValue(tight ? 1100 : 2000)
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(function (this: HTMLElement) { return this.matches('.panes') ? 1600 : 0 })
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

it('stacks a scrolled thread\'s panes in a window too tight for the whole desktop, with no switch to change it', async () => {
  const machine = layoutMachine()
  await mountWith(machine)
  await ui!.dispatch('pane.layout', { layout: 'scroll' })
  await ui!.until(() => !$('.panes--stack'), 'scrolled, wide')
  expect($('.strip__layout')).not.toBeNull()
  await ui!.unmount()

  await mountWith(machine, true)
  await ui!.until(() => Boolean($('.panes--stack')), 'stacked, tight')
  expect($('.strip__layout')).toBeNull()
  expect(ui!.registry.router.offered('pane.layout')).toBe(false)
  expect(ui!.registry.router.offered('pane.keepThread')).toBe(false)
})
