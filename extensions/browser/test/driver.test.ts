// A Driver over a page that answers DevTools commands as a scripted page would: a click checks nothing covers the
// element, then clicks its centre and says what changed; typing refuses a password; a ref the page didn't give, or
// gave before it went elsewhere, says to read it again.
import { expect, it } from 'vitest'
import type { Json } from '@superego/protocol'
import { Driver, type DrivenPage } from '../src/driver.ts'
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
  expect(outcome.text).toBe('Clicked button "Continue".\n+ heading "Welcome back" [ref=e2]\n- heading "Sign in" [ref=e2]\n- button "Continue" [ref=e6]')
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
