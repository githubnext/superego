// @vitest-environment happy-dom
// The row, the pane (and its links to what's asked), the count and pointing at one, in a window over a fake machine.
import { afterEach, expect, it, vi } from 'vitest'
import { FEATURES, type Decision } from '@superegotools/protocol'
import { fakeMachine, mountUi, testThread, type TestWindow } from '@superegotools/sdk/testing'
import { defineUiExtension } from '@superegotools/app/ui'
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
  const machine = fakeMachine({ threads: [thread], extensions: [{ name: 'decisions', version: '1.0.0' }], values: { [RECORDS]: { shop: all } as never }, methods: { [ACTIONS.seen]: () => null, [ACTIONS.opened]: () => null }, ...more })
  w = await mountUi({ extensions: [ui], machines: [machine], select: { thread: '1' }, ...window })
  const ran = (id: string) => machine.calls.filter((c) => c.method === 'action.run' && (c.params as { id: string }).id === id).map((c) => (c.params as { params: Record<string, unknown> }).params)
  return { machine, w, ran }
}
const texts = (root: ParentNode, selector: string) => [...root.querySelectorAll(selector)].map((e) => e.textContent)

it('shows the project’s as one log, newest first, a changed one where it falls; new ones marked till the pane is left; nothing asked; narrowed to agents’ or yours', async () => {
  const all = [
    made('std', { seen: 1 }), made('new'), made('yours', { by: 'user', answer: { text: 'The first', at: NOW } }), made('old', { state: 'changed', to: 'yours', changedBy: 'user' }),
  ]
  // A thread asking the user: answered there, never shown here.
  const asking = testThread({ id: '2', title: 'Billing', project: thread.project, status: { state: 'blocked', msg: 'Which plan?' } } as never)
  const { w, ran, machine } = await open(all, { threads: [thread, asking] })
  onScreen()
  const pane = await w.render({ pane: { kind: PANE }, thread: '1' })
  const log = () => texts(pane.container, '.decision__choice')
  expect(log()).toEqual(['Choice yours', 'Choice old', 'Choice new', 'Choice std'])
  expect(pane.container.querySelectorAll('h3, section')).toHaveLength(0)
  expect(pane.text()).not.toContain('Billing')
  expect(texts(pane.container, '.decision__aside')).toEqual(['The first', 'now D3', 'instead of the other', 'instead of the other'])
  expect(pane.find('[data-decision="old"]')!.className).toContain('is-changed')

  // On screen a moment, it's been seen: said once, and it stays marked new here.
  await w.until(() => ran(ACTIONS.seen).length === 1, 'seen')
  expect(ran(ACTIONS.seen)).toEqual([{ scope: 'shop', seen: [{ id: 'new', words: 1 }] }])
  machine.setValue(RECORDS, all.map((d) => d.id === 'new' ? { ...d, seen: 1 } : d) as never, 'shop')
  await new Promise((resolve) => { setTimeout(resolve, 100) })
  expect(pane.find('[data-decision="new"]')!.className).toContain('is-new')
  expect(pane.find('[data-decision="std"]')!.className).not.toContain('is-new')

  const tab = (label: string) => [...document.querySelectorAll<HTMLElement>('button')].find((b) => b.textContent === label)!
  tab('Yours').click()
  await w.until(() => log().length === 1, 'the user’s')
  expect(log()).toEqual(['Choice yours'])
  tab('Agents’').click()
  await w.until(() => log().length === 3, 'the agents’')
})

it('opens a row for why, by whom and when, and says it was opened', async () => {
  const { w, ran } = await open([made('new', { seen: 1 })])
  const pane = await w.render({ pane: { kind: PANE }, thread: '1' })
  await pane.click('[data-decision="new"] summary')
  const more = () => pane.find('[data-decision="new"] .decision__more')
  await w.until(() => Boolean(more()), 'opened')
  expect(more()!.textContent).toContain('Why new')
  expect(more()!.textContent).toMatch(/GitHub for VMs · ((\d+ min|1 h) ago|yesterday)/)
  expect(texts(more()!, 'button')).toEqual(['Change…', 'Ask about it'])
  expect(ran(ACTIONS.opened)).toEqual([{ id: 'new', scope: 'shop' }])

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

it('counts on the project what its threads ask of the user and what’s newly decided; with Few, direction alone of the second, the rest folded where they are', async () => {
  const all = [made('dir', { weight: 'direction' }), made('small')]
  // A question of its own, and two more waiting in a lead's (its board's): three asks.
  const asking = testThread({ ...thread, status: { state: 'blocked', msg: 'Which?' }, facts: { waiting: 2 } } as never)
  const { w } = await open(all, { threads: [asking], values: { [RECORDS]: { shop: all } as never, [FRESH]: { shop: { direction: 1, notable: 1 } } as never } })
  const pane = await w.render({ pane: { kind: PANE }, thread: '1' })
  const count = await w.render({ slot: 'project.badge', props: { project: { id: 'shop', name: 'Shop' } } })
  expect(count.text()).toBe('5 for you')
  expect(count.find('button')!.title).toBe('3 waiting on you, 2 newly decided')
  await w.dispatch('app.settings.set', { key: SHOW, value: 'few' }, { machine: 'app' })
  await w.until(() => count.text() === '4 for you', 'counted by the dial')
  expect(texts(pane.container, '.decision__choice')).toEqual(['Choice dir'])
  expect(pane.find('.decisions-rows__more')!.textContent).toBe('1 more')
})

it('takes the count to what it counts: what’s asked, as the project’s row opens it with its board in front; only what’s new, the pane', async () => {
  const project = { id: 'shop', name: 'Shop', settings: {}, conversations: { 'local-daemon': '1' }, conversationProfile: 'lead', createdAt: 1, updatedAt: 1, paths: ['/w'] }
  const lead = { name: 'lead', scope: 'user', dir: '/profiles/lead' }
  // The lead's thread, its board open behind this pane, something waiting on its board.
  const conversation = (waiting: number) => testThread({ ...thread, profile: lead, panes: [{ id: 'b1', kind: 'board' }, { id: 'd1', kind: PANE }], ...(waiting ? { facts: { waiting } } : {}) } as never)
  const board = defineUiExtension({ name: 'board', version: '0.0.0', api: '^5.75', setup(superego) { superego.pane('board', { title: 'Board', component: () => null, conversation: true }) } })
  const { w, ran, machine } = await open([made('new')], {
    threads: [conversation(1)], features: [...FEATURES], values: { [RECORDS]: { shop: [made('new')] } as never, [FRESH]: { shop: { direction: 0, notable: 1 } } as never, projects: [project] as never },
    methods: { 'pane.focus': () => null, 'pane.open': () => ({ id: 'd1' }), 'thread.watch': () => new Promise(() => {}), 'profile.ui': () => ({ hash: 'none', entries: [] }) },
  }, { window: true, extensions: [ui, board] })
  const count = () => document.querySelector<HTMLButtonElement>('.decisions-count')
  await w.until(() => count()?.textContent === '2 for you', 'the count')
  count()!.click()
  await w.until(() => ran('pane.focus').length === 1, 'the board in front')
  expect(ran('pane.focus')).toMatchObject([{ thread: '1', pane: 'b1' }])
  expect(ran('pane.open')).toEqual([])
  // Nothing asked any more: what's new, in the pane.
  machine.setThreads([conversation(0)])
  await w.until(() => count()?.textContent === '1 for you', 'only what’s new')
  count()!.click()
  await w.until(() => ran('pane.open').length === 1, 'the pane')
  expect(ran('pane.open')).toMatchObject([{ thread: '1', kind: PANE }])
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
