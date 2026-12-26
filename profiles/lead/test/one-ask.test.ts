// One question, one ask: the board's own is an ask of the lead's thread (at the end of the thread, beside the
// conversation) and the board draws the same one; where it asks for a standing choice, its answer is kept as a decision; a lane's question and the lead's own are answered on the board as their own asks,
// each thread saying where it was answered. In a real daemon and a whole window (./harness.ts).
import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import type { ThreadInfo } from 'superego'
import { callTool, say } from 'superego/testing'
import { BOARD, boardAsk, PANE, type Board } from '../shared.ts'
import { leadTest } from './harness.ts'

const t = leadTest()
const { up, said, showBoard } = t

const $ = (selector: string) => document.querySelector<HTMLElement>(selector)
const $$ = (selector: string) => [...document.querySelectorAll<HTMLElement>(selector)]
/** The board's row asking `text`. */
const row = (text: string) => $$('.lead-board__row').find((r) => r.textContent?.includes(text))
/** The board_ask call in the transcript shown: a line while it's open, the question answered once it is. */
const asked = () => $('.thread__scroll .lead-ask, .thread__scroll .lead-ask__note')

it("asks a question once: on the board and at the end of the lead's thread, answered on the board, gone from both", async () => {
  await up({ tickMs: 100 }, [
    callTool('board_ask', { question: 'Context first.\n\nWorth a **sprite**?', options: ['Own sprite', { label: 'Keep the pill', description: 'as now' }] }),
    say('On the board.'), say('Noted.'),
  ])
  const lead = await t.daemon!.thread('Ask', { title: 'Lead' })
  const watched = await t.daemon!.watch<Board>(BOARD, { scope: lead.id })
  await watched.until((b) => b.asks.length === 1, 'the question')
  const { id } = watched.value.asks[0]!
  await showBoard(lead, { window: true })
  await t.window!.dispatch('pane.open', { thread: lead.id, kind: PANE })

  // At the end of the lead's thread: the same question, saying it's on the board too. Beside the
  // conversation: the message box stays the lead's (no "Answering:" line).
  const ask = () => $(`.thread__scroll [data-ask="${boardAsk(id)}"]`)
  await t.window!.until(() => Boolean(ask() && row('Worth a sprite?')), 'the ask and the board')
  expect(ask()!.textContent).toContain('Context first.')
  expect(ask()!.textContent).toContain('On the board too')
  // Its kind, its title the question in plain words, the rest its face.
  expect(ask()!.querySelector('.ask__label')?.textContent).toBe('Question')
  expect(ask()!.querySelector('.ask__question')?.textContent).toBe('Worth a sprite?')
  expect($('.answering')).toBeNull()
  // Where it was asked, a line: open, on the board and below.
  expect(asked()!.textContent).toBe('? Worth a sprite? open, on the board and below')

  // Answered on the board: gone from the thread's end, the lead told once, its row saying where.
  $('.lead-board')!.focus()
  await t.window!.key('n')
  await t.window!.key('2')
  t.undo.due()
  await watched.until((b) => b.asks[0]?.answer?.text === 'Keep the pill', 'answered')
  expect(watched.value.asks[0]!.answer!.on).toBe('board')
  await t.window!.until(() => !ask(), 'the ask gone')
  await t.daemon!.waitFor(lead.id, async () => (await said(lead.id, `Answered: Context first.`)) === 1, 'the lead told once')
  // On ordinary threads the extension isn't the owner. Its relay still carries the human's answer,
  // below the question on a separate line, even when the agent replies to it.
  expect(lead.owner).toBeUndefined()
  await t.window!.until(() => Boolean($('.transcript > .msg--by .msg__bubble')?.textContent?.includes('→ Keep the pill')), 'the board reply visible in full')
  await t.window!.until(() => asked()?.querySelector('.lead-ask__answer')?.textContent === 'Answered on the board: Keep the pill', 'where it was asked, answered')
  expect(asked()!.querySelector('.lead-ask__board')?.textContent).toBe('the board')
  expect(asked()!.querySelector('.ask-option.is-picked')?.textContent).toContain('Keep the pill')
}, 30_000)

it('answers the selected question in words without sending or losing the thread draft', async () => {
  await up({ tickMs: 100 }, [
    callTool('board_ask', { question: 'Ship today?', options: ['Yes', 'No'] }),
    callTool('board_ask', { question: 'Where should we announce it?', options: ['Blog', 'Newsletter'] }),
    say('On the board.'), say('Noted.'),
  ])
  const lead = await t.daemon!.thread('Ask', { title: 'Lead' })
  const watched = await t.daemon!.watch<Board>(BOARD, { scope: lead.id })
  await watched.until((b) => b.asks.length === 2, 'both questions')
  const { id } = watched.value.asks[1]!
  await showBoard(lead, { window: true })
  const other = () => $(`[data-ask="${boardAsk(id)}"] .ask-other`)
  const box = () => $('.composer textarea') as HTMLTextAreaElement
  await t.window!.until(() => Boolean(other()), 'second question')
  await t.window!.type('.composer textarea', 'Message for later')
  other()!.click()
  await t.window!.until(() => box().value === '' && document.activeElement === box(), 'ready to answer')
  await t.window!.key('escape')
  await t.window!.until(() => box().value === 'Message for later', 'cancelled')
  other()!.click()
  await t.window!.until(() => box().value === '', 'answer again')
  await t.window!.type('.composer textarea', 'Release notes')
  await t.window!.key('enter')
  await watched.until((b) => b.asks[1]?.answer?.text === 'Release notes', 'answered in words')
  expect(watched.value.asks[1]!.answer?.on).toBe('thread')
  expect(watched.value.asks[0]!.answer).toBeFalsy()
  await t.daemon!.waitFor(lead.id, async () => (await said(lead.id, `Answered: Where should we announce it?\\n→ Release notes`)) === 1, 'the lead told once')
  await t.window!.until(() => !other() && box().value === 'Message for later', 'draft restored')
}, 30_000)

it("answers a gate's question in the lead's thread: the board shows it answered there, and nothing's decided", async () => {
  await up({ tickMs: 100 }, [
    callTool('board_plan', { waves: [{ lanes: [{ ref: 'Ship', kind: 'gate' }] }] }),
    callTool('board_ask', { question: 'Ship it?', options: ['Yes', 'Hold'], about: ['Ship'] }),
    say('On the board.'), say('Noted.'),
  ])
  const lead = await t.daemon!.thread('Ask', { title: 'Lead' })
  const watched = await t.daemon!.watch<Board>(BOARD, { scope: lead.id })
  await watched.until((b) => b.asks.length === 1, 'the question')
  const { id } = watched.value.asks[0]!
  await showBoard(lead, { window: true })
  await t.window!.dispatch('pane.open', { thread: lead.id, kind: PANE })
  const ask = () => $(`.thread__scroll [data-ask="${boardAsk(id)}"]`)
  await t.window!.until(() => Boolean(ask() && $('[data-key="lane:Ship"] .lead-board__options')), 'the ask and the gate asking')

  // Show context on the board goes to it in the thread.
  $('[data-key="lane:Ship"] .lead-board__context')!.click()
  await t.window!.until(() => ask()?.classList.contains('is-revealed') ?? false, 'it lit')

  // Its Hold: one answer, on the thread; the board's gate decided, saying where; the lead told.
  ;[...ask()!.querySelectorAll<HTMLElement>('.ask-option')].find((b) => b.textContent?.includes('Hold'))!.click()
  await watched.until((b) => b.asks[0]?.answer?.text === 'Hold', 'answered in the thread')
  expect(watched.value.asks[0]!.answer).toMatchObject({ by: 'user', on: 'thread' })
  await t.daemon!.waitFor(lead.id, async () => (await said(lead.id, `Answered: Ship it?\\n→ Hold`)) === 1, 'the lead told')
  await t.window!.until(() => $('[data-key="lane:Ship"]')?.textContent?.includes('✓ You answered Hold in the thread') ?? false, 'the board shows it decided')
  expect($('[data-key="lane:Ship"] .lead-board__options')).toBeNull()
  await t.window!.until(() => !ask(), 'the ask gone')
  await t.window!.until(() => asked()?.querySelector('.lead-ask__answer')?.textContent === 'Answered here: Hold', 'where it was asked, answered')
  await expect(t.daemon!.dispatch('lead.decide', { id: lead.id, decision: id, text: 'Yes' })).rejects.toThrow('answered already')
  expect(await t.daemon!.dispatch('decisions.list', { thread: lead.id })).toEqual([])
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
  await t.daemon!.waitFor(save, async () => (await t.daemon!.toolCalls(save)).some((c) => c.name === 'ask_user' && c.result?.text.includes('Wipe')), 'the lane answered')

  // In the lane: its question answered, where, and a link back to the lead's thread (its board).
  await t.window!.select({ thread: save.id })
  const answered = () => $('.thread__scroll .agent-ui-asked__from')
  await t.window!.until(() => answered()?.textContent === 'Answered on the board: Wipe', 'answered on the board, in the lane')
  expect(await t.daemon!.transcript(save.id)).toContain(`"from":{"where":"on [the board](thread:${lead.id})"}`)
  expect($('.thread__scroll .ask')).toBeNull()
}, 30_000)

it("draws the lead's own question on the board, answered there as in its thread", async () => {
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
  await t.daemon!.waitFor(lead, async () => (await t.daemon!.toolCalls(lead)).some((c) => c.name === 'ask_user' && c.result?.text === 'The user answered: Fix both'), 'the lead answered')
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
  await t.daemon!.waitFor(lead, async () => (await t.daemon!.toolCalls(lead)).some((c) => c.name === 'board_ask' && c.result), 'board_ask answered')
  const asked = (await t.daemon!.toolCalls(lead)).find((c) => c.name === 'board_ask')!
  expect(asked.result!.isError).toBe(true)
  expect(asked.result!.text).toContain(`[Save v3](thread:${save.id}) waits on the user's answer to its own question, on the board already`)
  expect((await t.daemon!.watch<Board>(BOARD, { scope: lead.id })).value.asks).toEqual([])
}, 30_000)

it('tells the lead to ask each question once, and to point to the board rather than repeat it', async () => {
  // The prompt as profile.ts gives it (a profile's module runs only in a daemon).
  const prompt = readFileSync(new URL('../profile.ts', import.meta.url), 'utf8').replace(/\s+/g, ' ')
  expect(prompt).toContain("Ask once, in one place: don't repeat it in your message, say it's on the board")
  expect(prompt).toContain("Lanes' questions, stalls and failures are on the board already (you're told when answered there): don't ask them again.")
  const boardTools = readFileSync(new URL('../board-tools.ts', import.meta.url), 'utf8')
  expect(boardTools).toContain("'Ask the user a question on the board and at the end of this thread")
  expect(boardTools).toContain("refused while one waits on its own question.")
  await up({ tickMs: 100 }, [callTool('board_ask', { question: 'Ship it?', options: ['Yes', 'No'] }), say('Asked.')])
  const thread = await t.daemon!.thread('Ask', { title: 'Lead' })
  await t.daemon!.waitFor(thread, async () => (await t.daemon!.toolCalls(thread)).some((c) => c.name === 'board_ask' && c.result), 'asked')
  const asked = (await t.daemon!.toolCalls(thread)).find((c) => c.name === 'board_ask')!
  expect(asked.result!.text).toContain("Don't repeat the question in your reply or ask it again: say it's on the board.")
}, 20_000)

it('keeps the answer to a question that asks for a standing choice as the user’s decision, and never a gate’s OK', async () => {
  await up({ tickMs: 100 }, [
    callTool('board_plan', { waves: [{ lanes: [{ ref: 'Ship', kind: 'gate' }] }] }),
    callTool('board_ask', { question: 'Push it?', options: ['Yes'], about: ['Ship'], decision: { weight: 'notable' } }),
    callTool('board_ask', { question: 'Whose name goes on pull requests?', options: ['Mine', 'The bot’s'], decision: { weight: 'direction' } }),
    say('On the board.'), say('Noted.'),
  ])
  const lead = await t.daemon!.thread('Ask', { title: 'Lead' })
  const watched = await t.daemon!.watch<Board>(BOARD, { scope: lead.id })
  await watched.until((b) => b.asks.length === 1, 'the question')
  const gate = (await t.daemon!.toolCalls(lead)).find((c) => c.name === 'board_ask')!
  expect(gate.result).toMatchObject({ isError: true, text: expect.stringContaining("A gate's OK is a go-ahead") })
  // Nothing's numbered while it waits.
  expect(await t.daemon!.dispatch('decisions.list', { thread: lead.id })).toEqual([])
  await t.daemon!.dispatch('lead.decide', { id: lead.id, decision: watched.value.asks[0]!.id, text: 'Mine', on: 'board' })
  await t.daemon!.waitFor(lead.id, async () => (await said(lead.id, 'Answered: Whose name goes on pull requests?\\n→ Mine (kept as D1)')) === 1, 'the lead told')
  expect(await t.daemon!.dispatch('decisions.list', { thread: lead.id })).toMatchObject([{ name: 'D1', by: 'user', weight: 'direction', choice: 'Whose name goes on pull requests?', answer: 'Mine', madeBy: 'Lead' }])
  await watched.until((b) => b.asks[0]?.name === 'D1', 'drawn with its number')
  // Changed since: the board says what stands instead.
  await t.daemon!.dispatch('decisions.change', { id: 'D1', text: 'The bot’s after all' })
  await t.daemon!.send(lead.id, 'And?')
  await watched.until((b) => b.asks[0]?.now?.name === 'D2', 'what stands now')
}, 30_000)
