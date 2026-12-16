// The board in brief (board.tsx's `BoardStrip`, drawn in a project page's `project.section`): its lane counts.
import { expect, it } from 'vitest'
import type { ThreadInfo } from 'superego'
import { stripCounts } from '../board.tsx'
import { EMPTY_BOARD } from '../shared.ts'

it('counts each lane once, surfacing failures and stalls ahead of its thread status', () => {
  const lanes = ['working', 'working', 'blocked', 'error', 'working', 'idle'].map((state, i) => ({ id: String(i), status: { state } } as ThreadInfo))
  expect(stripCounts(new Map(lanes.map((t) => [t.id, t])), {
    ...EMPTY_BOARD, failed: { 0: { title: 'Build', since: 1 } }, stalled: { 0: { since: 1 }, 1: { since: 2 } },
    queued: [{ id: 'next', title: 'Next', at: 1 }],
  })).toEqual({ failed: 2, stalled: 1, asking: 1, working: 1, idle: 1, queued: 1 })
})

it('keeps failures, stalls and work separate for the same thread id across machines', () => {
  const lane = { id: '7', status: { state: 'working' } } as ThreadInfo
  const lanes = new Map([['7', lane], ['box/7', lane], ['other/7', lane]])
  expect(stripCounts(lanes, {
    ...EMPTY_BOARD, failed: { 'box/7': { title: 'Build', since: 1 } }, stalled: { '7': { since: 2 } },
  })).toEqual({ failed: 1, stalled: 1, asking: 0, working: 1, idle: 0, queued: 0 })
})
