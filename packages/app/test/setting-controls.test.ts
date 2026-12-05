// @vitest-environment happy-dom
// Settings' controls change optimistically: a switch or a choice shows its new value as it's pressed, before the change
// comes back; back as it was, with why, if the change fails; and a value changed elsewhere since wins once the change
// has landed. A stepped slider changes its setting once, where it's let go.
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import type { Json, SettingInfo } from '@superego/protocol'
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

async function draw(setting: SettingInfo, value: Json, apply: (value: Json) => Promise<unknown>) {
  container ??= document.body.appendChild(document.createElement('div'))
  root ??= createRoot(container)
  await act(async () => root!.render(h(Setting, { setting, value, apply })))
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
