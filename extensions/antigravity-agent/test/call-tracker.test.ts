import { describe, expect, it, vi } from 'vitest'
import type { JsonValue } from '@earendil-works/chord/json'
import { McpCallTracker } from '../src/call-tracker.ts'
import type { ToolRun } from '../src/tools.ts'

const runOf = (text: string, details?: JsonValue, isError = false): ToolRun => ({
  content: [{ type: 'text', text }],
  ...(details ? { details } : {}),
  isError,
})

describe('McpCallTracker', () => {
  it('pairs when ACP tool_call arrives before MCP tools/call', () => {
    const detailsEvents: [string, unknown][] = []
    const tracker = new McpCallTracker((id, details) => detailsEvents.push([id, details]))

    const seen = tracker.seeAcp({
      toolCallId: 'acp_1',
      name: 'mcp_superego_task_start',
      args: { title: 'Work' },
      status: 'in_progress',
    })
    expect(seen.isNew).toBe(true)
    expect(seen.call.call).toEqual({ name: 'task_start', arguments: { title: 'Work' } })

    const handle = tracker.startMcp('task_start', { title: 'Work' }, 'mcp_req_1')
    expect(handle.effectiveCallId()).toBe('acp_1')

    handle.reportDetails({ progress: 1 })
    expect(detailsEvents).toEqual([['acp_1', { progress: 1 }]])
    expect(tracker.detailsOf('acp_1')).toEqual({ progress: 1 })

    const run = runOf('started', { taskId: 't1' })
    handle.finish(run)

    const ended = tracker.endAcp('acp_1')
    expect(ended?.run).toBe(run)
    expect(ended?.details).toEqual({ taskId: 't1' })
    expect(tracker.endAcp('acp_1')).toBeUndefined()
    expect(tracker.takeUnpairedCompleted()).toEqual([])
  })

  it('pairs when MCP starts before ACP tool_call arrives while MCP is still running', () => {
    const detailsEvents: [string, unknown][] = []
    const tracker = new McpCallTracker((id, details) => detailsEvents.push([id, details]))

    const handle = tracker.startMcp('ask_user', { question: 'Ready?' }, 'mcp_req_2')
    expect(handle.effectiveCallId()).toBe('mcp_req_2')
    handle.reportDetails({ step: 'waiting' })
    expect(detailsEvents).toEqual([])

    const seen = tracker.seeAcp({
      toolCallId: 'acp_2',
      name: 'mcp_superego_ask_user',
      args: { question: 'Ready?' },
      status: 'in_progress',
    })
    expect(seen.isNew).toBe(true)
    expect(handle.effectiveCallId()).toBe('acp_2')
    expect(tracker.detailsOf('acp_2')).toEqual({ step: 'waiting' })

    handle.reportDetails({ answer: 'Yes' })
    expect(detailsEvents).toEqual([['acp_2', { answer: 'Yes' }]])

    const run = runOf('Yes', { answer: 'Yes' })
    handle.finish(run)

    const ended = tracker.endAcp('acp_2')
    expect(ended?.run).toBe(run)
    expect(ended?.details).toEqual({ answer: 'Yes' })
    expect(tracker.takeUnpairedCompleted()).toEqual([])
  })

  it('pairs without duplicating when MCP starts AND finishes before ACP tool_call arrives', () => {
    const tracker = new McpCallTracker()

    const handle = tracker.startMcp('task_start', { title: 'Fast tool' }, 'mcp_req_3')
    const run = runOf('started', { taskId: 't3' })
    handle.finish(run)

    // ACP tool_call arrives after MCP already finished.
    const seen = tracker.seeAcp({
      toolCallId: 'acp_3',
      name: 'mcp_superego_task_start',
      args: { title: 'Fast tool' },
      status: 'in_progress',
    })
    expect(seen.isNew).toBe(true)
    expect(tracker.detailsOf('acp_3')).toEqual({ taskId: 't3' })

    const ended = tracker.endAcp('acp_3')
    expect(ended?.run).toBe(run)
    expect(ended?.details).toEqual({ taskId: 't3' })
    // Must not also emit a synthetic row at turn end.
    expect(tracker.takeUnpairedCompleted()).toEqual([])
  })

  it('drains completed MCP runs that ACP never emitted a tool_call for', () => {
    const tracker = new McpCallTracker()

    const handle = tracker.startMcp('pane_open', { kind: 'diff' }, 'mcp_only_1')
    const run = runOf('opened')
    handle.finish(run)

    const drained = tracker.takeUnpairedCompleted()
    expect(drained).toEqual([{ callId: 'mcp_only_1', name: 'pane_open', args: { kind: 'diff' }, run }])
    expect(tracker.takeUnpairedCompleted()).toEqual([])
  })

  it('drains only completed unpaired MCP runs while leaving still-running unpaired runs claimable', () => {
    const tracker = new McpCallTracker()

    const doneHandle = tracker.startMcp('pane_open', { kind: 'diff' }, 'mcp_done')
    const runningHandle = tracker.startMcp('ask_user', { question: 'Hold?' }, 'mcp_running')
    const doneRun = runOf('opened')
    doneHandle.finish(doneRun)

    // Mid-turn drain emits the completed MCP-only call without disturbing the still-running one.
    expect(tracker.takeUnpairedCompleted()).toEqual([{ callId: 'mcp_done', name: 'pane_open', args: { kind: 'diff' }, run: doneRun }])

    // Later ACP tool_call still claims the running MCP call.
    tracker.seeAcp({ toolCallId: 'acp_ask', name: 'mcp_superego_ask_user', args: { question: 'Hold?' } })
    expect(runningHandle.effectiveCallId()).toBe('acp_ask')
    const askRun = runOf('Yes')
    runningHandle.finish(askRun)
    expect(tracker.endAcp('acp_ask')?.run).toBe(askRun)
    expect(tracker.takeUnpairedCompleted()).toEqual([])
  })

  it('pairs concurrent calls to the same tool by matching arguments in either arrival order', () => {
    const tracker = new McpCallTracker()

    // MCP finishes both before ACP emits either.
    const hA = tracker.startMcp('pane_open', { kind: 'editor', params: { path: 'a.txt' } }, 'm_a')
    const hB = tracker.startMcp('pane_open', { kind: 'editor', params: { path: 'b.txt' } }, 'm_b')
    const runA = runOf('opened a')
    const runB = runOf('opened b')
    hB.finish(runB)
    hA.finish(runA)

    // ACP reports B first, then A.
    tracker.seeAcp({ toolCallId: 'acp_b', name: 'mcp_superego_pane_open', args: { params: { path: 'b.txt' }, kind: 'editor' } })
    tracker.seeAcp({ toolCallId: 'acp_a', name: 'mcp_superego_pane_open', args: { kind: 'editor', params: { path: 'a.txt' } } })

    expect(tracker.endAcp('acp_b')?.run).toBe(runB)
    expect(tracker.endAcp('acp_a')?.run).toBe(runA)
    expect(tracker.takeUnpairedCompleted()).toEqual([])
  })

  it('pairs on a late tool_call_update when call_mcp_tool input arrives after initial tool_call', () => {
    const onDetails = vi.fn()
    const tracker = new McpCallTracker(onDetails)

    // Initial ACP call has empty call_mcp_tool input; MCP arrives with the real tool name.
    tracker.seeAcp({ toolCallId: 'wrap_1', name: 'call_mcp_tool', status: 'in_progress' })
    const handle = tracker.startMcp('process_start', { name: 'dev' }, 'mcp_w1')
    handle.reportDetails({ pid: 123 })
    expect(onDetails).not.toHaveBeenCalled()

    // Late update reveals the wrapped Superego tool name & arguments.
    const updated = tracker.seeAcp({
      toolCallId: 'wrap_1',
      rawInput: { serverName: 'superego', toolName: 'process_start', arguments: { name: 'dev' } },
      status: 'in_progress',
    })
    expect(updated.isNew).toBe(false)
    expect(updated.call.call).toEqual({ name: 'process_start', arguments: { name: 'dev' } })
    expect(onDetails).toHaveBeenCalledWith('wrap_1', { pid: 123 })

    const run = runOf('started')
    handle.finish(run)
    expect(tracker.endAcp('wrap_1')?.run).toBe(run)
    expect(tracker.takeUnpairedCompleted()).toEqual([])
  })

  it('drops discarded unpaired MCP runs and lists open ACP calls', () => {
    const tracker = new McpCallTracker()

    const handle = tracker.startMcp('ask_user', { question: 'Cancelled' }, 'mcp_c1')
    handle.discard()
    expect(tracker.takeUnpairedCompleted()).toEqual([])

    tracker.seeAcp({ toolCallId: 'open_1', name: 'bash', args: { command: 'ls' } })
    tracker.seeAcp({ toolCallId: 'open_2', name: 'read', args: { path: 'a.txt' } })
    tracker.endAcp('open_1')
    expect(tracker.openAcpIds()).toEqual(['open_2'])
  })
})
