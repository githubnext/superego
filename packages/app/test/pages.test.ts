// The app's rules for a page the agent drives (main/pages.ts), against a page that answers DevTools commands as a
// scripted one would: which commands pass and with what, script only in the session's own worlds, local pages only
// (the page, the frame a click lands in or a key types into, what a screenshot shows, where the page goes itself), no
// typing into secret fields wherever the focus really is, none of the clipboard's keys, the page in the user's sight,
// what the session hears of other sites, and the user's hand on the page winning over the agent's.
import { describe, expect, it } from 'vitest'
import { PAGE_EVENTS, RpcError, type PageDrive, type PageSite, type PageOpen, type PageEvent, type RpcPeer } from '@superegotools/protocol'
import { BODY_CAP, createPages, frameAddress, masked, toMachine, type PageAddresses, type PageHandle } from '../src/main/pages.ts'
import { createPageDialogs } from '../src/main/page-dialogs.ts'
import type { PageDialog, PageDialogAnswer, WebViewEvent } from '../src/shared/bridge.ts'
import { fakePage, type Frame, type Params } from './fixtures/fake-page.ts'

/** An app serving one daemon (`page.drive`), with a pane's page in it; what the daemon hears, and what the pane is told. */
function setup(page = fakePage('http://localhost:5173/'), options: { shown?: () => boolean; platform?: NodeJS.Platform; always?: string[]; machine?: string; addresses?: PageAddresses; placed?: boolean; windowed?: boolean } = {}) {
  // The user's "Always allow", by machine (`<machine> <site>`): kept by the app, never told by a daemon.
  const always = new Set(options.always ?? [])
  let changes = 0
  const pages = createPages({
    revealMs: 120, ...(options.platform ? { platform: options.platform } : {}), sites: { always: (on, site) => always.has(`${on} ${site}`) },
    ...(options.addresses ? { addresses: options.addresses } : {}), changed: () => { changes++ },
  })
  const machine = options.machine ?? 'local'
  const told: WebViewEvent[] = []
  const heard: PageEvent[] = []
  const access: PageSite[] = []
  // The page's dialogs, as its pane draws them; what each was answered.
  const replies: PageDialogAnswer[] = []
  const dialogs = createPageDialogs({ changed: () => handle.dialogChanged() })
  const ask = (dialog: { type: PageDialog['type']; message: string; value?: string }, url = 'http://localhost:5173/') =>
    dialogs.open({ ...dialog, origin: URL.parse(url)!.origin }, url, (answer) => replies.push(answer))
  let placed = options.placed ?? true
  /** What the page was told of being drawn for the agent where no pane draws it. */
  const unseen: boolean[] = []
  const handle: PageHandle = pages.add({
    contents: page as never, pane: { machine, thread: 't1', pane: 'p1' },
    placed: () => placed, shown: options.shown ?? (() => placed), windowed: () => options.windowed ?? true, unseen: (on) => { unseen.push(on) },
    screenshot: (params) => page.debugger.sendCommand('Page.captureScreenshot', params),
    artifact: (url) => url.startsWith('superego-artifact:'), tell: (event) => told.push(event), access: (now) => access.push(now),
    dialog: () => dialogs.first(), answerDialog: (id, answer) => dialogs.answer(id, answer),
  })
  let handler: ((drive: PageDrive) => Promise<unknown>) | undefined
  const closers: (() => void)[] = []
  const peer = {
    notify: (_method: string, event: PageEvent) => { heard.push(event) },
    handle: (_method: string, fn: (drive: PageDrive) => Promise<unknown>) => { handler = fn },
    onClose: (fn: () => void) => { closers.push(fn) },
  } as unknown as RpcPeer
  pages.serve(machine, peer)
  const drive = (op: PageDrive) => handler!(op)
  const attach = (session = 's1') => drive({ op: 'attach', session, thread: 't1', pane: 'p1' })
  const send = (method: string, params?: Params, session = 's1') => drive({ op: 'send', session, method, ...(params ? { params } : {}) }) as Promise<any>
  const allow = (site: string, extra: { thread?: string } = {}) => drive({ op: 'allow', thread: extra.thread ?? 't1', site })
  return { pages, page, handle, told, heard, access, drive, attach, send, allow, always, ask, replies, dialogs, unseen, changes: () => changes, unplace: () => { placed = false; handle.placedChanged() }, place: () => { placed = true; handle.placedChanged() }, close: () => closers.forEach((fn) => fn()) }
}

const kindOf = async (work: Promise<unknown>) => {
  try { await work } catch (error) { return error instanceof RpcError ? error.kind : `not an RpcError: ${String(error)}` }
  return 'passed'
}
/** The site a refusal names, to ask the user about. */
const siteOfRefusal = async (work: Promise<unknown>) => {
  try { await work } catch (error) { return error instanceof RpcError ? error.data?.site : undefined }
  return undefined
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
    expect(await kindOf(app.send('Page.createIsolatedWorld', { frameId: 'gone', worldName: 'mine' }))).toBe('not_allowed')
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

describe('local pages, and the sites the user allowed', () => {
  it('goes only to local pages, and does nothing on a page elsewhere', async () => {
    const app = setup()
    await app.attach()
    expect(await kindOf(app.send('Page.navigate', { url: 'https://github.com/settings' }))).toBe('site_not_allowed')
    expect(await siteOfRefusal(app.send('Page.navigate', { url: 'https://gist.github.com/x' }))).toBe('github.com')
    expect(await kindOf(app.send('Page.navigate', { url: 'chrome://settings' }))).toBe('not_allowed')
    expect(await kindOf(app.send('Page.navigate', { url: 'file:///etc/passwd' }))).toBe('not_allowed')
    await app.send('Page.navigate', { url: 'http://localhost:5173/next', frameId: 'f2', transitionType: 'link' })
    expect(sentOf(app.page, 'Page.navigate')).toEqual([{ url: 'http://localhost:5173/next' }])
    app.page.handlers['Page.getNavigationHistory'] = () => ({ currentIndex: 1, entries: [{ id: 1, url: 'https://github.com/settings/tokens?new=ghp_x', title: 'Tokens', userTypedURL: 'https://github.com/settings/tokens?new=ghp_x' }, { id: 2, url: 'http://localhost:5173/', title: 'Ledger' }] })
    expect(await kindOf(app.send('Page.navigateToHistoryEntry', { entryId: 1 }))).toBe('site_not_allowed')
    // Its history says where it's been elsewhere only as far as the site.
    expect((await app.send('Page.getNavigationHistory', {})).entries[0]).toEqual({ id: 1, url: 'https://github.com', title: '', userTypedURL: 'https://github.com' })
    app.page.url = 'https://github.com/'
    expect(await kindOf(app.send('Accessibility.getFullAXTree', {}))).toBe('site_not_allowed')
    expect(await kindOf(app.send('Page.captureScreenshot', {}))).toBe('site_not_allowed')
  })

  it("doesn't attach to a page elsewhere, saying which site to ask about, even one the user opened", async () => {
    const app = setup(fakePage('https://mail.google.com/'))
    expect(await kindOf(app.attach())).toBe('site_not_allowed')
    expect(await siteOfRefusal(app.attach())).toBe('google.com')
    expect(app.page.debugger.isAttached()).toBe(false)
  })

  it('uses a site the user allowed in the thread: its pages, not another thread\'s, nor another site', async () => {
    const app = setup(fakePage('https://github.com/mikker/ledger'))
    expect(await app.drive({ op: 'site', thread: 't1', url: 'https://github.com/x' })).toEqual({ site: 'github.com', allowed: false })
    await app.allow('github.com', { thread: 't2' })
    expect(await kindOf(app.attach())).toBe('site_not_allowed')
    await app.allow('github.com')
    expect(await app.drive({ op: 'site', thread: 't1', url: 'https://api.github.com/x' })).toEqual({ site: 'github.com', allowed: true })
    expect(await kindOf(app.attach())).toBe('passed')
    expect(await kindOf(app.send('Accessibility.getFullAXTree', {}))).toBe('passed')
    expect(await kindOf(app.send('Page.navigate', { url: 'https://gist.github.com/new' }))).toBe('passed')
    expect(await siteOfRefusal(app.send('Page.navigate', { url: 'https://github.io.evil.com/' }))).toBe('evil.com')
    expect(app.handle.mayGo('https://github.com/settings')).toBe(true)
    expect(app.handle.mayGo('https://gitlab.com/')).toBe(false)
    expect(app.heard.at(-1)).toEqual({ session: 's1', method: PAGE_EVENTS.blocked, params: { what: 'navigation', url: 'https://gitlab.com', site: 'gitlab.com' } })
    // A local page needs no asking.
    expect(await app.drive({ op: 'site', thread: 't1', url: 'http://localhost:5173/' })).toEqual({ allowed: true })
  })

  it("uses a site the user allowed always for the machine's threads, in every one of them, and no other machine's", async () => {
    const app = setup(fakePage('https://linear.app/team'), { always: ['local linear.app', 'box github.com'] })
    expect(await kindOf(app.attach())).toBe('passed')
    expect(await app.drive({ op: 'site', thread: 'other', url: 'https://linear.app/' })).toEqual({ site: 'linear.app', allowed: true })
    // Another machine's always isn't this one's.
    expect(await app.drive({ op: 'site', thread: 't1', url: 'https://github.com/' })).toEqual({ site: 'github.com', allowed: false })
    // Removed in Settings: asked again.
    app.always.delete('local linear.app')
    expect(await kindOf(app.send('Accessibility.getFullAXTree', {}))).toBe('site_not_allowed')
  })

  it("lets a daemon's word reach its thread alone, never every thread nor another machine's", async () => {
    // workbox's daemon says "always": what it may say is the thread's answer, for its own thread.
    const box = setup(fakePage('https://github.com/'), { machine: 'box' })
    await box.drive({ op: 'allow', thread: 't1', site: 'github.com', always: true } as PageDrive)
    expect(box.always.size).toBe(0)
    expect(await box.drive({ op: 'site', thread: 't2', url: 'https://github.com/' })).toEqual({ site: 'github.com', allowed: false })
    expect(await box.drive({ op: 'site', thread: 't1', url: 'https://github.com/' })).toEqual({ site: 'github.com', allowed: true })
    // On this computer's threads, nothing changed: workbox's thread t1 isn't this computer's t1.
    const here = setup(fakePage('https://github.com/'))
    expect(await kindOf(here.attach())).toBe('site_not_allowed')
  })

  it('takes only a site as one, to allow', async () => {
    const app = setup()
    for (const site of ['', 'gist.github.com', 'https://github.com', 'localhost', 'a b']) expect(await kindOf(app.allow(site)), site).toBe('invalid_params')
  })

  it("keeps each shared host's names apart: one person's pages aren't another's", async () => {
    const app = setup(fakePage('https://alice.github.io/'))
    await app.allow('alice.github.io')
    expect(await kindOf(app.attach())).toBe('passed')
    expect(await siteOfRefusal(app.send('Page.navigate', { url: 'https://mallory.github.io/' }))).toBe('mallory.github.io')
  })

  it("treats a frame of another site in an allowed page as that site's: allowed only if it is", async () => {
    const app = setup(fakePage('https://github.com/'))
    await app.allow('github.com')
    await app.attach()
    app.page.handlers['Page.getFrameTree'] = () => ({ frameTree: { frame: { id: 'main', url: 'https://github.com/' }, childFrames: [{ frame: { id: 'f2', url: 'https://js.stripe.com/v3' }, childFrames: [{ frame: { id: 'f3', url: 'about:blank' } }] }] } })
    app.page.handlers['DOM.getNodeForLocation'] = () => ({ backendNodeId: 9, frameId: 'f3' })
    const click = () => app.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: 5, y: 5, button: 'left', clickCount: 1 })
    expect(await siteOfRefusal(click())).toBe('stripe.com')
    await app.allow('stripe.com')
    expect(await kindOf(click())).toBe('passed')
  })

  it('keeps the page on pages it may use while the agent has it: links, redirects, scripts, refreshes; told', async () => {
    const app = setup()
    // Nobody driving: the user's page goes anywhere.
    expect(app.handle.mayGo('https://github.com/')).toBe(true)
    await app.attach()
    expect(app.handle.mayGo('http://localhost:5173/after-redirect')).toBe(true)
    // A redirect (or a meta refresh, a script setting location) to another site: not while the agent has the page.
    expect(app.handle.mayGo('https://github.com/login/oauth/authorize?code=secret')).toBe(false)
    expect(app.heard.at(-1)).toEqual({ session: 's1', method: PAGE_EVENTS.blocked, params: { what: 'navigation', url: 'https://github.com', site: 'github.com' } })
  })

  it("opens no window for the agent; told", async () => {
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
    expect(await kindOf(click(50))).toBe('not_allowed')
    expect(await kindOf(click(10))).toBe('passed')
    // Electron knows the one frame of another site's there: its site is asked about.
    app.page.mainFrame.frames = [{ url: 'https://accounts.google.com/frame', frames: [] }]
    expect(await siteOfRefusal(click(50))).toBe('google.com')
    app.page.mainFrame.frames = []
    // A frame in its process that went elsewhere (data: in another site's, say): the point is inside it.
    app.page.handlers['Page.getFrameTree'] = () => ({ frameTree: { frame: { id: 'main', url: 'http://localhost:5173/' }, childFrames: [{ frame: { id: 'f2', url: 'https://bank.example/' }, childFrames: [{ frame: { id: 'f3', url: 'about:blank' } }] }] } })
    app.page.handlers['DOM.getNodeForLocation'] = () => ({ backendNodeId: 9, frameId: 'f3' })
    expect(await kindOf(click(70))).toBe('site_not_allowed')
    // A blank frame of another site's frame is that site's.
    expect(await siteOfRefusal(click(70))).toBe('bank.example')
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
    expect(await siteOfRefusal(app.send('Page.captureScreenshot', { format: 'jpeg', captureBeyondViewport: true, clip: { x: 0, y: 0, width: 800, height: 3000, scale: 1 } }))).toBe('google.com')
    expect(await kindOf(app.send('Page.captureScreenshot', { format: 'jpeg', clip: { x: 0, y: 0, width: 100, height: 100, scale: 1 } }))).toBe('passed')
    app.page.handlers['DOM.getContentQuads'] = () => ({ quads: [[100, 100, 400, 100, 400, 300, 100, 300]] })
    expect(await kindOf(app.send('Page.captureScreenshot', { format: 'jpeg' }))).toBe('site_not_allowed')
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
    expect(await kindOf(app.send('Input.insertText', { text: 'hunter2' }))).toBe('not_allowed')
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
  it('brings the page into view to act in it, and uses it out of sight when it stays covered, as it would hidden', async () => {
    let shown = false
    const app = setup(undefined, { shown: () => shown })
    await app.attach()
    // Reading needs no sight.
    expect(await kindOf(app.send('Accessibility.getFullAXTree', {}))).toBe('passed')
    // Asked into sight, it comes.
    setTimeout(() => { shown = true }, 40)
    expect(await kindOf(app.send('Input.insertText', { text: 'x' }))).toBe('passed')
    expect(app.told.filter((e) => e.type === 'reveal')).toHaveLength(1)
    // Covered (something of the window's over it) and not coming: used out of sight, asked no more while it stays so.
    shown = false
    expect(await kindOf(app.send('Input.insertText', { text: 'y' }))).toBe('passed')
    expect(await kindOf(app.send('Input.insertText', { text: 'z' }))).toBe('passed')
    expect(app.told.filter((e) => e.type === 'reveal')).toHaveLength(2)
    // In sight again, then covered again: asked again.
    shown = true
    app.place()
    shown = false
    expect(await kindOf(app.send('Input.insertText', { text: 'w' }))).toBe('passed')
    expect(app.told.filter((e) => e.type === 'reveal')).toHaveLength(3)
  })

  it('uses a page no window draws out of sight, drawn for the agent there, and says so as that changes', async () => {
    const app = setup()
    expect(await app.attach()).toEqual({ url: 'http://localhost:5173/', title: 'Ledger' })
    expect(app.pages.unseen()).toEqual([])
    // Its thread left (or its window closed): drawn for the agent where nobody sees it, the session and the app told.
    app.unplace()
    expect(app.unseen).toEqual([true])
    expect(app.heard).toContainEqual({ session: 's1', method: PAGE_EVENTS.seen, params: { unseen: true } })
    expect(app.pages.unseen()).toEqual([{ machine: 'local', thread: 't1', pane: 'p1' }])
    expect(app.changes()).toBe(1)
    // Acting there: its pane asked to come forward once (it may be behind another in the thread shown); not coming,
    // the page is used out of sight, and not asked again while it stays so.
    expect(await kindOf(app.send('Input.insertText', { text: 'x' }))).toBe('passed')
    expect(await kindOf(app.send('Input.insertText', { text: 'y' }))).toBe('passed')
    expect(app.told.filter((e) => e.type === 'reveal')).toHaveLength(1)
    // A window shows it again: in sight, as before.
    app.place()
    expect(app.heard).toContainEqual({ session: 's1', method: PAGE_EVENTS.seen, params: { unseen: false } })
    expect(app.pages.unseen()).toEqual([])
    app.unplace()
    await app.drive({ op: 'detach', session: 's1' })
    // Let go of: no longer drawn for the agent, nor listed.
    expect(app.unseen.at(-1)).toBe(false)
    expect(app.pages.unseen()).toEqual([])
  })

  it('attaches to a page no window draws, unseen from the start; in no window, nothing to bring forward', async () => {
    const app = setup(undefined, { placed: false, windowed: false })
    expect(await app.attach()).toEqual({ url: 'http://localhost:5173/', title: 'Ledger', unseen: true })
    expect(app.unseen).toEqual([true])
    expect(app.pages.unseen()).toHaveLength(1)
    expect(await kindOf(app.send('Input.insertText', { text: 'x' }))).toBe('passed')
    expect(app.told.some((e) => e.type === 'reveal')).toBe(false)
  })

  it('brings forward a pane its window has but doesn\'t draw (behind another), rather than using it unseen', async () => {
    const app = setup()
    await app.attach()
    app.unplace()
    // Asked to come forward, it does: in sight, as before.
    const reveal = new Promise<void>((resolve) => setTimeout(() => { app.place(); resolve() }, 30))
    expect(await kindOf(app.send('Input.insertText', { text: 'x' }))).toBe('passed')
    await reveal
    expect(app.told.some((e) => e.type === 'reveal')).toBe(true)
    expect(app.pages.unseen()).toEqual([])
  })
})

describe('the app quitting', () => {
  it('ends every session saying the app quit, not that the daemon went', async () => {
    const app = setup()
    await app.attach()
    app.pages.quitting()
    expect(app.heard.at(-1)).toEqual({ session: 's1', method: PAGE_EVENTS.detached, params: { reason: 'The app quit.' } })
    app.close()
    expect(app.heard.filter((e) => e.method === PAGE_EVENTS.detached)).toHaveLength(1)
  })
})

describe('which app, and a page where none is', () => {
  it('says whether it has the pane\'s page: shown, drawn, kept or not at all', async () => {
    let shown = true
    const app = setup(undefined, { shown: () => shown })
    const find = (pane = 'p1') => app.drive({ op: 'find', thread: 't1', pane })
    expect(await find()).toEqual({ page: 'shown' })
    shown = false
    expect(await find()).toEqual({ page: 'drawn' })
    app.unplace()
    expect(await find()).toEqual({ page: 'kept' })
    expect(await find('p2')).toEqual({ page: 'none' })
  })

  it('opens a pane\'s page where it has none, at the pane\'s address, only one the agent may use', async () => {
    const app = setup()
    const opened: [string, string, string][] = []
    app.pages.opener(async (pane, url, partition) => { opened.push([pane.pane, url, partition]) })
    const attach = (pane: string, open?: PageOpen) =>
      app.drive({ op: 'attach', session: `s-${pane}`, thread: 't1', pane, ...(open ? { open } : {}) })
    // Nothing to open from.
    expect(await kindOf(attach('p2'))).toBe('no_page')
    // Another site, not allowed: not opened at all, the site to ask about said.
    expect(await siteOfRefusal(attach('p2', { url: 'https://github.com/x' }))).toBe('github.com')
    expect(opened).toEqual([])
    // Opened (the opener registers nothing here, so it's still not found), at the address, a file's, or blank.
    expect(await kindOf(attach('p2', { url: 'http://localhost:3000/' }))).toBe('no_page')
    await attach('p3', { path: 'out/report.html' }).catch(() => {})
    await attach('p4', {}).catch(() => {})
    // Another thread's file (a lane's worktree), served from that thread's folder.
    await attach('p5', { path: 'mock/index.html', thread: 't2' }).catch(() => {})
    expect(opened).toEqual([
      ['p2', 'http://localhost:3000/', 'browser'],
      ['p3', 'superego-artifact://local/t1/out/report.html', 'artifact'],
      ['p4', 'about:blank', 'browser'],
      ['p5', 'superego-artifact://local/t2/mock/index.html', 'artifact'],
    ])
    // One it has is used as it is, not opened again.
    await attach('p1', { url: 'http://localhost:3000/' })
    expect(opened).toHaveLength(4)
  })
})

describe("another machine's pages", () => {
  /** workbox's localhost:5173 forwarded here at 5174; this computer's own 8080 isn't workbox's. */
  const addresses: PageAddresses = {
    async here(machine, url) { return machine === 'box' ? url.replace('localhost:5173', 'localhost:5174') : url },
    back(machine, url) {
      if (machine !== 'box' || !/\/\/localhost:/.test(url)) return url
      return url.includes('localhost:5174') ? url.replace('localhost:5174', 'localhost:5173') : undefined
    },
    ports: (machine) => new Map(machine === 'box' ? [[5174, 5173]] : []),
  }

  it("says every address in the machine's own terms, and takes the agent's to where it loads here", async () => {
    const app = setup(fakePage('http://localhost:5174/login'), { machine: 'box', addresses })
    expect(await app.attach()).toEqual({ url: 'http://localhost:5173/login', title: 'Ledger' })
    app.page.emit('Page.frameNavigated', { frame: { id: 'main', url: 'http://localhost:5174/home' } })
    expect(app.heard.at(-1)).toMatchObject({ method: 'Page.frameNavigated', params: { frame: { url: 'http://localhost:5173/home' } } })
    await app.send('Page.navigate', { url: 'http://localhost:5173/settings' })
    expect(sentOf(app.page, 'Page.navigate').at(-1)).toEqual({ url: 'http://localhost:5174/settings' })
    app.page.handlers['Accessibility.getFullAXTree'] = () => ({ nodes: [{ name: { value: 'Docs' }, properties: [{ name: 'url', value: { value: 'http://localhost:5174/docs' } }] }] })
    expect(JSON.stringify(await app.send('Accessibility.getFullAXTree', {}))).toContain('http://localhost:5173/docs')
  })

  it("never counts this computer's own localhost as the machine's", async () => {
    const app = setup(fakePage('http://localhost:8080/'), { machine: 'box', addresses })
    const refused = await app.attach().catch((error: RpcError) => error)
    expect(refused).toMatchObject({ kind: 'not_allowed' })
    expect((refused as RpcError).message).toMatch(/not on the thread's machine/)
    // The machine's own localhost, by its own address: local to it.
    expect(await app.drive({ op: 'site', thread: 't1', url: 'http://localhost:3000/' })).toEqual({ allowed: true })
  })

  it('says only forwarded ports, in strings anywhere in a value', () => {
    const ports = new Map([[5174, 5173]])
    expect(toMachine({ a: ['see http://localhost:5174/x and //127.0.0.1:5174', 'http://localhost:9000/'], b: 1 }, ports))
      .toEqual({ a: ['see http://localhost:5173/x and //127.0.0.1:5173', 'http://localhost:9000/'], b: 1 })
    const same = { a: 'http://localhost:5174/' }
    expect(toMachine(same, new Map())).toBe(same)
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
    expect(heard.map((e) => e.method)).toEqual(['Network.requestWillBeSent', 'Network.requestWillBeSent', 'Runtime.executionContextCreated', 'Runtime.consoleAPICalled'])
    expect(heard[0]!.params).toEqual({ requestId: 'r1', type: 'Fetch', request: { url: 'https://api.github.com', method: 'GET' } })
    expect(heard[1]!.params).toEqual({ requestId: 'r2', type: 'Fetch', request: { url: 'http://localhost:5173/api?q=1', method: 'GET' } })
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

  it('tells the daemon the user handed it back, from the pane or as the daemon asked, or closed it', async () => {
    const app = setup()
    await app.attach('s1')
    app.handle.take()
    app.handle.handBack()
    expect(app.heard.slice(-2)).toEqual([{ session: 's1', method: PAGE_EVENTS.takenOver }, { session: 's1', method: PAGE_EVENTS.handedBack }])
    // Nobody's: nothing more to tell.
    app.handle.handBack()
    expect(app.heard).toHaveLength(2)
    await app.attach('s2')
    app.handle.take()
    // Another pane's, or another thread's: still the user's.
    await app.drive({ op: 'handBack', thread: 't1', pane: 'p2' })
    await app.drive({ op: 'handBack', thread: 't2', pane: 'p1' })
    expect(await kindOf(app.attach('s3'))).toBe('taken_over')
    await app.drive({ op: 'handBack', thread: 't1', pane: 'p1' })
    expect(app.heard.at(-1)).toEqual({ session: 's2', method: PAGE_EVENTS.handedBack })
    await app.attach('s3')
    app.handle.take()
    app.handle.close()
    expect(app.heard.at(-1)).toMatchObject({ session: 's3', method: PAGE_EVENTS.detached })
  })

  it('tells the pane whether the agent may use the page as it goes elsewhere, and as what the user allowed changes', async () => {
    const app = setup(fakePage(''))
    expect(app.handle.access()).toEqual({ allowed: false })
    app.page.go('https://github.com/mikker')
    app.page.go('https://gist.github.com/x')
    expect(app.access).toEqual([{ site: 'github.com', allowed: false }])
    // Another thread's yes isn't this one's.
    await app.allow('github.com', { thread: 't2' })
    expect(app.access).toHaveLength(1)
    await app.allow('github.com')
    expect(app.access.at(-1)).toEqual({ site: 'github.com', allowed: true })
    app.page.go('https://example.com/')
    expect(app.access.at(-1)).toEqual({ site: 'example.com', allowed: false })
    // Always, and forgotten in Settings.
    app.always.add('local example.com')
    app.pages.sitesChanged()
    expect(app.access.at(-1)).toEqual({ site: 'example.com', allowed: true })
    app.always.clear()
    app.pages.sitesChanged()
    expect(app.access.at(-1)).toEqual({ site: 'example.com', allowed: false })
    app.page.go('http://localhost:5173/')
    expect(app.access.at(-1)).toEqual({ allowed: true })
    expect(app.handle.access()).toEqual({ allowed: true })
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

describe("the page's own world, files, bodies, dialogs", () => {
  /** The page's own world in its main frame (context 11) and in a frame of another site's (context 12). */
  const worlds = (app: ReturnType<typeof setup>) => {
    app.page.handlers['Page.getFrameTree'] = () => ({ frameTree: { frame: { id: 'main', url: 'http://localhost:5173/' }, childFrames: [{ frame: { id: 'f2', url: 'https://bank.example/' } }] } })
    app.page.emit('Runtime.executionContextCreated', { context: { id: 11, origin: 'http://localhost:5173', name: '', auxData: { frameId: 'main', isDefault: true } } })
    app.page.emit('Runtime.executionContextCreated', { context: { id: 12, origin: 'https://bank.example', name: '', auxData: { frameId: 'f2', isDefault: true } } })
    app.page.emit('Runtime.executionContextCreated', { context: { id: 13, origin: 'http://localhost:5173', name: 'theirs', auxData: { frameId: 'main', isDefault: false } } })
  }

  it("evaluates in the page's own world for a value, with no powers beyond the page's", async () => {
    const app = setup()
    await app.attach()
    worlds(app)
    await app.send('Runtime.evaluate', { expression: 'store.getState()', contextId: 11, awaitPromise: true, includeCommandLineAPI: true, userGesture: true, allowUnsafeEvalBlockedByCSP: true, objectGroup: 'x', returnByValue: false, uniqueContextId: 'elsewhere', replMode: true })
    expect(sentOf(app.page, 'Runtime.evaluate').at(-1)).toEqual({ expression: 'store.getState()', contextId: 11, awaitPromise: true, returnByValue: true })
    // Another site's frame's world, another extension's world, none.
    expect(await kindOf(app.send('Runtime.evaluate', { expression: '1', contextId: 12 }))).toBe('site_not_allowed')
    expect(await kindOf(app.send('Runtime.evaluate', { expression: '1', contextId: 13 }))).toBe('not_allowed')
    expect(await kindOf(app.send('Runtime.evaluate', { expression: '1' }))).toBe('not_allowed')
    // Nothing to call on in it: its answer is a value.
    expect(await kindOf(app.send('Runtime.callFunctionOn', { objectId: 'focused', functionDeclaration: 'function () {}' }))).toBe('not_allowed')
    // Allowed, the other site's frame is the agent's to use, but not to run its own script in: there it could read
    // what the user typed into a password field.
    await app.allow('bank.example')
    expect(await kindOf(app.send('Runtime.evaluate', { expression: '1', contextId: 12 }))).toBe('not_allowed')
    expect(sentOf(app.page, 'Runtime.evaluate').filter((p) => p.contextId === 12)).toEqual([])
    // The page loaded anew: its worlds went.
    app.page.emit('Runtime.executionContextsCleared', {})
    expect(await kindOf(app.send('Runtime.evaluate', { expression: '1', contextId: 11 }))).toBe('not_allowed')
  })

  it("runs no script in the page's own world of a site beyond this computer, allowed or not", async () => {
    const app = setup(fakePage('https://github.com/login'))
    await app.allow('github.com')
    await app.attach()
    app.page.handlers['Page.getFrameTree'] = () => ({ frameTree: { frame: { id: 'main', url: 'https://github.com/login' }, childFrames: [{ frame: { id: 'f2', url: 'about:blank', securityOrigin: 'http://localhost:5173' } }] } })
    app.page.emit('Runtime.executionContextCreated', { context: { id: 11, origin: 'https://github.com', name: '', auxData: { frameId: 'main', isDefault: true } } })
    const error = await app.send('Runtime.evaluate', { expression: "document.querySelector('[type=password]').value", contextId: 11 }).catch((e: unknown) => e)
    expect(error).toMatchObject({ kind: 'not_allowed', message: expect.stringContaining('only on pages on this computer or its network') })
    expect(sentOf(app.page, 'Runtime.evaluate')).toEqual([])
    // Its own worlds still run the extension's script there (reading it, drawing the pointer).
    const { executionContextId } = await app.send('Page.createIsolatedWorld', { frameId: 'main', worldName: 'mine' })
    expect(await kindOf(app.send('Runtime.evaluate', { expression: 'document.title', contextId: executionContextId }))).toBe('passed')
  })

  it("judges a blank page the page went to itself by the site it was made by", async () => {
    // Its maker's origin: that site's storage and sign-ins, so its rule.
    const app = setup(fakePage('about:blank'))
    app.page.mainFrame.origin = 'https://bank.example'
    expect(await siteOfRefusal(app.attach())).toBe('bank.example')
    await app.allow('bank.example')
    expect(await kindOf(app.attach())).toBe('passed')
    // One of no origin (opened blank): nothing of anyone's.
    const blank = setup(fakePage('about:blank'))
    blank.page.mainFrame.origin = 'null'
    expect(await kindOf(blank.attach())).toBe('passed')
  })

  it('judges a frame that asks by its address: a blank one by the origin it runs as, one of none by its parent', () => {
    const bank: Frame & { parent: null } = { url: 'https://bank.example/pay', origin: 'https://bank.example', frames: [], parent: null }
    expect(frameAddress({ url: 'about:blank', origin: 'https://bank.example', frames: [], parent: { url: 'http://localhost:5173/', origin: 'http://localhost:5173', frames: [], parent: null } })).toBe('https://bank.example')
    expect(frameAddress({ url: 'data:text/html,<script>confirm(1)</script>', origin: 'null', frames: [], parent: bank })).toBe('https://bank.example/pay')
    expect(frameAddress({ url: 'about:srcdoc', origin: 'null', frames: [], parent: { url: 'about:blank', origin: 'https://bank.example', frames: [], parent: null } })).toBe('https://bank.example')
    expect(frameAddress({ url: 'about:blank', origin: 'null', frames: [], parent: null })).toBe('about:blank')
    expect(frameAddress({ url: 'http://localhost:5173/', origin: 'http://localhost:5173', frames: [], parent: null })).toBe('http://localhost:5173/')
  })

  it("doesn't let the agent answer a blank frame's dialog inside another site's frame: that's the user's", async () => {
    const app = setup()
    await app.attach()
    const inside = frameAddress({ url: 'about:blank', origin: 'https://bank.example', frames: [], parent: { url: 'https://bank.example/pay', origin: 'https://bank.example', frames: [], parent: null } })
    app.ask({ type: 'confirm', message: 'Transfer 1,000?' }, inside)
    const heard = app.heard.filter((e) => e.method === PAGE_EVENTS.dialog).map((e) => (e.params as { dialog: unknown }).dialog)
    expect(heard.at(-1)).toMatchObject({ type: 'confirm', message: '' })
    expect(await siteOfRefusal(app.drive({ op: 'answer', session: 's1', accept: true }))).toBe('bank.example')
    expect(app.replies).toEqual([])
  })

  it('puts files into a page beyond this computer only as the user said, for those files there, each time', async () => {
    const app = setup(fakePage('https://github.com/mikker/ledger/issues/new'))
    await app.allow('github.com')
    await app.attach()
    app.page.handlers['DOM.describeNode'] = (p) => ({ node: { backendNodeId: p.backendNodeId, nodeName: 'INPUT', attributes: ['type', 'file'] } })
    const put = (files: string[]) => app.send('DOM.setFileInputFiles', { files, backendNodeId: 5 })
    const refused = await put(['/w/b.png', '/w/a.csv']).catch((e: unknown) => e)
    expect(refused).toMatchObject({ kind: 'upload_not_allowed', data: { site: 'github.com', files: ['/w/b.png', '/w/a.csv'] } })
    // Said yes for other files, or another site: still not these.
    await app.drive({ op: 'upload', thread: 't1', site: 'github.com', files: ['/w/a.csv'] })
    await app.drive({ op: 'upload', thread: 't1', site: 'gitlab.com', files: ['/w/a.csv', '/w/b.png'] })
    await app.drive({ op: 'upload', thread: 't2', site: 'github.com', files: ['/w/a.csv', '/w/b.png'] })
    expect(await kindOf(put(['/w/b.png', '/w/a.csv']))).toBe('upload_not_allowed')
    await app.drive({ op: 'upload', thread: 't1', site: 'github.com', files: ['/w/a.csv', '/w/b.png'] })
    expect(await kindOf(put(['/w/b.png', '/w/a.csv']))).toBe('passed')
    // Once.
    expect(await kindOf(put(['/w/b.png', '/w/a.csv']))).toBe('upload_not_allowed')
    expect(sentOf(app.page, 'DOM.setFileInputFiles')).toHaveLength(1)
    expect(await kindOf(app.drive({ op: 'upload', thread: 't1', site: 'github.com', files: [] }))).toBe('invalid_params')
  })

  it('puts files into a local page without asking, unless a frame of another site is in it', async () => {
    const app = setup()
    await app.attach()
    app.page.handlers['DOM.describeNode'] = (p) => ({ node: { backendNodeId: p.backendNodeId, nodeName: 'INPUT', attributes: ['type', 'file'] } })
    expect(await kindOf(app.send('DOM.setFileInputFiles', { files: ['/w/a.csv'], backendNodeId: 5 }))).toBe('passed')
    app.page.mainFrame.frames = [{ url: 'about:blank', origin: 'http://localhost:5173', frames: [{ url: 'https://uploads.example/', frames: [] }] }]
    expect(await app.send('DOM.setFileInputFiles', { files: ['/w/a.csv'], backendNodeId: 5 }).catch((e: unknown) => e)).toMatchObject({ kind: 'upload_not_allowed', data: { site: 'uploads.example' } })
  })

  it('puts files only into a file field, named by its backend id', async () => {
    const app = setup()
    await app.attach()
    const put = (params: Params) => kindOf(app.send('DOM.setFileInputFiles', params))
    app.page.handlers['DOM.describeNode'] = (p) => ({ node: { backendNodeId: p.backendNodeId, nodeName: 'INPUT', attributes: p.backendNodeId === 5 ? ['type', 'file'] : ['type', 'text'] } })
    expect(await put({ files: ['/tmp/a.csv'], backendNodeId: 6 })).toBe('not_allowed')
    expect(await put({ files: ['/tmp/a.csv'], nodeId: 5 })).toBe('invalid_params')
    expect(await put({ files: [], backendNodeId: 5 })).toBe('invalid_params')
    expect(await put({ files: ['/tmp/a.csv'], backendNodeId: 5, objectId: 'other' })).toBe('passed')
    expect(sentOf(app.page, 'DOM.setFileInputFiles')).toEqual([{ files: ['/tmp/a.csv'], backendNodeId: 5 }])
  })

  it("reads a request's body only of a request to a page it may use, capped", async () => {
    const app = setup()
    await app.attach()
    app.page.emit('Network.requestWillBeSent', { requestId: 'r1', type: 'Fetch', request: { url: 'http://localhost:5173/api', method: 'GET' } })
    app.page.emit('Network.requestWillBeSent', { requestId: 'r2', type: 'Fetch', request: { url: 'https://api.github.com/user', method: 'GET' } })
    app.page.handlers['Network.getResponseBody'] = () => ({ body: 'x'.repeat(BODY_CAP + 10), base64Encoded: false })
    expect(await app.send('Network.getResponseBody', { requestId: 'r1' })).toEqual({ body: 'x'.repeat(BODY_CAP), base64Encoded: false, truncated: BODY_CAP + 10 })
    expect(await kindOf(app.send('Network.getResponseBody', { requestId: 'r2' }))).toBe('site_not_allowed')
    expect(await kindOf(app.send('Network.getResponseBody', { requestId: 'r9' }))).toBe('not_allowed')
    expect(sentOf(app.page, 'Network.getResponseBody')).toEqual([{ requestId: 'r1' }])
    // A request's own body (a sign-in's carries the password): never.
    expect(await kindOf(app.send('Network.getRequestPostData', { requestId: 'r1' }))).toBe('not_allowed')
  })

  it("masks a JSON body's secrets: a session's token, a password", async () => {
    const app = setup()
    await app.attach()
    app.page.emit('Network.requestWillBeSent', { requestId: 'r1', type: 'Fetch', request: { url: 'http://localhost:5173/api/auth/session', method: 'GET' } })
    app.page.handlers['Network.getResponseBody'] = () => ({ body: JSON.stringify({ user: { name: 'Mikkel', author: 'yes' }, accessToken: 'eyJ', session_id: 's', expires: 3, items: [{ api_key: 'k', ok: true }] }), base64Encoded: false })
    expect(JSON.parse((await app.send('Network.getResponseBody', { requestId: 'r1' })).body)).toEqual({ user: { name: 'Mikkel', author: 'yes' }, accessToken: '•••', session_id: '•••', expires: 3, items: [{ api_key: '•••', ok: true }] })
    expect(masked('<html>token</html>')).toBe('<html>token</html>')
    expect(masked('{"not": json')).toBe('{"not": json')
    expect(masked('{"a": 1}')).toBe('{"a": 1}')
  })

  it("hears a request's headers to a page it may use, but none with the user's sign-in or secrets", async () => {
    const app = setup()
    await app.attach()
    const headers = { 'Content-Type': 'application/json', Cookie: 'sid=1', Authorization: 'Bearer x', 'X-CSRF-Token': 't', 'X-Api-Key': 'k', Accept: '*/*' }
    app.page.emit('Network.requestWillBeSent', { requestId: 'r1', type: 'Fetch', request: { url: 'http://localhost:5173/api', method: 'POST', headers } })
    app.page.emit('Network.responseReceived', { requestId: 'r1', type: 'Fetch', response: { url: 'http://localhost:5173/api', status: 201, statusText: 'Created', mimeType: 'application/json', headers: { 'Set-Cookie': 'sid=2', 'Cache-Control': 'no-store' } } })
    app.page.emit('Network.requestWillBeSent', { requestId: 'r2', type: 'Fetch', request: { url: 'https://api.github.com/user', method: 'GET', headers: { Accept: '*/*' } } })
    const heard = app.heard.filter((e) => e.method.startsWith('Network.')).map((e) => e.params)
    expect(heard[0]).toMatchObject({ request: { headers: { 'Content-Type': 'application/json', Accept: '*/*' } } })
    expect(heard[1]).toMatchObject({ response: { status: 201, statusText: 'Created', headers: { 'Cache-Control': 'no-store' } } })
    expect(heard[2]).toEqual({ requestId: 'r2', type: 'Fetch', request: { url: 'https://api.github.com', method: 'GET' } })
  })

  it("hears the dialog its pane shows and answers it, but not one another site's frame asked: that's the user's", async () => {
    const app = setup()
    // One open before the agent came: heard as it attaches.
    app.ask({ type: 'confirm', message: 'Delete 3 rows?' })
    await app.attach()
    const dialogsHeard = () => app.heard.filter((e) => e.method === PAGE_EVENTS.dialog).map((e) => (e.params as { dialog: unknown }).dialog)
    expect(dialogsHeard()).toEqual([{ id: 1, type: 'confirm', message: 'Delete 3 rows?', url: 'http://localhost:5173/' }])
    await app.drive({ op: 'answer', session: 's1', accept: true, dialog: 1 })
    expect(app.replies).toEqual([{ accept: true }])
    expect(dialogsHeard().at(-1)).toBeNull()
    expect(await kindOf(app.drive({ op: 'answer', session: 's1', accept: true }))).toBe('no_dialog')
    // A prompt, answered with text.
    app.ask({ type: 'prompt', message: 'Name?', value: 'Ledger' })
    expect(dialogsHeard().at(-1)).toEqual({ id: 2, type: 'prompt', message: 'Name?', value: 'Ledger', url: 'http://localhost:5173/' })
    await app.drive({ op: 'answer', session: 's1', accept: true, value: 'Books' })
    expect(app.replies.at(-1)).toEqual({ accept: true, value: 'Books' })
    // Another site's frame's: heard without its words, and refused.
    app.ask({ type: 'confirm', message: 'Transfer 1,000?' }, 'https://bank.example/frame')
    expect(dialogsHeard().at(-1)).toEqual({ id: 3, type: 'confirm', message: '', url: 'https://bank.example' })
    expect(await siteOfRefusal(app.drive({ op: 'answer', session: 's1', accept: true }))).toBe('bank.example')
    expect(app.replies).toHaveLength(2)
    // An answer meant for one answered meanwhile isn't given to the next.
    app.dialogs.answer(3, { accept: false })
    app.ask({ type: 'confirm', message: 'Again?' })
    expect(await kindOf(app.drive({ op: 'answer', session: 's1', accept: true, dialog: 3 }))).toBe('no_dialog')
    // Taken over: only the user answers.
    app.handle.take()
    expect(await kindOf(app.drive({ op: 'answer', session: 's1', accept: true }))).toBe('detached')
  })

  it("never answers the page's dialogs through DevTools, nor tells of them that way", async () => {
    const app = setup()
    await app.attach()
    expect(await kindOf(app.send('Page.handleJavaScriptDialog', { accept: true }))).toBe('not_allowed')
    app.page.emit('Page.javascriptDialogOpening', { url: 'http://localhost:5173/', message: 'x', type: 'confirm' })
    expect(app.heard.filter((e) => e.method.startsWith('Page.javascriptDialog'))).toEqual([])
  })

  it('leaves a page asking to stay as the agent takes it elsewhere, telling it; the user is asked', async () => {
    const app = setup()
    expect(app.handle.mayLeave()).toBe(false)
    await app.attach()
    expect(app.handle.mayLeave()).toBe(true)
    expect(app.heard.at(-1)).toEqual({ session: 's1', method: PAGE_EVENTS.left, params: { url: 'http://localhost:5173/' } })
    app.handle.take()
    expect(app.handle.mayLeave()).toBe(false)
  })

  it("takes the agent's pointer off the page as its session ends: let go of, or taken over", async () => {
    const app = setup()
    await app.attach()
    await app.drive({ op: 'detach', session: 's1' })
    expect(app.page.ran).toHaveLength(1)
    expect(app.page.ran[0]).toContain('superego-agent')
    await app.attach('s2')
    app.handle.input('key')
    expect(app.page.ran).toHaveLength(2)
  })
})

/**
 * A local page with a frame run apart: `https://widget.example/inner` (frame W, session sW) under its <iframe> (node 9,
 * its content box at 100,200 in the page), holding a third site's (frame T, session sT, node 13 there, at 20,40 in W).
 * Attached to as the session starts, as Chromium reports them.
 */
function apartPage() {
  const page = fakePage('http://localhost:5173/')
  page.mainFrame.frames = [{ url: 'https://widget.example/inner', origin: 'https://widget.example', frames: [{ url: 'https://third.example/x', origin: 'https://third.example', frames: [] }] }]
  const view = { cssVisualViewport: { pageX: 0, pageY: 0, clientWidth: 800, clientHeight: 600 }, cssLayoutViewport: { pageX: 0, pageY: 0, clientWidth: 400, clientHeight: 300 } }
  const attached = (sessionId: string, targetId: string, parentFrameId: string, url: string, on?: string) =>
    page.emit('Target.attachedToTarget', { sessionId, targetInfo: { type: 'iframe', targetId, parentFrameId, url }, waitingForDebugger: false }, on)
  page.handlers['Target.setAutoAttach'] = () => { attached('sW', 'W', 'main', 'https://widget.example/inner'); return {} }
  page.handlers['Page.getLayoutMetrics'] = () => view
  page.handlers['DOM.getBoxModel'] = () => ({ model: { content: [100, 200, 500, 200, 500, 500, 100, 500] } })
  page.frameHandlers.sW = {
    'Target.setAutoAttach': () => { attached('sT', 'T', 'W', 'https://third.example/x', 'sW'); return {} },
    'Page.getFrameTree': () => ({ frameTree: { frame: { id: 'W', parentId: 'main', url: 'https://widget.example/inner', securityOrigin: 'https://widget.example' } } }),
    'Page.getLayoutMetrics': () => view,
    'Accessibility.getFullAXTree': () => ({ nodes: [] }),
    'DOM.getNodeForLocation': () => ({ backendNodeId: 10, frameId: 'W' }),
    'DOM.describeNode': () => ({ node: { backendNodeId: 10, nodeName: 'BUTTON' } }),
    'DOM.getBoxModel': () => ({ model: { content: [20, 40, 220, 40, 220, 120, 20, 120] } }),
    'Page.createIsolatedWorld': () => ({ executionContextId: 7 }),
  }
  page.frameHandlers.sT = {
    'Target.setAutoAttach': () => ({}),
    'Page.getFrameTree': () => ({ frameTree: { frame: { id: 'T', parentId: 'W', url: 'https://third.example/x', securityOrigin: 'https://third.example' } } }),
    'Page.getLayoutMetrics': () => ({ ...view, cssLayoutViewport: { pageX: 0, pageY: 0, clientWidth: 200, clientHeight: 80 } }),
  }
  return page
}
const sentTo = (page: ReturnType<typeof fakePage>, method: string, session: string) => page.sent.filter(([m, , s]) => m === method && s === session).map(([, p]) => p)

describe('frames run apart (another site\'s, in a process of their own)', () => {
  it('attaches to them as the session starts, those in them too, and lists them: another site\'s as its origin', async () => {
    const app = setup(apartPage())
    await app.attach()
    expect(sentOf(app.page, 'Target.setAutoAttach')[0]).toMatchObject({ autoAttach: true, flatten: true, waitForDebuggerOnStart: false })
    expect(sentTo(app.page, 'Target.setAutoAttach', 'sW')).toHaveLength(1)
    expect(await app.drive({ op: 'frames', session: 's1' })).toEqual([
      { frame: 'W', parent: 'main', url: 'https://widget.example', allowed: false },
      { frame: 'T', parent: 'W', url: 'https://third.example', allowed: false },
    ])
    await app.allow('widget.example')
    expect((await app.drive({ op: 'frames', session: 's1' }) as { url: string }[])[0]!.url).toBe('https://widget.example/inner')
    // Gone (loaded into the page's process, or away): not the page's to send to.
    app.page.emit('Target.detachedFromTarget', { sessionId: 'sT', targetId: 'T' }, 'sW')
    expect(await app.drive({ op: 'frames', session: 's1' })).toHaveLength(1)
    expect(await kindOf(app.drive({ op: 'send', session: 's1', method: 'Accessibility.getFullAXTree', params: {}, frame: 'T' }))).toBe('command_failed')
  })

  it("refuses one of a site the user hasn't allowed, saying which to ask about; reads it once allowed, in its own session", async () => {
    const app = setup(apartPage())
    await app.attach()
    const read = () => app.drive({ op: 'send', session: 's1', method: 'Accessibility.getFullAXTree', params: {}, frame: 'W' })
    expect(await siteOfRefusal(read())).toBe('widget.example')
    expect(sentTo(app.page, 'Accessibility.getFullAXTree', 'sW')).toHaveLength(0)
    await app.allow('widget.example')
    expect(await kindOf(read())).toBe('passed')
    expect(sentTo(app.page, 'Accessibility.getFullAXTree', 'sW')).toHaveLength(1)
    // Its third site stays refused.
    expect(await siteOfRefusal(app.drive({ op: 'send', session: 's1', method: 'Accessibility.getFullAXTree', params: {}, frame: 'T' }))).toBe('third.example')
  })

  it('sends input, navigation and screenshots to the page only', async () => {
    const app = setup(apartPage(), { always: ['local widget.example'] })
    await app.attach()
    for (const method of ['Input.insertText', 'Input.dispatchMouseEvent', 'Page.navigate', 'Page.captureScreenshot']) {
      expect(await kindOf(app.drive({ op: 'send', session: 's1', method, params: {}, frame: 'W' })), method).toBe('not_allowed')
    }
  })

  it('follows a point into the frame it lands in, placed at its <iframe>, and refuses one of a site not allowed there', async () => {
    const app = setup(apartPage())
    await app.attach()
    const click = () => app.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: 150, y: 260, button: 'left', clickCount: 1 })
    // The point lands on the <iframe>, whose frame runs apart.
    app.page.handlers['DOM.getNodeForLocation'] = () => ({ backendNodeId: 9, frameId: 'main' })
    app.page.handlers['DOM.describeNode'] = (p) => ({ node: p.backendNodeId === 9 ? { backendNodeId: 9, nodeName: 'IFRAME', frameId: 'W' } : { backendNodeId: 3, nodeName: 'DIV' } })
    expect(await siteOfRefusal(click())).toBe('widget.example')
    await app.allow('widget.example')
    expect(await kindOf(click())).toBe('passed')
    // In the frame's own view: less its <iframe>'s corner.
    expect(sentTo(app.page, 'DOM.getNodeForLocation', 'sW').at(-1)).toMatchObject({ x: 50, y: 60 })
    // There, on the <iframe> of the third site's frame (run apart again): refused, naming it.
    app.page.frameHandlers.sW!['DOM.getNodeForLocation'] = () => ({ backendNodeId: 13, frameId: 'W' })
    app.page.frameHandlers.sW!['DOM.describeNode'] = () => ({ node: { backendNodeId: 13, nodeName: 'IFRAME', frameId: 'T' } })
    expect(await siteOfRefusal(click())).toBe('third.example')
    // Allowed too: followed into it, at its corner in the frame.
    await app.allow('third.example')
    app.page.frameHandlers.sT!['DOM.getNodeForLocation'] = () => ({ backendNodeId: 4, frameId: 'T' })
    app.page.frameHandlers.sT!['DOM.describeNode'] = () => ({ node: { backendNodeId: 4, nodeName: 'BUTTON' } })
    expect(await kindOf(click())).toBe('passed')
    expect(sentTo(app.page, 'DOM.getNodeForLocation', 'sT').at(-1)).toMatchObject({ x: 30, y: 20 })
    // A frame drawn scaled (its view not its <iframe>'s size) isn't aimed into.
    app.page.frameHandlers.sW!['DOM.getBoxModel'] = () => ({ model: { content: [20, 40, 120, 40, 120, 80, 20, 80] } })
    expect(await kindOf(click())).toBe('not_allowed')
    expect(sentOf(app.page, 'Input.dispatchMouseEvent')).toHaveLength(2)
  })

  it("tells its own press in a frame run apart from the user's: its echo comes in the frame's view", async () => {
    const app = setup(apartPage(), { always: ['local widget.example'] })
    await app.attach()
    app.page.handlers['DOM.getNodeForLocation'] = () => ({ backendNodeId: 9, frameId: 'main' })
    app.page.handlers['DOM.describeNode'] = () => ({ node: { backendNodeId: 9, nodeName: 'IFRAME', frameId: 'W' } })
    await app.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: 150, y: 260, button: 'left', clickCount: 1 })
    app.handle.input('mouse', { x: 50, y: 60 })
    expect(app.heard.some((e) => e.method === PAGE_EVENTS.takenOver)).toBe(false)
    // Elsewhere in the frame: the user's.
    app.handle.input('mouse', { x: 10, y: 10 })
    expect(app.heard.some((e) => e.method === PAGE_EVENTS.takenOver)).toBe(true)
  })

  it('follows the focus into a frame run apart: no typing into a password there', async () => {
    const app = setup(apartPage(), { always: ['local widget.example'] })
    await app.attach()
    const type = () => kindOf(app.send('Input.insertText', { text: 'hunter2' }))
    app.page.handlers['DOM.describeNode'] = () => ({ node: { backendNodeId: 9, nodeName: 'IFRAME', frameId: 'W' } })
    app.page.frameHandlers.sW!['Runtime.evaluate'] = () => ({ result: { objectId: 'in-w' } })
    app.page.frameHandlers.sW!['DOM.describeNode'] = () => ({ node: { backendNodeId: 11, nodeName: 'INPUT', attributes: ['type', 'text'] } })
    expect(await type()).toBe('passed')
    // Read in a world of the app's own in the frame, its objects let go of there.
    expect(sentTo(app.page, 'Page.createIsolatedWorld', 'sW').at(-1)).toMatchObject({ frameId: 'W', worldName: 'superego-pages' })
    expect(sentTo(app.page, 'Runtime.releaseObjectGroup', 'sW')).toHaveLength(1)
    app.page.frameHandlers.sW!['DOM.describeNode'] = () => ({ node: { backendNodeId: 11, nodeName: 'INPUT', attributes: ['type', 'password'] } })
    expect(await type()).toBe('not_allowed')
    // In the third site's, not allowed: refused, naming it.
    app.page.frameHandlers.sW!['DOM.describeNode'] = () => ({ node: { backendNodeId: 13, nodeName: 'IFRAME', frameId: 'T' } })
    expect(await siteOfRefusal(app.send('Input.insertText', { text: 'hi' }))).toBe('third.example')
    expect(sentOf(app.page, 'Input.insertText')).toHaveLength(1)
  })

  it("keeps each process's worlds and objects its own", async () => {
    const app = setup(apartPage(), { always: ['local widget.example'] })
    await app.attach()
    const world = await app.drive({ op: 'send', session: 's1', method: 'Page.createIsolatedWorld', params: { frameId: 'W', worldName: 'agent' }, frame: 'W' }) as { executionContextId: number }
    expect(await kindOf(app.drive({ op: 'send', session: 's1', method: 'Runtime.evaluate', params: { expression: '1', contextId: world.executionContextId }, frame: 'W' }))).toBe('passed')
    // The same id in the page is another world, not the session's.
    expect(await kindOf(app.send('Runtime.evaluate', { expression: '1', contextId: world.executionContextId }))).toBe('not_allowed')
    // A world of the page's frame made in the frame run apart's process: not there.
    expect(await kindOf(app.drive({ op: 'send', session: 's1', method: 'Page.createIsolatedWorld', params: { frameId: 'main', worldName: 'agent' }, frame: 'W' }))).toBe('not_allowed')
    // Nor the app's own world.
    expect(await kindOf(app.drive({ op: 'send', session: 's1', method: 'Page.createIsolatedWorld', params: { frameId: 'W', worldName: 'superego-pages' }, frame: 'W' }))).toBe('not_allowed')
  })

  it("hears a frame's events said to be its, and nothing of one of a site not allowed but that it loads", async () => {
    const app = setup(apartPage())
    await app.attach()
    const log = { type: 'log', args: [{ value: 'secret thing' }], executionContextId: 3 }
    app.page.emit('Runtime.consoleAPICalled', log, 'sW')
    app.page.emit('Page.frameStoppedLoading', { frameId: 'W' }, 'sW')
    // A target the page doesn't have as a frame: nothing.
    app.page.emit('Runtime.consoleAPICalled', log, 'sX')
    expect(app.heard.map((e) => [e.method, e.frame])).toEqual([['Page.frameStoppedLoading', 'W']])
    await app.allow('widget.example')
    app.page.emit('Runtime.consoleAPICalled', log, 'sW')
    expect(app.heard.at(-1)).toMatchObject({ method: 'Runtime.consoleAPICalled', frame: 'W' })
    // Its own requests: a body read there.
    app.page.emit('Network.requestWillBeSent', { requestId: 'r1', request: { url: 'https://widget.example/api' } }, 'sW')
    expect(await kindOf(app.drive({ op: 'send', session: 's1', method: 'Network.getResponseBody', params: { requestId: 'r1' }, frame: 'W' }))).toBe('passed')
    expect(await kindOf(app.send('Network.getResponseBody', { requestId: 'r1' }))).toBe('not_allowed')
    // The DevTools target events are the app's own.
    expect(app.heard.some((e) => e.method.startsWith('Target.'))).toBe(false)
  })

  it("screenshots a frame run apart once allowed, but not where one of a site not allowed shows inside it", async () => {
    const app = setup(apartPage())
    await app.attach()
    const shot = (clip?: Record<string, number>) => app.send('Page.captureScreenshot', { format: 'jpeg', ...(clip ? { clip: { ...clip, scale: 1 } } : {}) })
    app.page.handlers['DOM.getDocument'] = () => ({ root: { backendNodeId: 1, nodeName: '#document', children: [{ backendNodeId: 9, nodeName: 'IFRAME', frameId: 'W' }] } })
    app.page.handlers['DOM.getContentQuads'] = () => ({ quads: [[100, 200, 500, 200, 500, 500, 100, 500]] })
    app.page.frameHandlers.sW!['DOM.getDocument'] = () => ({ root: { backendNodeId: 1, nodeName: '#document', children: [{ backendNodeId: 13, nodeName: 'IFRAME', frameId: 'T' }] } })
    app.page.frameHandlers.sW!['DOM.getContentQuads'] = () => ({ quads: [[20, 40, 220, 40, 220, 120, 20, 120]] })
    expect(await siteOfRefusal(shot())).toBe('widget.example')
    await app.allow('widget.example')
    // The third site's frame shows, at 120,240 in the page.
    expect(await siteOfRefusal(shot())).toBe('third.example')
    expect(await kindOf(shot({ x: 0, y: 0, width: 800, height: 230 }))).toBe('passed')
    expect(await kindOf(shot({ x: 300, y: 300, width: 100, height: 100 }))).toBe('site_not_allowed')
    await app.allow('third.example')
    expect(await kindOf(shot())).toBe('passed')
  })

  it('lets go of them with the session', async () => {
    const app = setup(apartPage(), { always: ['local widget.example'] })
    await app.attach()
    await app.drive({ op: 'detach', session: 's1' })
    await app.attach('s2')
    expect(await app.drive({ op: 'frames', session: 's2' })).toHaveLength(2)
    expect(app.page.sent.filter(([m, , session]) => m === 'Target.setAutoAttach' && session === undefined)).toHaveLength(2)
  })
})

describe('a still of a page', () => {
  /** A page for a still, as web-views.ts opens one: loading where it's told (or where `lands` says it ends up), framing `frames`. */
  function stillPage({ lands, frames = [], fails }: { lands?: string; frames?: Frame[]; fails?: string } = {}) {
    const listeners = new Map<string, Set<(...args: any[]) => void>>()
    const sent: [string, Params][] = []
    const page = {
      url: '', closed: false, mayGo: undefined as ((url: string) => boolean) | undefined, size: undefined as { width: number; height: number } | undefined,
      mainFrame: { url: '', origin: undefined as string | undefined, frames },
      getURL: () => page.url,
      on(event: string, fn: (...args: any[]) => void) { if (!listeners.has(event)) listeners.set(event, new Set()); listeners.get(event)!.add(fn) },
      off(event: string, fn: (...args: any[]) => void) { listeners.get(event)?.delete(fn) },
      loaded: [] as string[],
      async loadURL(url: string) {
        page.loaded.push(url)
        if (url === 'about:blank') { page.url = page.mainFrame.url = url; return }
        page.url = page.mainFrame.url = lands ?? url
        setTimeout(() => {
          if (fails) for (const fn of listeners.get('did-fail-load') ?? []) fn({}, -102, fails, url, true)
          else for (const fn of listeners.get('did-stop-loading') ?? []) fn()
        }, 5)
      },
      async executeJavaScriptInIsolatedWorld() { return true },
      debugger: {
        attach() {},
        async sendCommand(method: string, params: Params = {}) {
          sent.push([method, params])
          return method === 'Page.captureScreenshot' ? { data: 'iVBORw0KGgo=' } : {}
        },
      },
      sent,
    }
    return page
  }
  function capturing(page: ReturnType<typeof stillPage>, options: Parameters<typeof setup>[1] = {}) {
    const app = setup(undefined, options)
    app.pages.capturer((_machine, size, mayGo) => {
      page.size = size
      page.mayGo = mayGo
      return { contents: page as never, close: () => { page.closed = true } }
    })
    const capture = (request: Partial<Extract<PageDrive, { op: 'capture' }>> = {}) =>
      app.drive({ op: 'capture', thread: 't1', url: 'http://localhost:5173/deck?v=a', width: 800, height: 600, ...request }) as Promise<any>
    return { ...app, capture }
  }

  it('loads the address at its size and scheme, waits for it to come to rest, captures it, and lets the page go', async () => {
    const page = stillPage()
    const { capture } = capturing(page)
    expect(await capture({ scheme: 'dark', scale: 2 })).toEqual({ data: 'iVBORw0KGgo=', mimeType: 'image/png', width: 1600, height: 1200, url: 'http://localhost:5173/deck?v=a' })
    expect(page.size).toEqual({ width: 800, height: 600 })
    // A blank page first: emulation asked of a view that never loaded one never answers.
    expect(page.loaded).toEqual(['about:blank', 'http://localhost:5173/deck?v=a'])
    expect(page.sent).toEqual([
      ['Emulation.setDeviceMetricsOverride', { width: 800, height: 600, deviceScaleFactor: 2, mobile: false }],
      ['Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'dark' }] }],
      ['Page.captureScreenshot', { format: 'png' }],
    ])
    expect(page.closed).toBe(true)
    // It goes only where the agent may: local pages, not another site.
    expect(page.mayGo!('http://localhost:3000/')).toBe(true)
    expect(page.mayGo!('https://mail.example.com/')).toBe(false)
  })

  it("takes only what the agent may see in the thread: the address, where it ended up, and every frame", async () => {
    expect(await siteOfRefusal(capturing(stillPage()).capture({ url: 'https://github.com/x' }))).toBe('github.com')
    const redirected = stillPage({ lands: 'https://accounts.example.com/login' })
    expect(await siteOfRefusal(capturing(redirected).capture())).toBe('example.com')
    expect(redirected.closed).toBe(true)
    const framing = stillPage({ frames: [{ url: 'https://mail.example.com/inbox', frames: [] }] })
    expect(await siteOfRefusal(capturing(framing).capture())).toBe('example.com')
    expect(framing.sent.some(([m]) => m === 'Page.captureScreenshot')).toBe(false)
    // Allowed in the thread: taken.
    const app = capturing(stillPage({ frames: [{ url: 'https://mail.example.com/inbox', frames: [] }] }))
    await app.allow('example.com')
    expect(await kindOf(app.capture())).toBe('passed')
  })

  it("says why it can't: a page that doesn't load, a size or an address that won't do", async () => {
    const failing = stillPage({ fails: 'ERR_CONNECTION_REFUSED' })
    await expect(capturing(failing).capture()).rejects.toMatchObject({ kind: 'failed', message: "http://localhost:5173/deck?v=a didn't load: ERR_CONNECTION_REFUSED." })
    expect(failing.closed).toBe(true)
    expect(await kindOf(capturing(stillPage()).capture({ width: 0 }))).toBe('invalid_params')
    expect(await kindOf(capturing(stillPage()).capture({ url: 'file:///etc/passwd' }))).toBe('invalid_params')
    expect(await kindOf(setup().drive({ op: 'capture', thread: 't1', url: 'http://localhost:5173/', width: 10, height: 10 }))).toBe('no_page')
  })
})

describe('daemon disconnect and reconnect', () => {
  it('tells its daemon which pages the user has as it asks, and of their hand-back on that connection, whatever they took it over on', async () => {
    const app = setup()
    await app.attach('s1')
    app.handle.take()
    app.close()
    const heard: PageEvent[] = []
    let drive!: (drive: PageDrive) => Promise<unknown>
    let close!: () => void
    app.pages.serve('local', {
      notify: (_method: string, event: PageEvent) => { heard.push(event) }, handle: (_method: string, fn: typeof drive) => { drive = fn }, onClose: (fn: () => void) => { close = fn },
    } as unknown as RpcPeer)
    const theirs = { session: 's1', method: PAGE_EVENTS.takenOver, params: { machine: 'local', thread: 't1', pane: 'p1' } }
    const all = { session: '', method: PAGE_EVENTS.held, params: { machine: 'local' } }
    await drive({ op: 'held' })
    expect(heard.splice(0)).toEqual([theirs, all])
    app.heard.length = 0
    app.handle.handBack()
    expect(heard.splice(0)).toEqual([{ session: 's1', method: PAGE_EVENTS.handedBack }])
    expect(app.heard).toEqual([])
    await drive({ op: 'held' })
    expect(heard.splice(0)).toEqual([all])
    // Taken from nobody (the agent let go just then): said too. The app says whether they had it, handing it back.
    app.handle.take()
    expect(heard.at(-1)).toMatchObject({ method: PAGE_EVENTS.takenOver, params: theirs.params })
    expect(await drive({ op: 'handBack', thread: 't1', pane: 'p1' })).toBe(true)
    expect(await drive({ op: 'handBack', thread: 't1', pane: 'p1' })).toBe(false)
    // The app quits with it.
    app.handle.take()
    app.pages.quitting()
    expect(heard.at(-1)).toMatchObject({ method: PAGE_EVENTS.detached, params: { reason: 'The app quit.' } })
    close()
  })

  it('clears pending one-shot upload grants on disconnect while keeping user takeover until handBack', async () => {
    const app = setup(fakePage('https://github.com/x/issues/new'), { always: ['local github.com'] })
    app.page.handlers['DOM.describeNode'] = () => ({ node: { nodeName: 'INPUT', attributes: ['type', 'file'] } })
    await app.attach('s1')
    // Grant an upload, then disconnect before it is used; a reconnected daemon must not consume the stale grant.
    await app.drive({ op: 'upload', thread: 't1', site: 'github.com', files: ['/tmp/report.csv'] })
    app.handle.take()
    app.close()

    // Reconnect a new daemon peer on the same machine.
    let reconnectedHandler: ((drive: PageDrive) => Promise<unknown>) | undefined
    const reconnectedPeer = {
      notify: () => {},
      handle: (_method: string, fn: (drive: PageDrive) => Promise<unknown>) => { reconnectedHandler = fn },
      onClose: () => {},
    } as unknown as RpcPeer
    app.pages.serve('local', reconnectedPeer)
    const drive2 = (op: PageDrive) => reconnectedHandler!(op)

    // Takeover still holds across daemon disconnect until handBack.
    expect(await kindOf(drive2({ op: 'attach', session: 's2', thread: 't1', pane: 'p1' }))).toBe('taken_over')
    await drive2({ op: 'handBack', thread: 't1' })
    await drive2({ op: 'attach', session: 's2', thread: 't1', pane: 'p1' })

    // The pre-disconnect upload grant was cleared: upload is refused until freshly approved.
    expect(await kindOf(drive2({ op: 'send', session: 's2', method: 'DOM.setFileInputFiles', params: { backendNodeId: 5, files: ['/tmp/report.csv'] } }))).toBe('upload_not_allowed')
  })
})
