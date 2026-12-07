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
  await t.daemon!.until(async () => (await t.daemon!.info(a!.id)).status.state !== 'working', 'A finished')
  await t.daemon!.dispatch('thread.archive', { thread: a!.id })
  await t.daemon!.dispatch('pane.close', { thread: lead.id, pane: first[0]!.id })
  expect(await boardPanes(lead.id)).toHaveLength(0)

  await t.daemon!.send(lead.id, 'Clear the board')
  expect(await boardPanes(lead.id)).toHaveLength(0)

  // New work (board_ask) on the now-empty board opens it again.
  await t.daemon!.send(lead.id, 'Ask what is next')
  expect(await boardPanes(lead.id)).toHaveLength(1)
}, 20_000)
