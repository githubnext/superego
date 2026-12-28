// @vitest-environment happy-dom
// A page's link to a new window (`target="_blank"`), as the main process tells its pane: a Browser pane of its own on the
// same thread and machine, at its address there, and never the pane that shows that address already. A view whose pane
// doesn't say what to do with one leaves it to the user's browser.
import { afterEach, expect, it, vi } from 'vitest'
import { createElement } from 'react'
import { defineUiExtension, WebView, type WebViewEvent } from '@superegotools/app/ui'
import { fakeMachine, mountUi, testThread, type TestWindow } from '@superegotools/sdk/testing'
import browser from '../src/ui.tsx'
import { BROWSER } from '../src/shared.ts'

let ui: TestWindow | undefined
afterEach(async () => { await ui?.unmount(); vi.restoreAllMocks() })

/** A window with a thread on `machine`, its pages' views as the desktop has them; and the panes asked for. */
async function setup({ machine = 'local', remote = false, fail = false } = {}) {
  globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as never
  const opened: unknown[] = []
  const m = fakeMachine({
    id: machine, threads: [testThread({ id: 't1' })],
    methods: {
      'pane.open': (params) => { if (fail) throw new Error('No room'); opened.push(params); return { id: 'p9' } },
      'file.stat': () => ({ files: [null] }),
    },
  })
  const plain = defineUiExtension({ name: 'plain', setup(superego) {
    superego.pane('plain', { title: 'Plain', component: () => createElement(WebView, { src: 'https://example.com/', partition: 'browser', title: 'Plain', sandbox: '' }) })
  } })
  ui = await mountUi({ extensions: [browser, plain], machines: [m] })
  let listener: ((event: WebViewEvent) => void) | undefined
  const loads: string[] = []
  window.superego.forward = async (_machine, url) => remote ? url.replace('localhost:5173', 'localhost:49000') : url
  window.superego.artifactUrl = (at, thread, path) => `superego-artifact://${at}/${thread}/${path}`
  window.superego.webView = ({ url }) => {
    loads.push(url)
    return {
      place: () => {}, load: (to) => { loads.push(to) }, go: () => {}, claim: () => {}, reload: () => {}, stop: () => {}, focus: () => {}, reveal: () => {}, answer: () => {}, answerOpen: () => {}, answerDialog: () => {}, drive: () => {},
      snapshot: async () => null, run: async () => undefined, capture: async () => null, onEvent: (next) => { listener = next }, close: () => {},
    }
  }
  const show = async (kind: string, params: { url?: string; path?: string }) => {
    const pane = await ui!.render({ machine, thread: 't1', pane: { id: 'p1', kind, params } })
    await vi.waitFor(() => expect(listener).toBeDefined())
    return pane
  }
  return { show, opened, loads, openWindow: (url: string) => listener!({ type: 'openWindow', url }) }
}

it('opens in a pane of its own each time, at an address open already too, the page staying where it is', async () => {
  const { show, opened, loads, openWindow } = await setup()
  await show(BROWSER, { url: 'https://example.com/a' })
  openWindow('https://example.com/a')
  openWindow('https://example.com/a')
  await vi.waitFor(() => expect(opened).toHaveLength(2))
  // `pane.open` finds a pane by its params: each has its own.
  expect(opened[0]).toEqual({ thread: 't1', kind: BROWSER, title: 'example.com', params: { url: 'https://example.com/a', opened: expect.any(String) } })
  expect(opened[1]).not.toEqual(opened[0])
  expect(loads).toEqual(['https://example.com/a'])
})

it("opens at the machine's address, for a page forwarded here from another; elsewhere as it is", async () => {
  const { show, opened, openWindow } = await setup({ machine: 'workbox', remote: true })
  await show(BROWSER, { url: 'http://localhost:5173/' })
  for (const url of ['http://localhost:49000/docs?q=1#top', 'http://localhost:3000/', 'https://example.com/']) openWindow(url)
  await vi.waitFor(() => expect(opened).toHaveLength(3))
  expect(opened.map((o) => (o as { params: { url: string } }).params.url)).toEqual(['http://localhost:5173/docs?q=1#top', 'http://localhost:3000/', 'https://example.com/'])
})

it("opens an HTML file's web links in a pane too", async () => {
  const { show, opened, openWindow } = await setup()
  await show(BROWSER, { path: 'report.html' })
  openWindow('https://example.com/source')
  await vi.waitFor(() => expect(opened).toMatchObject([{ kind: BROWSER, params: { url: 'https://example.com/source' } }]))
})

it("says so when it can't", async () => {
  const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
  const { show, openWindow } = await setup({ fail: true })
  const pane = await show(BROWSER, { url: 'https://example.com/' })
  openWindow('https://example.com/next')
  await vi.waitFor(() => expect(pane.text()).toContain("Couldn't open https://example.com/next: No room"))
  expect(logged).toHaveBeenCalled()
})

it("leaves it to the user's browser for a view that doesn't say", async () => {
  const outside = vi.spyOn(window, 'open').mockReturnValue(null)
  const { show, opened, openWindow } = await setup()
  await show('plain', {})
  openWindow('https://example.com/next')
  expect(outside).toHaveBeenCalledWith('https://example.com/next', '_blank', 'noopener,noreferrer')
  expect(opened).toEqual([])
})
