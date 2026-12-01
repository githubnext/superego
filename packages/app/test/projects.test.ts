// The sidebar's order (see extensions/threads): threads grouped into projects, held still under the pointer, and nested.
import { expect, it } from 'vitest'
import type { ThreadInfo, Status } from '@superego/protocol'
import type { MachineEntry } from '../src/shared/bridge.ts'
import { freeze, groupProjects, narrowProjects, nest, pinnedFirst, threadBeside } from '../src/renderer/projects.ts'

const machine = (id: string, state: MachineEntry['state'] = 'connected'): MachineEntry => ({ id, label: id === 'local' ? 'This computer' : 'Build box', state })
const thread = (id: string, root: string, state: Status['state'], createdAt: number, activeAt: number): ThreadInfo =>
  ({ id, title: id, cwd: `${root}/x`, createdAt, activeAt, project: { root, name: root.split('/').at(-1)! }, status: { state } })
const machines = [machine('local'), machine('box', 'disconnected')]
const threads = {
  local: [thread('old-busy', '/code/superego', 'working', 1, 50), thread('new-done', '/code/site', 'done', 30, 31), thread('mid-asks', '/code/superego', 'blocked', 20, 40)],
  box: [thread('far', '/code/superego', 'idle', 10, 10)],
}
const shape = (projects: ReturnType<typeof groupProjects>) => projects.map((s) => [s.name, s.machine.id, s.threads.map((t) => t.id)])

it('groups threads into projects: a project on a machine, the machine a fact about it; newest first, or by name', () => {
  // Newest first: threads by when they were started, projects by their first; what's busy moves nothing.
  expect(shape(groupProjects(machines, threads, 'created'))).toEqual([
    ['site', 'local', ['new-done']], ['superego', 'box', ['far']], ['superego', 'local', ['mid-asks', 'old-busy']],
  ])
  expect(groupProjects(machines, threads)[2]!.status.state).toBe('blocked')
  expect(shape(groupProjects(machines, threads, 'name'))).toEqual([
    ['site', 'local', ['new-done']], ['superego', 'box', ['far']], ['superego', 'local', ['mid-asks', 'old-busy']],
  ])
})

it('keeps projects of one name together, case aside, where the first of them stands', () => {
  const list = {
    local: [thread('here', '/code/superego', 'idle', 30, 30), thread('page', '/code/site', 'idle', 20, 20), thread('fish', '/code/Tuna', 'idle', 5, 5)],
    box: [thread('there', '/srv/superego', 'idle', 10, 10), thread('net', '/srv/tuna', 'idle', 25, 25)],
  }
  const both = [machine('local'), machine('box')]
  expect(shape(groupProjects(both, list))).toEqual([
    ['superego', 'local', ['here']], ['tuna', 'box', ['net']], ['site', 'local', ['page']], ['superego', 'box', ['there']], ['Tuna', 'local', ['fish']],
  ])
  expect(shape(groupProjects(both, list, 'created', true))).toEqual([
    ['superego', 'local', ['here']], ['superego', 'box', ['there']], ['tuna', 'box', ['net']], ['Tuna', 'local', ['fish']], ['site', 'local', ['page']],
  ])
})

it('holds the order still while the pointer is over it, taking in what changed', () => {
  const before = groupProjects(machines, threads)
  const later = { ...threads, local: [...threads.local, thread('newest', '/code/new', 'working', 60, 60), thread('another', '/code/site', 'idle', 70, 70)] }
  const held = freeze(before, groupProjects(machines, later))
  expect(shape(held)).toEqual([
    ['site', 'local', ['new-done', 'another']], ['superego', 'box', ['far']], ['superego', 'local', ['mid-asks', 'old-busy']], ['new', 'local', ['newest']],
  ])
})

it('puts the threads a thread started under it, a level in; one whose parent is elsewhere on its own', () => {
  const t = (id: string, parent?: string) => ({ ...thread(id, '/code/superego', 'idle', 0, 0), ...(parent ? { parent } : {}) })
  const order = [t('child-b', 'parent'), t('parent'), t('grandchild', 'child-a'), t('child-a', 'parent'), t('orphan', 'archived'), t('other')]
  const nested = nest(order)
  expect(nested.threads.map((thread) => [thread.id, nested.depth[thread.id]])).toEqual([
    ['parent', 0], ['child-b', 1], ['child-a', 1], ['grandchild', 2], ['orphan', 0], ['other', 0],
  ])
})

it('narrows to the threads a filter lets through, the one shown kept, one under a hidden thread on its own', () => {
  const child: ThreadInfo = { ...thread('child', '/code/superego', 'idle', 2, 45), parent: 'old-busy' }
  const all = groupProjects(machines, { ...threads, local: [...threads.local, child] })
  const kept = new Set(['child', 'far'])
  const narrowed = narrowProjects(all, (_machine, t) => kept.has(t.id), { machine: 'local', thread: 'new-done' })
  expect(shape(narrowed.projects)).toEqual([['site', 'local', ['new-done']], ['superego', 'box', ['far']], ['superego', 'local', ['child']]])
  expect(narrowed.projects[2]!.depth).toEqual({ child: 0 })
  expect([narrowed.hidden, narrowed.shown]).toEqual([2, 3])
  // Next and previous go through what's shown.
  const sidebar = pinnedFirst(narrowed.projects, [])
  expect(threadBeside(sidebar, { machine: 'local', thread: 'child' }, 1)).toEqual({ machine: 'local', thread: 'new-done' })
  expect(threadBeside(sidebar, { machine: 'local', thread: 'child' }, -1)).toEqual({ machine: 'box', thread: 'far' })
})
