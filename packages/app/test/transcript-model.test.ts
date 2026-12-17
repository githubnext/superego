import { describe, expect, it } from 'vitest'
import type { EntryRecord } from '@earendil-works/pi-durable'
import { MESSAGE_ENTRY, NOTE_ENTRY } from '@superegotools/protocol'
import { appendAssistant, batched, compactionSummary, contextOf, flattenEntries, foldedLine, hasRunningCall, quietItems, sameItem, streamingTail, type BatchItem, type Item } from '../src/renderer/transcript-model.ts'

const entry = (id: number, kind: string, model?: unknown[], data?: unknown): EntryRecord =>
  ({ id, kind, model, data } as unknown as EntryRecord)

const user = (id: number, text: string, data?: unknown, timestamp = 1000) =>
  entry(id, MESSAGE_ENTRY, [{ role: 'user', content: text, timestamp }], data)

const assistant = (id: number, content: unknown[], stopReason?: string) =>
  entry(id, 'pi.message', [{ role: 'assistant', content, ...(stopReason ? { stopReason } : {}) }])

const call = (id: string, name = 'bash') => ({ type: 'toolCall' as const, id, name, arguments: {} })

describe('transcript-model', () => {
  it('flattens committed entries, grouping consecutive work and emitting turn ends', () => {
    const { items, turn, since } = flattenEntries([
      user(1, 'hello', undefined, 100),
      assistant(2, [{ type: 'thinking', thinking: 'hmm' }, call('c1', 'read')]),
      entry(3, 'pi.message', [{ role: 'toolResult', toolCallId: 'c1', content: 'ok' }]),
      assistant(4, [{ type: 'text', text: 'Done.' }]),
      user(5, 'next', undefined, 200),
    ])
    expect(items.map((i) => i.type)).toEqual(['entry', 'work', 'text', 'end', 'entry'])
    expect((items[1] as Extract<Item, { type: 'work' }>).answered).toBe(true)
    expect(turn).toEqual([])
    expect(since).toBe(200)
  })

  it('marks trailing work answered on a committed silent stop', () => {
    const { items } = flattenEntries([
      user(1, 'go'),
      assistant(2, [call('c1')]),
      assistant(3, [{ type: 'thinking', thinking: 'nothing to say' }], 'stop'),
    ])
    expect(items.map((i) => i.type)).toEqual(['entry', 'work'])
    expect((items[1] as Extract<Item, { type: 'work' }>).answered).toBe(true)
  })

  it('holds compaction/reset boundaries until the next non-boundary item', () => {
    const comp = entry(2, 'pi.compaction', [{ role: 'user', content: 'The conversation history before this point was compacted into the following summary:\n<summary>short</summary>' }])
    expect(contextOf(comp)).toEqual({ kind: 'compaction', text: 'short' })
    expect(compactionSummary('<summary>hello</summary>')).toBe('hello')
    const { items, boundaries } = flattenEntries([user(1, 'hi'), comp])
    expect(items.map((i) => i.type)).toEqual(['entry'])
    expect(boundaries.map((i) => i.key)).toEqual(['2'])
  })

  it('folds routine background turns in batched mode while keeping answers outside', () => {
    const { items } = flattenEntries([
      user(1, 'opening brief'),
      user(2, 'report from child', { by: 'thread-reports' }),
      assistant(3, [call('c1', 'read')]),
      assistant(4, [{ type: 'text', text: 'Summary for user.' }]),
    ])
    const out = batched(items, {
      opening: 1,
      custom: () => false,
      shown: () => false,
      results: new Map(),
      blocked: false,
      parts: (blocks) => [{ blocks }],
    })
    expect(out.map((i) => i.type)).toEqual(['entry', 'batch', 'text'])
    const batch = out[1] as Extract<Item, { type: 'batch' }>
    expect(batch.updates).toBe(1)
    expect(batch.steps).toBe(1)
  })

  it('unfolds routine background turns in batched mode when a tool fails', () => {
    const { items } = flattenEntries([
      user(1, 'report', { by: 'thread-reports' }),
      assistant(2, [call('c1', 'bash')]),
    ])
    const out = batched(items, {
      opening: undefined,
      custom: () => false,
      shown: () => false,
      results: new Map([['c1', { text: 'boom', isError: true }]]),
      blocked: false,
      parts: (blocks) => [{ blocks }],
    })
    expect(out.map((i) => i.type)).toEqual(['entry', 'work', 'error'])
  })

  it('folds routine notes and work in quiet mode while surfacing prominent calls and failed tasks', () => {
    const quietNote = entry(1, NOTE_ENTRY, undefined, { by: 'lead', quiet: true, text: 'queued' })
    const { items } = flattenEntries([
      quietNote,
      assistant(2, [call('c1', 'read'), call('c2', 'ask_user'), call('c3', 'edit')]),
    ])
    const out = quietItems(
      items,
      {
        opening: undefined,
        results: new Map(),
        custom: () => false,
        parts: (blocks) => [{ title: 'Working', status: 'failure', outcome: 'Could not finish', blocks }],
      },
      (name) => name === 'ask_user',
      false,
    )
    expect(out.map((i) => i.type)).toEqual(['batch', 'work', 'batch', 'error'])
    expect((out[3] as Extract<Item, { type: 'error' }>).text).toBe('Could not finish')
  })

  it('checks item equality including work part and batch children, and running call presence', () => {
    const block = call('c1')
    const a: Item = { type: 'work', key: 'w1', blocks: [block], answered: false }
    const b: Item = { type: 'work', key: 'w1', blocks: [block], answered: false }
    const c: Item = { type: 'work', key: 'w1', blocks: [block], answered: true }
    expect(sameItem(a, b)).toBe(true)
    expect(sameItem(a, c)).toBe(false)

    // Quiet mode attaches a WorkPart whose status/title/outcome can change without blocks changing.
    const running: Item = { type: 'work', key: 'w1', blocks: [block], part: { title: 'Building', status: 'running', blocks: [block] } }
    const sameRunning: Item = { type: 'work', key: 'w1', blocks: [block], part: { title: 'Building', status: 'running', blocks: [block] } }
    const interrupted: Item = { type: 'work', key: 'w1', blocks: [block], part: { title: 'Building', status: 'interrupted', blocks: [block] } }
    const withOutcome: Item = { type: 'work', key: 'w1', blocks: [block], part: { title: 'Building', status: 'running', outcome: 'Halfway', blocks: [block] } }
    expect(sameItem(running, sameRunning)).toBe(true)
    expect(sameItem(running, interrupted)).toBe(false)
    expect(sameItem(running, withOutcome)).toBe(false)
    expect(sameItem(running, a)).toBe(false)

    const batchA: Item = { type: 'batch', quiet: true, key: 'q', items: [running], updates: 0, steps: 1, title: undefined }
    const batchSame: Item = { type: 'batch', quiet: true, key: 'q', items: [sameRunning], updates: 0, steps: 1, title: undefined }
    const batchChanged: Item = { type: 'batch', quiet: true, key: 'q', items: [interrupted], updates: 0, steps: 1, title: undefined }
    expect(sameItem(batchA, batchSame)).toBe(true)
    expect(sameItem(batchA, batchChanged)).toBe(false)

    expect(sameItem(
      { type: 'working', key: 'working', blocks: [block], since: 100, waiting: 'Waiting' },
      { type: 'working', key: 'working', blocks: [block], since: 100, waiting: 'Still waiting' },
    )).toBe(false)

    const slots = new Map([['c1', { callId: 'c1', name: 'bash', status: 'running' as const }]])
    expect(hasRunningCall(a, slots)).toBe(true)
    expect(hasRunningCall({ type: 'batch', key: 'b', items: [a], updates: 1, steps: 1, title: undefined }, slots)).toBe(true)
    expect(hasRunningCall(a, new Map())).toBe(false)
  })

  it('appends streaming narration vs answers and formats folded lines', () => {
    const items: Item[] = []
    appendAssistant(items, { role: 'assistant', content: [{ type: 'text', text: 'Let me check' }, call('c1')] }, 'live', true)
    expect(items.map((i) => i.type)).toEqual(['work'])
    expect(foldedLine('---\n- [See plan](https://example.com) now\nsecond line')).toBe('See plan now')
  })

  it('merges the streaming tail as a discriminated union across quiet and standard modes', () => {
    const options = {
      opening: undefined,
      results: new Map(),
      custom: () => false,
      parts: (blocks: { type: string; id?: string; name?: string }[]) => [{ blocks }],
    }
    const prevBatch: BatchItem = { type: 'batch', quiet: true, key: 'quiet:1', items: [], updates: 1, steps: 2, title: undefined }
    const partialCall = call('c2', 'read')
    const prominentCall = call('c3', 'ask_user')

    // Quiet mode: merges leading quiet work into the trailing batch; stays active when nothing surfaces past it.
    const quietMerged = streamingTail({
      quiet: true, liveRun: true, working: true, waiting: undefined, since: 100,
      previous: prevBatch, mergedWork: undefined, boundaries: [], turn: [],
      partial: { role: 'assistant', content: [partialCall] }, partialBlocks: [partialCall],
      options, prominent: (name) => name === 'ask_user',
    })
    expect(quietMerged.kind).toBe('extend-batch')
    if (quietMerged.kind === 'extend-batch') {
      expect(quietMerged.active).toBe(true)
      expect(quietMerged.batch.steps).toBe(3)
      expect(quietMerged.visible).toEqual([])
    }

    // Quiet mode: when a prominent call surfaces past the batch, the batch is no longer active.
    const quietSurfaced = streamingTail({
      quiet: true, liveRun: true, working: true, waiting: undefined, since: 100,
      previous: prevBatch, mergedWork: undefined, boundaries: [], turn: [],
      partial: { role: 'assistant', content: [partialCall, prominentCall] }, partialBlocks: [partialCall, prominentCall],
      options, prominent: (name) => name === 'ask_user',
    })
    expect(quietSurfaced.kind).toBe('extend-batch')
    if (quietSurfaced.kind === 'extend-batch') {
      expect(quietSurfaced.active).toBe(false)
      expect(quietSurfaced.visible.map((i) => i.type)).toEqual(['work'])
    }

    // Standard mode with trailing batch: hands leading work as `partial` and keeps remaining items visible.
    const standardBatch = streamingTail({
      quiet: false, liveRun: true, working: true, waiting: undefined, since: 100,
      previous: { ...prevBatch, quiet: false }, mergedWork: undefined, boundaries: [], turn: [],
      partial: { role: 'assistant', content: [partialCall] }, partialBlocks: [partialCall],
      options, prominent: () => false,
    })
    expect(standardBatch.kind).toBe('stream-batch')
    if (standardBatch.kind === 'stream-batch') {
      expect(standardBatch.partial?.type).toBe('work')
      expect(standardBatch.visible).toEqual([])
    }

    // Standard mode without trailing batch: appends streaming items and a Working row.
    const standardAppend = streamingTail({
      quiet: false, liveRun: true, working: true, waiting: 'Running', since: 100,
      previous: undefined, mergedWork: undefined, boundaries: [], turn: [],
      partial: { role: 'assistant', content: [partialCall] }, partialBlocks: [partialCall],
      options, prominent: () => false,
    })
    expect(standardAppend.kind).toBe('append')
    expect(standardAppend.visible.map((i) => i.type)).toEqual(['work', 'working'])
  })
})
