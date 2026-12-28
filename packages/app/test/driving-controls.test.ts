// @vitest-environment happy-dom
// The window's own copy of the controls over a driven page: there for the keyboard while the agent has it and its ring told
// to the ones over the page.
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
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

const button = (control: string) => document.querySelector<HTMLElement>(`.web-view [data-control=${control}]`)
function mount(onStop = () => {}, onWaiting = (_waiting: boolean) => {}) {
  const root = createRoot(document.body.appendChild(document.createElement('div')))
  const draw = (on: boolean) => act(() => root.render(createElement(WebView, { src: 'http://a/', partition: 'browser', title: 'a', sandbox: '', onWaiting, ...(on ? { drivingControls: { onStop } } : {}) })))
  return { root, draw }
}
/** Every focus is the keyboard's (happy-dom has no `:focus-visible`). */
const focusVisibly = () => vi.spyOn(Element.prototype, 'matches').mockImplementation(function (this: Element, s: string) { return s === ':focus-visible' || Boolean(this.parentElement && [...this.parentElement.querySelectorAll(s)].includes(this)) })

it('follows who has the page, and says a press and its ring', async () => {
  const onStop = vi.fn()
  const { root, draw } = mount(onStop)
  await draw(true)
  expect(button('take')).toBeNull()
  await act(() => tell({ type: 'driving', driving: { by: 'agent' } }))
  await vi.waitFor(() => expect(last()).toEqual([expect.objectContaining({ controls: expect.objectContaining({ narrow: expect.any(Boolean), tight: false }) }), true]))
  focusVisibly()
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

type Change = (draw: (on: boolean) => unknown) => unknown
describe('the controls going with the keyboard in them', () => {
  const byAgent = () => act(() => tell({ type: 'driving', driving: { by: 'agent' } }))
  async function focused() {
    const waiting = vi.fn()
    const ui = mount(undefined, waiting)
    await ui.draw(true)
    await byAgent()
    focusVisibly()
    await act(() => button('stop')!.focus())
    await vi.waitFor(() => expect(last()[0]!.controls!.focus).toBe('stop'))
    return { ...ui, waiting }
  }

  it.each<[string, Change, Change]>([
    ['the agent is done', () => act(() => tell({ type: 'driving', driving: null })), byAgent],
    ['the pane says it another way', (draw) => draw(false), (draw) => draw(true)],
    ['another window has the page', () => act(() => tell({ type: 'elsewhere', elsewhere: true })), () => act(() => tell({ type: 'elsewhere', elsewhere: false }))],
  ])('leave it to the pane, and come back with no ring: %s', async (_why, go, back) => {
    const { root, draw, waiting } = await focused()
    // The pane takes the keyboard once React is done.
    await act(async () => { await go(draw) })
    expect(button('stop')).toBeNull()
    expect(document.activeElement).toBe(document.querySelector('.web-view'))
    expect(waiting).toHaveBeenLastCalledWith(true)
    placed = []
    await back(draw)
    await vi.waitFor(() => expect(last()?.[0]?.controls).toBeDefined())
    expect(last()[0]!.controls!.focus).toBeUndefined()
    await act(() => root.unmount())
  })

  it('take it from nothing else: focus moved on, or the pane gone too', async () => {
    const { root, draw } = await focused()
    const elsewhere = document.body.appendChild(document.createElement('button'))
    await act(() => elsewhere.focus())
    await draw(false)
    expect(document.activeElement).toBe(elsewhere)
    await draw(true)
    await act(() => button('stop')!.focus())
    const focus = vi.spyOn(HTMLElement.prototype, 'focus')
    await act(() => root.unmount())
    expect(focus).not.toHaveBeenCalled()
    expect(document.activeElement).toBe(document.body)
  })
})
