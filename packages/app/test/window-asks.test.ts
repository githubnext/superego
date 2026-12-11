// @vitest-environment happy-dom
// What a thread waits on the user for, as extensions ask it (`superego.asks`): every extension's at the end of the
// thread, oldest first ("2 of 3"), the composer answering the oldest through one line above it; options by a click,
// ⌃1–⌃9 or ↑/↓ ⏎ (↑ to the safe one, past a deliberate one); words typed as the reply; a failed answer said on its card
// and the line. Another thread's, for a pane to show and answer (`useThreadAsks`). And the keys alone (`keyMove`).
import { afterEach, expect, it } from 'vitest'
import { createElement } from 'react'
import { defineUiExtension, type Ask } from '../src/renderer/extension-api.ts'
import { keyMove } from '../src/renderer/asks.tsx'
import { choiceKeys } from '../src/shared/shortcuts.ts'
import { useThreadAsks } from '../src/renderer/thread-asks.tsx'
import { useValue } from '../src/renderer/client.ts'
import type { Json } from '@superegotools/protocol'
import { fakeMachine, mountUi, testThread, type TestWindow } from '../../sdk/src/testing.ts'

const $ = (selector: string) => document.querySelector<HTMLElement>(selector)
const $$ = (selector: string) => [...document.querySelectorAll<HTMLElement>(selector)]
const box = () => $('.composer textarea') as HTMLTextAreaElement
const cards = () => $$('.thread .ask')
const line = () => $('.dock .answering')?.textContent ?? ''
const active = () => $('.ask .ask-option.is-active .ask-option__label')?.textContent
const option = (label: string, within: ParentNode = document) =>
  [...within.querySelectorAll<HTMLButtonElement>('.ask-option')].find((b) => b.querySelector('.ask-option__label')?.textContent === label)

let ui: TestWindow | undefined
afterEach(async () => { await ui?.unmount(); ui = undefined })

const thread = testThread({ id: '1' })
type Said = { by: string; id: string; how: string }

/** An extension asking what its live value says, each answered into `said` (or failing, for `fails`). */
const asking = (name: string, said: Said[], fails?: string) => defineUiExtension({
  name,
  setup(superego) {
    superego.asks(({ machine }) => (useValue<{ id: string; at: number; always?: boolean; aside?: boolean }[]>(machine, `${name}.asks`) ?? []).map((a): Ask => ({
      id: a.id, at: a.at, kind: a.always ? 'permission' : 'question', ...(a.aside ? { aside: true } : {}),
      context: `Some context for **${a.id}**.`, question: `${a.id}?`,
      ...(a.always ? { detail: createElement('code', null, 'rm -rf build') } : {}),
      options: a.always ? [{ label: 'Allow' }, { label: 'Deny' }, { label: 'Always allow', deliberate: true }] : [{ label: 'red' }, { label: 'green' }, { label: 'blue' }],
      ...(a.always ? { safe: 0 } : {}),
      pick: async (index) => {
        if (fails) throw new Error(fails)
        said.push({ by: name, id: a.id, how: `pick ${index}` })
      },
      reply: { placeholder: `Or tell ${name}…`, send: async (text) => { said.push({ by: name, id: a.id, how: `said ${text}` }) } },
    })))
  },
})

async function shown(values: Record<string, Json>, extensions = [asking('one', []), asking('two', [])]) {
  const machine = fakeMachine({ threads: [thread], values })
  ui = await mountUi({ window: true, extensions, machines: [machine], select: { thread: thread.id } })
  await ui.settle()
  return machine
}

it("draws every extension's asks at the thread's end, oldest first, the composer answering the oldest", async () => {
  const said: Said[] = []
  await shown({ 'one.asks': [{ id: 'b', at: 2 }, { id: 'd', at: 4, always: true }], 'two.asks': [{ id: 'a', at: 1 }, { id: 'c', at: 3 }] }, [asking('one', said), asking('two', said)])
  await ui!.until(() => cards().length === 4, 'four waiting')
  expect(cards().map((c) => c.dataset.ask)).toEqual(['a', 'b', 'c', 'd'])
  expect(cards().map((c) => c.querySelector('.ask__place')?.textContent)).toEqual(['1 of 4', '2 of 4', '3 of 4', '4 of 4'])
  expect(cards()[3]!.querySelector('.ask__label')!.textContent).toContain('Permission')
  expect(cards()[0]!.textContent).toContain('Some context for a.')
  expect(cards()[3]!.querySelector('code')!.textContent).toBe('rm -rf build')
  expect(line()).toBe('Answering:a?1 of 4')
  expect(box().placeholder).toBe('Or tell two…')
  // Only the one the composer answers shows its keys.
  expect(cards()[0]!.querySelector('.ask-option__key')!.textContent).not.toBe('')
  expect(cards()[1]!.querySelector('.ask-option__key')!.textContent).toBe('')

  // Any by a click; the oldest by keys and words.
  option('green', cards()[2])!.click()
  await ui!.until(() => said.length === 1, 'picked')
  await ui!.type('.composer textarea', 'purple')
  await ui!.key('enter')
  await ui!.until(() => said.length === 2, 'said')
  box().focus()
  await ui!.key('choice+3')
  await ui!.until(() => said.length === 3, 'picked by its key')
  expect(said).toEqual([{ by: 'two', id: 'c', how: 'pick 1' }, { by: 'two', id: 'a', how: 'said purple' }, { by: 'two', id: 'a', how: 'pick 2' }])
})

it('lands ↑ on the safe option and never on a deliberate one', async () => {
  const said: Said[] = []
  await shown({ 'one.asks': [{ id: 'p', at: 1, always: true }] }, [asking('one', said)])
  await ui!.until(() => cards().length === 1, 'the ask')
  box().focus()
  await ui!.key('up')
  expect(active()).toBe('Allow')
  await ui!.key('down')
  expect(active()).toBe('Deny')
  await ui!.key('down')
  expect(active()).toBeUndefined()
  await ui!.key('up')
  await ui!.key('up')
  expect(active()).toBe('Allow')
  await ui!.key('enter')
  await ui!.until(() => said.length === 1, 'allowed')
  expect(said[0]!.how).toBe('pick 0')
})

it('says why an answer failed, on its card and the line', async () => {
  await shown({ 'one.asks': [{ id: 'x', at: 1 }] }, [asking('one', [], 'It was answered elsewhere.')])
  await ui!.until(() => cards().length === 1, 'the ask')
  option('red')!.click()
  await ui!.until(() => Boolean($('.ask__error')), 'the error')
  expect($('.ask__error')!.textContent).toBe('It was answered elsewhere.')
  expect($('.answering__error')!.textContent).toBe('It was answered elsewhere.')
})

it("keeps two extensions' asks of the same id apart: one's failure isn't the other's", async () => {
  const said: Said[] = []
  await shown({ 'one.asks': [{ id: 'x', at: 1 }], 'two.asks': [{ id: 'x', at: 2 }] }, [asking('one', [], 'It was answered elsewhere.'), asking('two', said)])
  await ui!.until(() => cards().length === 2, 'both')
  option('red', cards()[0])!.click()
  await ui!.until(() => Boolean(cards()[0]!.querySelector('.ask__error')), 'the first one failing')
  expect(cards()[1]!.querySelector('.ask__error')).toBeNull()
  // The other's still answered, not held as busy by the first.
  option('blue', cards()[1])!.click()
  await ui!.until(() => said.length === 1, 'the second answered')
  expect(said).toEqual([{ by: 'two', id: 'x', how: 'pick 2' }])
})

it('sends one typed answer at a time: what is typed meanwhile comes back, saying so', async () => {
  const sent: string[] = []
  let release!: () => void
  const slow = defineUiExtension({
    name: 'slow',
    setup(superego) {
      superego.asks(() => [{ id: 'q', at: 1, question: 'q?', reply: { placeholder: 'Or say…', send: (text) => { sent.push(text); return new Promise<void>((done) => { release = done }) } } }])
    },
  })
  await shown({}, [slow])
  await ui!.until(() => cards().length === 1, 'the ask')
  await ui!.type('.composer textarea', 'first')
  await ui!.key('enter')
  await ui!.until(() => sent.length === 1, 'the first sent')
  await ui!.type('.composer textarea', 'second')
  await ui!.key('enter')
  await ui!.until(() => box().value === 'second' && Boolean($('.composer__error')), 'the second back, and why')
  expect($('.composer__error')!.textContent).toContain('Still sending your answer')
  expect(sent).toEqual(['first'])
  release()
})

it("leaves the composer the thread's beside an aside ask: its card answers it, the composer the next", async () => {
  const said: Said[] = []
  const machine = await shown({ 'one.asks': [{ id: 'decide', at: 1, aside: true }, { id: 'b', at: 2 }] }, [asking('one', said)])
  await ui!.until(() => cards().length === 2, 'both drawn')
  // Its card, in its place, without keys; the line and the keys the next one's.
  expect(cards().map((c) => c.dataset.ask)).toEqual(['decide', 'b'])
  expect(cards()[0]!.querySelector('.ask-option__key')!.textContent).toBe('')
  expect(cards()[1]!.querySelector('.ask-option__key')!.textContent).not.toBe('')
  expect(line()).toBe('Answering:b?')
  await ui!.type('.composer textarea', 'purple')
  await ui!.key('enter')
  await ui!.until(() => said.length === 1, 'said')
  expect(said).toEqual([{ by: 'one', id: 'b', how: 'said purple' }])
  // Answered by its card.
  option('green', cards()[0])!.click()
  await ui!.until(() => said.length === 2, 'picked')
  expect(said[1]).toEqual({ by: 'one', id: 'decide', how: 'pick 1' })
  // Alone, it holds nothing: no line, the box the thread's.
  machine.setValue('one.asks', [{ id: 'decide', at: 1, aside: true }])
  await ui!.until(() => cards().length === 1 && !line(), 'alone')
  expect(box().placeholder).not.toBe('Or tell one…')
})

it('goes when its extension stops asking', async () => {
  const machine = await shown({ 'one.asks': [{ id: 'x', at: 1 }] })
  await ui!.until(() => cards().length === 1 && line() !== '', 'the ask')
  machine.setValue('one.asks', [])
  await ui!.until(() => !cards().length && !line() && box().placeholder !== 'Or tell one…', 'gone')
})

const key = (key: string, more: Partial<{ code: string; ctrlKey: boolean; altKey: boolean; shiftKey: boolean }> = {}) =>
  ({ key, code: '', ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...more })
/** The choice key for `n`, as this platform has it (⌃n on macOS, Alt+n elsewhere). */
const choice = (n: number) => key(String(n), { code: `Digit${n}`, ...choiceKeys(n).startsWith('ctrl+') ? { ctrlKey: true } : { altKey: true } })
const three = [{}, {}, {}]

it('picks with its choice key (⌃digit), and moves a highlight with ↑/↓ while nothing is typed', () => {
  expect(keyMove(choice(2), 'typing', undefined, three)).toEqual({ pick: 1 })
  expect(keyMove(choice(5), '', undefined, three)).toBeUndefined()
  expect(keyMove(key('ArrowUp'), '', undefined, three)).toEqual({ active: 2 })
  expect(keyMove(key('ArrowUp'), '', 0, three)).toEqual({ active: 0 })
  expect(keyMove(key('ArrowDown'), '', 1, three)).toEqual({ active: 2 })
  expect(keyMove(key('ArrowDown'), '', 2, three)).toEqual({ active: undefined })
  expect(keyMove(key('ArrowDown'), '', undefined, three)).toBeUndefined()
  expect(keyMove(key('Enter'), '', 1, three)).toEqual({ pick: 1 })
  expect(keyMove(key('Enter'), '', undefined, three)).toBeUndefined()
  expect(keyMove(key('Enter', { shiftKey: true }), '', 1, three)).toBeUndefined()
  expect(keyMove(key('ArrowUp'), 'some text', undefined, three)).toBeUndefined()
  expect(keyMove(key('Escape'), '', 1, three)).toEqual({ active: undefined })
  expect(keyMove(key('ArrowUp'), '', undefined, [])).toBeUndefined()
})

it('lands ↑ on the safe one, and passes a deliberate one by but for its ⌃ key', () => {
  const approval = [{}, {}, { deliberate: true }]
  expect(keyMove(key('ArrowUp'), '', undefined, approval, 0)).toEqual({ active: 0 })
  expect(keyMove(key('ArrowUp'), '', 0, approval, 0)).toEqual({ active: 0 })
  expect(keyMove(key('ArrowDown'), '', 0, approval, 0)).toEqual({ active: 1 })
  expect(keyMove(key('ArrowDown'), '', 1, approval, 0)).toEqual({ active: undefined })
  expect(keyMove(choice(3), '', undefined, approval, 0)).toEqual({ pick: 2 })
  // Unset, ↑ lands on the nearest it reaches; a deliberate one between is passed by.
  expect(keyMove(key('ArrowUp'), '', undefined, approval)).toEqual({ active: 1 })
  expect(keyMove(key('ArrowDown'), '', 0, [{}, { deliberate: true }, {}])).toEqual({ active: 2 })
})

it("gives another thread's asks to whatever shows them (useThreadAsks), answered with their own pick and reply, gone once answered", async () => {
  const said: string[] = []
  const lane = testThread({ id: '2', title: 'Lane' })
  // A lane's question, as its extension asks it there.
  const quiz = defineUiExtension({
    name: 'quiz',
    setup(superego) {
      superego.asks(({ machine, thread }) => (useValue<{ id: string; at: number }[]>(machine, 'quiz.asks', { scope: thread.id }) ?? []).map((a): Ask => ({
        id: a.id, at: a.at, question: `${a.id}?`, options: [{ label: 'Yes' }, { label: 'No' }],
        pick: async (index, from) => { said.push(`${a.id}: pick ${index}${from ? ` ${from.where}` : ''}`) },
        reply: { placeholder: 'Or say…', send: async (text) => { said.push(`${a.id}: ${text}`) } },
      })))
      // A lead's board: the lane's asks, each a button per option.
      superego.pane('lanes', {
        title: 'Lanes',
        component: ({ machine }) => {
          const asks = useThreadAsks(machine.id, lane.id)
          return createElement('ul', { className: 'lanes' }, asks.map((ask) => createElement('li', { key: ask.id, 'data-ask': ask.id },
            String(ask.question), ...(ask.options ?? []).map((o, i) => createElement('button', { key: i, onClick: () => void ask.pick?.(i, { where: 'on the board' }) }, o.label)))))
        },
      })
    },
  })
  const machine = fakeMachine({ threads: [thread, lane], values: { 'quiz.asks': { 2: [{ id: 'land', at: 2 }, { id: 'merge', at: 1 }] } } })
  ui = await mountUi({ extensions: [quiz], machines: [machine] })
  const pane = await ui.render({ pane: { kind: 'lanes' }, thread: thread.id })
  await ui.until(() => pane.container.querySelectorAll('.lanes li').length === 2, "the lane's asks")
  // Oldest first.
  expect([...pane.container.querySelectorAll<HTMLElement>('.lanes li')].map((li) => li.dataset.ask)).toEqual(['merge', 'land'])
  await pane.click('.lanes li[data-ask="land"] button:last-child')
  await ui.until(() => said.length === 1, 'answered')
  // Where it was answered, given to its own pick.
  expect(said).toEqual(['land: pick 1 on the board'])
  machine.setValue('quiz.asks', [{ id: 'merge', at: 1 }], lane.id)
  await ui.until(() => pane.container.querySelectorAll('.lanes li').length === 1, 'gone once answered')
  machine.setValue('quiz.asks', [], lane.id)
  await ui.until(() => pane.container.querySelectorAll('.lanes li').length === 0, 'none waiting')
})
