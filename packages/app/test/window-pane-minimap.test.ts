// @vitest-environment happy-dom
// The strip's map, the row in small: a bar clicked brings its column into view and focuses it; dragged, the row scrubs
// along under it.
import { afterEach, expect, it, vi } from 'vitest'
import { createElement } from 'react'
import { FEATURES } from '@superegotools/protocol'
import { defineUiExtension } from '../src/renderer/extension-api.ts'
import { fakeMachine, mountUi, testThread, type TestWindow } from '../../sdk/src/testing.ts'

const $ = (selector: string) => document.querySelector<HTMLElement>(selector)

let ui: TestWindow | undefined
afterEach(async () => {
  await ui?.unmount()
  ui = undefined
  vi.restoreAllMocks()
  localStorage.clear()
})

const Nothing = () => createElement('div')

/** A window whose pane row has 1000 for its columns, showing a thread with two panes: more than fit, so it scrolls. */
async function shown() {
  vi.spyOn(window, 'innerWidth', 'get').mockReturnValue(1400)
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(function (this: HTMLElement) { return this.matches('.panes') ? 1000 : 0 })
  const machine = fakeMachine({
    threads: [testThread({ id: 'paned', title: 'paned', panes: [{ id: 'p1', kind: 'plain' }, { id: 'p2', kind: 'plain' }] })],
    features: [...FEATURES], methods: { 'pane.focus': () => null },
  })
  const extensions = [defineUiExtension({ name: 'kinds', setup: (superego) => { superego.pane('plain', { title: 'Plain', component: Nothing }) } })]
  ui = await mountUi({ window: true, machines: [machine], extensions, select: { thread: 'paned' } })
  await ui.dispatch('app.settings.set', { key: 'app.panes.layout', value: 'scroll' }, { machine: 'app' })
  await ui.until(() => Boolean($('.strip__map-lens')) && parseFloat($('.strip__map-lens')!.style.width) > 0, 'the map')
  return machine
}

const press = (type: string, clientX: number) => $('.strip__map')!.dispatchEvent(new PointerEvent(type, { bubbles: true, button: 0, pointerId: 1, clientX }))

it('shows each column as a bar, named, the thread kept in view pinned', async () => {
  await shown()
  const bars = [...document.querySelectorAll<HTMLElement>('.strip__map-bars > i')]
  expect(bars.map((bar) => bar.title)).toEqual(['Thread', 'Plain', 'Plain'])
  expect(bars[0]!.classList.contains('is-pinned')).toBe(true)
  expect($('.strip__map')!.getAttribute('aria-label')).toBe('Pane minimap')
  expect($('.strip__map')!.classList.contains('is-scrollable')).toBe(true)
})

it("brings a bar's column into view and focuses it, clicked", async () => {
  const machine = await shown()
  const last = $('.strip__map-bars > i[data-pane="p2"]')!
  const x = parseFloat(last.style.width) / 2 + [...last.parentElement!.children].slice(0, 2).reduce((sum, bar) => sum + parseFloat((bar as HTMLElement).style.width) + 2, 0)
  press('pointerdown', x)
  press('pointerup', x + 1)
  await ui!.until(() => machine.calls.some((c) => c.params?.id === 'pane.focus' && c.params.params.pane === 'p2'), 'p2 focused')
})

it('scrubs the row as the map is dragged, never past its ends', async () => {
  const machine = await shown()
  const row = $('.panes')!
  expect(row.scrollLeft).toBe(0)
  // Pressed on the lens and dragged right: the row follows.
  const lens = $('.strip__map-lens')!
  const x = parseFloat(lens.style.left) + 2
  press('pointerdown', x)
  press('pointermove', x + 2)
  expect(row.scrollLeft).toBe(0)
  press('pointermove', x + 10)
  const scrubbed = row.scrollLeft
  expect(scrubbed).toBeGreaterThan(0)
  expect(document.documentElement.classList.contains('is-scrubbing-map')).toBe(true)
  // Far past the end: no further than the row goes.
  press('pointermove', x + 500)
  const end = row.scrollLeft
  expect(end).toBeGreaterThan(scrubbed)
  press('pointermove', x + 900)
  expect(row.scrollLeft).toBe(end)
  press('pointermove', x - 500)
  expect(row.scrollLeft).toBe(0)
  press('pointerup', x - 500)
  expect(document.documentElement.classList.contains('is-scrubbing-map')).toBe(false)
  // A drag isn't a click: nothing's focused.
  expect(machine.calls.some((c) => c.params?.id === 'pane.focus')).toBe(false)
})
