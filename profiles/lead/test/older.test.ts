// @vitest-environment happy-dom
// The board of a Lead on a machine whose Superego is older: its questions, published as `decisions`, answered as that
// one takes them.
import { afterEach, expect, it } from 'vitest'
import { fakeMachine, mountUi, testThread, type TestWindow } from 'superego/testing'
import { leadBoard } from '../board.tsx'
import { BOARD, EMPTY_BOARD, PANE } from '../shared.ts'

let w: TestWindow | undefined
afterEach(async () => { await w?.unmount(); w = undefined })

it('answers an older Lead’s question by its own action, on the board and in its thread, and says how one was settled', async () => {
  const profile = { scope: 'app', name: 'lead', dir: '/lead' } as const
  const thread = testThread({ id: '1', title: 'Lead', profile } as never)
  const old = (id: string, answer?: object) => ({ id, question: `Which ${id}?`, options: [{ label: 'This' }, { label: 'That' }], about: [], at: Date.now() - 1_000, ...(answer ? { answer } : {}) })
  // Its board as it published it: its questions under `decisions`.
  const { asks: _, ...before } = EMPTY_BOARD
  const board = { ...before, decisions: [old('aa11'), old('bb22'), old('cc33', { text: 'Moot', at: Date.now(), by: 'lead' })] }
  const calls: unknown[] = []
  const machine = fakeMachine({ threads: [thread], extensions: [{ name: 'lead', version: '1.0.0' }], values: { [BOARD]: { 1: board } as never }, methods: { 'lead.lanes': () => [], 'lead.decide': (p) => { calls.push(p); return null } } })
  w = await mountUi({ window: true, machines: [machine], profile: { ref: profile as never, extensions: [leadBoard({ later: (send) => { send(); return () => {} } })] }, select: { thread: '1' } })
  const pane = await w.render({ pane: { kind: PANE }, thread: '1' })
  await w.until(() => pane.text().includes('Which aa11?'), 'the board')
  ;[...pane.container.querySelectorAll<HTMLElement>('.lead-board__options button')].find((b) => b.textContent?.includes('That'))!.click()
  await w.until(() => calls.length === 1, 'answered on the board')
  expect(calls[0]).toEqual({ id: '1', decision: 'aa11', text: 'That', on: 'board' })
  ;[...document.querySelectorAll<HTMLElement>('[data-ask*="bb22"] .ask-option')].find((b) => b.textContent?.includes('This'))!.click()
  await w.until(() => calls.length === 2, 'answered in the thread')
  expect(calls[1]).toEqual({ id: '1', decision: 'bb22', text: 'This', on: 'thread' })
  await pane.click('[data-key="section:answered"]')
  await w.until(() => pane.text().includes('→ Moot (closed in'), 'how one was settled')
}, 20_000)

it('answers a Lead’s from when its questions were the project’s records by Decisions’ own action, and dismisses by its param', async () => {
  const profile = { scope: 'app', name: 'lead', dir: '/lead' } as const
  const thread = testThread({ id: '1', title: 'Lead', profile } as never)
  // Its board as it published it then: its questions numbered records, under `decisions`.
  const record = (id: string, number: number, answer?: object) => ({
    id, number, state: answer ? 'decided' : 'asked', weight: 'notable', choice: `Which ${id}?`, question: `Which ${id}?`, options: [{ label: 'This' }, { label: 'That' }],
    about: [], by: answer ? 'user' : 'agent', at: Date.now() - 1_000, rev: number, words: 1, call: `c-${id}`, via: 'lead', ...(answer ? { answer } : {}),
  })
  const { asks: _, ...before } = EMPTY_BOARD
  const board = { ...before, decisions: [record('aa11', 1), record('bb22', 2, { text: 'This', at: Date.now(), by: 'user', on: 'board' })] }
  const calls: { method: string; params: unknown }[] = []
  const took = (method: string) => (params: unknown) => { calls.push({ method, params }); return null }
  const machine = fakeMachine({
    threads: [thread], extensions: [{ name: 'lead', version: '1.0.0' }, { name: 'decisions', version: '1.0.0' }], values: { [BOARD]: { 1: board } as never },
    methods: { 'lead.lanes': () => [], 'decisions.answer': took('decisions.answer'), 'lead.dismiss': took('lead.dismiss') },
  })
  w = await mountUi({ window: true, machines: [machine], profile: { ref: profile as never, extensions: [leadBoard({ later: (send) => { send(); return () => {} } })] }, select: { thread: '1' } })
  const pane = await w.render({ pane: { kind: PANE }, thread: '1' })
  await w.until(() => pane.text().includes('Which aa11?'), 'the board')
  ;[...pane.container.querySelectorAll<HTMLElement>('.lead-board__options button')].find((b) => b.textContent?.includes('That'))!.click()
  await w.until(() => calls.length === 1, 'answered on the board')
  expect(calls[0]).toEqual({ method: 'decisions.answer', params: { id: 'aa11', text: 'That', on: 'board' } })
  await pane.click('[data-key="section:answered"]')
  await w.until(() => Boolean(pane.find('[data-key="answered:bb22"]')), 'the answered one')
  await pane.click('[data-key="answered:bb22"] button')
  await w.until(() => calls.length === 2, 'dismissed')
  expect(calls[1]).toEqual({ method: 'lead.dismiss', params: { id: '1', decision: 'bb22' } })
}, 20_000)

it('offers to clear decisions only where its machine’s Decisions can: an older one’s alone leave nothing to clear', async () => {
  const profile = { scope: 'app', name: 'lead', dir: '/lead' } as const
  const thread = testThread({ id: '1', title: 'Lead', profile, project: { root: '/w', name: 'Farm', id: 'farm' } } as never)
  const decision = { id: 'one', number: 1, state: 'decided', choice: 'Seeds are free', about: [], by: 'agent', at: 1, rev: 1, words: 1 }
  const itemsOn = async (version: string) => {
    const machine = fakeMachine({
      threads: [thread], extensions: [{ name: 'lead', version: '1.0.0' }, { name: 'decisions', version }],
      values: { [BOARD]: { 1: { ...EMPTY_BOARD, plan: { at: 1, waves: [{ lanes: [{ ref: 'A' }] }] } } } as never, 'decisions.records': { farm: [decision] } as never }, methods: { 'lead.lanes': () => [] },
    })
    w = await mountUi({ window: true, machines: [machine], profile: { ref: profile as never, extensions: [leadBoard({})] }, select: { thread: '1' } })
    await w.dispatch('pane.open', { thread: '1', kind: PANE }).catch(() => undefined)
    const pane = await w.render({ pane: { kind: PANE }, thread: '1' })
    const more = () => document.querySelector<HTMLElement>('.lead-board__more')
    await w.until(() => Boolean(more()), 'the menu')
    more()!.click()
    const items = () => [...document.querySelectorAll('[role="menuitem"]')].map((e) => e.textContent)
    await w.until(() => items().length > 0, 'its items')
    // Its plan cleared, decisions are all that's left.
    const found = items()
    machine.setValue(BOARD, EMPTY_BOARD as never, '1')
    await w.settle()
    pane.find('.lead-board')!.focus()
    await w.key('shift+x')
    const cleared = machine.calls.some((c) => c.method === 'action.run' && (c.params as { id: string }).id === 'lead.clear')
    await w.unmount()
    w = undefined
    return { found, cleared }
  }
  expect(await itemsOn('1.0.0')).toEqual({ found: ['Clear landed', 'Clear board', 'Pushing and keys…'], cleared: false })
  expect(await itemsOn('1.1.0')).toEqual({ found: ['Clear landed', 'Clear board', 'Clear decisions…', 'Pushing and keys…'], cleared: true })
}, 20_000)
