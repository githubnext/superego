// @vitest-environment happy-dom
// The window's own copy of the controls over a driven page: there for the keyboard while the agent has it and its ring told
// to the ones over the page.
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { BridgeWebView, WebViewEvent, WebViewRect } from '../src/shared/bridge.ts'
import { WebView } from '../src/renderer/web-view.tsx'

let placed: [WebViewRect | null, boolean][] = []
let tell: (event: WebViewEvent) => void
const drive = vi.fn()
const last = () => placed.at(-1)!
beforeEach(() => {
  placed = []
  drive.mockClear()
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue({ x: 10, y: 10, left: 10, top: 10, right: 410, bottom: 310, width: 400, height: 300, toJSON: () => ({}) } as DOMRect)
  Element.prototype.checkVisibility = () => true
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  Object.assign(window, { superego: { webView: () => ({ place: (rect, shown) => { placed.push([rect, shown]) }, drive, focus() {}, close() {}, load() {}, snapshot: async () => null, onEvent: (l) => { tell = l } }) as Partial<BridgeWebView> } })
})
afterEach(() => { vi.restoreAllMocks(); document.body.innerHTML = '' })

it('follows who has the page, and says a press and its ring', async () => {
  const onStop = vi.fn()
  const root = createRoot(document.body.appendChild(document.createElement('div')))
  const draw = (on: boolean) => act(() => root.render(createElement(WebView, { src: 'http://a/', partition: 'browser', title: 'a', sandbox: '', ...(on ? { drivingControls: { onStop } } : {}) })))
  const button = (control: string) => document.querySelector<HTMLElement>(`.web-view [data-control=${control}]`)
  await draw(true)
  expect(button('take')).toBeNull()
  await act(() => tell({ type: 'driving', driving: { by: 'agent' } }))
  await vi.waitFor(() => expect(last()).toEqual([expect.objectContaining({ controls: expect.objectContaining({ narrow: expect.any(Boolean), tight: false }) }), true]))
  vi.spyOn(Element.prototype, 'matches').mockImplementation(function (this: Element, s: string) { return s === ':focus-visible' || Boolean(this.parentElement && [...this.parentElement.querySelectorAll(s)].includes(this)) })
  await act(() => button('take')!.focus())
  await vi.waitFor(() => expect(last()[0]!.controls!.focus).toBe('take'))
  await act(() => { button('stop')!.click(); button('take')!.click(); tell({ type: 'stopAgent' }) })
  expect(onStop).toHaveBeenCalledTimes(2)
  expect(drive.mock.calls).toEqual([['take']])
  // The pane says it another way for now (a question waits), then the user has it.
  await draw(false)
  expect(button('take')).toBeNull()
  await vi.waitFor(() => expect(last()[0]!.controls).toBeUndefined())
  await act(() => tell({ type: 'driving', driving: { by: 'user' } }))
  await act(() => root.unmount())
})
