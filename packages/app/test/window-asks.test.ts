// @vitest-environment happy-dom
// Extensions' asks (`superego.asks`): drawn at the thread's end, every extension's by when made, the composer answering
// the oldest; their face as blocks, their kind and actions on them; gone as their extension stops giving them. Any
// thread's (`useThreadAsks`): answered from elsewhere, saying where.
import { afterEach, expect, it } from 'vitest'
import { createElement } from 'react'
import type { Json } from '@superegotools/protocol'
import { defineUiExtension, type Ask } from '../src/renderer/extension-api.ts'
import { useThreadAsks } from '../src/renderer/asks.tsx'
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
/** What an ask's extension heard, in order. */
type Said = string[]
type Spec = { key: string; at: number; aside?: boolean; options?: boolean; reply?: boolean; actions?: boolean; kind?: string }

/** Asks from what its live value says, per thread; each answer and action said into `said`. */
const asking = (said: Said, name = 'quiz') => defineUiExtension({
  name,
  setup(superego) {
    superego.asks(({ machine, thread }) => (useValue<Spec[]>(machine, `${name}.asks`, { scope: thread.id }) ?? []).map((c): Ask => ({
      key: c.key, at: c.at, kind: c.kind ?? 'Question', tone: 'ask', title: `${c.key}?`,
      face: [{ type: 'markdown', text: `About **${c.key}**.` }, { type: 'kv', items: [{ label: 'Branch', value: 'main' }] }],
      ...(c.aside ? { aside: true } : {}),
      ...(c.options !== false ? { options: [{ label: 'Yes' }, { label: 'No' }], pick: async (index, from) => { said.push(`${c.key}: pick ${index}${from ? ` ${from.where}` : ''}`) } } : {}),
      ...(c.reply !== false ? { reply: { placeholder: `Or tell ${c.key}…`, send: async (text, from) => { said.push(`${c.key}: ${text}${from ? ` ${from.where}` : ''}`) } } } : {}),
      ...(c.actions ? { actions: [{ id: 'look', label: 'Look', run: async () => { said.push(`${c.key}: look`) } }] } : {}),
    })))
  },
})

it("draws a thread's asks, every extension's, oldest first, the composer answering the oldest", async () => {
  const said: Said = []
  const machine = fakeMachine({ threads: [thread], values: {
    'quiz.asks': { 1: [{ key: 'b', at: 2 }, { key: 'd', at: 4, kind: 'Decision', reply: false, actions: true }] },
    'asker.asks': { 1: [{ key: 'a', at: 1 }, { key: 'c', at: 3 }] },
  } })
  ui = await mountUi({ window: true, extensions: [asking(said), asking(said, 'asker')], machines: [machine], select: { thread: thread.id } })
  await ui.until(() => shown().length === 4, "two extensions' asks")
  expect(shown().map((c) => c.dataset.ask)).toEqual(['a', 'b', 'c', 'd'])
  expect(shown().map((c) => c.querySelector('.ask__place')?.textContent)).toEqual(['1 of 4', '2 of 4', '3 of 4', '4 of 4'])
  const [, b, , d] = shown()
  expect(b!.querySelector('.ask__label')!.textContent).toContain('Question')
  expect(d!.querySelector('.ask-other')).toBeNull()
  expect(d!.querySelector('.ask__label')!.textContent).toContain('Decision')
  expect(b!.querySelector('.ask__question')!.textContent).toBe('b?')
  // Its face, as blocks.
  expect(b!.querySelector('.ask__face')!.textContent).toContain('About b.')
  expect(b!.querySelector('.ask__face')!.textContent).toContain('Branch')
  expect(line()).toBe('Answering:a?1 of 4')

  // The other extension's first, by its key; gone once it stops giving it; then this one's, the composer's now: by words.
  box().focus()
  await ui.key('choice+2')
  await ui.until(() => said.length === 1, "the other's answered")
  machine.setValue('asker.asks', [{ key: 'c', at: 3 }], '1')
  await ui.until(() => line() === 'Answering:b?1 of 3', 'the next')
  expect(box().placeholder).toBe('Or tell b…')
  await ui.type('.composer textarea', 'not yet')
  await ui.key('enter')
  await ui.until(() => said.length === 2, 'replied')
  expect(said).toEqual(['a: pick 1', 'b: not yet'])

  // Picked from it.
  option('No', shown().find((c) => c.dataset.ask === 'c'))!.click()
  await ui.until(() => said.length === 3, 'picked')
  expect(said[2]).toBe('c: pick 1')

  // Its actions run; without a reply, what's typed for it is refused, saying so; nothing's sent.
  button('Look', shown().find((c) => c.dataset.ask === 'd'))!.click()
  await ui.until(() => said.includes('d: look'), 'looked')
  machine.setValue('asker.asks', [], '1')
  machine.setValue('quiz.asks', [{ key: 'd', at: 4, kind: 'Decision', reply: false, actions: true }], '1')
  await ui.until(() => line().startsWith('Answering:d?'), 'd answered by the composer')
  await ui.type('.composer textarea', 'words')
  await ui.key('enter')
  await ui.until(() => Boolean($('.composer__error')), 'refused')
  expect($('.composer__error')!.textContent).toContain('Decision takes no answer in words')
})

it("passes an aside ask by: it answers itself, the composer the next", async () => {
  const said: Said = []
  const machine = fakeMachine({ threads: [thread], values: { 'quiz.asks': { 1: [{ key: 'decide', at: 1, aside: true }, { key: 'q', at: 2 }] } } })
  ui = await mountUi({ window: true, extensions: [asking(said)], machines: [machine], select: { thread: thread.id } })
  await ui.until(() => shown().length === 2, 'both')
  expect(line()).toBe('Answering:q?')
  expect(shown()[0]!.querySelector('.ask-option__key')!.textContent).toBe('')
  await ui.type('.composer textarea', 'sure')
  await ui.key('enter')
  await ui.until(() => said.length === 1, 'said')
  expect(said).toEqual(['q: sure'])
})

it("gives any thread's asks (useThreadAsks), on any machine, answered from there saying where", async () => {
  const said: Said = []
  const lane = testThread({ id: '2', title: 'Lane' })
  const local = fakeMachine({ threads: [thread, lane], values: { 'quiz.asks': { 2: [{ key: 'q', at: 2 }, { key: 'p', at: 1 }] } } })
  const remote = fakeMachine({ id: 'box', threads: [testThread({ id: '2', title: 'Away' })], values: { 'quiz.asks': { 2: [{ key: 'far', at: 1 }] } } })
  const board = defineUiExtension({
    name: 'board',
    setup(superego) {
      superego.pane('asks', {
        title: 'Asks',
        component: () => createElement('ul', { className: 'asks-pane' }, [...useThreadAsks('local', '2'), ...useThreadAsks('box', '2')].map((a) =>
          createElement('li', { key: `${a.machine}/${a.extension}/${a.key}`, 'data-ask': a.key }, `${a.machine}:${a.thread}:${a.extension}:${a.key}`,
            createElement('button', { onClick: () => void a.reply?.send('a reply', { where: 'on the board' }) }, 'Reply')))),
      })
    },
  })
  ui = await mountUi({ extensions: [asking(said), board], machines: [local, remote] })
  const pane = await ui.render({ pane: { kind: 'asks' }, thread: thread.id })
  const rows = () => [...pane.container.querySelectorAll('.asks-pane li')].map((li) => li.firstChild!.textContent)
  await ui.until(() => rows().length === 3, "the lanes' asks")
  expect(rows()).toEqual(['local:2:quiz:p', 'local:2:quiz:q', 'box:2:quiz:far'])
  await pane.click('.asks-pane li[data-ask="far"] button')
  await ui.until(() => said.length === 1, 'replied')
  expect(said).toEqual(['far: a reply on the board'])
  local.setValue('quiz.asks', [{ key: 'q', at: 2 }], '2')
  await ui.until(() => rows().length === 2, 'gone as its extension stops giving it')
})

it('registers asks as each extension says them, and drops them as it stops', async () => {
  const machine = fakeMachine({ threads: [thread], values: { 'quiz.asks': { 1: [{ key: 'x', at: 1 }] } } })
  ui = await mountUi({ window: true, extensions: [asking([])], machines: [machine], select: { thread: thread.id } })
  expect(ui.registry.asks.map((c) => c.owner.extension)).toEqual(['quiz'])
  await ui.until(() => shown().length === 1 && line() !== '', 'the ask')
  machine.setValue('quiz.asks', [] as Json, '1')
  await ui.until(() => !shown().length && !line(), 'gone')
})

it("draws an ask whose face is an agent's form (`form`), answered by it; a permission's glyph; one all title", async () => {
  const sent: unknown[] = []
  const picked: number[] = []
  const formed = defineUiExtension({
    name: 'asker',
    setup(superego) {
      superego.asks(() => [
        {
          key: 'f', at: 1, kind: 'Question', tone: 'ask', title: 'Pick a layout',
          face: [{ type: 'choice', id: 'layout', options: [{ label: 'Grid', value: 'grid' }, { label: 'List', value: 'list' }] }, { type: 'text', id: 'name' }],
          form: { submit: 'Use it', send: async (reply) => { sent.push(reply) } },
          reply: { placeholder: 'Or say…', send: async () => {} },
        },
        { key: 'p', at: 2, kind: 'Permission', tone: 'permission', title: 'rm -rf build', face: [], options: [{ label: 'Allow' }, { label: 'Deny' }], safe: 0, pick: async (index) => { picked.push(index) } },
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
  await ui.until(() => sent.length === 1, 'answered')
  expect(sent).toEqual([{ values: { layout: 'list', name: '' }, button: 'submit' }])
  option('Allow', permission)!.click()
  await ui.until(() => picked.length === 1, 'allowed')
  expect(picked).toEqual([0])
})
