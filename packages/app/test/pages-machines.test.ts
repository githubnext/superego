// Pages for a thread on another machine: its daemon (here a fake one, on an in-memory link, with a dev server of its
// own) drives a pane's page in this app, which has no window showing it. The app opens it where no window shows it,
// loads the machine's localhost through a forward (at another port here, the machine's own being taken), and says
// every address back as the machine's, so the agent there sees its own localhost.
import { createServer, type Server } from 'node:http'
import { afterEach, expect, it } from 'vitest'
import { Channels, PAGE_EVENTS, RpcError, RpcPeer, type PageEvent, type PageInfo } from '@superego/protocol'
import { serveConnection } from '@superego/daemon'
import type { Link } from '@superego/client'
import { createForwards, type Forwards } from '../src/main/forwards.ts'
import { createPages, type PageHandle } from '../src/main/pages.ts'
import type { MachineEntry, WebViewPane } from '../src/shared/bridge.ts'
import { fakePage } from './fixtures/fake-page.ts'

let server: Server | undefined
let forwards: Forwards | undefined
afterEach(() => { server?.close(); forwards?.close() })

/** Two ends of an in-memory link. */
function link() {
  let b: RpcPeer
  const a: RpcPeer = new RpcPeer((line) => { queueMicrotask(() => b.receive(line)); return true })
  b = new RpcPeer((line) => { queueMicrotask(() => a.receive(line)); return true })
  return [a, b] as const
}

it("drives a page for a thread on another machine, where no window shows it, in that machine's own addresses", async () => {
  // The machine's dev server (on this computer, so its port is taken here and the forward listens at another).
  server = createServer((request, response) => response.writeHead(200, { 'content-type': 'text/plain' }).end(`served ${request.url}`))
  await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve))
  const port = (server.address() as { port: number }).port
  const there = `http://localhost:${port}`

  // The machine's daemon: its link carries forwards (serveConnection) and page.drive (a fake daemon's calls).
  const [daemonSide, appSide] = link()
  serveConnection(daemonSide)
  const machine = { state: 'connected', channel: (kind: string, params: unknown) => Channels.of(appSide).open(kind, params) } as unknown as Link
  const entries: MachineEntry[] = [{ id: 'box', label: 'workbox', state: 'connected', features: ['forward'], remote: { route: 'ssh box', enabled: true, ssh: true } }]
  forwards = createForwards({ machines: () => entries, linkOf: (id) => id === 'box' ? machine : undefined })
  const shown: string[][] = []
  const pages = createPages({
    addresses: { here: (m, url) => forwards!.urlFor(m, url), back: (m, url) => forwards!.back(m, url), ports: (m) => forwards!.ports(m) },
    changed: () => shown.push(pages.unseen().map((p) => p.thread)),
  })
  // The app with no window: a pane's page opened for the agent, in none.
  const opened: { url: string; page: ReturnType<typeof fakePage>; unseen: boolean[]; handle?: PageHandle }[] = []
  pages.opener(async (pane: WebViewPane, url) => {
    const page = fakePage(url)
    const record: (typeof opened)[number] = { url, page, unseen: [] }
    record.handle = pages.add({
      contents: page as never, pane, placed: () => false, shown: () => false, windowed: () => false, unseen: (on) => { record.unseen.push(on) },
      artifact: () => false, tell: () => {}, dialog: () => undefined, answerDialog: () => false,
    })
    opened.push(record)
  })
  const [daemon, app] = link()
  pages.serve('box', app)
  const heard: PageEvent[] = []
  daemon.on('page.event', (event: PageEvent) => { heard.push(event) })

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
