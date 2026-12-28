// `superego.parked`: the tool calls parked on an extension's own signal, as their tasks say they still wait.
import { join } from 'node:path'
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context'
import { createSession, ToolTask } from '@earendil-works/pi-durable'
import { SqliteStorage } from '@earendil-works/pi-durable/storage/sqlite'
import { openNodeSqliteDatabase } from '@earendil-works/pi-durable/storage/sqlite/node'
import { afterEach, expect, it } from 'vitest'
import { canPark, defineDaemonExtension, defineExtension, defineSignal, defineTool, obj, str, type ParkedCalls } from '@superegotools/sdk'
import { callTool, say, testDaemon, type TestDaemon } from '@superegotools/sdk/testing'

let daemon: TestDaemon | undefined
afterEach(async () => { await daemon?.close(); daemon = undefined })

const Came = defineSignal({ name: 'waits.came', version: 1, schema: obj({ what: str() }) })

/** An extension whose tool waits for `post` (or `mail`), and what it saw: the calls listed as it was set up, each change heard. */
function waits() {
  const seen: { calls?: ParkedCalls<string, { what: string }>; atSetup: string[][]; heard: string[]; canPark?: boolean } = { atSetup: [], heard: [] }
  const extension = defineDaemonExtension({
    name: 'waits',
    setup(superego) {
      seen.calls = superego.parked<string, { what: string }>(Came, (checkpoint) => { seen.heard.push(checkpoint) })
      seen.atSetup.push(seen.calls.list().map((c) => `${c.checkpoint}:${c.key}`))
      superego.agent(defineExtension({ name: 'waits', tools: [defineTool({
        name: 'wait', description: 'Wait', parameters: obj({}), replay: 'safe',
        async execute(_args, api, context) {
          seen.canPark = await canPark(api, context)
          const came = await api.readSignal(Came, 'post', context)
          return came?.kind === 'value' ? { output: [{ type: 'text', text: came.value.what }] } : { kind: 'sleep', signals: [Came.key('post'), Came.key('mail')], checkpoint: api.callId }
        },
      })] }))
    },
  })
  return { seen, extension }
}

/** Deliver to the parked call while no daemon runs, as one stopped right after leaves it. */
const deliver = (at: TestDaemon, key: string) => async () => {
  const session = createSession(await SqliteStorage.open(await openNodeSqliteDatabase(join(at.dataDir, `${at.app.id}.sqlite`))))
  await session.commit(async (tx) => {
    const [task] = (await tx.scanTasks({ kind: ToolTask.definition.name, status: 'sleeping' }, 1)).items
    expect(await tx.signal(task!.id, Came, key, { what: key })).toBe('delivered')
  }, BACKGROUND_CONTEXT)
  await session.close(BACKGROUND_CONTEXT)
}

it('lists a call until a signal it waits for comes, whatever else is written to it; only one listed can be woken', async () => {
  const { seen, extension } = waits()
  daemon = await testDaemon({ extensions: [extension], model: [callTool('wait', {}, 'w')] })
  const thread = await daemon.thread()
  await daemon.call('thread.send', { thread: thread.id, text: 'wait' })
  await daemon.until(() => seen.heard.length > 0, 'the call to park')
  expect(seen.canPark).toBe(true)
  const [call] = seen.calls!.list()
  expect(await seen.calls!.signal({ ...call!, key: 'other' }, { what: 'x' })).toBe('closed')
  expect(await seen.calls!.signal(call!, { nonsense: true } as never)).toBe('invalid')
  // Something it doesn't wait for: it waits on.
  await daemon.restart({ whileStopped: deliver(daemon, 'other') })
  expect(seen.atSetup[1]).toEqual(['w:post', 'w:mail'])
  // What it waits for: not listed, before it has woken even.
  await daemon.restart({ model: [say('Here.')], whileStopped: deliver(daemon, 'post') })
  expect(seen.atSetup[2]).toEqual([])
  await daemon.waitFor(thread, (info) => info.status.state === 'done', 'the run to end')
  expect((await daemon.toolCalls(thread))[0]!.result).toEqual({ isError: false, text: 'post' })
  expect(await seen.calls!.signal(call!, { what: 'late' })).toBe('closed')
})

it('refuses an extension another’s signal', async () => {
  const rogue = defineDaemonExtension({ name: 'rogue', setup(superego) { superego.parked(Came, () => {}) } })
  await expect(testDaemon({ extensions: [rogue] })).rejects.toThrow('Extension rogue must name things "rogue.<name>", not "waits.came"')
})

it('tells a call that can’t park: one in another kind of agent’s turn', async () => {
  expect(await canPark({ taskId: 1 as never, getTask: async () => ({ kind: 'claude-agent.turn' }) as never }, BACKGROUND_CONTEXT)).toBe(false)
})
