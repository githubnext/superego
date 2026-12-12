// @vitest-environment happy-dom
// Extensions' cards (`superego.cards`): those that wait drawn at the thread's end with the asks, by when they were made,
// the composer answering the oldest; their face as blocks, their kind and actions on the card. Answering one ends it on
// the deck (kept in History whole), an action that `ends` too, a reply to one that doesn't wait never; ended, it's gone
// at its version. Any thread's (`useThreadCards`) and a project's (`useProjectCards`): Later until a new version.
import { afterEach, expect, it } from 'vitest'
import { createElement } from 'react'
import type { Json } from '@superegotools/protocol'
import { defineUiExtension, type Ask, type Card } from '../src/renderer/extension-api.ts'
import { useProjectCards, useThreadCards, type DeckCard } from '../src/renderer/cards.tsx'
import { useValue } from '../src/renderer/client.ts'
import { fakeMachine, mountUi, testThread, type TestWindow } from '../../sdk/src/testing.ts'

const $ = (selector: string) => document.querySelector<HTMLElement>(selector)
const $$ = (selector: string) => [...document.querySelectorAll<HTMLElement>(selector)]
const box = () => $('.composer textarea') as HTMLTextAreaElement
const shown = () => $$('.thread .ask')
const line = () => $('.dock .answering')?.textContent ?? ''
const option = (label: string, within: ParentNode = document) =>
  [...within.querySelectorAll<HTMLButtonElement>('.ask-option')].find((b) => b.querySelector('.ask-option__label')?.textContent === label)
const button = (label: string, within: ParentNode = document) =>
  [...within.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === label)

let ui: TestWindow | undefined
afterEach(async () => { await ui?.unmount(); ui = undefined })

const thread = testThread({ id: '1' })
/** What a card's extension heard, in order. */
type Said = string[]
type Spec = { key: string; at: number; version?: string; waits?: boolean; aside?: boolean; options?: boolean; reply?: boolean; actions?: boolean; kind?: string }

/** Cards from what its live value says, per thread; each answer and action said into `said`. */
const carding = (said: Said, name = 'quiz') => defineUiExtension({
  name,
  setup(superego) {
    superego.cards(({ machine, thread }) => (useValue<Spec[]>(machine, `${name}.cards`, { scope: thread.id }) ?? []).map((c): Card => ({
      key: c.key, version: c.version ?? '1', at: c.at, kind: c.kind ?? 'Question', tone: 'ask', title: `${c.key}?`,
      face: [{ type: 'markdown', text: `About **${c.key}**.` }, { type: 'kv', items: [{ label: 'Branch', value: 'main' }] }],
      ...(c.waits ? { waits: true } : {}), ...(c.aside ? { aside: true } : {}),
      ...(c.options !== false ? { options: [{ label: 'Yes' }, { label: 'No' }], pick: async (index) => { said.push(`${c.key}: pick ${index}`) } } : {}),
      ...(c.reply !== false ? { reply: { placeholder: `Or tell ${c.key}…`, send: async (text) => { said.push(`${c.key}: ${text}`) } } } : {}),
      ...(c.actions ? {
        actions: [
          { id: 'look', label: 'Look', run: async () => { said.push(`${c.key}: look`) } },
          { id: 'ship', label: 'Ship it', primary: true, ends: true, run: async () => { said.push(`${c.key}: ship`) } },
        ],
      } : {}),
    })))
  },
})

/** Asks as the asks test makes them, to stand among the cards. */
const asking = (said: Said) => defineUiExtension({
  name: 'asker',
  setup(superego) {
    superego.asks(({ machine }) => (useValue<{ id: string; at: number }[]>(machine, 'asker.asks') ?? []).map((a): Ask => ({
      id: a.id, at: a.at, question: `${a.id}?`, options: [{ label: 'red' }, { label: 'green' }],
      pick: async (index) => { said.push(`${a.id}: pick ${index}`) },
      reply: { placeholder: 'Or tell asker…', send: async (text) => { said.push(`${a.id}: ${text}`) } },
    })))
  },
})

const scope = `thread-${thread.id}`

it("draws a thread's waiting cards with its asks, oldest first, the composer answering the oldest, and ends each answered", async () => {
  const said: Said = []
  const machine = fakeMachine({ threads: [thread], values: {
    'quiz.cards': { 1: [{ key: 'b', at: 2, waits: true }, { key: 'proof', at: 0 }, { key: 'd', at: 4, waits: true, kind: 'Decision', options: false, reply: false, actions: true }] },
    'asker.asks': [{ id: 'a', at: 1 }, { id: 'c', at: 3 }],
  } })
  ui = await mountUi({ window: true, extensions: [carding(said), asking(said)], machines: [machine], select: { thread: thread.id } })
  await ui.until(() => shown().length === 4, 'two asks and two waiting cards')
  // The one that doesn't wait isn't drawn in the thread.
  expect(shown().map((c) => c.dataset.ask)).toEqual(['a', 'b', 'c', 'd'])
  expect(shown().map((c) => c.querySelector('.ask__place')?.textContent)).toEqual(['1 of 4', '2 of 4', '3 of 4', '4 of 4'])
  const [, b, , d] = shown()
  expect(b!.dataset.card).toBe('1/quiz/b')
  expect(b!.querySelector('.ask__label')!.textContent).toContain('Question')
  expect(d!.querySelector('.ask__label')!.textContent).toContain('Decision')
  expect(b!.querySelector('.ask__question')!.textContent).toBe('b?')
  // Its face, as blocks.
  expect(b!.querySelector('.ask__face')!.textContent).toContain('About b.')
  expect(b!.querySelector('.ask__face')!.textContent).toContain('Branch')
  expect(line()).toBe('Answering:a?1 of 4')

  // The ask first, by its key; then the card, the composer's now: by words, ending it answered.
  box().focus()
  await ui.key('choice+2')
  await ui.until(() => said.length === 1, 'the ask answered')
  machine.setValue('asker.asks', [{ id: 'c', at: 3 }])
  await ui.until(() => line() === 'Answering:b?1 of 3', 'the card next')
  expect(box().placeholder).toBe('Or tell b…')
  await ui.type('.composer textarea', 'not yet')
  await ui.key('enter')
  await ui.until(() => machine.deck(scope).history.length === 1, 'ended')
  expect(said).toEqual(['a: pick 1', 'b: not yet'])
  expect(machine.deck(scope).history[0]).toMatchObject({
    key: '1/quiz/b', how: 'answered', answer: { text: 'not yet' }, kind: 'Question', title: 'b?', thread: '1', extension: 'quiz',
    face: [{ type: 'markdown', text: 'About **b**.' }, { type: 'kv', items: [{ label: 'Branch', value: 'main' }] }],
  })
  // Ended at its version: gone, though its extension still shows it.
  await ui.until(() => shown().length === 2 && !shown().some((c) => c.dataset.ask === 'b'), 'gone')

  // Picked from its card: answered, with the option.
  machine.setValue('quiz.cards', [{ key: 'b', at: 2, waits: true }, { key: 'd', at: 4, waits: true, kind: 'Decision', options: false, reply: false, actions: true }, { key: 'e', at: 5, waits: true }], '1')
  // A new version of the one ended would show again; this one's the same, so it doesn't.
  await ui.until(() => shown().length === 3, 'e drawn')
  expect(shown().map((c) => c.dataset.ask)).toEqual(['c', 'd', 'e'])
  option('No', shown()[2])!.click()
  await ui.until(() => machine.deck(scope).history.length === 2, 'picked')
  expect(machine.deck(scope).history[1]).toMatchObject({ key: '1/quiz/e', how: 'answered', answer: { option: 1, label: 'No' } })

  // Its actions: one that doesn't end leaves it be; one that ends ends it, as done.
  button('Look', shown()[1])!.click()
  await ui.until(() => said.includes('d: look'), 'looked')
  expect(machine.deck(scope).history).toHaveLength(2)
  // Without a reply, what's typed for it is refused, saying so; nothing's sent.
  machine.setValue('asker.asks', [])
  await ui.until(() => line().startsWith('Answering:d?'), 'd answered by the composer')
  await ui.type('.composer textarea', 'words')
  await ui.key('enter')
  await ui.until(() => Boolean($('.composer__error')), 'refused')
  expect($('.composer__error')!.textContent).toContain('Decision takes no answer in words')
  button('Ship it', shown().find((c) => c.dataset.ask === 'd'))!.click()
  await ui.until(() => machine.deck(scope).history.length === 3, 'shipped')
  expect(machine.deck(scope).history[2]).toMatchObject({ key: '1/quiz/d', how: 'done' })
  expect(said.slice(-2)).toEqual(['d: look', 'd: ship'])
  // History, newest first, as the deck answers it.
  expect((await machine.call('deck.history', { project: scope }) as { key: string }[]).map((c) => c.key)).toEqual(['1/quiz/d', '1/quiz/e', '1/quiz/b'])
})

it("passes an aside card by: its card answers it, the composer the next", async () => {
  const said: Said = []
  const machine = fakeMachine({ threads: [thread], values: { 'quiz.cards': { 1: [{ key: 'decide', at: 1, waits: true, aside: true }, { key: 'q', at: 2, waits: true }] } } })
  ui = await mountUi({ window: true, extensions: [carding(said)], machines: [machine], select: { thread: thread.id } })
  await ui.until(() => shown().length === 2, 'both')
  expect(line()).toBe('Answering:q?')
  expect(shown()[0]!.querySelector('.ask-option__key')!.textContent).toBe('')
  await ui.type('.composer textarea', 'sure')
  await ui.key('enter')
  await ui.until(() => said.length === 1, 'said')
  expect(said).toEqual(['q: sure'])
})

/** A pane drawing a thread's cards (`useThreadCards`) or a project's (`useProjectCards`), with buttons to work them. */
const deckPane = (project?: string) => defineUiExtension({
  name: 'board',
  setup(superego) {
    const row = (card: DeckCard, later: boolean) => createElement('li', { key: card.id, 'data-card': card.id, 'data-later': String(later) },
      `${card.thread}:${card.key}@${card.version}`,
      createElement('button', { onClick: () => void card.putOff() }, 'Later'),
      createElement('button', { onClick: () => void card.dismiss() }, 'Dismiss'),
      createElement('button', { onClick: () => void card.reply?.send('a reply', { where: 'on the board' }) }, 'Reply'))
    superego.pane('cards', {
      title: 'Cards',
      component: ({ machine }) => {
        if (project) {
          const { open, later } = useProjectCards(project)
          return createElement('ul', { className: 'cards' }, [...open.map((c) => row(c, false)), ...later.map((c) => row(c, true))])
        }
        return createElement('ul', { className: 'cards' }, useThreadCards(machine.id, '2').map((c) => row(c, Boolean(c.later))))
      },
    })
  },
})
const rows = (container: HTMLElement) => [...container.querySelectorAll<HTMLElement>('.cards li')].map((li) => `${li.firstChild!.textContent}${li.dataset.later === 'true' ? ' (later)' : ''}`)

it("gives any thread's cards (useThreadCards): a reply to one that doesn't wait leaves it be, Dismiss ends it", async () => {
  const said: Said = []
  const lane = testThread({ id: '2', title: 'Lane' })
  const machine = fakeMachine({ threads: [thread, lane], values: { 'quiz.cards': { 2: [{ key: 'proof', at: 1, kind: 'Proof' }, { key: 'q', at: 2, waits: true }] } } })
  ui = await mountUi({ extensions: [carding(said), deckPane()], machines: [machine] })
  const pane = await ui.render({ pane: { kind: 'cards' }, thread: thread.id })
  await ui.until(() => rows(pane.container).length === 2, "the lane's cards")
  expect(rows(pane.container)).toEqual(['2:proof@1', '2:q@1'])
  await pane.click('.cards li[data-card="2/quiz/proof"] button:nth-of-type(3)')
  await ui.until(() => said.length === 1, 'replied')
  expect(said).toEqual(['proof: a reply'])
  expect(machine.deck('thread-2').history).toEqual([])
  // A reply to one that waits answers it.
  await pane.click('.cards li[data-card="2/quiz/q"] button:nth-of-type(3)')
  await ui.until(() => machine.deck('thread-2').history.length === 1, 'answered')
  expect(machine.deck('thread-2').history[0]).toMatchObject({ key: '2/quiz/q', how: 'answered', answer: { text: 'a reply', from: 'on the board' } })
  await ui.until(() => rows(pane.container).length === 1, 'gone once ended')
  await pane.click('.cards li[data-card="2/quiz/proof"] button:nth-of-type(2)')
  await ui.until(() => rows(pane.container).length === 0, 'dismissed')
  expect(machine.deck('thread-2').history[1]).toMatchObject({ key: '2/quiz/proof', how: 'dismissed' })
  // Brought back: shown again.
  await machine.call('deck.reopen', { project: 'thread-2', key: '2/quiz/proof' })
  await ui.until(() => rows(pane.container).length === 1, 'back')
})

it("gives a project's cards across its threads and machines (useProjectCards), Later until a new version", async () => {
  const said: Said = []
  const project = { root: '/work', name: 'work', id: 'p1' }
  const here = testThread({ id: '1', project })
  const away = testThread({ id: '9', project })
  const other = testThread({ id: '3', project: { root: '/else', name: 'else', id: 'p2' } })
  const archived = testThread({ id: '4', project, archived: true })
  const card = (key: string, at: number, version = '1') => ({ key, at, version })
  const local = fakeMachine({ threads: [here, other, archived], values: { 'quiz.cards': { 1: [card('one', 3)], 3: [card('elsewhere', 1)], 4: [card('archived', 1)] } } })
  const remote = fakeMachine({ id: 'box', threads: [away], values: { 'quiz.cards': { 9: [card('two', 2), card('three', 4)] } } })
  ui = await mountUi({ extensions: [carding(said), deckPane('p1')], machines: [local, remote] })
  const pane = await ui.render({ pane: { kind: 'cards' }, thread: here.id })
  await ui.until(() => rows(pane.container).length === 3, "both threads' cards")
  expect(rows(pane.container)).toEqual(['9:two@1', '1:one@1', '9:three@1'])

  // Later: kept by the deck of the card's machine.
  await pane.click('.cards li[data-card="9/quiz/two"] button:nth-of-type(1)')
  await ui.until(() => rows(pane.container).includes('9:two@1 (later)'), 'put off')
  expect(remote.calls).toContainEqual({ method: 'deck.later', params: { project: 'p1', key: '9/quiz/two', version: '1' } })
  expect(local.calls.some((c) => c.method === 'deck.later')).toBe(false)
  expect(rows(pane.container)).toEqual(['1:one@1', '9:three@1', '9:two@1 (later)'])
  // A new version: back.
  remote.setValue('quiz.cards', [card('two', 2, '2'), card('three', 4)], '9')
  await ui.until(() => rows(pane.container)[0] === '9:two@2', 'back at a new version')
  expect(rows(pane.container)).toEqual(['9:two@2', '1:one@1', '9:three@1'])

  // A thread gone from the project's: its cards too.
  remote.setThreads([])
  await ui.until(() => rows(pane.container).length === 1, 'only here')
  expect(rows(pane.container)).toEqual(['1:one@1'])
})

it('registers cards as each extension says them, and drops them as it stops', async () => {
  const machine = fakeMachine({ threads: [thread], values: { 'quiz.cards': { 1: [{ key: 'x', at: 1, waits: true }] } } })
  ui = await mountUi({ window: true, extensions: [carding([])], machines: [machine], select: { thread: thread.id } })
  expect(ui.registry.cards.map((c) => c.owner.extension)).toEqual(['quiz'])
  await ui.until(() => shown().length === 1 && line() !== '', 'the card')
  machine.setValue('quiz.cards', [] as Json, '1')
  await ui.until(() => !shown().length && !line(), 'gone')
})

it("draws a card whose face is an agent's form (`form`), answered by it; a permission's glyph; one all title", async () => {
  const sent: unknown[] = []
  const formed = defineUiExtension({
    name: 'asker',
    setup(superego) {
      superego.cards(() => [
        {
          key: 'f', version: '1', at: 1, kind: 'Question', tone: 'ask', waits: true, title: 'Pick a layout',
          face: [{ type: 'choice', id: 'layout', options: [{ label: 'Grid', value: 'grid' }, { label: 'List', value: 'list' }] }, { type: 'text', id: 'name' }],
          form: { submit: 'Use it', send: async (reply) => { sent.push(reply) } },
          reply: { placeholder: 'Or say…', send: async () => {} },
        },
        { key: 'p', version: '1', at: 2, kind: 'Permission', tone: 'permission', waits: true, title: 'rm -rf build', face: [], options: [{ label: 'Allow' }, { label: 'Deny' }], safe: 0, pick: async () => {} },
      ])
    },
  })
  const machine = fakeMachine({ threads: [thread] })
  ui = await mountUi({ window: true, extensions: [formed], machines: [machine], select: { thread: thread.id } })
  await ui.until(() => shown().length === 2, 'both')
  const [form, permission] = shown()
  // The agent's form: no action of its own on its buttons, its submit labelled.
  expect(form!.querySelector('.blocks-error')).toBeNull()
  expect(permission!.dataset.tone).toBe('permission')
  expect(permission!.querySelector('.ask__label')!.textContent).toContain('Permission')
  expect(permission!.querySelector('.ask__label .superego-status--permission')).not.toBeNull()
  expect(form!.querySelector('.ask__label .superego-status--question')).not.toBeNull()
  expect(permission!.querySelector('.ask__question')!.textContent).toBe('rm -rf build')
  expect(permission!.querySelector('.ask__face')).toBeNull()
  button('List', form)!.click()
  await ui.settle()
  button('Use it', form)!.click()
  await ui.until(() => machine.deck(scope).history.length === 1, 'answered')
  expect(sent).toEqual([{ values: { layout: 'list', name: '' }, button: 'submit' }])
  expect(machine.deck(scope).history[0]).toMatchObject({
    key: '1/asker/f', how: 'answered', form: { submit: 'Use it' }, answer: { values: { layout: 'list', name: '' }, button: 'submit', label: 'Use it' },
  })
  await ui.until(() => shown().length === 1, 'gone')
  // All title: kept as it is.
  option('Allow', shown()[0])!.click()
  await ui.until(() => machine.deck(scope).history.length === 2, 'allowed')
  expect(machine.deck(scope).history[1]).toMatchObject({ key: '1/asker/p', face: [], tone: 'permission', answer: { option: 0, label: 'Allow' } })
})
