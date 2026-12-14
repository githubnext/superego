// @vitest-environment happy-dom
// Settings' controls change optimistically: a switch or a choice shows its new value as it's pressed, before the change
// comes back; back as it was, with why, if the change fails; and a value changed elsewhere since wins once the change
// has landed. A stepped slider changes its setting once, where it's let go.
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import type { Json, SettingInfo } from '@superegotools/protocol'
import { Setting } from '../src/renderer/settings/controls.tsx'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | undefined
let container: HTMLElement
afterEach(async () => { await act(async () => root?.unmount()); root = undefined; container?.remove(); vi.restoreAllMocks() })

/** A change under way, settled by the test. */
function deferred() {
  let resolve!: () => void, reject!: (error: Error) => void
  const promise = new Promise<void>((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}

async function draw(setting: SettingInfo, value: Json, apply: (value: Json) => Promise<unknown>, mixed?: boolean) {
  // A fresh one for each test, in the document (where focus and ids are found).
  if (!root) root = createRoot(container = document.body.appendChild(document.createElement('div')))
  await act(async () => root!.render(h(Setting, { setting, value, apply, mixed })))
}

const SWITCH: SettingInfo = { key: 'x.on', title: 'On', type: 'boolean', default: false }
const toggle = () => container.querySelector<HTMLButtonElement>('[role="switch"]')!
const error = () => container.querySelector('.setting__error')?.textContent

it('shows a switch changed at once, until the change comes back', async () => {
  const change = deferred()
  const apply = vi.fn(() => change.promise)
  await draw(SWITCH, false, apply)
  await act(async () => toggle().click())
  expect(apply).toHaveBeenCalledWith(true)
  expect(toggle().getAttribute('aria-checked')).toBe('true')
  await act(async () => change.resolve())
  // Applied, the snapshot not here yet: still as changed.
  expect(toggle().getAttribute('aria-checked')).toBe('true')
  await draw(SWITCH, true, apply)
  expect(toggle().getAttribute('aria-checked')).toBe('true')
  // Changed elsewhere afterwards: that shows.
  await draw(SWITCH, false, apply)
  expect(toggle().getAttribute('aria-checked')).toBe('false')
})

it('goes back as it was, saying why, when the change fails', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  const change = deferred()
  await draw(SWITCH, false, () => change.promise)
  await act(async () => toggle().click())
  expect(toggle().getAttribute('aria-checked')).toBe('true')
  await act(async () => change.reject(new Error('Settings are closed')))
  expect(toggle().getAttribute('aria-checked')).toBe('false')
  expect(error()).toBe('Settings are closed')
})

it('shows a choice picked at once', async () => {
  const change = deferred()
  const setting: SettingInfo = { key: 'x.pick', title: 'Pick', type: 'choice', default: 'a', options: [{ value: 'a', label: 'A' }, { value: 'b', label: 'B' }] }
  await draw(setting, 'a', () => change.promise)
  const select = container.querySelector('select')!
  await act(async () => {
    select.value = 'b'
    select.dispatchEvent(new Event('change', { bubbles: true }))
  })
  expect(container.querySelector('select')!.value).toBe('b')
})

it('changes a stepped slider once, where it’s let go', async () => {
  const apply = vi.fn(async () => {})
  const setting: SettingInfo = { key: 'x.size', title: 'Size', type: 'choice', slider: true, default: 'm',
    options: [{ value: 's', label: 'S' }, { value: 'm', label: 'M' }, { value: 'l', label: 'L' }] }
  await draw(setting, 'm', apply)
  const thumb = container.querySelector<HTMLInputElement>('input[type="range"]')!
  await act(async () => { thumb.focus(); thumb.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })) })
  expect(apply.mock.calls).toEqual([['l']])
  expect(container.querySelector('.step-slider__stops .is-current')?.textContent).toBe('L')
})

const MODE: SettingInfo = { key: 'x.mode', title: 'Mode', type: 'choice', default: 'a', options: [
  { value: 'a', label: 'Alpha', description: 'The first.' }, { value: 'b', label: 'Beta', description: 'The second.' }, { value: 'c', label: 'Gamma' },
] }
const radios = () => [...container.querySelectorAll<HTMLButtonElement>('[role="radio"]')]
const checked = () => radios().filter((r) => r.getAttribute('aria-checked') === 'true').map((r) => r.textContent)

it('spells out a choice whose options are described, as radios with what each does', async () => {
  await draw(MODE, 'b', async () => {})
  expect(container.querySelector('select')).toBeNull()
  expect(container.querySelector('[role="radiogroup"]')?.getAttribute('aria-label')).toBe('Mode')
  expect(container.querySelector('.setting--choices')).not.toBeNull()
  expect(radios().map((r) => r.textContent)).toEqual(['AlphaThe first.', 'BetaThe second.', 'Gamma'])
  expect(checked()).toEqual(['BetaThe second.'])
  // Named by its label, described by its description; only the checked one in the Tab order.
  const beta = radios()[1]!
  expect(document.getElementById(beta.getAttribute('aria-labelledby')!)?.textContent).toBe('Beta')
  expect(document.getElementById(beta.getAttribute('aria-describedby')!)?.textContent).toBe('The second.')
  expect(radios().map((r) => r.tabIndex)).toEqual([-1, 0, -1])
  expect(radios()[2]!.hasAttribute('aria-describedby')).toBe(false)
})

it('keeps a menu for a choice with nothing to say of its options, or one that can be none', async () => {
  await draw({ ...MODE, options: MODE.options.map(({ value, label }) => ({ value, label })) }, 'a', async () => {})
  expect(container.querySelector('select')).not.toBeNull()
  await draw({ ...MODE, nullable: true }, 'a', async () => {})
  expect(container.querySelector('select')).not.toBeNull()
  expect(container.querySelector('[role="radiogroup"]')).toBeNull()
})

it('shows a radio picked at once, and goes back as it was, saying why, if the change fails', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  const change = deferred()
  const apply = vi.fn(() => change.promise)
  await draw(MODE, 'a', apply)
  await act(async () => radios()[2]!.click())
  expect(apply).toHaveBeenCalledWith('c')
  expect(checked()).toEqual(['Gamma'])
  await act(async () => change.reject(new Error('Settings are closed')))
  expect(checked()).toEqual(['AlphaThe first.'])
  expect(error()).toBe('Settings are closed')
})

it('keeps a radio picked once its change comes back', async () => {
  const change = deferred()
  const apply = vi.fn(() => change.promise)
  await draw(MODE, 'a', apply)
  await act(async () => radios()[1]!.click())
  await act(async () => change.resolve())
  await draw(MODE, 'b', apply)
  expect(checked()).toEqual(['BetaThe second.'])
  // Picking the one already picked changes nothing.
  await act(async () => radios()[1]!.click())
  expect(apply).toHaveBeenCalledTimes(1)
})

it('moves the choice with the arrow keys, round the ends, and the focus with it', async () => {
  const apply = vi.fn(async () => {})
  await draw(MODE, 'a', apply)
  const key = async (key: string) => act(async () => { (document.activeElement as HTMLElement).dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true })) })
  radios()[0]!.focus()
  await key('ArrowDown')
  expect(document.activeElement).toBe(radios()[1])
  expect(checked()).toEqual(['BetaThe second.'])
  await key('ArrowUp')
  await key('ArrowUp')
  expect(document.activeElement).toBe(radios()[2])
  await key('Home')
  expect(apply.mock.calls).toEqual([['b'], ['a'], ['c'], ['a']])
  expect(document.activeElement).toBe(radios()[0])
})

it('checks none when the machines differ, saying so, the first in the Tab order', async () => {
  await draw(MODE, 'a', async () => {}, true)
  expect(checked()).toEqual([])
  expect(radios().map((r) => r.tabIndex)).toEqual([0, -1, -1])
  expect(container.querySelector('.setting__label')?.textContent).toContain('Mixed: the machines differ.')
  await act(async () => radios()[1]!.click())
  expect(checked()).toEqual(['BetaThe second.'])
  // Even a resolved write isn't confirmation from the machines' watches.
  expect(container.querySelector('.setting')?.hasAttribute('data-pending')).toBe(true)
  await draw(MODE, 'b', async () => {})
  expect(container.querySelector('.setting')?.hasAttribute('data-pending')).toBe(false)
})

it('draws the options of a layout setting, as cards', async () => {
  await draw({ key: 'app.panes.layout', title: 'Panes', type: 'choice', default: 'scroll', options: [{ value: 'scroll', label: 'Scroll' }, { value: 'stack', label: 'Stack' }] }, 'stack', async () => {})
  expect(container.querySelector('.choices--previews')).not.toBeNull()
  expect(radios().map((r) => Boolean(r.querySelector('svg.choice-preview')))).toEqual([true, true])
  expect(checked()).toEqual(['Stack'])
})

it('turns nothing when disabled', async () => {
  const apply = vi.fn(async () => {})
  await draw({ ...MODE, disabled: 'Not here.' }, 'a', apply)
  expect(radios().every((r) => r.disabled)).toBe(true)
  await act(async () => radios()[1]!.click())
  expect(apply).not.toHaveBeenCalled()
})
