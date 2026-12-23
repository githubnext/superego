// Reading and acting in a thread's panes (pane-acts.ts): what the daemon refuses itself (another thread's pane, a
// private kind, an act its owner doesn't offer, args that don't fit), the windows asked one at a time until one that
// draws the pane answers, a window's refusal passed on, none answering said; and, end to end, what reaches the model:
// the kinds' acts in its instructions, pane_read and pane_act answered by a window, pane_open keeping the pane that
// shows the same file.
import { mkdirSync, writeFileSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { defineApp, int, obj, opt, PROTOCOL_VERSION, RpcError, type Pane, type PaneActAnswer, type PaneActRequest, type ThreadInfo } from '@superegotools/protocol'
import { connectSocket, listen, openDaemon } from '../src/index.ts'
import { actText, createPaneActs, type PaneWindow } from '../src/pane-acts.ts'
import type { PaneKinds } from '../src/pane-context.ts'
import { until } from './until.ts'
import { textsOf, transcript } from './model-transcript.ts'

let dir: string
beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), 'superego-pane-acts-')) })
afterEach(async () => { await rm(dir, { recursive: true, force: true }) })

const KINDS: PaneKinds = [
  { kind: 'editor', about: '{ path }', read: 'where it is', acts: { reveal: { about: '{ line }', params: obj({ line: int({ minimum: 1 }), to: opt(int({ minimum: 1 })) }) } } },
  { kind: 'terminal', about: '{}', private: true, read: 'its output', acts: { reveal: { about: '{}' } } },
  { kind: 'board', about: '{ id }' },
]
const PANES: Record<string, Pane[]> = {
  t1: [{ id: 'e1', kind: 'editor', params: { path: 'a.ts' } }, { id: 's1', kind: 'terminal' }, { id: 'b1', kind: 'board' }, { id: 'x1', kind: 'gone' }],
  t2: [{ id: 'e2', kind: 'editor', params: { path: 'b.ts' } }],
}

/** A window that draws `draws` (by pane id) and answers with `answer`; the rest it says nothing of. */
function window(label: string, draws: string[], answer: (request: PaneActRequest) => PaneActAnswer, heard: string[]) {
  let acts: ReturnType<typeof createPaneActs>
  const one: PaneWindow & { bind(a: typeof acts): void } = {
    info: { id: label, label },
    notify(_method, params) {
      const request = params as PaneActRequest
      heard.push(`${label}:${request.pane}:${request.act}`)
      if (draws.includes(request.pane)) queueMicrotask(() => acts.answer(request.request, answer(request)))
    },
    bind(a) { acts = a },
  }
  return one
}

it("refuses what isn't the thread's or its kind's to offer, before any window is asked", async () => {
  const heard: string[] = []
  const w = window('desk', ['e1', 'e2'], () => ({ ok: true, text: 'done' }), heard)
  const acts = createPaneActs({ windows: () => [w], panesIn: async (t) => PANES[t] ?? [], kindsOf: () => KINDS, wait: 50 })
  w.bind(acts)
  const refused = (ask: Parameters<typeof acts.act>[0]) => acts.act(ask).then(() => undefined, (e: RpcError) => [e.kind, e.message])
  // Another thread's pane, by its id: not this one's.
  expect(await refused({ thread: 't1', pane: 'e2', act: 'reveal', args: { line: 1 }, by: 'agent' })).toEqual(['not_found', expect.stringContaining("No pane e2 beside this thread: a pane of another thread, or one closed, isn't this one's")])
  expect(await refused({ thread: 't1', pane: 's1', act: 'read', by: 'agent' })).toEqual(['denied', expect.stringContaining('private')])
  expect(await refused({ thread: 't1', pane: 'b1', act: 'read', by: 'agent' })).toEqual(['denied', "A board pane can't be read: its kind says nothing of reading it."])
  expect(await refused({ thread: 't1', pane: 'e1', act: 'close', by: 'agent' })).toEqual(['denied', 'An editor pane doesn\'t take "close": it takes "reveal".'])
  expect(await refused({ thread: 't1', pane: 'x1', act: 'read', by: 'agent' })).toEqual(['denied', expect.stringContaining("isn't shown in this thread")])
  expect(await refused({ thread: 't1', pane: 'e1', act: 'reveal', args: { line: 0 }, by: 'agent' })).toEqual(['invalid_params', expect.stringContaining('reveal takes { line }')])
  expect(heard).toEqual([])
  // What's left goes to the window, which does it.
  expect(await acts.act({ thread: 't1', pane: 'e1', act: 'reveal', args: { line: 3 }, by: 'agent' })).toEqual({ text: 'done' })
  expect(heard).toEqual(['desk:e1:reveal'])
})

it('asks the windows in turn until one that draws the pane answers, passes its refusal on, and says when none does', async () => {
  const heard: string[] = []
  const phone = window('phone', [], () => ({ ok: true, text: 'never' }), heard)
  const desk = window('desk', ['e1'], (r) => r.rev === 'old' ? { ok: false, refused: 'stale', message: 'a.ts changed' } : { ok: true, text: 'Showing a.ts line 3', rev: 'new', shown: false }, heard)
  const acts = createPaneActs({ windows: () => [phone, desk], panesIn: async (t) => PANES[t] ?? [], kindsOf: () => KINDS, wait: 30 })
  phone.bind(acts)
  desk.bind(acts)
  const done = await acts.act({ thread: 't1', pane: 'e1', act: 'reveal', args: { line: 3 }, by: 'agent' })
  expect(heard).toEqual(['phone:e1:reveal', 'desk:e1:reveal'])
  expect(actText('reveal', done)).toBe('Showing a.ts line 3\nrev: new\nNot on screen in that window now (behind another pane, scrolled away, or the window hidden): the user sees it when they look there.')
  await expect(acts.act({ thread: 't1', pane: 'e1', act: 'reveal', args: { line: 3 }, rev: 'old', by: 'agent' })).rejects.toMatchObject({ kind: 'stale', message: 'a.ts changed' })
  // None draws it: nothing done, and said.
  const alone = createPaneActs({ windows: () => [phone], panesIn: async (t) => PANES[t] ?? [], kindsOf: () => KINDS, wait: 30 })
  phone.bind(alone)
  await expect(alone.act({ thread: 't2', pane: 'e2', act: 'read', by: 'agent' })).rejects.toMatchObject({ kind: 'unavailable', message: expect.stringContaining('No window draws pane e2 now') })
  // An answer to no question (late, or made up) is taken by nothing.
  expect(acts.answer('made-up', { ok: true, text: 'x' })).toBe(false)
})

it('reaches the model: the acts in its instructions, a read and a reveal answered by the window that draws the pane, a pane kept rather than opened again', async () => {
  const project = join(dir, 'acme')
  mkdirSync(project, { recursive: true })
  writeFileSync(join(project, 'a.ts'), 'export const a = 1\nexport const b = 2\n')
  const recording = join(dir, 'turns.jsonl')
  const turn = (message: unknown) => JSON.stringify({ at: 0, provider: 'x', model: 'x', message }) + '\n'
  const call = (id: string, name: string, args: object) => turn({ role: 'assistant', content: [{ type: 'toolCall', id, name, arguments: args }], stopReason: 'toolUse' })
  const say = (text: string) => turn({ role: 'assistant', content: [{ type: 'text', text }], stopReason: 'stop' })
  const lines = [call('c1', 'pane_read', { pane: '@E' }), call('c2', 'pane_act', { pane: '@E', act: 'reveal', args: { line: 2 }, rev: 'r1' }),
    call('c3', 'pane_act', { pane: '@E', act: 'reveal', args: { line: 2 }, rev: 'old' }), call('c4', 'pane_open', { kind: 'editor', params: { path: 'a.ts', line: 2 } }),
    call('c5', 'pane_act', { pane: '@OTHER', act: 'reveal', args: { line: 1 } }), say('There.')]
  const home = join(dir, 'home')
  process.env.SUPEREGO_REPLAY_SPEED = '0'
  const app = defineApp({ name: 'superego', id: 'superego' })
  // Pane ids are made as they open, and a recording is read as the daemon opens: the panes first, then the recording
  // naming them, read by the daemon opened again.
  writeFileSync(recording, say('Nothing.'))
  process.env.SUPEREGO_MODEL = 'replay:' + recording
  const first = await openDaemon({ app, dataDir: home, defaultCwd: project })
  const server1 = await listen(first, join(home, 'superego.sock'))
  const made = await connectSocket(join(home, 'superego.sock'))
  await made.peer.call('hello', { client: 'test', version: PROTOCOL_VERSION })
  const other = await made.peer.call<ThreadInfo>('thread.start', { cwd: project })
  const elsewhere = await made.peer.call<Pane>('pane.open', { thread: other.id, kind: 'editor', params: { path: 'b.ts' } })
  const thread = await made.peer.call<ThreadInfo>('thread.start', { cwd: project })
  const editor = await made.peer.call<Pane>('pane.open', { thread: thread.id, kind: 'editor', params: { path: 'a.ts' } })
  made.socket.destroy()
  server1.close()
  await first.close()
  writeFileSync(recording, lines.join('').replaceAll('@E', editor.id).replaceAll('@OTHER', elsewhere.id))
  const daemon = await openDaemon({ app, dataDir: home, defaultCwd: project })
  const server = await listen(daemon, join(home, 'superego.sock'))
  const { peer, socket } = await connectSocket(join(home, 'superego.sock'))
  const asked: PaneActRequest[] = []
  try {
    // A window of the app's: it draws the editor, and answers for it.
    await peer.call('hello', { client: 'superego-app', version: PROTOCOL_VERSION })
    peer.on('pane.act', (params) => {
      const request = params as PaneActRequest
      asked.push(request)
      const answer: PaneActAnswer = request.act === 'read' ? { ok: true, text: 'Pane E (editor): a.ts, 2 lines. On screen: lines 1–2.', rev: 'r1', shown: true }
        : request.rev === 'old' ? { ok: false, refused: 'stale', message: 'a.ts changed since you read it (rev now r1): nothing was moved.' }
        : { ok: true, text: 'Showing a.ts line 2 in pane E, marked; the keyboard stays where it was.', rev: 'r1', shown: true }
      void peer.call('action.run', { id: 'pane.answer', params: { request: request.request, answer } })
    })
    const state = (id: string) => async () => (await peer.call<ThreadInfo[]>('thread.list', {})).find((t) => t.id === id)?.status.state === 'done'
    await peer.call('thread.send', { thread: thread.id, text: 'show me b' })
    await until(state(thread.id))
    const { agent, messages } = await transcript(peer, thread.id)
    const results = (messages as { role: string; content: unknown; toolName?: string; isError?: boolean }[]).filter((m) => m.role === 'toolResult').map((m) => ({ tool: m.toolName, error: Boolean(m.isError), text: textsOf(m.content).join('\n') }))

    // The catalogue says what each kind can do, once, in the cached instructions: no pane's state.
    expect(agent.instructions).toContain('- "editor": { path }: a file, for the user to read and edit. pane_read: the file it shows, the lines on screen and selected, whether it has unsaved edits, and its rev. pane_act reveal { line, to?, path? }: show lines line–to, marked (path: another file, shown in it instead)')
    expect(agent.tools.map((t) => t.name)).toEqual(expect.arrayContaining(['pane_list', 'pane_read', 'pane_act']))
    expect(results).toEqual([
      { tool: 'pane_read', error: false, text: 'Pane E (editor): a.ts, 2 lines. On screen: lines 1–2.\nrev: r1' },
      { tool: 'pane_act', error: false, text: 'Showing a.ts line 2 in pane E, marked; the keyboard stays where it was.\nrev: r1' },
      { tool: 'pane_act', error: true, text: expect.stringContaining('a.ts changed since you read it') },
      { tool: 'pane_open', error: false, text: `The editor pane ${editor.id} shows that already: kept it as it was, not opened again (nor brought forward). Nothing moved there: "line" not taken in. To show a place in it, pane_act "reveal".` },
      { tool: 'pane_act', error: true, text: expect.stringContaining(`No pane ${elsewhere.id} beside this thread`) },
    ])
    // The window was asked as the agent's, with the read's rev given back; nothing for the other thread's pane.
    expect(asked.map((r) => [r.pane, r.act, r.by, r.rev ?? null])).toEqual([[editor.id, 'read', 'agent', null], [editor.id, 'reveal', 'agent', 'r1'], [editor.id, 'reveal', 'agent', 'old']])
    // One editor still, as the user left it: the agent's line not taken in (only its reveal moves it, gated and noted).
    const panesOf = async () => (await peer.call<ThreadInfo[]>('thread.list', {})).find((t) => t.id === thread.id)!.panes!.map((p) => [p.kind, p.params, p.by ?? null])
    expect(await panesOf()).toEqual([['editor', { path: 'a.ts' }, null]])
    // Nor from a thread's shell; the user's own open takes it in.
    const agentShell = await connectSocket(join(home, 'superego.sock'))
    try {
      await agentShell.peer.call('hello', { client: 'superego-cli', version: PROTOCOL_VERSION, from: thread.id })
      await agentShell.peer.call('action.run', { id: 'pane.open', exposure: 'cli', params: { thread: thread.id, kind: 'editor', params: { path: 'a.ts', line: 2 } } })
      expect(await panesOf()).toEqual([['editor', { path: 'a.ts' }, null]])
    } finally { agentShell.socket.destroy() }
    await peer.call('action.run', { id: 'pane.open', params: { thread: thread.id, kind: 'editor', params: { path: 'a.ts', line: 2 } } })
    expect(await panesOf()).toEqual([['editor', { path: 'a.ts', line: 2 }, null]])
    // The command line's act is the user's.
    const done = await peer.call<{ text: string }>('action.run', { id: 'pane.act', exposure: 'cli', params: { thread: thread.id, pane: editor.id, act: 'read' } })
    expect(done.text).toContain('Pane E (editor)')
    expect(asked.at(-1)!.by).toBe('user')
    // A thread's shell acts in its own thread's panes alone, as the agent; another's are refused before any window is asked.
    const shell = await connectSocket(join(home, 'superego.sock'))
    try {
      await shell.peer.call('hello', { client: 'superego-cli', version: PROTOCOL_VERSION, from: other.id })
      const before = asked.length
      await expect(shell.peer.call('action.run', { id: 'pane.act', exposure: 'cli', params: { thread: thread.id, pane: editor.id, act: 'read' } }))
        .rejects.toMatchObject({ kind: 'denied', message: expect.stringContaining(`only its own panes`) })
      // Nor passed on as another machine's thread's.
      await expect(peer.call('relay.as', { caller: { from: other.id }, method: 'action.run', params: { id: 'pane.act', exposure: 'cli', params: { thread: thread.id, pane: editor.id, act: 'reveal', args: { line: 1 } } } }))
        .rejects.toMatchObject({ kind: 'denied' })
      expect(asked.length).toBe(before)
      await shell.peer.call('action.run', { id: 'pane.act', exposure: 'cli', params: { thread: other.id, pane: elsewhere.id, act: 'read' } }).catch(() => undefined)
      expect(asked.at(-1)).toMatchObject({ thread: other.id, pane: elsewhere.id, by: 'agent' })
    } finally { shell.socket.destroy() }
    // eslint-disable-next-line no-console
    if (process.env.SHOW_PANE_CONTEXT) console.log(JSON.stringify({ tools: agent.tools.map((t) => t.name), panes: agent.instructions?.match(/Pane kinds for pane_open[\s\S]*?\n\n/)?.[0], results }, null, 2))
  } finally {
    socket.destroy()
    server.close()
    await daemon.close()
    delete process.env.SUPEREGO_REPLAY_SPEED
    delete process.env.SUPEREGO_MODEL
  }
})
