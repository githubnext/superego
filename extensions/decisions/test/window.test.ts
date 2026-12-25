// @vitest-environment happy-dom
// The row, the pane, the count and pointing at one, in a window over a fake machine.
import { afterEach, expect, it, vi } from 'vitest'
import type { Decision } from '@superegotools/protocol'
import { fakeMachine, mountUi, testThread, type TestWindow } from '@superegotools/sdk/testing'
import ui from '../src/ui.tsx'
import { ACTIONS, FRESH, PANE, RECORDS, SHOW } from '../src/shared.ts'

const NOW = Date.now()
let n = 0
const made = (id: string, more: Partial<Decision> = {}): Decision => ({
  id, number: ++n, state: 'decided', weight: 'notable', choice: `Choice ${id}`, instead: 'the other', why: `Why ${id}`, about: [], by: 'agent',
  thread: { machine: 'gone', id: '9', title: 'GitHub for VMs' }, at: NOW - 60 * 60_000 + n, rev: 1, words: 1, ...more,
})
const thread = testThread({ id: '1', title: 'Shop', project: { root: '/w', name: 'Shop', id: 'shop' } })

let w: TestWindow | undefined
afterEach(async () => { await w?.unmount(); w = undefined; n = 0; vi.unstubAllGlobals(); vi.restoreAllMocks() })
/** Everything drawn is on screen, in a window in front (happy-dom lays nothing out). */
function onScreen(ratio = 1) {
  vi.spyOn(document, 'hasFocus').mockReturnValue(true)
  vi.stubGlobal('IntersectionObserver', class {
    told: (entries: { isIntersecting: boolean; intersectionRatio: number }[]) => void
    constructor(told: (entries: { isIntersecting: boolean; intersectionRatio: number }[]) => void) { this.told = told }
    observe() { this.told([{ isIntersecting: true, intersectionRatio: ratio }]) }
    unobserve() {}
    disconnect() {}
  })
}

type Fake = Parameters<typeof fakeMachine>[0]
async function open(all: Decision[], more: Fake = {}, window: Parameters<typeof mountUi>[0] = {}) {
  const machine = fakeMachine({ threads: [thread], extensions: [{ name: 'decisions', version: '1.0.0' }], values: { [RECORDS]: { shop: all } as never }, methods: { [ACTIONS.seen]: () => null, [ACTIONS.opened]: () => null, [ACTIONS.answer]: () => null }, ...more })
  w = await mountUi({ extensions: [ui], machines: [machine], select: { thread: '1' }, ...window })
  const ran = (id: string) => machine.calls.filter((c) => c.method === 'action.run' && (c.params as { id: string }).id === id).map((c) => (c.params as { params: Record<string, unknown> }).params)
  return { machine, w, ran }
}
const texts = (root: ParentNode, selector: string) => [...root.querySelectorAll(selector)].map((e) => e.textContent)

it('shows the project’s in four groups, narrowed to agents’ or yours, new ones where they are till the pane is left', async () => {
  const all = [
    made('std', { seen: 1 }), made('new'), made('yours', { by: 'user', answer: { text: 'The first', at: NOW, by: 'user' } }), made('old', { state: 'changed', to: 'yours', changedBy: 'user' }),
    made('ask', { state: 'asked', question: 'Which?', options: [{ label: 'This' }, { label: 'That' }] }), made('go', { by: 'user', once: true, answer: { text: 'Push', at: NOW, by: 'user' } }),
  ]
  const { w, ran, machine } = await open(all)
  onScreen()
  const pane = await w.render({ pane: { kind: PANE }, thread: '1' })
  const groups = () => [...pane.container.querySelectorAll('section')].map((s) => [s.querySelector('h3')!.textContent, ...texts(s, '.decision__choice')])
  expect(groups()).toEqual([['Yours to decide', 'Choice ask'], ['New', 'Choice new'], ['Standing', 'Choice yours', 'Choice std'], ['Changed', 'Choice old']])
  expect(texts(pane.container, '.decision__aside')).toEqual(['instead of the other', 'instead of the other', 'The first', 'instead of the other', 'now D3'])
  // A go-ahead for once is folded.
  await pane.click('.decisions-rows__more')
  expect(groups()[2]).toEqual(['Standing', 'Choice yours', 'Choice std', 'Choice go'])

  // On screen a moment, it's been seen: said once, and it stays under New here.
  await w.until(() => ran(ACTIONS.seen).length === 1, 'seen')
  expect(ran(ACTIONS.seen)).toEqual([{ scope: 'shop', seen: [{ id: 'new', words: 1 }] }])
  machine.setValue(RECORDS, all.map((d) => d.id === 'new' ? { ...d, seen: 1 } : d) as never, 'shop')
  await w.until(() => groups()[1]?.[0] === 'New', 'still under New')
  expect(pane.find('[data-decision="new"]')!.className).toContain('is-new')

  const tab = (label: string) => [...document.querySelectorAll<HTMLElement>('button')].find((b) => b.textContent === label)!
  tab('Yours').click()
  await w.until(() => groups().length === 2, 'the user’s')
  expect(groups().map((g) => g[0])).toEqual(['Yours to decide', 'Standing'])
  tab('Agents’').click()
  await w.until(() => groups()[0]![0] === 'New', 'the agents’')
})

it('opens a row for why, by whom and when, says it was opened, and answers a question from it', async () => {
  const { w, ran } = await open([made('new', { seen: 1 }), made('ask', { state: 'asked', question: 'It deploys at once.\n\nWhich?', options: [{ label: 'This', description: 'safer' }, { label: 'That' }] })])
  const pane = await w.render({ pane: { kind: PANE }, thread: '1' })
  await pane.click('[data-decision="new"] summary')
  const more = () => pane.find('[data-decision="new"] .decision__more')
  await w.until(() => Boolean(more()), 'opened')
  expect(more()!.textContent).toContain('Why new')
  expect(more()!.textContent).toMatch(/GitHub for VMs · (\d+ min|1 h) ago/)
  expect(texts(more()!, 'button')).toEqual(['Change…', 'Ask about it'])
  expect(ran(ACTIONS.opened)).toEqual([{ id: 'new', scope: 'shop' }])

  await pane.click('[data-decision="ask"] summary')
  const ask = () => pane.find('[data-decision="ask"] .decision__more')!
  await w.until(() => Boolean(ask()), 'the question opened')
  expect(ask().textContent).toContain('It deploys at once.')
  expect(ask().textContent).toContain('This: safer')
  expect(texts(ask(), 'button')).toEqual(['This', 'That', 'Something else…'])
  ask().querySelector<HTMLElement>('button')!.click()
  await w.until(() => ran(ACTIONS.answer).length === 1, 'answered')
  expect(ran(ACTIONS.answer)).toEqual([{ id: 'ask', text: 'This', on: 'pane', scope: 'shop' }])
})

it('points at one from its number: a chip in the message box, once, sent at the head of the words; Change… starts them', async () => {
  const sent: string[] = []
  const { w } = await open([made('one', { seen: 1 }), made('two', { seen: 1 })], {
    methods: { 'thread.send': (params) => { sent.push(String((params as { text: string }).text)); return { submission: 's' } }, [ACTIONS.opened]: () => null, 'thread.seen': () => null },
  }, { window: true })
  const pane = await w.render({ pane: { kind: PANE }, thread: '1' })
  const box = () => document.querySelector<HTMLTextAreaElement>('.composer textarea')!
  const chips = () => texts(document, '.composer-item .attachment__name')
  await pane.click('[data-decision="one"] .decision__name')
  await pane.click('[data-decision="one"] .decision__name')
  await w.until(() => chips().length === 1, 'the chip')
  expect(chips()).toEqual(['D1 · Choice one'])
  expect(pane.find('[data-decision="one"]')!.hasAttribute('open')).toBe(false)
  await w.type('.composer textarea', 'Why?')
  await w.key('enter')
  await w.until(() => sent.length === 1, 'sent')
  expect(sent).toEqual(['@decision:one Why?'])
  expect(chips()).toEqual([])

  await pane.click('[data-decision="two"] summary')
  await w.until(() => Boolean(pane.find('[data-decision="two"] .decision__acts')), 'opened')
  await pane.click('[data-decision="two"] .decision__acts button')
  await w.until(() => box().value === 'Do this instead: ', 'the words started')
  await w.type('.composer textarea', 'Do this instead: the other')
  await w.key('enter')
  await w.until(() => sent.length === 2, 'sent')
  expect(sent[1]).toBe('@decision:two Do this instead: the other')
  // Something typed already is left as it is.
  await w.type('.composer textarea', 'Half a thought')
  await pane.click('[data-decision="two"] .decision__acts button')
  await w.until(() => chips().length === 1, 'the chip again')
  expect(box().value).toBe('Half a thought')
})

it('with Few, counts and shows direction, the rest folded where they are', async () => {
  const all = [made('dir', { weight: 'direction' }), made('small')]
  const { w } = await open(all, { values: { [RECORDS]: { shop: all } as never, [FRESH]: { shop: { direction: 1, notable: 1 } } as never } })
  const pane = await w.render({ pane: { kind: PANE }, thread: '1' })
  const count = await w.render({ slot: 'project.badge', props: { project: { id: 'shop', name: 'Shop' } } })
  expect(count.text()).toBe('2 decided')
  await w.dispatch('app.settings.set', { key: SHOW, value: 'few' }, { machine: 'app' })
  await w.until(() => count.text() === '1 decided', 'counted by the dial')
  expect(texts(pane.container, '.decision__choice')).toEqual(['Choice dir'])
  expect(pane.find('.decisions-rows__more')!.textContent).toBe('1 more')
})

it('takes an answer in the user’s words on the row, kept there while it can’t be', async () => {
  let out = true
  const answers: unknown[] = []
  const { w } = await open([made('ask', { state: 'asked', question: 'Which?', options: [{ label: 'This' }], once: true })], {
    methods: { [ACTIONS.opened]: () => null, [ACTIONS.answer]: (params) => { if (out) throw new Error('mac keeps this project’s decisions, and can’t be reached now'); answers.push(params); return null } },
  })
  // A go-ahead that waits is never folded.
  const pane = await w.render({ pane: { kind: PANE }, thread: '1' })
  await pane.click('[data-decision="ask"] summary')
  await w.until(() => Boolean(pane.find('.decision__acts')), 'opened')
  ;[...pane.container.querySelectorAll<HTMLElement>('.decision__acts button')].find((b) => b.textContent === 'Something else…')!.click()
  await w.until(() => Boolean(pane.find('.decision__say input')), 'the field')
  await w.type('.decision__say input', 'Neither')
  await pane.click('.decision__say button')
  await w.until(() => Boolean(pane.find('[role="alert"]')), 'refused')
  expect(pane.find('[role="alert"]')!.textContent).toContain('can’t be reached')
  expect((pane.find('.decision__say input') as HTMLInputElement).value).toBe('Neither')
  out = false
  await pane.click('.decision__say button')
  await w.until(() => !pane.find('.decision__say'), 'kept')
  expect(answers).toEqual([{ id: 'ask', text: 'Neither', on: 'pane', scope: 'shop' }])
})

it('is new until enough of it was on screen, as it’s worded now', async () => {
  const { w, ran, machine } = await open([made('new')])
  onScreen(0.2)
  const pane = await w.render({ pane: { kind: PANE }, thread: '1' })
  await new Promise((resolve) => { setTimeout(resolve, 1_300) })
  expect(ran(ACTIONS.seen)).toEqual([])
  await pane.unmount()
  onScreen()
  await w.render({ pane: { kind: PANE }, thread: '1' })
  await new Promise((resolve) => { setTimeout(resolve, 600) })
  machine.setValue(RECORDS, [made('new', { words: 2 })] as never, 'shop')
  await w.until(() => ran(ACTIONS.seen).length === 1, 'seen')
  expect(ran(ACTIONS.seen)).toEqual([{ scope: 'shop', seen: [{ id: 'new', words: 2 }] }])
})

it('changes one on its row while the message box answers a question, never as that answer', async () => {
  const asking = testThread({ ...thread, status: { state: 'blocked', msg: 'Which?' } } as never)
  const { w, ran } = await open([made('one', { seen: 1 })], { threads: [asking], methods: { [ACTIONS.opened]: () => null, [ACTIONS.change]: () => null } })
  const pane = await w.render({ pane: { kind: PANE }, thread: '1' })
  await pane.click('.decision summary')
  await w.until(() => Boolean(pane.find('.decision__acts')), 'opened')
  await pane.click('.decision__acts button')
  await w.until(() => Boolean(pane.find('.decision__say input')), 'the field')
  await w.type('.decision__say input', 'the other way')
  await pane.click('.decision__say button')
  await w.until(() => ran(ACTIONS.change).length === 1, 'changed')
})

it('says on a question’s row what its answer replaces, as that’s worded now', async () => {
  const all = [made('one', { seen: 1 }), made('ask', { state: 'asked', question: 'Delete them?', options: [{ label: 'No' }], replaces: ['one'], over: { id: 'one', words: 1 } })]
  const { w, machine } = await open(all)
  const pane = await w.render({ pane: { kind: PANE }, thread: '1' })
  await pane.click('[data-decision="ask"] summary')
  const more = () => pane.find('[data-decision="ask"] .decision__more')?.textContent ?? ''
  await w.until(() => more().includes('Your answer replaces D1: Choice one'), 'what it replaces')
  machine.setValue(RECORDS, all.map((d) => d.id === 'one' ? { ...d, choice: 'Other words', words: 2 } : d) as never, 'shop')
  await w.until(() => more().includes('Your answer replaces D1: Other words'), 'as it’s worded now')
})
