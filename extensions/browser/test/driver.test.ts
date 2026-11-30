// A Driver over a page that answers DevTools commands as a scripted page would: a click checks nothing covers the
// element, then clicks its centre and says what changed; typing refuses a password; a ref the page didn't give, or
// gave before it went elsewhere, says to read it again.
import { expect, it } from 'vitest'
import type { Json } from '@superego/protocol'
import { PAGE_EVENTS, RpcError } from '@superego/protocol'
import { Driver, UNTRUSTED, type DrivenPage } from '../src/driver.ts'
import type { AXNode } from '../src/snapshot.ts'

const ax = (nodes: [number, string, string][]): AXNode[] => [
  { nodeId: 'root', role: { value: 'RootWebArea' }, name: { value: 'Ledger' }, backendDOMNodeId: 1, childIds: nodes.map(([id]) => String(id)) },
  ...nodes.map(([id, role, name]): AXNode => ({ nodeId: String(id), parentId: 'root', role: { value: role }, name: { value: name }, backendDOMNodeId: id, properties: [{ name: 'focusable', value: { value: true } }] })),
]

function fakePage(handlers: Record<string, (params: Record<string, any>) => unknown>) {
  const sent: [string, Record<string, any>][] = []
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
  page.emit(PAGE_EVENTS.blocked, { what: 'navigation', url: 'https://accounts.google.com' })
  const outcome = await driver.click('e16')
  expect(outcome.text).not.toContain('from the old page')
  expect(outcome.text).toContain("The page tried to open https://github.com in a new window: not opened (the agent doesn't open windows in the user's browser).")
  expect(outcome.text).toContain('The page tried to go to https://accounts.google.com: stopped, as only pages on this computer or its network can be used.')
})

it("leaves a still out, quietly, where it would show another site's frame; a page that doesn't answer isn't an element not drawn", async () => {
  const page = fakePage({
    ...common(() => ax([[6, 'button', 'Continue']]), () => 6),
    'Page.captureScreenshot': () => { throw new RpcError('not_local', 'The screenshot would show a frame of another site\'s') },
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
