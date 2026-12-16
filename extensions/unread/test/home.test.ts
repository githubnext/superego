// @vitest-environment happy-dom
// Home's Needs you: the threads waiting on you (a question, a permission, sign-in) or whose run failed, the most
// pressing first; a quiet thread's failure and what's done or idle left out; nothing at all when none need you.
import { afterEach, expect, it } from 'vitest'
import type { MachineEntry } from '@superegotools/app/ui'
import { fakeMachine, mountUi, testThread, type TestWindow } from '@superegotools/sdk/testing'
import type { Status } from '@superegotools/protocol'
import unread from '../src/ui.tsx'
import { needsYou } from '../src/unread.ts'

const at = (id: string, activeAt: number, status: Status, quiet?: true) => testThread({ id, title: id, activeAt, status, ...(quiet ? { quiet } : {}) })
const threads = [
  at('done', 60, { state: 'done' }),
  at('failed', 50, { state: 'error', msg: 'Tests **failed**' }),
  at('asks', 40, { state: 'blocked', kind: 'question', msg: 'Which branch?' }),
  at('allow', 30, { state: 'blocked', kind: 'permission' }),
  at('quiet-failed', 20, { state: 'error' }, true),
  at('idle', 10, { state: 'idle' }),
]

let ui: TestWindow | undefined
afterEach(async () => { await ui?.unmount(); ui = undefined })

it('lists the threads that need you, waiting ones first, then failed ones', () => {
  const local: MachineEntry = { id: 'local', label: 'local', state: 'connected' }
  expect(needsYou([local], { local: threads }).map(({ thread }) => thread.id)).toEqual(['asks', 'allow', 'failed'])
  expect(needsYou([local], { local: [threads[0]!] })).toEqual([])
})

it('lists after them the threads where something else waits on you, seen or not, the latest first', () => {
  const local: MachineEntry = { id: 'local', label: 'local', state: 'connected' }
  const waiting = [
    ...threads,
    testThread({ id: 'decision', title: 'decision', activeAt: 5, status: { state: 'idle' }, facts: { waiting: 1 } }),
    testThread({ id: 'stalled', title: 'stalled', activeAt: 15, status: { state: 'working' }, facts: { waiting: 2 } }),
    testThread({ id: 'asks-too', title: 'asks-too', activeAt: 45, status: { state: 'blocked', kind: 'question' }, facts: { waiting: 1 } }),
    testThread({ id: 'gone', title: 'gone', activeAt: 25, status: { state: 'idle' }, facts: { waiting: 1 }, archived: true }),
  ]
  expect(needsYou([local], { local: waiting }).map(({ thread }) => thread.id)).toEqual(['asks-too', 'asks', 'allow', 'failed', 'stalled', 'decision'])
})

it('draws Needs you on Home, each row with what it waits on; nothing when none need you', async () => {
  ui = await mountUi({ extensions: [unread], machines: [fakeMachine({ threads })] })
  const drawn = await ui.render({ slot: 'home.section' })
  expect(drawn.find('.home-section__title')?.textContent).toBe('Needs you3')
  const rows = [...drawn.container.querySelectorAll('.home-row')].map((r) => [r.querySelector('.home-row__title')?.textContent, r.querySelector('.home-row__detail')?.textContent])
  expect(rows).toEqual([['asks', 'Which branch?'], ['allow', 'work'], ['failed', 'Tests failed']])
  await drawn.unmount()
  await ui.unmount()
  ui = await mountUi({ extensions: [unread], machines: [fakeMachine({ threads: [threads[0]!, threads[5]!] })] })
  expect((await ui.render({ slot: 'home.section' })).container.innerHTML).toBe('')
})
