// @vitest-environment happy-dom
// The row, a board's section of them and pointing at one, in a window over a fake machine.
import { afterEach, expect, it, vi } from 'vitest'
import type { Decision } from '@superegotools/protocol'
import { fakeMachine, mountUi, testThread, type TestWindow } from '@superegotools/sdk/testing'
import ui from '../src/ui.tsx'
import { ACTIONS, RECORDS } from '../src/shared.ts'

const NOW = Date.now()
let n = 0
const made = (id: string, more: Partial<Decision> = {}): Decision => ({
  id, number: ++n, state: 'decided', choice: `Choice ${id}`, instead: 'the other', why: `Why ${id}`, about: [], by: 'agent',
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

it('lists on a board what stands, newest first, new ones marked till it’s left, what changed folded under it; nothing asked; nothing while there’s none', async () => {
  const all = [
    made('std', { seen: 1 }), made('new'), made('yours', { by: 'user', answer: { text: 'The first', at: NOW } }), made('old', { state: 'changed', to: 'yours', changedBy: 'user' }),
  ]
  // A thread asking the user: answered there, never shown here.
  const asking = testThread({ id: '2', title: 'Billing', project: thread.project, status: { state: 'blocked', msg: 'Which plan?' } } as never)
  const { w, ran, machine } = await open(all, { threads: [thread, asking] })
  onScreen()
  const board = await w.render({ slot: 'board.section' })
  const list = () => texts(board.container, '.decision__choice')
  expect(board.find('h3')!.textContent).toBe('Direction')
  expect(list()).toEqual(['Choice yours', 'Choice new', 'Choice std'])
  expect(board.text()).not.toContain('Billing')
  expect(texts(board.container, '.decision__aside')).toEqual(['The first', 'instead of the other', 'instead of the other'])
  await board.click('.decisions-rows__more')
  expect(list()).toEqual(['Choice yours', 'Choice new', 'Choice std', 'Choice old'])
  expect(board.find('[data-decision="old"]')!.className).toContain('is-changed')
  expect(texts(board.container, '.decision__aside').at(-1)).toBe('now D3')

  // On screen a moment, it's been seen: said once, and it stays marked new here.
  await w.until(() => ran(ACTIONS.seen).length === 1, 'seen')
  expect(ran(ACTIONS.seen)).toEqual([{ scope: 'shop', seen: [{ id: 'new', words: 1 }] }])
  machine.setValue(RECORDS, all.map((d) => d.id === 'new' ? { ...d, seen: 1 } : d) as never, 'shop')
  await new Promise((resolve) => { setTimeout(resolve, 100) })
  expect(board.find('[data-decision="new"]')!.className).toContain('is-new')
  expect(board.find('[data-decision="std"]')!.className).not.toContain('is-new')

  machine.setValue(RECORDS, [] as never, 'shop')
  await w.until(() => !board.find('.decisions-board'), 'none')
})

it('opens a row for why, by whom and when, and says it was opened', async () => {
  const { w, ran } = await open([made('new', { seen: 1 })])
  const board = await w.render({ slot: 'board.section' })
  await board.click('[data-decision="new"] summary')
  const more = () => board.find('[data-decision="new"] .decision__more')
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
  const board = await w.render({ slot: 'board.section' })
  const box = () => document.querySelector<HTMLTextAreaElement>('.composer textarea')!
  const chips = () => texts(document, '.composer-item .attachment__name')
  await board.click('[data-decision="one"] .decision__name')
  await board.click('[data-decision="one"] .decision__name')
  await w.until(() => chips().length === 1, 'the chip')
  expect(chips()).toEqual(['D1 · Choice one'])
  expect(board.find('[data-decision="one"]')!.hasAttribute('open')).toBe(false)
  await w.type('.composer textarea', 'Why?')
  await w.key('enter')
  await w.until(() => sent.length === 1, 'sent')
  expect(sent).toEqual(['@decision:one Why?'])
  expect(chips()).toEqual([])

  await board.click('[data-decision="two"] summary')
  await w.until(() => Boolean(board.find('[data-decision="two"] .decision__acts')), 'opened')
  await board.click('[data-decision="two"] .decision__acts button')
  await w.until(() => box().value === 'Do this instead: ', 'the words started')
  await w.type('.composer textarea', 'Do this instead: the other')
  await w.key('enter')
  await w.until(() => sent.length === 2, 'sent')
  expect(sent[1]).toBe('@decision:two Do this instead: the other')
  // Something typed already is left as it is.
  await w.type('.composer textarea', 'Half a thought')
  await board.click('[data-decision="two"] .decision__acts button')
  await w.until(() => chips().length === 1, 'the chip again')
  expect(box().value).toBe('Half a thought')
})

it('is new until enough of it was on screen, as it’s worded now', async () => {
  const { w, ran, machine } = await open([made('new')])
  onScreen(0.2)
  const board = await w.render({ slot: 'board.section' })
  await new Promise((resolve) => { setTimeout(resolve, 1_300) })
  expect(ran(ACTIONS.seen)).toEqual([])
  await board.unmount()
  onScreen()
  await w.render({ slot: 'board.section' })
  await new Promise((resolve) => { setTimeout(resolve, 600) })
  machine.setValue(RECORDS, [made('new', { words: 2 })] as never, 'shop')
  await w.until(() => ran(ACTIONS.seen).length === 1, 'seen')
  expect(ran(ACTIONS.seen)).toEqual([{ scope: 'shop', seen: [{ id: 'new', words: 2 }] }])
})

it('changes one on its row while the message box answers a question, never as that answer', async () => {
  const asking = testThread({ ...thread, status: { state: 'blocked', msg: 'Which?' } } as never)
  const { w, ran } = await open([made('one', { seen: 1 })], { threads: [asking], methods: { [ACTIONS.opened]: () => null, [ACTIONS.change]: () => null } })
  const board = await w.render({ slot: 'board.section' })
  await board.click('.decision summary')
  await w.until(() => Boolean(board.find('.decision__acts')), 'opened')
  await board.click('.decision__acts button')
  await w.until(() => Boolean(board.find('.decision__say input')), 'the field')
  await w.type('.decision__say input', 'the other way')
  await board.click('.decision__say button')
  await w.until(() => ran(ACTIONS.change).length === 1, 'changed')
})

it('folds those cleared off this board to a line, closed each time it’s opened, what’s new since and what’s unseen told apart', async () => {
  const cleared = (id: string, more: Partial<Decision> = {}) => made(id, { seen: 1, clearedFrom: ['1'], ...more })
  const all = [cleared('one'), cleared('two', { seen: 0 }), made('old', { state: 'changed', changedBy: 'user' })]
  const { w, machine } = await open(all)
  const board = await w.render({ slot: 'board.section' })
  const list = () => texts(board.container, '.decision__choice')
  const line = () => board.find('.decisions-board__away')
  await w.until(() => Boolean(line()), 'the line')
  expect(board.text()).toBe('Decisions (2)1 new')
  expect(line()!.getAttribute('aria-expanded')).toBe('false')
  await board.click('.decisions-board__away')
  expect(list()).toEqual(['Choice two', 'Choice one'])
  await board.click('.decisions-rows__more')
  expect(list()).toEqual(['Choice two', 'Choice one', 'Choice old'])
  expect(texts(board.container, '.decision__aside').at(-1)).toBe('cleared')

  // One made since is in view, above; cleared too, the line closes over it.
  machine.setValue(RECORDS, [...all, made('new')] as never, 'shop')
  await w.until(() => board.find('h3')?.textContent === 'Direction', 'the new one in view')
  expect(list()[0]).toBe('Choice new')
  machine.setValue(RECORDS, [...all, cleared('new', { number: 4 })] as never, 'shop')
  await w.until(() => line()?.getAttribute('aria-expanded') === 'false', 'closed')
  expect(board.text()).toBe('Decisions (3)1 new')
  await board.click('.decisions-board__away')
  await board.unmount()
  const again = await w.render({ slot: 'board.section' })
  await w.until(() => Boolean(again.find('.decisions-board__away')), 'opened again')
  expect(texts(again.container, '.decision__choice')).toEqual([])
})

it('folds Direction by its heading, open at first, saying how many and what’s new; what’s folded isn’t seen; a link to one opens it', async () => {
  const all = [made('one', { seen: 1 }), made('away', { seen: 1, clearedFrom: ['1'] }), made('old', { state: 'changed', changedBy: 'user' })]
  const { w, ran, machine } = await open(all, { methods: { 'decisions.all': () => all as never, [ACTIONS.seen]: () => null } }, { window: true })
  onScreen()
  const scrolled: (string | null)[] = []
  vi.spyOn(Element.prototype, 'scrollIntoView').mockImplementation(function (this: Element) { scrolled.push(this.getAttribute('data-decision')) })
  const board = await w.render({ slot: 'board.section' })
  const heading = () => board.find('h3 button')!
  const list = () => texts(board.container, '.decision__choice')
  expect(heading().getAttribute('aria-expanded')).toBe('true')
  expect(heading().textContent).toBe('Direction')
  // Its keys press it, not the board under it.
  const outer = vi.fn()
  board.container.addEventListener('keydown', outer)
  for (const key of ['Enter', ' ']) heading().dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))
  expect(outer.mock.calls.every(([e]) => !(e as KeyboardEvent).defaultPrevented)).toBe(true)

  await board.click('h3 button')
  expect(heading().getAttribute('aria-expanded')).toBe('false')
  expect(board.text()).toBe('Direction (1)')
  all.push(made('new'))
  machine.setValue(RECORDS, [...all] as never, 'shop')
  await w.until(() => board.text() === 'Direction (2)1 new', 'a new one, folded')
  await new Promise((resolve) => { setTimeout(resolve, 1_300) })
  expect(ran(ACTIONS.seen)).toEqual([])

  const follow = (id: string) => w.linkHandler(`decision:${id}`, 'link', { thread })!.open(`decision:${id}`, { machine: machine.entry.id, thread, beside: false, kind: 'link' } as never)
  // Made in another thread, which it goes to; the board has it in view.
  await follow('new')
  await w.until(() => scrolled.includes('new'), 'scrolled to')
  expect(heading().getAttribute('aria-expanded')).toBe('true')
  expect(list()).toEqual(['Choice new', 'Choice one'])
  await board.click('h3 button')
  await follow('old')
  await w.until(() => scrolled.includes('old'), 'the retired one, opened to')
  expect(list()).toEqual(['Choice new', 'Choice one', 'Choice away', 'Choice old'])
})

it('asks before it clears, saying how many and where; Cancel and Escape clear nothing; confirmed, just those asked about, or says why not', async () => {
  const all = [made('one', { seen: 1 }), made('two', { clearedFrom: ['1'] }), made('old', { state: 'changed' })]
  let refuse = true
  const { w, ran, machine } = await open(all, { methods: {
    'decisions.scope': () => 'shop', 'decisions.all': () => all as never,
    [ACTIONS.clear]: () => { if (refuse) throw new Error('D1 was reworded meanwhile. Nothing was cleared'); return null },
  } }, { window: true })
  const dialog = () => document.querySelector<HTMLElement>('[role="alertdialog"]')
  const ask = async () => { await w.dispatch(ACTIONS.askClear, { machine: machine.entry.id, thread: '1' }); await w.until(() => Boolean(dialog()), 'asked') }
  await ask()
  expect(dialog()!.textContent).toContain('Clear 2 decisions in Shop?')
  expect(dialog()!.textContent).toContain('Threads here are told with their next message')
  // Which, the one folded away too, once asked.
  const which = dialog()!.querySelector('details')!
  expect(which.open).toBe(false)
  expect(texts(which, 'li')).toEqual(['D2 Choice twonew', 'D1 Choice one'])
  // From the keyboard, Enter is Cancel.
  await w.until(() => document.activeElement?.textContent === 'Cancel', 'Cancel focused')
  await w.window!.click('Cancel')
  await w.until(() => !dialog(), 'cancelled')
  await ask()
  await w.key('escape')
  await w.until(() => !dialog(), 'escaped')
  expect(ran(ACTIONS.clear)).toEqual([])

  await ask()
  // One decided as it's asked isn't among them.
  all.push(made('since'))
  await w.window!.click('Clear 2 decisions')
  await w.until(() => Boolean(dialog()?.querySelector('[role="alert"]')), 'refused')
  expect(dialog()!.textContent).toContain('D1 was reworded meanwhile')
  refuse = false
  await w.window!.click('Clear 2 decisions')
  await w.until(() => !dialog(), 'cleared')
  expect(ran(ACTIONS.clear).at(-1)).toEqual({ scope: 'shop', confirmed: [{ id: 'two', words: 1 }, { id: 'one', words: 1 }] })
})

it('previews a decision only on request, in the source thread’s project on its machine', async () => {
  const all = vi.fn(() => [made('one', { number: 3, answer: { text: 'The first', at: NOW } })])
  const { w } = await open([], { id: 'remote', methods: { 'decisions.all': all } }, { select: { machine: 'remote', thread: '1' } })
  const where = { machine: 'remote', thread, kind: 'link' as const }
  const preview = w.linkHandler('decision:D3', 'link', where)!.preview!
  expect(await preview('decision:D3', { ...where, thread: { ...thread, copy: { at: NOW } } })).toBeNull()
  expect(all).not.toHaveBeenCalled()
  const card = await preview('decision:%443', where)
  expect(all).toHaveBeenCalledWith({ thread: thread.id })
  expect(card).toMatchObject({ props: { children: [
    { props: { children: 'Choice one' } }, { props: { children: 'The first' } }, { props: { children: 'Why one' } },
  ] } })
  expect(await preview('decision:D4', where)).toBeNull()
})
