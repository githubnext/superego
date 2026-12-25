// The board's decisions are the project's records: what a lead kept itself before they were is brought along whole, once,
// and what a lane decides is drawn under it. In a real daemon (./harness.ts).
import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import type { AskedDecision, DaemonApi, ThreadInfo } from 'superego'
import { defineDaemonExtension } from '@superegotools/daemon'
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

/** Lead whose Decisions can't be read while `unreadable`. */
const failing = {
  ...profile({ tickMs: 100 }),
  'lead.ts': `import { lead } from ${JSON.stringify(LEAD_MODULE)}
const shipped = lead({ tickMs: 100 })
export default { ...shipped, setup: (api) => shipped.setup({ ...api, call: async (id, ...rest) => { if (id === 'decisions.of' && globalThis.unreadable !== false) { if (globalThis.unreadable) throw new Error('disk full') } return api.call(id, ...rest) } }) }`,
}

it('brings along what the lead kept itself: open and answered, their ids and pictures, numbered in order, once', async () => {
  const kept = [
    { id: 'aa11', question: 'Context.\n\nShip the **lookbook**?', options: [{ label: 'Yes', description: 'today' }, { label: 'No' }], about: [], at: 1_000, call: 'c1', images: ['/tmp/a.png'] },
    { id: 'bb22', question: 'Migrate v2 saves?', options: [{ label: 'Yes' }], about: ['Save'], at: 2_000, answer: { text: 'Yes', at: 2_500, by: 'user', on: 'board' } },
    { id: 'cc33', question: 'Which font?', options: [], about: [], at: 3_000, answer: { text: 'Settled in chat', at: 3_500, by: 'lead' } },
    { id: 'dd44', question: 'Push now?', options: [], about: ['Push'], at: 4_000, answer: { text: 'Push', at: 4_500, by: 'user' } },
  ]
  await t.upWithBox({ tickMs: 100 }, [say('Hi.'), say('Noted.')], [], [], from({ decisions: kept, plan: { at: 1, waves: [{ lanes: [{ ref: 'Push', kind: 'gate' }] }] } }))
  const lead = await t.daemon!.thread('Hi', { title: 'Lead' })
  const watched = await t.daemon!.watch<Board>(BOARD, { scope: lead.id })
  await watched.until((b) => b.decisions.length === 4 && b.decisions.every((d) => d.number), 'all four on the board')
  expect(watched.value.decisions.map((d) => [d.id, d.number, d.state, d.answer?.by ?? null, Boolean(d.once)])).toEqual([
    ['aa11', 1, 'asked', null, true], ['bb22', 2, 'decided', 'user', true], ['cc33', 3, 'changed', 'agent', true], ['dd44', 4, 'decided', 'user', true],
  ])
  expect(watched.value.decisions[0]).toMatchObject({ choice: 'Ship the lookbook?', images: ['/tmp/a.png'], options: [{ label: 'Yes', description: 'today' }, { label: 'No' }], call: 'c1', at: 1_000 })
  expect((await t.daemon!.info(lead)).facts?.waiting).toBe(1)
  // Gone from the lead's own state, and what was answered then isn't told again.
  expect(await t.daemon!.call<{ decisions?: unknown }>('lead.saved', { id: lead.id })).not.toHaveProperty('decisions')
  expect(await t.said(lead.id, '→ Yes')).toBe(0)
  // Named by the id it had, too, as an old message has it.
  await t.daemon!.dispatch('decisions.answer', { id: 'aa11', text: 'No' })
  await t.daemon!.waitFor(lead, async () => (await t.said(lead.id, 'Decision D1: Context.')) === 1, 'the lead told')
}, 30_000)

it("draws what a lane decided under it on the board, and what it asks by its number, pointed at in the lead's message", async () => {
  await t.up({ tickMs: 100 }, [
    callTool('board_plan', { waves: [{ lanes: ['GitHub', 'Later'] }] }), callTool('board_ask', { question: 'Ship it?', options: ['Yes', 'No'] }), say('Planned.'),
    callTool('decide', { choice: 'Pull requests come from the bot', instead: 'you', why: 'Narrower.', weight: 'notable' }), say('Done.'),
    say('Ok.'), say('Ok.'),
  ])
  const lead = await t.daemon!.thread('Plan', { title: 'Lead' })
  const lane = await t.daemon!.call<ThreadInfo>('thread.start', { parent: lead.id, title: 'GitHub', prompt: 'Go' })
  const w = await t.showBoard(lead, { window: true, extensions: [decisionsWindow] })
  await w.dispatch('pane.open', { thread: lead.id, kind: PANE })
  const $ = (selector: string) => document.querySelector<HTMLElement>(selector)
  const below = () => $(`[data-key="lane:${lane.id}"] .decision`)
  await w.until(() => below()?.querySelector('.decision__name')?.textContent === 'D2', "the lane's decision under it", 10_000)
  expect(below()!.textContent).toContain('Pull requests come from the botD2instead of you')
  expect($('.lead-board__row.is-loose .lead-board__number')?.textContent).toBe('D1')
  // Its number, pressed: a chip in the lead's message box, the lane's row not opened by it.
  below()!.querySelector<HTMLElement>('.decision__name')!.click()
  await w.until(() => $('.composer-item')?.textContent?.includes('D2 · Pull requests come from the bot') ?? false, 'the chip')
  // The board isn't kept open by it alone.
  const watched = await t.daemon!.watch<Board>(BOARD, { scope: lead.id })
  expect(watched.value.decisions.map((d: AskedDecision) => d.question)).toEqual(['Ship it?'])
}, 30_000)

it('shows what stands by now where an answer was changed, a go-ahead’s for once still; a board cleared keeps the answer in its thread', async () => {
  await t.up({ tickMs: 100 }, [
    callTool('board_plan', { waves: [{ lanes: ['Save'] }] }), callTool('board_ask', { question: 'Land it?', options: ['Hold', 'Land'], about: ['Save'], once: true }), say('Asked.'), say('Holding.'), say('Landing.'),
  ])
  const lead = await t.daemon!.thread('Plan', { title: 'Lead' })
  const watched = await t.daemon!.watch<Board>(BOARD, { scope: lead.id })
  await watched.until((b) => b.decisions.length === 1, 'asked')
  const { id } = watched.value.decisions[0]!
  await t.daemon!.dispatch('decisions.answer', { id, text: 'Hold' })
  await t.daemon!.waitFor(lead, async () => (await t.said(lead.id, '→ Hold')) === 1, 'the lead told')
  await t.daemon!.idle(lead)
  await t.daemon!.dispatch('decisions.change', { id, text: 'Land it now' })
  await t.daemon!.waitFor(lead, async () => (await t.said(lead.id, 'Do the work this changes')) === 1, 'the lead told of the change')
  await watched.until((b) => b.decisions[0]?.now?.choice === 'Land it now', 'the board says so')
  const w = await t.showBoard(lead, { window: true, extensions: [decisionsWindow] })
  await w.dispatch('pane.open', { thread: lead.id, kind: PANE })
  await w.until(() => document.querySelector('.lead-board__decided')?.textContent === '✓ Now D2: Land it now', 'on the lane')
  await t.daemon!.dispatch('lead.clear', { id: lead.id })
  await watched.until((b) => b.decisions.length === 0, 'cleared')
  await w.until(() => document.querySelector('.lead-ask__answer')?.textContent?.includes('Hold') ?? false, 'its answer still in the thread')
}, 30_000)

it('tells an answer once that waited for a paused lead, though the daemon stopped as it was told', async () => {
  await t.upWithBox({ tickMs: 100 }, [callTool('board_ask', { question: 'Ship it?', options: ['Yes'] }), say('Asked.'), say('Shipping.'), say('Again?')], [], [],
    from({}, 'was?.outbox?.length && !next?.outbox?.length'))
  const lead = await t.daemon!.thread('Ask', { title: 'Lead' })
  const watched = await t.daemon!.watch<Board>(BOARD, { scope: lead.id })
  await watched.until((b) => b.decisions.length === 1, 'asked')
  await t.daemon!.call('lead.edit', { id: lead.id, patch: { paused: { at: Date.now(), reason: 'Usage limit' } } })
  await t.daemon!.dispatch('decisions.answer', { id: watched.value.decisions[0]!.id, text: 'Yes' })
  await t.daemon!.until(async () => ((await t.daemon!.call<{ outbox?: unknown[] }>('lead.saved', { id: lead.id })).outbox?.length ?? 0) === 1, 'held for it')
  expect(await t.said(lead.id, '→ Yes')).toBe(0)
  await t.daemon!.call('lead.edit', { id: lead.id, patch: { paused: null } })
  await t.daemon!.until(async () => ((await t.daemon!.call<{ outbox?: unknown[] }>('lead.saved', { id: lead.id })).outbox?.length ?? 0) === 0, 'told', 10_000)
  await t.daemon!.idle(lead)
  // One notice has its words twice in the transcript: as drawn, and as the agent has them.
  expect(await t.said(lead.id, 'Decision D1: Ship it?')).toBe(2)
}, 30_000)

it('counts a question about a gate and a lane as a go-ahead, as the graph draws it', async () => {
  await t.up({ tickMs: 100 }, [callTool('board_plan', { waves: [{ lanes: ['Save'] }, { lanes: [{ ref: 'Push', kind: 'gate' }] }] }), callTool('board_ask', { question: 'Push it?', options: ['Yes'], about: ['Push', 'Save'] }), say('Asked.')])
  const lead = await t.daemon!.thread('Plan', { title: 'Lead' })
  const watched = await t.daemon!.watch<Board>(BOARD, { scope: lead.id })
  await watched.until((b) => b.decisions.length === 1, 'asked')
  expect(watched.value.decisions[0]!.once).toBe(true)
}, 20_000)

it('says in the thread what stands now, through every change since, and points at it by its number', async () => {
  await t.up({ tickMs: 100 }, [callTool('board_ask', { question: 'Land it?', options: ['Hold', 'Land'] }), say('Asked.'), say('Ok.'), say('Ok.'), say('Ok.')])
  const lead = await t.daemon!.thread('Ask', { title: 'Lead' })
  const watched = await t.daemon!.watch<Board>(BOARD, { scope: lead.id })
  await watched.until((b) => b.decisions.length === 1, 'asked')
  await t.daemon!.dispatch('decisions.answer', { id: watched.value.decisions[0]!.id, text: 'Hold' })
  await t.daemon!.dispatch('decisions.change', { id: 'D1', text: 'Land it' })
  await t.daemon!.dispatch('decisions.change', { id: 'D2', text: 'Land it on Monday' })
  await t.showBoard(lead, { window: true, extensions: [decisionsWindow] })
  const said = () => document.querySelector('.thread__scroll .lead-ask__answer')?.textContent
  await t.window!.until(() => said()?.includes('now D3: Land it on Monday') ?? false, 'what stands')
  expect(said()).toContain('Hold')
}, 30_000)

it('keeps an answer in words on the board until it’s kept', async () => {
  await t.up({ tickMs: 100 }, [callTool('board_ask', { question: 'Which name?', options: ['Yes'] }), say('Asked.')])
  const lead = await t.daemon!.thread('Ask', { title: 'Lead' })
  const watched = await t.daemon!.watch<Board>(BOARD, { scope: lead.id })
  await watched.until((b) => b.decisions.length === 1, 'asked')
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

it('keeps the board open while its questions can’t be read, and shows what the lead still has itself', async () => {
  await t.upWithBox({ tickMs: 100 }, [callTool('board_ask', { question: 'Ship it?', options: ['Yes'] }), say('Asked.'), say('Ok.')], [], [], failing)
  const lead = await t.daemon!.thread('Ask', { title: 'Lead' })
  const panes = async () => (await t.daemon!.info(lead)).panes?.map((p) => p.kind) ?? []
  await t.daemon!.until(async () => (await panes()).includes(PANE), 'the board opened')
  ;(globalThis as { unreadable?: boolean }).unreadable = true
  await t.daemon!.restart({ model: [] })
  await new Promise((resolve) => { setTimeout(resolve, 1_000) })
  expect(await panes()).toContain(PANE)
  ;(globalThis as { unreadable?: boolean }).unreadable = false
}, 20_000)

it('tells an answer once though the daemon stopped before writing down that it had, and Lead starts after Decisions', async () => {
  await t.up({ tickMs: 100 }, [callTool('board_ask', { question: 'Ship it?', options: ['Yes'] }), say('Asked.'), say('Shipping.')])
  const lead = await t.daemon!.thread('Ask', { title: 'Lead' })
  const watched = await t.daemon!.watch<Board>(BOARD, { scope: lead.id })
  await watched.until((b) => b.decisions.length === 1, 'asked')
  await t.daemon!.dispatch('decisions.answer', { id: watched.value.decisions[0]!.id, text: 'Yes' })
  await t.daemon!.waitFor(lead, async () => (await t.said(lead.id, '→ Yes')) === 1, 'told')
  await t.daemon!.idle(lead)
  const dir = join(t.daemon!.dataDir, 'extensions', 'decisions')
  await t.daemon!.restart({ model: [say('Again?')], whileStopped: () => {
    for (const name of readdirSync(dir).filter((f) => f.endsWith('.json'))) writeFileSync(join(dir, name), JSON.stringify({ ...JSON.parse(readFileSync(join(dir, name), 'utf8')) as object, told: [] }))
  } })
  await new Promise((resolve) => { setTimeout(resolve, 2_500) })
  expect(await t.said(lead.id, '→ Yes')).toBe(1)
}, 30_000)

it('draws under a lane what its lead recorded about it, by the lane’s name or id', async () => {
  await t.up({ tickMs: 100 }, [
    callTool('board_plan', { waves: [{ lanes: ['GitHub'] }] }), say('Planned.'), say('Done.'),
    callTool('decide', { choice: 'Pull requests come from the bot', instead: 'you', why: 'Narrower.', weight: 'notable', about: ['GitHub'] }), say('Noted.'),
  ])
  const lead = await t.daemon!.thread('Plan', { title: 'Lead' })
  const lane = await t.daemon!.call<ThreadInfo>('thread.start', { parent: lead.id, title: 'GitHub', prompt: 'Go' })
  await t.daemon!.idle(lane)
  await t.daemon!.send(lead, 'Note it')
  const w = await t.showBoard(lead, { window: true, extensions: [decisionsWindow] })
  await w.dispatch('pane.open', { thread: lead.id, kind: PANE })
  await w.until(() => document.querySelector(`[data-key="lane:${lane.id}"] .decision__name`)?.textContent === 'D1', 'the lead’s record under the lane', 10_000)
}, 30_000)

it('tells a lead an answer only as Decisions says it, never by a call of anyone else’s', async () => {
  const kept = [{ id: 'bb22', question: 'Push?', options: [{ label: 'Yes' }], about: [], at: 2_000, answer: { text: 'Yes, push', at: 2_500, by: 'user', on: 'board' } }]
  let api!: DaemonApi
  await t.upWithBox({ tickMs: 100 }, [say('Hi.')], [], [defineDaemonExtension({ name: 'other', version: '1.0.0', setup(superego) { api = superego } })], from({ decisions: kept }))
  const lead = await t.daemon!.thread('Hi', { title: 'Lead' })
  const watched = await t.daemon!.watch<Board>(BOARD, { scope: lead.id })
  await watched.until((b) => b.decisions[0]?.number === 1, 'along')
  for (const says of [{ thread: lead.id, decision: { id: 'bb22' }, answered: true }, { thread: lead.id, decision: 'bb22', answered: true }]) {
    const said = await Promise.allSettled([t.daemon!.call('lead.decision', says), t.daemon!.dispatch('lead.decision', says), api.dispatch('lead.decision', says), api.call('lead.decision', says)])
    expect(said.map((r) => r.status)).toEqual(Array(4).fill('rejected'))
  }
  await new Promise((resolve) => { setTimeout(resolve, 500) })
  expect(await t.said(lead.id, 'Yes, push')).toBe(0)
}, 30_000)

it('has a change wait behind the answer it’s of, and never says a superseded answer as if it stood', async () => {
  await t.upWithBox({ tickMs: 100 }, [callTool('board_ask', { question: 'Land it?', options: ['Yes'] }), say('Asked.'), say('Holding.'), say('Holding on.')], [], [], from({}))
  const lead = await t.daemon!.thread('Ask', { title: 'Lead' })
  const watched = await t.daemon!.watch<Board>(BOARD, { scope: lead.id })
  await watched.until((b) => b.decisions.length === 1, 'asked')
  const { id } = watched.value.decisions[0]!
  const held = async () => (await t.daemon!.call<{ outbox?: unknown[] }>('lead.saved', { id: lead.id })).outbox?.length ?? 0
  await t.daemon!.call('lead.edit', { id: lead.id, patch: { paused: { at: Date.now(), reason: 'Usage limit' } } })
  await t.daemon!.dispatch('decisions.answer', { id, text: 'Land it' })
  await t.daemon!.until(async () => await held() === 1, 'the answer held')
  await t.daemon!.dispatch('decisions.change', { id, text: 'Hold until Monday' })
  await t.daemon!.until(async () => await held() === 2, 'the change behind it')
  expect(await t.said(lead.id, 'Hold until Monday')).toBe(0)
  await t.daemon!.call('lead.edit', { id: lead.id, patch: { paused: null } })
  await t.daemon!.until(async () => await held() === 0, 'told', 10_000)
  await t.daemon!.idle(lead)
  const said = await t.daemon!.transcript(lead)
  expect(said).toMatch(/→ Land it\\n[^"]*no longer stands[^"]*Hold until Monday/)
  expect(said.indexOf('→ Land it')).toBeLessThan(said.indexOf('The user changed D1'))
}, 30_000)

it('drops an answer half written as its question is answered elsewhere, and asks the lane’s next one afresh', async () => {
  await t.up({ tickMs: 100 }, [
    callTool('board_plan', { waves: [{ lanes: ['Save'] }] }), callTool('board_ask', { question: 'Which name?', options: ['A', 'B'], about: ['Save'] }), callTool('board_ask', { question: 'Delete the old saves?', options: ['Yes', 'No'], about: ['Save'] }),
    say('Asked.'), say('Ok.'), say('Ok.'),
  ])
  const lead = await t.daemon!.thread('Ask', { title: 'Lead' })
  const watched = await t.daemon!.watch<Board>(BOARD, { scope: lead.id })
  await watched.until((b) => b.decisions.length === 2, 'both asked')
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
  await t.daemon!.dispatch('decisions.answer', { id: watched.value.decisions[first]!.id, text: 'A' })
  await w.until(() => row().includes(first ? 'Which name' : 'Delete the old'), 'the next one there')
  await w.until(() => !box(), 'the field gone')
  ;[...document.querySelectorAll<HTMLElement>('[data-key="lane:Save"] .lead-board__options button')].at(-1)!.click()
  await w.until(() => Boolean(box()), 'the field again')
  expect(box()!.value).toBe('')
}, 30_000)

it('shows on the board and in the thread what an answer would replace, as it stands now', async () => {
  await t.up({ tickMs: 100 }, [
    callTool('decide', { choice: 'Saves are kept', instead: 'deleted', why: 'Safer.', weight: 'notable' }), callTool('board_ask', { question: 'Delete old saves?', options: ['Yes', 'No'], replaces: 'D1' }), say('Asked.'), say('Ok.'), say('Ok.'),
  ])
  const lead = await t.daemon!.thread('Ask', { title: 'Lead' })
  await t.showBoard(lead, { window: true })
  const w = t.window!
  await w.dispatch('pane.open', { thread: lead.id, kind: PANE })
  const [board, thread] = [() => document.querySelector('.lead-board')?.textContent ?? '', () => document.querySelector('.thread__scroll [data-ask]')?.textContent ?? '']
  await w.until(() => board().includes('Your answer replaces D1: Saves are kept'), 'on the board')
  await w.until(() => thread().includes('Your answer replaces D1: Saves are kept'), 'in the thread')
  await t.daemon!.dispatch('decisions.change', { id: 'D1', text: 'Saves are kept for a year' })
  await w.until(() => board().includes('Your answer replaces D3: Saves are kept for a year'), 'as it stands now, on the board', 5_000)
  await w.until(() => thread().includes('Your answer replaces D3: Saves are kept for a year'), 'and in the thread')
}, 30_000)
