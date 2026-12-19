// Lead's watchdog, in a real daemon (./harness.ts): a lane is stalled when its last step (its newest message, the tool
// call it's in), not its run's start, is older than the setting; a stall let be (the board's Ignore and Remind me in…,
// lane_dismiss_stall) is off the board and out of what waits on the user in the project, until the lane stalls anew or
// its time is up.
import { expect, it } from 'vitest'
import type { ThreadInfo } from 'superego'
import { callTool, say, silent } from 'superego/testing'
import { BOARD, PANE, type Board } from '../shared.ts'
import { leadTest, ticks } from './harness.ts'

const t = leadTest()

/** The lead's `facts.waiting`: what waits on the user in it, the project's "needs you". */
const waiting = async (lead: string) => (await t.daemon!.call<ThreadInfo[]>('thread.list', {})).find((x) => x.id === lead)?.facts?.waiting

it("doesn't call a lane stalled while it steps along, however long its run", async () => {
  // Eight calls of 150ms each: a run three times the stall, never a step as long as it.
  const steps = Array.from({ length: 8 }, () => callTool('bash', { command: 'sleep 0.15' }))
  await t.up({ tickMs: 50, stallMs: 400 }, [...steps, say('Done.')])
  const lead = await t.daemon!.thread(undefined, { title: 'Lead' })
  const watched = await t.daemon!.watch<Board>(BOARD, { scope: lead.id })
  const lane = await t.daemon!.call<ThreadInfo>('thread.start', { parent: lead.id, title: 'Steps', prompt: 'Step along' })
  let stalled = false
  const unwatch = setInterval(() => { if (watched.value.stalled[lane.id]) stalled = true }, 10)
  await t.daemon!.idle(lane.id)
  clearInterval(unwatch)
  expect(stalled).toBe(false)
}, 20_000)

it("says a lane in one long call is running, and lets its stall be from the board until it stalls anew", async () => {
  const first = t.hold('first')
  const second = t.hold('second')
  await t.up({ tickMs: 100, stallMs: 300 }, [
    callTool('bash', { command: first.command }),
    say('Noted.'),
    callTool('bash', { command: second.command }),
    say('Noted.'),
    say('Done.'),
  ])
  const lead = await t.daemon!.thread(undefined, { title: 'Lead' })
  const watched = await t.daemon!.watch<Board>(BOARD, { scope: lead.id })
  const lane = await t.daemon!.call<ThreadInfo>('thread.start', { parent: lead.id, title: 'Tests', prompt: 'Run them' })
  await watched.until((b) => Boolean(b.stalled[lane.id]), 'stalled')
  await t.daemon!.until(async () => (await waiting(lead.id)) === 1, 'the project needing the user')
  const told = `[Tests](thread:${lane.id}) has been in bash (\`${first.command}\`) for 1 min, with no other progress.`
  await t.daemon!.waitFor(lead.id, async () => (await t.said(lead.id, told)) > 0, 'the lead told')
  await t.daemon!.idle(lead.id)
  const once = await t.said(lead.id, told)

  // On the board: "running", and its menu.
  await t.showBoard(lead, { window: true })
  await t.window!.dispatch('pane.open', { thread: lead.id, kind: PANE })
  const row = () => [...document.querySelectorAll<HTMLElement>('.lead-board__row')].find((r) => r.textContent?.includes('Tests'))
  const chip = () => row()?.querySelector<HTMLElement>('.lead-board__stall')
  await t.window!.until(() => Boolean(chip()), 'the stall on its row')
  expect(chip()!.textContent).toMatch(/^running (now|\dm)$/)
  expect(document.querySelector('.lead-board__needs')!.textContent).toContain('Tests running long')
  await t.window!.window!.click('.lead-board__stall')
  const items = () => [...document.querySelectorAll<HTMLElement>('.superego-menu__item')]
  await t.window!.until(() => items().length > 0, 'its menu')
  expect(items().map((i) => i.textContent)).toEqual(['Ignore', 'Remind me in 15 min', 'Remind me in 1 hour'])

  // Ignored: off the board, the project no longer needs the user, the lead told without being woken.
  await t.window!.window!.click('Ignore')
  await watched.until((b) => !b.stalled[lane.id], 'its stall let be')
  await t.daemon!.until(async () => (await waiting(lead.id)) === undefined, 'nothing waiting')
  await t.window!.until(() => !chip(), 'off its row')
  await t.daemon!.waitFor(lead.id, async () => (await t.said(lead.id, `On the board, the user ignored [Tests](thread:${lane.id})'s stall.`)) > 0, 'the lead told')
  await ticks(4)
  expect(watched.value.stalled[lane.id]).toBeUndefined()
  expect(await t.said(lead.id, told)).toBe(once)

  // It moves on, and stalls anew: flagged again, and told.
  first.release()
  await watched.until((b) => Boolean(b.stalled[lane.id]) && b.activity[lane.id]?.subject === second.command, 'stalled anew')
  expect(await waiting(lead.id)).toBe(1)
  await t.daemon!.waitFor(lead.id, async () => (await t.said(lead.id, second.command)) > 0, 'the lead told of it')
  // Ignored with i on its row.
  const board = document.querySelector<HTMLElement>('.lead-board')!
  await t.window!.until(() => Boolean(chip()), 'the stall on its row again')
  chip()!.closest<HTMLElement>('.lead-board__row')!.click()
  board.focus()
  await t.window!.key('i')
  await watched.until((b) => !b.stalled[lane.id], 'let be again')
  second.release()
  await t.daemon!.idle(lane.id)
}, 30_000)

it('puts a stall off: flagged again when its time is up if the lane made no progress, not once it did', async () => {
  const stuck = t.hold('stuck')
  const moving = t.hold('moving')
  // The script's turns in the order they're asked for: each lane's start waits for the lead's turn on the stall before.
  await t.up({ tickMs: 100, stallMs: 300, minuteMs: 600 }, [
    callTool('bash', { command: stuck.command }), say('Noted.'),
    callTool('bash', { command: moving.command }), say('Noted.'),
    say('Moving done.'), say('Stuck done.'),
  ])
  const lead = await t.daemon!.thread(undefined, { title: 'Lead' })
  const watched = await t.daemon!.watch<Board>(BOARD, { scope: lead.id })
  // Woken by each stall, the lead's turn on it over.
  const told = (n: number) => t.daemon!.waitFor(lead.id, async () => (await t.said(lead.id, '"text":"Noted."')) === n, 'the lead told, and its turn over')
  const a = await t.daemon!.call<ThreadInfo>('thread.start', { parent: lead.id, title: 'Stuck', prompt: 'Go' })
  await watched.until((b) => Boolean(b.stalled[a.id]), 'Stuck stalled')
  await told(1)
  await t.daemon!.idle(lead.id)
  const b = await t.daemon!.call<ThreadInfo>('thread.start', { parent: lead.id, title: 'Moving', prompt: 'Go' })
  await watched.until((x) => Boolean(x.stalled[b.id]), 'Moving stalled')
  await told(2)
  await t.daemon!.idle(lead.id)
  await t.daemon!.until(async () => (await waiting(lead.id)) === 2, 'two waiting')

  // Both put off for a "minute" (600ms here).
  const since = watched.value.stalled[a.id]!.since
  await t.daemon!.dispatch('lead.quietStall', { id: lead.id, lane: a.id, minutes: 1 })
  await t.daemon!.dispatch('lead.quietStall', { id: lead.id, lane: b.id, minutes: 1 })
  await watched.until((x) => !x.stalled[a.id] && !x.stalled[b.id], 'both off the board')
  await t.daemon!.until(async () => (await waiting(lead.id)) === undefined, 'nothing waiting')
  for (const lane of [a, b]) {
    const put = `On the board, the user put off [${lane.title}](thread:${lane.id})'s stall for 1 min: it's flagged again then if it's still stalled.`
    await t.daemon!.waitFor(lead.id, async () => (await t.said(lead.id, put)) > 0, `the lead told of ${lane.title}'s`)
  }

  // Moving moves on (done); Stuck doesn't.
  moving.release()
  await t.daemon!.idle(b.id)
  await watched.until((x) => Boolean(x.stalled[a.id]), 'Stuck flagged again, its time up')
  expect(watched.value.stalled[a.id]!.since).toBe(since)
  expect(watched.value.stalled[b.id]).toBeUndefined()
  await t.daemon!.until(async () => (await waiting(lead.id)) === 1, 'one waiting')
  await ticks(3)
  expect(watched.value.stalled[b.id]).toBeUndefined()
  stuck.release()
  await t.daemon!.idle(a.id)
}, 30_000)

it('lets the lead dismiss a stall it found fine', async () => {
  const busy = t.hold('busy')
  const run = t.hold('run')
  await t.up({ tickMs: 100, stallMs: 300 }, [
    // The lead in a call of its own while the lane stalls: what it's told meanwhile wakes it once its run is over.
    callTool('bash', { command: busy.command }),
    callTool('bash', { command: run.command }),
    silent(),
    // Woken by the stall: read it, found fine, dismissed.
    callTool('lane_read', { thread: '{{thread:Tests}}' }),
    callTool('lane_dismiss_stall', { thread: '{{thread:Tests}}' }),
    callTool('lane_dismiss_stall', { thread: '{{thread:Tests}}' }),
    silent(),
    say('Done.'),
  ])
  const lead = await t.daemon!.thread(undefined, { title: 'Lead' })
  const watched = await t.daemon!.watch<Board>(BOARD, { scope: lead.id })
  await t.daemon!.call('thread.send', { thread: lead.id, text: 'Watch the lanes' })
  await t.daemon!.waitFor(lead.id, async () => (await t.daemon!.toolCalls(lead.id)).length === 1, 'the lead in its call')
  const lane = await t.daemon!.call<ThreadInfo>('thread.start', { parent: lead.id, title: 'Tests', prompt: 'Run them' })
  // Stalled in its call as it runs: on a loaded machine the call may wait to start for longer than the stall, which
  // stalls it from the message that made it first, and anew as it starts. The lead dismisses the one it's in now.
  await watched.until((b) => Boolean(b.stalled[lane.id]) && b.stalled[lane.id]!.since === b.activity[lane.id]?.since, 'stalled in its call')
  busy.release()
  await t.daemon!.waitFor(lead.id, async () => (await t.daemon!.toolCalls(lead.id)).filter((c) => c.name === 'lane_dismiss_stall').length === 2, 'dismissed')
  await t.daemon!.idle(lead.id)
  const calls = (await t.daemon!.toolCalls(lead.id)).filter((c) => c.name === 'lane_dismiss_stall')
  expect(calls.map((c) => c.result?.text)).toEqual([
    `Cleared [Tests](thread:${lane.id})'s stall until it stalls again.`,
    `[Tests](thread:${lane.id}) isn't stalled.`,
  ])
  expect(watched.value.stalled[lane.id]).toBeUndefined()
  expect(await waiting(lead.id)).toBeUndefined()
  await ticks(3)
  expect(watched.value.stalled[lane.id]).toBeUndefined()
  run.release()
  await t.daemon!.idle(lane.id)
}, 20_000)
