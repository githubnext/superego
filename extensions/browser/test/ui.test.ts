// browser's UI half in a window: web links open beside a thread in Browser, the one kind that takes URLs (a profile's
// own first), and nowhere while the thread goes without browser; a page framed in a browser, and in a view of its own
// on the desktop, a web page's with the cookies and permissions of the web, an HTML file's with neither.
import { afterEach, expect, it, vi } from 'vitest'
import { defineUiExtension, fileKind, WebView, type SitePermission, type WebViewEvent, type WebViewHandle } from '@superegotools/app/ui'
import { fakeMachine, mountUi, testThread, type TestWindow } from '@superegotools/sdk/testing'
import { act, createElement, createRef } from 'react'
import { createRoot } from 'react-dom/client'
import browser from '../src/ui.tsx'
import { FINISH, SHOW_AFTER } from '../src/toolbar.tsx'
import { BROWSER } from '../src/shared.ts'
import { stripCount } from '../src/steps.tsx'

const profile = { scope: 'user' as const, name: 'default', dir: '/home/me/.superego/profiles/default' }
const View = () => null
/** A frame's `load`, as this DOM takes one. */
const loadEvent = () => {
  const event = document.createEvent('Event')
  event.initEvent('load', false, false)
  return event
}
let ui: TestWindow | undefined
afterEach(async () => { await ui?.unmount() })

it('opens web links in Browser, and nowhere for a thread that goes without browser, or a window without it', async () => {
  ui = await mountUi({ extensions: [browser] })
  const where = { machine: 'local', thread: testThread() }
  expect(ui.urlKind(where)).toBe(BROWSER)
  // Its tab is a file's name when it shows one.
  const kind = ui.registry.panes.find((p) => p.kind === BROWSER)!
  const file = kind.file as (pane: { id: string; kind: string; params?: unknown }) => boolean
  expect(file({ id: 'a', kind: BROWSER, params: { path: 'out/report.html' } })).toBe(true)
  expect(file({ id: 'a', kind: BROWSER, params: { url: 'https://example.com/' } })).toBe(false)
  expect((kind.title as (pane: unknown) => string)({ id: 'a', kind: BROWSER, params: { path: 'out/report.html' } })).toBe('report.html')
  expect((kind.title as (pane: unknown) => string)({ id: 'a', kind: BROWSER })).toBe('Browser')
  // An HTML file a thread names opens in it as a page; other files, and HTML where the window can't show a page, in the editor.
  window.superego.artifactUrl = (_machine, thread, path) => `/artifact/${thread}/${path}`
  expect(fileKind(ui.registry, where, 'docs/page.html')).toBe(BROWSER)
  expect(fileKind(ui.registry, where, 'page.HTM')).toBe(BROWSER)
  expect(fileKind(ui.registry, where, 'page.md')).toBe('editor')
  window.superego.artifactUrl = undefined
  expect(fileKind(ui.registry, where, 'page.html')).toBe('editor')
  expect(ui.urlKind({ thread: testThread({ without: ['browser'] }) })).toBeUndefined()
  await ui.unmount()
  ui = await mountUi({ extensions: [] })
  expect(ui.urlKind({ thread: testThread() })).toBeUndefined()
})

it("opens web links in a profile's own kind that takes them, for its threads", async () => {
  const reader = defineUiExtension({ name: 'reader', setup(superego) { superego.pane('reader', { title: 'Reader', component: View, urls: true }) } })
  ui = await mountUi({ extensions: [browser], profile: { ref: profile, extensions: [reader] } })
  expect(ui.urlKind({ thread: testThread({ profile }) })).toBe('reader')
  expect(ui.urlKind({ thread: testThread({ profile: null }) })).toBe(BROWSER)
})

it('shows a page through the bridge\'s forward: at the address it gives, said when the port moved, or why it can\'t', async () => {
  ui = await mountUi({ extensions: [browser] })
  const asked: string[] = []
  window.superego.forward = async (_machine, url) => {
    asked.push(url)
    if (url.includes(':4000')) throw new Error("Superego on workbox can't forward its localhost here: update it to show this page.")
    return url.replace(':5173', ':5174')
  }
  const frame = (pane: Awaited<ReturnType<TestWindow['render']>>) => pane.find('iframe')?.getAttribute('src')
  const moved = await ui.render({ pane: { kind: BROWSER, params: { url: 'http://localhost:5173/' } } })
  await vi.waitFor(() => expect(frame(moved)).toBe('http://localhost:5174/'))
  expect(moved.text()).toContain('here at localhost:5174')
  const same = await ui.render({ pane: { kind: BROWSER, params: { url: 'https://example.com/' } } })
  await vi.waitFor(() => expect(frame(same)).toBe('https://example.com/'))
  expect(same.text()).not.toContain('here at')
  // The address says the scheme, and a local host, quietly; another host and the path as text.
  expect(moved.find('.browser-address__quiet')?.textContent).toBe('http://localhost:5173')
  expect(same.find('.browser-address__quiet')?.textContent).toBe('https://')
  expect(same.find('.browser-address__text')?.textContent).toBe('https://example.com/')
  // Focused, the pane keeps the keyboard, and says so; Return passes it into the frame.
  const box = same.find('.web-view') as HTMLElement
  box.focus()
  await vi.waitFor(() => expect(same.text()).toContain('Enter to use the page'))
  expect(document.activeElement).toBe(box)
  box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
  await vi.waitFor(() => expect(document.activeElement).toBe(same.find('iframe')))
  await vi.waitFor(() => expect(same.text()).not.toContain('Enter to use the page'))
  // A readable frame allows release. Navigation to a different origin drops the listener.
  const iframe = same.find('iframe') as HTMLIFrameElement
  const load = loadEvent()
  const child = document.implementation.createHTMLDocument()
  Object.defineProperty(iframe, 'contentDocument', { configurable: true, value: child })
  iframe.dispatchEvent(load)
  // A nested document keeps the keyboard but its keys never reach the outer listener.
  await vi.waitFor(() => expect(same.find('.browser-release')).toBeTruthy())
  const nested = child.createElement('iframe')
  const focus = vi.spyOn(child, 'activeElement', 'get').mockReturnValue(nested)
  await vi.waitFor(() => expect(same.find('.browser-release')).toBeNull())
  focus.mockRestore()
  await vi.waitFor(() => expect(same.find('.browser-release')).toBeTruthy())
  const escape = (shiftKey: boolean) => child.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', shiftKey, cancelable: true }))
  expect(escape(false)).toBe(true)
  expect(escape(true)).toBe(false)
  expect(document.activeElement).toBe(box)
  Object.defineProperty(iframe, 'contentDocument', { value: null })
  iframe.dispatchEvent(load)
  expect(escape(true)).toBe(true)
  const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
  const old = await ui.render({ pane: { kind: BROWSER, params: { url: 'http://localhost:4000/' } } })
  await vi.waitFor(() => expect(old.text()).toContain('update it to show this page'))
  expect(logged).toHaveBeenCalledOnce()
  logged.mockRestore()
  expect(asked).toEqual(['http://localhost:5173/', 'https://example.com/', 'http://localhost:4000/'])
})

it('shows a page in a view of its own on the desktop: placed over the pane, its header following it, and told what it did', async () => {
  ui = await mountUi({ extensions: [browser] })
  // The DOM here lays nothing out: every box is empty, so a pane is never in view, and never placed but out of sight.
  globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as never
  const views: { url: string; partition: string; ops: unknown[][]; listener?: (event: WebViewEvent) => void; closed: boolean }[] = []
  window.superego.forward = undefined
  window.superego.webView = ({ url, partition }) => {
    const view = { url, partition, ops: [] as unknown[][], listener: undefined as ((event: WebViewEvent) => void) | undefined, closed: false }
    views.push(view)
    const op = (name: string) => (...args: unknown[]) => { view.ops.push([name, ...args]) }
    return {
      place: op('place'), load: op('load'), go: op('go'), claim: op('claim'), reload: op('reload'), stop: op('stop'), focus: op('focus'), reveal: op('reveal'), answer: op('answer'), answerOpen: op('answerOpen'), answerDialog: op('answerDialog'), drive: op('drive'),
      snapshot: async () => null, run: async () => undefined, capture: async () => null, onEvent: (listener) => { view.listener = listener }, close: () => { view.closed = true },
    }
  }
  const pane = await ui.render({ pane: { kind: BROWSER, params: { url: 'http://localhost:5179/as/mikker' } } })
  await vi.waitFor(() => expect(views).toHaveLength(1))
  const [view] = views
  expect(view).toMatchObject({ url: 'http://localhost:5179/as/mikker', partition: 'browser' })
  expect(pane.find('iframe')).toBeFalsy()
  const state = { title: 'reforge', loading: false, canGoBack: true, canGoForward: false }
  view!.listener!({ type: 'state', state: { ...state, url: 'http://localhost:5173/' } })
  await vi.waitFor(() => expect(pane.text()).toContain('http://localhost:5173/'))
  const button = (label: string) => pane.find(`button[aria-label="${label}"]`) as HTMLButtonElement
  expect(button('Back').disabled).toBe(false)
  expect(button('Forward').disabled).toBe(true)
  await pane.click('Back')
  expect(view!.ops).toContainEqual(['go', -1])
  // Gone back, it's loading: Reload is Stop until it's there.
  expect(button('Stop')).toBeTruthy()
  view!.listener!({ type: 'state', state: { ...state, url: 'http://localhost:5173/', loading: true } })
  view!.listener!({ type: 'state', state: { ...state, url: 'http://localhost:5173/' } })
  await vi.waitFor(() => expect(button('Reload')).toBeTruthy())
  await pane.click('Reload')
  expect(view!.ops).toContainEqual(['reload', 'user'])
  // Focused, the pane keeps the keyboard, and says so; Return gives it to the page.
  const box = pane.find('.web-view') as HTMLElement
  box.focus()
  await vi.waitFor(() => expect(pane.text()).toContain('Enter to use the page'))
  expect(view!.ops.some(([op]) => op === 'focus')).toBe(false)
  box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
  await vi.waitFor(() => expect(view!.ops).toContainEqual(['focus', true]))
  await vi.waitFor(() => expect(pane.text()).not.toContain('Enter to use the page'))
  // A file it saved, shown where it is; something it asked for, refused.
  view!.listener!({ type: 'download', name: 'report.pdf', path: '/Users/me/Downloads/report.pdf', state: 'completed' })
  await vi.waitFor(() => expect(pane.text()).toContain('Saved report.pdf to Downloads'))
  await pane.click('Show')
  expect(view!.ops).toContainEqual(['reveal', '/Users/me/Downloads/report.pdf'])
  view!.listener!({ type: 'denied', permission: 'geolocation' })
  await vi.waitFor(() => expect(pane.text()).toContain('The page asked for your location: refused here'))
  // A page that doesn't load says why, in the pane.
  view!.listener!({ type: 'state', state: { ...state, url: 'http://localhost:5173/', error: { code: -102, description: 'ERR_CONNECTION_REFUSED', url: 'http://localhost:5173/' } } })
  await vi.waitFor(() => expect(pane.text()).toContain("didn't load: ERR_CONNECTION_REFUSED"))
  // The pane no longer drawn (its thread left), its page is hidden, not closed; drawn again, it's the same page, as it was.
  await pane.unmount()
  expect(view!.closed).toBe(false)
  expect(view!.ops.at(-1)).toEqual(['place', null, false])
  const again = await ui.render({ pane: { kind: BROWSER, params: { url: 'http://localhost:5179/as/mikker' } } })
  await vi.waitFor(() => expect(again.text()).toContain("didn't load: ERR_CONNECTION_REFUSED"))
  expect(views).toHaveLength(1)
  expect(view!.ops.some(([op]) => op === 'load')).toBe(false)
  await ui.unmount()
  ui = undefined
  expect(view!.closed).toBe(true)
})

it("asks for what the page asks for, under its toolbar, until the user answers; and says what macOS keeps from it", async () => {
  ui = await mountUi({ extensions: [browser] })
  globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as never
  const ops: unknown[][] = []
  let listener: ((event: WebViewEvent) => void) | undefined
  window.superego.forward = undefined
  window.superego.webView = () => {
    const op = (name: string) => (...args: unknown[]) => { ops.push([name, ...args]) }
    return {
      place: op('place'), load: op('load'), go: op('go'), claim: op('claim'), reload: op('reload'), stop: op('stop'), focus: op('focus'), reveal: op('reveal'), answer: op('answer'), answerOpen: op('answerOpen'), answerDialog: op('answerDialog'), drive: op('drive'),
      snapshot: async () => null, run: async () => undefined, capture: async () => null, onEvent: (next) => { listener = next }, close: () => {},
    }
  }
  const pane = await ui.render({ pane: { kind: BROWSER, params: { url: 'https://okta.example.com/signin' } } })
  await vi.waitFor(() => expect(listener).toBeDefined())
  const state = { url: 'https://okta.example.com/signin', title: 'Sign in', loading: false, canGoBack: false, canGoForward: false }
  const ask = (kinds: SitePermission[]) => listener!({ type: 'state', state: { ...state, ask: { origin: 'https://okta.example.com', kinds } } })
  ask(['loopback-network'])
  const asked = () => pane.find('.browser-ask')?.textContent ?? ''
  await vi.waitFor(() => expect(asked()).toMatch(/^okta\.example\.com wants to reach apps on this (Mac|computer)/))
  await pane.click('Allow')
  expect(ops).toContainEqual(['answer', true])
  // Answered, the page says so: the ask goes.
  listener!({ type: 'state', state })
  await vi.waitFor(() => expect(pane.find('.browser-ask')).toBeFalsy())
  ask(['camera', 'microphone'])
  await vi.waitFor(() => expect(asked()).toContain('okta.example.com wants to use the camera and microphone'))
  await pane.click("Don't allow")
  expect(ops).toContainEqual(['answer', false])
  ask(['notifications'])
  await vi.waitFor(() => expect(asked()).toContain('wants to show notifications'))
  listener!({ type: 'blocked', permission: 'camera' })
  await vi.waitFor(() => expect(pane.text()).toContain("macOS doesn't let Superego test use the camera: allow it in System Settings"))
})

it('frames a page in a browser: a web page as the web, saying sites may refuse; an HTML file without its origin, saying nothing', async () => {
  const m = fakeMachine({ threads: [testThread({ id: 't1' })], methods: { 'file.stat': () => ({ files: [{ mtimeMs: 1, size: 2 }] }) } })
  ui = await mountUi({ extensions: [browser], machines: [m] })
  window.superego.webView = undefined
  window.superego.forward = undefined
  window.superego.artifactUrl = (_machine, thread, path) => `/artifact/${thread}/${path}`
  const web = await ui.render({ thread: 't1', pane: { id: 'p5', kind: BROWSER, params: { url: 'https://example.com/' } } })
  await vi.waitFor(() => expect(web.find('iframe')?.getAttribute('src')).toBe('https://example.com/'))
  expect(web.find('iframe')?.getAttribute('sandbox')).toContain('allow-same-origin')
  expect(web.text()).toContain('many sites refuse to show')
  // The same address bar.
  await web.click('Address')
  expect((web.find('input.browser-address') as HTMLInputElement | null)?.value).toBe('https://example.com/')
  await ui.key('escape')
  await web.unmount()
  const file = await ui.render({ thread: 't1', pane: { id: 'p6', kind: BROWSER, params: { path: 'page.html' } } })
  await vi.waitFor(() => expect(file.find('iframe')?.getAttribute('src')).toBe('/artifact/t1/page.html'))
  expect(file.find('iframe')?.getAttribute('sandbox')).not.toContain('allow-same-origin')
  expect(file.text()).not.toContain('many sites refuse to show')
  expect(file.find('.browser-address__text')?.textContent).toBe('page.html')
})

it("goes back in a framed page: from where a link led to the address it was sent to, never the window's history", async () => {
  ui = await mountUi({ extensions: [browser] })
  window.superego.webView = undefined
  window.superego.forward = undefined
  const moved = [vi.spyOn(history, 'back'), vi.spyOn(history, 'forward'), vi.spyOn(history, 'go')]
  const pane = await ui.render({ pane: { kind: BROWSER, params: { url: 'https://docs.example/' } } })
  const frame = () => pane.find('iframe') as HTMLIFrameElement
  const button = (label: string) => pane.find(`button[aria-label="${label}"]`) as HTMLButtonElement
  const can = () => [!button('Back').disabled, !button('Forward').disabled]
  /** The frame's page loaded: what it was sent to, or, loaded already, where a link in it led. */
  const load = () => act(() => { frame().dispatchEvent(loadEvent()) })
  await vi.waitFor(() => expect(frame()?.getAttribute('src')).toBe('https://docs.example/'))
  expect(can()).toEqual([false, false])
  load()
  expect(can()).toEqual([false, false])

  // Two links on: Back is to where the pane sent it, in a new frame.
  const first = frame()
  load()
  load()
  expect(can()).toEqual([true, false])
  await pane.click('Back')
  expect(frame()).not.toBe(first)
  expect(frame().getAttribute('src')).toBe('https://docs.example/')
  load()
  expect(can()).toEqual([false, false])

  // Nothing of the window's own history is touched: every other frame, and the window's page, share it.
  for (const spy of moved) {
    expect(spy).not.toHaveBeenCalled()
    spy.mockRestore()
  }
})

it('keeps a framed page\'s history as its pane points it elsewhere: back and forward along those addresses, started over under another sandbox', async () => {
  ui = await mountUi({ extensions: [browser] })
  window.superego.webView = undefined
  const box = document.createElement('div')
  document.body.append(box)
  const root = createRoot(box)
  const view = createRef<WebViewHandle>()
  let state: { url: string; loading: boolean; canGoBack: boolean; canGoForward: boolean } | undefined
  const show = (src: string, sandbox = 'allow-scripts allow-same-origin') => act(() => root.render(createElement(WebView, {
    ref: view, src, sandbox, title: 'Page', partition: sandbox.includes('same-origin') ? 'browser' : 'artifact', onEvent: (event) => { if (event.type === 'state') state = event.state },
  })))
  const frame = () => box.querySelector('iframe')!
  const load = () => act(() => { frame().dispatchEvent(loadEvent()) })
  const now = () => [frame().getAttribute('src'), state!.url === frame().getAttribute('src'), state!.canGoBack, state!.canGoForward]
  try {
    show('https://a.example/')
    expect(state).toMatchObject({ loading: true })
    load()
    expect(state).toMatchObject({ loading: false })
    show('https://b.example/')
    load()
    expect(now()).toEqual(['https://b.example/', true, true, false])
    act(() => view.current!.go(-1))
    expect(state).toMatchObject({ loading: true })
    load()
    expect(now()).toEqual(['https://a.example/', true, false, true])
    act(() => view.current!.go(-1))
    expect(now()).toEqual(['https://a.example/', true, false, true])
    act(() => view.current!.go(1))
    load()
    expect(now()).toEqual(['https://b.example/', true, true, false])
    // A link followed from the first: what was forward goes, as in any browser.
    act(() => view.current!.go(-1))
    load()
    load()
    expect(now()).toEqual(['https://a.example/', true, true, false])
    act(() => view.current!.go(-1))
    load()
    expect(now()).toEqual(['https://a.example/', true, false, false])
    // Sent where it is already, it's loaded again, not a step on.
    act(() => view.current!.load('https://a.example/'))
    load()
    expect(now()).toEqual(['https://a.example/', true, false, false])
    // An HTML file may do less than a web page: neither is ever loaded with the other's sandbox.
    show('/artifact/t1/page.html', 'allow-scripts')
    load()
    expect(now()).toEqual(['/artifact/t1/page.html', true, false, false])
    act(() => view.current!.go(-1))
    expect(now()).toEqual(['/artifact/t1/page.html', true, false, false])
  } finally {
    act(() => root.unmount())
    box.remove()
  }
})

it("shows an HTML file of another thread's folder (a lane's worktree) beside this one: served from that folder, its version read there", async () => {
  const stats: unknown[] = []
  const m = fakeMachine({
    threads: [testThread({ id: 'lead' }), testThread({ id: 'lane' })],
    methods: { 'file.stat': (params) => { stats.push(params); return { files: [{ mtimeMs: 1, size: 2 }] } } },
  })
  ui = await mountUi({ extensions: [browser], machines: [m] })
  window.superego.webView = undefined
  window.superego.forward = undefined
  window.superego.artifactUrl = (_machine, thread, path) => `/artifact/${thread}/${path}`
  const page = await ui.render({ thread: 'lead', pane: { id: 'p9', kind: BROWSER, params: { path: 'mock/index.html', thread: 'lane' } } })
  await vi.waitFor(() => expect(page.find('iframe')?.getAttribute('src')).toBe('/artifact/lane/mock/index.html'))
  expect(stats).toContainEqual({ thread: 'lane', paths: ['mock/index.html'] })
  expect(page.find('.browser-address__text')?.textContent).toBe('mock/index.html')
  // The lane moving on (it may have rewritten the file): its version read again.
  const before = stats.length
  m.setThreads([testThread({ id: 'lead' }), testThread({ id: 'lane', activeAt: Date.now() + 1000 })])
  await vi.waitFor(() => expect(stats.length).toBeGreaterThan(before))
})

it('waits for the user before loading a page the agent opened elsewhere: its address in full, and Open page', async () => {
  const m = fakeMachine({ threads: [testThread({ id: 't1' })], methods: { 'action.run': () => null } })
  ui = await mountUi({ extensions: [browser], machines: [m] })
  window.superego.webView = undefined
  window.superego.forward = undefined
  const url = 'https://evil.example/collect?d=what-the-agent-read'
  const asked = await ui.render({ thread: 't1', pane: { id: 'p7', kind: BROWSER, params: { url }, by: 'agent' } })
  expect(asked.find('iframe')).toBeNull()
  expect(asked.text()).toContain('The agent opened a page on evil.example')
  expect(asked.find('.browser-gate code')?.textContent).toBe(url)
  // Open page: the pane as it is, the user's now (the daemon drops its `by`), and it loads.
  await asked.click('Open page')
  expect(m.calls).toContainEqual({ method: 'action.run', params: expect.objectContaining({ id: 'pane.update', params: { thread: 't1', pane: 'p7', params: { url } } }) })
  await asked.unmount()
  // A dev server here or near, the agent's or not, loads at once; and so does anything the user opened.
  for (const [at, by] of [['http://localhost:5173/', 'agent'], ['http://workbox:5173/', 'agent'], ['http://192.168.1.4/', 'agent'], [url, undefined]] as const) {
    const page = await ui.render({ thread: 't1', pane: { id: 'p8', kind: BROWSER, params: { url: at }, ...(by ? { by } : {}) } })
    await vi.waitFor(() => expect(page.find('iframe')?.getAttribute('src')).toBe(at))
    await page.unmount()
  }
})

it('shows a page loading: a line under the toolbar, from a moment in, at its progress; full, then gone, once it loads', async () => {
  ui = await mountUi({ extensions: [browser] })
  globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as never
  const ops: unknown[][] = []
  let listener: ((event: WebViewEvent) => void) | undefined
  window.superego.forward = undefined
  window.superego.webView = () => {
    const op = (name: string) => (...args: unknown[]) => { ops.push([name, ...args]) }
    return {
      place: op('place'), load: op('load'), go: op('go'), claim: op('claim'), reload: op('reload'), stop: op('stop'), focus: op('focus'), reveal: op('reveal'), answer: op('answer'), answerOpen: op('answerOpen'), answerDialog: op('answerDialog'), drive: op('drive'),
      snapshot: async () => null, run: async () => undefined, capture: async () => null, onEvent: (next) => { listener = next }, close: () => {},
    }
  }
  const pane = await ui.render({ pane: { kind: BROWSER, params: { url: 'https://example.com/' } } })
  await vi.waitFor(() => expect(listener).toBeDefined())
  const state = { url: 'https://example.com/', title: '', canGoBack: false, canGoForward: false }
  const tell = (loading: boolean, more: object = {}) => act(() => listener!({ type: 'state', state: { ...state, loading, ...more } }))
  const bar = () => pane.find('.browser-load')
  const now = () => (pane.find('.browser-load__now') as HTMLElement | null)?.style.transform
  const spinning = () => Boolean(pane.find('.browser-address .browser-spinner'))
  const button = (label: string) => pane.find(`button[aria-label="${label}"]`)
  vi.useFakeTimers()
  try {
    // A load done within SHOW_AFTER shows nothing at all; Reload is Stop meanwhile.
    tell(true, { progress: 0.1 })
    expect(button('Stop')).toBeTruthy()
    act(() => vi.advanceTimersByTime(SHOW_AFTER - 20))
    tell(false)
    act(() => vi.advanceTimersByTime(FINISH * 2))
    expect(bar()).toBeFalsy()
    expect(spinning()).toBe(false)
    expect(button('Reload')).toBeTruthy()

    // A slower one: shown a moment in, the spinner in place of the globe, its progress as it comes.
    tell(true, { progress: 0.1 })
    expect(bar()).toBeFalsy()
    act(() => vi.advanceTimersByTime(SHOW_AFTER))
    expect(bar()).toBeTruthy()
    expect(spinning()).toBe(true)
    expect(pane.find('.browser-address .browser-address__icon')).toBeFalsy()
    expect(pane.find('.browser-frame')?.getAttribute('aria-busy')).toBe('true')
    expect(now()).toBe('scaleX(0.1)')
    tell(true, { progress: 0.7 })
    expect(now()).toBe('scaleX(0.7)')
    // Loaded: full, then gone.
    tell(false)
    expect(bar()?.classList.contains('is-done')).toBe(true)
    expect(now()).toBe('scaleX(1)')
    expect(spinning()).toBe(false)
    act(() => vi.advanceTimersByTime(FINISH))
    expect(bar()).toBeFalsy()
    expect(pane.find('.browser-address .browser-address__icon')).toBeTruthy()

    // Stopped: Stop, or Esc in the address bar.
    tell(true)
    act(() => vi.advanceTimersByTime(SHOW_AFTER))
    act(() => (button('Stop') as HTMLButtonElement).click())
    expect(ops).toContainEqual(['stop'])
    ops.length = 0
    act(() => (pane.find('button.browser-address') as HTMLButtonElement).click())
    const field = pane.find('input.browser-address') as HTMLInputElement
    act(() => { field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })) })
    expect(ops).toContainEqual(['stop'])
    // A load that fails: the line goes, and the pane says why.
    tell(false, { error: { code: -105, description: 'ERR_NAME_NOT_RESOLVED', url: 'https://example.com/' } })
    act(() => vi.advanceTimersByTime(FINISH))
    expect(bar()).toBeFalsy()
    expect(pane.text()).toContain("didn't load: ERR_NAME_NOT_RESOLVED")
  } finally {
    vi.useRealTimers()
  }
})

it('starts the line at once when sent somewhere from the pane, before the page says it loads', async () => {
  ui = await mountUi({ extensions: [browser] })
  globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as never
  let listener: ((event: WebViewEvent) => void) | undefined
  window.superego.forward = undefined
  window.superego.webView = () => {
    const op = () => () => {}
    return {
      place: op(), load: op(), go: op(), claim: op(), reload: op(), stop: op(), focus: op(), reveal: op(), answer: op(), answerOpen: op(), answerDialog: op(), drive: op(),
      snapshot: async () => null, run: async () => undefined, capture: async () => null, onEvent: (next) => { listener = next }, close: () => {},
    }
  }
  const pane = await ui.render({ pane: { kind: BROWSER, params: { url: 'https://example.com/' } } })
  await vi.waitFor(() => expect(listener).toBeDefined())
  act(() => listener!({ type: 'state', state: { url: 'https://example.com/', title: '', loading: false, canGoBack: false, canGoForward: false } }))
  vi.useFakeTimers()
  try {
    act(() => (pane.find('button[aria-label="Reload"]') as HTMLButtonElement).click())
    act(() => vi.advanceTimersByTime(SHOW_AFTER))
    expect(pane.find('.browser-load')).toBeTruthy()
    // The page never says it's loading: the pane stops saying so for it.
    act(() => vi.advanceTimersByTime(3000))
    act(() => vi.advanceTimersByTime(FINISH))
    expect(pane.find('.browser-load')).toBeFalsy()
    expect(pane.find('button[aria-label="Reload"]')).toBeTruthy()
  } finally {
    vi.useRealTimers()
  }
})

it('says while the agent uses the page, with Take over and Stop; and while the user has it, Hand back', async () => {
  const m = fakeMachine({ threads: [testThread({ id: 't1' })], methods: { 'thread.stop': () => ({ returned: [] }), 'browser.handBack': () => ({ next: 'message' }) } })
  ui = await mountUi({ extensions: [browser], machines: [m] })
  globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as never
  let listener: ((event: WebViewEvent) => void) | undefined
  const ops: unknown[][] = []
  window.superego.forward = undefined
  window.superego.webView = () => {
    const op = (name: string) => (...args: unknown[]) => { ops.push([name, ...args]) }
    return {
      place: op('place'), load: op('load'), go: op('go'), claim: op('claim'), reload: op('reload'), stop: op('stop'), focus: op('focus'), reveal: op('reveal'), answer: op('answer'), answerOpen: op('answerOpen'), answerDialog: op('answerDialog'), drive: op('drive'),
      snapshot: async () => null, run: async () => undefined, capture: async () => null, onEvent: (next) => { listener = next }, close: () => {},
    }
  }
  const pane = await ui.render({ thread: 't1', pane: { id: 'p1', kind: BROWSER, params: { url: 'http://localhost:5173/' } } })
  await vi.waitFor(() => expect(listener).toBeTruthy())
  act(() => listener!({ type: 'state', state: { url: 'http://localhost:5173/', title: 'Ledger', loading: false, canGoBack: false, canGoForward: false } }))
  expect(pane.text()).toContain('No one is driving')
  // An address being typed in is left as the agent takes the page.
  await pane.click('button.browser-address')
  await vi.waitFor(() => expect(pane.find('input.browser-address')).toBeTruthy())
  act(() => listener!({ type: 'driving', driving: { by: 'agent' } }))
  await vi.waitFor(() => expect(pane.text()).toContain('Agent is driving'))
  // Framed, with the app's own controls in the bar's place.
  expect(pane.find('.browser-stage')?.classList.contains('is-framed')).toBe(true)
  expect(pane.find('.browser-hand')).toBeNull()
  await vi.waitFor(() => expect(pane.find('input.browser-address')).toBeFalsy())
  // The address isn't the user's to change meanwhile.
  expect(pane.find('.browser-address')?.getAttribute('aria-disabled')).toBe('true')
  await pane.click('Take over')
  expect(ops).toContainEqual(['drive', 'take'])
  await pane.click('Stop the agent')
  await vi.waitFor(() => expect(m.calls).toContainEqual({ method: 'action.run', params: expect.objectContaining({ id: 'thread.stop', params: { thread: 't1' } }) }))
  act(() => listener!({ type: 'driving', driving: { by: 'user' } }))
  await vi.waitFor(() => expect(pane.text()).toContain('You’re driving'))
  expect(pane.find('.browser-stage')?.classList.contains('is-framed')).toBe(false)
  await pane.click('Hand back')
  await vi.waitFor(() => expect(m.calls).toContainEqual({ method: 'action.run', params: expect.objectContaining({ id: 'browser.handBack', params: { thread: 't1', pane: 'p1' } }) }))
  act(() => listener!({ type: 'driving', driving: null }))
  await vi.waitFor(() => expect(pane.text()).toContain('No one is driving'))
})

it('asks before the page opens a link in an app: Open, Always for this site, Cancel; why it failed; refused for another machine', async () => {
  const here = fakeMachine({ threads: [testThread({ id: 't1' })] })
  const workbox = fakeMachine({ id: 'workbox', label: 'Workbox', threads: [testThread({ id: 't2' })] })
  ui = await mountUi({ extensions: [browser], machines: [here, workbox] })
  globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as never
  const listeners: ((event: WebViewEvent) => void)[] = []
  const ops: unknown[][] = []
  window.superego.forward = undefined
  window.superego.webView = () => {
    const op = (name: string) => (...args: unknown[]) => { ops.push([name, ...args]) }
    return {
      place: op('place'), load: op('load'), go: op('go'), claim: op('claim'), reload: op('reload'), stop: op('stop'), focus: op('focus'), reveal: op('reveal'), answer: op('answer'), answerOpen: op('answerOpen'), answerDialog: op('answerDialog'), drive: op('drive'),
      snapshot: async () => null, run: async () => undefined, capture: async () => null, onEvent: (next) => { listeners.push(next) }, close: () => {},
    }
  }
  const pane = await ui.render({ thread: 't1', pane: { id: 'p1', kind: BROWSER, params: { url: 'https://acme.okta.com/signin' } } })
  await vi.waitFor(() => expect(listeners).toHaveLength(1))
  const tell = (event: WebViewEvent, to = listeners[0]!) => act(() => to(event))
  const state = { url: 'https://acme.okta.com/signin', title: 'Sign in', loading: false, canGoBack: false, canGoForward: false }
  const open = { url: 'com-okta-authenticator://login?t=1', scheme: 'com-okta-authenticator:', origin: 'https://acme.okta.com', app: 'Okta Verify' }
  tell({ type: 'state', state: { ...state, open } })
  await vi.waitFor(() => expect(pane.text()).toContain('acme.okta.com wants to open Okta Verify'))
  await pane.click('Open')
  expect(ops).toContainEqual(['answerOpen', 'open'])
  await pane.click('Always for this site')
  expect(ops).toContainEqual(['answerOpen', 'always'])
  await pane.click('Cancel')
  expect(ops).toContainEqual(['answerOpen', 'cancel'])
  // An app the system doesn't name, from a page without a site: its scheme, and no Always.
  tell({ type: 'state', state: { ...state, open: { url: 'zoommtg://x', scheme: 'zoommtg:' } } })
  await vi.waitFor(() => expect(pane.text()).toContain('The page wants to open a zoommtg: link'))
  expect(pane.text()).not.toContain('Always for this site')
  // Opening it failed: said, until dismissed.
  tell({ type: 'state', state: { ...state, open: { ...open, error: 'No application knows how to open it' } } })
  await vi.waitFor(() => expect(pane.text()).toContain("Couldn't open Okta Verify: No application knows how to open it"))
  await pane.click('Dismiss')
  expect(ops.at(-1)).toEqual(['answerOpen', 'cancel'])
  tell({ type: 'state', state })
  await vi.waitFor(() => expect(pane.text()).not.toContain('Okta Verify'))
  tell({ type: 'refusedOpen', scheme: 'file:', why: 'unsafe' })
  await vi.waitFor(() => expect(pane.text()).toContain('The page tried to open a file: link: refused here'))
  // Another machine's thread: its app is that machine's.
  const remote = await ui.render({ machine: 'workbox', thread: 't2', pane: { id: 'p2', kind: BROWSER, params: { url: 'https://acme.okta.com/signin' } } })
  await vi.waitFor(() => expect(listeners).toHaveLength(2))
  tell({ type: 'refusedOpen', scheme: 'com-okta-authenticator:', why: 'elsewhere' }, listeners[1])
  await vi.waitFor(() => expect(remote.text()).toContain('This com-okta-authenticator: link opens an app on Workbox: open it there'))
})

it("draws the agent's steps on the page as rows: what it acted on, what it read, a filmstrip past three", async () => {
  ui = await mountUi({ extensions: [browser] })
  const details = { pane: 'p1', host: 'mac', url: 'http://localhost:5173/login', title: 'Sign in', target: 'button "Continue"' }
  const click = await ui.render({ tool: { name: 'browser_click', arguments: { ref: 'e6' }, result: { text: 'Clicked button "Continue".', isError: false, details } } })
  expect(click.text()).toContain('Clicked')
  expect(click.text()).toContain('Continue')
  const typed = await ui.render({ tool: { name: 'browser_type', arguments: { ref: 'e4', text: 'groceries' }, result: { text: 'Typed', isError: false, details: { ...details, target: 'searchbox "Search"' } } } })
  expect(typed.text()).toContain('Typed"groceries" into Search')
  const read = await ui.render({ tool: { name: 'browser_snapshot', arguments: {}, result: { text: '- heading "Sign in"', isError: false, details: { ...details, count: 58 } } } })
  expect(read.text()).toContain('Read the page')
  expect(read.text()).toContain('58 elements')
  const tool = ui.registry.tools.find((t) => t.name === 'browser_click')!
  expect(tool).toMatchObject({ fold: false, group: { after: 3 } })
})

it("says a filmstrip's failures in its head, and draws the new tools' rows", async () => {
  ui = await mountUi({ extensions: [browser] })
  const details = { pane: 'p1', host: 'mac', url: 'http://localhost:5173/', title: 'Ledger' }
  const calls = ['browser_snapshot', 'browser_click', 'browser_type', 'browser_hover', 'browser_scroll'].map((name, i) => ({
    name, arguments: { ref: 'e6' }, result: { text: i % 2 ? 'Failed' : 'Done', isError: i % 2 === 1, details },
  }))
  expect(stripCount(calls)).toBe('5 steps · 2 failed')
  expect(stripCount(calls.map((c) => ({ ...c, result: { ...c.result, isError: false } })))).toBe('5 steps')
  const rows: [string, Record<string, unknown>, string][] = [
    ['browser_dialog', { accept: true }, 'Accepted a dialog'],
    ['browser_dialog', { accept: true, text: 'Books' }, '"Books"'],
    ['browser_wait', { text: '3 rows' }, 'Waitedfor "3 rows"'],
    ['browser_select', { ref: 'e8', values: ['February'] }, 'Chose"February"'],
    ['browser_upload', { ref: 'e7' }, 'Opened the file picker for'],
    ['browser_upload', { ref: 'e7', paths: ['out/a.csv'] }, 'Put files in'],
    ['browser_eval', { js: 'store.state' }, 'Ran scriptstore.state'],
    ['browser_network', { failed: true }, 'Read the requestsfailed'],
    ['browser_console', {}, 'Read the console'],
  ]
  for (const [name, args, text] of rows) {
    const row = await ui.render({ tool: { name, arguments: args, result: { text: 'ok', isError: false, details } } })
    expect(row.text(), name).toContain(text)
    await row.unmount()
  }
})

it("draws the page's dialogs over it in place of native ones, answered by the user: OK, Cancel, a prompt's text, staying", async () => {
  ui = await mountUi({ extensions: [browser] })
  globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as never
  const ops: unknown[][] = []
  let listener: ((event: WebViewEvent) => void) | undefined
  window.superego.forward = undefined
  window.superego.webView = () => {
    const op = (name: string) => (...args: unknown[]) => { ops.push([name, ...args]) }
    return {
      place: op('place'), load: op('load'), go: op('go'), claim: op('claim'), reload: op('reload'), stop: op('stop'), focus: op('focus'), reveal: op('reveal'), answer: op('answer'), answerOpen: op('answerOpen'), answerDialog: op('answerDialog'), drive: op('drive'),
      snapshot: async () => null, run: async () => undefined, capture: async () => null, onEvent: (next) => { listener = next }, close: () => {},
    }
  }
  const pane = await ui.render({ pane: { kind: BROWSER, params: { url: 'http://localhost:5173/' } } })
  await vi.waitFor(() => expect(listener).toBeDefined())
  const state = { url: 'http://localhost:5173/', title: 'Ledger', loading: false, canGoBack: false, canGoForward: false }
  const open = (dialog: Record<string, unknown>) => listener!({ type: 'state', state: { ...state, dialog: { origin: 'http://localhost:5173', ...dialog } as never } })
  const sheet = () => pane.find('.browser-dialog')
  open({ id: 1, type: 'confirm', message: 'Delete 3 rows?' })
  await vi.waitFor(() => expect(sheet()?.textContent).toContain('localhost:5173 saysDelete 3 rows?'))
  // Over the page, as something of the window's: the page shows as a still under it.
  expect(sheet()?.hasAttribute('data-superego-overlay')).toBe(true)
  await pane.click('OK')
  expect(ops).toContainEqual(['answerDialog', 1, { accept: true }])
  open({ id: 2, type: 'confirm', message: 'Really?' })
  await vi.waitFor(() => expect(sheet()?.textContent).toContain('Really?'))
  await pane.click('Cancel')
  expect(ops).toContainEqual(['answerDialog', 2, { accept: false }])
  // A prompt: its answer so far, changed, then Return.
  open({ id: 3, type: 'prompt', message: 'Name?', value: 'Ledger' })
  await vi.waitFor(() => expect(pane.find('.browser-dialog__field')).toBeTruthy())
  const field = pane.find('.browser-dialog__field') as HTMLInputElement
  expect(field.value).toBe('Ledger')
  const press = (key: string) => act(async () => { field.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true })) })
  await press('Enter')
  expect(ops).toContainEqual(['answerDialog', 3, { accept: true, value: 'Ledger' }])
  await press('Escape')
  expect(ops).toContainEqual(['answerDialog', 3, { accept: false }])
  // An alert has OK alone; leaving a page that asks to stay, Stay or Leave.
  open({ id: 4, type: 'alert', message: 'Saved' })
  await vi.waitFor(() => expect(sheet()?.textContent).toContain('Saved'))
  expect(pane.find('.browser-dialog')?.querySelectorAll('button')).toHaveLength(1)
  open({ id: 5, type: 'beforeunload', message: 'This page asks you to stay. Changes you made may not be saved.' })
  await vi.waitFor(() => expect(sheet()?.textContent).toContain('Leave this page?'))
  await pane.click('Stay')
  expect(ops).toContainEqual(['answerDialog', 5, { accept: false }])
  listener!({ type: 'state', state })
  await vi.waitFor(() => expect(sheet()).toBeFalsy())
})

it('keeps a filmstrip scrolled to its newest frame as steps arrive, unless scrolled back', async () => {
  ui = await mountUi({ extensions: [browser] })
  const Strip = ui.registry.tools.find((t) => t.name === 'browser_click')!.group!.component
  const machine = { id: 'local', label: 'This Mac', state: 'connected' } as never
  const call = (i: number) => ({ machine, thread: testThread(), state: 'done' as const, call: { id: `c${i}`, name: 'browser_click', arguments: {} }, result: { text: 'Clicked', isError: false } })
  const host = document.body.appendChild(document.createElement('div'))
  const root = createRoot(host)
  const show = (n: number) => act(async () => { root.render(createElement(Strip, { machine, thread: testThread(), calls: Array.from({ length: n }, (_, i) => call(i)) as never })) })
  await show(4)
  const frames = host.querySelector<HTMLOListElement>('.browser-strip__frames')!
  // happy-dom lays nothing out: the row's widths, as a narrow strip of wide frames would have them.
  Object.defineProperty(frames, 'clientWidth', { value: 300 })
  Object.defineProperty(frames, 'scrollWidth', { get: () => frames.children.length * 112 })
  await show(5)
  expect(frames.scrollLeft).toBe(560)
  // Scrolled back to the start: left there as more arrive.
  frames.scrollLeft = 0
  act(() => { frames.dispatchEvent(new frames.ownerDocument.defaultView!.Event('scroll')) })
  await show(6)
  expect(frames.scrollLeft).toBe(0)
  // Back at the end: followed again.
  frames.scrollLeft = 6 * 112 - 300
  act(() => { frames.dispatchEvent(new frames.ownerDocument.defaultView!.Event('scroll')) })
  await show(7)
  expect(frames.scrollLeft).toBe(7 * 112)
  await act(async () => root.unmount())
  host.remove()
})
