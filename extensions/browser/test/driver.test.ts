// A Driver over a page that answers DevTools commands as a scripted page would: a click checks nothing covers the
// element, then clicks its centre and says what changed; typing refuses a password; a ref the page didn't give, or
// gave before it went elsewhere, says to read it again.
import { expect, it } from 'vitest'
import type { Json } from '@superegotools/protocol'
import { PAGE_EVENTS, RpcError } from '@superegotools/protocol'
import { Driver, UNTRUSTED, type DrivenPage } from '../src/driver.ts'
import type { AXNode } from '../src/snapshot.ts'

const ax = (nodes: [number, string, string][]): AXNode[] => [
  { nodeId: 'root', role: { value: 'RootWebArea' }, name: { value: 'Ledger' }, backendDOMNodeId: 1, childIds: nodes.map(([id]) => String(id)) },
  ...nodes.map(([id, role, name]): AXNode => ({ nodeId: String(id), parentId: 'root', role: { value: role }, name: { value: name }, backendDOMNodeId: id, properties: [{ name: 'focusable', value: { value: true } }] })),
]

function fakePage(handlers: Record<string, (params: Record<string, any>) => unknown>) {
  const sent: [string, Record<string, any>][] = []
  const answers: { accept: boolean; value?: string; dialog?: number }[] = []
  const listeners = new Map<string, ((params: Json | undefined) => void)[]>()
  const abort = new AbortController()
  const page: DrivenPage & { sent: typeof sent; emit(method: string, params: Json): void } = {
    host: 'mac', page: { url: 'http://localhost:5173/login', title: 'Sign in' }, signal: abort.signal, sent,
    async send<T>(method: string, params?: Json) {
      sent.push([method, (params ?? {}) as Record<string, any>])
      const handler = handlers[method]
      return (handler ? handler((params ?? {}) as Record<string, any>) : {}) as T
    },
    on(method, listener) { listeners.set(method, [...listeners.get(method) ?? [], listener]); return () => {} },
    async answer(answer) { sent.push(['answer', answer as Record<string, any>]); answers.push(answer) },
    async frames() { return [] },
    async detach() { abort.abort() },
    emit(method, params) { for (const l of listeners.get(method) ?? []) l(params) },
  }
  return page
}

const common = (tree: () => AXNode[], hit: () => number) => ({
  'Accessibility.getFullAXTree': () => ({ nodes: tree() }),
  'DOM.getContentQuads': () => ({ quads: [[10, 20, 110, 20, 110, 60, 10, 60]] }),
  'DOM.getNodeForLocation': () => ({ backendNodeId: hit() }),
  'Page.getFrameTree': () => ({ frameTree: { frame: { id: 'main' } } }),
  'Page.createIsolatedWorld': () => ({ executionContextId: 7 }),
  'Runtime.evaluate': () => ({ result: { value: undefined } }),
  'Page.getLayoutMetrics': () => ({ cssVisualViewport: { pageX: 0, pageY: 0, clientWidth: 800, clientHeight: 600 } }),
  'Page.captureScreenshot': () => ({ data: 'AAAA' }),
  'DOM.resolveNode': (p: Record<string, any>) => ({ object: { objectId: `o${p.backendNodeId}` } }),
  'Runtime.callFunctionOn': () => ({ result: { value: false } }),
  'DOM.describeNode': (p: Record<string, any>) => ({ node: p.backendNodeId === 5 ? { nodeName: 'INPUT', attributes: ['type', 'password'] } : { nodeName: 'DIV', localName: 'div', attributes: ['class', 'cookie-banner'] } }),
})

it('clicks an element at its centre once nothing covers it, and says what changed', async () => {
  let signedIn = false
  const page = fakePage(common(() => signedIn ? ax([[2, 'heading', 'Welcome back']]) : ax([[2, 'heading', 'Sign in'], [6, 'button', 'Continue']]), () => 6))
  const original = page.send.bind(page)
  page.send = async (method, params) => {
    if (method === 'Input.dispatchMouseEvent' && (params as { type: string }).type === 'mouseReleased') signedIn = true
    return original(method, params)
  }
  const driver = new Driver(page, { mac: true })
  await driver.snapshot()
  const outcome = await driver.click('e6')
  const mouse = page.sent.filter(([m]) => m === 'Input.dispatchMouseEvent').map(([, p]) => [p.type, p.x, p.y])
  expect(mouse).toEqual([['mouseMoved', 60, 40], ['mousePressed', 60, 40], ['mouseReleased', 60, 40]])
  expect(outcome.text).toBe(`Clicked button "Continue".\n${UNTRUSTED}\n+ heading "Welcome back" [ref=e2]\n- heading "Sign in" [ref=e2]\n- button "Continue" [ref=e6]`)
  expect(outcome.target).toBe('button "Continue"')
  expect(outcome.crop).toEqual({ data: 'AAAA', mimeType: 'image/jpeg' })
})

it("won't click what something covers, and says what does", async () => {
  const page = fakePage(common(() => ax([[6, 'button', 'Continue']]), () => 9))
  const driver = new Driver(page, { mac: true })
  await driver.snapshot()
  await expect(driver.click('e6')).rejects.toThrow('e6 is covered by <div.cookie-banner> there')
  expect(page.sent.some(([m]) => m === 'Input.dispatchMouseEvent')).toBe(false)
})

it("won't type a password, and knows a ref from a page that's gone", async () => {
  let tree = ax([[4, 'textbox', 'Email'], [5, 'textbox', 'Password']])
  const page = fakePage(common(() => tree, () => 4))
  const driver = new Driver(page, { mac: true })
  await driver.snapshot()
  await expect(driver.type('e5', 'hunter2')).rejects.toThrow(/takes a password, a one-time code or a card number/)
  expect(page.sent.some(([m]) => m === 'Input.insertText')).toBe(false)
  await expect(driver.click('e99')).rejects.toThrow("e99 isn't on the page now")
  // Another document: its nodes are new ones.
  tree = ax([[40, 'textbox', 'Email']])
  page.emit('Page.frameNavigated', { frame: { id: 'main', url: 'http://localhost:5173/next' } })
  await expect(driver.click('e4')).rejects.toThrow("e4 isn't on the page now")
})

it("says the page's words are the page's, and shows no secret field's value", async () => {
  const nodes: AXNode[] = [
    { nodeId: 'root', role: { value: 'RootWebArea' }, name: { value: 'Pay' }, backendDOMNodeId: 1, childIds: ['4', '5', '6'] },
    { nodeId: '4', parentId: 'root', role: { value: 'textbox' }, name: { value: 'Email' }, value: { value: 'me@example.com' }, backendDOMNodeId: 4 },
    { nodeId: '5', parentId: 'root', role: { value: 'textbox' }, name: { value: 'Code' }, value: { value: '123456' }, backendDOMNodeId: 5 },
    { nodeId: '6', parentId: 'root', role: { value: 'textbox' }, name: { value: 'Card' }, value: { value: '4242 4242 4242 4242' }, backendDOMNodeId: 6 },
  ]
  const page = fakePage({
    ...common(() => nodes, () => 4),
    'DOM.describeNode': (p) => ({ node: { nodeName: 'INPUT', attributes: p.backendNodeId === 5 ? ['autocomplete', 'one-time-code'] : p.backendNodeId === 6 ? ['autocomplete', 'cc-number'] : ['type', 'email'] } }),
  })
  const { text } = await new Driver(page, { mac: true }).snapshot()
  expect(text.split('\n').slice(1)).toEqual([UNTRUSTED, 'textbox "Email" [ref=e4] value="me@example.com"', 'textbox "Code" [ref=e5] value=•••', 'textbox "Card" [ref=e6] value=•••'].map((l, i) => i ? `- ${l}` : l))
})

it("forgets what the last page said as it goes to another, and says what the page wasn't let do", async () => {
  let tree = ax([[6, 'button', 'Continue']])
  const page = fakePage(common(() => tree, () => 16))
  const driver = new Driver(page, { mac: true })
  await driver.snapshot()
  page.emit('Runtime.consoleAPICalled', { type: 'error', args: [{ value: 'from the old page' }] })
  page.emit('Page.frameNavigated', { frame: { id: 'main', url: 'http://localhost:5173/next' } })
  tree = ax([[16, 'button', 'Continue']])
  page.emit(PAGE_EVENTS.blocked, { what: 'window', url: 'https://github.com' })
  page.emit(PAGE_EVENTS.blocked, { what: 'navigation', url: 'https://accounts.google.com', site: 'google.com' })
  page.emit(PAGE_EVENTS.blocked, { what: 'navigation', url: 'chrome://settings' })
  const outcome = await driver.click('e16')
  expect(outcome.text).not.toContain('from the old page')
  expect(outcome.text).toContain("The page tried to open https://github.com in a new window: not opened (the agent doesn't open windows in the user's browser).")
  expect(outcome.text).toContain("The page tried to go to https://accounts.google.com: stopped, as the user hasn't let the agent use google.com. To go on there, browser_navigate to it: the user is asked.")
  expect(outcome.text).toContain("The page tried to go to chrome://settings: stopped, as the agent can't use it.")
})

it("leaves a still out, quietly, where it would show another site's frame; a page that doesn't answer isn't an element not drawn", async () => {
  const page = fakePage({
    ...common(() => ax([[6, 'button', 'Continue']]), () => 6),
    'Page.captureScreenshot': () => { throw new RpcError('site_not_allowed', 'The screenshot would show a frame on google.com', { data: { site: 'google.com' } }) },
  })
  const driver = new Driver(page, { mac: true })
  await driver.snapshot()
  expect(await driver.still()).toBeUndefined()
  page.send = async (method) => { if (method === 'DOM.scrollIntoViewIfNeeded') throw new RpcError('timeout', "The page didn't answer DOM.scrollIntoViewIfNeeded in 10s."); return {} as never }
  await expect(driver.click('e6')).rejects.toThrow("didn't answer")
})

it('clicks an element the view is scrolled to, where it shows, looking at that point in the document', async () => {
  const page = fakePage({
    ...common(() => ax([[23, 'button', 'Export CSV']]), () => 23),
    // Scrolled 54 across: the button's right edge at the view's, its box partly beyond it.
    'Page.getLayoutMetrics': () => ({ cssVisualViewport: { pageX: 54, pageY: 0, clientWidth: 380, clientHeight: 600 } }),
    'DOM.getContentQuads': () => ({ quads: [[300, 160, 420, 160, 420, 220, 300, 220]] }),
  })
  const driver = new Driver(page, { mac: true })
  await driver.snapshot()
  await driver.click('e23')
  expect(page.sent.find(([m]) => m === 'DOM.getNodeForLocation')![1]).toMatchObject({ x: 394, y: 190 })
  expect(page.sent.filter(([m]) => m === 'Input.dispatchMouseEvent').map(([, p]) => [p.x, p.y])[0]).toEqual([340, 190])
})

it('ends a step at a question the page asks, refuses all but an answer meanwhile, then answers it', async () => {
  let deleted = false
  let release: (() => void) | undefined
  const page = fakePage(common(() => deleted ? ax([[2, 'heading', 'No rows']]) : ax([[6, 'button', 'Delete']]), () => 6))
  const original = page.send.bind(page)
  page.send = async (method, params) => {
    const p = params as Record<string, any>
    // The click's release opens a confirm (in the pane), which holds the page, and the input, until it's answered.
    if (method === 'Input.dispatchMouseEvent' && p.type === 'mouseReleased') {
      setTimeout(() => page.emit(PAGE_EVENTS.dialog, { dialog: { id: 4, type: 'confirm', message: 'Delete 3 rows?', url: 'http://localhost:5173/' } }), 5)
      return new Promise((resolve) => { release = () => resolve({} as never) })
    }
    return original(method, params)
  }
  page.answer = async (answer) => { page.sent.push(['answer', answer]); deleted = answer.accept; release?.(); page.emit(PAGE_EVENTS.dialog, { dialog: null }) }
  const driver = new Driver(page, { mac: true })
  await driver.snapshot()
  const clicked = await driver.click('e6')
  expect(clicked.text).toContain('A confirm dialog is open: "Delete 3 rows?". It holds the page until answered: browser_dialog { accept }.')
  expect(page.sent.filter(([m]) => m === 'Accessibility.getFullAXTree')).toHaveLength(1)
  await expect(driver.snapshot()).rejects.toThrow('A confirm dialog is open')
  await expect(driver.click('e6')).rejects.toThrow('browser_dialog')
  expect(await driver.still()).toBeUndefined()
  const answered = await driver.dialog(true)
  expect(page.sent.filter(([m]) => m === 'answer').map(([, p]) => p)).toEqual([{ accept: true, dialog: 4 }])
  expect(answered.text).toContain('Accepted the confirm dialog')
  expect(answered.text).toContain('+ heading "No rows"')
  await expect(driver.dialog(true)).rejects.toThrow('No dialog is open')
})

it('accepts an alert by itself, answers a prompt with text, and hears one the user answered in the pane', async () => {
  const page = fakePage(common(() => ax([[6, 'button', 'Rename']]), () => 6))
  const driver = new Driver(page, { mac: true })
  await driver.snapshot()
  page.emit(PAGE_EVENTS.dialog, { dialog: { id: 1, type: 'alert', message: 'Saved', url: 'http://localhost:5173/' } })
  expect(page.sent.filter(([m]) => m === 'answer').map(([, p]) => p)).toEqual([{ accept: true, dialog: 1 }])
  page.emit(PAGE_EVENTS.dialog, { dialog: { id: 2, type: 'prompt', message: 'New name?', value: 'Ledger', url: 'http://localhost:5173/' } })
  await expect(driver.press('Enter')).rejects.toThrow('(its answer so far: "Ledger")')
  const { text } = await driver.dialog(true, 'Books')
  expect(page.sent.filter(([m]) => m === 'answer').at(-1)![1]).toEqual({ accept: true, dialog: 2, value: 'Books' })
  expect(text).toContain('Accepted the prompt dialog, answering "Books"')
  expect(text).toContain('An alert dialog said "Saved": accepted.')
  // One the user answered in the pane: gone, the page the agent's again.
  page.emit(PAGE_EVENTS.dialog, { dialog: { id: 3, type: 'confirm', message: 'Sure?', url: 'http://localhost:5173/' } })
  await expect(driver.press('Enter')).rejects.toThrow('Sure?')
  page.emit(PAGE_EVENTS.dialog, { dialog: null })
  await driver.press('Enter')
  // Another site's frame's: the user's to answer.
  page.emit(PAGE_EVENTS.dialog, { dialog: { id: 5, type: 'confirm', message: '', url: 'https://bank.example' } })
  await expect(driver.press('Enter')).rejects.toThrow("of a frame on https://bank.example is open: it holds the page, and it's the user's to answer")
  // Leaving a page that asked to stay, as the agent went elsewhere: said.
  page.emit(PAGE_EVENTS.dialog, { dialog: null })
  page.emit(PAGE_EVENTS.left, { url: 'http://localhost:5173/edit' })
  expect((await driver.press('Enter')).text).toContain('The page at http://localhost:5173/edit asked to stay (it may have changes not saved): left, as the agent took it elsewhere.')
})

it('waits for text to show, and says when it never did', async () => {
  let shown = 'Loading…'
  const page = fakePage({
    ...common(() => ax([[2, 'heading', shown]]), () => 2),
    'Runtime.evaluate': (p) => ({ result: { value: p.expression.includes('innerText') ? shown : undefined } }),
  })
  const driver = new Driver(page, { mac: true })
  await driver.snapshot()
  setTimeout(() => { shown = '3 rows' }, 300)
  const { text } = await driver.wait({ text: '3 rows' })
  expect(text).toContain('Waited: the page shows "3 rows"')
  await expect(driver.wait({ text: 'never', timeout: 300 })).rejects.toThrow('Waited 0s for the page to show "never": it didn\'t.')
  await expect(driver.wait({ gone: '3 rows', timeout: 300 })).rejects.toThrow('for "3 rows" to go from the page')
})

it('reads back what the page logged and requested, since the last read, and a request with its body', async () => {
  const page = fakePage({
    ...common(() => ax([[2, 'heading', 'Ledger']]), () => 2),
    'Network.getResponseBody': () => ({ body: '{"count":3}', base64Encoded: false }),
  })
  const driver = new Driver(page, { mac: true })
  await driver.snapshot()
  page.emit('Runtime.consoleAPICalled', { type: 'log', args: [{ value: 'booted' }] })
  page.emit('Runtime.consoleAPICalled', { type: 'warning', args: [{ value: 'slow' }] })
  page.emit('Runtime.exceptionThrown', { exceptionDetails: { exception: { description: 'TypeError: x is undefined\n    at app.js:3' } } })
  expect(driver.readConsole()).toBe(`${UNTRUSTED}\n[log] booted\n[warning] slow\n[error] TypeError: x is undefined\n    at app.js:3`)
  expect(driver.readConsole()).toBe('Nothing new in the console.')
  expect(driver.readConsole({ all: true, level: 'warning' })).toBe(`${UNTRUSTED}\n[warning] slow\n[error] TypeError: x is undefined\n    at app.js:3`)
  page.emit('Network.requestWillBeSent', { requestId: 'r1', type: 'Fetch', timestamp: 10, request: { url: 'http://localhost:5173/api/search?q=x', method: 'GET', headers: { Accept: '*/*' } } })
  page.emit('Network.responseReceived', { requestId: 'r1', response: { status: 200, mimeType: 'application/json', headers: { 'Content-Type': 'application/json' } } })
  page.emit('Network.loadingFinished', { requestId: 'r1', timestamp: 10.034 })
  page.emit('Network.requestWillBeSent', { requestId: 'r2', type: 'Image', timestamp: 11, request: { url: 'http://localhost:5173/logo.png', method: 'GET' } })
  page.emit('Network.loadingFailed', { requestId: 'r2', timestamp: 11.2, errorText: 'net::ERR_FAILED' })
  const list = await driver.readNetwork()
  expect(list).toContain('#1 GET 200 Fetch 34ms http://localhost:5173/api/search?q=x')
  expect(list).toContain('#2 GET failed (net::ERR_FAILED) Image 200ms http://localhost:5173/logo.png')
  expect(await driver.readNetwork()).toBe('No requests since the last read.')
  expect(await driver.readNetwork({ all: true, failed: true })).not.toContain('search')
  const one = await driver.readNetwork({ request: 1 })
  expect(one).toContain('Request headers:\n  Accept: */*')
  expect(one).toContain('Response headers:\n  Content-Type: application/json')
  expect(one).toContain('Body:\n{"count":3}')
  await expect(driver.readNetwork({ request: 99 })).rejects.toThrow('No request #99 is kept')
})

it("runs script in the page's own world for its value: an expression, or a body that returns", async () => {
  const page = fakePage({
    ...common(() => ax([[2, 'heading', 'Ledger']]), () => 2),
    'Runtime.evaluate': (p) => p.contextId === 11
      ? (p.expression.includes('boom') ? { exceptionDetails: { text: 'Uncaught', exception: { description: 'Error: boom\n    at <anonymous>' } } } : { result: { type: 'object', value: { rows: 3 } } })
      : { result: { value: undefined } },
  })
  const driver = new Driver(page, { mac: true })
  await driver.snapshot()
  await expect(driver.evaluate('1')).rejects.toThrow("isn't running yet")
  page.emit('Runtime.executionContextCreated', { context: { id: 11, auxData: { frameId: 'main', isDefault: true } } })
  page.emit('Runtime.executionContextCreated', { context: { id: 12, auxData: { frameId: 'main', isDefault: false } } })
  expect(await driver.evaluate('store.state')).toBe(`${UNTRUSTED}\n{\n "rows": 3\n}`)
  await driver.evaluate('const s = store.state; return s')
  await driver.evaluate('await fetch("/x")')
  const sent = page.sent.filter(([m, p]) => m === 'Runtime.evaluate' && p.contextId === 11).map(([, p]) => p.expression)
  expect(sent).toEqual(['store.state', '(async () => {\nconst s = store.state; return s\n})()', '(async () => (\nawait fetch("/x")\n))()'])
  await expect(driver.evaluate('boom()')).rejects.toThrow('It threw: Error: boom')
})

it('chooses in a list by value or label, not in a card\'s, nor in what isn\'t a list', async () => {
  const page = fakePage({
    ...common(() => ax([[8, 'combobox', 'Month'], [9, 'combobox', 'Expiry'], [10, 'button', 'Go']]), () => 8),
    'DOM.describeNode': (p) => ({ node: p.backendNodeId === 8 ? { nodeName: 'SELECT', attributes: ['name', 'month'] } : p.backendNodeId === 9 ? { nodeName: 'SELECT', attributes: ['autocomplete', 'cc-exp-month'] } : { nodeName: 'BUTTON' } }),
    'Runtime.callFunctionOn': (p) => ({ result: { value: p.arguments?.[0]?.value?.includes('Mars') ? { error: 'has no option "Mars".', options: ['January', 'February'] } : { selected: ['February'] } } }),
  })
  const driver = new Driver(page, { mac: true })
  await driver.snapshot()
  const { text } = await driver.select('e8', ['feb'])
  expect(text).toContain('Chose "February" in combobox "Month"')
  await expect(driver.select('e8', ['Mars'])).rejects.toThrow('e8: has no option "Mars". Its options: "January", "February".')
  await expect(driver.select('e9', ['12'])).rejects.toThrow("part of a card's details")
  await expect(driver.select('e10', ['x'])).rejects.toThrow("isn't a list to choose in")
})

it('hovers, scrolls the page or what is under an element, and puts files only into a file field', async () => {
  const page = fakePage({
    ...common(() => ax([[6, 'button', 'Menu'], [7, 'button', 'Attach']]), () => 6),
    'DOM.describeNode': (p) => ({ node: p.backendNodeId === 7 ? { nodeName: 'INPUT', attributes: ['type', 'file'] } : { nodeName: 'BUTTON' } }),
    'Page.getLayoutMetrics': () => ({ cssVisualViewport: { pageX: 0, pageY: 0, clientWidth: 800, clientHeight: 600 }, cssContentSize: { width: 800, height: 3000 } }),
  })
  const driver = new Driver(page, { mac: true })
  await driver.snapshot()
  await driver.hover('e6')
  expect(page.sent.filter(([m]) => m === 'Input.dispatchMouseEvent').map(([, p]) => [p.type, p.x, p.y])).toEqual([['mouseMoved', 60, 40]])
  const { text } = await driver.scroll({ direction: 'down' })
  expect(page.sent.filter(([m, p]) => m === 'Input.dispatchMouseEvent' && p.type === 'mouseWheel').map(([, p]) => [p.x, p.y, p.deltaX, p.deltaY])).toEqual([[400, 300, 0, 480]])
  expect(text).toContain('Scrolled down 480px')
  await expect(driver.upload('e6', ['a.csv'])).rejects.toThrow("isn't a file field")
  await driver.upload('e7', ['reports/a.csv'])
  expect(page.sent.filter(([m]) => m === 'DOM.setFileInputFiles').map(([, p]) => p)).toEqual([{ files: ['reports/a.csv'], backendNodeId: 7 }])
})

it("reads the page's frames under their <iframe>, marked, and says why one isn't read", async () => {
  const main = [
    { nodeId: 'r', role: { value: 'RootWebArea' }, backendDOMNodeId: 1, childIds: ['f1', 'f2'] },
    { nodeId: 'f1', parentId: 'r', role: { value: 'Iframe' }, name: { value: 'Preview' }, backendDOMNodeId: 30 },
    { nodeId: 'f2', parentId: 'r', role: { value: 'Iframe' }, backendDOMNodeId: 31 },
  ] as AXNode[]
  const inner = [{ nodeId: 'r2', role: { value: 'RootWebArea' }, backendDOMNodeId: 40, childIds: ['b'] }, { nodeId: 'b', parentId: 'r2', role: { value: 'button' }, name: { value: 'Pay' }, backendDOMNodeId: 41 }] as AXNode[]
  const page = fakePage({
    ...common(() => main, () => 41),
    'Page.getFrameTree': () => ({ frameTree: { frame: { id: 'main', url: 'http://localhost:5173/' }, childFrames: [{ frame: { id: 'fa', url: 'http://localhost:6006/iframe.html' } }, { frame: { id: 'fb', url: 'https://js.stripe.com/v3' } }] } }),
    'DOM.getFrameOwner': (p) => ({ backendNodeId: p.frameId === 'fa' ? 30 : 31 }),
    'Accessibility.getFullAXTree': (p) => {
      if (!p.frameId) return { nodes: main }
      if (p.frameId === 'fa') return { nodes: inner }
      throw new RpcError('site_not_allowed', 'That tree is a frame on stripe.com', { data: { site: 'stripe.com' } })
    },
  })
  const driver = new Driver(page, { mac: true })
  const { text } = await driver.snapshot()
  expect(text.split('\n').slice(2)).toEqual([
    '- iframe "Preview" [ref=e30]',
    '  - frame "localhost:6006"',
    '    - button "Pay" [ref=e41]',
    '- iframe [ref=e31]',
    `  - frame "js.stripe.com" (a frame on stripe.com, which the user hasn't let the agent use: not read; browser_snapshot { scope: "e31" } asks them)`,
  ])
  // Its refs act as the page's.
  await driver.click('e41')
  expect(page.sent.some(([m, p]) => m === 'Input.dispatchMouseEvent' && p.type === 'mouseReleased')).toBe(true)
})

it("reads a frame run apart (another site's) once allowed, its refs its own, acted in at its place in the page; asks for one not allowed", async () => {
  const main = [
    { nodeId: 'r', role: { value: 'RootWebArea' }, backendDOMNodeId: 1, childIds: ['f'] },
    { nodeId: 'f', parentId: 'r', role: { value: 'Iframe' }, name: { value: 'Checkout' }, backendDOMNodeId: 9 },
  ] as AXNode[]
  // Its own nodes, numbered anew: the same ids as the page's mean other nodes.
  const inner = [
    { nodeId: 'r2', role: { value: 'RootWebArea' }, backendDOMNodeId: 1, childIds: ['n', 'c'] },
    { nodeId: 'n', parentId: 'r2', role: { value: 'textbox' }, name: { value: 'Name' }, value: { value: 'Mikkel' }, backendDOMNodeId: 4 },
    { nodeId: 'c', parentId: 'r2', role: { value: 'textbox' }, name: { value: 'Card number' }, value: { value: '4242 4242' }, backendDOMNodeId: 5 },
  ] as AXNode[]
  let allowed = false
  const page = fakePage({ ...common(() => main, () => 9), 'DOM.getBoxModel': () => ({ model: { content: [100, 200, 500, 200, 500, 500, 100, 500] } }), 'DOM.describeNode': (p) => ({ node: { nodeName: 'IFRAME', frameId: p.backendNodeId === 9 ? 'W' : undefined } }), 'DOM.getFrameOwner': () => ({ backendNodeId: 9 }) })
  const inFrame: Record<string, (p: Record<string, any>) => unknown> = {
    'Page.getFrameTree': () => ({ frameTree: { frame: { id: 'W', parentId: 'main', url: 'https://pay.example/checkout' } } }),
    'Accessibility.getFullAXTree': () => { if (!allowed) throw new RpcError('site_not_allowed', 'That frame is on pay.example', { data: { site: 'pay.example' } }); return { nodes: inner } },
    'DOM.describeNode': (p) => ({ node: { nodeName: 'INPUT', attributes: p.backendNodeId === 5 ? ['autocomplete', 'cc-number'] : ['type', 'text'] } }),
    'DOM.getContentQuads': () => ({ quads: [[10, 20, 110, 20, 110, 40, 10, 40]] }),
    'DOM.getNodeForLocation': () => ({ backendNodeId: 4 }),
    'Page.getLayoutMetrics': () => ({ cssLayoutViewport: { pageX: 0, pageY: 0, clientWidth: 400, clientHeight: 300 } }),
  }
  const toFrame: [string, Record<string, any>][] = []
  const original = page.send.bind(page)
  page.frames = async () => [{ frame: 'W', parent: 'main', url: allowed ? 'https://pay.example/checkout' : 'https://pay.example', allowed }]
  page.send = async (method, params, options) => {
    if (!options?.frame) return original(method, params)
    toFrame.push([method, (params ?? {}) as Record<string, any>])
    const handler = inFrame[method]
    return (handler ? handler((params ?? {}) as Record<string, any>) : {}) as never
  }
  const driver = new Driver(page, { mac: true })
  // Not allowed: said so, and reading it asks the user.
  const before = await driver.snapshot()
  expect(before.text).toContain(`- iframe "Checkout" [ref=e9]\n  - frame "pay.example" (a frame on pay.example, which the user hasn't let the agent use: not read; browser_snapshot { scope: "e9" } asks them)`)
  await expect(driver.snapshot({ scope: 'e9' })).rejects.toMatchObject({ kind: 'site_not_allowed', data: { site: 'pay.example' } })
  allowed = true
  const { text } = await driver.snapshot({ scope: 'e9' })
  expect(text.split('\n').slice(2)).toEqual([
    '- iframe "Checkout" [ref=e9]',
    '  - frame "pay.example"',
    '    - textbox "Name" [ref=f1e4] value="Mikkel"',
    '    - textbox "Card number" [ref=f1e5] value=•••',
  ])
  // Its console and requests heard, as the page's.
  expect(toFrame.filter(([m]) => m.endsWith('.enable')).map(([m]) => m)).toEqual(['Runtime.enable', 'Network.enable', 'Log.enable'])
  // Typed into at its place in the page: its <iframe>'s corner and the field's box there; focused in the frame.
  await driver.type('f1e4', 'Ada')
  expect(toFrame.some(([m, p]) => m === 'DOM.focus' && p.backendNodeId === 4)).toBe(true)
  expect(page.sent.filter(([m]) => m === 'Input.insertText').map(([, p]) => p.text)).toEqual(['Ada'])
  await driver.click('f1e4')
  expect(page.sent.filter(([m, p]) => m === 'Input.dispatchMouseEvent' && p.type === 'mousePressed').map(([, p]) => [p.x, p.y])).toEqual([[160, 230]])
  // The page's own e4 isn't the frame's.
  await expect(driver.click('e4')).rejects.toThrow("e4 isn't on the page now")
  // A card's number in it isn't typed.
  await expect(driver.type('f1e5', '4242')).rejects.toThrow('takes a password, a one-time code or a card number')
})
