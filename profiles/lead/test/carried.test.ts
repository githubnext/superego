// The board's questions are the lead's own: what an earlier Lead kept elsewhere (its own list before decisions, and
// the project's records it then put them in) is brought back whole, once; an answer that asked for a standing choice is
// kept as the user's decision, drawn by its number and with what stands since; and what a lane decides is drawn under
// it. In a real daemon (./harness.ts).
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import type { Decision, ThreadInfo } from 'superego'
import { callTool, say } from 'superego/testing'
import decisionsWindow from '@superegotools/decisions/ui'
import { BOARD, PANE, type Board } from '../shared.ts'
import { LEAD_MODULE, leadTest, profile } from './harness.ts'

const t = leadTest()

/** Lead as it ships, its thread's state set to what an older one kept before its first tick looks; `cut`: a write of that state that fails once, as a daemon stopped there. */
const from = (state: unknown, cut = 'false') => ({
  ...profile({ tickMs: 100 }),
  'lead.ts': `import { lead } from ${JSON.stringify(LEAD_MODULE)}
const shipped = lead({ tickMs: 100 })
const before = ${JSON.stringify(state)}
const cut = { done: false, at: (was, next) => ${cut} }
export default { ...shipped, setup(api) {
  const stored = api.state()
  const seeded = new Map()
  const seed = (id) => { if (!seeded.has(id)) seeded.set(id, stored.get(id).then((s) => s?.seeded ? undefined : stored.set(id, { ...before, seeded: true }))); return seeded.get(id) }
  api.method('lead.saved', ({ id }) => stored.get(id))
  api.method('lead.edit', ({ id, patch }) => stored.update(id, (s) => Object.fromEntries(Object.entries({ ...s, ...patch }).filter(([, v]) => v !== null))))
  return shipped.setup({ ...api, state: () => ({ ...stored, get: async (id) => { await seed(id); return stored.get(id) }, update: async (id, edit) => { await seed(id); return stored.update(id, (was) => { const next = edit(was); if (!cut.done && cut.at(was, next)) { cut.done = true; throw new Error('Stopped here') } return next }) } }) })
} }`,
})
const answer = (lead: ThreadInfo, id: string, text: string) => t.daemon!.dispatch('lead.answer', { id: lead.id, ask: id, text })

it('brings back what the lead kept itself before decisions: open and answered, their ids and pictures, once, none told again', async () => {
  const kept = [
    { id: 'aa11', question: 'Context.\n\nShip the **lookbook**?', options: [{ label: 'Yes', description: 'today' }, { label: 'No' }], about: [], at: 1_000, call: 'c1', images: ['/tmp/a.png'] },
    { id: 'bb22', question: 'Migrate v2 saves?', options: [{ label: 'Yes' }], about: ['Save'], at: 2_000, answer: { text: 'Yes', at: 2_500, by: 'user', on: 'board' } },
    { id: 'cc33', question: 'Which font?', options: [], about: [], at: 3_000, answer: { text: 'Settled in chat', at: 3_500, by: 'lead' } },
  ]
  await t.upWithBox({ tickMs: 100 }, [say('Hi.'), say('Noted.')], [], [], from({ decisions: kept }))
  const lead = await t.daemon!.thread('Hi', { title: 'Lead' })
  const watched = await t.daemon!.watch<Board>(BOARD, { scope: lead.id })
  await watched.until((b) => b.asks.length === 3, 'all three on the board')
  expect(watched.value.asks).toEqual(kept)
  expect((await t.daemon!.info(lead)).facts?.waiting).toBe(1)
  // Its own now, under its own name; nothing numbered, and what was answered then isn't told again.
  const saved = await t.daemon!.call<{ decisions?: unknown; asks?: unknown }>('lead.saved', { id: lead.id })
  expect(saved).not.toHaveProperty('decisions')
  expect(saved.asks).toEqual(kept)
  expect(await t.daemon!.dispatch('decisions.list', { thread: lead.id })).toEqual([])
  expect(await t.said(lead.id, '→ Yes')).toBe(0)
  await answer(lead, 'aa11', 'No')
  await t.daemon!.waitFor(lead, async () => (await t.said(lead.id, 'Answered: Context.')) === 1, 'the lead told')
}, 30_000)

it('takes back what it put on record as the project’s when questions were records: open ones open, go-aheads answered and off what stands, decisions still decisions; once', async () => {
  await t.upWithBox({ tickMs: 100 }, [callTool('decide', { choice: 'Saves are kept', instead: 'deleted', why: 'Safer.' }), say('Hi.')], [], [], from({}))
  const lead = await t.daemon!.thread('Hi', { title: 'Lead' })
  // Its first tick, which finds none: the lead's state as this version keeps it.
  await t.daemon!.until(async () => Array.isArray((await t.daemon!.call<{ asks?: unknown }>('lead.saved', { id: lead.id })).asks), 'its first tick')
  const scope = await t.daemon!.call<string>('decisions.scope', { thread: lead.id })
  const [mine] = await (await t.daemon!.watch<Decision[]>('decisions.records', { scope })).until((all) => all?.length === 1, 'its decision')
  const record = (id: string, number: number, more: object) => ({
    id, number, weight: 'notable', choice: `${id}?`, question: `${id}?`, options: [{ label: 'Yes' }], about: [], by: 'agent', at: number, rev: number, words: 1, call: `c-${id}`, via: 'lead', thread: mine!.thread, ...more,
  })
  const v1 = [
    mine,
    record('open', 2, { state: 'asked', weight: 'direction' }),
    record('push', 3, { state: 'decided', by: 'user', once: true, about: ['Push'], answer: { text: 'Push', at: 3, by: 'user', on: 'board' } }),
    record('moot', 4, { state: 'changed', changedBy: 'agent', answer: { text: 'Settled', at: 4, by: 'agent' } }),
    record('name', 5, { state: 'decided', by: 'user', answer: { text: 'Mine', at: 5, by: 'user', on: 'thread' } }),
    record('gone', 6, { state: 'decided', by: 'user', once: true, answer: { text: 'Yes', at: 6, by: 'user' } }),
  ]
  // As an earlier daemon left it: the records, and the lead's state from then (one it cleared off its board).
  await t.daemon!.restart({ model: [say('Hi.')], whileStopped: () => writeFileSync(join(t.daemon!.dataDir, 'extensions', 'decisions', `${scope}.json`), JSON.stringify({ version: 1, truth: { rev: 6, last: 6, decisions: v1, prepared: {} }, told: [] })) })
  await t.daemon!.call('lead.edit', { id: lead.id, patch: { asks: null, off: ['gone'] } })
  const asks = async () => (await t.daemon!.call<{ asks?: Board['asks']; off?: unknown }>('lead.saved', { id: lead.id }))
  await t.daemon!.until(async () => (await asks()).asks?.length === 4, 'brought back')
  expect(await asks()).not.toHaveProperty('off')
  expect((await asks()).asks!.map((a) => [a.id, a.answer?.text ?? null, a.answer?.by ?? null, Boolean(a.decision), a.kept ?? null])).toEqual([
    ['open', null, null, true, null], ['push', 'Push', 'user', false, null], ['moot', 'Settled', 'lead', false, null], ['name', 'Mine', 'user', true, 'name'],
  ])
  expect((await asks()).asks![0]).toMatchObject({ question: 'open?', options: [{ label: 'Yes' }], call: 'c-open', at: 2 })
  // What stands: the agent's, and the user's answer that was a decision; nothing else.
  expect((await t.daemon!.dispatch<{ id: string }[]>('decisions.list', { thread: lead.id, show: 'standing' })).map((d) => d.id).sort()).toEqual([mine!.id, 'name'].sort())
  expect((await t.daemon!.info(lead)).facts?.waiting).toBe(1)
  // Again after a restart: nothing more.
  await t.daemon!.restart({ model: [] })
  await new Promise((resolve) => { setTimeout(resolve, 500) })
  expect((await asks()).asks).toHaveLength(4)
  // The open one, answered, is kept as a decision, as it asked for one: numbered after all there were.
  await answer(lead, 'open', 'Yes')
  await t.daemon!.until(async () => (await asks()).asks![0]?.kept !== undefined, 'kept')
  const kept = (await asks()).asks![0]!.kept
  expect((await t.daemon!.dispatch<{ name: string; id: string }[]>('decisions.list', { thread: lead.id })).find((d) => d.id === kept)?.name).toBe('D7')
}, 40_000)

it("draws what the project decided under the board's Direction, pointed at in the lead's message; the board's own question unnumbered", async () => {
  await t.up({ tickMs: 100 }, [
    callTool('board_plan', { waves: [{ lanes: ['GitHub', 'Later'] }] }), callTool('board_ask', { question: 'Ship it?', options: ['Yes', 'No'] }), say('Planned.'),
    callTool('decide', { choice: 'Pull requests come from the bot', instead: 'you', why: 'Narrower.' }), say('Done.'),
    say('Ok.'), say('Ok.'),
  ])
  const lead = await t.daemon!.thread('Plan', { title: 'Lead' })
  const lane = await t.daemon!.call<ThreadInfo>('thread.start', { parent: lead.id, title: 'GitHub', prompt: 'Go' })
  const w = await t.showBoard(lead, { window: true, extensions: [decisionsWindow] })
  await w.dispatch('pane.open', { thread: lead.id, kind: PANE })
  const $ = (selector: string) => document.querySelector<HTMLElement>(selector)
  const below = () => $('.lead-board .decisions-board .decision')
  await w.until(() => below()?.querySelector('.decision__name')?.textContent === 'D1', "the lane's decision in the section", 10_000)
  expect(below()!.textContent).toContain('Pull requests come from the botD1instead of you')
  expect(below()!.className).toContain('is-new')
  // Not under the lane: once, in its section.
  expect($(`[data-key="lane:${lane.id}"] .decision`)).toBeNull()
  expect($('.lead-board__row.is-loose .lead-board__number')).toBeNull()
  // Its number, pressed: a chip in the lead's message box, its row not opened by it.
  below()!.querySelector<HTMLElement>('.decision__name')!.click()
  await w.until(() => $('.composer-item')?.textContent?.includes('D1 · Pull requests come from the bot') ?? false, 'the chip')
  const watched = await t.daemon!.watch<Board>(BOARD, { scope: lead.id })
  expect(watched.value.asks.map((d) => d.question)).toEqual(['Ship it?'])
}, 30_000)

it('shows what stands by now where an answer kept as a decision was changed; a board cleared keeps the decision', async () => {
  await t.up({ tickMs: 100 }, [
    callTool('board_plan', { waves: [{ lanes: ['Save'] }] }), callTool('board_ask', { question: 'Who lands?', options: ['Me', 'Lead'], about: ['Save'], decision: true }), say('Asked.'), say('Holding.'), say('Landing.'),
  ])
  const lead = await t.daemon!.thread('Plan', { title: 'Lead' })
  const watched = await t.daemon!.watch<Board>(BOARD, { scope: lead.id })
  await watched.until((b) => b.asks.length === 1, 'asked')
  const { id } = watched.value.asks[0]!
  await answer(lead, id, 'Me')
  await t.daemon!.waitFor(lead, async () => (await t.said(lead.id, '→ Me (kept as D1)')) === 1, 'the lead told')
  await t.daemon!.idle(lead)
  await t.daemon!.dispatch('decisions.change', { id: 'D1', text: 'Lead lands it' })
  await t.daemon!.waitFor(lead, async () => (await t.said(lead.id, 'Do the work this changes')) === 1, 'the lead told of the change')
  await watched.until((b) => b.asks[0]?.now?.choice === 'Lead lands it', 'the board says so')
  const w = await t.showBoard(lead, { window: true, extensions: [decisionsWindow] })
  await w.dispatch('pane.open', { thread: lead.id, kind: PANE })
  await w.until(() => document.querySelector('.lead-board__decided')?.textContent === '✓ Now D2: Lead lands it', 'on the lane')
  await t.daemon!.dispatch('lead.clear', { id: lead.id })
  await watched.until((b) => b.asks.length === 0, 'cleared')
  expect((await t.daemon!.dispatch<{ name: string }[]>('decisions.list', { thread: lead.id, show: 'standing' })).map((d) => d.name)).toEqual(['D2'])
}, 30_000)

it('tells an answer once that waited for a paused lead, though the daemon stopped as it was told', async () => {
  await t.upWithBox({ tickMs: 100 }, [callTool('board_ask', { question: 'Ship it?', options: ['Yes'] }), say('Asked.'), say('Shipping.'), say('Again?')], [], [],
    from({}, 'was?.outbox?.length && !next?.outbox?.length'))
  const lead = await t.daemon!.thread('Ask', { title: 'Lead' })
  const watched = await t.daemon!.watch<Board>(BOARD, { scope: lead.id })
  await watched.until((b) => b.asks.length === 1, 'asked')
  await t.daemon!.call('lead.edit', { id: lead.id, patch: { paused: { at: Date.now(), reason: 'Usage limit' } } })
  await answer(lead, watched.value.asks[0]!.id, 'Yes')
  await t.daemon!.until(async () => ((await t.daemon!.call<{ outbox?: unknown[] }>('lead.saved', { id: lead.id })).outbox?.length ?? 0) === 1, 'held for it')
  expect(await t.said(lead.id, '→ Yes')).toBe(0)
  await t.daemon!.call('lead.edit', { id: lead.id, patch: { paused: null } })
  await t.daemon!.until(async () => ((await t.daemon!.call<{ outbox?: unknown[] }>('lead.saved', { id: lead.id })).outbox?.length ?? 0) === 0, 'told', 10_000)
  await t.daemon!.idle(lead)
  // One notice has its words twice in the transcript: as drawn, and as the agent has them.
  expect(await t.said(lead.id, 'Answered: Ship it?')).toBe(2)
}, 30_000)

it('says in the thread what stands now, through every change since, and points at it by its number', async () => {
  await t.up({ tickMs: 100 }, [callTool('board_ask', { question: 'Who lands?', options: ['Me', 'Lead'], decision: true }), say('Asked.'), say('Ok.'), say('Ok.'), say('Ok.')])
  const lead = await t.daemon!.thread('Ask', { title: 'Lead' })
  const watched = await t.daemon!.watch<Board>(BOARD, { scope: lead.id })
  await watched.until((b) => b.asks.length === 1, 'asked')
  await answer(lead, watched.value.asks[0]!.id, 'Me')
  await t.daemon!.until(async () => (await t.daemon!.dispatch<unknown[]>('decisions.list', { thread: lead.id })).length === 1, 'kept')
  await t.daemon!.dispatch('decisions.change', { id: 'D1', text: 'Lead lands it' })
  await t.daemon!.dispatch('decisions.change', { id: 'D2', text: 'Lead lands it on Monday' })
  await t.showBoard(lead, { window: true, extensions: [decisionsWindow] })
  const said = () => document.querySelector('.thread__scroll .lead-ask__answer')?.textContent
  await t.window!.until(() => said()?.includes('now D3: Lead lands it on Monday') ?? false, 'what stands')
  expect(said()).toContain('Me')
  expect(document.querySelector('.thread__scroll .lead-ask__answer .lead-board__number')?.textContent).toBe('D1')
}, 30_000)

it('keeps an answer in words on the board until it’s kept', async () => {
  await t.up({ tickMs: 100 }, [callTool('board_ask', { question: 'Which name?', options: ['Yes'] }), say('Asked.')])
  const lead = await t.daemon!.thread('Ask', { title: 'Lead' })
  const watched = await t.daemon!.watch<Board>(BOARD, { scope: lead.id })
  await watched.until((b) => b.asks.length === 1, 'asked')
  await t.showBoard(lead, { window: true })
  const w = t.window!
  await w.dispatch('pane.open', { thread: lead.id, kind: PANE })
  await w.until(() => Boolean(document.querySelector('.lead-board__options')), 'the question')
  const open = async () => { (document.querySelector('.lead-board') as HTMLElement).focus(); await w.key('n'); await w.key('r'); await w.until(() => Boolean(document.querySelector('.lead-board__reply')), 'the field') }
  const box = () => document.querySelector<HTMLInputElement>('input.lead-board__reply, .lead-board__reply input')!
  await open()
  // More than an answer may be: refused where it's kept.
  const long = 'A long name '.repeat(400).trim()
  await w.type('input.lead-board__reply, .lead-board__reply input', long)
  await w.key('enter')
  t.undo.due()
  await w.until(() => document.body.textContent?.includes('too long') ?? false, 'refused')
  await open()
  expect(box().value).toBe(long)
}, 30_000)

it('tells an answer once, a restart after it too', async () => {
  await t.up({ tickMs: 100 }, [callTool('board_ask', { question: 'Ship it?', options: ['Yes'] }), say('Asked.'), say('Shipping.')])
  const lead = await t.daemon!.thread('Ask', { title: 'Lead' })
  const watched = await t.daemon!.watch<Board>(BOARD, { scope: lead.id })
  await watched.until((b) => b.asks.length === 1, 'asked')
  await answer(lead, watched.value.asks[0]!.id, 'Yes')
  await t.daemon!.waitFor(lead, async () => (await t.said(lead.id, '→ Yes')) === 1, 'told')
  await t.daemon!.idle(lead)
  await t.daemon!.restart({ model: [say('Again?')] })
  await new Promise((resolve) => { setTimeout(resolve, 1_500) })
  expect(await t.said(lead.id, '→ Yes')).toBe(1)
}, 30_000)

it('never tells a held answer as if it stood once its decision changed', async () => {
  await t.upWithBox({ tickMs: 100 }, [callTool('board_ask', { question: 'Who lands?', options: ['Me'], decision: true }), say('Asked.'), say('Holding.'), say('Holding on.')], [], [], from({}))
  const lead = await t.daemon!.thread('Ask', { title: 'Lead' })
  const watched = await t.daemon!.watch<Board>(BOARD, { scope: lead.id })
  await watched.until((b) => b.asks.length === 1, 'asked')
  const held = async () => (await t.daemon!.call<{ outbox?: unknown[] }>('lead.saved', { id: lead.id })).outbox?.length ?? 0
  await t.daemon!.call('lead.edit', { id: lead.id, patch: { paused: { at: Date.now(), reason: 'Usage limit' } } })
  await answer(lead, watched.value.asks[0]!.id, 'Me')
  await t.daemon!.until(async () => await held() === 1, 'the answer held')
  await t.daemon!.dispatch('decisions.change', { id: 'D1', text: 'Lead lands it' })
  await t.daemon!.call('lead.edit', { id: lead.id, patch: { paused: null } })
  await t.daemon!.until(async () => await held() === 0, 'told', 10_000)
  await t.daemon!.idle(lead)
  expect(await t.daemon!.transcript(lead)).toMatch(/→ Me \(kept as D1\)\\nIt no longer stands: D2: Lead lands it does\./)
}, 30_000)

it('drops an answer half written as its question is answered elsewhere, and asks the lane’s next one afresh', async () => {
  await t.up({ tickMs: 100 }, [
    callTool('board_plan', { waves: [{ lanes: ['Save'] }] }), callTool('board_ask', { question: 'Which name?', options: ['A', 'B'], about: ['Save'] }), callTool('board_ask', { question: 'Delete the old saves?', options: ['Yes', 'No'], about: ['Save'] }),
    say('Asked.'), say('Ok.'), say('Ok.'),
  ])
  const lead = await t.daemon!.thread('Ask', { title: 'Lead' })
  const watched = await t.daemon!.watch<Board>(BOARD, { scope: lead.id })
  await watched.until((b) => b.asks.length === 2, 'both asked')
  await t.showBoard(lead, { window: true })
  const w = t.window!
  await w.dispatch('pane.open', { thread: lead.id, kind: PANE })
  const row = () => document.querySelector('[data-key="lane:Save"]')?.textContent ?? ''
  const box = () => document.querySelector<HTMLInputElement>('input.lead-board__reply, .lead-board__reply input')
  await w.until(() => /Which name|Delete the old/.test(row()), 'one on the lane’s row')
  const first = row().includes('Which name') ? 0 : 1
  ;[...document.querySelectorAll<HTMLElement>('[data-key="lane:Save"] .lead-board__options button')].at(-1)!.click()
  await w.until(() => Boolean(box()), 'the field')
  await w.type('input.lead-board__reply, .lead-board__reply input', 'Yes, that one')
  await answer(lead, watched.value.asks[first]!.id, 'A')
  await w.until(() => row().includes(first ? 'Which name' : 'Delete the old'), 'the next one there')
  await w.until(() => !box(), 'the field gone')
  ;[...document.querySelectorAll<HTMLElement>('[data-key="lane:Save"] .lead-board__options button')].at(-1)!.click()
  await w.until(() => Boolean(box()), 'the field again')
  expect(box()!.value).toBe('')
}, 30_000)

it('shows on the board and in the thread what an answer would replace, as it stands now', async () => {
  await t.up({ tickMs: 100 }, [
    callTool('decide', { choice: 'Saves are kept', instead: 'deleted', why: 'Safer.' }), callTool('board_ask', { question: 'Delete old saves?', options: ['Yes', 'No'], decision: true, replaces: 'D1' }), say('Asked.'), say('Ok.'), say('Ok.'),
  ])
  const lead = await t.daemon!.thread('Ask', { title: 'Lead' })
  await t.showBoard(lead, { window: true })
  const w = t.window!
  await w.dispatch('pane.open', { thread: lead.id, kind: PANE })
  const [board, thread] = [() => document.querySelector('.lead-board')?.textContent ?? '', () => document.querySelector('.thread__scroll [data-ask]')?.textContent ?? '']
  await w.until(() => board().includes('Your answer replaces D1: Saves are kept'), 'on the board')
  await w.until(() => thread().includes('Your answer replaces D1: Saves are kept'), 'in the thread')
  await t.daemon!.dispatch('decisions.change', { id: 'D1', text: 'Saves are kept for a year' })
  // The board reads it again as its lead's tick comes round.
  await w.until(() => board().includes('Your answer replaces D2: Saves are kept for a year'), 'as it stands now, on the board', 5_000)
  await w.until(() => thread().includes('Your answer replaces D2: Saves are kept for a year'), 'and in the thread')
}, 30_000)

it('keeps and tells an answer the daemon stopped in the middle of, once', async () => {
  // Stopped as what it was kept as is written: saved, kept by Decisions, not told.
  await t.upWithBox({ tickMs: 100 }, [callTool('board_ask', { question: 'Who lands?', options: ['Me'], decision: true }), say('Asked.'), say('Noted.')], [], [],
    from({}, '!was?.asks?.some((a) => a.kept) && next?.asks?.some((a) => a.kept)'))
  const lead = await t.daemon!.thread('Ask', { title: 'Lead' })
  const watched = await t.daemon!.watch<Board>(BOARD, { scope: lead.id })
  await watched.until((b) => b.asks.length === 1, 'asked')
  await expect(answer(lead, watched.value.asks[0]!.id, 'Me')).rejects.toThrow('Stopped here')
  // The next tick sees to the rest.
  await t.daemon!.until(async () => !(await t.daemon!.call<{ asks: Board['asks'] }>('lead.saved', { id: lead.id })).asks[0]!.pending, 'settled', 10_000)
  await t.daemon!.idle(lead)
  expect(await t.said(lead.id, '→ Me (kept as D1)')).toBe(1)
  expect(await t.daemon!.dispatch('decisions.list', { thread: lead.id })).toHaveLength(1)
}, 30_000)
