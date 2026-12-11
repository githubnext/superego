// Threads grouped into projects (what ⌘U, ⌘. and a thread's card walk), nested, and stepping through the sidebar's steps.
import { expect, it } from 'vitest'
import type { ThreadInfo, Status } from '@superegotools/protocol'
import type { MachineEntry } from '../src/shared/bridge.ts'
import { groupProjects, nest, stepBeside } from '../src/renderer/projects.ts'

const machine = (id: string, state: MachineEntry['state'] = 'connected'): MachineEntry => ({ id, label: id === 'local' ? 'This computer' : 'Build box', state })
const thread = (id: string, root: string, state: Status['state'], createdAt: number, activeAt: number): ThreadInfo =>
  ({ id, title: id, cwd: `${root}/x`, createdAt, activeAt, project: { root, name: root.split('/').at(-1)! }, status: { state } })
const machines = [machine('local'), machine('box', 'disconnected')]
const threads = {
  local: [thread('old-busy', '/code/superego', 'working', 1, 50), thread('new-done', '/code/site', 'done', 30, 31), thread('mid-asks', '/code/superego', 'blocked', 20, 40)],
  box: [thread('far', '/code/superego', 'idle', 10, 10)],
}
const shape = (projects: ReturnType<typeof groupProjects>) => projects.map((s) => [s.name, s.machine.id, s.threads.map((t) => t.id)])

it('groups threads into projects: a project on a machine, the machine a fact about it; newest first', () => {
  // Threads by when they were started, projects by their first; what's busy moves nothing.
  expect(shape(groupProjects(machines, threads))).toEqual([
    ['site', 'local', ['new-done']], ['superego', 'box', ['far']], ['superego', 'local', ['mid-asks', 'old-busy']],
  ])
  expect(groupProjects(machines, threads)[2]!.status.state).toBe('blocked')
})

it('puts the threads a thread started under it, a level in; one whose parent is elsewhere on its own', () => {
  const t = (id: string, parent?: string) => ({ ...thread(id, '/code/superego', 'idle', 0, 0), ...(parent ? { parent } : {}) })
  const order = [t('child-b', 'parent'), t('parent'), t('grandchild', 'child-a'), t('child-a', 'parent'), t('orphan', 'archived'), t('other')]
  const nested = nest(order)
  expect(nested.threads.map((thread) => [thread.id, nested.depth[thread.id]])).toEqual([
    ['parent', 0], ['child-b', 1], ['child-a', 1], ['grandchild', 2], ['orphan', 0], ['other', 0],
  ])
})

it("steps through the sidebar's steps, around at the ends; from a thread under one, past it or up to it", () => {
  const at = (thread: string) => ({ machine: 'local', thread })
  const steps = { threads: ['a', 'b', 'c'].map(at) }
  expect(stepBeside(steps, at('a'), 1)).toEqual(at('b'))
  expect(stepBeside(steps, at('c'), 1)).toEqual(at('a'))
  expect(stepBeside(steps, at('a'), -1)).toEqual(at('c'))
  // From nothing, or one not listed: the first or the last.
  expect(stepBeside(steps, undefined, 1)).toEqual(at('a'))
  expect(stepBeside(steps, at('lane'), -1)).toEqual(at('c'))
  // Under b (a lane of its row): down past it, up to it.
  expect(stepBeside({ ...steps, at: 1 }, at('lane'), 1)).toEqual(at('c'))
  expect(stepBeside({ ...steps, at: 1 }, at('lane'), -1)).toEqual(at('b'))
  expect(stepBeside({ ...steps, at: 2 }, at('lane'), 1)).toEqual(at('a'))
  expect(stepBeside({ threads: [] }, at('a'), 1)).toBeUndefined()
})
