import { expect, it } from 'vitest'
import type { MachineEntry } from '@superegotools/app/ui'
import type { Status, ThreadInfo } from '@superegotools/protocol'
import { nextUnread, unreadList } from '../src/unread.ts'
import { projectsOf } from './projects.ts'

const machine = (id: string): MachineEntry => ({ id, label: id, state: 'connected' })
const thread = (id: string, root: string, createdAt: number, state: Status['state']): ThreadInfo =>
  ({ id, title: id, cwd: root, createdAt, activeAt: createdAt, project: { root, name: root }, status: { state } })

// Newest first: box's project first (far), then local's /a (a1, a2), then /b (b1, b2).
const projects = projectsOf([machine('box'), machine('local')], {
  local: [thread('a1', '/a', 50, 'done'), thread('a2', '/a', 40, 'idle'), thread('b1', '/b', 30, 'error'), thread('b2', '/b', 20, 'blocked')],
  box: [thread('far', '/a', 60, 'done')],
})
const at = (machine: string, thread: string) => ({ machine, thread })

it('goes to the next unread thread in the sidebar\'s order, around to the start, never the one shown', () => {
  expect(projects.flatMap((s) => s.threads.map((t) => t.id))).toEqual(['far', 'a1', 'a2', 'b1', 'b2'])
  expect(nextUnread(projects, at('local', 'a1'), 'all')).toEqual(at('local', 'b1'))
  expect(nextUnread(projects, at('local', 'b2'), 'all')).toEqual(at('box', 'far'))
  expect(nextUnread(projects, undefined, 'all')).toEqual(at('box', 'far'))
})

it('stays in the project shown when asked to, and finds nothing when only the thread shown is unread', () => {
  expect(nextUnread(projects, at('local', 'b2'), 'project')).toEqual(at('local', 'b1'))
  expect(nextUnread(projects, at('local', 'a2'), 'project')).toEqual(at('local', 'a1'))
  expect(nextUnread(projects, at('local', 'a1'), 'project')).toBeUndefined()
})

it('goes on to the threads where something else waits on you, seen or not, after the unread', () => {
  const waiting = projectsOf([machine('local')], {
    local: [thread('u', '/a', 50, 'done'), { ...thread('w', '/a', 40, 'idle'), facts: { waiting: 1 } }, thread('i', '/a', 30, 'idle')],
  })
  expect(unreadList(waiting).map(({ thread }) => thread.id)).toEqual(['u', 'w'])
  expect(nextUnread(waiting, at('local', 'u'), 'all')).toEqual(at('local', 'w'))
  expect(nextUnread(waiting, at('local', 'w'), 'all')).toEqual(at('local', 'u'))
  // The one shown left out, as an unread one is.
  expect(unreadList(waiting, at('local', 'w')).map(({ thread }) => thread.id)).toEqual(['u'])
})
