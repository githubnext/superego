// What a machine only this computer's daemon links to needs besides calls (packages/daemon/src/away/carry.ts): byte
// streams through home (a terminal, a page's localhost), the pages its extensions drive in the user's apps, and its
// agent reading a pane in the user's window. Over real daemons.
import { createServer } from 'node:http'
import { createServer as listenTcp, type AddressInfo } from 'node:net'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { defineDaemonExtension, type DaemonApi } from '@superegotools/daemon'
import { Channels, FORWARD, pipeForward, RELAY, type PageDrive, type PaneActRequest, type RpcPeer, type ThreadInfo } from '@superegotools/protocol'
import { box, homeDaemon, talk, home, linked, until, workspace, type Workspace } from './owned-machines.ts'

let w: Workspace
beforeEach(async () => { w = await workspace(); for (const say of ['error', 'warn'] as const) vi.spyOn(console, say).mockImplementation(() => {}) })
afterEach(async () => { await w.end(); vi.restoreAllMocks() })

let api!: DaemonApi
let sunk = ''
/** On the box: a shell that shouts what it's told, and a pane that can be read. */
const tools = defineDaemonExtension({
  name: 'tools', version: '1.0.0', api: '^5.93', panes: { board: { about: 'a board', read: 'its cards' } },
  setup(superego) {
    api = superego
    // Says all it has at once, and goes on listening.
    superego.channel('tools.sink', (channel) => { channel.onData((bytes) => { sunk += Buffer.from(bytes).toString() }); channel.end() })
    superego.channel('tools.shell', (channel, { deny }: { deny?: boolean }) => {
      if (deny) throw new Error('No shell here')
      channel.onData((bytes) => channel.write(Buffer.from(Buffer.from(bytes).toString().toUpperCase())))
      channel.ended.then(() => channel.end(), () => {})
    })
  },
})
const open = (peer: RpcPeer, machine: string, kind: string, params: unknown = {}) => Channels.of(peer).open(RELAY, { machine, kind, params })

it('streams both ways to a machine it owns, whole and at the pace it is read, until it sleeps', async () => {
  const b = await box(w, 'box', [tools])
  const h = await homeDaemon(w, b)
  const { peer } = await h.client()
  const shell = await open(peer, h.id, 'tools.shell')
  let heard = 0
  const big = Buffer.alloc(3 * 1024 * 1024, 'a')
  let text = ''
  shell.onData(async (bytes) => { heard += bytes.length; if (text.length < 5) text += Buffer.from(bytes).toString().slice(0, 5) })
  await shell.write(big)
  await until(() => heard === big.length, 'all of it back')
  expect(text).toMatch(/^A+$/)
  shell.end()
  await shell.ended
  await expect(open(peer, h.id, 'tools.shell', { deny: true })).rejects.toThrow('No shell here')
  await expect(open(peer, h.id, 'upload', { name: 'x', mimeType: 'x', size: 1 })).rejects.toMatchObject({ kind: 'unknown_channel' })
  await expect(open(peer, 'nowhere', 'tools.shell')).rejects.toMatchObject({ kind: 'not_found' })
  // An agent's shell gets none.
  const agent = await h.client({ from: '7' })
  await expect(open(agent.peer, h.id, 'tools.shell')).rejects.toMatchObject({ kind: 'denied' })

  const left = await open(peer, h.id, 'tools.shell')
  const ended = left.ended.then(() => 'ended', (error: Error) => error.message)
  await h.api.machines.sleep(h.id)
  expect(await ended).toBe('It is going to sleep')
  await expect(open(peer, h.id, 'tools.shell')).rejects.toMatchObject({ kind: 'asleep' })
})

it('closes a stream the machine ended its half of, once nothing may be written there', async () => {
  const b = await box(w, 'box', [tools])
  const h = await home(w, b.owner)
  const id = await linked(h, b)
  sunk = ''
  const there = await h.relay.channel(id, 'tools.sink', {})
  await there.ended
  await there.write(Buffer.from('seeds'))
  await until(() => sunk === 'seeds')
  h.away.store.transaction(() => h.away.machines.change(id, { reserved: 'job' }))
  await until(() => there.write(Buffer.from('')).then(() => there.write(Buffer.from('.'))).then(() => false, () => true), 'it closed', 1_000)
})

it("loads a page of its localhost", async () => {
  const b = await box(w)
  const h = await homeDaemon(w, b)
  const { peer } = await h.client()
  const site = createServer((request, response) => { response.end(`seeds at ${request.url}`) })
  await new Promise<void>((resolve) => site.listen(0, '127.0.0.1', resolve))
  w.cleanups.push(() => site.close())
  // As the app's forward does it: a port here, each connection a stream there.
  const here = listenTcp({ allowHalfOpen: true }, (socket) => { open(peer, h.id, FORWARD, { port: (site.address() as AddressInfo).port }).then((channel) => pipeForward(channel, socket), () => socket.destroy()) })
  await new Promise<void>((resolve) => here.listen(0, '127.0.0.1', resolve))
  w.cleanups.push(() => here.close())
  expect(await (await fetch(`http://127.0.0.1:${(here.address() as AddressInfo).port}/farm`, { headers: { connection: 'close' } })).text()).toBe('seeds at /farm')
})

it("drives a page for its extensions in the user's app, the one showing it, saying whose it is", async () => {
  const b = await box(w, 'box', [tools])
  const h = await homeDaemon(w, b)
  const { id: thread } = await (await h.client()).there<ThreadInfo>('thread.start', { title: 'Farm' })
  await expect(api.pages.attach({ thread, pane: 'p' })).rejects.toMatchObject({ kind: 'no_page' })
  const app = async (page: 'none' | 'shown', features = ['pages', 'page-capture', 'page-machines']) => {
    const drives: (PageDrive & { machine?: string })[] = []
    const client = await h.client({ client: 'ownedtest-app', features })
    client.peer.handle('page.drive', (drive: PageDrive & { machine?: string }) => {
      drives.push(drive)
      if (drive.op === 'find') return { page }
      if (drive.op === 'attach') return { url: 'http://localhost:5173/', title: 'Farm' }
      if (drive.op === 'site') return { site: 'github.com', allowed: page === 'shown' }
      if (drive.op === 'capture') return { data: '', mimeType: 'image/png', width: 1, height: 1, url: drive.url }
      return drive.op === 'send' ? { value: 1 } : null
    })
    return { ...client, drives }
  }
  // One too old to tell whose page it is isn't asked: it would take it for this computer's.
  const old = await app('shown', ['pages'])
  const other = await app('none')
  const shown = await app('shown')
  const session = await api.pages.attach({ thread, pane: 'p' })
  expect(session.page.title).toBe('Farm')
  expect(shown.drives.map((d) => [d.op, d.machine])).toEqual([['find', h.id], ['attach', h.id]])
  expect(other.drives.map((d) => d.op)).toEqual(['find'])
  expect(await session.send('Runtime.evaluate')).toEqual({ value: 1 })
  const heard: unknown[] = []
  session.on('Page.loaded', (params) => heard.push(params))
  const id = (shown.drives.at(-1) as { session: string }).session
  // Another app can't speak for the page.
  other.peer.notify('page.event', { session: id, method: 'Page.loaded', params: { by: 'other' } })
  shown.peer.notify('page.event', { session: id, method: 'Page.loaded', params: { by: 'shown' } })
  await until(() => heard.length)
  expect(heard).toEqual([{ by: 'shown' }])
  expect(await api.pages.site(thread, 'https://github.com')).toEqual({ site: 'github.com', allowed: false })
  expect(await api.pages.capture(thread, { url: 'http://localhost:5173/' })).toMatchObject({ url: 'http://localhost:5173/' })
  // The app quits: the session is over there.
  shown.conn.destroy()
  await until(() => session.signal.aborted, 'the session to end')
  // The machine goes to sleep: the app lets go of its page.
  const second = await api.pages.attach({ thread, pane: 'p' })
  await h.api.machines.sleep(h.id)
  await until(() => other.drives.some((d) => d.op === 'detach'), 'the page let go of')
  expect(second).toBeDefined()
  expect(old.drives).toEqual([])
})

it("reads a pane in the window the user is in, and knows where that is, until the window goes", async () => {
  const b = await box(w, 'box', [tools])
  const h = await homeDaemon(w, b)
  const first = await h.client({ client: 'web' }), second = await h.client({ client: 'web' })
  const { id: thread } = await first.there<ThreadInfo>('thread.start', { title: 'Seeds' })
  const { panes } = await first.there<{ panes?: { id: string }[] }>('pane.open', { thread, kind: 'board' }).then(async () => (await first.there<ThreadInfo[]>('thread.list'))[0]!)
  const pane = panes![0]!.id
  const windows = { a: first, b: second }
  const asked: string[] = []
  for (const [name, client] of Object.entries(windows)) {
    await client.there('client.view', { window: name, thread, drawn: [pane], visible: [pane], focused: name === 'b' })
    client.peer.on('relay.event', ({ machine, method, params }: { machine: string; method: string; params: unknown }) => {
      const request = params as PaneActRequest
      if (method !== 'pane.act' || request.window !== name) return
      asked.push(name)
      void client.there('pane.answer', { request: request.request, claim: 'take' }).then(() => client.there('pane.answer', { request: request.request, answer: { ok: true, text: `Cards in ${name} of ${machine === h.id}` } }))
    })
  }
  const read = () => first.there<{ text: string }>('pane.act', { thread, pane, act: 'read' })
  expect((await read()).text).toContain('Cards in b of true')
  second.conn.destroy()
  await until(async () => (await read()).text.includes('Cards in a'), 'the other window asked')
  expect(asked[0]).toBe('b')
})

it("holds a refused message for the thread that takes its thread's place", async () => {
  const b = await box(w)
  const h = await home(w, b.owner)
  const id = await linked(h, b)
  const thread = await talk(h, id, 'one')
  h.away.store.run('INSERT INTO held (machine, thread, id, at, params, failed) VALUES (?, ?, ?, 1, ?, ?)', id, thread, 'two', JSON.stringify({ text: 'two' }), 'No')
  h.away.store.run('INSERT INTO held (machine, thread, id, at, params) VALUES (?, ?, ?, 2, ?)', id, thread, 'three', JSON.stringify({ text: 'three' }))
  const { created } = await h.call<{ created: ThreadInfo }>(id, 'thread.replace', { thread })
  expect(h.away.machines.held({ machine: id, thread })).toEqual([])
  expect(h.away.machines.held({ machine: id, thread: created.id })).toMatchObject([{ id: 'two', failed: 'No' }, { id: 'three' }])
  await h.call(id, 'thread.withdraw', { thread: created.id, submission: 'two' })
  await until(() => h.away.machines.held({ machine: id, thread: created.id }).length === 0)
  // One on its way as its thread was replaced, refused by the old one: the new one's to show.
  h.away.store.run('INSERT INTO held (machine, thread, id, at, params, sending) VALUES (?, ?, ?, 1, ?, 1)', id, thread, 'four', JSON.stringify({ text: 'four' }))
  await h.away.queue.pump(id)
  expect(h.away.machines.held({ machine: id, thread: created.id })).toMatchObject([{ id: 'four', failed: expect.any(String) }])
})
