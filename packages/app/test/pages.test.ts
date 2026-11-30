// The app's rules for a page the agent drives (main/pages.ts), against a page that answers DevTools commands as a
// scripted one would: which commands pass and with what, script only in the session's own worlds, local pages only
// (the page, the frame a click lands in or a key types into, what a screenshot shows, where the page goes itself), no
// typing into secret fields wherever the focus really is, none of the clipboard's keys, the page in the user's sight,
// what the session hears of other sites, and the user's hand on the page winning over the agent's.
import { describe, expect, it } from 'vitest'
import { PAGE_EVENTS, RpcError, type PageDrive, type PageEvent, type RpcPeer } from '@superego/protocol'
import { createPages, type PageHandle } from '../src/main/pages.ts'
import type { WebViewEvent } from '../src/shared/bridge.ts'

type Params = Record<string, any>
type Handler = (params: Params) => unknown
type Frame = { url: string; frames: Frame[] }

/** A page as Electron gives it: its URL, its frames, and its DevTools attachment answering with `handlers`. */
function fakePage(url: string, handlers: Record<string, Handler> = {}) {
  const listeners = new Map<string, Set<(...args: any[]) => void>>()
  const sent: [string, Params][] = []
  let attached = false
  const contents = {
    url,
    mainFrame: { url, frames: [] as Frame[] },
    zoom: 1,
    getURL: () => contents.url,
    getTitle: () => 'Ledger',
    isDestroyed: () => false,
    getZoomFactor: () => contents.zoom,
    debugger: {
      attaches: 0,
      isAttached: () => attached,
      attach() { if (attached) throw new Error('Debugger is already attached to the target'); attached = true; contents.debugger.attaches++ },
      detach() { attached = false },
      async sendCommand(method: string, params: Params = {}) {
        sent.push([method, params])
        const handler = handlers[method] ?? DEFAULTS[method]
        return handler ? handler(params) : {}
      },
      on(event: string, fn: (...args: any[]) => void) { if (!listeners.has(event)) listeners.set(event, new Set()); listeners.get(event)!.add(fn) },
      off(event: string, fn: (...args: any[]) => void) { listeners.get(event)?.delete(fn) },
    },
    /** The page says something (a DevTools event). */
    emit(method: string, params: Params) { for (const fn of listeners.get('message') ?? []) fn({}, method, params) },
    sent,
    handlers,
  }
  return contents
}

/** What a page answers when a test doesn't say: one frame, the focus on nothing in particular, a point on a plain element. */
const DEFAULTS: Record<string, Handler> = {
  'Page.getFrameTree': () => ({ frameTree: { frame: { id: 'main', url: 'http://localhost:5173/' } } }),
  'Page.createIsolatedWorld': (p) => ({ executionContextId: p.worldName === 'superego-pages' ? 900 : 7 }),
  'Runtime.evaluate': () => ({ result: { objectId: 'focused' } }),
  'DOM.describeNode': () => ({ node: { backendNodeId: 3, nodeName: 'INPUT', attributes: ['type', 'email'] } }),
  'DOM.getNodeForLocation': () => ({ backendNodeId: 3, frameId: 'main' }),
  'Page.getLayoutMetrics': () => ({ cssVisualViewport: { pageX: 0, pageY: 0, clientWidth: 800, clientHeight: 600 } }),
  'Page.captureScreenshot': () => ({ data: 'AAAA' }),
}

/** An app serving one daemon (`page.drive`), with a pane's page in it; what the daemon hears, and what the pane is told. */
function setup(page = fakePage('http://localhost:5173/'), options: { shown?: () => boolean; platform?: NodeJS.Platform } = {}) {
  const pages = createPages({ revealMs: 120, ...(options.platform ? { platform: options.platform } : {}) })
  const told: WebViewEvent[] = []
  const heard: PageEvent[] = []
  let placed = true
  const handle: PageHandle = pages.add({
    contents: page as never, pane: { machine: 'local', thread: 't1', pane: 'p1' },
    placed: () => placed, shown: options.shown ?? (() => placed),
    artifact: (url) => url.startsWith('superego-artifact:'), tell: (event) => told.push(event),
  })
  let handler: ((drive: PageDrive) => Promise<unknown>) | undefined
  const closers: (() => void)[] = []
  const peer = {
    notify: (_method: string, event: PageEvent) => { heard.push(event) },
    handle: (_method: string, fn: (drive: PageDrive) => Promise<unknown>) => { handler = fn },
    onClose: (fn: () => void) => { closers.push(fn) },
  } as unknown as RpcPeer
  pages.serve('local', peer)
  const drive = (op: PageDrive) => handler!(op)
  const attach = (session = 's1') => drive({ op: 'attach', session, thread: 't1', pane: 'p1' })
  const send = (method: string, params?: Params, session = 's1') => drive({ op: 'send', session, method, ...(params ? { params } : {}) }) as Promise<any>
  return { pages, page, handle, told, heard, drive, attach, send, unplace: () => { placed = false }, close: () => closers.forEach((fn) => fn()) }
}

const kindOf = async (work: Promise<unknown>) => {
  try { await work } catch (error) { return error instanceof RpcError ? error.kind : `not an RpcError: ${String(error)}` }
  return 'passed'
}
const sentOf = (page: ReturnType<typeof fakePage>, method: string) => page.sent.filter(([m]) => m === method).map(([, p]) => p)

describe('the commands a session may send', () => {
  it('passes the allow-list only', async () => {
    const app = setup()
    await app.attach()
    for (const method of ['Target.createTarget', 'Target.attachToTarget', 'Storage.getCookies', 'Network.getAllCookies', 'Page.addScriptToEvaluateOnNewDocument', 'Page.setDownloadBehavior', 'Browser.close', 'Runtime.compileScript', 'Input.imeSetComposition']) {
      expect(await kindOf(app.send(method, {})), method).toBe('not_allowed')
    }
    expect(await kindOf(app.send('Accessibility.getFullAXTree', {}))).toBe('passed')
  })

  it('runs script only in a world it made, on objects it was handed there', async () => {
    const app = setup()
    await app.attach()
    // The page's own world (no context), another context, one named another way.
    expect(await kindOf(app.send('Runtime.evaluate', { expression: '1' }))).toBe('not_allowed')
    expect(await kindOf(app.send('Runtime.evaluate', { expression: '1', contextId: 1 }))).toBe('not_allowed')
    expect(await kindOf(app.send('DOM.resolveNode', { backendNodeId: 3 }))).toBe('not_allowed')
    expect(await kindOf(app.send('Runtime.callFunctionOn', { objectId: 'theirs', functionDeclaration: 'function () {}' }))).toBe('not_allowed')
    const { executionContextId } = await app.send('Page.createIsolatedWorld', { frameId: 'main', worldName: 'mine', grantUniveralAccess: true })
    expect(sentOf(app.page, 'Page.createIsolatedWorld').at(-1)).toEqual({ frameId: 'main', worldName: 'mine' })
    app.page.handlers['Runtime.evaluate'] = () => ({ result: { objectId: 'o1' } })
    await app.send('Runtime.evaluate', { expression: 'document', contextId: executionContextId, uniqueContextId: 'elsewhere' })
    expect(sentOf(app.page, 'Runtime.evaluate').at(-1)).toEqual({ expression: 'document', contextId: executionContextId })
    // Its own object, with an argument not its own: refused; with its own: passed.
    expect(await kindOf(app.send('Runtime.callFunctionOn', { objectId: 'o1', functionDeclaration: 'function (x) {}', arguments: [{ objectId: 'theirs' }] }))).toBe('not_allowed')
    expect(await kindOf(app.send('Runtime.callFunctionOn', { objectId: 'o1', functionDeclaration: 'function (x) {}', arguments: [{ objectId: 'o1' }] }))).toBe('passed')
    // The app's own world, or one in a frame of another site's: never.
    expect(await kindOf(app.send('Page.createIsolatedWorld', { frameId: 'main', worldName: 'superego-pages' }))).toBe('not_allowed')
    app.page.handlers['Page.getFrameTree'] = () => ({ frameTree: { frame: { id: 'main', url: 'http://localhost:5173/' }, childFrames: [{ frame: { id: 'f2', url: 'about:blank' } }] } })
    expect(await kindOf(app.send('Page.createIsolatedWorld', { frameId: 'gone', worldName: 'mine' }))).toBe('not_local')
    // The document went: its worlds with it.
    app.page.emit('Runtime.executionContextsCleared', {})
    expect(await kindOf(app.send('Runtime.evaluate', { expression: '1', contextId: executionContextId }))).toBe('not_allowed')
  })

  it('reloads the page without a script in its own world', async () => {
    const app = setup()
    await app.attach()
    await app.send('Page.reload', { scriptToEvaluateOnLoad: 'steal()', ignoreCache: true })
    await app.send('Page.reload', { scriptToEvaluateOnLoad: 'steal()' })
    expect(sentOf(app.page, 'Page.reload')).toEqual([{ ignoreCache: true }, {}])
  })
})

describe('local pages only', () => {
  it('goes only to local pages, and does nothing on a page elsewhere', async () => {
    const app = setup()
    await app.attach()
    expect(await kindOf(app.send('Page.navigate', { url: 'https://github.com/settings' }))).toBe('not_local')
    await app.send('Page.navigate', { url: 'http://localhost:5173/next', frameId: 'f2', transitionType: 'link' })
    expect(sentOf(app.page, 'Page.navigate')).toEqual([{ url: 'http://localhost:5173/next' }])
    app.page.handlers['Page.getNavigationHistory'] = () => ({ currentIndex: 1, entries: [{ id: 1, url: 'https://github.com/settings/tokens?new=ghp_x', title: 'Tokens', userTypedURL: 'https://github.com/settings/tokens?new=ghp_x' }, { id: 2, url: 'http://localhost:5173/', title: 'Ledger' }] })
    expect(await kindOf(app.send('Page.navigateToHistoryEntry', { entryId: 1 }))).toBe('not_local')
    // Its history says where it's been elsewhere only as far as the site.
    expect((await app.send('Page.getNavigationHistory', {})).entries[0]).toEqual({ id: 1, url: 'https://github.com', title: '', userTypedURL: 'https://github.com' })
    app.page.url = 'https://github.com/'
    expect(await kindOf(app.send('Accessibility.getFullAXTree', {}))).toBe('not_local')
    expect(await kindOf(app.send('Page.captureScreenshot', {}))).toBe('not_local')
  })

  it("doesn't attach to a page elsewhere", async () => {
    const app = setup(fakePage('https://mail.google.com/'))
    expect(await kindOf(app.attach())).toBe('not_local')
    expect(app.page.debugger.isAttached()).toBe(false)
  })

  it('keeps the page on local pages while the agent has it: links, redirects, scripts, refreshes; told', async () => {
    const app = setup()
    // Nobody driving: the user's page goes anywhere.
    expect(app.handle.mayGo('https://github.com/')).toBe(true)
    await app.attach()
    expect(app.handle.mayGo('http://localhost:5173/after-redirect')).toBe(true)
    // A redirect (or a meta refresh, a script setting location) to another site: not while the agent has the page.
    expect(app.handle.mayGo('https://github.com/login/oauth/authorize?code=secret')).toBe(false)
    expect(app.heard.at(-1)).toEqual({ session: 's1', method: PAGE_EVENTS.blocked, params: { what: 'navigation', url: 'https://github.com' } })
  })

  it("opens no window in the user's browser for the agent; told", async () => {
    const app = setup()
    expect(app.handle.mayOpen('https://github.com/')).toBe(true)
    await app.attach()
    expect(app.handle.mayOpen('https://github.com/new?secret=1')).toBe(false)
    expect(app.handle.mayOpen('http://localhost:5173/help')).toBe(false)
    expect(app.heard.slice(-2).map((e) => e.params)).toEqual([{ what: 'window', url: 'https://github.com' }, { what: 'window', url: 'http://localhost:5173/help' }])
    // Taken over, the user's click opens it.
    app.handle.take()
    expect(app.handle.mayOpen('https://github.com/')).toBe(true)
  })

  it("won't click into a frame of another site's, in its process or apart", async () => {
    const app = setup()
    await app.attach()
    const click = (x: number) => app.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y: 10, button: 'left', clickCount: 1 })
    // Another site's frame runs apart: the point lands on its <iframe>, whose frame the page doesn't have.
    app.page.handlers['DOM.getNodeForLocation'] = (p) => ({ backendNodeId: p.x === 50 ? 40 : 3, frameId: 'main' })
    app.page.handlers['DOM.describeNode'] = (p) => ({ node: p.backendNodeId === 40 ? { backendNodeId: 40, nodeName: 'IFRAME', frameId: 'oopif' } : { backendNodeId: 3, nodeName: 'BUTTON' } })
    expect(await kindOf(click(50))).toBe('not_local')
    expect(await kindOf(click(10))).toBe('passed')
    // A frame in its process that went elsewhere (data: in another site's, say): the point is inside it.
    app.page.handlers['Page.getFrameTree'] = () => ({ frameTree: { frame: { id: 'main', url: 'http://localhost:5173/' }, childFrames: [{ frame: { id: 'f2', url: 'https://bank.example/' }, childFrames: [{ frame: { id: 'f3', url: 'about:blank' } }] }] } })
    app.page.handlers['DOM.getNodeForLocation'] = () => ({ backendNodeId: 9, frameId: 'f3' })
    expect(await kindOf(click(70))).toBe('not_local')
    expect(sentOf(app.page, 'Input.dispatchMouseEvent')).toHaveLength(1)
  })

  it('looks at the point in the document, the view scrolled', async () => {
    const app = setup()
    await app.attach()
    app.page.handlers['Page.getLayoutMetrics'] = () => ({ cssVisualViewport: { pageX: 54, pageY: 300, clientWidth: 380, clientHeight: 600 } })
    await app.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: 342, y: 191, button: 'left', clickCount: 1 })
    expect(sentOf(app.page, 'DOM.getNodeForLocation').at(-1)).toMatchObject({ x: 396, y: 491 })
  })

  it("won't screenshot a frame of another site's: refused where it shows, not where it doesn't", async () => {
    const app = setup()
    await app.attach()
    app.page.mainFrame.frames = [{ url: 'https://accounts.google.com/frame', frames: [] }]
    app.page.handlers['DOM.getDocument'] = () => ({ root: { backendNodeId: 1, nodeName: '#document', frameId: 'main', children: [{ backendNodeId: 2, nodeName: 'BODY', children: [
      { backendNodeId: 5, nodeName: 'X-HOST', shadowRoots: [{ backendNodeId: 6, nodeName: '#document-fragment', shadowRootType: 'closed', children: [{ backendNodeId: 40, nodeName: 'IFRAME', frameId: 'oopif' }] }] },
    ] }] } })
    app.page.handlers['DOM.getContentQuads'] = () => ({ quads: [[100, 1000, 400, 1000, 400, 1200, 100, 1200]] })
    // Below the viewport: the viewport's shot doesn't show it; one of the whole page, or a clip over it, would.
    expect(await kindOf(app.send('Page.captureScreenshot', { format: 'jpeg' }))).toBe('passed')
    expect(await kindOf(app.send('Page.captureScreenshot', { format: 'jpeg', captureBeyondViewport: true, clip: { x: 0, y: 0, width: 800, height: 3000, scale: 1 } }))).toBe('not_local')
    expect(await kindOf(app.send('Page.captureScreenshot', { format: 'jpeg', clip: { x: 0, y: 0, width: 100, height: 100, scale: 1 } }))).toBe('passed')
    app.page.handlers['DOM.getContentQuads'] = () => ({ quads: [[100, 100, 400, 100, 400, 300, 100, 300]] })
    expect(await kindOf(app.send('Page.captureScreenshot', { format: 'jpeg' }))).toBe('not_local')
  })
})

describe('no secrets, no clipboard', () => {
  it("sends no key that copies, cuts or pastes, on any platform, nor a command beyond the editing ones", async () => {
    const app = setup()
    await app.attach()
    const key = (params: Params) => kindOf(app.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...params }))
    expect(await key({ key: 'v', code: 'KeyV', windowsVirtualKeyCode: 86, modifiers: 4, commands: ['paste'] })).toBe('not_allowed')
    expect(await key({ key: 'v', code: 'KeyV', windowsVirtualKeyCode: 86, modifiers: 4 })).toBe('not_allowed')
    expect(await key({ key: 'v', code: 'KeyV', windowsVirtualKeyCode: 86, modifiers: 2 })).toBe('not_allowed')
    expect(await key({ key: 'V', code: 'KeyV', windowsVirtualKeyCode: 86, modifiers: 4 | 8 | 1 })).toBe('not_allowed')
    expect(await key({ key: 'c', code: 'KeyC', windowsVirtualKeyCode: 67, modifiers: 2 })).toBe('not_allowed')
    expect(await key({ key: 'x', code: 'KeyX', windowsVirtualKeyCode: 88, modifiers: 4 })).toBe('not_allowed')
    expect(await key({ key: 'Insert', code: 'Insert', windowsVirtualKeyCode: 45, modifiers: 8 })).toBe('not_allowed')
    expect(await key({ key: 'Insert', code: 'Insert', windowsVirtualKeyCode: 45, modifiers: 2 })).toBe('not_allowed')
    expect(await key({ key: 'Delete', code: 'Delete', windowsVirtualKeyCode: 46, modifiers: 8 })).toBe('not_allowed')
    expect(await key({ key: 'Paste' })).toBe('not_allowed')
    // A command that reaches the clipboard, on a key that doesn't.
    expect(await key({ key: 'a', code: 'KeyA', modifiers: 4, commands: ['selectAll', 'copy'] })).toBe('not_allowed')
    expect(await key({ key: 'Enter', commands: 'pasteAndMatchStyle' })).toBe('not_allowed')
    expect(await key({ key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65, modifiers: 4, commands: ['selectAll'] })).toBe('passed')
    expect(await key({ key: 'z', code: 'KeyZ', windowsVirtualKeyCode: 90, modifiers: 4, commands: ['undo'] })).toBe('passed')
    expect(await key({ key: 'Delete', code: 'Delete', windowsVirtualKeyCode: 46 })).toBe('passed')
    expect(sentOf(app.page, 'Input.dispatchKeyEvent')).toHaveLength(3)
  })

  it('sends no middle click on Linux, where it pastes the selection', async () => {
    const app = setup(undefined, { platform: 'linux' })
    await app.attach()
    expect(await kindOf(app.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: 5, y: 5, button: 'middle', clickCount: 1 }))).toBe('not_allowed')
  })

  it('types nowhere the focus is in a secret field, looked for through frames and shadow roots', async () => {
    const app = setup()
    await app.attach()
    const type = () => kindOf(app.send('Input.insertText', { text: 'hunter2' }))
    const keyDown = () => kindOf(app.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'h', text: 'h' }))
    // A plain field.
    expect(await type()).toBe('passed')
    // A password field, a one-time code's, a card's.
    for (const attributes of [['type', 'password'], ['autocomplete', 'one-time-code'], ['autocomplete', 'cc-number'], ['name', 'cvc']]) {
      app.page.handlers['DOM.describeNode'] = () => ({ node: { backendNodeId: 3, nodeName: 'INPUT', attributes } })
      expect(await type(), attributes.join('=')).toBe('not_allowed')
      expect(await keyDown(), attributes.join('=')).toBe('not_allowed')
    }
    // A custom element delegating its focus to a password field in its closed shadow root: the host says nothing.
    app.page.handlers['DOM.describeNode'] = (p) => ({ node: p.objectId === 'focused'
      ? { backendNodeId: 5, nodeName: 'X-PASSWORD', shadowRoots: [{ backendNodeId: 6, nodeName: '#document-fragment', shadowRootType: 'closed' }] }
      : { backendNodeId: 7, nodeName: 'INPUT', attributes: ['type', 'password'] } })
    app.page.handlers['DOM.resolveNode'] = () => ({ object: { objectId: 'shadow' } })
    app.page.handlers['Runtime.callFunctionOn'] = (p) => ({ result: p.objectId === 'shadow' ? { objectId: 'inner' } : {} })
    expect(await type()).toBe('not_allowed')
    // An input's own (user-agent) shadow root isn't followed: the field is what's focused.
    app.page.handlers['DOM.describeNode'] = () => ({ node: { backendNodeId: 5, nodeName: 'INPUT', attributes: ['type', 'text'], shadowRoots: [{ backendNodeId: 6, nodeName: '#document-fragment', shadowRootType: 'user-agent' }] } })
    expect(await type()).toBe('passed')
    // The focus in a frame of another site's (it runs apart: the page has only its <iframe>).
    app.page.handlers['DOM.describeNode'] = () => ({ node: { backendNodeId: 40, nodeName: 'IFRAME', frameId: 'oopif' } })
    expect(await type()).toBe('not_local')
    // In a frame of the page's own, at a password field there.
    app.page.handlers['Page.getFrameTree'] = () => ({ frameTree: { frame: { id: 'main', url: 'http://localhost:5173/' }, childFrames: [{ frame: { id: 'f2', url: 'http://localhost:5173/inner' } }] } })
    app.page.handlers['Runtime.evaluate'] = (p) => ({ result: { objectId: p.contextId === 901 ? 'inner' : 'focused' } })
    app.page.handlers['Page.createIsolatedWorld'] = (p) => ({ executionContextId: p.frameId === 'f2' ? 901 : 900 })
    app.page.handlers['DOM.describeNode'] = (p) => ({ node: p.objectId === 'focused' ? { backendNodeId: 40, nodeName: 'IFRAME', frameId: 'f2' } : { backendNodeId: 8, nodeName: 'INPUT', attributes: ['autocomplete', 'current-password'] } })
    expect(await type()).toBe('not_allowed')
    expect(sentOf(app.page, 'Input.insertText')).toHaveLength(2)
    // What it read with, let go of.
    expect(sentOf(app.page, 'Runtime.releaseObjectGroup').every((p) => p.objectGroup === 'superego-pages')).toBe(true)
  })
})

describe("the user's sight", () => {
  it('brings the page into view to act in it, and refuses when it stays out of sight', async () => {
    let shown = false
    const app = setup(undefined, { shown: () => shown })
    await app.attach()
    // Reading needs no sight.
    expect(await kindOf(app.send('Accessibility.getFullAXTree', {}))).toBe('passed')
    expect(await kindOf(app.send('Input.insertText', { text: 'x' }))).toBe('not_shown')
    expect(app.told).toContainEqual({ type: 'reveal' })
    setTimeout(() => { shown = true }, 40)
    expect(await kindOf(app.send('Input.insertText', { text: 'x' }))).toBe('passed')
  })

  it("refuses a page not placed in a window", async () => {
    const app = setup()
    await app.attach()
    app.unplace()
    expect(await kindOf(app.send('Accessibility.getFullAXTree', {}))).toBe('not_shown')
  })
})

describe('what the session hears', () => {
  it("hears where requests to other sites go only as far as their origin, and nothing of other sites' console", async () => {
    const app = setup()
    await app.attach()
    app.page.emit('Network.requestWillBeSent', { requestId: 'r1', type: 'Fetch', request: { url: 'https://api.github.com/user?access_token=abc', method: 'GET', headers: { Authorization: 'x' } } })
    app.page.emit('Network.requestWillBeSent', { requestId: 'r2', type: 'Fetch', request: { url: 'http://localhost:5173/api?q=1', method: 'GET', headers: { Cookie: 'x' } } })
    app.page.emit('Runtime.executionContextCreated', { context: { id: 4, origin: 'https://bank.example', name: '' } })
    app.page.emit('Runtime.executionContextCreated', { context: { id: 900, origin: 'http://localhost:5173', name: 'superego-pages' } })
    app.page.emit('Runtime.consoleAPICalled', { type: 'error', executionContextId: 4, args: [{ value: 'balance 1,000' }] })
    app.page.emit('Runtime.consoleAPICalled', { type: 'error', executionContextId: 1, args: [{ value: 'local error' }] })
    app.page.emit('Page.javascriptDialogOpening', { url: 'https://bank.example/', message: 'Your code is 123456', type: 'alert' })
    app.page.emit('Log.entryAdded', { entry: { level: 'error', text: 'from elsewhere', url: 'https://bank.example/x.js' } })
    const heard = app.heard.filter((e) => !e.method.startsWith('superego.'))
    expect(heard.map((e) => e.method)).toEqual(['Network.requestWillBeSent', 'Network.requestWillBeSent', 'Runtime.executionContextCreated', 'Runtime.consoleAPICalled', 'Page.javascriptDialogOpening'])
    expect(heard[0]!.params).toEqual({ requestId: 'r1', type: 'Fetch', request: { url: 'https://api.github.com', method: 'GET' } })
    expect(heard[1]!.params).toEqual({ requestId: 'r2', type: 'Fetch', request: { url: 'http://localhost:5173/api?q=1', method: 'GET' } })
    expect(heard[4]!.params).toMatchObject({ url: 'https://bank.example', message: '' })
  })

  it('hears only that the page loads while it is elsewhere', async () => {
    const app = setup()
    await app.attach()
    app.page.url = 'https://github.com/settings'
    app.page.emit('Page.frameNavigated', { frame: { id: 'main', url: 'https://github.com/settings?tab=tokens', urlFragment: '#new' } })
    app.page.emit('Runtime.consoleAPICalled', { type: 'error', executionContextId: 1, args: [{ value: 'secret' }] })
    app.page.emit('Network.requestWillBeSent', { requestId: 'r1', request: { url: 'https://github.com/x' } })
    expect(app.heard.map((e) => [e.method, e.params])).toEqual([['Page.frameNavigated', { frame: { id: 'main', url: 'https://github.com' } }]])
  })
})

describe('who has the page', () => {
  it("is the user's from their click, even while the agent's own click hangs", async () => {
    const app = setup()
    let answer: (() => void) | undefined
    app.page.handlers['Input.dispatchMouseEvent'] = (p) => p.type === 'mousePressed' ? new Promise<object>((resolve) => { answer = () => resolve({}) }) : {}
    await app.attach()
    const pressing = app.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: 60, y: 40, button: 'left', clickCount: 1 })
    await new Promise((resolve) => setTimeout(resolve, 10))
    // Its own press, coming back: still the agent's.
    app.handle.input('mouse', { x: 60, y: 40 })
    expect(app.told.at(-1)).toEqual({ type: 'driving', driving: { by: 'agent' } })
    // The user's, elsewhere, while the agent's hangs: theirs.
    app.handle.input('mouse', { x: 300, y: 200 })
    expect(app.told.at(-1)).toEqual({ type: 'driving', driving: { by: 'user' } })
    expect(app.heard.at(-1)).toEqual({ session: 's1', method: PAGE_EVENTS.takenOver })
    answer!()
    await pressing.catch(() => {})
    expect(await kindOf(app.send('Accessibility.getFullAXTree', {}))).toBe('detached')
    expect(await kindOf(app.attach('s2'))).toBe('taken_over')
    app.handle.handBack()
    expect(await kindOf(app.attach('s2'))).toBe('passed')
  })

  it('tells its own press apart at the page\'s zoom', async () => {
    const app = setup()
    app.page.zoom = 2
    await app.attach()
    await app.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: 60, y: 40, button: 'left', clickCount: 1 })
    app.handle.input('mouse', { x: 120, y: 80 })
    expect(app.told.at(-1)).toEqual({ type: 'driving', driving: { by: 'agent' } })
  })

  it("is the user's from a key, or the toolbar", async () => {
    for (const kind of ['key', 'toolbar'] as const) {
      const app = setup()
      await app.attach()
      app.handle.input(kind)
      expect(app.told.at(-1), kind).toEqual({ type: 'driving', driving: { by: 'user' } })
      expect(await kindOf(app.send('Accessibility.getFullAXTree', {}))).toBe('detached')
    }
  })

  it('is nobody\'s to take while no session has it', async () => {
    const app = setup()
    app.handle.input('key')
    app.handle.input('toolbar')
    expect(app.told).toEqual([])
  })

  it('holds one attachment between the session and a still, and lets go once both have', async () => {
    const app = setup()
    await app.attach()
    app.pages.hold(app.page as never)
    app.pages.release(app.page as never)
    expect(app.page.debugger.isAttached()).toBe(true)
    await app.drive({ op: 'detach', session: 's1' })
    expect(app.page.debugger.isAttached()).toBe(false)
    expect(app.page.debugger.attaches).toBe(1)
  })

  it("doesn't count a hold whose attaching failed", async () => {
    const app = setup()
    app.page.debugger.attach = () => { throw new Error('Debugger is already attached to the target') }
    expect(() => app.pages.hold(app.page as never)).toThrow()
    // Not held: a still that does attach lets go of it again.
    app.page.debugger.attach = function () { (this as any).isAttached = () => true }
    app.page.debugger.detach = function () { (this as any).isAttached = () => false }
    app.pages.hold(app.page as never)
    app.pages.release(app.page as never)
    expect(app.page.debugger.isAttached()).toBe(false)
  })

  it('ends a session another takes, or whose daemon goes', async () => {
    const app = setup()
    await app.attach('s1')
    await app.attach('s2')
    expect(app.heard.at(-1)).toMatchObject({ session: 's1', method: PAGE_EVENTS.detached })
    expect(await kindOf(app.send('Accessibility.getFullAXTree', {}, 's1'))).toBe('detached')
    app.close()
    expect(app.heard.at(-1)).toMatchObject({ session: 's2', method: PAGE_EVENTS.detached, params: { reason: 'The daemon went.' } })
  })
})
