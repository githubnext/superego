// The lead's cards (board.tsx's `useLeadCards`), in a real daemon and a whole window (./harness.ts): a lane's question on
// the board, an agent's or a window extension's card; a lane's report as a Proof card on its row of the board (not in the lead's
// thread: it doesn't wait), sent back and landed from it; a stalled lane's card there, written to and let be ("It's
// fine"). Each worked by the lead's own actions, its deck keeping how it ended. (A decision's card: one-ask.test.ts.)
import { execFileSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import type { ThreadInfo, Worktree } from 'superego'
import { defineUiExtension, type Card } from 'superego/ui'
import { callTool, say } from 'superego/testing'
import { BOARD, PANE, proofCard, stalledCard, type Board } from '../shared.ts'
import { git, leadTest } from './harness.ts'

const t = leadTest()

const $ = (selector: string) => document.querySelector<HTMLElement>(selector)
/** The lead's card `key` on its board. */
const card = (lead: ThreadInfo, key: string) => $(`.lead-board__card[data-card="${CSS.escape(`${lead.id}/lead/${key}`)}"]`)
const button = (within: HTMLElement, action: string) => within.querySelector<HTMLButtonElement>(`button[data-action="${action}"]`)!
/** The deck a thread's cards are kept in: its project's, else its own. */
const deckScope = (thread: ThreadInfo) => thread.project?.id ?? `thread-${thread.id}`
type Ended = { key: string; version: string; how: string; kind: string; title: string; answer?: { text?: string; option?: number; from?: string } }
const history = async (lead: ThreadInfo) => (await t.daemon!.dispatch<Ended[]>('deck.history', { project: deckScope(lead) })).reverse()
/** How many times `text` is in a thread's transcript, as its JSON has it (quotes and new lines escaped). */
const said = (thread: string, text: string) => t.said(thread, JSON.stringify(text).slice(1, -1))
/** Reply on a card on the board: its field opened, the words typed and sent. */
async function reply(on: HTMLElement, words: string) {
  button(on, 'reply').click()
  const field = `.lead-board__card[data-card="${CSS.escape(on.dataset.card!)}"] .lead-board__reply`
  await t.window!.until(() => Boolean($(field)), 'its field')
  await t.window!.type(field, words)
  await t.window!.key('enter')
}
/** The lead shown, its board open beside it. */
async function boardOf(lead: ThreadInfo) {
  await t.showBoard(lead, { window: true })
  await t.window!.dispatch('pane.open', { thread: lead.id, kind: PANE })
}

it("draws a lane's question on the board, an agent's or a window extension's card, answering each there", async () => {
  // A window extension's card that waits, on the lane titled "Card lane", beside Agent UI's question in "Ask lane".
  const picked: string[] = []
  const quiz = defineUiExtension({
    name: 'quiz',
    setup(superego) {
      superego.cards(({ thread }): Card[] => thread.title !== 'Card lane' ? [] : [{
        key: 'q', version: '1', at: thread.createdAt, kind: 'Question', title: 'Card or ask?', face: [{ type: 'markdown', text: 'A card waits.' }], waits: true,
        options: [{ label: 'Card' }, { label: 'Ask' }],
        pick: async (index, from) => { picked.push(`${index} ${from?.where ?? 'here'}`) },
        reply: { placeholder: 'Or say…', send: async (text) => { picked.push(text) } },
      }])
    },
  })
  await t.up({ tickMs: 100 }, [callTool('ask_user', { question: 'Keep v2 saves loadable?', options: ['Migrate', 'Wipe'] }), say('Done.'), say('Ok.'), say('Ok.'), say('Ok.')])
  const lead = await t.daemon!.thread(undefined, { title: 'Lead' })
  const asking = await t.daemon!.call<ThreadInfo>('thread.start', { parent: lead.id, title: 'Ask lane', prompt: 'Do the saves' })
  await t.daemon!.until(async () => (await t.lanesOf(lead.id)).some((l) => l.id === asking.id && l.status.state === 'blocked'), 'the lane asking')
  const carding = await t.daemon!.call<ThreadInfo>('thread.start', { parent: lead.id, title: 'Card lane', prompt: 'Do the cards' })
  await t.daemon!.idle(carding.id)

  const pane = await (await t.showBoard(lead, { extensions: [quiz] })).render({ pane: { kind: PANE }, thread: lead.id })
  const row = (text: string) => [...pane.container.querySelectorAll<HTMLElement>('.lead-board__row.is-ask')].find((r) => r.textContent?.includes(text))
  await t.window!.until(() => Boolean(row('Keep v2 saves loadable?') && row('Card or ask?')), 'both questions on the board', 10_000)
  expect(row('Card or ask?')!.textContent).toContain('Card lane')
  expect(row('Card or ask?')!.textContent).toContain('A card waits.')
  expect(pane.find('.lead-board__needs')!.textContent).toContain('Card lane asks')
  expect(pane.find('.lead-board__needs')!.textContent).toContain('Ask lane asks')

  // The card's answered by its own pick, saying where; the deck ends it, answered; the lead told.
  ;[...row('Card or ask?')!.querySelectorAll<HTMLElement>('.lead-board__options button')].find((b) => b.textContent?.includes('Ask'))!.click()
  await t.window!.until(() => t.undo.waiting() > 0, 'picked')
  t.undo.due()
  await t.window!.until(() => picked.length === 1, 'picked')
  expect(picked).toEqual([`1 on [the board](thread:${lead.id})`])
  await t.daemon!.until(async () => (await t.daemon!.dispatch<Ended[]>('deck.history', { project: deckScope(carding) })).length === 1, 'ended on its deck')
  expect(await t.daemon!.dispatch('deck.history', { project: deckScope(carding) })).toMatchObject([{ key: `${carding.id}/quiz/q`, how: 'answered', answer: { option: 1, label: 'Ask' } }])
  await t.window!.until(() => !row('Card or ask?'), 'gone from the board')
  await t.daemon!.until(async () => (await said(lead.id, `On the board, the user answered [Card lane](thread:${carding.id}): Card or ask?\n→ Ask`)) > 0, 'the lead told')

  // Agent UI's question, answered there the same way.
  ;[...row('Keep v2 saves loadable?')!.querySelectorAll<HTMLElement>('.lead-board__options button')].find((b) => b.textContent?.includes('Wipe'))!.click()
  await t.window!.until(() => t.undo.waiting() > 0, 'picked')
  t.undo.due()
  await t.daemon!.until(async () => (await t.daemon!.toolCalls(asking)).some((c) => c.name === 'ask_user' && c.result?.text.includes('Wipe')), 'the lane answered')
}, 30_000)

it("puts a lane's report before the user as a Proof card: sent back with their words, then landed from it", async () => {
  await t.up({ tickMs: 100 }, 'echo')
  const root = t.repo()
  const lead = await t.daemon!.thread(undefined, { cwd: root, title: 'Lead' })
  const watched = await t.daemon!.watch<Board>(BOARD, { scope: lead.id })
  const fix = await t.daemon!.call<ThreadInfo>('thread.start', { parent: lead.id, cwd: root, title: 'Fix', prompt: 'Do Fix', options: { worktrees: true } })
  await t.daemon!.idle(fix.id)
  const tree = fix.facts!.worktrees as Worktree
  writeFileSync(join(tree.path, 'fix.md'), 'fix\n')
  git(tree.path, 'add', 'fix.md')
  git(tree.path, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'fix')
  const tip = git(tree.path, 'rev-parse', 'HEAD').trim()
  await t.daemon!.send(fix.id, 'Fixed it, committed.')
  await t.daemon!.idle(fix.id)
  await watched.until((b) => b.reports.some((r) => r.id === fix.id && r.work === true && r.answer.includes('Fixed it')), 'its report, with work')
  const first = watched.value.reports.find((r) => r.id === fix.id)!.at

  await boardOf(lead)
  const proof = () => card(lead, proofCard(fix.id))
  await t.window!.until(() => Boolean(proof()), 'its Proof card', 10_000)
  // On its row, under its report: its kind, Land and Send back (its title opens the lane).
  const row = proof()!.closest<HTMLElement>('.lead-board__row')!
  expect(row.querySelector('.lead-board__title')!.textContent).toBe('Fix')
  expect(row.textContent).toContain('Fixed it, committed.')
  expect([...proof()!.querySelectorAll('.lead-board__cardkind, button')].map((b) => b.textContent)).toEqual(['Proof', 'Land', 'Send back…'])
  // Not in the lead's thread: it doesn't wait.
  expect($('.thread__scroll .ask')).toBeNull()

  // Sent back: the lane gets the words, the lead hears it wasn't landed; the card stays (a reply ends nothing).
  await reply(proof()!, 'Add a test first.')
  await t.daemon!.until(async () => (await said(fix.id, 'Add a test first.')) > 0, 'the lane told')
  await t.daemon!.until(async () => (await said(lead.id, `On [Fix](thread:${fix.id})'s Proof card, the user sent it back instead of landing it (sent it):\n→ Add a test first.`)) > 0, 'the lead told')
  await t.daemon!.idle(fix.id)
  // It reported again: a new version of its card.
  await watched.until((b) => (b.reports.find((r) => r.id === fix.id)?.at ?? 0) > first, 'reported again')
  await t.window!.until(() => Boolean(proof()?.closest('.lead-board__row')?.textContent?.includes('Add a test first.')), 'its card anew')
  expect(await history(lead)).toEqual([])

  // Land, refused (something's uncommitted): said on the card, which stays, main where it was.
  const main = git(root, 'rev-parse', 'HEAD').trim()
  writeFileSync(join(tree.path, 'forgot.md'), 'forgot\n')
  button(proof()!, 'land').click()
  await t.window!.until(() => proof()?.querySelector('.lead-board__failed')?.textContent?.includes('has uncommitted changes in its worktree') ?? false, 'refused on its card', 10_000)
  expect(git(root, 'rev-parse', 'HEAD').trim()).toBe(main)
  execFileSync('rm', [join(tree.path, 'forgot.md')])

  // Landed: main at its tip, the card done and gone, the lead told.
  button(proof()!, 'land').click()
  await t.window!.until(() => !proof(), 'the card gone', 10_000)
  expect(git(root, 'rev-parse', 'HEAD').trim()).toBe(tip)
  expect(await history(lead)).toMatchObject([{ key: `${lead.id}/lead/${proofCard(fix.id)}`, how: 'done', kind: 'Proof', title: 'Fix' }])
  await t.daemon!.until(async () => (await said(lead.id, `On the lane's Proof card, the user pressed Land: Landed [Fix](thread:${fix.id})`)) > 0, 'the lead told')
  await watched.until((b) => b.reports.find((r) => r.id === fix.id)?.merged === true, 'its report kept as landed')
  // A send-back arrives signed by the lead, but the instruction is the user's, not a lane report.
  await t.window!.select({ thread: fix.id })
  await t.window!.until(() => [...document.querySelectorAll('.transcript > .msg--by .msg__bubble')].some((bubble) => bubble.textContent === 'Add a test first.'), 'the instruction visible in the lane')
}, 40_000)

it("puts a stalled lane before the user as a card: a reply held for the lane, It's fine lets it be", async () => {
  const hold = t.hold('tests')
  await t.up({ tickMs: 100, stallMs: 300 }, [callTool('bash', { command: hold.command }), say('Noted.'), say('Noted.'), say('Noted.'), say('Done.')])
  const lead = await t.daemon!.thread(undefined, { title: 'Lead' })
  const watched = await t.daemon!.watch<Board>(BOARD, { scope: lead.id })
  const lane = await t.daemon!.call<ThreadInfo>('thread.start', { parent: lead.id, title: 'Tests', prompt: 'Run them' })
  await watched.until((b) => Boolean(b.stalled[lane.id]), 'stalled')
  expect(watched.value.stalled[lane.id]!.title).toBe('Tests')

  await boardOf(lead)
  const stalled = () => card(lead, stalledCard(lane.id))
  await t.window!.until(() => Boolean(stalled()), 'its Stalled card')
  expect(stalled()!.closest('.lead-board__row')!.querySelector('.lead-board__title')!.textContent).toBe('Tests')
  expect(stalled()!.querySelector<HTMLElement>('.lead-board__cardkind')!.dataset.tone).toBe('problem')
  expect([...stalled()!.querySelectorAll('.lead-board__cardkind, button')].map((b) => b.textContent)).toEqual(['Stalled', 'It’s fine', 'Tell it…'])
  expect($('.thread__scroll .ask')).toBeNull()

  // A reply, while it works: held for the lane, the lead told.
  await reply(stalled()!, 'Skip the slow ones.')
  await watched.until((b) => b.held[lane.id]?.text === 'Skip the slow ones.', 'held for the lane')
  await t.daemon!.until(async () => (await said(lead.id, `On [Tests](thread:${lane.id})'s Stalled card, the user wrote to it (held it for when the lane is free):\n→ Skip the slow ones.`)) > 0, 'the lead told')
  expect(await history(lead)).toEqual([])

  // It's fine: the stall let be, the card done and gone, the lead told without being woken.
  button(stalled()!, 'fine').click()
  await watched.until((b) => !b.stalled[lane.id], 'its stall let be')
  await t.window!.until(() => !stalled(), 'the card gone')
  expect(await history(lead)).toMatchObject([{ key: `${lead.id}/lead/${stalledCard(lane.id)}`, how: 'done', kind: 'Stalled' }])
  await t.daemon!.until(async () => (await said(lead.id, `On its Stalled card, the user said [Tests](thread:${lane.id})'s stall is fine.`)) > 0, 'the lead told')
  hold.release()
  await t.daemon!.idle(lane.id)
}, 30_000)
