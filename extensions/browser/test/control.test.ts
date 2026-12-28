// Who has a Browser pane's page (control.ts): what's said from what each party knows, and the daemon half's part of it
// against a real daemon and an app made up here: the agent's step and picture while it has the page, the user's take-over
// and hand-back in each pane alone, failing out loud, over restarts, and never an answer given for them.
import { expect, it, vi } from 'vitest'
import { defineDaemonExtension } from '@superegotools/daemon'
import { PAGE_EVENTS, PROTOCOL_VERSION, RpcError, type Pane } from '@superegotools/protocol'
import { callTool, callTools, say, testDaemon } from '@superegotools/sdk/testing'
// The agent's questions, as agent-ui asks them (not a dependency of browser's: its source, as a sibling).
import agentUi from '../../agent-ui/src/daemon.ts'
import { ANSWER as REPLY, WAITING, type Waiting } from '../../agent-ui/src/shared.ts'
import browser from '../src/daemon.ts'
import { browserState, type BrowserState } from '../src/browser-state.ts'
import { controlOf, HAND_BACK, KEPT, LIVE, stepLabel, type Kept, type LivePages } from '../src/control.ts'
import { ANSWER, ASKS, type SiteAsk } from '../src/shared.ts'
import { fakeApp, results } from './fake-app.ts'

type Daemon = Awaited<ReturnType<typeof testDaemon>>
const snapshot = callTool('browser_snapshot', {})
const ask = () => callTool('ask_user', { question: 'Sign in, then tell me.' })
const on = (pane: Pane) => ({ name: 'browser_snapshot', args: { pane: pane.id } })

/** A thread with `count` Browser panes, and what's said of them. */
async function open(daemon: Daemon, app: Awaited<ReturnType<typeof fakeApp>>, urls = ['http://localhost:5173/']) {
  const thread = await daemon.thread()
  const panes: Pane[] = []
  for (const url of urls) {
    const pane = await daemon.call<Pane>('pane.open', { thread: thread.id, kind: 'browser', params: { url } })
    app.urls.set(pane.id, url)
    panes.push(pane)
  }
  return { thread, panes, pane: panes[0]!, ...await watch(daemon, thread.id) }
}
const watch = async (daemon: Daemon, scope: string) => ({
  live: await daemon.watch<LivePages>(LIVE, { scope }), kept: await daemon.watch<Kept>(KEPT, { scope }), waiting: await daemon.watch<Waiting[]>(WAITING, { scope }),
})
const holds = (kept: { value: Kept }) => Object.fromEntries(Object.entries(kept.value?.holds ?? {}).map(([pane, { state }]) => [pane, state]))
const send = (daemon: Daemon, thread: string, text: string) => daemon.call('thread.send', { thread, text })

it('says what the agent does with the page, then that the user has it; handing it back answers nothing for them', async () => {
  const daemon = await testDaemon({ extensions: [browser, agentUi], model: [snapshot, ask(), snapshot, say('Read.')] })
  const app = await fakeApp(daemon, { stills: true })
  const { thread, pane, live, kept, waiting } = await open(daemon, app)
  await send(daemon, thread.id, 'read it')
  await waiting.until((list) => list.length === 1, 'the question')
  // Its step by its tool alone, and the picture it kept for the transcript.
  const held = live.value[pane.id]!
  expect(held).toMatchObject({ unseen: false, step: { tool: 'browser_snapshot', state: 'done' }, preview: { mimeType: 'image/jpeg' } })
  expect(live.seen.map((pages) => pages[pane.id]?.step?.state)).toContain('working')
  expect(JSON.stringify(held)).not.toMatch(/localhost|Issues|Ledger/)
  // The page goes elsewhere: the picture is of another.
  app.event(pane.id, 'Page.frameNavigated', { frame: { id: 'main', url: 'http://localhost:5173/next' } })
  await live.until((pages) => !pages[pane.id]?.preview, 'no picture')
  app.take(thread.id, pane.id)
  await kept.until(() => holds(kept)[pane.id] === 'taken', 'taken')
  expect(live.value).toEqual({})
  expect(kept.value.holds![pane.id]!.host).toBe(held.host)
  // Handed back: the app heard which, and the question waits on.
  expect(await daemon.dispatch(HAND_BACK, { thread: thread.id, pane: pane.id })).toEqual({ next: 'question' })
  expect(app.drives.filter((d) => d.op === 'handBack')).toEqual([{ op: 'handBack', thread: thread.id, pane: pane.id }])
  expect(holds(kept)).toEqual({ [pane.id]: 'handedBack' })
  expect(waiting.value).toHaveLength(1)
  expect(await results(daemon, thread.id)).toHaveLength(1)
  // The user answers it: the agent has the page again.
  await daemon.dispatch(REPLY, { id: waiting.value[0]!.id, text: 'Go on' })
  await daemon.idle(thread.id)
  expect((await results(daemon, thread.id)).at(-1)!.isError).toBeFalsy()
  await kept.until(() => !Object.keys(holds(kept)).length, 'nothing left')
  await live.until((pages) => !Object.keys(pages).length, 'let go of')
  app.close()
  await daemon.close()
})

it("says so when it can't be handed back, and it stays the user's; only they hand it back", async () => {
  const other = defineDaemonExtension({
    name: 'other',
    setup(superego) { superego.method('other.handBack', async (params) => { await superego.dispatch(HAND_BACK, params as Record<string, unknown>); return null }) },
  })
  const daemon = await testDaemon({ extensions: [browser, other], model: [snapshot, say('You have it.'), say('Still.')] })
  let app = await fakeApp(daemon)
  const { thread, pane, kept } = await open(daemon, app)
  app.taken.set(pane.id, thread.id)
  await daemon.send(thread, 'read it')
  await kept.until(() => holds(kept)[pane.id] === 'wanted', 'asked for')
  const params = { thread: thread.id, pane: pane.id }
  await expect(daemon.call('other.handBack', params)).rejects.toMatchObject({ kind: 'consent' })
  const shell = await daemon.connect()
  await shell.peer.call('hello', { client: 'superego-cli', version: PROTOCOL_VERSION, from: thread.id })
  await expect(shell.peer.call('action.run', { id: HAND_BACK, params })).rejects.toMatchObject({ kind: 'consent' })
  shell.close()
  await expect(daemon.dispatch(HAND_BACK, { ...params, pane: 'gone' })).rejects.toMatchObject({ kind: 'not_found' })
  expect(app.drives.some((d) => d.op === 'handBack')).toBe(false)
  app.failing.handBack = new RpcError('failed', 'The page is stuck.')
  await expect(daemon.dispatch(HAND_BACK, params)).rejects.toMatchObject({ message: 'The page is stuck.' })
  // Nor by a message: the thread says why.
  await daemon.send(thread, 'go on')
  expect(await daemon.transcript(thread.id)).toContain("The page wasn't handed back to the agent: The page is stuck.")
  expect(holds(kept)).toEqual({ [pane.id]: 'wanted' })
  // No app open: not known to be handed back. Open again, it is.
  app.close()
  await expect.poll(() => daemon.dispatch(HAND_BACK, params).catch((error: RpcError) => error.kind)).toBe('no_page')
  app = await fakeApp(daemon)
  expect(await daemon.dispatch(HAND_BACK, params)).toEqual({ next: 'message' })
  expect(holds(kept)).toEqual({ [pane.id]: 'handedBack' })
  app.close()
  await daemon.close()
})

it('keeps each pane its own: one handed back, the other the user\'s, until a message hands back all; over restarts', async () => {
  const daemon = await testDaemon({ extensions: [browser, agentUi], model: [] })
  let app = await fakeApp(daemon)
  const { thread, panes: [a, b] } = await open(daemon, app, ['http://localhost:5173/', 'http://localhost:5174/'])
  app.close()
  await daemon.restart({ model: [callTools(on(a!), on(b!)), say('You have both.')] })
  app = await fakeApp(daemon)
  for (const pane of [a!, b!]) app.taken.set(pane.id, thread.id)
  let { kept } = await watch(daemon, thread.id)
  await daemon.send(thread, 'read both')
  await kept.until(() => Object.keys(holds(kept)).length === 2, 'both asked for')
  expect(await daemon.dispatch(HAND_BACK, { thread: thread.id, pane: a!.id })).toEqual({ next: 'message' })
  expect(holds(kept)).toEqual({ [a!.id]: 'handedBack', [b!.id]: 'wanted' })
  expect([...app.taken.keys()]).toEqual([b!.id])
  // Kept over a restart, for the message that hands back the rest.
  app.close()
  await daemon.restart({ model: [callTools(on(a!), on(b!)), say('Read both.')] })
  app = await fakeApp(daemon)
  for (const pane of [a!, b!]) app.urls.set(pane.id, 'http://localhost:5173/')
  app.taken.set(b!.id, thread.id)
  ;({ kept } = await watch(daemon, thread.id))
  await kept.until(() => holds(kept)[b!.id] === 'wanted', 'read again')
  expect(holds(kept)).toEqual({ [a!.id]: 'handedBack', [b!.id]: 'wanted' })
  await daemon.send(thread, 'go on')
  expect(app.drives.filter((d) => d.op === 'handBack')).toEqual([{ op: 'handBack', thread: thread.id }])
  expect((await results(daemon, thread.id)).slice(-2).map((r) => Boolean(r.isError))).toEqual([false, false])
  await kept.until(() => !Object.keys(holds(kept)).length, 'nothing left')
  app.close()
  await daemon.close()
})

it('tells a stopped agent from one that is done, over a restart, until the next message; a page closed is forgotten', async () => {
  const daemon = await testDaemon({ extensions: [browser, agentUi], model: [snapshot, ask()] })
  let app = await fakeApp(daemon)
  const { thread, pane, waiting, ...said } = await open(daemon, app)
  let { kept } = said
  await send(daemon, thread.id, 'read it')
  await waiting.until((list) => list.length === 1, 'the question')
  await daemon.call('thread.stop', { thread: thread.id })
  await kept.until(() => holds(kept)[pane.id] === 'stopped', 'stopped')
  app.close()
  await daemon.restart({ model: [snapshot, say('Read.')] })
  app = await fakeApp(daemon)
  app.urls.set(pane.id, 'http://localhost:5173/')
  ;({ kept } = await watch(daemon, thread.id))
  await kept.until(() => holds(kept)[pane.id] === 'stopped', 'stopped still')
  await daemon.send(thread, 'go on')
  await kept.until(() => !Object.keys(holds(kept)).length, 'gone on, and done')
  app.close()
  await daemon.close()
})

it("forgets a page the user had once it closes, there or beside the thread", async () => {
  const daemon = await testDaemon({ extensions: [browser, agentUi], model: [snapshot, ask()] })
  const app = await fakeApp(daemon)
  const { thread, pane, kept, waiting } = await open(daemon, app)
  await send(daemon, thread.id, 'read it')
  await waiting.until((list) => list.length === 1, 'the question')
  app.take(thread.id, pane.id)
  await kept.until(() => holds(kept)[pane.id] === 'taken', 'taken')
  app.event(pane.id, PAGE_EVENTS.detached, { reason: 'The page closed.' })
  await kept.until(() => !holds(kept)[pane.id], 'closed there')
  await daemon.call('thread.stop', { thread: thread.id })
  await kept.until(() => holds(kept)[pane.id] === 'stopped', 'stopped')
  await daemon.call('pane.close', { thread: thread.id, pane: pane.id })
  await kept.until(() => !holds(kept)[pane.id], 'closed here')
  app.close()
  await daemon.close()
})

it("asks about a site once for the panes that wait on it, each named; and says what's refused there", async () => {
  const daemon = await testDaemon({ extensions: [browser], model: [] })
  const app = await fakeApp(daemon)
  const { thread, panes: [a, b] } = await open(daemon, app, ['https://example.com/', 'https://example.com/b'])
  app.close()
  await daemon.restart({ model: [callTools(on(a!), on(b!)), say('No.')] })
  const again = await fakeApp(daemon)
  again.urls.set(a!.id, 'https://example.com/')
  again.urls.set(b!.id, 'https://example.com/b')
  const asks = await daemon.watch<SiteAsk[]>(ASKS, { scope: thread.id })
  const said = await daemon.watch<Kept>(KEPT, { scope: thread.id })
  await send(daemon, thread.id, 'read both')
  await asks.until((list) => list.length === 1 && Boolean(list[0]!.also?.length), 'both waiting')
  expect([asks.value[0]!.pane, ...asks.value[0]!.also!].sort()).toEqual([a!.id, b!.id].sort())
  await daemon.dispatch(ANSWER, { id: asks.value[0]!.id, answer: 'deny' })
  await daemon.idle(thread.id)
  await said.until((now) => now?.refused?.[0] === 'example.com', 'refused')
  again.close()
  await daemon.close()
})

it("keeps a take-over that couldn't be saved for the next message, saying so in the thread; what was refused stays", async () => {
  const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
  let kept: BrowserState | undefined = { refused: ['example.com'] }
  let full = true
  const told: string[] = []
  const state = browserState({
    get: async () => kept, set: async (_thread, next) => { kept = next },
    update: async (_thread, edit) => { const next = edit(kept); if (full) throw new Error('disk full'); kept = next },
  }, (_thread, text) => { told.push(text) })
  await state.markTaken('t1', 'p1', 'mac')
  expect(told).toEqual(["Couldn't save who has the page: disk full"])
  expect(await state.wasTaken('t1')).toBe(true)
  full = false
  // One after another, as they came.
  void state.markTaken('t1', 'p1', 'mac')
  void state.markWanted('t1', 'p1')
  expect(await state.wasTaken('t1')).toBe(true)
  expect(kept).toEqual({ refused: ['example.com'], holds: { p1: { state: 'wanted', host: 'mac' } } })
  // The agent stopped: theirs still, and no longer asked for.
  await state.markStopped('t1', ['p1', 'p2'])
  expect(kept?.holds).toEqual({ p1: { state: 'taken', host: 'mac' }, p2: { state: 'stopped' } })
  await state.clearLeft('t1', 'taken', 'stopped')
  expect(await state.wasTaken('t1')).toBe(false)
  expect(kept).toEqual({ refused: ['example.com'] })
  logged.mockRestore()
})

it('says who has the page from what is known alone', () => {
  const idle = { pane: 'p1', computer: 'Mac', live: {}, kept: {}, asks: [], status: { state: 'idle' as const } }
  const blocked = { state: 'blocked' as const, kind: 'question' as const }
  const github = { site: 'github.com', allowed: true }
  const preview = { path: '/a.jpg', mimeType: 'image/jpeg' }
  const live: LivePages = { p1: { host: 'mac', unseen: false, step: { tool: 'browser_click', state: 'working' }, preview } }
  const hold = (state: 'taken' | 'wanted' | 'handedBack' | 'stopped', host?: string): Kept => ({ holds: { p1: { state, ...(host ? { host } : {}) } } })
  const agent = { by: 'agent' as const, access: github }, user = { by: 'user' as const }, nobody = { by: null }
  const of = (given: Partial<Parameters<typeof controlOf>[0]>) => controlOf({ ...idle, ...given })

  expect(of({})).toEqual({ mode: 'idle', here: false, next: 'message' })
  expect(of({ page: agent, live })).toEqual({ mode: 'driving', by: 'agent', here: true, host: 'Mac', site: 'github.com', access: 'allowed', step: live.p1!.step, preview, next: 'message' })
  expect(of({ page: agent, live, status: blocked })).toMatchObject({ mode: 'waiting', next: 'question' })
  // The user's: no step, no picture.
  expect(of({ page: user, live, kept: hold('taken', 'mac') })).toEqual({ mode: 'taken', by: 'user', here: true, host: 'Mac', next: 'message' })
  expect(of({ page: user, kept: hold('wanted') }).mode).toBe('blocked')
  // On another computer: said to be, and not here. On this one, the app here knows better than what was kept.
  expect(of({ page: nobody, kept: hold('taken', 'mini') })).toMatchObject({ mode: 'taken', by: 'user', here: false, host: 'mini' })
  expect(of({ page: nobody, kept: hold('taken', 'mac') }).mode).toBe('idle')
  expect(of({ kept: hold('taken', 'mac') })).toMatchObject({ mode: 'taken', here: false, host: 'mac' })
  expect(of({ page: nobody, live: { p1: { ...live.p1!, host: 'mini' } } })).toMatchObject({ mode: 'driving', here: false, host: 'mini' })
  expect(of({ page: nobody, live }).mode).toBe('idle')
  // Left: handed back until the agent goes on, or stopped.
  expect(of({ page: nobody, kept: hold('handedBack'), status: blocked })).toMatchObject({ mode: 'handedBack', next: 'question' })
  expect(of({ page: nobody, kept: hold('handedBack'), status: { state: 'working' } }).mode).toBe('idle')
  expect(of({ page: nobody, kept: hold('stopped') }).mode).toBe('stopped')
  // Another pane's is another's.
  expect(of({ pane: 'p2', live, kept: hold('stopped') }).mode).toBe('idle')

  // Allowed only where the app says so, and the thread's refusals are read and don't say otherwise.
  expect(of({ page: { by: null, access: github } }).access).toBe('allowed')
  expect(of({ page: { by: null, access: github }, kept: null }).access).toBeUndefined()
  expect(of({ page: { by: null, access: { site: 'github.com', allowed: false } } }).access).toBeUndefined()
  expect(of({ page: { by: null, access: { allowed: true } }, url: 'https://github.com/' })).not.toHaveProperty('site')
  expect(of({ url: 'https://github.com/' })).toEqual({ mode: 'idle', here: false, site: 'github.com', next: 'message' })
  const refused = { refused: ['github.com'] }
  expect(of({ page: { by: null, access: github }, kept: refused })).toMatchObject({ mode: 'refused', access: 'refused' })
  expect(of({ page: agent, live, kept: refused })).not.toHaveProperty('preview')
  expect(of({ page: { by: 'agent', access: { site: 'github.com', allowed: false } }, live })).not.toHaveProperty('preview')
  expect(of({ page: { by: null, access: { site: 'example.com', allowed: false } }, url: 'https://github.com/', kept: refused }).mode).toBe('idle')

  // What it asks, of this pane.
  const site: SiteAsk = { id: 'a1', thread: 't1', site: 'github.com', pane: 'p2', also: ['p1'], at: 1 }
  expect(of({ asks: [site], status: { state: 'blocked', kind: 'permission' } })).toMatchObject({ mode: 'site', ask: site, next: 'question' })
  expect(of({ asks: [{ ...site, pane: 'p1', files: ['/a.csv'] }], page: agent, live }).mode).toBe('upload')
  expect(of({ asks: [{ ...site, also: [] }] }).mode).toBe('idle')

  expect([stepLabel({ tool: 'browser_type', state: 'working' }), stepLabel({ tool: 'browser_type', state: 'done' }), stepLabel({ tool: 'browser_type', state: 'failed' })])
    .toEqual(['Typing in a field', 'Typed in a field', "Couldn't type"])
})
