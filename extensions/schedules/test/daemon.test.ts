// schedules against a real daemon, on a clock the test turns (fake timers for the scheduler alone: the daemon keeps
// real time): the agent's tools, a firing that wakes the thread, the user's actions, the sidebar's facts, and catching
// up on a run missed while Superego wasn't running.
import { afterEach, expect, it } from 'vitest'
import { callTool, say, testDaemon, type TestDaemon } from '@superegotools/sdk/testing'
import { readdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { processesExtension } from '@superegotools/processes/daemon'
import { schedulesExtension, stableLine, type Clock } from '../src/daemon.ts'
import type { Facts, Schedule, ScheduleDetails } from '../src/shared.ts'
import { HOUR, MINUTE } from '../src/when.ts'

/**
 * A clock that moves only when told: `advance` runs what came due, as the timers would. It starts at 10:00 today, not
 * now: what a test says of times hours ahead (today's, the next run's) is the same whenever it runs, near midnight too.
 */
function testClock(start = new Date().setHours(10, 0, 0, 0)) {
  let now = start
  const timers = new Set<{ at: number; run(): void }>()
  return {
    now: () => now,
    after(ms, run) { const timer = { at: now + ms, run }; timers.add(timer); return () => timers.delete(timer) },
    advance(ms: number) {
      now += ms
      for (const timer of [...timers].filter((t) => t.at <= now)) { timers.delete(timer); timer.run() }
    },
  } satisfies Clock & { advance(ms: number): void }
}

let daemon: TestDaemon | undefined
afterEach(async () => { await daemon?.close(); daemon = undefined })

type Entry = { kind: string; data?: { text?: string; by?: string; actions?: unknown[] }; model?: { role: string; content?: string | { text?: string }[] }[] }
const entries = async (id: string) => JSON.parse(await daemon!.transcript(id)) as Entry[]
/** What the user sent the thread, and what extensions did, by whom. */
type Said = { message?: string; notice?: string; by?: string }
const said = async (id: string) => (await entries(id)).flatMap((e): Said[] => {
  const message = e.model?.[0]
  if (e.kind === 'superego.note') return [{ notice: e.data?.text, by: e.data?.by }]
  if (message?.role === 'user') return [{ message: typeof message.content === 'string' ? message.content : message.content?.map((c) => c.text).join(''), by: e.data?.by }]
  return []
})

it('schedules a wake from the agent, says what it understood, fires it into the thread, and stops when cancelled', async () => {
  const clock = testClock()
  daemon = await testDaemon({
    extensions: [schedulesExtension({ clock, id: () => 's_ci' })],
    model: [
      callTool('schedule', { when: 'every 30m', message: 'Check CI on #212.', label: 'Check CI', until: 'CI is green' }),
      say("I'll look at CI every 30 minutes."),
      // The firing's run: CI is green, so it stops itself.
      callTool('schedule_list', {}),
      callTool('schedule_cancel', { id: 's_ci', reason: 'CI is green' }),
      say('CI is green.'),
    ],
  })
  const thread = await daemon.thread('Open the PR and check CI every 30 min until green')
  const [call] = await daemon.toolCalls(thread)
  expect(call!.result!.isError).toBe(false)
  expect(call!.result!.text).toMatch(/^Scheduled s_ci "Check CI", a wake: every 30 min, first today 10:30 \(in 30m\); then 11:00, 11:30\. /)
  expect(call!.result!.text).toMatch(/At most 48 runs, until .+, or until: CI is green\. Times are /)
  const facts = (await daemon.facts(thread)).schedules as Facts
  expect(facts).toMatchObject({ count: 1, label: 'Check CI', next: clock.now() + 30 * MINUTE })
  const value = await daemon.watch<Schedule[]>('schedules.thread', { scope: thread.id })
  await value.until((list) => list.length === 1, 'the thread’s schedule published')
  expect(value.value[0]).toMatchObject({ label: 'Check CI', by: 'agent', until: 'CI is green', runs: 0 })
  const id = value.value[0]!.id

  // The script's cancel names the schedule it made.
  const details = (JSON.parse(await daemon.transcript(thread)) as { model?: { role: string; details?: ScheduleDetails }[] }[])
    .map((e) => e.model?.[0]).find((m) => m?.role === 'toolResult' && m.details?.id)?.details
  expect(details).toMatchObject({ id, label: 'Check CI', every: 30 * MINUTE, maxRuns: 48, until: 'CI is green' })
  expect(details!.times).toEqual([0, 1, 2].map((k) => clock.now() + (30 + 30 * k) * MINUTE))

  clock.advance(30 * MINUTE)
  await daemon.until(async () => (await daemon!.toolCalls(thread)).some((c) => c.name === 'schedule_cancel'), 'the firing’s run', 10_000)
  await daemon.idle(thread)
  const messages = await said(thread.id)
  // The words as the user sees them; with them, for the agent alone, which schedule and run it is, and when to stop.
  const firing = messages.find((m) => m.by === 'schedules')
  expect(firing?.message).toBe('Check CI on #212.' +
    `⏰ Scheduled: Check CI (run 1 of up to 48, every 30 min; next 11:00). The message is this schedule's (s_ci), sent for the user, not typed by them.\n` +
    `Stop when: CI is green. If that now holds, call schedule_cancel({ id: "s_ci", reason }) after you've checked.`)
  // The agent stopped it: said in the thread, not told back to the agent.
  expect(messages.at(-1)).toEqual({ notice: 'Check CI stopped: CI is green.', by: 'schedules' })
  expect((await daemon.facts(thread)).schedules).toBeUndefined()
}, 30_000)

it('runs the user’s actions: add, list, pause, run now and cancel, with a notice', async () => {
  const clock = testClock()
  daemon = await testDaemon({ extensions: [schedulesExtension({ clock })], model: 'echo' })
  const thread = await daemon.thread()
  const s = await daemon.dispatch<Schedule>('schedules.add', { thread: thread.id, when: 'in 2h', message: 'Review Mia’s PR.', label: 'Review PR' })
  expect(s).toMatchObject({ by: 'user', label: 'Review PR', next: clock.now() + 2 * HOUR, maxRuns: 1 })
  await expect(daemon.dispatch('schedules.add', { thread: thread.id, when: 'every 1m', message: 'x' })).rejects.toThrow(/too often/)
  expect(await daemon.call<Schedule[]>('schedules.list', { thread: thread.id })).toHaveLength(1)

  await daemon.dispatch('schedules.pause', { id: s.id })
  expect((await daemon.facts(thread)).schedules).toMatchObject({ next: null, paused: 1 })
  await daemon.dispatch('schedules.run', { id: s.id })
  await daemon.until(async () => (await said(thread.id)).some((m) => m.message?.includes('Review Mia’s PR.')), 'run now')
  await daemon.idle(thread)
  expect((await daemon.call<Schedule[]>('schedules.list', { thread: thread.id }))[0]).toMatchObject({ runs: 1, ended: { why: 'done' } })
  expect((await daemon.facts(thread)).schedules).toBeUndefined()

  const again = await daemon.dispatch<Schedule>('schedules.add', { thread: thread.id, when: 'every 30m', message: 'Poll.', label: 'Poll' })
  await daemon.dispatch('schedules.cancel', { id: again.id })
  await daemon.until(async () => (await said(thread.id)).some((m) => m.notice === 'Poll stopped: cancelled by you.' && m.by === 'schedules'), 'the notice')
}, 30_000)

it('fires a run missed while Superego was down once it starts, saying how late', async () => {
  const clock = testClock()
  daemon = await testDaemon({ extensions: [schedulesExtension({ clock })], model: 'echo' })
  const thread = await daemon.thread()
  await daemon.dispatch('schedules.add', { thread: thread.id, when: 'in 10m', message: 'Check the deploy.', label: 'Deploy' })
  await daemon.restart({ whileStopped: () => clock.advance(2 * HOUR + 10 * MINUTE) })
  await daemon.until(async () => (await said(thread.id)).some((m) => m.message?.includes('Check the deploy.')), 'the late run', 10_000)
  const messages = await said(thread.id)
  expect(messages.find((m) => m.notice)).toEqual({ notice: "Deploy ran 2h late, as Superego wasn't running.", by: 'schedules' })
  expect(messages.find((m) => m.by === 'schedules' && m.message)?.message).toMatch(/^Check the deploy\.⏰ Scheduled: Deploy \(once, .+\nLate: it was due .+ and ran \d\d:\d\d\.$/)
}, 30_000)

it('reminds the user with a notice, no run, the thread made unread; changes a schedule; reads a time and what was said', async () => {
  const clock = testClock()
  daemon = await testDaemon({ extensions: [schedulesExtension({ clock })], model: 'echo' })
  const thread = await daemon.thread()
  const s = await daemon.dispatch<Schedule>('schedules.add', { thread: thread.id, when: 'in 2h', message: 'Review Mia’s PR.', action: 'notify' })
  // Changed: a reminder for another time, saying more.
  const changed = await daemon.dispatch<Schedule>('schedules.update', { id: s.id, when: 'in 30m', message: 'Review Mia’s PR (#209).' })
  expect(changed).toMatchObject({ action: 'notify', next: clock.now() + 30 * MINUTE, label: 'Review Mia’s PR (#209)' })
  clock.advance(30 * MINUTE)
  await daemon.until(async () => (await entries(thread.id)).some((e) => e.kind === 'superego.note'), 'the reminder', 10_000)
  const note = (await entries(thread.id)).find((e) => e.kind === 'superego.note')!
  expect(note.data).toMatchObject({ text: 'Review Mia’s PR (#209).', by: 'schedules', kind: 'schedules.reminder' })
  // No run: what the agent has of it is the notice, as context.
  expect((await said(thread.id)).filter((m) => m.message)).toEqual([])
  expect((await daemon.info(thread)).status).toMatchObject({ state: 'done' })

  expect(await daemon.call('schedules.understand', { when: 'every weekday at 9' })).toMatchObject({ how: 'every weekday at 09:00', repeats: true })
  await expect(daemon.call('schedules.understand', { when: 'whenever' })).rejects.toThrow(/isn't a time I understand/)
  expect(await daemon.call('schedules.split', { text: 'remind me in 1h to stretch' })).toEqual({ when: 'in 1h', message: 'Stretch', action: 'notify' })
  expect(await daemon.call('schedules.split', { text: 'check the deploy sometime' })).toBeNull()
}, 30_000)

it("keeps the prompt's line for a schedule the same as it runs: where it stands is schedule_list's", () => {
  const s: Schedule = {
    id: 's_1', thread: 't', label: 'Check CI', message: 'Check CI.', action: 'wake', when: { every: 30 * MINUTE, anchor: 0 }, said: 'every 30m',
    until: 'CI is green', maxRuns: 48, next: 30 * MINUTE, runs: 0, missed: 0, paused: false, by: 'agent', created: 0,
  }
  const line = stableLine(s)
  expect(line).toBe('- s_1 "Check CI": every 30 min, until: CI is green')
  expect(stableLine({ ...s, next: 90 * MINUTE, runs: 3, missed: 1, lastRun: HOUR, paused: true, pending: { since: 1, due: 1, missed: 0 }, awaiting: true })).toBe(line)
  const command: Schedule = { ...s, command: { run: 'gh pr checks', wakeIf: 'nonzero', timeout: 60, by: 'agent' } }
  expect(stableLine(command)).toBe('- s_1 "Check CI": every 30 min, runs `gh pr checks` and wakes you when it fails, until: CI is green')
  expect(stableLine({ ...command, last: { at: 1, process: 'p_1', exit: 1, hash: 'x', of: 'gh pr checks', matched: true }, pending: { since: 1, due: 1, missed: 0, process: 'p_2' } })).toBe(stableLine(command))
})

it("runs a schedule's command as a process of its thread, quietly until it succeeds, then wakes the agent with its output", async () => {
  const clock = testClock()
  daemon = await testDaemon({
    extensions: [processesExtension({ shell: '/bin/sh' }), schedulesExtension({ clock, id: () => 's_ci' })],
    model: [
      callTool('schedule', {
        when: 'every 10m', label: 'CI green', message: 'CI is green on #212: merge it.', command: 'if [ -f green ]; then echo "all checks pass"; else echo "e2e running"; (exit 8); fi', wakeIf: 'zero',
      }),
      say("I'll hear when CI is green."),
      say('Merged.'),
    ],
  })
  const thread = await daemon.thread('Tell me when CI is green')
  const [call] = await daemon.toolCalls(thread)
  expect(call!.result!.text).toContain("Each run runs `if [ -f green ]; then echo \"all checks pass\"; else echo \"e2e running\"; (exit 8); fi` in this thread's folder (stopped after 60s), and does that only when it succeeds; otherwise it stays quiet.")
  const list = async () => (await daemon!.call<Schedule[]>('schedules.list', { thread: thread.id }))[0]!

  clock.advance(10 * MINUTE)
  await daemon.until(async () => (await list()).last !== undefined, 'the first run', 10_000)
  expect(await list()).toMatchObject({ runs: 1, last: { exit: 8, line: 'e2e running', matched: false } })
  expect((await said(thread.id)).filter((m) => m.by === 'schedules')).toEqual([])
  // Its process: the thread's, named for the schedule, started by Schedules; its failure not marked on the row.
  const [process] = await daemon.call<{ id: string; name: string; owner: unknown; by: unknown; state: string }[]>('processes.list', { thread: thread.id })
  expect(process).toMatchObject({ name: 'CI green (s_ci)', owner: { thread: thread.id }, by: { extension: 'schedules' }, state: 'failed' })
  await daemon.until(async () => (await daemon!.facts(thread)).processes === undefined, 'no failure marked')

  await writeFile(join((await daemon.info(thread)).cwd, 'green'), '')
  clock.advance(10 * MINUTE)
  await daemon.until(async () => (await daemon!.info(thread)).status.msg === 'Merged.', 'the wake answered', 10_000)
  const firing = (await said(thread.id)).find((m) => m.by === 'schedules')
  expect(firing?.message).toContain('CI is green on #212: merge it.⏰ Scheduled: CI green (run 2 of up to 48, every 10 min; ')
  expect(firing?.message).toContain(`: exit 0, so it woke you (it does when it succeeds). Its process is ${process!.id} (process_logs has all its output).\nIts last lines:\n\`\`\`\n`)
  // Its output, without what an interactive `sh` with no terminal says first.
  expect(firing?.message).toMatch(/\nall checks pass\n```$/)
  expect(await list()).toMatchObject({ runs: 2, last: { exit: 0, matched: true } })
}, 30_000)

it("says when its file doesn't read: kept aside, the threads it names told, Settings shown it; and finishes a save before it's torn down", async () => {
  const clock = testClock()
  daemon = await testDaemon({ extensions: [schedulesExtension({ clock })], model: 'echo' })
  const thread = await daemon.thread()
  const file = join(daemon.dataDir, 'extensions', 'schedules', 'schedules.json')
  await daemon.dispatch('schedules.add', { thread: thread.id, when: 'in 2h', message: 'Later.' })
  // Torn down at once after a change: the change is in the file.
  await daemon.restart()
  expect(JSON.parse(await readFile(file, 'utf8')).schedules).toHaveLength(1)
  await daemon.restart({ whileStopped: () => writeFile(file, `{"version":1,"schedules":[{"id":"s_1","thread":"${thread.id}",`) })
  await daemon.until(async () => (await said(thread.id)).some((m) => m.notice?.includes("This thread's schedules couldn't be read")), 'the notice')
  const aside = (await readdir(join(daemon.dataDir, 'extensions', 'schedules'))).find((name) => /^schedules\.json\.bad-\d+$/.test(name))!
  expect(await readFile(join(daemon.dataDir, 'extensions', 'schedules', aside), 'utf8')).toContain(thread.id)
  const problem = await daemon.watch<string | null>('schedules.problem')
  await problem.until((p) => typeof p === 'string' && p.includes('kept as'), 'the problem')
  expect(await daemon.call('schedules.list', {})).toEqual([])
}, 30_000)

it('rejects replacement runs both at timeout and during the output read', async () => {
  const { finish } = await import('../src/daemon.ts')
  const process = { id: 'named', run: 2, state: 'exited' }
  for (const replaced of ['wait', 'read']) {
    const api = {
      async call(method: string) {
        if (method === 'processes.wait') return replaced === 'wait' ? { outcome: 'timeout', process } : { outcome: 'exited', process: { ...process, run: 1 } }
        if (method === 'processes.read') return { text: 'wrong' }
        return [process]
      },
      async dispatch() { throw Error('must not stop or mark the replacement seen') },
    }
    await expect(finish(api as never, 'named', 0, 1, false, async () => {})).rejects.toThrow(/different run/)
  }
})

it('conditions the timeout stop on the run even after a matching list', async () => {
  const { finish } = await import('../src/daemon.ts')
  const process = { id: 'named', run: 1, state: 'running' }
  const calls: unknown[] = []
  const api = {
    async call(method: string) { return method === 'processes.wait' ? { outcome: 'timeout', process } : [process] },
    async dispatch(action: string, params: unknown) { calls.push([action, params]); return { ...process, run: 2 } },
  }
  await expect(finish(api as never, 'named', 0, 1, false, async () => {})).rejects.toThrow(/different run/)
  expect(calls).toEqual([['processes.stop', { id: 'named', expectedRun: 1 }]])
})

it('keeps held history and persists the restore pause across restart until Resume, without catch-up', async () => {
  const clock = testClock()
  daemon = await testDaemon({ extensions: [schedulesExtension({ clock })], model: 'echo' })
  const { id: thread } = await daemon.thread('hello')
  const { id } = await daemon.dispatch<Schedule>('schedules.add', { thread, when: 'every 30m', message: 'Poll' })
  const all = await daemon.watch<Schedule[]>('schedules.all')
  await all.until(list => list.length === 1, 'published')
  await daemon.dispatch('thread.archive', { thread })
  await all.until(list => !list.length, 'hidden')
  expect(await daemon.call('schedules.list', { thread })).toMatchObject([{ id, held: clock.now() }])
  await daemon.restart({ whileStopped: () => clock.advance(2 * HOUR) })
  await daemon.dispatch('thread.unarchive', { thread })
  await daemon.until(async () => (await entries(thread)).some(e => e.data?.actions?.length), 'resume notice')
  await daemon.restart({ whileStopped: () => clock.advance(HOUR) })
  expect(await daemon.call('schedules.list', { thread })).toMatchObject([{ id, paused: true, runs: 0 }])
  expect(await daemon.dispatch('schedules.resume', { id })).toMatchObject({ next: clock.now() + 30 * MINUTE, paused: false })
  const resumed = await daemon.watch<Schedule[]>('schedules.all')
  clock.advance(30 * MINUTE)
  await resumed.until(list => list[0]?.runs === 1, 'resumed run saved')
  await daemon.idle(thread)
  await daemon.until(async () => (await said(thread)).some(e => e.message?.includes('Poll')), 'first resumed firing')
  expect(await daemon.call('schedules.list', { thread })).toMatchObject([{ id, runs: 1, missed: 0 }])
}, 30_000)

// Research only: seed the private option while stopped, not through a new RPC.
it.each([false, true])('two green intervals, scripted reply without cancel: terminal=%s', async terminal => {
  const clock = testClock()
  daemon = await testDaemon({
    extensions: [processesExtension({ shell: '/bin/sh' }), schedulesExtension({ clock })],
    model: [],
  })
  const thread = await daemon.thread()
  const file = join(daemon.dataDir, 'extensions', 'schedules', 'schedules.json')
  const log = join((await daemon.info(thread)).cwd, 'starts')
  await daemon.dispatch('schedules.add', { thread: thread.id, when: 'every 10m', message: 'Green.',
    command: 'echo hit >> starts', wakeIf: 'zero', until: 'first hit' })
  await daemon.restart({ model: terminal ? [say('First.')] : [say('First.'), say('Second.')], whileStopped: async () => {
    if (!terminal) return
    const stored = JSON.parse(await readFile(file, 'utf8'))
    delete stored.schedules[0].until
    stored.schedules[0].stopOnMatch = true
    await writeFile(file, JSON.stringify(stored))
  } })
  clock.advance(10 * MINUTE)
  await daemon.until(async () => (await daemon!.info(thread)).status.msg === 'First.', 'first answer', 10_000)
  await daemon.idle(thread)
  clock.advance(10 * MINUTE)
  if (!terminal) await daemon.until(async () => (await daemon!.info(thread)).status.msg === 'Second.', 'second answer', 10_000)
  await daemon.idle(thread)
  await daemon.restart()
  const expected = terminal ? 1 : 2
  expect(await readFile(log, 'utf8')).toEqual('hit\n'.repeat(expected))
  expect((await said(thread.id)).filter(m => m.by === 'schedules' && m.message)).toHaveLength(expected)
  const [saved] = await daemon.call<Schedule[]>('schedules.list', { thread: thread.id })
  expect(saved?.runs).toBe(expected)
  expect(saved?.ended?.why).toBe(terminal ? 'done' : undefined)
}, 30_000)
