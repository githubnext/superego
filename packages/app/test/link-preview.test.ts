// @vitest-environment happy-dom
import { act, createElement as h, Fragment } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { LinkHandler } from '../src/renderer/extension-api.ts'
import { Claimed } from '../src/renderer/links.tsx'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
let root: ReturnType<typeof createRoot>
beforeEach(() => {
  vi.useFakeTimers()
  root = createRoot(document.body.appendChild(document.createElement('div')))
})
afterEach(() => {
  act(() => root.unmount())
  document.body.replaceChildren()
  vi.useRealTimers()
  vi.restoreAllMocks()
})
const draw = (handler: LinkHandler, href = 'note:one') => act(() => root.render(h(Claimed, {
  handler, href, kind: 'link', text: 'note', children: 'note', title: 'original',
})))
const settle = () => act(async () => { await vi.advanceTimersByTimeAsync(500) })
const tooltip = () => document.querySelector('[role=tooltip]')

it('previews the plain link only on settled focus and ignores a late result for a former destination', async () => {
  let finish!: (value: string) => void
  const old = new Promise<string>((resolve) => { finish = resolve })
  const open = vi.fn()
  const preview = vi.fn((href: string) => href === 'note:one' ? old : 'second')
  const handler = { match: 'note:', open, preview }
  draw(handler)
  const link = document.querySelector('a')!
  expect(link.title).toBe('')
  act(() => { link.focus(); link.blur() })
  await settle()
  expect(preview).not.toHaveBeenCalled()
  act(() => link.focus())
  expect(preview).not.toHaveBeenCalled()
  await settle()
  expect(preview).toHaveBeenCalledTimes(1)
  expect(tooltip()?.textContent).toBe('Loading…')
  expect(link.getAttribute('aria-describedby')).toBe(tooltip()?.id)
  draw(handler, 'note:two')
  await act(async () => { finish('first') })
  expect(tooltip()?.textContent).toBe('second')
  await act(async () => { link.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, metaKey: true })) })
  expect(open).toHaveBeenCalledWith('note:two', { kind: 'link', beside: true })
})

it('anchors only the custom link and leaves it usable after a preview fails', async () => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => {})
  const preview = vi.fn(async () => { throw new Error('Unavailable') })
  const clicked = vi.fn()
  draw({ match: 'note:', open() {}, preview, render({ withPreview, href, children }) {
    const link = h('a', { href, title: 'another title', onClick: (event) => { event.preventDefault(); clicked() } }, children)
    return h(Fragment, null, withPreview!(link), h('button', null, 'Other'))
  } })
  const link = document.querySelector('a')!
  expect(link.title).toBe('')
  act(() => document.querySelector('button')!.focus())
  await settle()
  expect(preview).not.toHaveBeenCalled()
  act(() => link.focus())
  await settle()
  expect(tooltip()?.textContent).toBe('Unavailable')
  expect(log).toHaveBeenCalledWith('Link preview:', expect.any(Error))
  act(() => link.click())
  expect(clicked).toHaveBeenCalledOnce()
})

it('keeps the original title and markup without a preview', () => {
  draw({ match: 'note:', open() {} })
  expect(document.body.firstElementChild?.innerHTML).toBe('<a href="note:one" title="original">note</a>')
})
