// A web view's rules, apart from Electron: where its page may go itself, what opens outside the app, where a file it
// saves goes, a browser's own keys in it, and keeping native focus where it was when an unfocused view navigates.
import { EventEmitter } from 'node:events'
import { describe, expect, it, vi } from 'vitest'
import { CHANNEL, type WebViewEvent } from '../src/shared/bridge.ts'

const ipcOn = new Map<string, (...args: unknown[]) => void>()
/** Each session's permission request handler, by its partition, as the web views set it. */
const permissionHandlers = new Map<string, (...args: unknown[]) => void>()
let nextContentsId = 100
let focusedContents: FakeWebContents | undefined
const createdViews: FakeWebContentsView[] = []
const openExternal = vi.hoisted(() => vi.fn(async (_url: string) => {}))

class FakeWebContents extends EventEmitter {
  readonly id = nextContentsId++
  readonly mainFrame = {}
  destroyed = false
  loading = false
  url = 'about:blank'
  title = ''
  focusCalls = 0
  readonly navigationHistory = { canGoBack: () => false, canGoForward: () => false, goBack: () => {}, goForward: () => {} }
  readonly sent: Array<{ channel: string; payload: unknown }> = []

  isDestroyed() { return this.destroyed }
  isFocused() { return focusedContents === this && !this.destroyed }
  focus() {
    this.focusCalls++
    focusedContents = this
    this.emit('focus')
  }
  getURL() { return this.url }
  getTitle() { return this.title }
  isLoading() { return this.loading }
  getZoomFactor() { return 1 }
  windowOpen?: (details: { url: string }) => unknown
  setWindowOpenHandler(handler: (details: { url: string }) => unknown) { this.windowOpen = handler }
  setBackgroundThrottling() {}
  setAudioMuted() {}
  /** The size it's laid out at: its view's, or the one emulated. */
  size = { width: 0, height: 0 }
  emulated: { width: number; height: number } | undefined
  get laidOut() { return this.emulated ?? this.size }
  enableDeviceEmulation({ viewSize }: { viewSize: { width: number; height: number } }) { this.emulated = viewSize }
  disableDeviceEmulation() { this.emulated = undefined }
  /** The screenshots under way, to answer, or to cut short as DevTools is let go of. */
  readonly shots: { answer(): void; cut(): void }[] = []
  /** How often the size a screenshot had it at was let go of. */
  cleared = 0
  attached = true
  readonly debugger = Object.assign(new EventEmitter(), {
    isAttached: () => this.attached,
    // As Chromium takes one of a clip: at its size, then back to the size it had, unemulated; cut short, not back.
    sendCommand: (method: string, { clip }: { clip?: { width: number; height: number } } = {}) => new Promise((resolve, reject) => {
      if (method === 'Emulation.clearDeviceMetricsOverride') { this.cleared++; return resolve({}) }
      const { size } = this
      if (clip) this.size = { width: clip.width, height: clip.height }
      this.shots.push({
        answer: () => { if (clip) { this.size = size; this.emulated = undefined } resolve({ data: 'AAAA' }) },
        cut: () => reject(new Error('target closed while handling command')),
      })
    }),
  })
  /** Its frames are captured, so it draws them wherever it is; how often that began. */
  watched = false
  watches = 0
  beginFrameSubscription() { this.watched = true; this.watches++ }
  endFrameSubscription() { this.watched = false }
  stop() { this.loading = false }
  close() { this.destroyed = true; if (focusedContents === this) focusedContents = undefined }
  loadURL(url: string) {
    this.url = url
    return Promise.resolve()
  }
  reload() {}
  send(channel: string, payload: unknown) { this.sent.push({ channel, payload }) }
}

class FakeWebContentsView extends EventEmitter {
  readonly webContents = new FakeWebContents()
  bounds = { x: 0, y: 0, width: 0, height: 0 }
  visible = false
  constructor() { super(); createdViews.push(this) }
  setVisible(v: boolean) { this.visible = v }
  setBackgroundColor() {}
  /** The page hears its size only as its view's changes. */
  setBounds(b: { x: number; y: number; width: number; height: number }) {
    const { width, height } = this.bounds
    this.bounds = b
    if (b.width !== width || b.height !== height) this.webContents.size = { width: b.width, height: b.height }
    this.emit('bounds-changed')
  }
  getBounds() { return this.bounds }
  setBorderRadius() {}
}
/** A window's native views, bottom to top: one added again is moved to the top, as Electron does. */
const contentView = () => {
  const children: unknown[] = []
  const removeChildView = (view: unknown) => { const at = children.indexOf(view); if (at >= 0) children.splice(at, 1) }
  return { children, removeChildView, addChildView(view: unknown) { removeChildView(view); children.push(view) } }
}

vi.mock('electron', () => ({
  protocol: {},
  app: Object.assign(new EventEmitter(), { getPath: () => '/tmp', dock: undefined }),
  BaseWindow: class {
    readonly contentView = { children: [] as unknown[], addChildView() {}, removeChildView() {} }
    isDestroyed() { return false }
    destroy() {}
  },
  ipcMain: {
    on: (channel: string, fn: (...args: unknown[]) => void) => { ipcOn.set(channel, fn) },
    handle: () => {},
  },
  session: {
    fromPartition: (name: string) => ({
      setDevicePermissionHandler: () => {},
      setPermissionRequestHandler: (handler: (...args: unknown[]) => void) => { permissionHandlers.set(name, handler) },
      setPermissionCheckHandler: () => {},
      on: () => {},
      protocol: { handle: () => {} },
      webRequest: { onBeforeRequest: () => {} },
    }),
  },
  shell: { openExternal, showItemInFolder: () => {} },
  systemPreferences: { getMediaAccessStatus: () => 'granted', askForMediaAccess: () => Promise.resolve(true) },
  WebContentsView: FakeWebContentsView,
}))

vi.mock('../src/main/context-menu.ts', () => ({ attachContextMenu: () => {} }))
vi.mock('../src/main/artifacts.ts', () => ({ SCHEME: 'superego-artifact', serveArtifacts: () => {} }))

const { app } = await import('electron')
const { DRIVING_CONTROLS } = await import('../src/shared/driving-controls.ts')
const { browserKey, mayNavigate, opensInPane, savePath, serveWebViews } = await import('../src/main/web-views.ts')
const { createOutsideApps } = await import('../src/main/outside-apps.ts')
type OpeningView = import('../src/main/web-views.ts').OpeningView

describe('a web view', () => {
  it('goes to web pages itself, and an artifact to its own files too', () => {
    expect(mayNavigate('browser', 'http://workbox:5173/')).toBe(true)
    expect(mayNavigate('browser', 'HTTPS://example.com/')).toBe(true)
    expect(mayNavigate('browser', 'about:blank')).toBe(true)
    expect(mayNavigate('browser', 'superego-artifact://local/t/page.html')).toBe(false)
    expect(mayNavigate('artifact', 'superego-artifact://local/t/page.html')).toBe(true)
    for (const url of ['file:///etc/passwd', 'mailto:me@example.com', 'javascript:alert(1)', 'chrome://gpu']) expect(mayNavigate('browser', url)).toBe(false)
  })

  it("leaves a new window's web page to its pane, and nothing else", () => {
    expect(opensInPane('https://example.com/')).toBe(true)
    expect(opensInPane('mailto:me@example.com')).toBe(false)
    expect(opensInPane('file:///Applications/Calculator.app')).toBe(false)
    expect(opensInPane('superego-artifact://local/t/x.html')).toBe(false)
  })

  it('saves a file under its own name, numbered when that is taken, never outside the folder', () => {
    const taken = new Set(['/dl/report.pdf', '/dl/report (1).pdf'])
    expect(savePath('/dl', 'notes.txt', (p) => taken.has(p))).toBe('/dl/notes.txt')
    expect(savePath('/dl', 'report.pdf', (p) => taken.has(p))).toBe('/dl/report (2).pdf')
    expect(savePath('/dl', '../../etc/x', () => false)).toBe('/dl/.._.._etc_x')
    expect(savePath('/dl', '', () => false)).toBe('/dl/download')
  })

  it("takes a browser's keys: reload, back and forward", () => {
    const key = (key: string, mods: Partial<Record<'meta' | 'control' | 'alt' | 'shift', boolean>> = {}) =>
      ({ type: 'keyDown', key, meta: false, control: false, alt: false, shift: false, ...mods })
    expect(browserKey(key('r', { meta: true }), true)).toBe('reload')
    expect(browserKey(key('[', { meta: true }), true)).toBe('back')
    expect(browserKey(key(']', { meta: true }), true)).toBe('forward')
    expect(browserKey(key('r', { control: true }), false)).toBe('reload')
    expect(browserKey(key('r', { control: true }), true)).toBeUndefined()
    expect(browserKey(key('r', { meta: true, shift: true }), true)).toBeUndefined()
    expect(browserKey(key('r'), true)).toBeUndefined()
    expect(browserKey({ ...key('r', { meta: true }), type: 'keyUp' }, true)).toBeUndefined()
  })
})

describe('web view focus restoration on cross-document navigation', () => {
  function setup() {
    app.removeAllListeners()
    ipcOn.clear()
    createdViews.length = 0
    focusedContents = undefined

    const windowContents = new FakeWebContents()
    const appWindow = {
      browser: {
        isFocused: () => true,
        isDestroyed: () => false,
        contentView: { addChildView: () => {}, removeChildView: () => {} },
      },
      contents: windowContents,
      views: new Map<string, { close(): void }>(),
      takeKey: () => false,
    }

    serveWebViews({
      windowOf: (c) => (c === (windowContents as unknown) ? (appWindow as never) : undefined),
      linkOf: () => undefined,
      sites: { request: () => {}, check: () => false, answer: () => {}, drop: () => {} } as never,
      apps: { request: () => {}, answer: () => {}, drop: () => {} } as never,
      pages: {
        add: () => ({
          placedChanged: () => {},
          close: () => {},
          inUse: () => false,
          mayOpen: () => true,
          mayGo: () => true,
          mayLeave: () => false,
          input: () => {},
          dialogChanged: () => {},
          take: () => {},
          handBack: () => {},
        }),
        capturer: () => {},
        opener: () => {},
        hold: () => {},
        release: () => {},
      } as never,
      back: () => undefined,
    })

    const openView = (id: string, url = 'http://localhost:4321/') => {
      const before = createdViews.length
      ipcOn.get(CHANNEL.viewOpen)!({ sender: windowContents }, id, url, 'browser', null, 'local')
      return createdViews[before]!.webContents
    }

    const sendOp = (id: string, op: string, ...args: unknown[]) => {
      ipcOn.get(CHANNEL.view)!({ sender: windowContents }, id, op, ...args)
    }

    const focusEventsFor = (id: string) =>
      windowContents.sent
        .filter((m) => m.channel === CHANNEL.viewEvent)
        .map((m) => m.payload as { id: string; event: WebViewEvent })
        .filter((p) => p.id === id && p.event.type === 'focus')

    /** Simulate Electron 45 stealing focus to `target` twice right before commit. */
    const stealFocusTwice = (target: FakeWebContents) => {
      focusedContents = target
      target.emit('focus')
      focusedContents = target
      target.emit('focus')
    }

    return { browser: appWindow.browser, windowContents, openView, sendOp, focusEventsFor, stealFocusTwice }
  }

  it('reports keyboard ownership only for the visible guest in the front window', () => {
    const { browser, windowContents, openView, sendOp } = setup()
    const view = openView('page')
    const rect = { x: 0, y: 0, width: 500, height: 300 }
    const changes = () => windowContents.sent.flatMap(({ payload }) => {
      const { event } = payload as { event: WebViewEvent }
      return event.type === 'keyboard' ? [event.active] : []
    })
    sendOp('page', 'place', rect, true)
    expect(changes()).toEqual([])
    view.focus()
    app.emit('browser-window-blur', {}, browser)
    app.emit('browser-window-focus', {}, browser)
    expect(changes()).toEqual([true, false, true])
    sendOp('page', 'place', rect, false)
    view.focus()
    expect(changes()).toEqual([true, false, true, false])
    sendOp('page', 'place', rect, true)
    windowContents.focus()
    view.emit('blur')
    expect(changes()).toEqual([true, false, true, false, true, false])
  })

  it('releases only an opted-in page on Shift+Escape alone', () => {
    const { windowContents, openView, sendOp } = setup()
    const page = openView('page')
    const rect = { x: 0, y: 0, width: 500, height: 300 }
    const press = (overrides = {}) => {
      const preventDefault = vi.fn()
      page.emit('before-input-event', { preventDefault }, { type: 'keyDown', key: 'Escape', shift: true, ...overrides })
      return preventDefault.mock.calls.length
    }
    sendOp('page', 'place', rect, true)
    page.focus()
    expect(press()).toBe(0)
    sendOp('page', 'place', { ...rect, releaseOnShiftEscape: true }, true)
    for (const change of [{ shift: false }, { control: true }, { meta: true }, { alt: true }, { isComposing: true }, { type: 'keyUp' }, { key: 'Enter' }]) {
      expect(press(change)).toBe(0)
    }
    expect(page.isFocused()).toBe(true)
    expect(press()).toBe(1)
    expect(windowContents.isFocused()).toBe(true)
    expect(windowContents.sent.at(-1)?.payload).toMatchObject({ id: 'page', event: { type: 'release' } })
  })

  it('restores focus to the window contents and suppresses renderer focus events on unfocused reload', () => {
    const { windowContents, openView, focusEventsFor, stealFocusTwice } = setup()
    const view = openView('v1')
    focusedContents = windowContents
    windowContents.focusCalls = 0

    view.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false, url: 'http://localhost:4321/' })
    stealFocusTwice(view)
    view.emit('did-navigate')
    view.emit('did-stop-loading')

    expect(focusedContents).toBe(windowContents)
    expect(windowContents.focusCalls).toBe(2)
    expect(focusEventsFor('v1')).toHaveLength(0)

    // A subsequent real user focus reaches the renderer normally.
    focusedContents = view
    view.emit('focus')
    expect(focusEventsFor('v1')).toHaveLength(1)
  })

  it('restores the window instead of a guest released during a sibling reload', () => {
    const { windowContents, openView, sendOp, focusEventsFor, stealFocusTwice } = setup()
    const page = openView('page')
    const sibling = openView('sibling')
    sendOp('page', 'place', { x: 0, y: 0, width: 500, height: 300, releaseOnShiftEscape: true }, true)
    page.focus()
    sibling.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false, url: 'http://localhost:4321/' })
    page.emit('before-input-event', { preventDefault: vi.fn() }, { type: 'keyDown', key: 'Escape', shift: true })
    expect(focusedContents).toBe(windowContents)
    stealFocusTwice(sibling)
    sibling.emit('did-navigate')
    expect(focusedContents).toBe(windowContents)
    expect(focusEventsFor('page')).toHaveLength(1)
    expect(focusEventsFor('sibling')).toHaveLength(0)
  })

  it('restores focus to a sibling WebContentsView that held focus during another view reload', () => {
    const { openView, focusEventsFor, stealFocusTwice } = setup()
    const sibling = openView('sibling', 'http://localhost:3000/')
    const reloading = openView('reloading', 'http://localhost:4321/')
    focusedContents = sibling
    sibling.focusCalls = 0

    reloading.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false, url: 'http://localhost:4321/' })
    stealFocusTwice(reloading)
    reloading.emit('did-navigate')
    reloading.emit('did-stop-loading')

    expect(focusedContents).toBe(sibling)
    expect(sibling.focusCalls).toBe(2)
    expect(focusEventsFor('reloading')).toHaveLength(0)
  })

  it('preserves the original focus holder across a redirect chain', () => {
    const { windowContents, openView, focusEventsFor, stealFocusTwice } = setup()
    const view = openView('v1')
    focusedContents = windowContents
    windowContents.focusCalls = 0

    view.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false, url: 'http://localhost:4321/a' })
    // Even if focus momentarily shifted before the redirect's did-start-navigation, restoreFocus keeps the original holder.
    focusedContents = undefined
    view.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false, url: 'http://localhost:4321/b' })
    stealFocusTwice(view)
    view.emit('did-navigate')

    expect(focusedContents).toBe(windowContents)
    expect(windowContents.focusCalls).toBe(2)
    expect(focusEventsFor('v1')).toHaveLength(0)
  })

  it('clears restoreFocus when the user clicks into the view mid-navigation', () => {
    const { windowContents, openView, focusEventsFor } = setup()
    const view = openView('v1')
    focusedContents = windowContents
    windowContents.focusCalls = 0

    view.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false, url: 'http://localhost:4321/' })
    view.emit('before-mouse-event', {}, { type: 'mouseDown', x: 10, y: 10 })
    focusedContents = view
    view.emit('focus')

    expect(focusedContents).toBe(view)
    expect(windowContents.focusCalls).toBe(0)
    expect(focusEventsFor('v1')).toHaveLength(1)
  })

  it('clears restoreFocus when the renderer explicitly focuses the view mid-navigation', () => {
    const { windowContents, openView, sendOp, focusEventsFor } = setup()
    const view = openView('v1')
    focusedContents = windowContents
    windowContents.focusCalls = 0

    view.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false, url: 'http://localhost:4321/' })
    sendOp('v1', 'focus', true)

    expect(focusedContents).toBe(view)
    expect(windowContents.focusCalls).toBe(0)
    expect(focusEventsFor('v1')).toHaveLength(1)
  })

  it('clears restoreFocus on main-frame did-fail-load and did-stop-loading so later user clicks work', () => {
    const { windowContents, openView, focusEventsFor, stealFocusTwice } = setup()
    const view = openView('v1')
    focusedContents = windowContents

    view.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false, url: 'http://localhost:4321/' })
    stealFocusTwice(view)
    view.emit('did-fail-load', {}, -102, 'ERR_CONNECTION_REFUSED', 'http://localhost:4321/', true)
    expect(focusEventsFor('v1')).toHaveLength(0)

    focusedContents = view
    view.emit('focus')
    expect(focusEventsFor('v1')).toHaveLength(1)

    // Same for did-stop-loading (e.g. aborted load before commit).
    focusedContents = windowContents
    view.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false, url: 'http://localhost:4321/' })
    view.emit('did-stop-loading')

    focusedContents = view
    view.emit('focus')
    expect(focusEventsFor('v1')).toHaveLength(2)
  })

  it('with nothing in a hidden window focused, gives the focus back to the window page when the pane had moved on', () => {
    const { windowContents, openView, sendOp, focusEventsFor, stealFocusTwice } = setup()
    const view = openView('v1')
    // Clicked into, then the editor beside it focused: the pane's focus moved on. Then the window hidden: no one focused.
    view.emit('focus')
    sendOp('v1', 'focus', false)
    focusedContents = undefined
    windowContents.focusCalls = 0

    view.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false, url: 'http://localhost:4321/' })
    stealFocusTwice(view)
    view.emit('did-navigate')

    expect(focusedContents).toBe(windowContents)
    expect(windowContents.focusCalls).toBe(2)
    expect(focusEventsFor('v1')).toHaveLength(1)
  })

  it('clears page focus when hidden behind a stack (unplaced) so a background reload never steals focus', () => {
    const { windowContents, openView, sendOp, focusEventsFor, stealFocusTwice } = setup()
    const view = openView('v1')
    sendOp('v1', 'place', { x: 0, y: 0, width: 500, height: 300 }, true)
    view.focus()
    expect(focusEventsFor('v1')).toHaveLength(1)

    // Another pane opens in front in Stack mode: the view is unplaced (no blur with relatedTarget).
    sendOp('v1', 'place', null, false)
    expect(focusedContents).toBe(windowContents)
    focusedContents = undefined
    windowContents.focusCalls = 0

    // Background reload in a hidden window must restore focus to the window and never emit a renderer focus event.
    view.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false, url: 'http://localhost:4321/' })
    stealFocusTwice(view)
    view.emit('did-navigate')
    view.emit('did-stop-loading')

    expect(focusedContents).toBe(windowContents)
    expect(windowContents.focusCalls).toBe(2)
    expect(focusEventsFor('v1')).toHaveLength(1)
  })

  it('with nothing in a hidden window focused, gives the focus back to the page that last had the keyboard', () => {
    const { windowContents, openView, sendOp, focusEventsFor, stealFocusTwice } = setup()
    const sibling = openView('sibling', 'http://localhost:3000/')
    const reloading = openView('reloading', 'http://localhost:4321/')
    sendOp('sibling', 'focus', true)
    focusedContents = undefined
    sibling.focusCalls = 0
    windowContents.focusCalls = 0

    reloading.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false, url: 'http://localhost:4321/' })
    stealFocusTwice(reloading)
    reloading.emit('did-navigate')

    expect(focusedContents).toBe(sibling)
    expect(sibling.focusCalls).toBe(2)
    expect(windowContents.focusCalls).toBe(0)
    expect(focusEventsFor('reloading')).toHaveLength(0)
  })

  it('with nothing in a hidden window focused, leaves the focus with the page when it had the keyboard', () => {
    const { windowContents, openView, sendOp, stealFocusTwice } = setup()
    const view = openView('v1')
    sendOp('v1', 'focus', true)
    focusedContents = undefined
    windowContents.focusCalls = 0

    view.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false, url: 'http://localhost:4321/' })
    stealFocusTwice(view)
    view.emit('did-navigate')

    expect(focusedContents).toBe(view)
    expect(windowContents.focusCalls).toBe(0)
  })

  it('does not interfere when the navigating view already holds focus', () => {
    const { windowContents, openView, focusEventsFor } = setup()
    const view = openView('v1')
    focusedContents = view
    windowContents.focusCalls = 0

    view.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false, url: 'http://localhost:4321/' })
    view.emit('focus')
    view.emit('did-navigate')

    expect(focusedContents).toBe(view)
    expect(windowContents.focusCalls).toBe(0)
    expect(focusEventsFor('v1')).toHaveLength(1)
  })
})

describe('a page opening a new window', () => {
  function setup(mayOpen: () => boolean) {
    ipcOn.clear()
    createdViews.length = 0
    openExternal.mockClear()
    const windowContents = new FakeWebContents()
    const appWindow = { browser: { isFocused: () => true, isDestroyed: () => false, contentView: { addChildView: () => {}, removeChildView: () => {} } }, contents: windowContents, views: new Map(), takeKey: () => false }
    const asked: string[] = []
    serveWebViews({
      windowOf: (c) => (c === (windowContents as unknown) ? (appWindow as never) : undefined),
      linkOf: () => undefined,
      sites: { drop: () => {} } as never,
      apps: { request: (_view: unknown, to: string) => { asked.push(to) }, drop: () => {} } as never,
      pages: { add: () => ({ placedChanged: () => {}, close: () => {}, inUse: () => false, mayOpen, access: () => ({ allowed: true }) }), capturer: () => {}, opener: () => {} } as never,
      back: () => undefined,
    })
    const open = (partition: 'browser' | 'artifact', url: string) => {
      ipcOn.get(CHANNEL.viewOpen)!({ sender: windowContents }, 'v', url, partition, { machine: 'local', thread: 't', pane: 'p' }, 'local')
      const contents = createdViews[0]!.webContents
      contents.url = url
      return contents
    }
    const windows = () => windowContents.sent.map((m) => (m.payload as { event: WebViewEvent }).event).filter((e) => e.type === 'openWindow')
    return { open, windows, asked }
  }

  it('leaves a web page to its pane, where it is, and never to the user’s browser', () => {
    const { open, windows, asked } = setup(() => true)
    const page = open('browser', 'https://example.com/')
    expect(page.windowOpen!({ url: 'https://example.com/next' })).toEqual({ action: 'deny' })
    expect(windows()).toEqual([{ type: 'openWindow', url: 'https://example.com/next' }])
    expect(page.url).toBe('https://example.com/')
    for (const url of ['mailto:me@example.com', 'file:///etc/passwd', 'javascript:alert(1)']) expect(page.windowOpen!({ url })).toEqual({ action: 'deny' })
    expect(asked).toEqual(['mailto:me@example.com', 'file:///etc/passwd', 'javascript:alert(1)'])
    expect(windows()).toHaveLength(1)
    expect(openExternal).not.toHaveBeenCalled()
  })

  it("opens none for the agent, and an artifact's own file in its place", () => {
    const { open, windows } = setup(() => false)
    const page = open('artifact', 'superego-artifact://local/t/a.html')
    page.windowOpen!({ url: 'superego-artifact://local/t/b.html' })
    expect(page.url).toBe('superego-artifact://local/t/b.html')
    page.windowOpen!({ url: 'https://example.com/' })
    expect(windows()).toEqual([])
    expect(openExternal).not.toHaveBeenCalled()
  })
})

describe('a page opening a link in an app', () => {
  const VERIFY = 'com-okta-authenticator://login?t=1'
  function setup() {
    ipcOn.clear()
    permissionHandlers.clear()
    createdViews.length = 0
    const windowContents = new FakeWebContents()
    const appWindow = { browser: { isDestroyed: () => false, contentView: { addChildView: () => {}, removeChildView: () => {} } }, contents: windowContents, views: new Map(), takeKey: () => false }
    const opened: string[] = []
    const kept: unknown[] = []
    const apps = createOutsideApps<OpeningView>({
      store: { load: () => ({}), save: (value) => { kept.push(value) } },
      open: async (url) => { opened.push(url) }, appFor: (url) => url.startsWith('com-okta') ? 'Okta Verify' : undefined,
      asking: (view, ask) => view.opening(ask), refused: (view, scheme, why) => view.refusedOpen(scheme, why),
    })
    serveWebViews({
      windowOf: (c) => (c === (windowContents as unknown) ? (appWindow as never) : undefined),
      linkOf: () => undefined,
      sites: { request: () => {}, check: () => false, answer: () => {}, drop: () => {} } as never,
      apps,
      pages: { add: () => undefined, capturer: () => {}, opener: () => {}, hold: () => {}, release: () => {} } as never,
      back: () => undefined,
    })
    const openView = (id: string, machine = 'local', url = 'https://acme.okta.com/signin') => {
      const before = createdViews.length
      ipcOn.get(CHANNEL.viewOpen)!({ sender: windowContents }, id, url, 'browser', null, machine)
      const contents = createdViews[before]!.webContents
      contents.url = url
      return contents
    }
    const sendOp = (id: string, op: string, ...args: unknown[]) => ipcOn.get(CHANNEL.view)!({ sender: windowContents }, id, op, ...args)
    const events = (id: string) => windowContents.sent.filter((m) => m.channel === CHANNEL.viewEvent)
      .map((m) => m.payload as { id: string; event: WebViewEvent }).filter((p) => p.id === id).map((p) => p.event)
    const lastState = (id: string) => events(id).filter((e) => e.type === 'state').at(-1) as Extract<WebViewEvent, { type: 'state' }> | undefined
    return { openView, sendOp, events, lastState, opened, kept }
  }

  it('asks in its pane as the page goes there; Open opens it once, Cancel not at all', () => {
    const { openView, sendOp, lastState, opened } = setup()
    const page = openView('v')
    const event = { preventDefault: vi.fn() }
    page.emit('will-navigate', event, VERIFY)
    expect(event.preventDefault).toHaveBeenCalled()
    expect(lastState('v')?.state.open).toEqual({ url: VERIFY, scheme: 'com-okta-authenticator:', origin: 'https://acme.okta.com', app: 'Okta Verify' })
    expect(opened).toEqual([])
    sendOp('v', 'answerOpen', 'open')
    sendOp('v', 'answerOpen', 'open')
    expect(opened).toEqual([VERIFY])
    expect(lastState('v')?.state.open).toBeUndefined()
    // A frame going there (Electron's openExternal permission), and a window opened there: asked too, refused to Electron.
    const callback = vi.fn()
    permissionHandlers.get('persist:browser')!(page, 'openExternal', callback, { externalURL: 'mailto:help@okta.com', requestingUrl: 'https://login.okta.com/frame' })
    expect(callback).toHaveBeenCalledWith(false)
    expect(lastState('v')?.state.open).toEqual({ url: 'mailto:help@okta.com', scheme: 'mailto:', origin: 'https://login.okta.com' })
    sendOp('v', 'answerOpen', 'cancel')
    expect(page.windowOpen!({ url: 'zoommtg://zoom.us/j/1' })).toEqual({ action: 'deny' })
    expect(lastState('v')?.state.open?.scheme).toBe('zoommtg:')
    sendOp('v', 'answerOpen', 'cancel')
    expect(opened).toEqual([VERIFY])
  })

  it('opens it without asking from then on for the site, on Always', () => {
    const { openView, sendOp, lastState, opened, kept } = setup()
    const page = openView('v')
    page.emit('will-navigate', { preventDefault: () => {} }, VERIFY)
    sendOp('v', 'answerOpen', 'always')
    expect(kept).toEqual([{ 'https://acme.okta.com': ['com-okta-authenticator:'] }])
    page.emit('will-navigate', { preventDefault: () => {} }, 'com-okta-authenticator://login?t=2')
    expect(opened).toEqual([VERIFY, 'com-okta-authenticator://login?t=2'])
    expect(lastState('v')?.state.open).toBeUndefined()
  })

  it("refuses a page of another machine's thread, saying it's that machine's app, and what no page opens", () => {
    const { openView, events, opened } = setup()
    const page = openView('r', 'workbox')
    page.emit('will-navigate', { preventDefault: () => {} }, VERIFY)
    expect(events('r')).toContainEqual({ type: 'refusedOpen', scheme: 'com-okta-authenticator:', why: 'elsewhere' })
    const here = openView('h')
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    here.emit('will-navigate', { preventDefault: () => {} }, 'file:///Applications/Calculator.app')
    logged.mockRestore()
    expect(events('h')).toContainEqual({ type: 'refusedOpen', scheme: 'file:', why: 'unsafe' })
    expect(events('r').some((e) => e.type === 'state' && e.state.open)).toBe(false)
    expect(opened).toEqual([])
  })

  it('drops the ask as the page goes elsewhere, not as it goes to the app', () => {
    const { openView, lastState } = setup()
    const page = openView('v')
    page.emit('will-navigate', { preventDefault: () => {} }, VERIFY)
    page.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false, url: VERIFY, initiator: {} })
    expect(lastState('v')?.state.open?.url).toBe(VERIFY)
    page.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false, url: 'https://acme.okta.com/next', initiator: {} })
    expect(lastState('v')?.state.open).toBeUndefined()
  })
})

describe('a page the agent drives', () => {
  const pane = { machine: 'local', thread: 't', pane: 'p' }
  const look = { accent: 'rgb(2, 87, 207)', text: 'rgb(255, 255, 255)', narrow: false, tight: false }
  const rect = { x: 100, y: 50, width: 600, height: 400, controls: look }
  function setup() {
    ipcOn.clear()
    createdViews.length = 0
    app.removeAllListeners()
    const windows = [0, 1].map(() => ({ browser: { isFocused: () => true, isDestroyed: () => false, contentView: contentView() }, contents: new FakeWebContents(), views: new Map<string, { close(): void }>(), takeKey: () => false }))
    let hosted: import('../src/main/pages.ts').HostedPage | undefined
    const did: string[] = []
    serveWebViews({
      windowOf: (c) => windows.find((w) => w.contents === (c as unknown)) as never,
      linkOf: () => undefined,
      sites: { drop: () => {} } as never,
      apps: { drop: () => {} } as never,
      pages: {
        add: (page: typeof hosted) => { hosted = page; return { placedChanged: () => {}, close: () => {}, inUse: () => false, input: () => {}, take: () => did.push('take'), handBack: () => did.push('handBack'), access: () => ({ site: 'example.com', allowed: true }) } },
        capturer: () => {}, opener: () => {},
      } as never,
      back: () => undefined,
    })
    const open = (w: number, id: string) => ipcOn.get(CHANNEL.viewOpen)!({ sender: windows[w]!.contents }, id, 'https://example.com/', 'browser', pane, 'local')
    const op = (w: number, id: string, name: string, ...args: unknown[]) => ipcOn.get(CHANNEL.view)!({ sender: windows[w]!.contents }, id, name, ...args)
    const events = (w: number, id: string) => windows[w]!.contents.sent.map((m) => m.payload as { id: string; event: WebViewEvent }).filter((p) => p.id === id).map((p) => p.event)
    const drive = (by: 'agent' | 'user' | null) => hosted!.tell({ type: 'driving', driving: by && { by } })
    /** The controls' view, and what its preload says. */
    const controls = () => createdViews.filter((v) => v.webContents.url.startsWith('data:') && !v.webContents.destroyed)
    const say = (view: FakeWebContentsView, ...args: unknown[]) => ipcOn.get(DRIVING_CONTROLS)!({ sender: view.webContents, senderFrame: view.webContents.mainFrame }, ...args)
    const ready = () => { const [view] = controls(); say(view!, 'ready'); say(view!, 'size', 263.6, 38); return view! }
    const shoot = (clip?: { width: number; height: number }) => hosted!.screenshot(clip ? { clip: { x: 0, y: 0, scale: 1, ...clip } } : {})
    return { windows, open, op, events, drive, shoot, controls, say, ready, did, access: (allowed: boolean) => hosted!.access!({ site: 'example.com', allowed }) }
  }

  it('is laid out where its pane has it now, however a screenshot of it ends', async () => {
    const { open, op, shoot } = setup()
    open(0, 'v')
    const contents = createdViews[0]!.webContents
    const clip = { width: 50, height: 40 }
    const placed = vi.spyOn(createdViews[0]!, 'setBounds')
    const taking = (n: number) => vi.waitFor(() => expect(contents.shots).toHaveLength(n))
    op(0, 'v', 'place', rect, true)
    // Nothing moved: nothing to put right, so the page hears no resize.
    let shot = shoot(clip)
    await taking(1)
    contents.shots[0]!.answer()
    await expect(shot).resolves.toEqual({ data: 'AAAA' })
    expect(placed).toHaveBeenCalledTimes(1)
    // Its pane grew meanwhile.
    shot = shoot(clip)
    await taking(2)
    op(0, 'v', 'place', { ...rect, height: 463 }, true)
    contents.shots[1]!.answer()
    await shot
    expect(contents.laidOut).toEqual({ width: 600, height: 463 })
    expect(createdViews[0]!.bounds).toEqual({ x: 100, y: 50, width: 600, height: 463 })
    // Cut short, as the user takes the page.
    shot = shoot(clip)
    await taking(3)
    contents.attached = false
    contents.shots[2]!.cut()
    await expect(shot).rejects.toThrow('target closed')
    expect(contents.laidOut).toEqual({ width: 600, height: 463 })
    expect(contents.cleared).toBe(0)
    contents.attached = true
    // Never answered, as the page goes elsewhere or crashes: still attached, Chromium's told to let go of the clip's size.
    for (const [i, event] of ['did-navigate', 'render-process-gone'].entries()) {
      shot = shoot(clip)
      await taking(4 + i)
      const listeners = contents.listenerCount(event)
      contents.emit(event, {}, { reason: 'crashed', exitCode: 1 })
      await expect(shot).rejects.toThrow('The page went')
      expect(contents.laidOut).toEqual({ width: 600, height: 463 })
      expect(contents.cleared).toBe(i + 1)
      expect(contents.listenerCount(event)).toBe(listeners - 1)
    }
    // At a set size.
    op(0, 'v', 'place', { ...rect, layout: { width: 1200, height: 800 } }, true)
    shot = shoot(clip)
    await taking(6)
    contents.shots[5]!.answer()
    await shot
    expect(contents.laidOut).toEqual({ width: 1200, height: 800 })
    expect(createdViews[0]!.listenerCount('bounds-changed')).toBe(0)
  })

  it('has one screenshot taken at a time, those waiting not once it is let go of', async () => {
    const { open, op, shoot } = setup()
    open(0, 'v')
    const contents = createdViews[0]!.webContents
    const clip = { width: 50, height: 40 }
    op(0, 'v', 'place', rect, true)
    const [first, second] = [shoot(clip), shoot({ width: 20, height: 10 })]
    await vi.waitFor(() => expect(contents.shots).toHaveLength(1))
    op(0, 'v', 'place', { ...rect, height: 463 }, true)
    contents.shots[0]!.answer()
    await first
    await vi.waitFor(() => expect(contents.shots).toHaveLength(2))
    // Let go of as another waits, and held again at once.
    const waiting = shoot(clip)
    contents.debugger.emit('detach')
    contents.shots[1]!.cut()
    await expect(second).rejects.toThrow('target closed')
    await expect(waiting).rejects.toThrow('let go of')
    expect(contents.shots).toHaveLength(2)
    expect(contents.laidOut).toEqual({ width: 600, height: 463 })
    expect(contents.debugger.listenerCount('detach')).toBe(0)
    // The next is taken.
    const next = shoot(clip)
    await vi.waitFor(() => expect(contents.shots).toHaveLength(3))
    contents.shots[2]!.answer()
    await expect(next).resolves.toEqual({ data: 'AAAA' })
  })

  it('is drawn until its screenshot is answered on Linux, wherever it is, by no other screenshot', async () => {
    const { platform } = process
    vi.useFakeTimers()
    try {
      for (const on of ['linux', 'darwin']) {
        Object.defineProperty(process, 'platform', { value: on })
        const linux = on === 'linux'
        const { open, shoot } = setup()
        open(0, 'v')
        const contents = createdViews[0]!.webContents
        for (const end of ['answer', 'cut'] as const) {
          const before = contents.shots.length
          contents.watches = 0
          const shot = shoot({ width: 50, height: 40 }).catch(() => {})
          await vi.advanceTimersByTimeAsync(1000)
          expect(contents.watched).toBe(linux)
          expect(contents.watches).toBe(linux ? 11 : 0)
          expect(contents.shots).toHaveLength(before + 1)
          contents.shots.at(-1)![end]()
          await shot
          expect(contents.watched).toBe(false)
          await vi.advanceTimersByTimeAsync(1000)
          expect(contents.watched).toBe(false)
        }
      }
    } finally {
      Object.defineProperty(process, 'platform', { value: platform })
      vi.useRealTimers()
    }
  })

  it('has its controls above it, no larger than they are, only while it is shown and asks for them', () => {
    const { windows, open, op, drive, controls, ready } = setup()
    open(0, 'v')
    op(0, 'v', 'place', { ...rect, controls: undefined }, true)
    drive('agent')
    expect(controls()).toEqual([])
    op(0, 'v', 'place', rect, true)
    const view = ready()
    expect(view.visible).toBe(true)
    expect(view.bounds).toEqual({ x: 268, y: 398, width: 264, height: 38 })
    expect(windows[0]!.browser.contentView.children).toEqual([createdViews[0], view])
    // A menu over the page.
    op(0, 'v', 'place', rect, false)
    expect(view.visible).toBe(false)
    op(0, 'v', 'place', rect, true)
    expect(view.visible).toBe(true)
    // The user has it, or it's drawn nowhere (its pane minimized).
    drive('user')
    expect(controls()).toEqual([])
    drive('agent')
    ready()
    op(0, 'v', 'place', null, false)
    expect(controls()).toEqual([])
    expect(windows[0]!.browser.contentView.children).toEqual([createdViews[0]])
  })

  it('takes a press only from its controls, shown, and only as Take over or Stop', async () => {
    const { windows, open, op, events, drive, say, ready, did } = setup()
    open(0, 'v')
    op(0, 'v', 'place', rect, true)
    drive('agent')
    const view = ready()
    const page = createdViews[0]!
    say(page, 'take')
    ipcOn.get(DRIVING_CONTROLS)!({ sender: view.webContents, senderFrame: {} }, 'take')
    say(view, 'handBack')
    op(0, 'v', 'place', rect, false)
    say(view, 'take')
    expect(did).toEqual([])
    op(0, 'v', 'place', rect, true)
    say(view, 'take')
    say(view, 'stop')
    expect(did).toEqual(['take'])
    expect(events(0, 'v').filter((e) => e.type === 'stopAgent')).toHaveLength(1)
    // It never keeps the keyboard.
    view.webContents.focus()
    await vi.waitFor(() => expect(focusedContents).toBe(windows[0]!.contents))
  })

  it('goes to the window that has the page, with who uses it and whether the agent may; another can still take it', () => {
    const { windows, open, op, events, drive, controls, ready, did, access } = setup()
    open(0, 'v')
    op(0, 'v', 'place', rect, true)
    drive('agent')
    ready()
    open(1, 'w')
    op(1, 'w', 'place', rect, true)
    expect(events(1, 'w')).toEqual(expect.arrayContaining([{ type: 'driving', driving: { by: 'agent' } }, { type: 'access', access: { site: 'example.com', allowed: true } }]))
    access(false)
    for (const [w, id] of [[0, 'v'], [1, 'w']] as const) expect(events(w, id).at(-1)).toEqual({ type: 'access', access: { site: 'example.com', allowed: false } })
    op(1, 'w', 'drive', 'take')
    op(1, 'w', 'drive', 'handBack')
    expect(did).toEqual(['take', 'handBack'])
    op(1, 'w', 'claim')
    expect(controls()).toHaveLength(1)
    const view = ready()
    expect(windows[0]!.browser.contentView.children).toEqual([])
    expect(windows[1]!.browser.contentView.children).toEqual([createdViews[0], view])
    op(1, 'w', 'close')
    op(0, 'v', 'close')
    expect(controls()).toEqual([])
  })

  it('says its controls failed, once, for the window to show its own', () => {
    const { open, op, events, drive, controls, ready } = setup()
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    open(0, 'v')
    op(0, 'v', 'place', rect, true)
    drive('agent')
    ready().webContents.emit('render-process-gone', {}, { reason: 'crashed' })
    op(0, 'v', 'place', rect, false)
    expect(controls()).toEqual([])
    expect(events(0, 'v').filter((e) => e.type === 'controlsFailed')).toHaveLength(1)
    logged.mockRestore()
  })
})
