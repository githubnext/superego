// Lead's board auto-open: stays closed on a fresh or idle Lead thread, opens once when work first appears
// (lane_start, board_plan, or board_ask), respects the user closing it mid-work, and opens again for new work after
// board_clear.
import { expect, it } from 'vitest'
import { callTool, say } from 'superego/testing'
import { PANE } from '../shared.ts'
import { leadTest } from './harness.ts'

const t = leadTest()
const { up } = t

const boardPanes = async (thread: string) =>
  ((await t.daemon!.info(thread)).panes ?? []).filter((p) => p.kind === PANE)

it('stays closed on a fresh Lead thread and opens once when lane_start, board_plan, or board_ask adds work', async () => {
  await up({ tickMs: 100 }, [
    say('Just chatting.'),
    callTool('board_plan', { title: 'Polish', waves: [{ lanes: ['Feel'] }] }),
    say('Planned.'),
    callTool('board_plan', { title: 'Polish v2', waves: [{ lanes: ['Feel', 'Sound'] }] }),
    say('Updated.'),
    callTool('lane_start', { prompt: 'Do Feel', title: 'Feel' }),
    say('Started.'),
    say('Feel done.'),
  ])

  const lead = await t.daemon!.thread('Hello', { title: 'Lead' })
  expect(await boardPanes(lead.id)).toHaveLength(0)

  // First board_plan on an empty board opens lead-board once.
  await t.daemon!.send(lead.id, 'Plan it')
  const opened = await boardPanes(lead.id)
  expect(opened).toHaveLength(1)

  // If the user closes the board mid-work, subsequent board_plan or lane_start does not yank it back open.
  await t.daemon!.dispatch('pane.close', { thread: lead.id, pane: opened[0]!.id })
  expect(await boardPanes(lead.id)).toHaveLength(0)

  await t.daemon!.send(lead.id, 'Update the plan')
  expect(await boardPanes(lead.id)).toHaveLength(0)

  await t.daemon!.send(lead.id, 'Start Feel')
  expect(await boardPanes(lead.id)).toHaveLength(0)
}, 20_000)

it('keeps the one board as the agent opens it again, each thread its own', async () => {
  await up({ tickMs: 100 }, [
    callTool('board_plan', { title: 'Polish', waves: [{ lanes: ['Feel'] }] }),
    say('Planned.'),
    callTool('pane_open', { kind: PANE, params: {} }),
    say('There.'),
    callTool('pane_open', { kind: PANE, params: {} }),
    say('There.'),
  ])

  // Lead opens it without params, the agent with empty ones.
  const lead = await t.daemon!.thread('Plan it', { title: 'Lead' })
  const [board] = await boardPanes(lead.id)
  expect(board).toBeDefined()
  await t.daemon!.send(lead.id, 'Show me the board')
  expect((await boardPanes(lead.id)).map((p) => p.id)).toEqual([board!.id])

  const other = await t.daemon!.thread('Show me the board', { title: 'Another lead' })
  const others = await boardPanes(other.id)
  expect(others).toHaveLength(1)
  expect(others[0]!.id).not.toBe(board!.id)
  expect((await boardPanes(lead.id)).map((p) => p.id)).toEqual([board!.id])
}, 20_000)

it('opens on first lane_start on an empty board, and opens again for new work after board_clear', async () => {
  await up({ tickMs: 100 }, [
    callTool('lane_start', { prompt: 'Do A', title: 'A' }),
    say('Started A.'),
    say('A done.'),
    callTool('board_clear', {}),
    say('Cleared.'),
    callTool('board_ask', { question: 'Next step?', options: ['Ship', 'Wait'] }),
    say('Asked.'),
  ])

  const lead = await t.daemon!.thread('Start A', { title: 'Lead' })
  const first = await boardPanes(lead.id)
  expect(first).toHaveLength(1)

  // Archive the finished lane, close the board, and clear the board.
  const [a] = await t.lanesOf(lead.id)
  await t.daemon!.waitFor(a!.id, (info) => info.status.state !== 'working', 'A finished')
  await t.daemon!.dispatch('thread.archive', { thread: a!.id })
  await t.daemon!.dispatch('pane.close', { thread: lead.id, pane: first[0]!.id })
  expect(await boardPanes(lead.id)).toHaveLength(0)

  await t.daemon!.send(lead.id, 'Clear the board')
  expect(await boardPanes(lead.id)).toHaveLength(0)

  // New work (board_ask) on the now-empty board opens it again.
  await t.daemon!.send(lead.id, 'Ask what is next')
  expect(await boardPanes(lead.id)).toHaveLength(1)
}, 20_000)

it('counts active lanes above Reply and opens just one board', async () => {
  const a = t.hold('first')
  const b = t.hold('second')
  await up({ tickMs: 100 }, [callTool('bash', { command: a.command }), callTool('bash', { command: b.command }), say('Done.'), say('Done.'), say('Noted.'), say('Noted.')])
  const lead = await t.daemon!.thread(undefined, { title: 'Lead' })
  const ui = await t.showBoard(lead, { window: true })
  const count = () => document.querySelector<HTMLButtonElement>('.dock__above .lead-working')
  expect(count()).toBeNull()
  await t.parent.start({ parent: lead.id, title: 'First', prompt: 'First' })
  await ui.until(() => count()?.textContent === '1 lane working', 'one lane')
  await t.parent.start({ parent: lead.id, title: 'Second', prompt: 'Second' })
  await ui.until(() => count()?.textContent === '2 lanes working', 'both lanes')
  const [open] = await boardPanes(lead.id)
  if (open) await ui.dispatch('pane.close', { thread: lead.id, pane: open.id })
  await ui.until(() => !document.querySelector('.lead-board'), 'board closed')
  count()!.click()
  await ui.until(() => !!document.querySelector('.lead-board'), 'board opened')
  count()!.click()
  a.release()
  await ui.until(() => count()?.textContent === '1 lane working', 'one remaining')
  expect(await boardPanes(lead.id)).toHaveLength(1)
  b.release()
  await ui.until(() => !count(), 'no lanes working')
}, 20_000)
