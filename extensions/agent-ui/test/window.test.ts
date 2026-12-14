// @vitest-environment happy-dom
// What the agent waits on, in the window drawn whole over a real daemon: each question (ask_user) and form (ask_ui) a
// card in full at the end of the transcript, a line above the composer saying which one the composer answers; answered
// by an option, in words, by keys or a form's submit, from the window or elsewhere (another thread's board, saying
// where); several in order; one withdrawn gone. Answered, each is kept in the deck's History.
import { afterEach, expect, it, vi } from 'vitest'
import { createElement } from 'react'
import { callTool, callTools, mountUi, say, testDaemon, type TestDaemon, type TestWindow, type Turn } from '@superegotools/sdk/testing'
import { defineUiExtension, useThreadCards } from '@superegotools/app/ui'
import { deckScope, type EndedCard, type Json, type ThreadInfo } from '@superegotools/protocol'
import agentUiDaemon from '../src/daemon.ts'
import agentUi from '../src/ui.tsx'
import { ANSWER, type QuestionDetails } from '../src/shared.ts'

const $ = (selector: string) => document.querySelector<HTMLElement>(selector)
const $$ = (selector: string) => [...document.querySelectorAll<HTMLElement>(selector)]
const box = () => $('.composer textarea') as HTMLTextAreaElement
const cards = () => $$('.thread .ask')
const line = () => $('.dock .answering')?.textContent ?? ''
const option = (label: string, within: ParentNode = document) =>
  [...within.querySelectorAll<HTMLButtonElement>('.ask-option')].find((b) => b.querySelector('.ask-option__label')?.textContent === label)

let daemon: TestDaemon | undefined
let ui: TestWindow | undefined
afterEach(async () => { await ui?.unmount(); ui = undefined; await daemon?.close(); daemon = undefined })

const CONTEXT = Array.from({ length: 20 }, (_, i) => `Paragraph ${i + 1} of why it matters: the importer reads each export's dates differently.`).join('\n\n')

/** A thread whose agent runs `model`, sent a message, shown in the window. */
async function asking(model: Turn[]) {
  daemon = await testDaemon({ extensions: [agentUiDaemon], model })
  const thread = await daemon.thread()
  ui = await mountUi({ window: true, machines: [daemon], extensions: [agentUi], select: { thread: thread.id } })
  await daemon.call('thread.send', { thread: thread.id, text: 'go on' })
  return thread
}

/** The thread's deck's History, oldest first. */
const history = async (thread: ThreadInfo) => (await daemon!.call<EndedCard[]>('deck.history', { project: deckScope(thread) })).reverse()

/** What each ask_user call was answered, in order. */
const answers = async (thread: ThreadInfo) =>
  (JSON.parse(await daemon!.transcript(thread.id)) as { model?: { role?: string; details?: unknown }[] }[])
    .map((e) => e.model?.[0]).filter((m) => m?.role === 'toolResult').map((m) => (m!.details as QuestionDetails | undefined)?.answer)

it('asks in the transcript, after all else, with a line above the composer; answered by an option, it stays there answered', async () => {
  const question = `${CONTEXT}\n\nWhich export should the importer read first?`
  const thread = await asking([callTool('ask_user', { question, options: ['Danske', { label: 'Nordea', description: 'The bigger one' }] }, 'q'), say('Nordea first.')])
  await ui!.until(() => cards().length === 1, 'the question in the transcript')
  const card = cards()[0]!
  // A card of agent-ui's: a question, its context the face (Markdown), the question its title.
  expect(card.dataset.card).toBe(`${thread.id}/agent-ui/q`)
  expect(card.querySelector('.ask__label')!.textContent).toBe('Question')
  expect(card.querySelector('.ask__question')!.textContent).toBe('Which export should the importer read first?')
  expect(card.querySelector('.ask__face')!.textContent).toContain('Paragraph 20 of why it matters')
  // The last thing in the thread, after the transcript, its context and all; nothing over it.
  expect(card.closest('.thread__content')!.lastElementChild!.lastElementChild).toBe(card)
  expect(card.textContent).toContain('Paragraph 20 of why it matters')
  expect(card.textContent).toContain('Which export should the importer read first?')
  expect(card.textContent).toContain('The bigger one')
  // Above the composer, one line: the question itself, which the composer answers.
  expect(line()).toBe('Answering:Which export should the importer read first?')
  expect($('.dock')!.textContent).not.toContain('Paragraph')
  expect(box().placeholder).toBe('Or answer in your own words…')
  // Pressed, the line brings the question into view.
  const scrolled = vi.fn()
  card.scrollIntoView = scrolled
  ui!.window!.find('.answering__line')!.click()
  expect(scrolled).toHaveBeenCalledWith({ block: 'start', behavior: 'smooth' })

  option('Nordea', card)!.click()
  await ui!.until(() => !cards().length && !line() && $('.transcript')!.textContent!.includes('Nordea first.'), 'answered, the agent carried on')
  // Answered, it stays where it was asked: drawn once, the answer marked.
  expect($$('.agent-ui-asked')).toHaveLength(1)
  expect($('.agent-ui-asked')!.textContent).toContain('Paragraph 20 of why it matters')
  expect($('.agent-ui-asked .ask-option.is-picked')!.textContent).toContain('Nordea')
  expect(box().placeholder).not.toBe('Or answer in your own words…')
  // And in the deck's History, as it was.
  expect(await history(thread)).toMatchObject([{
    key: `${thread.id}/agent-ui/q`, how: 'answered', answer: { option: 1, label: 'Nordea' }, kind: 'Question', tone: 'ask',
    title: 'Which export should the importer read first?', face: [{ type: 'markdown', text: CONTEXT }], options: [{ label: 'Danske' }, { label: 'Nordea', description: 'The bigger one' }],
  }])
})

it('takes an answer in words, a number for an option, ⌃1–⌃9, and ↑ then ⏎', async () => {
  const ask = (id: string) => callTool('ask_user', { question: `Question ${id}?`, options: ['red', 'green', 'blue'] }, id)
  const thread = await asking([ask('a'), ask('b'), ask('c'), ask('d'), say('Done.')])
  const next = (id: string) => ui!.until(() => line().includes(`Question ${id}?`), `question ${id}`)
  await next('a')
  await ui!.type('.composer textarea', 'purple, please')
  await ui!.key('enter')
  await next('b')
  await ui!.type('.composer textarea', '2')
  await ui!.key('enter')
  await next('c')
  box().focus()
  await ui!.key('choice+3')
  await next('d')
  // ↑ from the empty box highlights the last option, on the card in the transcript; ⏎ picks it.
  box().focus()
  await ui!.key('up')
  await ui!.key('up')
  expect($('.ask .ask-option.is-active')?.textContent).toContain('green')
  await ui!.key('enter')
  await ui!.until(() => $('.transcript')!.textContent!.includes('Done.'), 'all answered')
  expect(await answers(thread)).toEqual(['purple, please', 'green', 'blue', 'green'])
  expect((await history(thread)).map((c) => c.answer)).toEqual([{ text: 'purple, please' }, { text: '2' }, { option: 2, label: 'blue' }, { option: 1, label: 'green' }])
})

it('stacks several in the order asked, the composer answering the oldest; a form is answered by its submit', async () => {
  const blocks: Json[] = [{ type: 'choice', id: 'layout', label: 'Layout', options: [{ label: 'Grid', value: 'grid' }, { label: 'List', value: 'list' }] }, { type: 'text', id: 'name', label: 'Name' }]
  const thread = await asking([
    callTools(
      { name: 'ask_user', id: 'a', args: { question: 'First?', options: ['yes', 'no'] } },
      { name: 'ask_ui', id: 'f', args: { title: 'Pick a layout', blocks, submit: 'Use it' } },
      { name: 'ask_user', id: 'c', args: { question: 'Third?', options: ['yes', 'no'] } },
    ),
    say('All set.'),
  ])
  await ui!.until(() => cards().length === 3, 'three waiting')
  expect(cards().map((c) => c.querySelector('.ask__place')?.textContent)).toEqual(['1 of 3', '2 of 3', '3 of 3'])
  expect(cards()[0]!.textContent).toContain('First?')
  expect(cards()[1]!.querySelector('.ask__question')!.textContent).toBe('Pick a layout')
  expect(cards()[1]!.dataset.card).toBe(`${thread.id}/agent-ui/f`)
  expect(line()).toBe('Answering:First?1 of 3')
  // Only the one the composer answers shows its keys; any can be answered by a click.
  expect(cards()[0]!.querySelector('.ask-option__key')!.textContent).not.toBe('')
  expect(cards()[2]!.querySelector('.ask-option__key')!.textContent).toBe('')
  await ui!.type('.composer textarea', 'yes')
  cards()[2]!.querySelector<HTMLButtonElement>('.ask-other')!.click()
  await ui!.until(() => line().includes('Third?3 of 3'), 'answering the third')
  expect(document.activeElement).toBe(box())
  expect(box().value).toBe('')
  await ui!.type('.composer textarea', 'Only on Fridays')
  await ui!.key('enter')
  await ui!.until(() => cards().length === 2 && line() === 'Answering:First?1 of 2', 'the third answered')
  expect((await history(thread)).find((c) => c.key.endsWith('/c'))?.answer).toEqual({ text: 'Only on Fridays' })
  expect(box().value).toBe('yes')
  await ui!.key('enter')
  await ui!.until(() => cards().length === 1 && line() === 'Answering:Pick a layout', 'the form next')
  const form = cards()[0]!
  ;[...form.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === 'List')!.click()
  await ui!.settle()
  ;[...form.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === 'Use it')!.click()
  await ui!.until(() => !cards().length && $('.transcript')!.textContent!.includes('All set.'), 'the form answered')
  expect(await daemon!.transcript(thread.id)).toContain(JSON.stringify(JSON.stringify({ values: { layout: 'list', name: '' }, button: 'submit' })).slice(1, -1))
  // Answered, the form stays locked on its answer where it was asked.
  expect($('.agent-ui-blocks.is-answered')!.textContent).toContain('Pick a layout')
  // Kept in History as the agent's form, with what was in it and the button pressed.
  expect((await history(thread)).find((c) => c.key.endsWith('/f'))).toMatchObject({
    how: 'answered', title: 'Pick a layout', face: blocks, form: { submit: 'Use it' },
    answer: { values: { layout: 'list', name: '' }, button: 'submit', label: 'Use it' },
  })
})

it('goes when withdrawn, or answered from elsewhere', async () => {
  const thread = await asking([callTool('ask_user', { question: 'Elsewhere?', options: ['yes'] }, 'x'), callTool('ask_user', { question: 'Stopped?' }, 'y'), say('Never.')])
  await ui!.until(() => line().includes('Elsewhere?'), 'the first question')
  // Answered from another window or the CLI (`agent-ui.answer`): gone here too.
  await daemon!.dispatch(ANSWER, { id: 'x', text: 'yes' })
  await ui!.until(() => line().includes('Stopped?') && cards().length === 1 && box().placeholder === 'Your answer…', 'the next question')
  expect($('.agent-ui-asked .ask-option.is-picked')!.textContent).toContain('yes')
  await daemon!.call('thread.stop', { thread: thread.id })
  await ui!.until(() => !cards().length && !line() && box().placeholder !== 'Your answer…', 'withdrawn: gone')
  await ui!.until(() => $$('.agent-ui-asked').some((el) => el.textContent!.includes('Stopped?') && el.textContent!.includes('aborted')), 'the call says it was stopped')
  // Neither was answered here: nothing in History.
  expect(await history(thread)).toEqual([])
})

/** A board in a pane: another thread's cards (`useThreadCards`), answered there, saying where. */
const board = (thread: string) => defineUiExtension({
  name: 'board',
  setup(superego) {
    superego.pane('board', {
      title: 'Board',
      component: ({ machine }) => createElement('ul', null, useThreadCards(machine.id, thread).map((card) => createElement('li', { key: card.id, 'data-card': card.id },
        card.title,
        createElement('button', { onClick: () => void card.pick?.(0, { where: 'on [the board](thread:b)' }) }, 'First'),
        createElement('button', { onClick: () => void card.reply?.send('Neither', { where: 'on [the board](thread:b)' }) }, 'Say')))),
    })
  },
})

it("is answered from another thread's board, saying where, by an option or in words", async () => {
  daemon = await testDaemon({ extensions: [agentUiDaemon], model: [
    callTool('ask_user', { question: 'Which one?', options: ['Left', 'Right'] }, 'p'), callTool('ask_user', { question: 'And then?' }, 'w'), say('Thanks.'),
  ] })
  const thread = await daemon.thread()
  ui = await mountUi({ machines: [daemon], extensions: [agentUi, board(thread.id)] })
  const pane = await ui.render({ pane: { kind: 'board' }, thread: thread.id })
  await daemon.call('thread.send', { thread: thread.id, text: 'go on' })
  await ui.until(() => pane.text().includes('Which one?'), 'the question on the board')
  await pane.click('First')
  await ui.until(() => pane.text().includes('And then?'), 'the next')
  await pane.click('Say')
  await ui.until(async () => (await history(thread)).length === 2, 'both answered')
  const where = 'on [the board](thread:b)'
  expect((await history(thread)).map((c) => c.answer)).toEqual([{ option: 0, label: 'Left', from: where }, { text: 'Neither', from: where }])
  // The agent's calls keep where too.
  const details = (JSON.parse(await daemon.transcript(thread.id)) as { model?: { role?: string; details?: unknown }[] }[])
    .map((e) => e.model?.[0]).filter((m) => m?.role === 'toolResult').map((m) => m!.details as QuestionDetails)
  expect(details.map((d) => [d.answer, d.from])).toEqual([['Left', { where }], ['Neither', { where }]])
})
