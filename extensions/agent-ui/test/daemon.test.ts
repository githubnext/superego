import { join } from 'node:path'
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context'
import { createSession, defineExtension, defineTool, ToolTask, wrapTool } from '@earendil-works/pi-durable'
import { SqliteStorage } from '@earendil-works/pi-durable/storage/sqlite'
import { openNodeSqliteDatabase } from '@earendil-works/pi-durable/storage/sqlite/node'
import { obj, str } from '@earendil-works/pi-schema'
import { defineAction, defineDaemonExtension } from '@superegotools/daemon'
import { afterEach, expect, it } from 'vitest'
import { callTool, callTools, say, testDaemon, type TestDaemon } from '@superegotools/sdk/testing'
import type { Json, ThreadInfo } from '@superegotools/protocol'
import agentUi, { ANSWERED, KEY } from '../src/daemon.ts'
import { ANSWER, PANES, WAITING, type ThreadPanes, type Waiting } from '../src/shared.ts'

let daemon: TestDaemon | undefined
afterEach(async () => { await daemon?.close(); daemon = undefined })

type Message = { role?: string; isError?: boolean; content?: { text?: string }[]; details?: unknown }
const toolResults = async (id: string) =>
  (JSON.parse(await daemon!.transcript(id)) as { model?: Message[] }[]).map((entry) => entry.model?.[0]).filter((m) => m?.role === 'toolResult') as Message[]
const statusOf = async (id: string) => (await daemon!.call<ThreadInfo[]>('thread.list', {})).find((t) => t.id === id)!.status

const BLOCKS: Json[] = [
  { type: 'markdown', text: 'Which layout?' },
  { type: 'choice', id: 'layout', options: [{ label: 'Grid', value: 'grid' }, { label: 'List', value: 'list', description: 'Denser' }] },
]

it('waits on ask_user and ask_ui in one queue, oldest first, each answered by any client', async () => {
  daemon = await testDaemon({
    extensions: [agentUi],
    model: [
      callTools(
        { name: 'ask_user', id: 'q', args: { question: 'I looked.\n\nWhich colour?', options: ['red', { label: 'blue', description: 'like the sky' }] } },
        { name: 'ask_ui', id: 'f', args: { title: 'Pick a layout', blocks: BLOCKS } },
      ),
      say('Blue lists it is.'),
    ],
  })
  expect(daemon.extensions.map((e) => e.name)).toContain('agent-ui')
  const thread = await daemon.thread()
  // The thread's own scope; another's hears nothing.
  const waiting = await daemon.watch<Waiting[]>(WAITING, { scope: thread.id })
  const other = await daemon.watch<Waiting[]>(WAITING, { scope: 'another' })
  await daemon.call('thread.send', { thread: thread.id, text: 'pick for me' })
  await waiting.until((list) => list.length === 2, 'both to wait')
  expect(waiting.value).toMatchObject([
    { id: 'q', tool: 'ask_user', thread: thread.id, question: 'I looked.\n\nWhich colour?', options: [{ label: 'red' }, { label: 'blue', description: 'like the sky' }] },
    { id: 'f', tool: 'ask_ui', thread: thread.id, title: 'Pick a layout', blocks: BLOCKS },
  ])
  expect(await statusOf(thread.id)).toEqual({ state: 'blocked', kind: 'question', msg: 'I looked.\n\nWhich colour?' })

  await expect(daemon.dispatch(ANSWER, { id: 'nope', text: 'x' })).rejects.toMatchObject({ kind: 'not_found' })
  // A question is answered in words, and some words: blank isn't an answer.
  await expect(daemon.dispatch(ANSWER, { id: 'q', values: {} })).rejects.toMatchObject({ kind: 'invalid' })
  await expect(daemon.dispatch(ANSWER, { id: 'q', text: '   ' })).rejects.toMatchObject({ kind: 'invalid' })
  await daemon.dispatch(ANSWER, { id: 'q', text: ' blue ' })
  // The next comes up, and the thread says so.
  await waiting.until((list) => list.length === 1 && list[0]!.id === 'f', 'the form to be next')
  expect(await statusOf(thread.id)).toEqual({ state: 'blocked', kind: 'question', msg: 'Pick a layout' })

  await expect(daemon.dispatch(ANSWER, { id: 'f', values: ['x'] })).rejects.toMatchObject({ kind: 'invalid' })
  await daemon.dispatch(ANSWER, { id: 'f', values: { layout: 'list' }, button: 'submit' })
  await waiting.until((list) => list.length === 0, 'nothing to wait on')
  await daemon.idle(thread.id)
  expect(other.seen).toEqual([[]])

  const [question, form] = await toolResults(thread.id)
  expect(question!.content![0]!.text).toBe('The user answered: blue')
  expect(question!.details).toMatchObject({ id: 'q', answer: 'blue' })
  expect(JSON.parse(form!.content![0]!.text!)).toEqual({ values: { layout: 'list' }, button: 'submit' })
  // Locked on the answer, with the UI it answered, after a reload too.
  expect(form!.details).toMatchObject({ id: 'f', title: 'Pick a layout', blocks: BLOCKS, answer: { values: { layout: 'list' }, button: 'submit' } })
  expect(await daemon.transcript(thread.id)).toContain('Blue lists it is.')
})

it('takes an answer to ask_ui in words instead', async () => {
  daemon = await testDaemon({ extensions: [agentUi], model: [callTool('ask_ui', { blocks: BLOCKS }, 'f'), say('Fine.')] })
  const thread = await daemon.thread('set it up')
  expect(await statusOf(thread.id)).toMatchObject({ state: 'blocked', msg: 'Waiting for your answer' })
  // Two answers at the same moment (two windows): the first is taken, the second told it's no longer waiting.
  const [first, second] = await Promise.allSettled([
    daemon.dispatch(ANSWER, { id: 'f', text: ' whatever is fastest ' }),
    daemon.dispatch(ANSWER, { id: 'f', text: 'the other one' }),
  ])
  expect(first.status).toBe('fulfilled')
  expect(second).toMatchObject({ status: 'rejected', reason: { kind: 'not_found' } })
  await daemon.until(async () => (await statusOf(thread.id)).state === 'done', 'the run to end')
  const [result] = await toolResults(thread.id)
  expect(JSON.parse(result!.content![0]!.text!)).toEqual({ text: 'whatever is fastest' })
})

it('answers a tuning ask_ui with CSS-ready values, what changed and the tokens they sit on', async () => {
  const TUNE: Json[] = [
    { type: 'preview', html: '<div style="padding:{{pad}};color:{{accent}}">Card</div>' },
    { type: 'length', id: 'pad', label: 'Padding', stops: [{ value: 16, label: 'space-4' }, { value: 24, label: 'space-5' }], default: 16 },
    { type: 'length', id: 'radius', label: 'Radius', max: 24, default: 12 },
    { type: 'color', id: 'accent', swatches: ['--superego-accent', { value: '--superego-machine-1', label: 'teal' }] },
  ]
  daemon = await testDaemon({ extensions: [agentUi], model: [callTool('ask_ui', { title: 'Tune the card', blocks: TUNE }, 't'), say('Writing them in.')] })
  const thread = await daemon.thread('tune it')
  await daemon.until(async () => (await statusOf(thread.id)).state === 'blocked', 'the ask to wait')
  await daemon.dispatch(ANSWER, { id: 't', values: { pad: '24px', radius: '12px', accent: '--superego-machine-1' }, button: 'submit' })
  await daemon.until(async () => (await statusOf(thread.id)).state === 'done', 'the run to end')
  const [result] = await toolResults(thread.id)
  expect(JSON.parse(result!.content![0]!.text!)).toEqual({
    values: { pad: '24px', radius: '12px', accent: '--superego-machine-1' }, button: 'submit', changed: ['pad', 'accent'], tokens: { pad: 'space-5', accent: 'teal' },
  })
})

it('show_ui returns at once, with the whole UI in its details; bad blocks get errors to fix', async () => {
  daemon = await testDaemon({
    extensions: [agentUi],
    model: [
      callTool('show_ui', { blocks: [{ type: 'markdown', txt: 'oops' }] }),
      callTool('show_ui', { title: 'Layouts', blocks: BLOCKS }),
      callTool('show_ui', { blocks: [{ type: 'buttons', buttons: [{ id: 'rm', label: 'Continue', action: 'machine.remove' }] }] }),
      say('Pick one when you like.'),
    ],
  })
  const thread = await daemon.thread('show me layouts')
  const [bad, good, acting] = await toolResults(thread.id)
  expect(bad!.isError).toBe(true)
  expect(bad!.content![0]!.text).toContain('blocks[0].text: missing')
  expect(bad!.content![0]!.text).toContain('blocks[0].txt: unknown field')
  expect(good!.isError).toBe(false)
  expect(good!.details).toEqual({ title: 'Layouts', blocks: BLOCKS })
  // An agent's buttons answer: never one that runs an action.
  expect(acting!.isError).toBe(true)
  expect(acting!.content![0]!.text).toContain("blocks[0].buttons[0]: an agent's buttons answer; they can't run actions")
})

it('opens a ui pane with { id }, updates its UI by id, and keeps it across a restart', async () => {
  const first: Json[] = [{ type: 'markdown', text: 'Building…' }]
  const second: Json[] = [{ type: 'kv', items: [{ label: 'Tests', value: 'passing' }] }, { type: 'buttons', buttons: [{ id: 'ship', label: 'Ship it' }] }]
  daemon = await testDaemon({
    extensions: [agentUi],
    model: [
      callTool('open_ui', { id: 'status', title: 'Build', blocks: first }),
      callTool('update_ui', { id: 'status', title: 'Build: green', blocks: second }),
      callTool('update_ui', { id: 'nope', blocks: first }),
      say('All green.'),
    ],
  })
  const thread = await daemon.thread('build it')
  const [info] = await daemon.call<ThreadInfo[]>('thread.list', {})
  expect(info!.panes).toEqual([{ id: expect.any(String), kind: 'ui', title: 'Build: green', params: { id: 'status' } }])
  // In the thread's own scope, read from the thread as it's watched (null until then); another's has none: empty.
  const panes = await daemon.watch<ThreadPanes | null>(PANES, { scope: thread.id })
  await panes.until((value) => value !== null)
  expect(panes.value!.status).toMatchObject({ id: 'status', title: 'Build: green', blocks: second })
  const another = await daemon.watch<ThreadPanes | null>(PANES, { scope: 'another' })
  expect(await another.until((value) => value !== null)).toEqual({})

  const results = await toolResults(thread.id)
  expect(results.map((r) => r.isError)).toEqual([false, false, true])
  expect(results[2]!.content![0]!.text).toContain('No UI pane "nope"')

  // Kept with the thread: read again as a pane watches it, after the daemon restarts.
  daemon = await daemon.restart()
  const kept = await daemon.watch<ThreadPanes | null>(PANES, { scope: thread.id })
  await kept.until((value) => value !== null)
  expect(kept.value!.status?.blocks).toEqual(second)
})

it('withdraws what a stopped thread waits on, both kinds, and the queue empties', async () => {
  daemon = await testDaemon({
    extensions: [agentUi],
    model: [callTools({ name: 'ask_user', id: 'q', args: { question: 'Which colour?' } }, { name: 'ask_ui', id: 'f', args: { blocks: BLOCKS } })],
  })
  const thread = await daemon.thread()
  const waiting = await daemon.watch<Waiting[]>(WAITING, { scope: thread.id })
  await daemon.call('thread.send', { thread: thread.id, text: 'ask me' })
  await waiting.until((list) => list.length === 2, 'both to wait')
  await daemon.dispatch('thread.stop', { thread: thread.id })
  await waiting.until((list) => list.length === 0, 'the queue to empty')
  await daemon.idle(thread.id)
  expect((await statusOf(thread.id)).state).not.toBe('blocked')
  const results = await toolResults(thread.id)
  expect(results.map((r) => [r.isError, r.content![0]!.text])).toEqual([[true, expect.stringMatching(/aborted/)], [true, expect.stringMatching(/aborted/)]])
  await expect(daemon.dispatch(ANSWER, { id: 'q', text: 'red' })).rejects.toMatchObject({ kind: 'not_found' })
})

it('waits through restarts, both kinds as they were asked: listed, blocked, answered once', async () => {
  daemon = await testDaemon({
    extensions: [agentUi],
    model: [callTools({ name: 'ask_user', id: 'q', args: { question: 'Which colour?', options: ['red'] } }, { name: 'ask_ui', id: 'f', args: { title: 'Pick a layout', blocks: BLOCKS } })],
  })
  const thread = await daemon.thread('ask me')
  const waiting = await daemon.watch<Waiting[]>(WAITING, { scope: thread.id })
  const asked = await waiting.until((list) => list.length === 2, 'both to wait')
  await daemon.restart()
  // The same two, not asked again (`at`), before anything is answered.
  expect(waiting.value).toEqual(asked)
  expect(await statusOf(thread.id)).toEqual({ state: 'blocked', kind: 'question', msg: 'Which colour?' })
  await daemon.dispatch(ANSWER, { id: 'f', values: { layout: 'list' }, button: 'submit', from: { where: 'on the board' } })
  await waiting.until((list) => list.length === 1, 'the form answered')
  // The form's answer is in; the question waits on, and a late second answer to the form is refused then too.
  await daemon.restart({ model: [say('Red lists.')] })
  expect(waiting.value).toEqual([asked[0]])
  await expect(daemon.dispatch(ANSWER, { id: 'f', text: 'late' })).rejects.toMatchObject({ kind: 'not_found' })
  await daemon.dispatch(ANSWER, { id: 'q', text: 'red' })
  await daemon.waitFor(thread, (info) => info.status.state === 'done', 'the run to end')
  const [form, question] = await toolResults(thread.id)
  expect(question).toMatchObject({ isError: false, details: { id: 'q', question: 'Which colour?', answer: 'red' } })
  expect(form).toMatchObject({ isError: false, details: { id: 'f', blocks: BLOCKS, answer: { values: { layout: 'list' }, button: 'submit' }, from: { where: 'on the board' } } })
})

it('takes in an answer the daemon ended on before the agent had it: never asked again, a second refused', async () => {
  daemon = await testDaemon({ extensions: [agentUi], model: [callTool('ask_user', { question: 'Which colour?' }, 'q')] })
  const thread = await daemon.thread('ask me')
  const waiting = await daemon.watch<Waiting[]>(WAITING, { scope: thread.id })
  await waiting.until((list) => list.length === 1, 'the question')
  const file = join(daemon.dataDir, `${daemon.app.id}.sqlite`)
  await daemon.restart({
    model: [say('Blue it is.')],
    // As a process killed right after it accepted the answer leaves it: delivered, and nothing run since.
    async whileStopped() {
      const session = createSession(await SqliteStorage.open(await openNodeSqliteDatabase(file)))
      const answer = (text: string) => session.commit(async (tx) => {
        const [task] = (await tx.scanTasks({ kind: ToolTask.definition.name, status: 'sleeping' }, 10)).items
        return tx.signal(task!.id, ANSWERED, KEY, { reply: { values: {}, text } })
      }, BACKGROUND_CONTEXT)
      expect(await answer('blue')).toBe('delivered')
      expect(await answer('red')).toBe('duplicate')
      await session.close(BACKGROUND_CONTEXT)
    },
  })
  await daemon.waitFor(thread, (info) => info.status.state === 'done', 'the run to end')
  // Its watchers never saw it waiting again: only the question, then nothing.
  expect(waiting.seen.map((list) => list?.length ?? 0).join('')).toMatch(/^0*1+0+$/)
  await expect(daemon.dispatch(ANSWER, { id: 'q', text: 'red' })).rejects.toMatchObject({ kind: 'not_found' })
  expect((await toolResults(thread.id)).map((r) => r.content![0]!.text)).toEqual(['The user answered: blue'])
})

it('keeps a decision’s answer though the daemon stops as it is being kept: the call takes it in again', async () => {
  let keeping = 0
  const decisions = defineDaemonExtension({
    name: 'decisions',
    setup(superego) {
      superego.action(defineAction({
        id: 'decisions.keep', title: 'Keep', expose: [],
        async run() {
          if (++keeping === 1) await new Promise((_, reject) => superego.signal.addEventListener('abort', () => reject(new Error('stopping')), { once: true }))
          return { id: 'd', number: 7, by: 'user' }
        },
      }))
    },
  })
  daemon = await testDaemon({ extensions: [agentUi, decisions], model: [callTool('ask_user', { question: 'Which colour?', decision: true }, 'q')] })
  const thread = await daemon.thread('ask me')
  await daemon.dispatch(ANSWER, { id: 'q', text: 'blue' })
  await daemon.until(() => keeping === 1, 'the answer being kept')
  await daemon.restart({ model: [say('Blue it is.')] })
  await daemon.waitFor(thread, (info) => info.status.state === 'done', 'the run to end')
  expect((await toolResults(thread.id)).map((r) => r.content![0]!.text)).toEqual(['The user answered: blue (kept as D7)'])
})

it('keeps a decision’s answer that is taken in only once Decisions is torn down, as the daemon stops', async () => {
  const decisions = defineDaemonExtension({
    name: 'decisions',
    setup(superego) { superego.action(defineAction({ id: 'decisions.keep', title: 'Keep', expose: [], run: () => ({ id: 'd', number: 7, by: 'user' }) })) },
  })
  let woken = 0
  // The call, woken, reads its answer only as every extension goes, and the runs are yet to be stopped.
  const late = defineDaemonExtension({
    name: 'late',
    setup(superego) {
      superego.agent(defineExtension({ name: 'late', wraps: [wrapTool({ name: 'ask_user' } as Parameters<typeof wrapTool>[0], (base) => ({
        ...base,
        async execute(args, api, context) {
          const readSignal: typeof api.readSignal = async (...asked) => {
            const answer = await api.readSignal(...asked)
            if (answer && ++woken === 1) await new Promise((resolve) => superego.signal.addEventListener('abort', resolve, { once: true }))
            return answer
          }
          return base.execute(args, { ...api, readSignal }, context)
        },
      }))] }))
    },
  })
  daemon = await testDaemon({ extensions: [agentUi, decisions, late], model: [callTool('ask_user', { question: 'Which colour?', decision: true }, 'q')] })
  const thread = await daemon.thread('ask me')
  await daemon.dispatch(ANSWER, { id: 'q', text: 'blue' })
  await daemon.until(() => woken === 1, 'the call to wake')
  // Each thread's watch is let go of before the runs are stopped: with many, there's time between.
  for (let i = 0; i < 40; i++) await daemon.thread()
  await daemon.restart({ model: [say('Blue it is.')] })
  await daemon.waitFor(thread, (info) => info.status.state === 'done', 'the run to end')
  expect((await toolResults(thread.id)).map((r) => r.content![0]!.text)).toEqual(['The user answered: blue (kept as D7)'])
})

/** A tool that has its round's calls run one by one. */
const inTurn = defineDaemonExtension({
  name: 'in-turn',
  setup(superego) {
    superego.agent(defineExtension({ name: 'in-turn', tools: [defineTool({
      name: 'in_turn', description: 'In turn', parameters: obj({}), executionMode: 'sequential', execute: async () => ({ output: [{ type: 'text', text: 'done' }] }),
    })] }))
  },
})
const turn = (on: boolean) => daemon!.call('settings.set', { key: 'extensions.agent-ui', value: on })

it('finishes a question though Agent UI was turned off, and a message sent, as it waited: nothing else of it runs', async () => {
  daemon = await testDaemon({
    extensions: [agentUi, inTurn],
    model: [callTools({ name: 'ask_user', id: 'q', args: { question: 'Which colour?' } }, { name: 'show_ui', id: 's', args: { blocks: BLOCKS } }, { name: 'in_turn', id: 'i' })],
  })
  const thread = await daemon.thread('ask me')
  await turn(false)
  await daemon.call('thread.send', { thread: thread.id, text: 'and hurry' })
  // Sent again, and over a restart: kept as long as it waits.
  await daemon.call('thread.send', { thread: thread.id, text: 'please' })
  await daemon.restart({ model: [callTool('ask_user', { question: 'And now?' }, 'again'), say('Red it is.'), say('Yes.')] })
  await daemon.dispatch(ANSWER, { id: 'q', text: 'red' })
  await daemon.waitFor(thread, (info) => info.status.state === 'done', 'the run to end')
  expect((await daemon.toolCalls(thread)).map((c) => [c.id, c.result!.isError, c.result!.text])).toEqual([
    ['q', false, 'The user answered: red'],
    ['s', true, expect.stringContaining('show_ui is no longer available in this thread')],
    ['i', false, 'done'],
    ['again', true, expect.stringContaining('ask_user is not available')],
  ])
})

it('finishes a question another tool asked, though Agent UI was turned off, and a message sent, as it waited', async () => {
  const asker = defineDaemonExtension({
    name: 'asker',
    setup(superego) {
      superego.agent(defineExtension({ name: 'asker', tools: [defineTool({
        name: 'check', description: 'Check', parameters: obj({}),
        async execute(_args, api, context) {
          const asked = await api.executeTool('ask_user', { question: 'Which colour?' }, context, { progress: false })
          const next = await api.executeTool('ask_user', { question: 'And now?' }, context)
          return { output: [{ type: 'text', text: [asked, next].map((r) => r.isError ? r.diagnostics[0]?.message : (r.details as { answer?: string }).answer).join('; ') }] }
        },
      })] }))
    },
  })
  daemon = await testDaemon({ extensions: [agentUi, asker], model: [callTool('check', {}, 'c'), say('Red it is.'), say('Yes.')] })
  const thread = await daemon.thread()
  const waiting = await daemon.watch<Waiting[]>(WAITING, { scope: thread.id })
  await daemon.call('thread.send', { thread: thread.id, text: 'check' })
  const [asked] = await waiting.until((list) => list.length === 1, 'the question')
  await turn(false)
  await daemon.call('thread.send', { thread: thread.id, text: 'and hurry' })
  await daemon.dispatch(ANSWER, { id: asked!.id, text: 'red' })
  await daemon.waitFor(thread, (info) => info.status.state === 'done', 'the run to end')
  expect((await daemon.toolCalls(thread))[0]!.result).toEqual({ isError: false, text: expect.stringMatching(/^red; .*ask_user is no longer available in this thread/) })
})

it('finishes a question though Agent UI was off for a message as it waited, and is on again', async () => {
  daemon = await testDaemon({ extensions: [agentUi], model: [callTool('ask_user', { question: 'Which colour?' }, 'q'), say('Red it is.'), callTool('ask_user', { question: 'And now?' }, 'again')] })
  const thread = await daemon.thread('ask me')
  await turn(false)
  await daemon.call('thread.send', { thread: thread.id, text: 'and hurry', whenBusy: 'steer' })
  await turn(true)
  expect(await statusOf(thread.id)).toMatchObject({ state: 'blocked', msg: 'Which colour?' })
  await daemon.dispatch(ANSWER, { id: 'q', text: 'red' })
  await daemon.waitFor(thread, (info) => info.status.state === 'done', 'the run to end')
  expect((await toolResults(thread.id)).map((r) => r.content![0]!.text)).toEqual(['The user answered: red'])
  // Its tools are all there again with the next message.
  await daemon.send(thread, 'ask again')
  expect(await statusOf(thread.id)).toMatchObject({ state: 'blocked', msg: 'And now?' })
})

it('answers the thread meant where two wait on calls of one id, and none when it isn’t said', async () => {
  daemon = await testDaemon({ extensions: [agentUi], model: [callTool('ask_user', { question: 'One?' }, 'q'), callTool('ask_user', { question: 'Two?' }, 'q'), say('Thanks.')] })
  const one = await daemon.thread('ask me')
  const two = await daemon.thread('ask me')
  await expect(daemon.dispatch(ANSWER, { id: 'q', text: 'yes' })).rejects.toMatchObject({ kind: 'invalid', message: expect.stringContaining('say which') })
  await daemon.dispatch(ANSWER, { id: 'q', thread: two.id, text: 'yes' })
  await daemon.waitFor(two, (info) => info.status.state === 'done', 'the second to end')
  expect(await statusOf(one.id)).toMatchObject({ state: 'blocked', msg: 'One?' })
  await expect(daemon.dispatch(ANSWER, { id: 'q', thread: two.id, text: 'yes' })).rejects.toMatchObject({ kind: 'not_found' })
})

it('withdraws a question from before a restart when its thread is stopped', async () => {
  daemon = await testDaemon({ extensions: [agentUi], model: [callTool('ask_user', { question: 'Which colour?' }, 'q')] })
  const thread = await daemon.thread('ask me')
  await daemon.restart()
  const waiting = await daemon.watch<Waiting[]>(WAITING, { scope: thread.id })
  expect(waiting.value).toHaveLength(1)
  await daemon.dispatch('thread.stop', { thread: thread.id })
  await waiting.until((list) => list.length === 0, 'the queue to empty')
  await expect(daemon.dispatch(ANSWER, { id: 'q', text: 'red' })).rejects.toMatchObject({ kind: 'not_found' })
  expect((await statusOf(thread.id)).state).not.toBe('blocked')
})

it('takes over a question an older Superego was waiting on in memory', async () => {
  const older = defineDaemonExtension({
    name: 'agent-ui', version: '1.5.0', api: '^5.87', title: 'Agent UI',
    setup(superego) {
      superego.agent(defineExtension({ name: 'agent-ui', tools: [defineTool({
        name: 'ask_user', description: 'Ask', parameters: obj({ question: str() }), replay: 'safe',
        async execute({ question }, api, context) {
          await api.details({ id: api.callId, question, options: [] }, context)
          superego.dispatch('thread.rename', { thread: String(api.conversationId), title: 'Asked' }).catch(() => {})
          return new Promise<never>((_, reject) => context.abortSignal?.addEventListener('abort', () => reject(new Error('withdrawn'))))
        },
      })] }))
    },
  })
  const extensions = [older]
  daemon = await testDaemon({ extensions, model: [callTool('ask_user', { question: 'Which colour?' }, 'q')] })
  const thread = await daemon.thread()
  await daemon.call('thread.send', { thread: thread.id, text: 'ask me' })
  await daemon.waitFor(thread, (info) => info.title === 'Asked', 'the older one to ask')
  extensions[0] = agentUi
  await daemon.restart({ model: [say('Red it is.')] })
  const waiting = await daemon.watch<Waiting[]>(WAITING, { scope: thread.id })
  await waiting.until((list) => list?.[0]?.id === 'q', 'the question')
  await daemon.dispatch(ANSWER, { id: 'q', text: 'red' })
  await daemon.waitFor(thread, (info) => info.status.state === 'done', 'the run to end')
  expect((await toolResults(thread.id)).map((r) => r.content![0]!.text)).toEqual(['The user answered: red'])
})

it("tells a pane watching already of each change, live; a thread keeps its newest 20 panes' UI", async () => {
  const blocks = (text: string): Json[] => [{ type: 'markdown', text }]
  daemon = await testDaemon({
    extensions: [agentUi],
    model: [
      callTool('open_ui', { id: 'status', title: 'Build', blocks: blocks('Building…') }),
      callTool('update_ui', { id: 'status', blocks: blocks('Green.') }),
      ...Array.from({ length: 20 }, (_, i) => callTool('open_ui', { id: `p${i}`, title: `P${i}`, blocks: blocks(`${i}`) })),
      say('Done.'),
    ],
  })
  const thread = await daemon.thread()
  // Watched before anything is drawn: then told of the pane as it's opened and as it's updated.
  const panes = await daemon.watch<ThreadPanes | null>(PANES, { scope: thread.id })
  await daemon.send(thread.id, 'build it')
  const drawn = panes.seen.map((value) => (value?.status?.blocks[0] as { text?: string } | undefined)?.text).filter((text) => text !== undefined)
  expect([...new Set(drawn)]).toEqual(['Building…', 'Green.'])
  // 21 opened: the oldest (status) let go of.
  await panes.until((value) => Object.keys(value ?? {}).length === 20 && !value!.status, 'the oldest to go')
  expect(Object.keys(panes.value!).sort()).toEqual(Array.from({ length: 20 }, (_, i) => `p${i}`).sort())
})
