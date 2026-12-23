// The Processes pane as its agent knows it: its kind says what pane_read gives and what select and follow take; one
// pane shows them all (its `id` selects, it doesn't name the pane: `key: []`), so opening it for another process keeps
// the pane open: the user's open selects that one, the agent's moves nothing (its select does, gated and noted).
import { expect, it } from 'vitest'
import type { Pane, ThreadInfo } from '@superegotools/protocol'
import { callTool, say, testDaemon } from '@superegotools/sdk/testing'
import processes from '../src/daemon.ts'
import { PANE } from '../src/shared.ts'

it('keeps one Processes pane, the selection the user\'s, and tells the agent what it can do there', async () => {
  const daemon = await testDaemon({ extensions: [processes], model: [callTool('pane_open', { kind: PANE, params: { id: 'p_two' } }), say('There.')] })
  try {
    const thread = await daemon.thread()
    const first = await daemon.call<Pane>('pane.open', { thread: thread.id, kind: PANE, params: { id: 'p_one' } })
    await daemon.send(thread, 'show me the other one')
    const [opened] = await daemon.toolCalls(thread)
    expect(opened?.result?.text).toContain(`pane ${first.id} shows that already: kept it as it was, not opened again (nor brought forward). Nothing moved there: "id" not taken in. To show a place in it, pane_act "select" or "follow".`)
    const panes = async () => (await daemon.call<ThreadInfo[]>('thread.list', {})).find((t) => t.id === thread.id)!.panes!.map((p) => [p.id, p.params])
    expect(await panes()).toEqual([[first.id, { id: 'p_one' }]])
    // The user's open (a link to a process) selects it.
    await daemon.call<Pane>('pane.open', { thread: thread.id, kind: PANE, params: { id: 'p_two' } })
    expect(await panes()).toEqual([[first.id, { id: 'p_two' }]])
    expect(await daemon.transcript(thread)).toContain('pane_read: the processes it lists (id, name, state), the one selected, and whether its output follows the end (process_logs reads the output). pane_act select { id }: show a process, selected and marked, its output below; follow { id? }: scroll a process\'s output (the selected one\'s, unless id) to its end and follow it')
  } finally {
    await daemon.close()
  }
})
