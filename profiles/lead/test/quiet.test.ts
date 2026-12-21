// A quiet lead: the board is its status channel, the thread is for what needs the user. A lane's clean report wakes it,
// and the turn that handles it ends without a word: no message, nothing unread. A failure, or anything it says, is
// unread. Routine notices (a lane started from the queue, a machine back) are quiet: they wake nothing, fold to a line,
// and never make the thread unread. In a real daemon (./harness.ts), with Thread reports on short timers.
import { expect, it } from 'vitest'
import type { ThreadInfo } from 'superego'
import { callTool, say, silent } from 'superego/testing'
import { threadReports } from '@superegotools/thread-reports/daemon'
import { leadTest } from './harness.ts'

const t = leadTest()
const { up, lanesOf } = t
const reports = threadReports({ quietMs: 20, maxMs: 100 })

type Entry = { kind: string; data?: { text?: string; by?: string; wake?: boolean; quiet?: boolean; from?: string } }
const entries = async (id: string) => (await t.daemon!.call<{ value: { entries: Entry[] } }>('thread.watch', { thread: id })).value.entries
const stateOf = async (id: string) => (await t.daemon!.info(id)).status.state

it("handles a lane's clean report without a word: no message for the user, and nothing unread", async () => {
  const work = t.hold('a')
  await up({ tickMs: 100 }, [
    callTool('lane_start', { prompt: 'Do A', title: 'A' }),
    // A's first turn, held until the test lets it go; then the lead's answer.
    callTool('bash', { command: work.command }),
    say('On it.'),
    say('Done A.'),
    // The lead, woken by A's report: nothing to say.
    silent(),
  ], [reports])
  const lead = await t.daemon!.thread('Do A', { title: 'Lead' })
  await t.daemon!.call('thread.seen', { thread: lead.id })
  expect(await stateOf(lead.id)).toBe('idle')
  const [a] = await lanesOf(lead.id)
  work.release()
  // A's report woke it, and its turn on it said nothing: idle, not unread.
  await t.daemon!.until(async () => (await entries(lead.id)).some((e) => e.data?.by === 'thread-reports' && e.data.from === a!.id), "A's report")
  await t.daemon!.idle(lead.id)
  expect(await t.said(a!.id, 'Done A.')).toBe(1)
  expect(await t.said(lead.id, 'Done A.')).toBe(1)
  expect((await t.daemon!.info(lead.id)).status).toEqual({ state: 'idle' })
  await t.showBoard(lead, { window: true })
  await t.window!.until(() => document.querySelector('.transcript__activity')?.textContent === '1 update · 0 steps', 'the report folded')
}, 20_000)

it('still speaks, and is unread, for a lane that failed', async () => {
  const work = t.hold('b')
  await up({ tickMs: 100 }, [
    callTool('lane_start', { prompt: 'Do B', title: 'B' }),
    callTool('bash', { command: work.command }),
    say('On it.'),
    say('Tests time out on the importer.'),
    say('B failed: its tests time out on the importer. Retry, or drop it?'),
  ], [reports])
  const lead = await t.daemon!.thread('Do B', { title: 'Lead' })
  await t.daemon!.call('thread.seen', { thread: lead.id })
  work.release()
  await t.daemon!.waitFor(lead.id, (info) => info.status.state === 'done', 'the lead unread, for what it said')
  expect((await t.daemon!.info(lead.id)).status.msg).toBe('B failed: its tests time out on the importer.')
}, 20_000)

it('tells it a queued lane started quietly: no wake, a folded line, nothing unread', async () => {
  const busy = t.hold('a')
  await up({ tickMs: 100, cap: 1 }, [
    callTool('lane_start', { prompt: 'Do A', title: 'A' }),
    callTool('bash', { command: busy.command }),
    callTool('lane_start', { prompt: 'Do B', title: 'B' }),
    say('One started, one queued.'),
    say('A done.'),
    say('B done.'),
  ])
  const lead = await t.daemon!.thread('Start A and B', { title: 'Lead' })
  await t.daemon!.call('thread.seen', { thread: lead.id })
  const [a] = await lanesOf(lead.id)
  busy.release()
  await t.daemon!.idle(a!.id)
  await t.daemon!.dispatch('thread.archive', { thread: a!.id })
  await t.daemon!.until(async () => (await entries(lead.id)).some((e) => e.data?.text?.includes('from the queue.')), 'the lead told of B')
  const told = (await entries(lead.id)).find((e) => e.data?.text?.includes('from the queue.'))!
  expect(told.data).toMatchObject({ by: 'lead', quiet: true })
  expect(told.data!.wake).toBeUndefined()
  const [b] = (await lanesOf(lead.id)).filter((l) => l.title === 'B') as ThreadInfo[]
  await t.daemon!.idle(b!.id)
  expect(await stateOf(lead.id)).toBe('idle')
}, 20_000)

it('delivers the delegation and silence rules to the lead', async () => {
  await up({}, [say('Ready.')])
  const lead = await t.daemon!.thread('Ready?')
  // The transcript is JSON: its line breaks escaped, read as spaces.
  const prompt = (await t.daemon!.transcript(lead.id)).replace(/(\\n|\s)+/g, ' ')
  expect(prompt).toContain('Small, well-understood changes (a typo, copy, a changelog edit, an obvious one-line fix) you make yourself, without lane or board')
  expect(prompt).toContain("is the user's overview: keep it current so they needn't read this thread.")
  expect(prompt).toContain('Write one only to answer them')
  expect(prompt).toContain('when the overall result is ready (final wave done')
  expect(prompt).toContain("for a caveat they'd want")
  expect(prompt).toContain('Handle routine wakes (a lane finished cleanly, checks passed')
  expect(prompt).toContain('with no closing status message and no tool call just to be silent')
  expect(prompt).toContain("Speak only if that completes the final wave, the lane failed, or there's a caveat")
  expect(prompt).toContain('or the proof falls short')
})
