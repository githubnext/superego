// Where a thread's panes were left (pane-resume.ts), and which window an act in one goes to (pane-acts.ts's
// windowsFor): two windows on one thread write and read the same checkpoint; one writing what it made before it
// reconnected doesn't overwrite what the other wrote since, nor brings back a pane closed meanwhile; a checkpoint goes
// with its pane, and as it shows something else; the editor's `line` gives way to one; an agent's shell can't write
// one; one of a kind whose owner is off is kept. Writing one tells no window. And an act goes to the window the user is
// in, without waiting on one that says it doesn't draw the pane.
import { mkdirSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { defineApp, PANE_ACT_WAIT, PROTOCOL_VERSION, type Json, type Pane, type PaneActRequest, type PaneCheckpoint, type PaneCheckpointResult, type ThreadInfo } from '@superegotools/protocol'
import { connectSocket, listen, openDaemon } from '../src/index.ts'
import { createPaneActs, windowsFor, type PaneWindow } from '../src/pane-acts.ts'
import { writeCheckpoint } from '../src/pane-resume.ts'
import type { ThreadMeta } from '../src/host.ts'

let dir: string
beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), 'superego-pane-resume-')) })
afterEach(async () => { await rm(dir, { recursive: true, force: true }) })

it('keeps a write in order: for an open pane, each window after its own, one made offline only over the version it knew', () => {
  const meta = { title: 't', cwd: '/w', createdAt: 0, panes: [{ id: 'e1', kind: 'editor', params: { path: 'a.ts', line: 40 } }] } as ThreadMeta
  const write = (view: string, seq: number, line: number, base?: number) => writeCheckpoint(meta, { thread: 't', pane: 'e1', view, seq, anchor: { v: 1, path: 'a.ts', line }, ...(base !== undefined ? { base } : {}) }, ['line'], 1000 + seq)
  expect(write('desk', 1, 10)).toEqual({ taken: true, version: 1 })
  // Kept, it takes the place of where the pane was opened at.
  expect(meta.panes![0]!.params).toEqual({ path: 'a.ts' })
  expect(write('phone', 1, 80)).toEqual({ taken: true, version: 2 })
  // The desk's own earlier write, arriving late: not over its later one.
  expect(write('desk', 1, 12)).toEqual({ taken: false, why: 'older' })
  // Made before it reconnected, over version 1: the phone's since stands, said for the desk to take as its base.
  expect(write('desk', 2, 15, 1)).toEqual({ taken: false, why: 'newer', current: { anchor: { v: 1, path: 'a.ts', line: 80 }, version: 2, at: 1001 } })
  // Over the version it knew: taken.
  expect(write('desk', 3, 16, 2)).toEqual({ taken: true, version: 3 })
  // Live, after what it heard: taken, the latest the user did.
  expect(write('desk', 4, 20)).toEqual({ taken: true, version: 4 })
  expect(meta.checkpoints?.e1).toMatchObject({ anchor: { line: 20 }, version: 4, seqs: { desk: 4, phone: 1 } })
  // A pane not open: nothing kept, none brought back.
  expect(writeCheckpoint(meta, { thread: 't', pane: 'gone', view: 'desk', seq: 9, anchor: { v: 1 } })).toEqual({ taken: false, why: 'closed' })
  expect(meta.panes!.map((p) => p.id)).toEqual(['e1'])
  expect(Object.keys(meta.checkpoints!)).toEqual(['e1'])
})

it('two windows on one thread: the same place read by each; a stale reconnect, a closed pane, another file, an agent and a missing owner', async () => {
  const project = join(dir, 'acme')
  mkdirSync(project, { recursive: true })
  const home = join(dir, 'home')
  const daemon = await openDaemon({ app: defineApp({ name: 'superego', id: 'superego' }), dataDir: home, defaultCwd: project })
  const server = await listen(daemon, join(home, 'superego.sock'))
  const desk = await connectSocket(join(home, 'superego.sock'))
  const phone = await connectSocket(join(home, 'superego.sock'))
  try {
    await desk.peer.call('hello', { client: 'superego-app', version: PROTOCOL_VERSION })
    await phone.peer.call('hello', { client: 'web', version: PROTOCOL_VERSION })
    const thread = await desk.peer.call<ThreadInfo>('thread.start', { cwd: project })
    const editor = await desk.peer.call<Pane>('pane.open', { thread: thread.id, kind: 'editor', params: { path: 'a.ts', line: 40 } })
    const diff = await desk.peer.call<Pane>('pane.open', { thread: thread.id, kind: 'diff' })
    // A kind whose owner isn't here (an extension off): its place is kept for when it's back.
    const board = await desk.peer.call<Pane>('pane.open', { thread: thread.id, kind: 'board', params: { id: 'b' } })
    // What the thread list says, as each window hears it: watched, to see a write tell it nothing.
    const heard: unknown[] = []
    phone.peer.on('threads.changed', (params) => heard.push(params))
    await phone.peer.call('threads.watch', {})
    const write = (peer: typeof desk.peer, pane: string, anchor: object, view: string, seq: number, base?: number) =>
      peer.call<PaneCheckpointResult>('pane.checkpoint', { thread: thread.id, pane, anchor, view, seq, ...(base !== undefined ? { base } : {}) })
    const read = (peer: typeof desk.peer) => peer.call<Record<string, PaneCheckpoint>>('pane.resume', { thread: thread.id })

    // The desk's place in Changes, read by the phone as it first shows it.
    expect(await write(desk.peer, diff.id, { v: 1, path: 'src/a.ts', line: 83, side: 'new' }, 'desk-1', 1)).toEqual({ taken: true, version: 1 })
    expect((await read(phone.peer))[diff.id]).toMatchObject({ anchor: { v: 1, path: 'src/a.ts', line: 83, side: 'new' }, version: 1 })
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(heard).toEqual([])
    // The phone moves on; the desk, back from sleep, flushes what it had made before: refused, the phone's stands.
    expect(await write(phone.peer, diff.id, { v: 1, path: 'src/b.ts', hunk: 2 }, 'phone-1', 1)).toEqual({ taken: true, version: 2 })
    expect(await write(desk.peer, diff.id, { v: 1, path: 'src/a.ts', line: 90 }, 'desk-1', 2, 1)).toMatchObject({ taken: false, why: 'newer', current: { version: 2, anchor: { path: 'src/b.ts' } } })
    expect((await read(desk.peer))[diff.id]).toMatchObject({ version: 2, anchor: { path: 'src/b.ts', hunk: 2 } })

    // The editor's place: its `line` (where it was opened at) gives way, said to the windows as its params change.
    expect(await write(desk.peer, editor.id, { v: 1, path: 'a.ts', line: 120, text: 'export function wheel() {' }, 'desk-1', 3)).toEqual({ taken: true, version: 1 })
    const panesNow = async () => (await desk.peer.call<ThreadInfo[]>('thread.list', {})).find((t) => t.id === thread.id)!.panes!
    expect((await panesNow()).find((p) => p.id === editor.id)!.params).toEqual({ path: 'a.ts' })
    // Shown another file: the place was the other one's.
    await desk.peer.call('action.run', { id: 'pane.update', params: { thread: thread.id, pane: editor.id, params: { path: 'b.ts' } } })
    expect((await read(phone.peer))[editor.id]).toBeUndefined()

    // An agent's shell (its thread's `from`) can't move where the user comes back to.
    const shell = await connectSocket(join(home, 'superego.sock'))
    await shell.peer.call('hello', { client: 'superego-cli', version: PROTOCOL_VERSION, from: thread.id })
    await expect(write(shell.peer, diff.id, { v: 1, path: 'x' }, 'agent', 1)).rejects.toMatchObject({ kind: 'denied' })
    shell.socket.destroy()
    // Nor is a pane's place its content: too big, refused.
    await expect(write(desk.peer, diff.id, { v: 1, text: 'x'.repeat(3000) }, 'desk-1', 9)).rejects.toMatchObject({ kind: 'invalid_params' })

    // The owner missing: kept all the same.
    expect(await write(desk.peer, board.id, { v: 1, card: 'c7' }, 'desk-1', 4)).toEqual({ taken: true, version: 1 })
    expect((await read(phone.peer))[board.id]).toMatchObject({ anchor: { card: 'c7' } })

    // A window's own focus is quiet: kept as where the user last was, not counted for the others to follow; a command's is.
    const info = async () => (await desk.peer.call<ThreadInfo[]>('thread.list', {})).find((t) => t.id === thread.id)!
    await phone.peer.call('action.run', { id: 'pane.focus', params: { thread: thread.id, pane: diff.id, quiet: true } })
    expect(await info()).toMatchObject({ pane: diff.id })
    expect((await info()).paneAsked).toBeUndefined()
    await desk.peer.call('action.run', { id: 'pane.focus', exposure: 'cli', params: { thread: thread.id, pane: editor.id } })
    expect(await info()).toMatchObject({ pane: editor.id, paneAsked: 1 })

    // Closed on the phone; the desk, reconnecting, writes its place in it: not kept, the pane not back.
    await phone.peer.call('action.run', { id: 'pane.close', params: { thread: thread.id, pane: diff.id } })
    expect(await write(desk.peer, diff.id, { v: 1, path: 'src/a.ts', line: 91 }, 'desk-2', 1, 2)).toEqual({ taken: false, why: 'closed' })
    expect((await panesNow()).map((p) => p.id)).toEqual([editor.id, board.id])
    expect((await read(desk.peer))[diff.id]).toBeUndefined()
  } finally {
    desk.socket.destroy()
    phone.socket.destroy()
    server.close()
    await daemon.close()
  }
})

it('asks the window the user is in first, and none that says it doesn’t draw the pane', async () => {
  const win = (id: string, view?: PaneWindow['view']): PaneWindow => ({ info: { id, label: id }, ...(view ? { view } : {}), notify() {} })
  const order = (windows: PaneWindow[]) => windowsFor(windows, 't1', 'e1').map((w) => w.info.id)
  // Most recently active first, as Clients gives them.
  const old = win('old')
  const elsewhere = win('elsewhere', { thread: 't2', drawn: ['e2'], visible: ['e2'], focused: true })
  const hidden = win('hidden', { thread: 't1', drawn: ['e1'], visible: [], focused: false })
  const shown = win('shown', { thread: 't1', drawn: ['e1'], visible: ['e1'], focused: false })
  const inIt = win('in-it', { thread: 't1', drawn: ['e1'], visible: ['e1'], focused: true })
  expect(order([old, elsewhere, hidden, shown, inIt])).toEqual(['in-it', 'shown', 'hidden', 'old'])
  // Nothing drawing it, and every window saying so: none asked, said at once.
  const heard: string[] = []
  const quiet = { ...elsewhere, notify: (_m: string, p: unknown) => { heard.push((p as PaneActRequest).pane) } }
  const acts = createPaneActs({ windows: () => [quiet], panesIn: async () => [{ id: 'e1', kind: 'editor' }], kindsOf: () => [{ kind: 'editor', about: '{ path }', read: 'it' }], wait: 5_000 })
  const started = Date.now()
  await expect(acts.act({ thread: 't1', pane: 'e1', act: 'read', by: 'agent' })).rejects.toMatchObject({ kind: 'unavailable' })
  expect(Date.now() - started).toBeLessThan(1_000)
  expect(heard).toEqual([])
})

it('routes end to end by what each window says it shows: the focused one answers, the other is never asked', async () => {
  const project = join(dir, 'acme')
  mkdirSync(project, { recursive: true })
  const home = join(dir, 'home')
  const daemon = await openDaemon({ app: defineApp({ name: 'superego', id: 'superego' }), dataDir: home, defaultCwd: project })
  const server = await listen(daemon, join(home, 'superego.sock'))
  const desk = await connectSocket(join(home, 'superego.sock'))
  const phone = await connectSocket(join(home, 'superego.sock'))
  try {
    await desk.peer.call('hello', { client: 'superego-app', version: PROTOCOL_VERSION })
    await phone.peer.call('hello', { client: 'web', version: PROTOCOL_VERSION })
    const thread = await desk.peer.call<ThreadInfo>('thread.start', { cwd: project })
    const editor = await desk.peer.call<Pane>('pane.open', { thread: thread.id, kind: 'editor', params: { path: 'a.ts' } })
    const asked: string[] = []
    const answer = (who: string, peer: typeof desk.peer) => peer.on('pane.act', (params) => {
      const request = params as PaneActRequest
      asked.push(who)
      void peer.call('action.run', { id: 'pane.answer', params: { request: request.request, answer: { ok: true, text: `${who} read it` } } })
    })
    answer('desk', desk.peer)
    answer('phone', phone.peer)
    // Both draw it; the desk has the user. The phone was active last (it said what it shows last).
    await desk.peer.call('client.view', { thread: thread.id, drawn: [editor.id], visible: [editor.id], focused: true })
    await phone.peer.call('client.view', { thread: thread.id, drawn: [editor.id], visible: [editor.id], focused: false })
    const read = () => desk.peer.call<{ text: string }>('action.run', { id: 'pane.act', exposure: 'cli', params: { thread: thread.id, pane: editor.id, act: 'read' } })
    expect((await read()).text).toBe('desk read it')
    // The user picks up the phone: the desk loses the focus, the phone has it.
    await desk.peer.call('client.view', { thread: thread.id, drawn: [editor.id], visible: [editor.id], focused: false })
    await phone.peer.call('client.view', { thread: thread.id, drawn: [editor.id], visible: [editor.id], focused: true })
    expect((await read()).text).toBe('phone read it')
    // The phone on another thread: only the desk is asked.
    await phone.peer.call('client.view', { focused: true })
    expect((await read()).text).toBe('desk read it')
    expect(asked).toEqual(['desk', 'phone', 'desk'])
  } finally {
    desk.socket.destroy()
    phone.socket.destroy()
    server.close()
    await daemon.close()
  }
})

it('waits long for an act a window took, asks no other meanwhile, refuses a late take, and moves on at once past one that passes', async () => {
  /** A window that takes what it's asked after `takeIn` ms (none: never), and answers `doneIn` ms after that (none: never); or passes. */
  const heard: string[] = []
  let acts: ReturnType<typeof createPaneActs>
  const late: boolean[] = []
  const win = (id: string, how: { takeIn?: number; doneIn?: number; pass?: boolean }): PaneWindow => ({
    info: { id, label: id }, view: { window: id, thread: 't1', drawn: ['e1'], visible: ['e1'], focused: id === 'a' },
    notify(_method, params) {
      const { request } = params as PaneActRequest
      heard.push(id)
      if (how.pass) return void setTimeout(() => acts.claim(request, 'pass'), 5)
      if (how.takeIn === undefined) return
      setTimeout(() => {
        const taken = acts.claim(request, 'take')
        if (!taken) return void late.push(true)
        if (how.doneIn !== undefined) setTimeout(() => acts.answer(request, { ok: true, text: `${id} did it` }), how.doneIn)
      }, how.takeIn)
    },
  })
  const make = (windows: PaneWindow[]) => acts = createPaneActs({ windows: () => windows, panesIn: async () => [{ id: 'e1', kind: 'editor' }], kindsOf: () => [{ kind: 'editor', about: '{ path }', acts: { reveal: { about: '{ line }' } } }], wait: 100, done: 1_000, said: 50 })
  const reveal = () => acts.act({ thread: 't1', pane: 'e1', act: 'reveal', by: 'agent' })

  // Taken at once, done well past the short wait (a patch fetched): its answer, and the other never asked.
  make([win('a', { takeIn: 5, doneIn: 300 }), win('b', { takeIn: 5, doneIn: 5 })])
  expect((await reveal()).text).toBe('a did it')
  expect(heard).toEqual(['a'])

  // One that passes (it doesn't draw it): the next asked at once, not after the wait.
  heard.length = 0
  make([win('a', { pass: true }), win('b', { takeIn: 5, doneIn: 5 })])
  const started = Date.now()
  expect((await reveal()).text).toBe('b did it')
  expect(Date.now() - started).toBeLessThan(90)
  expect(heard).toEqual(['a', 'b'])

  // Asleep past the wait, then waking to take it: the next did it, and the late one is told not to.
  heard.length = 0
  make([win('a', { takeIn: 150, doneIn: 5 }), win('b', { takeIn: 5, doneIn: 5 })])
  expect((await reveal()).text).toBe('b did it')
  await new Promise((resolve) => setTimeout(resolve, 100))
  expect(late).toEqual([true])

  // Taken and never answered: said it may yet be done there; nothing more asked.
  heard.length = 0
  make([win('a', { takeIn: 5 }), win('b', { takeIn: 5, doneIn: 5 })])
  await expect(reveal()).rejects.toMatchObject({ kind: 'timeout', message: expect.stringContaining('it may yet be done there') })
  expect(heard).toEqual(['a'])
})

it('asks again once a window has had time to say it draws a pane just opened', async () => {
  let views: PaneWindow[] = []
  const acts = createPaneActs({ windows: () => views, panesIn: async () => [{ id: 'e1', kind: 'editor' }], kindsOf: () => [{ kind: 'editor', about: '{ path }', read: 'it' }], wait: 200, said: 150 })
  const desk: PaneWindow = { info: { id: 'desk', label: 'desk' }, view: { window: 'w1', thread: 't1', drawn: [], focused: true }, notify(_m, params) { setTimeout(() => acts.answer((params as PaneActRequest).request, { ok: true, text: 'read' }), 5) } }
  views = [desk]
  const asked = acts.act({ thread: 't1', pane: 'e1', act: 'read', by: 'agent' })
  // It said what it draws before the pane came; it says so again as it settles.
  setTimeout(() => { views = [{ ...desk, view: { ...desk.view, drawn: ['e1'], visible: ['e1'] } }] }, 50)
  expect((await asked).text).toBe('read')
})

it('two windows of one desktop app, on one connection: each its own lease, an act asked of the one the user is in alone, done however slow', async () => {
  const project = join(dir, 'acme')
  mkdirSync(project, { recursive: true })
  const home = join(dir, 'home')
  const daemon = await openDaemon({ app: defineApp({ name: 'superego', id: 'superego' }), dataDir: home, defaultCwd: project })
  const server = await listen(daemon, join(home, 'superego.sock'))
  // The app's main process: one connection to the machine, its windows' calls and notifications all through it.
  const app = await connectSocket(join(home, 'superego.sock'))
  try {
    await app.peer.call('hello', { client: 'superego-app', version: PROTOCOL_VERSION })
    const thread = await app.peer.call<ThreadInfo>('thread.start', { cwd: project })
    const other = await app.peer.call<ThreadInfo>('thread.start', { cwd: project })
    const editor = await app.peer.call<Pane>('pane.open', { thread: thread.id, kind: 'editor', params: { path: 'a.ts' } })
    const did: string[] = []
    // Each window hears every notification (the main process broadcasts it), and answers only what's asked of it: taken,
    // then done slowly (longer than the wait for a window to take it), then answered.
    const windowOf = (id: string) => app.peer.on('pane.act', (params) => {
      const request = params as PaneActRequest
      if (request.window !== id) return
      void (async () => {
        const { taken } = await app.peer.call<{ taken: boolean }>('action.run', { id: 'pane.answer', params: { request: request.request, claim: 'take' } })
        if (!taken) return
        await new Promise((resolve) => setTimeout(resolve, PANE_ACT_WAIT + 500))
        did.push(id)
        await app.peer.call('action.run', { id: 'pane.answer', params: { request: request.request, answer: { ok: true, text: `${id} showed it` } } })
      })()
    })
    windowOf('A')
    windowOf('B')
    const view = (params: object) => app.peer.call('client.view', params)
    const reveal = () => app.peer.call<{ text: string }>('action.run', { id: 'pane.act', exposure: 'cli', params: { thread: thread.id, pane: editor.id, act: 'reveal', args: { line: 1 } } })

    // A has the user on the thread; B, said last, shows another thread: it doesn't overwrite A's.
    await view({ window: 'A', thread: thread.id, drawn: [editor.id], visible: [editor.id], focused: true })
    await view({ window: 'B', thread: other.id, drawn: [], focused: false })
    expect((await reveal()).text).toContain('A showed it')
    expect(did).toEqual(['A'])

    // Both draw it, the user in B now: B alone does it, however slow.
    await view({ window: 'A', thread: thread.id, drawn: [editor.id], visible: [editor.id], focused: false })
    await view({ window: 'B', thread: thread.id, drawn: [editor.id], visible: [editor.id], focused: true })
    expect((await reveal()).text).toContain('B showed it')
    expect(did).toEqual(['A', 'B'])
  } finally {
    app.socket.destroy()
    server.close()
    await daemon.close()
  }
}, 20_000)

it("keeps a place only of what the pane still shows; the windows that wrote last; paneAsked with no panes; another thread's places and a window's lease not an agent's", async () => {
  const meta = { title: 't', cwd: '/w', createdAt: 0, panes: [{ id: 'd1', kind: 'diff', params: { base: 'main' } }] } as ThreadMeta
  const write = (view: string, seq: number, shows?: Json) => writeCheckpoint(meta, { thread: 't', pane: 'd1', view, seq, anchor: { v: 1, path: 'a.ts' }, ...(shows !== undefined ? { shows } : {}) }, ['line'])
  expect(write('desk', 1, { base: 'main' })).toMatchObject({ taken: true })
  // Made as the pane showed another base (late, from a window that hadn't heard): of something else.
  expect(write('desk', 2, { base: 'uncommitted' })).toEqual({ taken: false, why: 'closed' })
  // Where it is (a param its kind's checkpoint replaces) isn't what it shows.
  expect(write('desk', 3, { base: 'main', line: 9 })).toMatchObject({ taken: true })
  // An editor with no params at all, said as none.
  meta.panes!.push({ id: 'p2', kind: 'processes' })
  expect(writeCheckpoint(meta, { thread: 't', pane: 'p2', view: 'desk', seq: 1, anchor: { v: 1 }, shows: {} })).toMatchObject({ taken: true })
  // Many windows: those that wrote last are kept, a new page's (counting from 1) among them.
  for (let i = 0; i < 10; i++) write(`old${i}`, 100 + i)
  write('new-page', 1)
  const seqs = Object.keys(meta.checkpoints!.d1!.seqs)
  expect(seqs).toHaveLength(8)
  expect(seqs.at(-1)).toBe('new-page')
  expect(seqs).not.toContain('desk')

  const project = join(dir, 'acme')
  mkdirSync(project, { recursive: true })
  const home = join(dir, 'home')
  const daemon = await openDaemon({ app: defineApp({ name: 'superego', id: 'superego' }), dataDir: home, defaultCwd: project })
  const server = await listen(daemon, join(home, 'superego.sock'))
  const desk = await connectSocket(join(home, 'superego.sock'))
  const shell = await connectSocket(join(home, 'superego.sock'))
  try {
    await desk.peer.call('hello', { client: 'superego-app', version: PROTOCOL_VERSION })
    const thread = await desk.peer.call<ThreadInfo>('thread.start', { cwd: project })
    const elsewhere = await desk.peer.call<ThreadInfo>('thread.start', { cwd: project })
    const info = async () => (await desk.peer.call<ThreadInfo[]>('thread.list', {})).find((t) => t.id === thread.id)!
    // Brought forward on purpose, then its last pane closed: the count stays, so a pane opened again isn't an ask.
    const pane = await desk.peer.call<Pane>('pane.open', { thread: thread.id, kind: 'editor', params: { path: 'a.ts' } })
    await desk.peer.call('action.run', { id: 'pane.focus', exposure: 'cli', params: { thread: thread.id, pane: pane.id } })
    await desk.peer.call('action.run', { id: 'pane.close', params: { thread: thread.id, pane: pane.id } })
    expect(await info()).toMatchObject({ paneAsked: 1 })
    expect((await info()).panes).toBeUndefined()
    await desk.peer.call('pane.open', { thread: thread.id, kind: 'editor', params: { path: 'b.ts' } })
    expect(await info()).toMatchObject({ paneAsked: 1 })

    // An agent's shell: its own thread's places, not another's; and no lease of a window's.
    await shell.peer.call('hello', { client: 'superego-cli', version: PROTOCOL_VERSION, from: thread.id })
    expect(await shell.peer.call('pane.resume', { thread: thread.id })).toEqual({})
    await expect(shell.peer.call('pane.resume', { thread: elsewhere.id })).rejects.toMatchObject({ kind: 'denied' })
    await expect(shell.peer.call('client.view', { thread: thread.id, drawn: [pane.id], focused: true })).rejects.toMatchObject({ kind: 'denied' })
  } finally {
    desk.socket.destroy()
    shell.socket.destroy()
    server.close()
    await daemon.close()
  }
})
