// @vitest-environment happy-dom
// One lease per window (window-lease.ts, pane-acts.tsx): the desktop app's windows share one connection to a machine,
// so each says what it shows by its own id, and only the one asked by it answers. A window asked takes the act before
// doing it, and does nothing once the machine says it's another's (a late take); asked by its id for a pane it doesn't
// draw, it passes at once. What it shows is told at once as it loses the user (blurred, hidden) and as it goes.
import { createElement as h } from 'react'
import { afterEach, beforeEach, expect, it } from 'vitest'
import type { PaneActAnswer, ThreadInfo } from '@superegotools/protocol'
import { fakeMachine, mountUi, testThread, type TestMachine, type TestWindow } from '../../sdk/src/testing.ts'
import { defineUiExtension, usePaneActs } from '../src/renderer/sdk-ui.ts'
import { resetPaneActs } from '../src/renderer/pane-acts.tsx'
import { resetWindowView, thisWindow } from '../src/renderer/window-lease.ts'

let ui: TestWindow | undefined
beforeEach(() => resetWindowView())
afterEach(async () => { await ui?.unmount(); ui = undefined; resetPaneActs() })

/** What the board's slow reveal did, in order. */
let done: string[] = []
function Board() {
  usePaneActs({
    read: () => ({ ok: true, text: 'a board' }),
    // A slow act (a patch to fetch, a file to load): longer than a machine waits for a window to take it.
    reveal: async (args) => { await new Promise((resolve) => setTimeout(resolve, 300)); done.push(String(args.card)); return { ok: true, text: `showed ${args.card}` } },
  })
  return h('div', { className: 'board' }, 'board')
}
const board = defineUiExtension({ name: 'board', setup: (s) => { s.pane('board', { title: 'Board', component: Board }) } })

/** A machine that takes claims, the board open beside t1; `take` says whether a window's take is still the one asked. */
function machineWith(take: () => boolean) {
  let tell: ((method: string, params: unknown) => void) | undefined
  const threads: ThreadInfo[] = [testThread({ id: 't1', title: 'One', cwd: '/w', panes: [{ id: 'b1', kind: 'board' }] })]
  const base = fakeMachine({
    features: ['pane-acts', 'client-view', 'pane-claim'],
    threads,
    methods: {
      'client.view': () => null,
      'pane.answer': (params: { claim?: string }) => params.claim === 'take' ? { taken: take() } : { taken: true },
      'thread.watch': () => new Promise(() => {}),
    },
  })
  const machine: TestMachine = { ...base, listen(listener) { tell = listener; return base.listen(listener) } }
  const answers = () => base.calls.filter((c) => c.method === 'action.run' && c.params.id === 'pane.answer').map((c) => c.params.params as { request: string; claim?: string; answer?: PaneActAnswer })
  return { machine, base, ask: (params: object) => tell!('pane.act', { thread: 't1', by: 'agent', ...params }), answers }
}

it('answers only what’s asked of this window: taken first, then done however long it takes; passes for a pane it doesn’t draw', async () => {
  done = []
  let taking = true
  const { machine, ask, answers } = machineWith(() => taking)
  ui = await mountUi({ window: true, extensions: [board], machines: [machine], select: { thread: 't1' } })
  await ui.until(() => Boolean(document.querySelector('[data-column="b1"] .board')), 'the board')

  // Asked of another window of the app (they share the connection): not this one's, nothing said.
  ask({ request: 'r0', pane: 'b1', act: 'reveal', args: { card: 'c0' }, window: 'another-window' })
  // Asked of this one: taken at once, then done (slow), then answered.
  ask({ request: 'r1', pane: 'b1', act: 'reveal', args: { card: 'c1' }, window: thisWindow() })
  await ui.until(() => answers().some((a) => a.request === 'r1' && a.claim === 'take'), 'taken')
  expect(done).toEqual([])
  await ui.until(() => answers().some((a) => a.request === 'r1' && a.answer), 'answered')
  expect(answers().find((a) => a.request === 'r1' && a.answer)!.answer).toMatchObject({ ok: true, text: 'showed c1' })
  expect(done).toEqual(['c1'])

  // Taken too late (the machine asked another meanwhile): nothing done, nothing answered.
  taking = false
  ask({ request: 'r2', pane: 'b1', act: 'reveal', args: { card: 'c2' }, window: thisWindow() })
  await ui.until(() => answers().some((a) => a.request === 'r2'), 'tried to take it')
  await new Promise((resolve) => setTimeout(resolve, 500))
  expect(done).toEqual(['c1'])
  expect(answers().filter((a) => a.request === 'r2')).toEqual([{ request: 'r2', claim: 'take' }])

  // A pane this window doesn't draw, asked of it by its id: passed at once, for the next to be asked.
  ask({ request: 'r3', pane: 'gone', act: 'read', window: thisWindow() })
  await ui.until(() => answers().some((a) => a.request === 'r3'), 'passed')
  expect(answers().filter((a) => a.request === 'r3')).toEqual([{ request: 'r3', claim: 'pass' }])
  expect(answers().some((a) => a.request === 'r0')).toBe(false)
})

it('says what it shows by its own id, at once as it loses the user and as it goes', async () => {
  const { machine, base } = machineWith(() => true)
  ui = await mountUi({ window: true, extensions: [board], machines: [machine], select: { thread: 't1' } })
  const views = () => base.calls.filter((c) => c.method === 'client.view').map((c) => c.params as { window?: string; thread?: string; focused?: boolean })
  await ui.until(() => views().some((v) => v.thread === 't1'), 'told')
  expect(views().at(-1)).toMatchObject({ window: thisWindow(), thread: 't1', drawn: ['b1'] })
  const told = views().length
  // Blurred: told now, not a moment later (a phone put away may not run again to say so).
  const hasFocus = document.hasFocus
  document.hasFocus = () => false
  try {
    dispatchEvent(new Event('blur'))
    expect(views().length).toBe(told + 1)
    expect(views().at(-1)).toMatchObject({ window: thisWindow(), thread: 't1', focused: false })
    // Going: it draws nothing from now.
    dispatchEvent(new Event('pagehide'))
    expect(views().at(-1)).toEqual({ window: thisWindow(), focused: false })
  } finally {
    document.hasFocus = hasFocus
  }
})

it('says again what it shows as a machine comes back, its thread shown all along, however briefly it was gone', async () => {
  const { machine, base } = machineWith(() => true)
  ui = await mountUi({ window: true, extensions: [board], machines: [machine], select: { thread: 't1' } })
  const views = () => base.calls.filter((c) => c.method === 'client.view').map((c) => c.params as { thread?: string; drawn?: string[] })
  await ui.until(() => views().some((v) => v.thread === 't1'), 'told')
  await new Promise((resolve) => setTimeout(resolve, 300))
  let told = views().length
  await ui.setMachine('local', { state: 'connecting' })
  await ui.settle()
  await ui.setMachine('local', { state: 'connected' })
  await ui.until(() => views().length > told, 'told again')
  expect(views().at(-1)).toMatchObject({ thread: 't1', drawn: ['b1'] })
  await new Promise((resolve) => setTimeout(resolve, 300))
  told = views().length
  // Both heard before the window draws again: what's there now may never have heard.
  await Promise.all([ui.setMachine('local', { state: 'connecting' }), ui.setMachine('local', { state: 'connected' })])
  await ui.until(() => views().length > told, 'told after a blink')
  expect(views().at(-1)).toMatchObject({ thread: 't1', drawn: ['b1'] })
})
