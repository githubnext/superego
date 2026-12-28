// Pages for a thread on another machine: its daemon (here a fake one, on an in-memory link, with a dev server of its
// own) drives a pane's page in this app, which has no window showing it. The app opens it where no window shows it,
// loads the machine's localhost through a forward (at another port here, the machine's own being taken), and says
// every address back as the machine's, so the agent there sees its own localhost.
import { createServer, type Server } from 'node:http'
import { hostname, networkInterfaces } from 'node:os'
import { afterEach, expect, it, vi } from 'vitest'
import { Channels, PAGE_EVENTS, RpcError, RpcPeer, type PageDrive, type PageEvent, type PageInfo } from '@superegotools/protocol'
import { serveConnection } from '@superegotools/daemon'
import type { Link } from '@superegotools/client'
import { createForwards, type Forwards } from '../src/main/forwards.ts'
import { reachesHere } from '../src/main/own-hosts.ts'
import { createPages, type PageHandle } from '../src/main/pages.ts'
import type { MachineEntry, WebViewPane } from '../src/shared/bridge.ts'
import { fakePage } from './fixtures/fake-page.ts'

/** What this computer is called, by the test: its real name unless it says. */
const called = vi.hoisted(() => ({ name: undefined as string | undefined }))
vi.mock('node:os', async (original) => {
  const os = await original<typeof import('node:os')>()
  return { ...os, hostname: () => called.name ?? os.hostname() }
})

let server: Server | undefined
let forwards: Forwards | undefined
afterEach(() => { server?.close(); forwards?.close(); called.name = undefined })

/** Two ends of an in-memory link. */
function link() {
  let b: RpcPeer
  const a: RpcPeer = new RpcPeer((line) => { queueMicrotask(() => b.receive(line)); return true })
  b = new RpcPeer((line) => { queueMicrotask(() => a.receive(line)); return true })
  return [a, b] as const
}

/**
 * The app serving workbox (`box`) on a link of its own: forwards real, pages opened where no window shows them (each
 * opened page kept), and what workbox's daemon hears.
 */
function setup() {
  // The machine's daemon: its link carries forwards (serveConnection) and page.drive (a fake daemon's calls).
  const [daemonSide, appSide] = link()
  serveConnection(daemonSide)
  const machine = { state: 'connected', channel: (kind: string, params: unknown) => Channels.of(appSide).open(kind, params) } as unknown as Link
  const entries: MachineEntry[] = [
    { id: 'local', label: 'This computer', state: 'connected', features: ['forward'] },
    { id: 'box', label: 'workbox', state: 'connected', features: ['forward'], remote: { route: 'ssh box', enabled: true, ssh: true } },
  ]
  forwards = createForwards({ machines: () => entries, linkOf: (id) => id === 'box' ? machine : undefined })
  const shown: string[][] = []
  const pages = createPages({
    addresses: { here: (m, url) => forwards!.urlFor(m, url), back: (m, url) => forwards!.back(m, url), ports: (m) => forwards!.ports(m) },
    changed: () => shown.push(pages.unseen().map((p) => p.thread)),
  })
  // The app with no window: a pane's page opened for the agent, in none.
  const opened: { url: string; page: ReturnType<typeof fakePage>; unseen: boolean[]; handle?: PageHandle }[] = []
  let held: Promise<void> | undefined
  /** Pages take until what this returns is called to open. */
  const hold = () => { let go!: () => void; held = new Promise((resolve) => { go = resolve }); return go }
  pages.opener(async (pane: WebViewPane, url) => {
    await held
    const page = fakePage(url)
    const record: (typeof opened)[number] = { url, page, unseen: [] }
    record.handle = pages.add({
      contents: page as never, pane, placed: () => false, shown: () => false, windowed: () => false, unseen: (on) => { record.unseen.push(on) },
      screenshot: (params) => page.debugger.sendCommand('Page.captureScreenshot', params), artifact: () => false, tell: () => {}, dialog: () => undefined, answerDialog: () => false,
    })
    opened.push(record)
  })
  const [daemon, app] = link()
  pages.serve('box', app)
  const heard: PageEvent[] = []
  daemon.on('page.event', (event: PageEvent) => { heard.push(event) })
  const drive = (params: PageDrive) => daemon.call('page.drive', params)
  const kindOf = (work: Promise<unknown>) => work.then(() => 'passed', (e: RpcError) => e.kind)
  return { pages, opened, shown, heard, daemon, app, drive, kindOf, hold }
}

it("drives a page for a thread on another machine, where no window shows it, in that machine's own addresses", async () => {
  // The machine's dev server (on this computer, so its port is taken here and the forward listens at another).
  server = createServer((request, response) => response.writeHead(200, { 'content-type': 'text/plain' }).end(`served ${request.url}`))
  await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve))
  const port = (server.address() as { port: number }).port
  const there = `http://localhost:${port}`

  const { opened, shown, heard, daemon } = setup()

  // Not there yet: the daemon asks, then attaches with the pane's address, its own.
  expect(await daemon.call('page.drive', { op: 'find', thread: 't1', pane: 'p1' })).toEqual({ page: 'none' })
  const info = await daemon.call<PageInfo>('page.drive', { op: 'attach', session: 's1', thread: 't1', pane: 'p1', open: { url: `${there}/login` } })
  expect(info).toEqual({ url: `${there}/login`, title: 'Ledger', unseen: true })
  // Here it loads from the forward, at another port, which serves the machine's page.
  const here = new URL(opened[0]!.url)
  expect(Number(here.port)).not.toBe(port)
  expect(await (await fetch(here)).text()).toBe('served /login')
  // Drawn for the agent, unseen, and the app says so (the menu bar).
  expect(opened[0]!.unseen).toEqual([true])
  expect(shown.at(-1)).toEqual(['t1'])
  expect(heard).toContainEqual({ session: 's1', method: PAGE_EVENTS.seen, params: { unseen: true } })

  // The agent's address taken to where it loads here; what the page says, back in the machine's terms.
  const page = opened[0]!.page
  page.url = here.href
  await daemon.call('page.drive', { op: 'send', session: 's1', method: 'Page.navigate', params: { url: `${there}/next` } })
  expect(page.sent.filter(([m]) => m === 'Page.navigate').at(-1)?.[1]).toEqual({ url: `http://localhost:${here.port}/next` })
  page.emit('Page.frameNavigated', { frame: { id: 'main', url: `http://localhost:${here.port}/next` } })
  await new Promise((resolve) => setTimeout(resolve, 10))
  expect(heard.at(-1)).toMatchObject({ method: 'Page.frameNavigated', params: { frame: { url: `${there}/next` } } })
  // Another of its ports is its own too: forwarded as the agent goes there.
  const other = await daemon.call('page.drive', { op: 'send', session: 's1', method: 'Page.navigate', params: { url: 'http://localhost:1/' } }).then(() => 'passed', (e: RpcError) => e.kind)
  expect(other).toBe('passed')
  expect(page.sent.filter(([m]) => m === 'Page.navigate').at(-1)?.[1].url).toMatch(/^http:\/\/localhost:\d+\/$/)

  // This computer's own localhost isn't the machine's: a page that went there isn't used, and it's said why.
  page.url = 'http://localhost:9/'
  const refused = await daemon.call('page.drive', { op: 'send', session: 's1', method: 'Accessibility.getFullAXTree', params: {} }).catch((e: RpcError) => e)
  expect(refused).toMatchObject({ kind: 'not_allowed' })
  expect((refused as RpcError).message).toMatch(/not on the thread's machine/)

  // Let go of: no longer drawn for the agent, nor said to be used out of sight.
  await daemon.call('page.drive', { op: 'detach', session: 's1' })
  expect(opened[0]!.unseen.at(-1)).toBe(false)
  expect(shown.at(-1)).toEqual([])
})

/** This computer's own names and an address of its own (a LAN or tailnet one, where it has one). */
const ownNames = () => {
  const name = hostname().toLowerCase()
  const address = Object.values(networkInterfaces()).flat().find((a) => a && !a.internal && a.family === 'IPv4')?.address
  return [name, name.endsWith('.local') ? name.slice(0, -6) : `${name}.local`, ...(address ? [address] : [])]
}

// Its real name, and each kind a computer has: a bare one, Bonjour's, a router's domain, and one that reads as a site's.
it.each([undefined, 'Mikkels-MBP', 'Mikkels-MBP.local', 'Mikkels-MBP.localdomain', 'mbp.example.com'])("never lets another machine's thread reach this computer, however its address is spelt (called %s)", async (name) => {
  called.name = name
  const { pages, opened, heard, drive, kindOf } = setup()
  // The machine's dev server, reached through a forward: the page the agent has.
  server = createServer((_request, response) => response.writeHead(200).end('ok'))
  await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve))
  const port = (server.address() as { port: number }).port
  await drive({ op: 'attach', session: 's1', thread: 't1', pane: 'p1', open: { url: `http://localhost:${port}/` } })
  const page = opened[0]!.page
  page.url = opened[0]!.url
  const navigated = () => page.sent.filter(([m]) => m === 'Page.navigate').at(-1)?.[1].url as string

  // Loopback however spelt is the machine's own, in its terms: forwarded, never this computer's port.
  for (const there of ['http://localhost.:9/', 'http://app.localhost:9/', 'http://127.0.0.2:9/', 'http://0.0.0.0:9/', 'http://[::ffff:127.0.0.1]:9/', 'http://[::]:9/', 'http://127.1:9/']) {
    expect(await drive({ op: 'site', thread: 't1', url: there }), there).toEqual({ allowed: true })
    expect(await kindOf(drive({ op: 'send', session: 's1', method: 'Page.navigate', params: { url: there } })), there).toBe('passed')
    const here = navigated()
    expect(forwards!.back('box', here), `${there} → ${here}`).not.toBeUndefined()
    expect(new URL(here).port, there).not.toBe('9')
  }

  // This computer's own names and addresses are never the machine's: not used, not opened, not gone to, nor a site to
  // ask the user about; their yes to its domain, for its other hosts, doesn't reach this computer.
  await drive({ op: 'allow', thread: 't1', site: 'example.com' })
  expect(await drive({ op: 'site', thread: 't1', url: 'https://www.example.com/' })).toEqual({ site: 'example.com', allowed: true })
  for (const host of ownNames()) {
    const url = `http://${host}:9/`
    expect(await drive({ op: 'site', thread: 't1', url }), url).toEqual({ allowed: false })
    expect(await kindOf(drive({ op: 'send', session: 's1', method: 'Page.navigate', params: { url } })), url).toBe('not_allowed')
    expect(await kindOf(drive({ op: 'attach', session: `o-${host}`, thread: 't1', pane: `p-${host}`, open: { url } })), url).toBe('not_allowed')
  }
  expect(opened).toHaveLength(1)

  // A page here at this computer's own port, however spelt, isn't the machine's: not gone to, not used.
  const handle = opened[0]!.handle!
  for (const here of ['http://localhost:9/', 'http://localhost.:9/', 'http://app.localhost:9/', 'http://127.0.0.2:9/', 'http://0.0.0.0:9/', 'http://[::ffff:7f00:1]:9/', 'http://[::]:9/', ...ownNames().map((h) => `http://${h}:9/`)]) {
    expect(handle.mayGo(here), here).toBe(false)
    await new Promise((resolve) => setTimeout(resolve, 5))
    expect(heard.at(-1), here).toMatchObject({ method: PAGE_EVENTS.blocked, params: { what: 'navigation' } })
    expect(heard.at(-1)!.params, here).not.toHaveProperty('site')
    page.url = here
    expect(await kindOf(drive({ op: 'send', session: 's1', method: 'Accessibility.getFullAXTree', params: {} })), here).toBe('not_allowed')
    page.url = opened[0]!.url
    // Nor in a frame of the machine's page.
    page.mainFrame.frames = [{ url: here, frames: [] }]
    page.handlers['DOM.getDocument'] = () => ({ root: { backendNodeId: 1, nodeName: '#document', frameId: 'main', children: [{ backendNodeId: 2, nodeName: 'IFRAME', frameId: 'framed' }] } })
    page.handlers['DOM.getContentQuads'] = () => ({ quads: [[0, 0, 100, 0, 100, 100, 0, 100]] })
    expect(await kindOf(drive({ op: 'send', session: 's1', method: 'Page.captureScreenshot', params: {} })), here).toBe('not_allowed')
    page.mainFrame.frames = []
  }
  expect(pages.unseen()).toHaveLength(1)

  // Nor its page's own requests (its script, a link, a redirect): those to this computer are cancelled, its forwards not.
  const back = (m: string, url: string) => forwards!.back(m, url)
  expect(await reachesHere('box', opened[0]!.url, back)).toBe(false)
  expect(await reachesHere('box', opened[0]!.url.replace('http:', 'ws:'), back)).toBe(false)
  for (const url of ['http://localhost:9/', 'ws://localhost:9/', 'http://127.0.0.2:9/', 'http://[::]:9/', 'http://app.localhost:9/', ...ownNames().map((h) => `https://${h}/`)]) {
    expect(await reachesHere('box', url, back), url).toBe(true)
  }
  expect(await reachesHere('box', 'superego-artifact://box/t1/page.html', back)).toBe(false)
})

it('lets go of a page still opening as its machine goes, or gives it up', async () => {
  for (const how of ['link', 'detach'] as const) {
    const { pages, opened, drive, daemon, app, hold } = setup()
    const go = hold()
    const attached = drive({ op: 'attach', session: 's1', thread: 't1', pane: 'p1', open: {} }).then(() => 'attached', (error: RpcError) => error.kind)
    await new Promise((resolve) => setTimeout(resolve, 5))
    if (how === 'link') app.close()
    else await drive({ op: 'detach', session: 's1' })
    go()
    await new Promise((resolve) => setTimeout(resolve, 20))
    if (how === 'detach') expect(await attached).toBe('detached')
    expect(opened, how).toHaveLength(1)
    // Nobody uses it: it isn't said to be the agent's.
    expect(pages.unseen(), how).toEqual([])
    daemon.close()
  }
})
