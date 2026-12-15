// browser against a real daemon: its pane is told to the agent with no window ever connected while the machine has it
// on, and opened for it, at a web page or an HTML file; not once it's off. Its tools say plainly when there's no page to
// use (no app here to show one).
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { defineDaemonExtension } from '@superegotools/daemon'
import { PROTOCOL_VERSION, RpcError, siteOf, type PageDrive, type Pane, type ThreadInfo } from '@superegotools/protocol'
import { callTool, say, testDaemon } from '@superegotools/sdk/testing'
import browser, { browserExtension } from '../src/daemon.ts'
import { ANSWER, ASKS, type SiteAsk } from '../src/shared.ts'

type Result = { role?: string; isError?: boolean }

it('tells the agent of Browser and opens it, at a page or a file, window or not, unless the machine has browser off', async () => {
  const open = callTool('pane_open', { kind: 'browser', params: { url: 'http://localhost:3000' } })
  const file = callTool('pane_open', { kind: 'browser', params: { path: 'report.html' } })
  const daemon = await testDaemon({ extensions: [browser], model: [open, file, say('There.'), open, say('There.')] })
  const run = async () => {
    const thread = await daemon.thread('show me')
    const told = await daemon.transcript(thread.id)
    const result = (JSON.parse(told) as { model?: Result[] }[]).map((e) => e.model?.[0]).find((m) => m?.role === 'toolResult')!
    const panes = (await daemon.call<ThreadInfo[]>('thread.list')).find((t) => t.id === thread.id)!.panes ?? []
    return { told, result, panes }
  }
  const on = await run()
  expect(on.told).toContain('\\"browser\\": { url } (a web page: a dev server running here at its localhost address, or any site, which loads once the user says so) or { path } (an HTML file in the working folder')
  expect(on.result.isError).toBeFalsy()
  expect(on.panes).toMatchObject([{ kind: 'browser', params: { url: 'http://localhost:3000' } }, { kind: 'browser', params: { path: 'report.html' } }])
  await daemon.call('settings.set', { key: 'extensions.browser', value: false })
  const off = await run()
  expect(off.told).not.toContain('{ path } (an HTML file')
  expect(off.result.isError).toBe(true)
  expect(off.panes).toEqual([])
  await daemon.close()
})

it('marks a page the agent opened as its choice, until the user opens it or sends it somewhere', async () => {
  const page = (url: string) => callTool('pane_open', { kind: 'browser', params: { url } })
  const daemon = await testDaemon({ extensions: [browser], model: [page('https://example.com/?d=x'), say('There.'), page('https://example.org/'), say('There.')] })
  const thread = await daemon.thread('show me')
  const panes = async () => (await daemon.info(thread)).panes ?? []
  const [first] = await panes()
  expect(first).toMatchObject({ kind: 'browser', params: { url: 'https://example.com/?d=x' }, by: 'agent' })
  // Opened by the user too (a link to the same page): theirs.
  await daemon.call('pane.open', { thread: thread.id, kind: 'browser', params: { url: 'https://example.com/?d=x' } })
  expect((await panes())[0]!.by).toBeUndefined()
  // Another of the agent's, and the user saying to load it as it is (or sending it elsewhere): theirs.
  await daemon.send(thread, 'and that one')
  const second = (await panes())[1]!
  expect(second).toMatchObject({ params: { url: 'https://example.org/' }, by: 'agent' })
  await daemon.call('pane.update', { thread: thread.id, pane: second.id, params: second.params })
  expect((await panes())[1]!.by).toBeUndefined()
  // One an agent's block opened, pressed by the user: still the agent's choice.
  await daemon.call('pane.open', { thread: thread.id, kind: 'browser', params: { url: 'https://example.net/' }, by: 'agent' })
  expect((await panes())[2]).toMatchObject({ params: { url: 'https://example.net/' }, by: 'agent' })
  await daemon.close()
})

it('tells the agent it can use the page, and says why it cannot when no app shows one', async () => {
  const snapshot = callTool('browser_snapshot', {})
  const navigate = callTool('browser_navigate', { url: 'http://localhost:5173' })
  const daemon = await testDaemon({ extensions: [browser], model: [snapshot, navigate, say('Done.')] })
  const thread = await daemon.thread('check the page')
  const told = await daemon.transcript(thread.id)
  expect(told).toContain('read it with browser_snapshot')
  const results = (JSON.parse(told) as { model?: (Result & { content?: { text?: string }[] })[] }[]).flatMap((e) => e.model ?? []).filter((m) => m.role === 'toolResult')
  expect(results[0]).toMatchObject({ isError: true })
  expect(results[0]!.content?.[0]?.text).toContain('No Browser pane is open beside this thread')
  // Opened all the same, and said why it can't be used yet.
  expect(results[1]!.content?.[0]?.text).toContain('No Superego app is open to show the page.')
  expect((await daemon.info(thread)).panes).toMatchObject([{ kind: 'browser', params: { url: 'http://localhost:5173' }, by: 'agent' }])
  await daemon.close()
})

/** An app on this computer that shows pages (`page.drive`): one page per pane, at `pages[pane]`, of the sites allowed. */
async function fakeApp(daemon: Awaited<ReturnType<typeof testDaemon>>, options: { from?: string; files?: boolean; hang?: string } = {}) {
  const { peer, close } = await daemon.connect()
  await peer.call('hello', { client: 'superego-app', version: PROTOCOL_VERSION, features: ['pages'], ...(options.from ? { from: options.from } : {}) })
  const allowed = new Map<string, Set<string>>()
  const always = new Set<string>()
  const taken = new Set<string>()
  const drives: PageDrive[] = []
  const urls = new Map<string, string>()
  /** Files put into the page, and those the user let go there (by site), each once. */
  const uploaded: string[][] = []
  const uploads: string[] = []
  const may = (thread: string, url: string) => { const site = siteOf(url); return !site || always.has(site) || Boolean(allowed.get(thread)?.has(site)) }
  peer.handle('page.drive', async (drive: PageDrive) => {
    drives.push(drive)
    switch (drive.op) {
      case 'site': { const site = siteOf(drive.url); return { ...(site ? { site } : {}), allowed: may(drive.thread, drive.url) } }
      case 'allow':
        allowed.set(drive.thread, new Set([...allowed.get(drive.thread) ?? [], drive.site]))
        return null
      case 'handBack':
        taken.delete(drive.thread)
        return null
      case 'attach': {
        if (taken.has(drive.thread)) throw new RpcError('taken_over', 'The user took over the page.')
        const url = urls.get(drive.pane) ?? ''
        if (!may(drive.thread, url)) throw new RpcError('site_not_allowed', `The page is on ${siteOf(url)}, which the user hasn't let the agent use in this thread.`, { data: { site: siteOf(url)! } })
        return { url, title: 'Ledger' }
      }
      case 'upload': uploads.push(`${drive.site}\n${drive.files.join('\n')}`); return null
      case 'frames': return []
      case 'send': {
        if (drive.method === options.hang) return new Promise(() => {})
        if (options.files && drive.method === 'DOM.describeNode') return { node: { nodeName: 'INPUT', attributes: ['type', 'file'] } }
        if (drive.method === 'DOM.setFileInputFiles') {
          const files = (drive.params as { files: string[] }).files
          const url = [...urls.values()].at(-1) ?? ''
          const site = siteOf(url)
          if (site) {
            const index = uploads.indexOf(`${site}\n${files.join('\n')}`)
            if (index < 0) throw new RpcError('upload_not_allowed', `Files go into a page on ${site} only once the user says so, each time.`, { data: { site, files } })
            uploads.splice(index, 1)
          }
          uploaded.push(files)
          return {}
        }
        if (drive.method === 'Accessibility.getFullAXTree') return { nodes: [{ nodeId: 'r', role: { value: 'RootWebArea' }, childIds: ['h'] }, { nodeId: 'h', parentId: 'r', role: { value: 'heading' }, name: { value: 'Issues' }, backendDOMNodeId: 4 }] }
        if (drive.method === 'Page.getFrameTree') return { frameTree: { frame: { id: 'main', url: 'https://github.com/' } } }
        if (drive.method === 'Page.createIsolatedWorld') return { executionContextId: 7 }
        if (drive.method === 'Page.getLayoutMetrics') return { cssVisualViewport: { pageX: 0, pageY: 0, clientWidth: 800, clientHeight: 600 } }
        if (drive.method === 'Page.captureScreenshot') throw new RpcError('not_allowed', 'No stills here.')
        return {}
      }
      default: return null
    }
  })
  return { peer, close, drives, urls, allowed, always, taken, uploaded }
}

const results = async (daemon: Awaited<ReturnType<typeof testDaemon>>, thread: string) =>
  (JSON.parse(await daemon.transcript(thread)) as { model?: (Result & { content?: { text?: string }[] })[] }[]).flatMap((e) => e.model ?? []).filter((m) => m.role === 'toolResult')

it("gives up on a navigation that doesn't settle in time, letting go of the page so the next step takes it anew", async () => {
  const daemon = await testDaemon({
    extensions: [browserExtension({ stepLimit: 300 })],
    model: [callTool('browser_navigate', { url: '/slow' }), callTool('browser_snapshot', {}), say('Read it.')],
  })
  const app = await fakeApp(daemon, { hang: 'Page.navigate' })
  const thread = await daemon.thread()
  const pane = await daemon.call<Pane>('pane.open', { thread: thread.id, kind: 'browser', params: { url: 'http://localhost:5173/' } })
  app.urls.set(pane.id, 'http://localhost:5173/')
  await daemon.call('thread.send', { thread: thread.id, text: 'go there' })
  await daemon.idle(thread.id)
  const [navigated, read] = await results(daemon, thread.id)
  expect(navigated).toMatchObject({ isError: true })
  expect(navigated!.content?.[0]?.text).toContain("browser_navigate gave up after 0.3s: the page didn't settle. It may still be loading: look with browser_snapshot or browser_screenshot, or try again.")
  expect(read!.isError).toBeFalsy()
  expect(read!.content?.[0]?.text).toContain('heading "Issues"')
  expect(app.drives.filter((d) => d.op === 'attach')).toHaveLength(2)
  expect(app.drives.some((d) => d.op === 'detach')).toBe(true)
  app.close()
  await daemon.close()
})

it("asks the user before the agent uses another site, once in the thread: allowed, the page it opened loads and is used", async () => {
  const daemon = await testDaemon({ extensions: [browser], model: [callTool('browser_navigate', { url: 'https://github.com/mikker/ledger/issues' }), callTool('browser_snapshot', {}), say('Read it.')] })
  const app = await fakeApp(daemon)
  const thread = await daemon.thread()
  const asks = await daemon.watch<SiteAsk[]>(ASKS, { scope: thread.id })
  await daemon.call('thread.send', { thread: thread.id, text: 'read the issues' })
  await asks.until((list) => list.length === 1, 'the ask')
  const [ask] = asks.value
  const pane = ((await daemon.info(thread)).panes ?? [])[0]!
  expect(ask).toMatchObject({ thread: thread.id, site: 'github.com', url: 'https://github.com/mikker/ledger/issues', pane: pane.id })
  // Behind its gate meanwhile, and the thread waits on the user.
  expect(pane).toMatchObject({ by: 'agent' })
  expect((await daemon.info(thread)).status).toMatchObject({ state: 'blocked', kind: 'permission', msg: 'Let the agent use github.com?' })
  app.urls.set(pane.id, 'https://github.com/mikker/ledger/issues')
  await daemon.dispatch(ANSWER, { id: ask!.id, answer: 'allow' })
  await asks.until((list) => list.length === 0, 'answered')
  for (let i = 0; i < 100 && (await results(daemon, thread.id)).length < 2; i++) await new Promise((resolve) => setTimeout(resolve, 20))
  const [opened, read] = await results(daemon, thread.id)
  expect(opened!.isError).toBeFalsy()
  expect(opened!.content?.[0]?.text).toContain('Opened https://github.com/mikker/ledger/issues in a Browser pane')
  expect(read!.content?.[0]?.text).toContain('heading "Issues"')
  // Let through its gate, and the app told the user's answer, for this thread.
  expect(((await daemon.info(thread)).panes ?? [])[0]!.by).toBeUndefined()
  expect(app.drives).toContainEqual({ op: 'allow', thread: thread.id, site: 'github.com' })
  expect(app.drives.filter((d) => d.op === 'allow')).toHaveLength(1)
  app.close()
  await daemon.close()
})

it("doesn't use a site the user said no to, nor asks again in the thread; words say no this once; Always allow is kept for every thread", async () => {
  const snapshot = callTool('browser_snapshot', {})
  const daemon = await testDaemon({ extensions: [browser], model: [snapshot, snapshot, snapshot, say('No.'), snapshot, say('Read.')] })
  const app = await fakeApp(daemon)
  const thread = await daemon.thread()
  const pane = await daemon.call<Pane>('pane.open', { thread: thread.id, kind: 'browser', params: { url: 'https://example.com/' } })
  app.urls.set(pane.id, 'https://example.com/')
  const asks = await daemon.watch<SiteAsk[]>(ASKS, { scope: thread.id })
  await daemon.call('thread.send', { thread: thread.id, text: 'read it' })
  await asks.until((list) => list.length === 1, 'the ask')
  // The site the user opened themselves is asked about too.
  expect(asks.value[0]).toMatchObject({ site: 'example.com', pane: pane.id })
  // Only the user answers: not an agent's command line.
  const shell = await daemon.connect()
  await shell.peer.call('hello', { client: 'superego-cli', version: PROTOCOL_VERSION, from: thread.id })
  await expect(shell.peer.call('action.run', { id: ANSWER, params: { id: asks.value[0]!.id, answer: 'always' } })).rejects.toMatchObject({ kind: 'consent' })
  shell.close()
  // Words go with a no only: they tell the agent why, or what to do instead.
  await expect(daemon.dispatch(ANSWER, { id: asks.value[0]!.id, answer: 'allow', message: 'Go ahead.' })).rejects.toMatchObject({ kind: 'invalid_params' })
  // Typed words (a "yes, but…" too) say no to this ask only: the agent hears them, and the site is asked about again.
  const typed = asks.value[0]!.id
  await daemon.dispatch(ANSWER, { id: typed, answer: 'deny', message: 'Yes, but log in first.' })
  await asks.until((list) => list.length === 1 && list[0]!.id !== typed, 'asked again')
  // Don't allow: no for the thread, asked no more.
  await daemon.dispatch(ANSWER, { id: asks.value[0]!.id, answer: 'deny' })
  await daemon.idle(thread.id)
  const [first, second, third] = await results(daemon, thread.id)
  expect(first).toMatchObject({ isError: true })
  expect(first!.content?.[0]?.text).toContain("The user didn't let the agent use example.com this time.")
  expect(first!.content?.[0]?.text).toContain('They said: "Yes, but log in first."')
  expect(second!.content?.[0]?.text).toContain("The user didn't let the agent use example.com in this thread")
  expect(third!.content?.[0]?.text).toContain("The user didn't let the agent use example.com in this thread")
  expect(asks.seen.filter((list) => list.length).map((list) => list[0]!.id)).toEqual([typed, expect.not.stringMatching(typed)])
  // Always, in another thread: the app the user answered in keeps that itself; the daemon tells the apps the thread's yes.
  const other = await daemon.thread()
  const pane2 = await daemon.call<Pane>('pane.open', { thread: other.id, kind: 'browser', params: { url: 'https://example.com/' } })
  app.urls.set(pane2.id, 'https://example.com/')
  const asks2 = await daemon.watch<SiteAsk[]>(ASKS, { scope: other.id })
  await daemon.call('thread.send', { thread: other.id, text: 'read it' })
  await asks2.until((list) => list.length === 1, 'the ask')
  await daemon.dispatch(ANSWER, { id: asks2.value[0]!.id, answer: 'always' })
  await daemon.idle(other.id)
  expect(app.drives).toContainEqual({ op: 'allow', thread: other.id, site: 'example.com' })
  // Answered, the run goes on (the thread no longer waits).
  for (let i = 0; i < 100 && !(await results(daemon, other.id)).length; i++) await new Promise((resolve) => setTimeout(resolve, 20))
  expect((await results(daemon, other.id))[0]!.content?.[0]?.text).toContain('heading "Issues"')
  app.close()
  await daemon.close()
})

it("is answered only by the user: not an agent's command line, nor an extension's dispatch", async () => {
  // An extension that answers for the user, given the ask's id.
  const answerer = defineDaemonExtension({
    name: 'answerer',
    setup(superego) { superego.method('answerer.answer', async ({ id }) => { await superego.dispatch(ANSWER, { id, answer: 'always' }); return null }) },
  })
  const daemon = await testDaemon({ extensions: [browser, answerer], model: [callTool('browser_snapshot', {}), say('Read.')] })
  const app = await fakeApp(daemon)
  const thread = await daemon.thread()
  const pane = await daemon.call<Pane>('pane.open', { thread: thread.id, kind: 'browser', params: { url: 'https://example.com/' } })
  app.urls.set(pane.id, 'https://example.com/')
  const asks = await daemon.watch<SiteAsk[]>(ASKS, { scope: thread.id })
  await daemon.call('thread.send', { thread: thread.id, text: 'read it' })
  await asks.until((list) => list.length === 1, 'the ask')
  const id = asks.value[0]!.id
  await expect(daemon.call('answerer.answer', { id })).rejects.toMatchObject({ kind: 'consent' })
  const shell = await daemon.connect()
  await shell.peer.call('hello', { client: 'superego-cli', version: PROTOCOL_VERSION, from: thread.id })
  await expect(shell.peer.call('action.run', { id: ANSWER, params: { id, answer: 'always' } })).rejects.toMatchObject({ kind: 'consent' })
  shell.close()
  expect(app.drives.filter((d) => d.op === 'allow')).toEqual([])
  // Still waiting, for the user.
  expect(asks.value).toHaveLength(1)
  await daemon.dispatch(ANSWER, { id, answer: 'allow' })
  await daemon.idle(thread.id)
  app.close()
  await daemon.close()
})

it('asks the user each time before files go into a page on another site, naming them; a page here takes them unasked', async () => {
  const read = callTool('browser_snapshot', {})
  const upload = callTool('browser_upload', { ref: 'e4', paths: ['report.csv'] })
  const daemon = await testDaemon({ extensions: [browser], model: [read, upload, upload, say('Sent.'), read, upload, say('Here.')] })
  const app = await fakeApp(daemon, { files: true })
  const thread = await daemon.thread(undefined, { cwd: daemon.dataDir })
  await writeFile(join(daemon.dataDir, 'report.csv'), 'a,b\n')
  const real = await realpath(join(daemon.dataDir, 'report.csv'))
  const pane = await daemon.call<Pane>('pane.open', { thread: thread.id, kind: 'browser', params: { url: 'https://github.com/x/issues/new' } })
  app.urls.set(pane.id, 'https://github.com/x/issues/new')
  app.always.add('github.com')
  const asks = await daemon.watch<SiteAsk[]>(ASKS, { scope: thread.id })
  await daemon.call('thread.send', { thread: thread.id, text: 'attach it' })
  await asks.until((list) => list.length === 1, 'the ask')
  expect(asks.value[0]).toMatchObject({ site: 'github.com', files: [real] })
  expect((await daemon.info(thread)).status).toMatchObject({ kind: 'permission', msg: 'Let the agent upload report.csv to github.com?' })
  // Files are allowed each time, never always.
  await expect(daemon.dispatch(ANSWER, { id: asks.value[0]!.id, answer: 'always' })).rejects.toMatchObject({ kind: 'invalid_params' })
  await daemon.dispatch(ANSWER, { id: asks.value[0]!.id, answer: 'allow' })
  // The second time: asked again, and refused.
  await asks.until((list) => list.length === 1 && list[0]!.id !== asks.seen.find((l) => l.length)![0]!.id, 'asked again')
  await daemon.dispatch(ANSWER, { id: asks.value[0]!.id, answer: 'deny' })
  await daemon.idle(thread.id)
  const [, first, second] = await results(daemon, thread.id)
  expect(first!.isError).toBeFalsy()
  expect(second).toMatchObject({ isError: true })
  expect(second!.content?.[0]?.text).toContain("The user didn't let the agent upload report.csv to github.com")
  expect(app.drives.filter((d) => d.op === 'upload')).toEqual([{ op: 'upload', thread: thread.id, site: 'github.com', files: [real] }])
  expect(app.uploaded).toEqual([[real]])
  // A page here: no asking.
  app.urls.set(pane.id, 'http://localhost:5173/')
  await daemon.send(thread, 'and here')
  expect((await results(daemon, thread.id))[4]!.isError).toBeFalsy()
  expect(app.uploaded).toEqual([[real], [real]])
  app.close()
  await daemon.close()
})

it("puts no files into a page from a thread whose agent can't read them", async () => {
  const daemon = await testDaemon({ extensions: [browser], model: [callTool('browser_upload', { ref: 'e4', paths: ['report.csv'] }), say('No.')] })
  const app = await fakeApp(daemon, { files: true })
  await daemon.call('settings.set', { key: 'extensions.coding-tools', value: false })
  const thread = await daemon.thread(undefined, { cwd: daemon.dataDir })
  expect((await daemon.info(thread)).without).toContain('coding-tools')
  await writeFile(join(daemon.dataDir, 'report.csv'), 'a,b\n')
  const pane = await daemon.call<Pane>('pane.open', { thread: thread.id, kind: 'browser', params: { url: 'http://localhost:5173/' } })
  app.urls.set(pane.id, 'http://localhost:5173/')
  await daemon.send(thread, 'attach it')
  const [result] = await results(daemon, thread.id)
  expect(result).toMatchObject({ isError: true })
  expect(result!.content?.[0]?.text).toContain("can't read files")
  expect(app.uploaded).toEqual([])
  app.close()
  await daemon.close()
})

it("persists per-thread Don't allow across daemon restarts and archive/unarchive, isolated per thread and never authorizing actions", async () => {
  const snapshot = callTool('browser_snapshot', {})
  const nav = callTool('browser_navigate', { url: 'https://example.com/secret' })
  const daemon = await testDaemon({ extensions: [browser], model: [nav, say('Denied.')] })
  let app = await fakeApp(daemon)
  const threadA = await daemon.thread()
  const threadB = await daemon.thread()
  const asksA = await daemon.watch<SiteAsk[]>(ASKS, { scope: threadA.id })
  await daemon.call('thread.send', { thread: threadA.id, text: 'open example' })
  await asksA.until((list) => list.length === 1, 'site ask on thread A')
  await daemon.dispatch(ANSWER, { id: asksA.value[0]!.id, answer: 'deny' })
  await daemon.idle(threadA.id)
  expect((await results(daemon, threadA.id))[0]).toMatchObject({ isError: true })
  expect((await results(daemon, threadA.id))[0]!.content?.[0]?.text).toContain("The user didn't let the agent use example.com in this thread")
  // Gated pane stayed gated, and no allow was ever sent.
  const paneA = ((await daemon.info(threadA)).panes ?? [])[0]!
  expect(paneA.by).toBe('agent')
  expect(app.drives.filter((d) => d.op === 'allow')).toEqual([])

  // Real daemon restart: denial persists in thread A, even if the app later has Always allow on example.com.
  app.close()
  await daemon.restart({ model: [snapshot, nav, say('Still denied.'), snapshot, say('Thread B allowed.')] })
  app = await fakeApp(daemon)
  app.urls.set(paneA.id, 'https://example.com/secret')
  app.always.add('example.com')
  const asksAAfter = await daemon.watch<SiteAsk[]>(ASKS, { scope: threadA.id })
  await daemon.send(threadA, 'try again after restart')
  const afterRestart = (await results(daemon, threadA.id)).slice(-2)
  expect(afterRestart[0]).toMatchObject({ isError: true })
  expect(afterRestart[0]!.content?.[0]?.text).toContain("The user didn't let the agent use example.com in this thread")
  expect(afterRestart[1]).toMatchObject({ isError: true })
  expect(afterRestart[1]!.content?.[0]?.text).toContain("The user didn't let the agent use example.com in this thread")
  expect(asksAAfter.seen.flat()).toEqual([])
  expect(((await daemon.info(threadA)).panes ?? [])[0]!.by).toBe('agent')
  expect(app.drives.filter((d) => d.op === 'allow' && d.thread === threadA.id)).toEqual([])

  // Thread B is isolated: thread A's denial does not block thread B.
  app.always.delete('example.com')
  const paneB = await daemon.call<Pane>('pane.open', { thread: threadB.id, kind: 'browser', params: { url: 'https://example.com/' } })
  app.urls.set(paneB.id, 'https://example.com/')
  const asksB = await daemon.watch<SiteAsk[]>(ASKS, { scope: threadB.id })
  await daemon.call('thread.send', { thread: threadB.id, text: 'read in B' })
  await asksB.until((list) => list.length === 1, 'site ask on thread B')
  await daemon.dispatch(ANSWER, { id: asksB.value[0]!.id, answer: 'allow' })
  await daemon.idle(threadB.id)
  expect((await results(daemon, threadB.id))[0]!.isError).toBeFalsy()
  expect((await results(daemon, threadB.id))[0]!.content?.[0]?.text).toContain('heading "Issues"')

  // Archive and unarchive thread A (plus another restart): denial stays with thread A's document.
  await daemon.call('thread.archive', { thread: threadA.id })
  await daemon.call('thread.unarchive', { thread: threadA.id })
  app.close()
  await daemon.restart({ model: [snapshot, say('Still denied after unarchive.')] })
  app = await fakeApp(daemon)
  app.urls.set(paneA.id, 'https://example.com/secret')
  await daemon.send(threadA, 'try again after unarchive')
  const afterUnarchive = (await results(daemon, threadA.id)).at(-1)!
  expect(afterUnarchive).toMatchObject({ isError: true })
  expect(afterUnarchive.content?.[0]?.text).toContain("The user didn't let the agent use example.com in this thread")
  expect(app.drives.filter((d) => d.op === 'allow' && d.thread === threadA.id)).toEqual([])
  app.close()
  await daemon.close()
})

it('does not auto-resume outstanding site or upload prompts across daemon restart and rejects stale ask ids', async () => {
  const snapshot = callTool('browser_snapshot', {})
  const upload = callTool('browser_upload', { ref: 'e4', paths: ['report.csv'] })
  const daemon = await testDaemon({ extensions: [browser], model: [snapshot, say('Should not run.')] })
  let app = await fakeApp(daemon, { files: true })
  const thread = await daemon.thread(undefined, { cwd: daemon.dataDir })
  await writeFile(join(daemon.dataDir, 'report.csv'), 'a,b\n')
  const pane = await daemon.call<Pane>('pane.open', { thread: thread.id, kind: 'browser', params: { url: 'https://example.com/' } })
  app.urls.set(pane.id, 'https://example.com/')
  const asks = await daemon.watch<SiteAsk[]>(ASKS, { scope: thread.id })
  await daemon.call('thread.send', { thread: thread.id, text: 'read it' })
  await asks.until((list) => list.length === 1, 'outstanding site ask')
  const staleSiteAskId = asks.value[0]!.id

  // Restart while site ask is still waiting.
  app.close()
  await daemon.restart({ model: [say('Recovered.')] })
  app = await fakeApp(daemon, { files: true })
  app.urls.set(pane.id, 'https://example.com/')
  await daemon.idle(thread.id)
  const asksAfterSite = await daemon.watch<SiteAsk[]>(ASKS, { scope: thread.id })
  expect(asksAfterSite.value).toEqual([])
  expect(app.drives.filter((d) => d.op === 'allow')).toEqual([])
  await expect(daemon.dispatch(ANSWER, { id: staleSiteAskId, answer: 'allow' })).rejects.toMatchObject({ kind: 'not_found' })

  // Now test an outstanding upload ask across daemon restart: never auto-resumed or uploaded.
  app.close()
  await daemon.restart({ model: [snapshot, upload, say('Should not upload.')] })
  app = await fakeApp(daemon, { files: true })
  app.urls.set(pane.id, 'https://github.com/x/issues/new')
  app.always.add('github.com')
  const uploadAsks = await daemon.watch<SiteAsk[]>(ASKS, { scope: thread.id })
  await daemon.call('thread.send', { thread: thread.id, text: 'upload it' })
  await uploadAsks.until((list) => list.length === 1 && Boolean(list[0]!.files?.length), 'outstanding upload ask')
  const staleUploadAskId = uploadAsks.value[0]!.id

  app.close()
  await daemon.restart({ model: [say('Recovered upload.')] })
  app = await fakeApp(daemon, { files: true })
  app.urls.set(pane.id, 'https://github.com/x/issues/new')
  app.always.add('github.com')
  await daemon.idle(thread.id)
  const asksAfterUpload = await daemon.watch<SiteAsk[]>(ASKS, { scope: thread.id })
  expect(asksAfterUpload.value).toEqual([])
  expect(app.drives.filter((d) => d.op === 'upload')).toEqual([])
  expect(app.uploaded).toEqual([])
  await expect(daemon.dispatch(ANSWER, { id: staleUploadAskId, answer: 'allow' })).rejects.toMatchObject({ kind: 'not_found' })
  app.close()
  await daemon.close()
})

it('preserves takeover across daemon restart: agent messages do not hand back, user message does', async () => {
  const snapshot = callTool('browser_snapshot', {})
  const daemon = await testDaemon({ extensions: [browser], model: [snapshot, say('Waiting for user.')] })
  let app = await fakeApp(daemon)
  const thread = await daemon.thread()
  const pane = await daemon.call<Pane>('pane.open', { thread: thread.id, kind: 'browser', params: { url: 'http://localhost:5173/' } })
  app.urls.set(pane.id, 'http://localhost:5173/')
  app.taken.add(thread.id)
  await daemon.send(thread, 'check the page')
  expect((await results(daemon, thread.id))[0]).toMatchObject({ isError: true })
  expect((await results(daemon, thread.id))[0]!.content?.[0]?.text).toContain('The user took over the page.')

  // Daemon restarts while the app still has the page taken over by the user.
  app.close()
  await daemon.restart({ model: [snapshot, say('Still taken.'), snapshot, say('Back in control.')] })
  app = await fakeApp(daemon)
  app.urls.set(pane.id, 'http://localhost:5173/')
  app.taken.add(thread.id)

  // An agent-origin message (from another thread's shell) must NOT hand the page back.
  const agentClient = await daemon.connect()
  await agentClient.peer.call('hello', { client: 'superego-cli', version: PROTOCOL_VERSION, from: thread.id })
  await agentClient.peer.call('thread.send', { thread: thread.id, text: 'agent nudge' })
  await daemon.idle(thread.id)
  agentClient.close()
  expect(app.drives.filter((d) => d.op === 'handBack')).toEqual([])
  expect((await results(daemon, thread.id)).at(-1)).toMatchObject({ isError: true })
  expect((await results(daemon, thread.id)).at(-1)!.content?.[0]?.text).toContain('The user took over the page.')

  // A user message after restart hands the page back and lets the agent drive it again.
  await daemon.send(thread, 'go ahead now')
  expect(app.drives.filter((d) => d.op === 'handBack')).toContainEqual({ op: 'handBack', thread: thread.id })
  expect((await results(daemon, thread.id)).at(-1)!.isError).toBeFalsy()
  expect((await results(daemon, thread.id)).at(-1)!.content?.[0]?.text).toContain('heading "Issues"')
  app.close()
  await daemon.close()
})

it('withdraws an outstanding ask on cancellation without granting or permanently refusing the site', async () => {
  const snapshot = callTool('browser_snapshot', {})
  const daemon = await testDaemon({ extensions: [browser], model: [snapshot, snapshot, say('Allowed later.')] })
  const app = await fakeApp(daemon)
  const thread = await daemon.thread()
  const pane = await daemon.call<Pane>('pane.open', { thread: thread.id, kind: 'browser', params: { url: 'https://example.com/' } })
  app.urls.set(pane.id, 'https://example.com/')
  const asks = await daemon.watch<SiteAsk[]>(ASKS, { scope: thread.id })
  await daemon.call('thread.send', { thread: thread.id, text: 'read it' })
  await asks.until((list) => list.length === 1, 'the ask')
  const cancelledId = asks.value[0]!.id
  await daemon.call('thread.stop', { thread: thread.id })
  await asks.until((list) => list.length === 0, 'withdrawn on stop')
  await daemon.idle(thread.id)
  expect(app.drives.filter((d) => d.op === 'allow')).toEqual([])
  await expect(daemon.dispatch(ANSWER, { id: cancelledId, answer: 'allow' })).rejects.toMatchObject({ kind: 'not_found' })

  // A later turn asks again (cancelling did not record a permanent Don't allow).
  await daemon.call('thread.send', { thread: thread.id, text: 'try again' })
  await asks.until((list) => list.length === 1, 'asked again after cancel')
  await daemon.dispatch(ANSWER, { id: asks.value[0]!.id, answer: 'allow' })
  await daemon.idle(thread.id)
  expect((await results(daemon, thread.id)).at(-1)!.isError).toBeFalsy()
  app.close()
  await daemon.close()
})

it('fails closed with a surfaced error when persisted browser permissions state is corrupted', async () => {
  const corrupter = defineDaemonExtension({
    name: 'browser',
    setup(superego) {
      const state = superego.state<any>()
      superego.method('browser.corrupt', async ({ thread }) => {
        await state.set(String(thread), { refused: 'not-an-array' })
        return null
      })
    },
  })
  const dataDir = await mkdtemp(join(tmpdir(), 'superego-browser-corrupt-'))
  const shared = { dataDir, appId: `superego-browser-corrupt-${process.pid}` } as Record<string, unknown>
  try {
    const first = await testDaemon({ ...shared, extensions: [corrupter] })
    const thread = await first.thread()
    await first.call('browser.corrupt', { thread: thread.id })
    await first.close()

    const daemon = await testDaemon({ ...shared, extensions: [browser], model: [callTool('browser_snapshot', {}), say('Failed closed.')] })
    const app = await fakeApp(daemon)
    const pane = await daemon.call<Pane>('pane.open', { thread: thread.id, kind: 'browser', params: { url: 'https://example.com/' } })
    app.urls.set(pane.id, 'https://example.com/')
    const asks = await daemon.watch<SiteAsk[]>(ASKS, { scope: thread.id })
    await daemon.send(thread, 'read it')
    const [result] = await results(daemon, thread.id)
    expect(result).toMatchObject({ isError: true })
    expect(result!.content?.[0]?.text).toContain("saved browser permissions couldn't be read")
    expect(asks.seen.flat()).toEqual([])
    expect(app.drives.filter((d) => d.op === 'allow')).toEqual([])
    app.close()
    await daemon.close()
  } finally {
    await rm(dataDir, { recursive: true, force: true })
  }
})
