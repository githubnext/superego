// @vitest-environment happy-dom
// A pane minimized in this window: out of the row, still its thread's, the others as they were; back as the user goes to
// it, here or by bringing it forward from elsewhere, never as the thread merely changes. Its web page is kept past the cap.
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ThreadInfo } from '@superegotools/protocol'
import { fakeMachine, mountUi, testThread, type TestWindow } from '../../sdk/src/testing.ts'
import type { BridgeWebView, WebViewEvent } from '../src/shared/bridge.ts'
import { holdWebView, closeWebViews, KEPT_WEB_VIEWS, pruneWebViews } from '../src/renderer/kept-web-views.ts'
import { isMinimized, resetMinimized } from '../src/renderer/minimized-panes.ts'
import { expandPane, minimizePane } from '../src/renderer/pane-focus.ts'

let ui: TestWindow | undefined
afterEach(async () => {
  await ui?.unmount()
  ui = undefined
  resetMinimized()
  vi.restoreAllMocks()
  localStorage.clear()
})
const columns = () => [...document.querySelectorAll<HTMLElement>('.panes > [data-column]')].map((el) => el.dataset.column)

async function open(tight = false) {
  let thread: ThreadInfo = testThread({ id: 't', title: 't', panes: ['a', 'b', 'c'].map((id) => ({ id, kind: 'nothing-drawn' })) })
  const machine = fakeMachine({ threads: [thread], methods: { 'pane.focus': () => null, 'thread.watch': () => new Promise(() => {}) } })
  vi.spyOn(window, 'innerWidth', 'get').mockReturnValue(tight ? 500 : 2000)
  ui = await mountUi({ window: true, machines: [machine], select: { thread: 't' }, ...(tight ? { narrow: true } : {}) })
  await ui.until(() => columns().length === 4, 'the row')
  const change = (by: Partial<ThreadInfo>) => { thread = { ...thread, ...by }; machine.setThreads([thread]) }
  return { ui, change, at: (pane: string) => ({ machine: machine.id, thread: 't', pane }) }
}

describe('a pane minimized', () => {
  it('leaves the row to the others, and is back where it was as the user goes to it', async () => {
    const { ui, at } = await open()
    await ui.dispatch('pane.focus', { thread: 't', pane: 'b' })
    minimizePane(at('b'))
    await ui.until(() => columns().join() === 'thread,a,c', 'out of the row')
    // ⌃Tab passes it by.
    await ui.dispatch('pane.next', {})
    await ui.dispatch('pane.next', {})
    expect(isMinimized(at('b'))).toBe(true)
    await ui.dispatch('pane.focus', { thread: 't', pane: 'b' })
    await ui.until(() => columns().includes('b'), 'back in the row')
    minimizePane(at('b'))
    await ui.until(() => !columns().includes('b'), 'out again')
    expandPane(at('b'))
    await ui.until(() => document.querySelector('[data-column="b"]')?.contains(document.activeElement) ?? false, 'back, with the keyboard')
  })

  it('stays so as the thread changes, until it is brought forward on purpose; closed, it is forgotten', async () => {
    const { ui, change, at } = await open()
    minimizePane(at('b'))
    minimizePane(at('c'))
    await ui.until(() => columns().join() === 'thread,a', 'two out of the row')
    // The agent at work in it, and another window's own focus there.
    change({ activeAt: Date.now(), pane: 'b' })
    await ui.until(() => columns().join() === 'thread,a', 'still out')
    change({ paneAsked: 1 })
    await ui.until(() => columns().includes('b') && !columns().includes('c'), 'the one asked for')
    change({ panes: [{ id: 'a', kind: 'nothing-drawn' }] })
    await ui.until(() => !isMinimized(at('c')), 'forgotten')
  })

  it('stays so as another window goes to it after a command brought another pane forward, until one brings it', async () => {
    const { ui, change, at } = await open()
    minimizePane(at('b'))
    await ui.until(() => columns().join() === 'thread,a,c', 'out of the row')
    change({ pane: 'a', paneAsked: 1 })
    await ui.settle()
    change({ pane: 'b' })
    await ui.settle()
    expect(isMinimized(at('b'))).toBe(true)
    change({ paneAsked: 2 })
    await ui.until(() => columns().includes('b'), 'back in the row')
  })

  it('works in a narrow window', async () => {
    const { ui, at } = await open(true)
    minimizePane(at('b'))
    await ui.until(() => columns().join() === 'thread,a,c', 'out of the row')
    expandPane(at('b'))
    await ui.until(() => columns().includes('b'), 'back')
  })
})

it('keeps the web page of a pane minimized, past the most a window keeps, until its pane closes', () => {
  const closed: string[] = []
  const listeners = new Map<string, (event: WebViewEvent) => void>()
  const bridge = { webView: ({ url }: { url: string }) => ({ place() {}, focus() {}, load() {}, close: () => closed.push(url), onEvent: (l: (event: WebViewEvent) => void) => listeners.set(url, l) }) as unknown as BridgeWebView }
  vi.stubGlobal('superego', bridge)
  Object.assign(window, { superego: bridge })
  const pane = (id: string) => ({ machine: 'm', thread: 't', pane: id })
  const hold = (id: string) => holdWebView(pane(id), { src: id, partition: 'browser' }, () => {})
  const held = hold('kept')
  minimizePane(pane('kept'))
  held.release()
  for (let i = 0; i <= KEPT_WEB_VIEWS; i++) hold(`p${i}`).release()
  expect(closed).toEqual(['p0'])
  pruneWebViews(({ pane }) => pane !== 'kept')
  expect(closed).toEqual(['p0', 'kept'])
  closeWebViews()
  vi.unstubAllGlobals()
})
