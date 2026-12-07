// A web view's rules, apart from Electron: where its page may go itself, what opens outside the app, where a file it
// saves goes, a browser's own keys in it, and keeping native focus where it was when an unfocused view navigates.
import { EventEmitter } from 'node:events'
import { describe, expect, it, vi } from 'vitest'
import { CHANNEL, type WebViewEvent } from '../src/shared/bridge.ts'

const ipcOn = new Map<string, (...args: unknown[]) => void>()
let nextContentsId = 100
let focusedContents: FakeWebContents | undefined
const createdViews: FakeWebContentsView[] = []

class FakeWebContents extends EventEmitter {
  readonly id = nextContentsId++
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
  setWindowOpenHandler() {}
  setBackgroundThrottling() {}
  setAudioMuted() {}
  enableDeviceEmulation() {}
  disableDeviceEmulation() {}
  stop() { this.loading = false }
  close() { this.destroyed = true; if (focusedContents === this) focusedContents = undefined }
  loadURL(url: string) {
    this.url = url
    return Promise.resolve()
  }
  reload() {}
  send(channel: string, payload: unknown) { this.sent.push({ channel, payload }) }
}

class FakeWebContentsView {
  readonly webContents = new FakeWebContents()
  bounds = { x: 0, y: 0, width: 0, height: 0 }
  visible = false
  constructor() { createdViews.push(this) }
  setVisible(v: boolean) { this.visible = v }
  setBackgroundColor() {}
  setBounds(b: { x: number; y: number; width: number; height: number }) { this.bounds = b }
  getBounds() { return this.bounds }
  setBorderRadius() {}
}

vi.mock('electron', () => ({
  protocol: {},
  app: { getPath: () => '/tmp', dock: undefined },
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
    fromPartition: () => ({
      setDevicePermissionHandler: () => {},
      setPermissionRequestHandler: () => {},
      setPermissionCheckHandler: () => {},
      on: () => {},
      protocol: { handle: () => {} },
      webRequest: { onBeforeRequest: () => {} },
    }),
  },
  shell: { openExternal: () => Promise.resolve(), showItemInFolder: () => {} },
  systemPreferences: { getMediaAccessStatus: () => 'granted', askForMediaAccess: () => Promise.resolve(true) },
  WebContentsView: FakeWebContentsView,
}))

vi.mock('../src/main/context-menu.ts', () => ({ attachContextMenu: () => {} }))
vi.mock('../src/main/artifacts.ts', () => ({ SCHEME: 'superego-artifact', serveArtifacts: () => {} }))

const { browserKey, mayNavigate, opensOutside, savePath, serveWebViews } = await import('../src/main/web-views.ts')

describe('a web view', () => {
  it('goes to web pages itself, and an artifact to its own files too', () => {
    expect(mayNavigate('browser', 'http://workbox:5173/')).toBe(true)
    expect(mayNavigate('browser', 'HTTPS://example.com/')).toBe(true)
    expect(mayNavigate('browser', 'about:blank')).toBe(true)
    expect(mayNavigate('browser', 'superego-artifact://local/t/page.html')).toBe(false)
    expect(mayNavigate('artifact', 'superego-artifact://local/t/page.html')).toBe(true)
    for (const url of ['file:///etc/passwd', 'mailto:me@example.com', 'javascript:alert(1)', 'chrome://gpu']) expect(mayNavigate('browser', url)).toBe(false)
  })

  it('sends the user to the browser or the mail app, and nowhere else', () => {
    expect(opensOutside('https://example.com/')).toBe(true)
    expect(opensOutside('mailto:me@example.com')).toBe(true)
    expect(opensOutside('file:///Applications/Calculator.app')).toBe(false)
    expect(opensOutside('superego-artifact://local/t/x.html')).toBe(false)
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
    ipcOn.clear()
    createdViews.length = 0
    focusedContents = undefined

    const windowContents = new FakeWebContents()
    const appWindow = {
      browser: {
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

    return { windowContents, openView, sendOp, focusEventsFor, stealFocusTwice }
  }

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
    const { windowContents, openView, sendOp, focusEventsFor, stealFocusTwice } = setup()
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
