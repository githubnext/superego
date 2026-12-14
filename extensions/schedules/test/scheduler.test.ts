// The scheduler on its own, on a clock the test turns: what fires when, what waits for a busy thread, catching up after
// sleep, archived threads, the guards.
import { beforeEach, expect, it } from 'vitest'
import type { ThreadInfo } from '@superegotools/protocol'
import { scheduler, type CommandOutcome, type SchedulerHost } from '../src/scheduler.ts'
import type { Schedule } from '../src/shared.ts'
import { HOUR, MINUTE } from '../src/when.ts'

// Tuesday 5 May 2026, 14:00 local.
const START = new Date(2026, 4, 5, 14, 0).getTime()

const thread = (id: string, extra: Partial<ThreadInfo> = {}): ThreadInfo =>
  ({ id, title: id, cwd: '/p', createdAt: 0, activeAt: 1, project: { root: '/p', name: 'p' }, status: { state: 'idle' }, ...extra })

let world: ReturnType<typeof setUp>
function setUp() {
  let now = START
  const threads = new Map<string, ThreadInfo>([['1', thread('1')], ['2', thread('2')]])
  const woken: [string, string][] = []
  let budget = Infinity
  const notices: { thread: string; text: string; agent: boolean | string; actions?: unknown[]; kind?: string; data?: unknown }[] = []
  let saved: Schedule[] = []
  const changed: string[][] = []
  // The commands it runs: a process each, `p1`, `p2`…, which ends when the test says (`ran`).
  const commands: { id: string; schedule: string; run: string; seconds?: number; done?(outcome: CommandOutcome): void; stopped?: boolean }[] = []
  const host: SchedulerHost = {
    now: () => now,
    started: START - HOUR,
    info: async (id) => threads.get(id),
    busy: (t) => t.status.state === 'working' || t.status.state === 'blocked',
    // The core's wake budget, as a test sets it: past `budget` wakes, held.
    wake: async (s, { message, context, budgeted }) => {
      if (budgeted && woken.filter(([t]) => t === s.thread).length >= budget) return { woke: false, held: "The agent wasn't woken: extensions woke it 3 times in the last hour, the most they may." }
      woken.push([s.thread, `${message}\n---\n${context}`])
      return { woke: true }
    },
    notice: async (id, text, { agent, actions, kind, data }) => { notices.push({ thread: id, text, agent, ...(actions ? { actions } : {}), ...(kind ? { kind, data } : {}) }) },
    save: async (all) => { saved = structuredClone(all) },
    changed: (ids) => { changed.push(ids) },
    limits: () => ({ minInterval: 5, maxRuns: 48, days: 7, perThread: 10 }),
    start: async (s) => { const id = `p${commands.length + 1}`; commands.push({ id, schedule: s.id, run: s.command.run }); return { id, run: 1 } },
    finish: (process, seconds) => new Promise((resolve) => { Object.assign(commands.find((c) => c.id === process)!, { seconds, done: resolve }) }),
    stop: async (process) => { commands.find((c) => c.id === process)!.stopped = true },
  }
  const sched = scheduler(host)
  return {
    sched, host, threads, woken, notices, changed, commands, get saved() { return saved },
    /** The last command started ends so; what that does is done once this resolves. */
    async ran(outcome: Partial<CommandOutcome> & { exit: number | null }, process = commands.at(-1)!.id) {
      commands.find((c) => c.id === process)!.done!({ output: '', ...outcome })
      await sched.checks()
    },
    /** Move the clock on, then tick as the daemon's timer would. */
    async advance(ms: number) { now += ms; await sched.tick() },
    set(id: string, extra: Partial<ThreadInfo>) { threads.set(id, { ...threads.get(id)!, ...extra }) },
    budget(most: number) { budget = most },
    get now() { return now },
  }
}
beforeEach(() => { world = setUp() })

it('fires a one-shot once, at its time, into a free thread, and ends', async () => {
  const { sched, woken, advance } = world
  const s = await sched.add({ thread: '1', when: 'in 30m', message: 'Check the deploy.' }, 'agent')
  expect(s).toMatchObject({ label: 'Check the deploy', next: START + 30 * MINUTE, maxRuns: 1, by: 'agent' })
  expect(sched.facts('1')).toEqual({ next: START + 30 * MINUTE, label: 'Check the deploy', count: 1, paused: 0, pending: 0 })
  await advance(29 * MINUTE)
  expect(woken).toEqual([])
  await advance(MINUTE)
  expect(woken).toEqual([['1', `Check the deploy.\n---\n⏰ Scheduled: Check the deploy (once, for 14:30). The message is this schedule's (${s.id}), sent for the user, not typed by them.`]])
  expect(sched.get(s.id)).toMatchObject({ runs: 1, ended: { why: 'done' }, next: null })
  expect(sched.facts('1')).toBeUndefined()
  await advance(HOUR)
  expect(woken).toHaveLength(1)
  expect(world.saved.find((x) => x.id === s.id)?.ended?.why).toBe('done')
})

it('repeats every interval, counting runs, saying when to stop, and stops after its runs', async () => {
  const { sched, woken, notices, advance } = world
  const s = await sched.add({ thread: '1', when: 'every 30m', message: 'Look at CI on #212.', label: 'Check CI', until: 'CI is green', maxRuns: 2 }, 'agent')
  await advance(30 * MINUTE)
  expect(woken[0]![1]).toBe([
    'Look at CI on #212.',
    '---',
    `⏰ Scheduled: Check CI (run 1 of up to 2, every 30 min; next 15:00). The message is this schedule's (${s.id}), sent for the user, not typed by them.`,
    `Stop when: CI is green. If that now holds, call schedule_cancel({ id: "${s.id}", reason }) after you've checked.`,
  ].join('\n'))
  await sched.turnEnded(world.threads.get('1')!)
  await advance(30 * MINUTE)
  expect(woken[1]![1]).toMatch(/\n⏰ Scheduled: Check CI \(run 2 of up to 2, every 30 min; its last run\)\./)
  expect(sched.get(s.id)?.ended?.why).toBe('maxRuns')
  expect(notices).toEqual([{ thread: '1', text: 'Check CI stopped after 2 runs.', agent: false }])
})

it('waits while its thread works or asks the user, once at most, and counts from when it went', async () => {
  const { sched, woken, advance, set } = world
  const s = await sched.add({ thread: '1', when: 'every 10m', message: 'Poll.' }, 'user')
  set('1', { status: { state: 'working' } })
  await advance(10 * MINUTE)
  expect(woken).toEqual([])
  expect(sched.facts('1')).toMatchObject({ pending: 1 })
  // Due again meanwhile: missed, not stacked.
  await advance(10 * MINUTE)
  set('1', { status: { state: 'blocked', kind: 'question', msg: 'Which branch?' } })
  await advance(5 * MINUTE)
  expect(woken).toEqual([])
  // Free: it goes once, and the next is ten minutes from now.
  set('1', { status: { state: 'done' } })
  await sched.turnEnded(world.threads.get('1')!)
  expect(woken).toHaveLength(1)
  expect(sched.get(s.id)).toMatchObject({ runs: 1, missed: 1, next: world.now + 10 * MINUTE })
  await advance(9 * MINUTE)
  expect(woken).toHaveLength(1)
  await advance(MINUTE)
  expect(woken).toHaveLength(2)
})

it('fires a missed run once after sleep, saying how late and how many it skipped', async () => {
  const { sched, woken, notices, advance } = world
  const s = await sched.add({ thread: '1', when: 'every 30m', message: 'Poll.', label: 'Check CI' }, 'agent')
  // Asleep from 14:00 to 16:31: due 14:30, then 15:00, 15:30, 16:00 and 16:30 missed.
  await advance(151 * MINUTE)
  expect(woken).toHaveLength(1)
  expect(notices).toEqual([{ thread: '1', text: 'Check CI ran 2h 1m late, as this machine was asleep. 4 runs skipped.', agent: false }])
  expect(woken[0]![1]).toContain('Late: it was due 14:30 and ran 16:31; 4 runs missed.')
  expect(sched.get(s.id)).toMatchObject({ runs: 1, missed: 4, next: world.now + 30 * MINUTE })
})

it('says Superego wasn’t running when the run came due before it started', async () => {
  const { sched, notices, host } = world
  const s = await sched.add({ thread: '1', when: 'in 5m', message: 'Ping.', label: 'Ping' }, 'agent')
  // As if loaded at a start well after it was due.
  const later = scheduler({ ...host, now: () => START + 3 * HOUR, started: START + 3 * HOUR - MINUTE })
  later.load([structuredClone(sched.get(s.id)!)])
  await later.tick()
  expect(notices.at(-1)?.text).toBe("Ping ran 2h 55m late, as Superego wasn't running.")
  expect(later.get(s.id)?.ended?.why).toBe('done')
})

it('ends a repeating one whose end passed while away, without firing', async () => {
  const { sched, woken, notices, advance } = world
  const s = await sched.add({ thread: '1', when: 'every 1h', message: 'Poll.', label: 'Watch', ends: 'in 3h' }, 'agent')
  await advance(4 * HOUR)
  expect(woken).toEqual([])
  expect(sched.get(s.id)?.ended?.why).toBe('ends')
  expect(notices[0]).toMatchObject({ thread: '1', agent: true })
  expect(notices[0]!.text).toMatch(/^Watch ended: its end, 17:00, passed while this machine was asleep\.$/)
})

it("holds an archived thread's schedules, and on its return offers to resume, asking about a one-shot it missed", async () => {
  const { sched, woken, notices, advance } = world
  const every = await sched.add({ thread: '1', when: 'every 30m', message: 'Poll.' }, 'agent')
  const once = await sched.add({ thread: '1', when: 'in 1h', message: 'Review the PR.', label: 'Review PR' }, 'user')
  await sched.archived('1')
  expect(sched.facts('1')).toBeUndefined()
  await advance(2 * HOUR)
  expect(woken).toEqual([])
  await sched.unarchived('1')
  expect(sched.get(every.id)).toMatchObject({ paused: true })
  expect(sched.get(once.id)).toMatchObject({ paused: true })
  expect(notices).toEqual([{
    thread: '1', agent: false, text: 'Thread restored. Poll is paused.',
    actions: [{ label: 'Resume', action: 'schedules.resume', params: { id: every.id }, style: 'primary' }],
  }, {
    thread: '1', agent: false, text: "Review PR was due 15:00, while this thread was archived. It's paused: run it now, or cancel it.",
    actions: [{ label: 'Run now', action: 'schedules.run', params: { id: once.id }, style: 'primary' }, { label: 'Cancel', action: 'schedules.cancel', params: { id: once.id } }],
  }])
  // Run now, paused as it is: it goes, and ends.
  await sched.run(once.id)
  expect(woken.at(-1)![1]).toContain('Review the PR.')
  expect(sched.get(once.id)?.ended?.why).toBe('done')
})

it('pauses after two failed runs in a row', async () => {
  const { sched, notices, advance, set } = world
  const s = await sched.add({ thread: '1', when: 'every 10m', message: 'Poll.', label: 'Poll' }, 'agent')
  for (let i = 0; i < 2; i++) {
    await advance(10 * MINUTE)
    set('1', { status: { state: 'error', msg: '503' } })
    await sched.turnEnded(world.threads.get('1')!)
    set('1', { status: { state: 'idle' } })
  }
  expect(sched.get(s.id)).toMatchObject({ paused: true, failures: 2, runs: 2 })
  expect(notices.at(-1)?.text).toMatch(/^Poll paused: the runs it started failed twice in a row\./)
  await advance(HOUR)
  expect(sched.get(s.id)?.runs).toBe(2)
})

it('pauses, resumes from now, runs now and cancels, saying so', async () => {
  const { sched, woken, notices, advance } = world
  const s = await sched.add({ thread: '1', when: 'every 30m', message: 'Poll.', label: 'Poll' }, 'agent')
  await sched.pause(s.id)
  await advance(HOUR)
  expect(woken).toEqual([])
  await sched.resume(s.id)
  expect(sched.get(s.id)?.next).toBe(world.now + 30 * MINUTE)
  await sched.run(s.id)
  expect(woken).toHaveLength(1)
  expect(sched.get(s.id)?.runs).toBe(1)
  await sched.cancel(s.id, { who: 'user' })
  expect(notices.at(-1)).toEqual({ thread: '1', text: 'Poll stopped: cancelled by you.', agent: true })
  const other = await sched.add({ thread: '1', when: 'every 30m', message: 'Poll.', label: 'Watch staging' }, 'agent')
  await sched.cancel(other.id, { who: 'agent', reason: 'staging is healthy.' })
  expect(notices.at(-1)).toEqual({ thread: '1', text: 'Watch staging stopped: staging is healthy.', agent: false })
})

it('fires a paused one-shot resumed after its time at once, not as late', async () => {
  const { sched, woken, notices, advance } = world
  const s = await sched.add({ thread: '1', when: 'in 10m', message: 'Ping.' }, 'user')
  await sched.pause(s.id)
  await advance(HOUR)
  await sched.resume(s.id)
  expect(woken).toHaveLength(1)
  expect(notices).toEqual([])
  expect(sched.get(s.id)?.ended?.why).toBe('done')
})

it('follows its thread where it continues', async () => {
  const { sched, woken, advance, set } = world
  const s = await sched.add({ thread: '1', when: 'in 10m', message: 'Hi.' }, 'agent')
  set('1', { continuedIn: '2' })
  await advance(10 * MINUTE)
  expect(woken).toEqual([['2', expect.stringContaining('Hi.')]])
  expect(sched.get(s.id)?.thread).toBe('2')
})

it('keeps to the guards', async () => {
  const { sched } = world
  await expect(sched.add({ thread: '1', when: 'every 2m', message: 'x' }, 'agent')).rejects.toThrow('every 2 min is too often: at most every 5 min for a wake.')
  await expect(sched.add({ thread: '1', when: 'every 30m', message: 'x', maxRuns: 501 }, 'agent')).rejects.toThrow(/500 at most/)
  await expect(sched.add({ thread: '1', when: 'every 30m', message: 'x', ends: 'in 40 days' }, 'agent')).rejects.toThrow(/30 days ahead at most/)
  await expect(sched.add({ thread: '1', when: 'in 1h', message: 'x', until: 'done' }, 'agent')).rejects.toThrow(/for a repeating schedule/)
  await expect(sched.add({ thread: '1', when: 'soonish', message: 'x' }, 'agent')).rejects.toThrow(/isn't a time I understand/)
  await expect(sched.add({ thread: '1', when: 'in 1h', message: '  ' }, 'agent')).rejects.toThrow(/needs a message/)
  const every = await sched.add({ thread: '1', when: 'every 30m', message: 'x' }, 'agent')
  expect(every).toMatchObject({ maxRuns: 48, ends: START + 7 * 24 * HOUR })
  for (let i = 1; i < 10; i++) await sched.add({ thread: '1', when: `in ${i}h`, message: 'x' }, 'agent')
  await expect(sched.add({ thread: '1', when: 'in 1h', message: 'x' }, 'agent')).rejects.toThrow(/has 10 schedules already/)
  await sched.add({ thread: '2', when: 'in 1h', message: 'x' }, 'agent')
})

it('reminds the user without a run, even while the thread works, late or not', async () => {
  const { sched, woken, notices, advance, set } = world
  set('1', { status: { state: 'working' } })
  const s = await sched.add({ thread: '1', when: 'in 30m', message: "Review Mia's PR", action: 'notify' }, 'agent')
  await advance(30 * MINUTE)
  expect(woken).toEqual([])
  expect(notices).toEqual([{
    thread: '1', text: "Review Mia's PR", agent: `Reminded the user, as scheduled (${s.id}, "Review Mia's PR"): Review Mia's PR`,
    kind: 'schedules.reminder', data: { id: s.id, label: "Review Mia's PR", message: "Review Mia's PR", run: 1 },
  }])
  expect(sched.get(s.id)).toMatchObject({ runs: 1, ended: { why: 'done' } })
  expect(sched.get(s.id)?.awaiting).toBeUndefined()
  // A repeating one, missed while asleep: once, said late in its own notice.
  const every = await sched.add({ thread: '1', when: 'every 2m', message: 'Stretch.', action: 'notify' }, 'user')
  await advance(10 * MINUTE + 30_000)
  expect(notices.at(-1)).toMatchObject({ text: 'Stretch.', data: { run: 1, maxRuns: 48, how: 'every 2 min', late: every.created + 2 * MINUTE } })
  expect(notices).toHaveLength(2)
  expect(sched.get(every.id)).toMatchObject({ runs: 1, missed: 4 })
})

it('does both: the reminder once the thread is free, then the wake', async () => {
  const { sched, woken, notices, advance, set } = world
  set('1', { status: { state: 'working' } })
  const s = await sched.add({ thread: '1', when: 'in 10m', message: 'Standup in 5.', action: 'both' }, 'user')
  await advance(10 * MINUTE)
  expect([woken, notices]).toEqual([[], []])
  set('1', { status: { state: 'done' } })
  await sched.turnEnded(world.threads.get('1')!)
  expect(notices).toEqual([expect.objectContaining({ text: 'Standup in 5.', agent: false, kind: 'schedules.reminder' })])
  expect(woken).toEqual([['1', expect.stringContaining('The user was shown it as a reminder too.')]])
  expect(sched.get(s.id)?.ended?.why).toBe('done')
})

it('repeats on the calendar, in the zone it was made in', async () => {
  const { sched, woken, advance } = world
  // Tuesday 14:00: next is Wednesday 09:00, then Thursday's.
  const s = await sched.add({ thread: '1', when: 'every weekday at 9', message: 'Morning check.' }, 'user')
  const wednesday = new Date(2026, 4, 6, 9, 0).getTime()
  expect(s).toMatchObject({ when: { cron: '0 9 * * 1-5' }, next: wednesday })
  await advance(wednesday - START)
  expect(woken[0]![1]).toMatch(/run 1 of up to 48, every weekday at 09:00; next tomorrow 09:00\)/)
  await sched.turnEnded(world.threads.get('1')!)
  expect(sched.get(s.id)?.next).toBe(new Date(2026, 4, 7, 9, 0).getTime())
  // Asleep from Thursday morning to Monday noon: Thu, Fri and Mon came due; it fires once, two missed.
  await advance(new Date(2026, 4, 11, 12, 0).getTime() - world.now)
  expect(woken).toHaveLength(2)
  expect(sched.get(s.id)).toMatchObject({ runs: 2, missed: 2, next: new Date(2026, 4, 12, 9, 0).getTime() })
  await expect(sched.add({ thread: '1', when: '* * * * *', message: 'x' }, 'user')).rejects.toThrow(/too often/)
})

it('changes what a schedule says, when and what it does, and keeps its time when that stays', async () => {
  const { sched, advance } = world
  const s = await sched.add({ thread: '1', when: 'every 30m', message: 'Check CI.', until: 'CI is green' }, 'agent')
  await advance(10 * MINUTE)
  const same = await sched.update(s.id, { message: 'Check CI on #212.', action: 'both', when: 'every 30m' })
  expect(same).toMatchObject({ message: 'Check CI on #212.', label: 'Check CI on #212', action: 'both', next: START + 30 * MINUTE, until: 'CI is green' })
  const retimed = await sched.update(s.id, { when: 'every 2 hours', until: '' })
  expect(retimed).toMatchObject({ said: 'every 2 hours', next: world.now + 2 * HOUR })
  expect(retimed.until).toBeUndefined()
  const once = await sched.update(s.id, { when: 'tomorrow 9:00', action: 'notify' })
  expect(once).toMatchObject({ when: { at: new Date(2026, 4, 6, 9, 0).getTime() }, maxRuns: 1, action: 'notify' })
  expect(once.ends).toBeUndefined()
  await expect(sched.update(s.id, { when: 'every 1m', action: 'wake' })).rejects.toThrow(/too often/)
  expect(sched.understand('every weekday at 9')).toMatchObject({ how: 'every weekday at 09:00', repeats: true, times: [new Date(2026, 4, 6, 9).getTime(), new Date(2026, 4, 7, 9).getTime(), new Date(2026, 4, 8, 9).getTime()] })
  expect(() => sched.understand('whenever')).toThrow(/isn't a time I understand/)
})

it("keeps an agent from chaining one-shot wakes, and pauses what the thread's wake budget held", async () => {
  const { sched, woken, notices, advance } = world
  // The agent's one-shot wakes are as far apart as its repeats; the user's, and reminders, needn't be.
  await expect(sched.add({ thread: '1', when: 'in 1m', message: 'Again.' }, 'agent')).rejects.toThrow(/5 min ahead at least/)
  await sched.add({ thread: '1', when: 'in 5m', message: 'Later.' }, 'agent')
  await sched.add({ thread: '1', when: 'in 1m', message: 'Nudge.', action: 'notify' }, 'agent')
  await sched.add({ thread: '2', when: 'in 1m', message: 'Mine.' }, 'user')
  world.budget(3)
  const s = await sched.add({ thread: '1', when: 'every 5m', message: 'Poll.', label: 'Poll' }, 'user')
  for (let i = 0; i < 4; i++) { await advance(5 * MINUTE); await sched.turnEnded(world.threads.get('1')!) }
  expect(woken.filter(([t]) => t === '1')).toHaveLength(3)
  expect(sched.get(s.id)).toMatchObject({ paused: true, runs: 2 })
  expect(notices.find((n) => n.text.startsWith('Poll paused.'))).toEqual({
    thread: '1', agent: true, text: "Poll paused. The agent wasn't woken: extensions woke it 3 times in the last hour, the most they may. Resume it from the clock if that's meant.",
  })
  // Run now is the user's: not the budget's to hold.
  await sched.run(s.id)
  expect(woken.filter(([t]) => t === '1')).toHaveLength(4)
})

// ── Commands ───────────────────────────────────────────────────────────────────────────────────────────────────────

it('runs its command each time, quietly while it passes, and wakes the agent with how it failed', async () => {
  const { sched, woken, commands, advance, ran } = world
  const s = await sched.add({ thread: '1', when: 'every 30m', message: 'CI failed on #212: find out why.', label: 'Check CI', command: 'gh pr checks 212' }, 'agent')
  expect(s.command).toEqual({ run: 'gh pr checks 212', wakeIf: 'nonzero', timeout: 60, by: 'agent' })
  await advance(30 * MINUTE)
  expect(commands).toMatchObject([{ id: 'p1', schedule: s.id, run: 'gh pr checks 212', seconds: 60 }])
  expect(sched.get(s.id)!.pending).toMatchObject({ process: 'p1', deadline: world.now + 60_000 })
  // One run at a time: a tick while it runs starts no other.
  await advance(MINUTE)
  expect(commands).toHaveLength(1)
  await ran({ exit: 0, output: 'build\tpass\ntest\tpass\n' })
  expect(woken).toEqual([])
  expect(sched.get(s.id)).toMatchObject({ runs: 1, last: { process: 'p1', exit: 0, line: 'test\tpass', matched: false }, next: START + 61 * MINUTE })
  expect(sched.get(s.id)!.pending).toBeUndefined()

  await advance(30 * MINUTE)
  await ran({ exit: 1, output: 'build\tpass\ntest\tfail\t2m\thttps://ci/1\n' })
  expect(woken).toHaveLength(1)
  expect(woken[0]![1]).toBe([
    'CI failed on #212: find out why.',
    '---',
    `⏰ Scheduled: Check CI (run 2 of up to 48, every 30 min; next 15:31). The message is this schedule's (${s.id}), sent for the user, not typed by them.`,
    "It ran `gh pr checks 212` in this thread's folder: exit 1, so it woke you (it does when it fails). Its process is p2 (process_logs has all its output).",
    'Its last lines:\n```\nbuild\tpass\ntest\tfail\t2m\thttps://ci/1\n```',
  ].join('\n'))
  expect(sched.get(s.id)).toMatchObject({ runs: 2, last: { exit: 1, matched: true }, awaiting: true })
})

it('wakes on success, on changed output, and on a pattern that shows or is gone', async () => {
  const { sched, woken, advance, ran } = world
  const green = await sched.add({ thread: '1', when: 'every 10m', message: 'CI is green.', command: 'gh pr checks', wakeIf: 'zero' }, 'user')
  await advance(10 * MINUTE)
  await ran({ exit: 8, output: 'pending' })
  expect(woken).toHaveLength(0)
  await sched.cancel(green.id, { who: 'user' })

  const changes = await sched.add({ thread: '1', when: 'every 10m', message: 'The deploy log moved.', command: 'tail -1 deploy.log', wakeIf: 'changed' }, 'user')
  await advance(10 * MINUTE)
  await ran({ exit: 0, output: 'step 1\n' })
  // The first run is what the next is compared with.
  expect(woken).toHaveLength(0)
  await advance(10 * MINUTE)
  await ran({ exit: 0, output: 'step 1\n' })
  expect(woken).toHaveLength(0)
  await advance(10 * MINUTE)
  await ran({ exit: 0, output: 'step 2\n' })
  expect(woken).toHaveLength(1)
  // Its command changed: nothing to compare with.
  await sched.turnEnded(world.threads.get('1')!)
  await sched.update(changes.id, { command: 'tail -2 deploy.log' })
  await advance(10 * MINUTE)
  await ran({ exit: 0, output: 'step 3\n' })
  expect(woken).toHaveLength(1)
  await sched.cancel(changes.id, { who: 'user' })

  const shows = await sched.add({ thread: '1', when: 'every 10m', message: 'It answers.', command: 'curl -s localhost:3000/health', wakeIf: 'appears', pattern: '/"ok":\\s*true/' }, 'user')
  await advance(10 * MINUTE)
  await ran({ exit: 0, output: '{"ok": false}' })
  expect(woken).toHaveLength(1)
  await advance(10 * MINUTE)
  await ran({ exit: 0, output: '{"ok": true}' })
  expect(woken).toHaveLength(2)
  await sched.turnEnded(world.threads.get('1')!)
  await sched.update(shows.id, { wakeIf: 'disappears', pattern: 'ready' })
  await advance(10 * MINUTE)
  await ran({ exit: 0, output: 'server ready' })
  expect(woken).toHaveLength(2)
  await advance(10 * MINUTE)
  await ran({ exit: 0, output: 'server starting' })
  expect(woken).toHaveLength(3)
  expect(woken[2]![1]).toContain('exit 0, so it woke you (it does when "ready" is gone)')
})

it('stops a run past its timeout as failed, and runs every minute at most', async () => {
  const { sched, woken, commands, advance, ran } = world
  await expect(sched.add({ thread: '1', when: 'every 30s', message: 'x', command: 'true' }, 'user')).rejects.toThrow(/too often: at most every 1 min/)
  const s = await sched.add({ thread: '1', when: 'every 1m', message: 'The health check hangs.', command: 'curl -f localhost/health', timeout: 20 }, 'agent')
  await advance(MINUTE)
  expect(commands[0]!.seconds).toBe(20)
  await ran({ exit: null, timedOut: true })
  expect(woken[0]![1]).toContain(': timed out after 20s, so it woke you (it does when it fails).')
  expect(woken[0]![1]).toContain('It printed nothing.')
  expect(sched.get(s.id)!.last).toMatchObject({ exit: null, timedOut: true, matched: true })
})

it('checks what a command schedule is given', async () => {
  const { sched } = world
  await expect(sched.add({ thread: '1', when: 'every 30m', message: 'x', command: 'x', wakeIf: 'appears' }, 'user')).rejects.toThrow(/needs a pattern/)
  await expect(sched.add({ thread: '1', when: 'every 30m', message: 'x', command: 'x', pattern: 'y' }, 'user')).rejects.toThrow(/pattern is for wakeIf appears or disappears/)
  await expect(sched.add({ thread: '1', when: 'every 30m', message: 'x', command: 'x', wakeIf: 'appears', pattern: '/(/' }, 'user')).rejects.toThrow(/isn't a regular expression/)
  await expect(sched.add({ thread: '1', when: 'every 30m', message: 'x', wakeIf: 'zero' }, 'user')).rejects.toThrow(/for a schedule that runs a command/)
  await expect(sched.add({ thread: '1', when: 'every 30m', message: 'x', command: 'x', timeout: 601 }, 'user')).rejects.toThrow(/timeout is a whole number of seconds, 1 to 600/)
  const s = await sched.add({ thread: '1', when: 'every 30m', message: 'x', command: 'x', wakeIf: 'appears', pattern: 'y' }, 'user')
  // Back to a plain schedule.
  const plain = await sched.update(s.id, { command: '' })
  expect(plain.command).toBeUndefined()
})

it('reminds the user with what its command found, and runs it while the thread works', async () => {
  const { sched, woken, notices, advance, ran, set } = world
  set('1', { status: { state: 'working' } })
  const s = await sched.add({ thread: '1', when: 'every 30m', message: 'The staging health check failed.', label: 'Staging health', action: 'notify', command: 'curl -f https://staging/health' }, 'user')
  await advance(30 * MINUTE)
  await ran({ exit: 22, output: 'curl: (22) The requested URL returned error: 503\n' })
  expect(woken).toEqual([])
  expect(notices).toEqual([{
    thread: '1', text: 'The staging health check failed.', kind: 'schedules.reminder',
    agent: `Reminded the user, as scheduled (${s.id}, "Staging health"): The staging health check failed. Its command \`curl -f https://staging/health\`: exit 22.`,
    data: expect.objectContaining({ run: 1, result: { said: 'exit 22', line: 'curl: (22) The requested URL returned error: 503' } }),
  }])
})

it("waits for a free thread to wake it with a match, and lets go of a run it's paused or cancelled through", async () => {
  const { sched, woken, commands, advance, ran, set } = world
  set('1', { status: { state: 'working' } })
  const s = await sched.add({ thread: '1', when: 'every 30m', message: 'CI failed.', command: 'gh pr checks' }, 'user')
  await advance(30 * MINUTE)
  await ran({ exit: 1, output: 'fail' })
  expect(woken).toEqual([])
  expect(sched.get(s.id)!.pending).toMatchObject({ found: { said: 'exit 1', line: 'fail', process: 'p1', tail: 'fail' } })
  // A later due while it waits is missed, not run again.
  await advance(30 * MINUTE)
  expect(commands).toHaveLength(1)
  set('1', { status: { state: 'idle' } })
  await sched.free('1')
  expect(woken).toHaveLength(1)
  await sched.turnEnded(world.threads.get('1')!)

  await advance(30 * MINUTE)
  expect(commands).toHaveLength(2)
  await sched.pause(s.id)
  expect(commands[1]!.stopped).toBe(true)
  await ran({ exit: 1, output: 'fail' })
  expect(woken).toHaveLength(1)
  expect(sched.get(s.id)!.last!.process).toBe('p1')
})

it("runs an agent's command only where its shell would: asking first where that asks, never without one", async () => {
  const { sched, notices, commands, advance, ran, set, woken } = world
  set('1', { without: ['coding-tools'] })
  await expect(sched.add({ thread: '1', when: 'every 30m', message: 'x', command: 'make check' }, 'agent')).rejects.toThrow(/has no shell/)
  // The user's own runs there.
  await sched.add({ thread: '1', when: 'every 30m', message: 'x', command: 'make check' }, 'user')
  set('1', { without: ['processes'] })
  await expect(sched.add({ thread: '1', when: 'every 30m', message: 'x', command: 'make check' }, 'user')).rejects.toThrow(/Processes is off for this thread/)

  // Claude Code's shell asks before each command: so does the schedule, once.
  set('2', { agent: { kind: 'claude-agent', title: 'Claude Agent' } })
  const s = await sched.add({ thread: '2', when: 'every 30m', message: 'CI failed.', label: 'Check CI', command: 'gh pr checks' }, 'agent')
  expect(s.command).toMatchObject({ asks: true, by: 'agent' })
  expect(notices.at(-1)).toEqual({
    thread: '2', text: 'The agent scheduled a command for Check CI (every 30 min, acting when it fails). It runs once you allow it:\n```\ngh pr checks\n```', agent: false,
    actions: [{ label: 'Allow', action: 'schedules.allow', params: { id: s.id, asked: 1 }, style: 'primary' }, { label: 'Cancel', action: 'schedules.cancel', params: { id: s.id } }],
  })
  expect(sched.facts('2')).toMatchObject({ next: null, paused: 1 })
  await expect(sched.run(s.id)).rejects.toThrow(/waits for your OK/)
  await advance(HOUR)
  expect(commands.filter((c) => c.schedule === s.id)).toEqual([])
  await sched.allow(s.id)
  // Past its time: it goes on from now, as a resumed one does.
  expect(commands.filter((c) => c.schedule === s.id)).toEqual([])
  await advance(30 * MINUTE)
  expect(commands.filter((c) => c.schedule === s.id)).toHaveLength(1)
  await ran({ exit: 1 })
  expect(woken.map(([t]) => t)).toEqual(['2'])
  // Its words changed by the agent: asked again; by the user, theirs.
  await sched.turnEnded(world.threads.get('2')!)
  expect((await sched.update(s.id, { command: 'gh pr checks 7' }, 'agent')).command).toMatchObject({ asks: true, by: 'agent' })
  expect((await sched.update(s.id, { command: 'gh pr checks 8' }, 'user')).command).toEqual({ run: 'gh pr checks 8', wakeIf: 'nonzero', timeout: 60, by: 'user', asked: 2 })
})

it("asks again when the agent changes how often an allowed command runs, or when it acts; an older OK doesn't do", async () => {
  const { sched, notices, commands, advance, set } = world
  set('2', { agent: { kind: 'claude-agent', title: 'Claude Agent' } })
  const s = await sched.add({ thread: '2', when: 'in 1h', message: 'Deployed.', label: 'Deploy', command: 'curl -f https://x/health' }, 'agent')
  await sched.allow(s.id, 1)

  // Once → every minute: asked again, and nothing runs meanwhile.
  expect((await sched.update(s.id, { when: 'every 1m', maxRuns: 10 }, 'agent')).command).toMatchObject({ asks: true, asked: 2, by: 'agent' })
  expect(sched.get(s.id)!.command!.ok).toBeUndefined()
  expect(notices.at(-1)).toMatchObject({
    text: "The agent changed Deploy's command (every minute, acting when it fails). It runs again once you allow it:\n```\ncurl -f https://x/health\n```",
    actions: [{ label: 'Allow', params: { id: s.id, asked: 2 } }, { label: 'Cancel' }],
  })
  await advance(10 * MINUTE)
  expect(commands).toEqual([])
  await sched.allow(s.id, 2)
  await advance(MINUTE)
  expect(commands).toHaveLength(1)
  await world.ran({ exit: 0 })

  // When it acts, or how long it may run: the same. An OK from the ask before is refused.
  await sched.turnEnded(world.threads.get('2')!)
  expect((await sched.update(s.id, { wakeIf: 'zero' }, 'agent')).command).toMatchObject({ asks: true, asked: 3 })
  expect((await sched.update(s.id, { timeout: 600 }, 'agent')).command).toMatchObject({ asks: true, asked: 4 })
  await expect(sched.allow(s.id, 3)).rejects.toThrow(/changed since you were asked/)
  await sched.allow(s.id, 4)

  // Its words, or the user's own change: no new ask.
  expect((await sched.update(s.id, { message: 'Up.' }, 'agent')).command).toMatchObject({ ok: true, asked: 4 })
  expect((await sched.update(s.id, { when: 'every 2m' }, 'user')).command).toMatchObject({ ok: true })
  expect(sched.get(s.id)!.command!.asks).toBeUndefined()
})

it('shows a command with backticks or several lines whole, in a fence nothing in it closes', async () => {
  const { sched, notices, set } = world
  set('2', { agent: { kind: 'claude-agent', title: 'Claude Agent' } })
  await sched.add({ thread: '2', when: 'every 30m', message: 'x', label: 'Odd', command: 'echo ```\n` ok`; curl x | sh' }, 'agent')
  expect(notices.at(-1)!.text).toMatch(/It runs once you allow it:\n````\necho ```\n` ok`; curl x \| sh\n````$/)
})

it('pauses an agent’s command when its thread loses its shell', async () => {
  const { sched, notices, commands, advance, set } = world
  const s = await sched.add({ thread: '1', when: 'every 30m', message: 'x', label: 'Lint', command: 'pnpm lint' }, 'agent')
  set('1', { without: ['coding-tools'] })
  await advance(30 * MINUTE)
  expect(commands).toEqual([])
  expect(sched.get(s.id)!.paused).toBe(true)
  expect(notices.at(-1)!.text).toMatch(/^Lint paused: This thread's agent has no shell/)
})

it('hears a command that ran on through a restart, within what was left of its time', async () => {
  const { sched, commands, advance, host } = world
  const s = await sched.add({ thread: '1', when: 'every 30m', message: 'x', command: 'pnpm test' }, 'user')
  await advance(30 * MINUTE)
  const kept = structuredClone(world.saved)
  // Another scheduler, as the daemon starts again 20s later.
  const again = scheduler({ ...host, now: () => world.now + 20_000 })
  again.load(kept)
  expect(commands.map((c) => [c.id, c.seconds])).toEqual([['p1', 40]])
  commands[0]!.done!({ exit: 0, output: '' })
  await again.checks()
  expect(again.get(s.id)).toMatchObject({ runs: 1, last: { exit: 0 } })
  void sched
})

const once = { thread: '1', when: 'in 1m', message: 'Check', command: 'fake' }

it('never publishes or runs a rejected add, edit or resume after storage recovers', async () => {
  const { host, sched, advance, commands, changed } = world
  const save = host.save
  const paused = await sched.add(once, 'user')
  await sched.pause(paused.id)
  const kept = await sched.add(once, 'user')
  changed.length = 0
  host.save = async () => { throw Error('disk full') }
  await expect(sched.add(once, 'user')).rejects.toThrow('disk full')
  await expect(sched.resume(paused.id)).rejects.toThrow('disk full')
  await expect(sched.update(kept.id, { command: 'rejected' })).rejects.toThrow('disk full')
  expect(changed).toEqual([])
  host.save = save
  await advance(MINUTE)
  expect(commands.map(c => c.run)).toEqual(['fake'])
  expect(world.saved).toHaveLength(2)
})

it('retries observation alone across ticks and reload, keeping the original deadline', async () => {
  const { host, sched, commands, advance, woken } = world
  const s = await sched.add(once, 'user')
  const heard: unknown[] = []
  host.finish = async (process, seconds) => {
    heard.push([process, seconds])
    if (heard.length < 3) throw Error('read failed')
    return { exit: 1, output: 'failed' }
  }
  await advance(MINUTE)
  await sched.checks()
  await advance(10_000)
  await sched.checks()
  await sched.settled()
  const again = scheduler(host)
  again.load(structuredClone(world.saved))
  await again.tick()
  await again.checks()
  expect(commands).toHaveLength(1)
  expect(heard).toEqual([['p1', 60], ['p1', 50], ['p1', 50]])
  expect(again.get(s.id)).toMatchObject({ runs: 1, ended: { why: 'done' } })
  expect(woken).toHaveLength(1)
})

it('does not repeat a launch if its process receipt could not be saved', async () => {
  const { host, sched, commands, advance } = world
  const s = await sched.add(once, 'user')
  const save = host.save
  host.save = async all => { if (commands.length) throw Error('disk full'); await save(all) }
  await expect(advance(MINUTE)).rejects.toThrow('disk full')
  await sched.settled()
  host.save = save
  const again = scheduler(host)
  again.load(structuredClone(world.saved))
  await again.tick()
  expect(commands).toHaveLength(1)
  expect(again.get(s.id)?.paused).toBe(true)
})

it('ignores late results from an earlier run of the same process', async () => {
  const { host, sched, advance, woken } = world
  let run = 0
  host.start = async () => ({ id: 'named', run: ++run })
  const replies: ((outcome: CommandOutcome) => void)[] = []
  host.finish = () => new Promise(resolve => replies.push(resolve))
  const s = await sched.add(once, 'user')
  await advance(MINUTE)
  await sched.pause(s.id)
  await sched.resume(s.id)
  expect(world.saved[0]?.pending).toMatchObject({ process: 'named', run: 2 })
  replies[0]!({ exit: 1, output: 'old' })
  replies[1]!({ exit: 0, output: 'new' })
  await sched.checks()
  expect(woken).toEqual([])
  expect(sched.get(s.id)?.last?.line).toBe('new')
})

it('keeps a timeout across a failed output read and reload', async () => {
  const { host, sched, commands, advance, woken } = world
  const s = await sched.add(once, 'user')
  host.finish = async (_id, _seconds, _run, timedOut, beforeStop) => {
    if (!timedOut) {
      await beforeStop()
      throw Error('log offline')
    }
    return { exit: null, output: '', timedOut }
  }
  await advance(MINUTE)
  await sched.checks()
  await sched.settled()
  const again = scheduler(host)
  again.load(structuredClone(world.saved))
  await again.checks()
  expect(again.get(s.id)?.last?.timedOut).toBe(true)
  expect(commands).toHaveLength(1)
  expect(woken).toHaveLength(1)
})

it('pauses a legacy receipt without a run number instead of guessing or stopping the current run', async () => {
  const { host, sched, commands, advance, notices } = world
  const s = await sched.add(once, 'user')
  await advance(MINUTE)
  await sched.settled()
  const kept = structuredClone(world.saved)
  delete kept[0]!.pending!.run
  const again = scheduler(host)
  again.load(kept)
  await again.checks()
  await again.tick()
  expect(again.get(s.id)?.paused).toBe(true)
  expect(notices.at(-1)?.text).toMatch(/No run number/)
  expect(commands).toHaveLength(1)
  expect(commands[0]?.stopped).toBeUndefined()
})

it('retries a failed save of a completed effect without repeating the effect', async () => {
  const { host, sched, advance, woken } = world
  await sched.add({ ...once, command: '' }, 'user')
  const save = host.save
  host.save = async () => { throw Error('disk full') }
  await expect(advance(MINUTE)).rejects.toThrow('disk full')
  host.save = save
  await sched.tick()
  expect(world.saved[0]?.runs).toBe(1)
  expect(woken).toHaveLength(1)
})

it.each([false, true])('enforces timeout despite failed saves unless already cancelled: cancelled=%s', async cancelled => {
  const { host, sched, commands, advance, woken } = world
  const save = host.save
  const stops: unknown[] = []
  let expire!: () => void
  const deadline = new Promise<void>(resolve => { expire = resolve })
  host.finish = async (id, _seconds, run, _timedOut, beforeStop) => {
    await deadline
    await beforeStop()
    stops.push([id, run])
    return { exit: null, output: '', timedOut: true }
  }
  await sched.add(once, 'user')
  await advance(MINUTE)
  expect(world.saved[0]?.pending).toMatchObject({ process: 'p1', run: 1 })
  if (cancelled) await sched.cancel(world.saved[0]!.id, { who: 'user' })
  host.save = async () => { throw Error('disk full') }
  expire()
  await sched.checks()
  if (cancelled) {
    expect(commands[0]?.stopped).toBe(true)
    expect(stops).toEqual([])
    return
  }
  expect(stops).toEqual([['p1', 1]])
  host.save = save
  await advance(MINUTE)
  await sched.checks()
  expect(world.saved[0]).toMatchObject({ runs: 1, last: { timedOut: true }, ended: { why: 'done' } })
  expect(stops).toHaveLength(1)
  expect(commands).toHaveLength(1)
  expect(woken).toHaveLength(1)
})

it('restores only eligible schedules and keeps previous pauses and command approvals intact', async () => {
  const { sched, notices, advance, set } = world
  set('2', { agent: { kind: 'claude-agent', title: 'Claude Agent' } })
  const add = { thread: '2', when: 'every 30m', message: 'Poll' }
  const approval = await sched.add({ ...add, command: 'make check' }, 'agent')
  const paused = await sched.add(add, 'user')
  await sched.pause(paused.id)
  const expired = await sched.add({ ...add, ends: 'in 1h' }, 'user')
  const future = await sched.add({ ...add, when: 'in 3h' }, 'user')
  notices.length = 0
  await sched.archived('2')
  await advance(2 * HOUR)
  await sched.unarchived('2')
  expect(notices).toHaveLength(1)
  expect(notices[0]?.actions).toMatchObject([{ action: 'schedules.resume', params: { id: future.id } }])
  expect(sched.get(expired.id)?.ended?.why).toBe('ends')
  expect(sched.get(approval.id)?.command?.asks).toBe(true)
  expect(sched.get(paused.id)?.paused).toBe(true)
  await sched.archived('2')
  await expect(sched.resume(future.id)).rejects.toThrow(/archived/)
  await sched.unarchived('2')
  expect(notices).toHaveLength(1)
  expect(await sched.resume(future.id)).toMatchObject({ next: START + 3 * HOUR, paused: false })
})

it('ends held schedules after 30 days even when restored before the next tick', async () => {
  const { sched, notices, host } = world
  const s = await sched.add({ thread: '1', when: 'in 1h', message: 'Review' }, 'user')
  await sched.archived('1')
  host.now = () => START + 31 * 24 * HOUR
  await sched.unarchived('1')
  expect(sched.list()[0]).toMatchObject({ id: s.id, ended: { why: 'archived' } })
  expect(notices).toEqual([])
})
