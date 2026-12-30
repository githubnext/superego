// Lead's board as the work ends: empty (only its Now line, and the last plan's line under it), a finished plan folded
// to that line, and the pane closed once the board's empty again, if the lead opened it (a receipt in its thread), not
// if the user did. In a real daemon and a window (./harness.ts).
import { chmodSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { callTool, callTools, say } from 'superego/testing'
import decisionsWindow from '@superegotools/decisions/ui'
import { BOARD, isEmpty, PANE, RECEIPT, type Board, type Occupancy, type Receipt } from '../shared.ts'
import { leadTest } from './harness.ts'

const t = leadTest()
const { up, showBoard } = t

const boardPanes = async (thread: string) =>
  ((await t.daemon!.info(thread)).panes ?? []).filter((p) => p.kind === PANE)
type Entry = { kind: string; data?: { text?: string; by?: string; kind?: string; data?: Receipt; quiet?: boolean } }
const receipts = async (id: string) => (await t.daemon!.call<{ value: { entries: Entry[] } }>('thread.watch', { thread: id })).value.entries
  .filter((e) => e.data?.kind === RECEIPT)

it('drops a plan whose one lane was queued and is cancelled', async () => {
  await up({ tickMs: 100, cap: 1 }, [callTool('lane_start', { prompt: 'Do B', title: 'B' }), say('Queued.')])
  const lead = await t.daemon!.thread(undefined, { title: 'Lead' })
  await t.daemon!.call('thread.start', { parent: lead.id, title: 'A' })
  await t.daemon!.send(lead.id, 'Queue B')
  const { queued: [b] } = (await t.daemon!.watch<Board>(BOARD, { scope: lead.id })).value
  await t.daemon!.restart({ model: [
    callTool('board_plan', { title: 'Just B', waves: [{ lanes: [b!.id] }] }), callTool('lane_archive', { thread: b!.id }), say('Cancelled.'),
  ] })
  await t.daemon!.send(lead.id, 'Drop B')
  const watched = await t.daemon!.watch<Board>(BOARD, { scope: lead.id })
  await watched.until((x) => !x.queued.length && !x.plan, 'nothing left of it')
  // Planned, though: it wasn't refused.
  expect((await t.daemon!.toolCalls(lead.id)).slice(-2).map((c) => [c.name, c.result?.isError ?? false])).toEqual([['board_plan', false], ['lane_archive', false]])
}, 20_000)

/** A plan whose every lane landed before it was drawn: two lanes, then a push gate passed (`pushed`) or none. */
const finished = (title: string, pushed: boolean) => callTool('board_plan', {
  title, waves: [
    { lanes: [{ ref: 'Breeding', landed: true }, { ref: 'Seed shop', landed: { sha: 'c03a5e12' } }] },
    ...(pushed ? [{ lanes: [{ ref: 'Push to origin', kind: 'gate', landed: true }] }] : []),
  ],
})

it('says a board is empty by one rule, for the daemon and the pane alike: a finished lane not archived is on it', () => {
  const none: Occupancy = { plan: false, asks: 0, reports: 0, queued: 0, lanes: 0, held: 0, paused: false, asking: false }
  expect(isEmpty(none)).toBe(true)
  for (const on of [{ plan: true }, { asks: 1 }, { reports: 1 }, { queued: 1 }, { lanes: 1 }, { held: 1 }, { paused: true }, { asking: true }]) {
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

it('clears decisions from view with the board and forgets none; Clear decisions… is asked first, and leaves none standing', async () => {
  const decide = (choice: string) => ({ name: 'decide', args: { choice, instead: 'the other', why: 'It has to.' } })
  await up({ tickMs: 100 }, [
    callTools(decide('Saves stay for a year'), decide('Seeds are free')), say('Decided.'), say('Read.'),
    callTools(decide('Hamsters sleep by day')), callTool('board_clear', {}), say('Cleared.'), say('Read again.'),
  ])
  const cwd = t.repo()
  await t.daemon!.dispatch('project.create', { path: cwd, name: 'Farm' })
  const lead = await t.daemon!.thread('Decide', { cwd, title: 'Lead' })
  const told = async (title: string) => (await t.daemon!.transcript((await t.daemon!.thread('Read', { cwd, title })).id)).includes('Saves stay for a year')
  await showBoard(lead, { window: true, extensions: [decisionsWindow] })
  await t.window!.dispatch('pane.open', { thread: lead.id, kind: PANE })
  const $ = (selector: string) => document.querySelector<HTMLElement>(selector)
  const drawn = () => [...document.querySelectorAll('.lead-board .decision__choice')].map((e) => e.textContent)
  const away = () => $('.lead-board .decisions-board__away')
  await t.window!.until(() => drawn().length === 2, 'both on the board, nothing else there')

  // Decisions alone are enough to clear: X.
  $('.lead-board')!.focus()
  await t.window!.key('shift+x')
  await t.window!.until(() => away()?.textContent?.startsWith('Decisions (2)') ?? false, 'folded away')
  expect(drawn()).toEqual([])
  const standing = () => t.daemon!.dispatch<{ name: string }[]>('decisions.list', { thread: lead.id, show: 'standing' })
  expect((await standing()).map((d) => d.name)).toEqual(['D2', 'D1'])
  expect(await told('Next')).toBe(true)
  // Its line takes the keys that press it, not the board.
  const pressed = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })
  away()!.dispatchEvent(pressed)
  expect(pressed.defaultPrevented).toBe(false)

  // The lead's own clear says they stand, and folds the new one with them.
  await t.daemon!.send(lead.id, 'One more, then clear')
  expect(await t.daemon!.transcript(lead.id)).toContain('Cleared 1 decision from the board. The decision still stands.')
  await t.window!.until(() => away()?.textContent?.startsWith('Decisions (3)') ?? false, 'three folded away')

  const menu = async (item: string) => {
    await t.window!.window!.click('.lead-board__more')
    const found = () => [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((e) => e.textContent === item)
    await t.window!.until(() => Boolean(found()), item)
    return found()!
  }
  expect((await menu('Clear board')).getAttribute('aria-disabled')).toBe('true')
  await t.window!.window!.click('Clear decisions…')
  await t.window!.until(() => $('[role="alertdialog"]')?.textContent?.includes('Clear 3 decisions in Farm?') ?? false, 'asked')
  await t.window!.window!.click('Cancel')
  await t.window!.until(() => !$('[role="alertdialog"]'), 'cancelled')
  expect(await standing()).toHaveLength(3)
  await menu('Clear decisions…')
  await t.window!.window!.click('Clear decisions…')
  await t.window!.until(() => Boolean($('[role="alertdialog"]')), 'asked again')
  await t.window!.window!.click('Clear 3 decisions')
  await t.window!.until(() => $('.lead-board .decisions-board')?.textContent === '3 retired', 'retired')
  expect(await standing()).toEqual([])
  expect(await told('Last')).toBe(false)
}, 30_000)

it('clears the rest though its decisions couldn’t be cleared from view, and says so in the thread and to the lead', async () => {
  await up({ tickMs: 100 }, [
    callTool('decide', { choice: 'Seeds are free', instead: 'sold', why: 'It has to.' }), finished('Polish', false), say('Planned.'), callTool('board_clear', {}), say('Cleared.'),
  ])
  const lead = await t.daemon!.thread('Plan it', { title: 'Lead' })
  const watched = await t.daemon!.watch<Board>(BOARD, { scope: lead.id })
  await watched.until((b) => Boolean(b.plan), 'the plan')
  // Its records can't be written.
  const dir = join(t.daemon!.dataDir, 'extensions', 'decisions')
  chmodSync(dir, 0o500)
  try {
    await t.daemon!.send(lead.id, 'Clear it')
    await watched.until((b) => !b.plan && b.last?.title === 'Polish', 'the plan cleared')
    const transcript = await t.daemon!.transcript(lead.id)
    expect(transcript).toContain("Cleared the plan from the board. The project's decisions are still in view on the board: clearing them from it failed:")
    const { value } = await t.daemon!.call<{ value: { entries: Entry[] } }>('thread.watch', { thread: lead.id })
    expect(value.entries.filter((e) => e.data?.text?.startsWith("The project's decisions are still in view"))).toHaveLength(1)
  } finally { chmodSync(dir, 0o700) }
}, 20_000)
