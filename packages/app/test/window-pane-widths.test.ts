// @vitest-environment happy-dom
// A column dragged wider is kept: with the thread, where its machine can (`pane.resize`), else in the window, by
// thread, as a factor of the window's width; shown again as the thread is shown again. Where a pane starts, as its
// kind says, and the mat past the panes in a row they leave room in.
import { afterEach, expect, it, vi } from 'vitest'
import { createElement } from 'react'
import { FEATURES } from '@superegotools/protocol'
import { defineUiExtension, type PaneKind } from '../src/renderer/extension-api.ts'
import { MAT_END, windowFactor } from '../src/renderer/pane-layout.ts'
import { fakeMachine, mountUi, testThread, type TestWindow } from '../../sdk/src/testing.ts'

const $ = (selector: string) => document.querySelector<HTMLElement>(selector)
/** The thread's column, as wide as it's drawn. */
const threadWidth = () => parseFloat($('.panes > [data-column="thread"]')?.style.width ?? '')

let ui: TestWindow | undefined
afterEach(async () => {
  await ui?.unmount()
  ui = undefined
  vi.restoreAllMocks()
  localStorage.clear()
})

/** A window 2000 wide whose pane row has `row` for its columns, showing `paned` (a thread with a pane) on `machine`. */
async function shown(machine: ReturnType<typeof fakeMachine>, { row = 1600, kinds }: { row?: number; kinds?: Record<string, Partial<PaneKind>> } = {}) {
  vi.spyOn(window, 'innerWidth', 'get').mockReturnValue(2000)
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(function (this: HTMLElement) { return this.matches('.panes') ? row : 0 })
  const extensions = kinds ? [defineUiExtension({ name: 'kinds', setup: (superego) => { for (const [kind, about] of Object.entries(kinds)) superego.pane(kind, { title: kind, component: Nothing, ...about }) } })] : []
  ui = await mountUi({ window: true, machines: [machine], extensions, select: { thread: 'paned' } })
  await ui.until(() => threadWidth() > 0, 'the thread beside its pane')
  return ui
}

/** Only Scroll gives individual panes widths and resize handles. */
async function scrollPanes() {
  await ui!.dispatch('app.settings.set', { key: 'app.panes.layout', value: 'scroll' }, { machine: 'app' })
  await ui!.until(() => Boolean($('.panes--keep')), 'Scroll with the thread kept in view')
}

/** The handle after the thread dragged `by` px to the right, and let go. */
function drag(by: number) {
  const gap = $('.panes__gap--thread')!
  gap.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, clientX: 500 }))
  window.dispatchEvent(new PointerEvent('pointermove', { clientX: 500 + by }))
  window.dispatchEvent(new PointerEvent('pointerup', { clientX: 500 + by }))
}

const Nothing = () => createElement('div')
/** A pane's column, as wide as it's drawn. */
const paneWidth = (id = 'p1') => parseFloat($(`.panes > [data-column="${id}"]`)?.style.width ?? '')

const threads = () => [
  testThread({ id: 'paned', title: 'paned', panes: [{ id: 'p1', kind: 'nothing-drawn' }] }),
  testThread({ id: 'other', title: 'other', panes: [{ id: 'p2', kind: 'nothing-drawn' }] }),
]

it("keeps a dragged width in the window, by thread, where the machine can't keep it", async () => {
  const machine = fakeMachine({ threads: threads(), features: FEATURES.filter((f) => f !== 'pane-resize') })
  await shown(machine)
  expect($('.panes--stack')).not.toBeNull()
  const before = threadWidth()
  drag(100)
  await ui!.until(() => threadWidth() === before + 100, 'the thread dragged wider')
  expect(machine.calls.some((c) => c.params?.id === 'pane.resize')).toBe(false)
  const kept = JSON.parse(Object.entries({ ...localStorage }).find(([key]) => key.endsWith('pane.columnWidths'))![1] as string)
  expect(kept).toEqual({ 'local/paned': { thread: { width: windowFactor(before + 100, 2000) } } })

  await ui!.select({ thread: 'other' })
  await ui!.until(() => $('.thread__title')?.textContent === 'other' && threadWidth() === before, 'another thread, at its default')
  await ui!.select({ thread: 'paned' })
  await ui!.until(() => $('.thread__title')?.textContent === 'paned' && threadWidth() === before + 100, 'the width kept, shown again')

  // A double click puts it back, and forgets it.
  $('.panes__gap--thread')!.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
  await ui!.until(() => threadWidth() === before, 'put back')
  expect(Object.keys({ ...localStorage }).some((key) => key.endsWith('pane.columnWidths'))).toBe(false)
})

it('keeps a dragged width with the thread where the machine can, not in the window', async () => {
  const machine = fakeMachine({ threads: threads(), features: [...FEATURES], methods: { 'pane.resize': () => null } })
  await shown(machine)
  const before = threadWidth()
  drag(100)
  await ui!.until(() => threadWidth() === before + 100, 'the thread dragged wider')
  await ui!.until(() => machine.calls.some((c) => c.params?.id === 'pane.resize'), 'kept with the thread')
  expect(machine.calls.find((c) => c.params?.id === 'pane.resize')!.params.params).toEqual({ thread: 'paned', width: windowFactor(before + 100, 2000) })
  expect(Object.keys({ ...localStorage }).some((key) => key.endsWith('pane.columnWidths'))).toBe(false)
})

it('starts a pane as its kind says, a width or a formula over the room, and shows the mat past it', async () => {
  const machine = fakeMachine({ threads: threads(), features: [...FEATURES] })
  // A row of 2400: the room for columns 2384.
  await shown(machine, { row: 2400, kinds: { 'nothing-drawn': { defaultWidth: (room) => Math.min(900, room * 0.6) } } })
  await scrollPanes()
  await ui!.until(() => paneWidth() === 900, 'the pane as its kind says')
  expect(threadWidth()).toBe(760)
  // Past it, what it leaves of the row: the mat, bare.
  await ui!.until(() => Boolean($('.pane-mat')), 'the mat past the pane')
  expect(parseFloat($('.pane-mat')!.style.width)).toBe(2400 - 760 - 900 - 2 * 8 - MAT_END)
  expect($('.pane-mat__on')).toBeNull()
})

it('starts a pane the usual way where its kind says something that is not a width, saying so on its tab', async () => {
  const error = vi.spyOn(console, 'error').mockImplementation(() => {})
  const machine = fakeMachine({ threads: threads(), features: [...FEATURES] })
  await shown(machine, { kinds: { 'nothing-drawn': { defaultWidth: () => Number.NaN } } })
  await scrollPanes()
  await ui!.until(() => paneWidth() > 0, 'the pane')
  // A row of 1600: each its reading width.
  expect([threadWidth(), paneWidth()]).toEqual([760, 760])
  expect($('.strip__tab[data-pane="p1"]')?.getAttribute('title')).toContain("Its kind's default width failed")
  expect(error).toHaveBeenCalled()
})

it('captures and releases the pointer on handle drag and lets a pane grow past beside with Keep thread in view on', async () => {
  const machine = fakeMachine({ threads: threads(), features: [...FEATURES], methods: { 'pane.resize': () => null } })
  // Row 1200, thread starts at 640 so beside is 1200 - 16 - 20 - 640 = 524.
  await shown(machine, { row: 1200 })
  await scrollPanes()
  await ui!.until(() => threadWidth() === 640 && paneWidth() === 524, 'default widths beside kept thread')

  const gap = document.querySelectorAll<HTMLElement>('.panes > .panes__gap')[1]!
  const captured = new Set<number>()
  const setCapture = vi.fn((id: number) => { captured.add(id) })
  const hasCapture = vi.fn((id: number) => captured.has(id))
  const releaseCapture = vi.fn((id: number) => { captured.delete(id) })
  gap.setPointerCapture = setCapture
  gap.hasPointerCapture = hasCapture
  gap.releasePointerCapture = releaseCapture

  // Mock the row's bounding rect so edgeScroll doesn't fire at clientX=1400 in happy-dom (default rect is 0..0).
  vi.spyOn($('.panes')!, 'getBoundingClientRect').mockReturnValue({ left: 0, right: 2000, top: 0, bottom: 800, width: 2000, height: 800, x: 0, y: 0, toJSON: () => ({}) } as DOMRect)

  gap.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerId: 7, clientX: 1100 }))
  expect(setCapture).toHaveBeenCalledWith(7)
  expect(document.documentElement.classList.contains('is-resizing-columns')).toBe(true)

  // Drag 300px wider — well past beside (524), up to 824 (< wholeOf(1200) = 1192).
  window.dispatchEvent(new PointerEvent('pointermove', { pointerId: 7, clientX: 1400 }))
  await ui!.until(() => paneWidth() === 824, 'pane grows past beside while Keep thread in view is on')

  window.dispatchEvent(new PointerEvent('pointerup', { pointerId: 7, clientX: 1400 }))
  expect(releaseCapture).toHaveBeenCalledWith(7)
  expect(document.documentElement.classList.contains('is-resizing-columns')).toBe(false)
})

