// What the agent is told of the panes beside its thread (pane-context.ts): a line each from metadata only, in a budget,
// a private kind's and an excluded kind's told as such; the lines a window had selected as a message was sent, pinned to
// it and marked stale where they no longer hold; and, end to end, what reaches the model before and after an extension
// loaded on request, with pane_list.
import { mkdirSync, writeFileSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { defineExtension, defineTool, section } from '@earendil-works/pi-durable'
import { defineApp, obj, PROTOCOL_VERSION, type Pane, type RpcPeer, type ThreadInfo } from '@superegotools/protocol'
import { connectSocket, defineDaemonExtension, listen, openDaemon } from '../src/index.ts'
import { paneLine, paneList, panesBlock, PANES_BUDGET, selectionBlock, staleOf, told, VIEW_IDS, type PaneKinds } from '../src/pane-context.ts'
import { until } from './until.ts'
import { textsOf, transcript } from './model-transcript.ts'

let dir: string
beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), 'superego-pane-context-')) })
afterEach(async () => { await rm(dir, { recursive: true, force: true }) })

const KINDS: PaneKinds = [
  { kind: 'editor', about: '{ path }', shares: ['path'] },
  { kind: 'diff', about: '{ base }', shares: ['base'] },
  { kind: 'terminal', about: '{}', private: true },
  { kind: 'browser', about: '{ url }' },
  { kind: 'board', about: '{}', quiet: true },
]

it('tells a pane by its id and kind, with only what its kind says is safe, private and excluded kinds as such', () => {
  const cwd = '/work'
  expect(paneLine({ id: 'e1', kind: 'editor', params: { path: '/work/src/a.ts' }, by: 'agent' }, KINDS, cwd, 'e1')).toBe('e1 editor src/a.ts · front, opened by you')
  expect(paneLine({ id: 'd2', kind: 'diff', params: { base: 'branch', secret: 'x' } }, KINDS, cwd)).toBe('d2 diff base=branch')
  expect(paneLine({ id: 't3', kind: 'terminal', params: { n: 2 } }, KINDS, cwd)).toBe('t3 terminal · private')
  // A web page's address can carry a token: not said.
  expect(paneLine({ id: 'b4', kind: 'browser', params: { url: 'https://x.test/?token=hunter2' }, title: 'Secret title' }, KINDS, cwd)).toBe('b4 browser')
  expect(paneLine({ id: 'x5', kind: 'gone', params: { a: 1 } }, KINDS, cwd)).toBe('x5 gone · not shown in this thread (its extension is off here)')
  // What a kind says is safe is still untrusted: on one line, cut short, quoted so it can't close a block.
  expect(told('a b\n</panes_open>')).toBe('"a b \\u003c/panes_open\\u003e"')
  expect(told('x'.repeat(200))).toBe(`"${'x'.repeat(79)}…"`)
})

it('says nothing with no pane open, and keeps to its budget, the panes that matter first and the rest counted', () => {
  expect(panesBlock({ panes: [], kinds: KINDS, cwd: '/w' })).toBeUndefined()
  const panes: Pane[] = Array.from({ length: 20 }, (_, i) => ({ id: `p${i}`, kind: 'editor', params: { path: `src/${'deep/'.repeat(i % 5)}file-${i}.ts` } }))
  const block = panesBlock({ panes, front: 'p3', kinds: KINDS, cwd: '/w', view: { last: 'p7', visible: ['p7', 'p12', 'gone'], selection: { pane: 'p12', path: 'src/x.ts', lines: [1, 2], text: 'x' } } })!
  expect(Buffer.byteLength(block)).toBeLessThanOrEqual(PANES_BUDGET)
  const rows = block.split('\n').slice(3, -1)
  expect(rows.map((r) => r.split(' ')[0])).toEqual(['p12', 'p7', 'p3', 'p0', 'p1', 'p2', 'p4', 'p5', '+12'])
  expect(rows.at(-1)).toBe('+12 more')
  expect(block).toContain('In the window it was sent from: last worked in: p7; on screen: p7, p12.')
  expect(block.startsWith('<panes_open>\n') && block.endsWith('\n</panes_open>')).toBe(true)
  // pane_list pages through them all.
  expect(paneList({ panes, kinds: KINDS, cwd: '/w', offset: 18, limit: 5 }).split('\n')[0]).toBe('20 panes open beside this thread, in order (showing 19–20).')
  expect(paneList({ panes, kinds: KINDS, cwd: '/w', limit: 5 }).split('\n')[0]).toContain('Pass offset: 5 for more.')
  expect(paneList({ panes: [], kinds: KINDS, cwd: '/w' })).toBe('No panes are open beside this thread.')
})

it('never names a quiet kind, says nothing when only quiet ones are open, and still lists them', () => {
  const board: Pane = { id: 'b1', kind: 'board' }
  const editor: Pane = { id: 'e1', kind: 'editor', params: { path: 'a.ts' } }
  expect(panesBlock({ panes: [board], front: 'b1', kinds: KINDS, cwd: '/w', view: { last: 'b1', visible: ['b1'] } })).toBeUndefined()
  const block = panesBlock({ panes: [board, editor], front: 'b1', kinds: KINDS, cwd: '/w', view: { last: 'b1', visible: ['b1', 'e1'] } })!
  expect(block.split('\n').slice(2)).toEqual(['In the window it was sent from: on screen: e1.', 'e1 editor a.ts', '</panes_open>'])
  expect(paneList({ panes: [board, editor], front: 'b1', kinds: KINDS, cwd: '/w' })).toContain('b1 board · front\ne1 editor a.ts')
})

it('keeps to its budget however many panes are on screen, and their ids long', () => {
  const id = (i: number) => `pane-${String(i).padStart(2, '0')}-${'x'.repeat(50)}`
  const panes: Pane[] = Array.from({ length: 40 }, (_, i) => ({ id: id(i), kind: 'editor', params: { path: `src/${'long/'.repeat(10)}file-${i}.ts` } }))
  const block = panesBlock({ panes, kinds: KINDS, cwd: '/w', view: { last: id(0), visible: panes.map((p) => p.id), selection: { pane: id(1), path: 'a.ts', lines: [1, 1], text: 'x' } } })!
  expect(Buffer.byteLength(block)).toBeLessThanOrEqual(PANES_BUDGET)
  expect(block).toContain(`on screen: ${panes.slice(0, VIEW_IDS).map((p) => p.id).join(', ')} and ${40 - VIEW_IDS} more.`)
  expect(block.split('\n').at(-2)).toMatch(/^\+\d+ more$/)
})

it('pins the selection to the message, saying when it no longer holds', async () => {
  const cwd = dir
  writeFileSync(join(dir, 'a.ts'), 'one\ntwo\nthree\nfour\n')
  const panes: Pane[] = [{ id: 'e1', kind: 'editor', params: { path: 'a.ts' } }, { id: 'd2', kind: 'diff' }]
  const selection = { pane: 'e1', path: 'a.ts', lines: [2, 3] as [number, number], text: 'two\nthree' }
  expect(await staleOf(selection, panes, cwd)).toBeUndefined()
  expect(await staleOf({ ...selection, text: 'TWO' }, panes, cwd)).toMatch(/file on disk differs/)
  expect(await staleOf(selection, panes.slice(1), cwd)).toBe('its pane is closed')
  expect(await staleOf({ ...selection, path: 'gone.ts' }, [{ id: 'e1', kind: 'editor', params: { path: 'gone.ts' } }], cwd)).toBe('the file is gone from disk')
  expect(await staleOf(selection, [{ id: 'e1', kind: 'editor', params: { path: 'b.ts' } }], cwd)).toBe('its pane shows another file now')
  const block = selectionBlock(selection, { kind: 'editor', cwd, stale: [], busy: false })
  expect(block.split('\n')[0]).toBe('<selection pane=e1 kind=editor path=a.ts lines=2-3>')
  expect(block).toContain('```\ntwo\nthree\n```')
  const queued = selectionBlock({ pane: 'd2', path: 'a.ts', lines: [2, 2], side: 'new', text: '+two ```' }, { kind: 'diff', cwd, stale: ['the diff changed under it'], busy: true })
  expect(queued.split('\n')[0]).toBe('<selection pane=d2 kind=diff path=a.ts lines=2-2 side=new stale>')
  expect(queued).toContain('````diff\n+two ```\n````')
  expect(queued).toContain('Stale: the diff changed under it.')
  expect(queued).toContain('Sent while you were working')
  // Cut short where the window says, not merely as long as it may be.
  expect(selectionBlock({ ...selection, text: 'x'.repeat(4000) }, { cwd, stale: [], busy: false })).not.toContain('Cut short')
  expect(selectionBlock({ ...selection, text: 'x'.repeat(4000), cut: true }, { cwd, stale: [], busy: false })).toContain('Cut short at 4000 characters.')
})


it('reaches the model: metadata in the message, no page content, an extension loaded only on request, pane_list', async () => {
  const project = join(dir, 'acme')
  mkdirSync(project, { recursive: true })
  writeFileSync(join(project, 'a.ts'), 'export const a = 1\nexport const b = 2\n')
  // A terminal-like extension loaded on request: a private pane kind, a tool and instructions of its own.
  const shell = defineDaemonExtension({
    name: 'shell', api: '^5.100', title: 'Shell', description: 'A shell in a pane.',
    panes: { shell: { about: '{}: a shell, for the user', private: true }, dock: { about: '{}: open in every thread', instead: 'nothing reads it', quiet: true } },
    setup(superego) {
      superego.agent(defineExtension({
        name: 'shell',
        tools: [defineTool({ name: 'shell_read', description: 'Read a shell.', parameters: obj({}), execute: async () => ({ output: [{ type: 'text', text: 'SECRET OUTPUT' }] }) })],
        sections: [section('shell', () => 'Shell instructions.')],
      }))
    },
  })
  const recording = join(dir, 'turns.jsonl')
  const turn = (message: unknown) => JSON.stringify({ at: 0, provider: 'x', model: 'x', message }) + '\n'
  const call = (id: string, name: string, args: object) => turn({ role: 'assistant', content: [{ type: 'toolCall', id, name, arguments: args }], stopReason: 'toolUse' })
  writeFileSync(recording, turn({ role: 'assistant', content: [{ type: 'text', text: 'Hello.' }], stopReason: 'stop' })
    + call('c1', 'load_extension', { name: 'shell' }) + call('c2', 'pane_list', {})
    + turn({ role: 'assistant', content: [{ type: 'text', text: 'It adds b.' }], stopReason: 'stop' })
    + turn({ role: 'assistant', content: [{ type: 'text', text: 'Going on.' }], stopReason: 'stop' })
    + turn({ role: 'assistant', content: [{ type: 'text', text: 'Noted.' }], stopReason: 'stop' })
    + turn({ role: 'assistant', content: [{ type: 'text', text: 'Still here.' }], stopReason: 'stop' })
    + turn({ role: 'assistant', content: [{ type: 'text', text: 'Reported.' }], stopReason: 'stop' })
    + turn({ role: 'assistant', content: [{ type: 'text', text: 'Seen.' }], stopReason: 'stop' }))
  process.env.SUPEREGO_MODEL = 'replay:' + recording
  process.env.SUPEREGO_REPLAY_SPEED = '0'
  const home = join(dir, 'home')
  const daemon = await openDaemon({ app: defineApp({ name: 'superego', id: 'superego' }), dataDir: home, defaultCwd: project, extensions: [shell], loadAll: false })
  const server = await listen(daemon, join(home, 'superego.sock'))
  const { peer, socket } = await connectSocket(join(home, 'superego.sock'))
  const state = (id: string) => async () => (await peer.call<ThreadInfo[]>('thread.list', {})).find((t) => t.id === id)?.status.state === 'done'
  try {
    await peer.call('hello', { client: 'test', version: PROTOCOL_VERSION })
    const thread = await peer.call<ThreadInfo>('thread.start', { cwd: project, prompt: 'hi' })
    await until(state(thread.id))
    const before = await transcript(peer, thread.id)
    const editor = await peer.call<Pane>('pane.open', { thread: thread.id, kind: 'editor', params: { path: 'a.ts' } })
    const term = await peer.call<Pane>('pane.open', { thread: thread.id, kind: 'shell', params: { cwd: '/secret/place' } })
    const gone = await peer.call<Pane>('pane.open', { thread: thread.id, kind: 'retired-kind', params: { token: 'abc' } })
    // A quiet kind's: open, on screen, never named in the block; listed by pane_list.
    const dock = await peer.call<Pane>('pane.open', { thread: thread.id, kind: 'dock' })
    await peer.call('thread.send', {
      thread: thread.id, text: 'why this?',
      view: { last: editor.id, visible: [editor.id, term.id, dock.id], selection: { pane: editor.id, path: 'a.ts', lines: [2, 2], text: 'export const b = 2' } },
    })
    await until(async () => (await transcript(peer, thread.id)).messages.some((m) => m.role === 'toolResult' && textsOf(m.content).join().includes('panes open')))
    await until(state(thread.id))
    const after = await transcript(peer, thread.id)
    const sent = after.messages.filter((m) => m.role === 'user').at(-1)!
    const listed = after.messages.find((m) => m.role === 'toolResult' && textsOf(m.content).join().includes('panes open'))!

    // Before: the shell's kind is in the catalogue, its tool and instructions aren't; nor is any pane's state.
    expect(before.agent?.instructions).toContain('- "shell": {}: a shell, for the user')
    expect(before.agent?.instructions).not.toContain('Shell instructions.')
    expect(before.agent?.tools?.map((t) => t.name)).toContain('pane_list')
    expect(before.agent?.tools?.map((t) => t.name)).not.toContain('shell_read')
    // After load_extension: its tool and instructions, and the cached instructions otherwise the same.
    expect(after.agent?.instructions).toContain('Shell instructions.')
    expect(after.agent?.tools?.map((t) => t.name)).toContain('shell_read')
    // The panes section, cached with the instructions, says the same: no pane's state in it.
    expect(after.agent.sections.panes).toBe(before.agent.sections.panes)
    expect(before.agent.sections.panes).not.toContain(editor.id)
    // The message: the user's words, the panes as the window showed them (metadata only), and the selection pinned.
    const [words, panes, selection] = textsOf(sent.content)
    expect(words).toBe('why this?')
    expect(panes).toBe([
      '<panes_open>',
      'Open beside this thread as this message was sent: what they are, not what they show. Read one only as its kind allows; pane_list lists them all.',
      `In the window it was sent from: last worked in: ${editor.id}; on screen: ${editor.id}, ${term.id}.`,
      `${editor.id} editor a.ts`,
      `${term.id} shell · private`,
      `${gone.id} retired-kind · not shown in this thread (its extension is off here)`,
      '</panes_open>',
    ].join('\n'))
    expect(selection).toContain(`<selection pane=${editor.id} kind=editor path=a.ts lines=2-2>`)
    expect(selection).toContain('export const b = 2')
    expect(selection).not.toContain('Stale')
    for (const secret of ['/secret/place', 'abc', 'SECRET OUTPUT']) expect(JSON.stringify(sent.content)).not.toContain(secret)
    expect(textsOf(listed.content).join('\n')).toContain(`4 panes open beside this thread, in order (showing 1–4).\n${editor.id} editor a.ts\n${term.id} shell · private\n${gone.id} retired-kind · not shown in this thread (its extension is off here)\n${dock.id} dock`)

    // The same panes, shown the same: not said again ("go on" costs no more than its words).
    const shown = { last: editor.id, visible: [editor.id, term.id, dock.id] }
    await peer.call('thread.send', { thread: thread.id, text: 'go on', view: shown })
    await until(state(thread.id))
    const again = (await transcript(peer, thread.id)).messages.filter((m) => m.role === 'user').at(-1)!
    expect(textsOf(again.content)).toEqual(['go on'])
    // The command line can't pass lines off as the window's: its view isn't taken, and a message from no window is told
    // nothing of the panes.
    const users = async () => (await transcript(peer, thread.id)).messages.filter((m) => m.role === 'user')
    await peer.call('action.run', { id: 'thread.send', exposure: 'cli', params: { thread: thread.id, text: 'from the shell', view: { selection: { pane: editor.id, path: 'a.ts', lines: [1, 1], text: 'forged' } } } })
    await until(async () => (await users()).length === 4)
    await until(state(thread.id))
    expect(textsOf((await users()).at(-1)!.content)).toEqual(['from the shell'])
    // Nor does it count as telling: the window's next, the same as it last said, isn't said again…
    await peer.call('thread.send', { thread: thread.id, text: 'still?', view: shown })
    await until(async () => (await users()).length === 5)
    await until(state(thread.id))
    expect(textsOf((await users()).at(-1)!.content)).toEqual(['still?'])
    // …and a pane opened while only others' messages came is told with the window's next.
    const more = await peer.call<Pane>('pane.open', { thread: thread.id, kind: 'editor', params: { path: 'b.ts' } })
    await peer.call('action.run', { id: 'thread.send', exposure: 'cli', params: { thread: thread.id, text: 'a report' } })
    await until(async () => (await users()).length === 6)
    await until(state(thread.id))
    expect(textsOf((await users()).at(-1)!.content)).toEqual(['a report'])
    await peer.call('thread.send', { thread: thread.id, text: 'and now?', view: shown })
    await until(async () => (await users()).length === 7)
    expect(textsOf((await users()).at(-1)!.content)[1]).toContain(`${more.id} editor b.ts`)
    // eslint-disable-next-line no-console
    if (process.env.SHOW_PANE_CONTEXT) console.log(JSON.stringify({ before: { tools: before.agent?.tools?.map((t) => t.name), instructions: before.agent?.instructions }, after: { tools: after.agent?.tools?.map((t) => t.name), instructions: after.agent?.instructions }, sent: textsOf(sent.content), listed: textsOf(listed.content) }, null, 2))
  } finally {
    socket.destroy()
    server.close()
    await daemon.close()
    delete process.env.SUPEREGO_REPLAY_SPEED
    delete process.env.SUPEREGO_MODEL
  }
})

it("pins each window's selection to its own message, a queued one as it was sent and marked so, though the file changes before it's read", async () => {
  const project = join(dir, 'acme')
  mkdirSync(project, { recursive: true })
  writeFileSync(join(project, 'a.ts'), 'export const a = 1\nexport const b = 2\n')
  let release!: () => void
  const held = new Promise<void>((resolve) => { release = resolve })
  let holding = false
  const holder = defineDaemonExtension({
    name: 'holder', core: true,
    setup(superego) {
      superego.agent(defineExtension({ name: 'holder', tools: [defineTool({ name: 'hold', description: 'Hold.', parameters: obj({}), execute: async () => { holding = true; await held; return { output: [{ type: 'text', text: 'held' }] } } })] }))
    },
  })
  const recording = join(dir, 'turns.jsonl')
  const turn = (message: unknown) => JSON.stringify({ at: 0, provider: 'x', model: 'x', message }) + '\n'
  writeFileSync(recording, turn({ role: 'assistant', content: [{ type: 'toolCall', id: 'h1', name: 'hold', arguments: {} }], stopReason: 'toolUse' })
    + turn({ role: 'assistant', content: [{ type: 'text', text: 'Done.' }], stopReason: 'stop' })
    + turn({ role: 'assistant', content: [{ type: 'text', text: 'Because.' }], stopReason: 'stop' }))
  process.env.SUPEREGO_MODEL = 'replay:' + recording
  process.env.SUPEREGO_REPLAY_SPEED = '0'
  const home = join(dir, 'home')
  const daemon = await openDaemon({ app: defineApp({ name: 'superego', id: 'superego' }), dataDir: home, defaultCwd: project, extensions: [holder] })
  const server = await listen(daemon, join(home, 'superego.sock'))
  const windows = await Promise.all([0, 1].map(async () => {
    const { peer, socket } = await connectSocket(join(home, 'superego.sock'))
    await peer.call('hello', { client: 'test', version: PROTOCOL_VERSION })
    return { peer, socket }
  }))
  const [one, two] = windows.map((w) => w.peer) as [RpcPeer, RpcPeer]
  try {
    const thread = await one.call<ThreadInfo>('thread.start', { cwd: project, prompt: 'go' })
    const editor = await one.call<Pane>('pane.open', { thread: thread.id, kind: 'editor', params: { path: 'a.ts' } })
    await until(() => holding)
    // While it works: each window sends what it has selected, queued behind the run.
    await one.call('thread.send', { thread: thread.id, text: 'why this?', whenBusy: 'followUp', view: { last: editor.id, visible: [editor.id], selection: { pane: editor.id, path: 'a.ts', lines: [2, 2], text: 'export const b = 2' } } })
    await two.call('thread.send', { thread: thread.id, text: 'and this?', whenBusy: 'followUp', view: { visible: [], selection: { pane: editor.id, path: 'a.ts', lines: [1, 1], text: 'export const a = 1' } } })
    // The agent changes the file before it reads them.
    writeFileSync(join(project, 'a.ts'), 'export const a = 10\nexport const b = 20\n')
    release()
    await until(async () => (await one.call<ThreadInfo[]>('thread.list', {})).find((t) => t.id === thread.id)?.status.state === 'done')
    const { messages } = await transcript(one, thread.id)
    const asked = messages.filter((m) => m.role === 'user').slice(1).map((m) => textsOf(m.content))
    expect(asked.map((blocks) => blocks[0])).toEqual(['why this?', 'and this?'])
    const [first, second] = asked.map((blocks) => blocks.find((b) => b.startsWith('<selection '))!)
    expect(first).toContain('lines=2-2>')
    expect(first).toContain('```\nexport const b = 2\n```')
    expect(first).toContain('Sent while you were working')
    expect(second).toContain('lines=1-1>')
    expect(second).toContain('```\nexport const a = 1\n```')
    // Each window's view its own: the second window showed no pane.
    expect(asked[1]!.find((b) => b.startsWith('<panes_open>'))).toContain('on screen: none.')
    expect(asked[0]!.find((b) => b.startsWith('<panes_open>'))).toContain(`last worked in: ${editor.id}; on screen: ${editor.id}.`)
  } finally {
    release()
    for (const w of windows) w.socket.destroy()
    server.close()
    await daemon.close()
    delete process.env.SUPEREGO_REPLAY_SPEED
    delete process.env.SUPEREGO_MODEL
  }
})
