// One question, one ask: a decision is a card of the lead's thread (at the end of the thread, beside the
// conversation; its deck keeps how it was answered) and the board draws the same one; a lane's question and the lead's own are answered on the board as
// their own cards, each thread saying where it was answered. In a real daemon and a whole window (./harness.ts).
import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import type { ThreadInfo } from 'superego'
import { callTool, say } from 'superego/testing'
import { BOARD, decisionAsk, PANE, type Board } from '../shared.ts'
import { leadTest } from './harness.ts'

const t = leadTest()
/** The deck a thread's cards are kept in: its project's, else its own. */
const deckScope = (thread: ThreadInfo) => thread.project?.id ?? `thread-${thread.id}`
const { up, said, showBoard } = t

const $ = (selector: string) => document.querySelector<HTMLElement>(selector)
const $$ = (selector: string) => [...document.querySelectorAll<HTMLElement>(selector)]
/** The board's row asking `text`. */
const row = (text: string) => $$('.lead-board__row').find((r) => r.textContent?.includes(text))
/** The board_ask call in the transcript shown: a line while it's open, the decision answered once it is. */
const asked = () => $('.thread__scroll .lead-ask, .thread__scroll .lead-ask__note')

it("asks a decision once: on the board and on its card in the lead's thread, answered on the board, gone from both", async () => {
  await up({ tickMs: 100 }, [
    callTool('board_ask', { question: 'Context first.\n\nWorth a **sprite**?', options: ['Own sprite', { label: 'Keep the pill', description: 'as now' }] }),
    say('On the board.'), say('Noted.'),
  ])
  const lead = await t.daemon!.thread('Ask', { title: 'Lead' })
  const watched = await t.daemon!.watch<Board>(BOARD, { scope: lead.id })
  await watched.until((b) => b.decisions.length === 1, 'the decision')
  const { id } = watched.value.decisions[0]!
  await showBoard(lead, { window: true })
  await t.window!.dispatch('pane.open', { thread: lead.id, kind: PANE })

  // Its card at the end of the lead's thread: the same question, saying it's on the board too. Beside the
  // conversation: the message box stays the lead's (no "Answering:" line).
  const card = () => $(`.thread__scroll [data-ask="${decisionAsk(id)}"]`)
  await t.window!.until(() => Boolean(card() && row('Worth a sprite?')), 'the card and the board')
  expect(card()!.textContent).toContain('Context first.')
  expect(card()!.textContent).toContain('On the board too')
  // A card: its kind, its title the question in plain words, the rest its face.
  expect(card()!.dataset.card).toBe(`${lead.id}/lead/${decisionAsk(id)}`)
  expect(card()!.querySelector('.ask__label')?.textContent).toBe('Decision')
  expect(card()!.querySelector('.ask__question')?.textContent).toBe('Worth a sprite?')
  expect($('.answering')).toBeNull()
  // Where it was asked, a line: open, on the board and its card below.
  expect(asked()!.textContent).toBe('? Worth a sprite? open, on the board and its card below')

  // Answered on the board: gone from the card, the lead told once, its row saying where.
  $('.lead-board')!.focus()
  await t.window!.key('n')
  await t.window!.key('2')
  t.undo.due()
  await watched.until((b) => b.decisions[0]?.answer?.text === 'Keep the pill', 'answered')
  expect(watched.value.decisions[0]!.answer!.on).toBe('board')
  await t.window!.until(() => !card(), 'the card gone')
  // Answered by its card, from the board: the deck keeps how.
  const history = await t.daemon!.dispatch<{ key: string; how: string; answer?: { option?: number; from?: string } }[]>('deck.history', { project: deckScope(lead) })
  expect(history).toMatchObject([{ key: `${lead.id}/lead/${decisionAsk(id)}`, how: 'answered', answer: { option: 1, from: 'on the board' } }])
  await t.daemon!.until(async () => (await said(lead.id, `Decision ${id}: `)) === 1, 'the lead told once')
  // On ordinary threads the extension isn't the owner. Its relay still carries the human's answer,
  // below the question on a separate line, even when the agent replies to it.
  expect(lead.owner).toBeUndefined()
  await t.window!.until(() => Boolean($('.transcript > .msg--by .msg__bubble')?.textContent?.includes('→ Keep the pill')), 'the board reply visible in full')
  await t.window!.until(() => asked()?.querySelector('.lead-ask__answer')?.textContent === 'Answered on the board: Keep the pill', 'where it was asked, answered')
  expect(asked()!.querySelector('.lead-ask__board')?.textContent).toBe('the board')
  expect(asked()!.querySelector('.ask-option.is-picked')?.textContent).toContain('Keep the pill')
}, 30_000)

it('answers the selected decision in words without sending or losing the thread draft', async () => {
  await up({ tickMs: 100 }, [
    callTool('board_ask', { question: 'Ship today?', options: ['Yes', 'No'] }),
    callTool('board_ask', { question: 'Where should we announce it?', options: ['Blog', 'Newsletter'] }),
    say('On the board.'), say('Noted.'),
  ])
  const lead = await t.daemon!.thread('Ask', { title: 'Lead' })
  const watched = await t.daemon!.watch<Board>(BOARD, { scope: lead.id })
  await watched.until((b) => b.decisions.length === 2, 'both decisions')
  const { id } = watched.value.decisions[1]!
  await showBoard(lead, { window: true })
  const other = () => $(`[data-ask="${decisionAsk(id)}"] .ask-other`)
  const box = () => $('.composer textarea') as HTMLTextAreaElement
  await t.window!.until(() => Boolean(other()), 'second decision')
  await t.window!.type('.composer textarea', 'Message for later')
  other()!.click()
  await t.window!.until(() => box().value === '' && document.activeElement === box(), 'ready to answer')
  await t.window!.key('escape')
  await t.window!.until(() => box().value === 'Message for later', 'cancelled')
  other()!.click()
  await t.window!.until(() => box().value === '', 'answer again')
  await t.window!.type('.composer textarea', 'Release notes')
  await t.window!.key('enter')
  await watched.until((b) => b.decisions[1]?.answer?.text === 'Release notes', 'answered in words')
  expect(watched.value.decisions[1]!.answer?.on).toBe('thread')
  expect(watched.value.decisions[0]!.answer).toBeFalsy()
  await t.daemon!.until(async () => (await said(lead.id, `Decision ${id}: Where should we announce it?\\n→ Release notes`)) === 1, 'the lead told once')
  await t.window!.until(() => !other() && box().value === 'Message for later', 'draft restored')
}, 30_000)

it("answers a decision on its card in the lead's thread: the board shows it answered there", async () => {
  await up({ tickMs: 100 }, [
    callTool('board_plan', { waves: [{ lanes: [{ ref: 'Ship', kind: 'gate' }] }] }),
    callTool('board_ask', { question: 'Ship it?', options: ['Yes', 'Hold'], about: ['Ship'] }),
    say('On the board.'), say('Noted.'),
  ])
  const lead = await t.daemon!.thread('Ask', { title: 'Lead' })
  const watched = await t.daemon!.watch<Board>(BOARD, { scope: lead.id })
  await watched.until((b) => b.decisions.length === 1, 'the decision')
  const { id } = watched.value.decisions[0]!
  await showBoard(lead, { window: true })
  await t.window!.dispatch('pane.open', { thread: lead.id, kind: PANE })
  const card = () => $(`.thread__scroll [data-ask="${decisionAsk(id)}"]`)
  await t.window!.until(() => Boolean(card() && $('[data-key="lane:Ship"] .lead-board__options')), 'the card and the gate asking')

  // Show context on the board goes to its card.
  $('[data-key="lane:Ship"] .lead-board__context')!.click()
  await t.window!.until(() => card()?.classList.contains('is-revealed') ?? false, 'its card lit')

  // Its card's Hold: one answer, on the thread; the board's gate decided, saying where; the lead told.
  ;[...card()!.querySelectorAll<HTMLElement>('.ask-option')].find((b) => b.textContent?.includes('Hold'))!.click()
  await watched.until((b) => b.decisions[0]?.answer?.text === 'Hold', 'answered on its card')
  expect(watched.value.decisions[0]!.answer).toMatchObject({ by: 'user', on: 'thread' })
  await t.daemon!.until(async () => (await said(lead.id, `Decision ${id}: Ship it?\\n→ Hold`)) === 1, 'the lead told')
  await t.window!.until(() => $('[data-key="lane:Ship"]')?.textContent?.includes('✓ You decided Hold in the thread') ?? false, 'the board shows it decided')
  expect($('[data-key="lane:Ship"] .lead-board__options')).toBeNull()
  await t.window!.until(() => !card(), 'the card gone')
  expect(await t.daemon!.dispatch('deck.history', { project: deckScope(lead) })).toMatchObject([{ how: 'answered', answer: { option: 1, label: 'Hold' } }])
  await t.window!.until(() => asked()?.querySelector('.lead-ask__answer')?.textContent === 'Answered here: Hold', 'where it was asked, answered')
  await expect(t.daemon!.dispatch('lead.decide', { id: lead.id, decision: id, text: 'Yes' })).rejects.toThrow('already answered')
}, 30_000)

it("answers a lane's question on the board: the lane says it was answered there, linking back", async () => {
  await up({ tickMs: 100 }, [callTool('ask_user', { question: 'Keep v2 saves loadable?', options: ['Migrate', 'Wipe'] }), say('Ok.'), say('Ok.')])
  const lead = await t.daemon!.thread(undefined, { title: 'Lead' })
  const save = await t.daemon!.call<ThreadInfo>('thread.start', { parent: lead.id, title: 'Save v3', prompt: 'Do the save format' })
  await showBoard(lead, { window: true })
  await t.window!.dispatch('pane.open', { thread: lead.id, kind: PANE })
  await t.window!.until(() => Boolean(row('Keep v2 saves loadable?')), "the lane's question on the board", 10_000)
  $('.lead-board')!.focus()
  await t.window!.key('n')
  await t.window!.key('2')
  t.undo.due()
  await t.daemon!.until(async () => (await t.daemon!.toolCalls(save)).some((c) => c.name === 'ask_user' && c.result?.text.includes('Wipe')), 'the lane answered')

  // In the lane: its question answered, where, and a link back to the lead's thread (its board).
  await t.window!.select({ thread: save.id })
  const answered = () => $('.thread__scroll .agent-ui-asked__from')
  await t.window!.until(() => answered()?.textContent === 'Answered on the board: Wipe', 'answered on the board, in the lane')
  expect(await t.daemon!.transcript(save.id)).toContain(`"from":{"where":"on [the board](thread:${lead.id})"}`)
  expect($('.thread__scroll .ask')).toBeNull()
}, 30_000)

it("draws the lead's own question on the board, answered there as on its card", async () => {
  await up({ tickMs: 100 }, [
    callTool('ask_user', { question: 'Fix the README as well, or only the docs pages?', options: ['Fix both', 'Only the docs'] }),
    say('Fixing both.'),
  ])
  const lead = await t.daemon!.thread('Go', { title: 'Lead' })
  await showBoard(lead, { window: true })
  await t.window!.dispatch('pane.open', { thread: lead.id, kind: PANE })
  const own = () => $$('.lead-board__row.is-loose').find((r) => r.textContent?.includes('Fix the README as well'))
  await t.window!.until(() => Boolean(own()), "the lead's question on the board", 10_000)
  // Asked by the project, by its name: no "lead" on the board.
  expect(own()!.textContent).toContain(`${lead.project.name} asks`)
  expect($('.lead-board__needs')?.textContent).toContain(`${lead.project.name} asks`)
  // Its own: nothing to mention it to.
  expect(own()!.querySelector('.lead-board__mention')).toBeNull()
  own()!.querySelector<HTMLElement>('.lead-board__options button')!.click()
  await t.window!.until(() => t.undo.waiting() > 0, 'picked')
  t.undo.due()
  await t.daemon!.until(async () => (await t.daemon!.toolCalls(lead)).some((c) => c.name === 'ask_user' && c.result?.text === 'The user answered: Fix both'), 'the lead answered')
  await t.window!.until(() => $('.thread__scroll .agent-ui-asked__from')?.textContent === 'Answered on the board: Fix both', 'its row says where')
  await t.window!.until(() => !own(), 'gone from the board')
}, 30_000)

it("won't board_ask about a lane that's asking the user itself: its question is on the board already", async () => {
  await up({ tickMs: 100 }, [
    callTool('ask_user', { question: 'Keep v2 saves loadable?', options: ['Migrate', 'Wipe'] }),
    callTool('board_ask', { question: 'Keep v2 saves?', options: ['Yes', 'No'], about: ['Save v3'] }),
    say('Right.'), say('Ok.'),
  ])
  const lead = await t.daemon!.thread(undefined, { title: 'Lead' })
  const save = await t.daemon!.call<ThreadInfo>('thread.start', { parent: lead.id, title: 'Save v3', prompt: 'Do the save format' })
  await t.daemon!.until(async () => (await t.lanesOf(lead.id)).some((l) => l.id === save.id && l.status.state === 'blocked'), 'the lane asking')
  await t.daemon!.send(lead.id, 'Ask about the saves')
  await t.daemon!.until(async () => (await t.daemon!.toolCalls(lead)).some((c) => c.name === 'board_ask' && c.result), 'board_ask answered')
  const asked = (await t.daemon!.toolCalls(lead)).find((c) => c.name === 'board_ask')!
  expect(asked.result!.isError).toBe(true)
  expect(asked.result!.text).toContain(`[Save v3](thread:${save.id}) waits on the user's answer to its own question, on the board already`)
  expect((await t.daemon!.watch<Board>(BOARD, { scope: lead.id })).value.decisions).toEqual([])
}, 30_000)

it('tells the lead to ask each question once, and to point to the board rather than repeat it', async () => {
  // The prompt as profile.ts gives it (a profile's module runs only in a daemon).
  const prompt = readFileSync(new URL('../profile.ts', import.meta.url), 'utf8')
  expect(prompt).toContain("Ask each question once, in one place. A board_ask is drawn on the board and on a card at the end of this thread,\n  answered in either: don't also write the question out in your message or ask it again with ask_user.")
  expect(prompt).toContain("A lane's question is asked already: don't board_ask it again or repeat it in your message.")
  const lead = readFileSync(new URL('../lead.ts', import.meta.url), 'utf8')
  expect(lead).toContain("'end of your thread, one question answered in either. Don\\'t write the question out again in your message or '")
  await up({ tickMs: 100 }, [callTool('board_ask', { question: 'Ship it?', options: ['Yes', 'No'] }), say('Asked.')])
  const thread = await t.daemon!.thread('Ask', { title: 'Lead' })
  await t.daemon!.until(async () => (await t.daemon!.toolCalls(thread)).some((c) => c.name === 'board_ask' && c.result), 'asked')
  const asked = (await t.daemon!.toolCalls(thread)).find((c) => c.name === 'board_ask')!
  expect(asked.result!.text).toContain("Don't repeat the question in your reply or ask it again: say it's on the board.")
}, 20_000)
