// The threads as the window lists them given their jobs (renderer/away-threads.ts): a job's question or failure over
// the thread's own status, what's being done about it in a word, and a start handed over to the thread it became with
// nothing missing in between; and the sidebar's rows of what's on a machine of its own.
import { expect, it } from 'vitest'
import { asShown, doingOf, isCancelled, withJob } from '../src/renderer/away-threads.ts'
import { projectRows, rowWord, sidebarSteps } from '../src/renderer/sidebar/model.ts'
import { at, farm, inFarm, job } from './away-fakes.ts'

it("makes a job's question or failure its thread's status, over its own", () => {
  const thread = inFarm('12', 'Fix it', { status: { state: 'done' } })
  const asking = job({ state: 'asking', title: 'Commit 2 files before archiving?' })
  expect(withJob(thread, asking).status).toEqual({ state: 'blocked', kind: 'question', msg: 'Commit 2 files before archiving?' })
  expect(withJob(thread, job({ state: 'failed', title: 'Not archived', detail: 'No room.' })).status).toEqual({ state: 'error', msg: 'Not archived: No room.' })
  // At work, the thread is what it is; the same thread and job, the same object: nothing's drawn again.
  expect(withJob(thread, job())).toBe(thread)
  expect(withJob(thread, asking)).toBe(withJob(thread, asking))
})

it('hands a start over once what it became is listed, and not before', () => {
  const start = inFarm('start.7', 'Fix it', { movedTo: { machine: 'vm', thread: '12' } })
  const before = { local: [start], vm: [] }
  const waited = new Set([at('local', 'start.7')])
  expect(asShown(before, {}, new Set(), waited)).toEqual({ threads: before, moved: new Map(), arriving: [] })
  // Listed, there's what the window has of it to hand over first (what's typed to it); then it's gone.
  const listed = { local: [start], vm: [inFarm('12', 'Fix it')] }
  const arriving = asShown(listed, {})
  expect(arriving).toEqual({ threads: listed, moved: new Map(), arriving: [{ start: { machine: 'local', thread: 'start.7' }, to: { machine: 'vm', thread: '12' } }] })
  const after = asShown(listed, {}, new Set([at('local', 'start.7')]))
  expect(after.threads.local).toEqual([])
  expect(after.moved.get(at('local', 'start.7'))).toEqual({ machine: 'vm', thread: '12' })
  // Handed over, and archived since: it isn't back, though the start's still said. Nor in a window that never saw it start.
  for (const lists of [before, { local: [start] }]) {
    expect(asShown(lists, {}, waited, waited).threads.local).toEqual([])
    expect(asShown(lists, {}).threads.local).toEqual([])
    expect(asShown(lists, {}).moved.get(at('local', 'start.7'))).toEqual({ machine: 'vm', thread: '12' })
  }
})

it("says what's being done about a thread in a word", () => {
  const thread = inFarm('12', 'Fix it')
  const up = { state: 'connected' as const, thread: '12' }
  expect(doingOf(up, thread, job(), false)).toBe('starting')
  expect(doingOf(up, thread, job({ what: 'archive' }), false)).toBe('archiving')
  expect(doingOf(up, thread, job({ what: 'archive', state: 'asking' }), false)).toBeUndefined()
  expect(doingOf({ state: 'waking', thread: '12' }, thread, undefined, false)).toBe('waking')
  // A kept machine on its way up: the threads something's held for, not every one there.
  expect(doingOf({ state: 'waking' }, thread, undefined, false)).toBeUndefined()
  expect(doingOf({ state: 'waking' }, thread, undefined, true)).toBe('waking')
  expect(isCancelled(inFarm('start.7', 'Fix it'), undefined)).toBe(true)
  expect(isCancelled(inFarm('start.7', 'Fix it'), job())).toBe(false)
  expect(isCancelled(thread, undefined)).toBe(false)
  // What was made for it couldn't be deleted yet: given up all the same, whatever that says of it.
  const left = inFarm('start.7', 'Fix it', { status: { state: 'error', msg: "The VM isn't deleted yet" } })
  expect(isCancelled(left, job({ what: 'delete', state: 'failed' }))).toBe(true)
  expect(isCancelled(inFarm('start.7', 'Fix it', { status: { state: 'working' } }), job({ what: 'delete' }))).toBe(true)
  expect(isCancelled({ ...left, movedTo: { machine: 'vm', thread: '12' } }, job({ what: 'delete', state: 'failed' }))).toBe(false)
})

it("lists a VM's threads under the project, never as where it runs or its conversation", () => {
  const vm = { id: 'vm', label: 'Fix it', state: 'asleep', thread: '12', machine: { id: 'vm-daemon' } }
  const local = { id: 'local', label: 'Mac', machine: { id: 'mac' } }
  // Its own record of the project may even name a conversation there: it isn't one here.
  const theirs = farm('/home/me/farm', { conversations: { 'vm-daemon': '12' } })
  const { rows } = projectRows([
    { machine: local, projects: [farm()], threads: [inFarm('start.7', 'Being made')] },
    { machine: vm, projects: [theirs], threads: [inFarm('12', 'Fix it', { status: { state: 'done' } })] },
  ], undefined, 'created')
  expect(rows).toHaveLength(1)
  const [row] = rows
  expect(row!.machines.map((m) => m.id)).toEqual(['local'])
  expect([row!.running, row!.leads, row!.lead]).toEqual([[], [], undefined])
  expect(row!.others.map((o) => o.thread.id).sort()).toEqual(['12', 'start.7'])
  // Asleep it counts as ever: unread, and stepped to.
  expect(rowWord(row!)).toEqual({ tone: 'done', text: 'unread' })
  expect(sidebarSteps(rows, undefined).threads).toContainEqual({ machine: 'vm', thread: '12' })
  // Out of reach it doesn't.
  const { rows: away } = projectRows([{ machine: local, projects: [farm()], threads: [] }, { machine: { ...vm, state: 'disconnected' }, projects: [theirs], threads: [inFarm('12', 'Fix it', { status: { state: 'done' } })] }], undefined, 'created')
  expect(rowWord(away[0]!).text).toBe('Not started')
  expect(sidebarSteps(away, undefined).threads).toEqual([])
})
