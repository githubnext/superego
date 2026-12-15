// tasks against a real daemon: the agent's task_start and task_finish, a run's done status from the last outcome, and
// Settings → Extensions & MCP switching it off.
import { expect, it } from 'vitest'
import type { SettingsSnapshot } from '@superegotools/protocol'
import { callTool, callTools, say, silent, testDaemon, type TestDaemon } from '@superegotools/sdk/testing'
import tasks, { lastOutcome } from '../src/daemon.ts'

type Result = { role?: string; toolCallId?: string; isError?: boolean; content?: { text?: string }[] }
/** A thread's tool results, in order. */
const results = async (daemon: TestDaemon, id: string) => (JSON.parse(await daemon.transcript(id)) as { model?: Result[] }[])
  .map((entry) => entry.model?.[0]).filter((message): message is Result => message?.role === 'toolResult')

it('gives the agent the tools, and task_start a task_id that is its own call', async () => {
  const daemon = await testDaemon({ extensions: [tasks], model: [
    callTool('task_start', { title: 'Looking around' }, 'call-1'),
    callTool('task_finish', { task_id: 'call-1', status: 'success', outcome: 'Saw it all' }),
    say('Done.'),
  ] })
  expect(daemon.extensions.map((e) => e.name)).toContain('tasks')
  const thread = await daemon.thread('look around')
  const prompt = await daemon.transcript(thread.id)
  expect(prompt).toContain('On a routine automatic wake with only progress to report, end silently.')
  expect(prompt).toContain('Never call a tool just to signal silence.')
  expect(prompt).toContain('Ending normally, even silently, marks the last task done')
  expect(prompt).toContain('When you reply, lead with the outcome.')
  expect(prompt).toContain('failures, important caveats and any decision or action needed')
  // Its done status says what the run did: the last task's outcome.
  expect(thread.status).toEqual({ state: 'done', msg: 'Saw it all' })
  const [started, finished] = await results(daemon, thread.id)
  expect([started!.isError, finished!.isError]).toEqual([false, false])
  expect(JSON.parse(started!.content![0]!.text!)).toEqual({ task_id: 'call-1', title: 'Looking around' })
  await daemon.close()
})

it('records an empty assistant stop after silent work, but not when stopped mid-task', async () => {
  const work = (command: string) => callTools(
    { name: 'task_start', args: { title: 'Checking the build' } },
    { name: 'bash', args: { command } },
  )
  const daemon = await testDaemon({ extensions: [tasks], model: [work('echo ok'), silent(), work('node -e "setTimeout(() => {}, 30000)"')] })
  const assistants = async (id: string) => (JSON.parse(await daemon.transcript(id)) as { model?: Result[] }[])
    .flatMap((entry) => entry.model ?? []).filter((message) => message.role === 'assistant')
  try {
    const done = await daemon.thread('check')
    expect(await assistants(done.id)).toMatchObject([{ stopReason: 'toolUse' }, { stopReason: 'stop', content: [] }])
    expect((await results(daemon, done.id)).map((r) => r.isError)).toEqual([false, false])

    const cut = await daemon.thread()
    await daemon.call('thread.send', { thread: cut.id, text: 'check again' })
    await daemon.until(async () => (await daemon.toolCalls(cut)).length === 2, 'work started')
    await daemon.call('thread.stop', { thread: cut.id })
    await daemon.idle(cut.id)
    expect(await assistants(cut.id)).toMatchObject([{ stopReason: 'toolUse' }])
  } finally {
    await daemon.close()
  }
})

it('reports without turns of its own: started beside work, finished beside the next start, the last ended by the answer', async () => {
  const daemon = await testDaemon({ extensions: [tasks], model: [
    callTools({ name: 'task_start', args: { title: 'Looking around' }, id: 'start' }, { name: 'task_start', args: { title: '' }, id: 'bad' }),
    callTools({ name: 'task_finish', args: { status: 'success', outcome: 'Saw it all' }, id: 'finish' }, { name: 'task_start', args: { title: 'Fixing it' }, id: 'next' }),
    say('Fixed it. One caveat.'),
  ] })
  const thread = await daemon.thread('look around and fix it')
  // Without a task_id, task_finish is fine (it finishes the open task); a bad call beside it fails alone.
  const failed = Object.fromEntries((await results(daemon, thread.id)).map((r) => [r.toolCallId, r.isError]))
  expect(failed).toEqual({ start: false, bad: true, finish: false, next: false })
  // The last task has no outcome of its own: the answer's first sentence says what the run did.
  expect(thread.status).toEqual({ state: 'done', msg: 'Fixed it.' })
  await daemon.close()
})

it("recaps a run by its last task's outcome, unless the answer ended that task", () => {
  const call = (name: string, args: Record<string, string>, failed = false) => ({ name, arguments: args, failed })
  const finish = call('task_finish', { status: 'success', outcome: 'Fixed' })
  expect(lastOutcome([call('task_start', { title: 'A' }), finish])).toBe('Fixed')
  expect(lastOutcome([call('task_start', { title: 'A' }), finish, call('task_start', { title: 'B' }), call('bash', {})])).toBeUndefined()
  expect(lastOutcome([call('task_start', { title: 'A' }), finish, call('task_start', { title: 'B' }, true)])).toBe('Fixed')
})

it('is listed in Settings → Extensions & MCP, and switched off there the agent goes without it', async () => {
  const daemon = await testDaemon({ extensions: [tasks], model: [callTool('task_start', { title: 'Looking around' }), say('Done.')] })
  const { value: settings } = await daemon.call<{ value: SettingsSnapshot }>('settings.watch')
  const section = settings.sections.find((s) => s.id === 'extensions')!
  expect(section.settings.map((s) => s.key)).toEqual(['extensions.preset', 'extensions.coding-tools', 'extensions.panes', 'extensions.agents-md', 'extensions.tasks'])
  expect(section.settings.at(-1)).toMatchObject({ title: 'Task reporting', default: true })
  // No profile of the user's: only the app's own.
  expect((settings.sections.find((s) => s.id === 'profiles')?.data as { scope: string }[]).filter((p) => p.scope !== 'app')).toEqual([])

  await daemon.call('settings.set', { key: 'extensions.tasks', value: false })
  const thread = await daemon.thread('look around')
  // Without tasks, the answer's first sentence says what the run did.
  expect(thread.status).toEqual({ state: 'done', msg: 'Done.' })
  expect((await results(daemon, thread.id))[0]?.isError).toBe(true)
  await daemon.close()
})
