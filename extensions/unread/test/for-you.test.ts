// @vitest-environment happy-dom
// "3 for you" on a project's row: what its threads ask of you, nothing else; pressed, the project as its row opens it,
// the board in front. In a whole window over a fake machine.
import { afterEach, expect, it } from 'vitest'
import { defineUiExtension } from '@superegotools/app/ui'
import { fakeMachine, mountUi, testThread, type TestWindow } from '@superegotools/sdk/testing'
import { FEATURES } from '@superegotools/protocol'
import unread from '../src/ui.tsx'

let ui: TestWindow | undefined
afterEach(async () => { await ui?.unmount(); ui = undefined })

const project = { id: 'shop', name: 'Shop', settings: {}, conversations: { 'local-daemon': '1' }, conversationProfile: 'lead', createdAt: 1, updatedAt: 1, paths: ['/w'] }
const where = { root: '/w', name: 'Shop', id: 'shop' }
/** The lead's thread, its board open behind another pane, `waiting` on its board, and `asking` itself. */
const lead = (waiting: number, asking = false) => testThread({
  id: '1', title: 'Shop', project: where, profile: { name: 'lead', scope: 'user', dir: '/profiles/lead' }, panes: [{ id: 'b1', kind: 'board' }, { id: 'e1', kind: 'editor' }],
  ...(waiting ? { facts: { waiting } } : {}), ...(asking ? { status: { state: 'blocked', msg: 'Which?' } } : {}),
} as never)
const board = defineUiExtension({ name: 'board', version: '0.0.0', api: '^5.75', setup(superego) { superego.pane('board', { title: 'Board', component: () => null, conversation: true }) } })

it('counts what the project’s threads ask of you, on its row, and goes to it: its conversation, the board in front', async () => {
  // A lane of it asking too, and one archived that asked: two of its own, two on the board, one in the lane.
  const lane = testThread({ id: '2', title: 'Lane', project: where, parent: '1', status: { state: 'blocked', msg: 'Migrate?' } } as never)
  const gone = testThread({ id: '3', title: 'Gone', project: where, archived: true, status: { state: 'blocked' } } as never)
  const machine = fakeMachine({
    threads: [lead(2, true), lane, gone], features: [...FEATURES], values: { projects: [project] as never },
    methods: { 'pane.focus': () => null, 'pane.open': () => null, 'thread.watch': () => new Promise(() => {}), 'profile.ui': () => ({ hash: 'none', entries: [] }) },
  })
  ui = await mountUi({ window: true, machines: [machine], extensions: [unread, board], select: { thread: '2' } })
  const count = () => document.querySelector<HTMLButtonElement>('.unread-for-you')
  await ui.until(() => count()?.textContent === '4 for you', 'the count')
  expect(count()!.title).toBe('4 waiting on you')
  count()!.click()
  const ran = (id: string) => machine.calls.filter((c) => c.method === 'action.run' && (c.params as { id: string }).id === id).map((c) => (c.params as { params: Record<string, unknown> }).params)
  await ui.until(() => ran('pane.focus').length === 1, 'the board in front')
  expect(ran('pane.focus')).toMatchObject([{ thread: '1', pane: 'b1' }])
  expect(ran('pane.open')).toEqual([])
  await ui.until(() => document.querySelector('.app__titlebar .thread__title')?.textContent === 'Shop', 'its conversation')
  // Nothing asked: no count.
  machine.setThreads([lead(0)])
  await ui.until(() => !count(), 'gone')
})

it('goes to the thread that asks where nothing asked is on the board', async () => {
  const other = testThread({ id: '5', title: 'Docs', project: where, status: { state: 'blocked', msg: 'Which?' } } as never)
  const machine = fakeMachine({
    threads: [lead(0), other], features: [...FEATURES], values: { projects: [project] as never },
    methods: { 'pane.focus': () => null, 'pane.open': () => null, 'thread.watch': () => new Promise(() => {}), 'profile.ui': () => ({ hash: 'none', entries: [] }) },
  })
  ui = await mountUi({ window: true, machines: [machine], extensions: [unread, board], select: { thread: '1' } })
  const count = () => document.querySelector<HTMLButtonElement>('.unread-for-you')
  await ui.until(() => count()?.textContent === '1 for you', 'the count')
  count()!.click()
  await ui.until(() => document.querySelector('.app__titlebar .thread__title')?.textContent === 'Docs', 'the thread that asks')
  expect(machine.calls.some((c) => c.method === 'action.run' && (c.params as { id: string }).id === 'pane.focus')).toBe(false)
})
