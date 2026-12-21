// Lead's board as the work ends: empty (only its Now line, and the last plan's line under it), a finished plan folded
// to that line, and the pane closed once the board's empty again, if the lead opened it (a receipt in its thread), not
// if the user did. In a real daemon and a window (./harness.ts).
import { expect, it } from 'vitest'
import { callTool, say } from 'superego/testing'
import { BOARD, isEmpty, PANE, RECEIPT, type Board, type Occupancy, type Receipt } from '../shared.ts'
import { leadTest } from './harness.ts'

const t = leadTest()
const { up, showBoard } = t

const boardPanes = async (thread: string) =>
  ((await t.daemon!.info(thread)).panes ?? []).filter((p) => p.kind === PANE)
type Entry = { kind: string; data?: { text?: string; by?: string; kind?: string; data?: Receipt; quiet?: boolean } }
const receipts = async (id: string) => (await t.daemon!.call<{ value: { entries: Entry[] } }>('thread.watch', { thread: id })).value.entries
  .filter((e) => e.data?.kind === RECEIPT)

/** A plan whose every lane landed before it was drawn: two lanes, then a push gate passed (`pushed`) or none. */
const finished = (title: string, pushed: boolean) => callTool('board_plan', {
  title, waves: [
    { lanes: [{ ref: 'Breeding', landed: true }, { ref: 'Seed shop', landed: { sha: 'c03a5e12' } }] },
    ...(pushed ? [{ lanes: [{ ref: 'Push to origin', kind: 'gate', landed: true }] }] : []),
  ],
})

it('says a board is empty by one rule, for the daemon and the pane alike: a finished lane not archived is on it', () => {
  const none: Occupancy = { plan: false, decisions: 0, reports: 0, queued: 0, lanes: 0, held: 0, paused: false, asking: false }
  expect(isEmpty(none)).toBe(true)
  for (const on of [{ plan: true }, { decisions: 1 }, { reports: 1 }, { queued: 1 }, { lanes: 1 }, { held: 1 }, { paused: true }, { asking: true }]) {
    expect(isEmpty({ ...none, ...on }), JSON.stringify(on)).toBe(false)
  }
})

it("draws an empty board as its Now line alone, and a lane finished but not archived keeps the pane the lead opened open; archived, it's closed", async () => {
  await up({ tickMs: 100 }, [
    callTool('lane_start', { prompt: 'Do A', title: 'A' }),
    say('Started A.'),
    say('A done.'),
    callTool('board_clear', {}),
    say('Cleared.'),
  ])
  const lead = await t.daemon!.thread('Start A', { title: 'Lead' })
  expect(await boardPanes(lead.id)).toHaveLength(1)
  const pane = await (await showBoard(lead)).render({ pane: { kind: PANE }, thread: lead.id })
  const [a] = await t.lanesOf(lead.id)
  await t.daemon!.waitFor(a!.id, (info) => info.status.state !== 'working', 'A finished')

  // Cleared, its finished lane still on the board: drawn, and the pane stays.
  await t.daemon!.send(lead.id, 'Clear the board')
  await t.window!.until(() => Boolean(pane.find(`[data-key="lane:${a!.id}"]`)), 'A drawn')
  expect(await boardPanes(lead.id)).toHaveLength(1)
  expect(await receipts(lead.id)).toEqual([])

  // Archived: empty by both. The pane the lead opened closes, a receipt saying so (no plan to name).
  await t.daemon!.dispatch('thread.archive', { thread: a!.id })
  await t.window!.until(() => Boolean(pane.find('.lead-board__now') && !pane.find('.lead-board__row')), 'Now alone')
  expect(pane.text()).not.toContain('No lanes yet')
  expect(pane.find('.lead-board__strip')).toBeNull()
  await t.daemon!.until(async () => (await boardPanes(lead.id)).length === 0, 'the board closed')
  const [receipt] = await receipts(lead.id)
  expect(receipt!.data!.data).toEqual({})
  expect(receipt!.data!.text).toBe(`Closed [the board](pane:${PANE}).`)
}, 20_000)

it('shows a finished plan whole, then folds it to its line under Now: how many lanes landed, pushed; its line opens it again', async () => {
  await up({ tickMs: 100 }, [finished('Hamster Farm 1.0', true), say('All landed.')])
  const lead = await t.daemon!.thread('Plan it', { title: 'Lead' })
  const pane = await (await showBoard(lead)).render({ pane: { kind: PANE }, thread: lead.id })
  // The done state first: its lanes, landed.
  const whole = () => Boolean(pane.find('.lead-board__programme') && pane.find('.lead-board__row'))
  await t.window!.until(() => whole() && t.fold.waiting() > 0, 'the plan whole, its fold waiting')
  expect(pane.find('.lead-board__strip')).toBeNull()

  t.fold.due()
  await t.window!.until(() => Boolean(pane.find('.lead-board__strip')), 'folded to its line')
  const strip = pane.find('.lead-board__strip')!
  expect(strip.querySelector('.lead-board__striptitle')!.textContent).toBe('Hamster Farm 1.0')
  expect(strip.querySelector('.lead-board__stripwords')!.textContent).toBe('2 landed · pushed')
  expect(pane.find('.lead-board__row')).toBeNull()
  expect(strip.compareDocumentPosition(pane.find('.lead-board__now')!) & Node.DOCUMENT_POSITION_PRECEDING).toBeTruthy()

  // Opened again: whole, and it doesn't fold again.
  await pane.click('.lead-board__strip')
  await t.window!.until(() => whole() && !pane.find('.lead-board__strip'), 'the plan whole again')
  expect(t.fold.waiting()).toBe(0)
}, 20_000)

it('keeps a pane the user opened after board_clear, drawn as Now and the last plan\'s line (never "not pushed")', async () => {
  await up({ tickMs: 100 }, [finished('Polish', false), say('Planned.'), callTool('board_clear', {}), say('Cleared.')])
  const lead = await t.daemon!.thread(undefined, { title: 'Lead' })
  // The user opens the board by hand before there's work on it: theirs.
  await t.daemon!.dispatch('pane.open', { thread: lead.id, kind: PANE })
  const watched = await t.daemon!.watch<Board>(BOARD, { scope: lead.id })
  await t.daemon!.send(lead.id, 'Plan it')
  const pane = await (await showBoard(lead)).render({ pane: { kind: PANE }, thread: lead.id })
  await t.window!.until(() => Boolean(pane.find('.lead-board__programme') && pane.find('.lead-board__row')), 'the plan drawn')

  await t.daemon!.send(lead.id, 'Clear it')
  await watched.until((b) => !b.plan && Boolean(b.last), 'the plan kept in a line')
  expect(watched.value.last).toMatchObject({ title: 'Polish', landed: 2 })
  expect(watched.value.last!.pushed).toBeUndefined()
  await t.window!.until(() => Boolean(pane.find('.lead-board__strip')), 'its line under Now')
  expect(pane.find('.lead-board__strip')!.textContent).not.toMatch(/push/i)
  expect(pane.find('.lead-board__stripwords')!.textContent).toBe('2 landed')
  expect(pane.find('.lead-board__strip.is-open')).toBeNull()
  expect(pane.find('.lead-board__row')).toBeNull()

  await t.daemon!.idle(lead.id)
  expect(await boardPanes(lead.id)).toHaveLength(1)
  expect(await receipts(lead.id)).toEqual([])
}, 20_000)

it('closes the board it opened on board_clear, with a receipt in its thread naming the plan; one the user closed and opened again stays', async () => {
  await up({ tickMs: 100 }, [
    finished('Hamster Farm 1.0', true), say('Planned.'), callTool('board_clear', {}), say('Cleared.'),
    finished('Save files', false), say('Planned again.'), callTool('board_clear', {}), say('Cleared again.'),
  ])
  const lead = await t.daemon!.thread('Plan it', { title: 'Lead' })
  expect(await boardPanes(lead.id)).toHaveLength(1)

  await t.daemon!.send(lead.id, 'Clear it')
  expect(await boardPanes(lead.id)).toHaveLength(0)
  const [receipt] = await receipts(lead.id)
  expect(receipt!.data).toMatchObject({ by: 'lead', quiet: true, data: { last: { title: 'Hamster Farm 1.0', landed: 2, pushed: true } } })
  expect(receipt!.data!.text).toBe(`**Hamster Farm 1.0**: 2 landed · pushed. Closed [the board](pane:${PANE}).`)

  // Opened by the lead again; the user closes it, and opens it by hand: theirs now, so it stays.
  await t.daemon!.send(lead.id, 'Plan again')
  const [opened] = await boardPanes(lead.id)
  expect(opened).toBeDefined()
  await t.daemon!.dispatch('pane.close', { thread: lead.id, pane: opened!.id })
  await t.daemon!.dispatch('pane.open', { thread: lead.id, kind: PANE })
  await t.daemon!.send(lead.id, 'Clear it again')
  expect(await boardPanes(lead.id)).toHaveLength(1)
  expect(await receipts(lead.id)).toHaveLength(1)
}, 20_000)
