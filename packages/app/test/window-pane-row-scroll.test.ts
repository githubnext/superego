// @vitest-environment happy-dom
// The row of columns as it scrolls: shown again, a thread's row comes back scrolled as it was left; on a phone, a swipe
// that settles on a card gives its column the focus; a handle dragged to the row's edge scrolls the row on, the column
// growing with it.
import { afterEach, expect, it, vi } from 'vitest'
import { FEATURES } from '@superegotools/protocol'
import { fakeMachine, mountUi, testThread, type TestWindow } from '../../sdk/src/testing.ts'

const $ = (selector: string) => document.querySelector<HTMLElement>(selector)
const row = () => $('.panes')!
const paneWidth = (id = 'p1') => parseFloat($(`.panes > [data-column="${id}"]`)?.style.width ?? '')

let ui: TestWindow | undefined
afterEach(async () => {
  await ui?.unmount()
  ui = undefined
  vi.restoreAllMocks()
  localStorage.clear()
})

/** Every `.panes` row scrolls `content` px of content in `width`, scrollLeft clamped as a browser would. */
function scrollableRows(width: number, content: number) {
  const lefts = new WeakMap<HTMLElement, number>()
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(function (this: HTMLElement) { return this.matches('.panes') ? width : 0 })
  vi.spyOn(HTMLElement.prototype, 'scrollWidth', 'get').mockImplementation(function (this: HTMLElement) { return this.matches('.panes') ? content : 0 })
  vi.spyOn(Element.prototype, 'scrollLeft', 'get').mockImplementation(function (this: Element) { return lefts.get(this as HTMLElement) ?? 0 })
  vi.spyOn(Element.prototype, 'scrollLeft', 'set').mockImplementation(function (this: Element, to: number) {
    lefts.set(this as HTMLElement, Math.max(0, Math.min(to, content - width)))
  })
}

const scrollRowTo = async (left: number) => {
  row().scrollLeft = left
  row().dispatchEvent(new Event('scroll'))
  await ui!.settle()
}

/** Only Scroll scrolls the row (Stack never passes the window's edge). */
async function scrollLayout() {
  await ui!.dispatch('app.settings.set', { key: 'app.panes.layout', value: 'scroll' }, { machine: 'app' })
  await ui!.until(() => Boolean($('.panes--keep')) && paneWidth('p1') > 0, 'Scroll with the thread kept in view')
}

const threads = () => [
  testThread({ id: 'paned', title: 'paned', panes: [{ id: 'p1', kind: 'nothing-drawn' }, { id: 'p2', kind: 'nothing-drawn' }] }),
  testThread({ id: 'other', title: 'other', panes: [{ id: 'p3', kind: 'nothing-drawn' }] }),
]

it("comes back scrolled as it was left, once another thread's been shown", async () => {
  vi.spyOn(window, 'innerWidth', 'get').mockReturnValue(1600)
  scrollableRows(1200, 3000)
  const machine = fakeMachine({ threads: threads(), features: [...FEATURES] })
  ui = await mountUi({ window: true, machines: [machine], select: { thread: 'paned' } })
  await scrollLayout()
  await ui.until(() => paneWidth('p2') > 0, 'the row')
  await scrollRowTo(500)

  await ui.select({ thread: 'other' })
  await ui.until(() => paneWidth('p3') > 0, 'the other thread')
  await scrollRowTo(0)
  await ui.select({ thread: 'paned' })
  await ui.until(() => paneWidth('p2') > 0, 'the thread again')
  expect(row().scrollLeft).toBe(500)
})

it('gives the focus to the card a swipe settles on, on a phone, not where it stalls between two', async () => {
  // Three cards in a 400 row, 1100 long (pane-layout.ts's phoneWidths): the middle one, p1's, rests at 350.
  scrollableRows(400, 1100)
  const machine = fakeMachine({ threads: threads(), features: [...FEATURES], methods: { 'pane.focus': () => null } })
  ui = await mountUi({ window: true, narrow: true, machines: [machine], select: { thread: 'paned' } })
  await ui.until(() => Boolean($('.strip--narrow .strip__thumb')), 'the tabs')
  const focused = () => machine.calls.filter((c) => c.params?.id === 'pane.focus').map((c) => c.params!.params)

  // Between the thread's card and p1's, still a while (past the 120ms a swipe is given to settle): nothing.
  await scrollRowTo(200)
  await new Promise((resolve) => setTimeout(resolve, 300))
  expect(focused()).toEqual([])

  await scrollRowTo(350)
  await ui.until(() => focused().length > 0, 'the swipe settled')
  // The window's own (quiet): kept as where the user last was, not followed by another window showing the thread.
  expect(focused()).toEqual([{ thread: 'paned', pane: 'p1', quiet: true }])
})

it('scrolls the row on while a handle is held at its edge, the column growing with it', async () => {
  vi.spyOn(window, 'innerWidth', 'get').mockReturnValue(2000)
  scrollableRows(1200, 4000)
  const machine = fakeMachine({ threads: threads(), features: [...FEATURES], methods: { 'pane.resize': () => null } })
  ui = await mountUi({ window: true, machines: [machine], select: { thread: 'paned' } })
  await scrollLayout()
  vi.spyOn(row(), 'getBoundingClientRect').mockReturnValue({ left: 0, right: 1200, top: 0, bottom: 800, width: 1200, height: 800, x: 0, y: 0, toJSON: () => ({}) } as DOMRect)

  const start = paneWidth('p1')
  const gap = document.querySelectorAll<HTMLElement>('.panes > .panes__gap')[1]!
  gap.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, clientX: 1100 }))
  // At the row's right edge, held there: it scrolls on a frame at a time, the column as wide as the pointer's way
  // along the row (the scroll counted in), until it goes no further (the row's whole width): then it waits.
  window.dispatchEvent(new PointerEvent('pointermove', { clientX: 1195 }))
  await ui.until(() => row().scrollLeft > 0 && paneWidth('p1') > start + 95, 'the row scrolling on, the column growing')
  await ui.until(() => paneWidth('p1') === 1192, 'the column as wide as the row')
  const held = row().scrollLeft
  await new Promise((resolve) => setTimeout(resolve, 100))
  expect(row().scrollLeft).toBe(held)

  window.dispatchEvent(new PointerEvent('pointerup', { clientX: 1195 }))
  await ui.settle()
  expect(machine.calls.some((c) => c.params?.id === 'pane.resize')).toBe(true)
})
