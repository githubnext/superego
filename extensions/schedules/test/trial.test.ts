import { strict as assert } from 'node:assert'
import { it } from 'vitest'
import type { ThreadInfo } from '@superegotools/protocol'
import { scheduler, type SchedulerHost, type CommandOutcome, type NewSchedule } from '../src/scheduler.ts'
import type { Schedule } from '../src/shared.ts'
import { MINUTE } from '../src/when.ts'

const base = { thread: 't', when: 'every 5m', message: 'result', command: 'fixture', wakeIf: 'zero', maxRuns: 20 } as const
const interval = 5 * MINUTE
function fixture() {
  const trace: unknown[] = []
  const effects: string[] = []
  const observations: ((result: CommandOutcome) => void)[] = []
  let saved: Schedule[] = []
  let starts = 0
  const env = { step: 0, busy: false, hold: false, ask: false, move: false, fail: '' }
  function attempt(event: string) {
    trace.push([env.step, event])
    if (env.fail === event) { env.fail = ''; throw new Error(event) }
  }
  const host: SchedulerHost = {
    id: () => 's', now: () => Date.UTC(2026, 4, 5) + interval * env.step, started: 0, tz: () => 'UTC',
    info: async id => ({ id, status: { state: 'idle' }, agent: env.ask ? 'other' : undefined,
      continuedIn: env.move && id === 't' ? 'u' : undefined } as ThreadInfo),
    busy: () => env.busy, limits: () => ({ minInterval: 5, maxRuns: 20, days: 1, perThread: 5 }),
    start: async () => { attempt('start'); effects.push('start'); return { id: 'p', run: ++starts } },
    finish: async (_, seconds, run) => {
      trace.push(['observe', run, seconds])
      return new Promise(resolve => observations.push(resolve))
    },
    stop: async (_, run) => { trace.push(['stop', run]) },
    wake: async (s, firing) => {
      trace.push([s.thread, firing]); attempt('wake')
      if (env.hold && firing.budgeted) return { woke: false }
      effects.push('wake'); return { woke: true }
    },
    notice: async (id, text, options) => {
      trace.push([id, text, options]); if (options.kind) { attempt('notice'); effects.push('notice') }
    },
    save: async all => { attempt('save'); saved = structuredClone(all); trace.push(saved) },
    changed: ids => { trace.push(ids) },
  }
  let q = scheduler(host)
  return { env, trace, effects, observations, get q() { return q }, get disk() { return saved[0]! },
    async reload() { await q.settled(); q = scheduler(host); q.load(structuredClone(saved)) },
    async tick() { env.step++; await q.tick() },
    async result(exit = 0, extra: Partial<CommandOutcome> = {}) {
      observations.at(-1)!({ exit, output: String(env.step), ...extra }); await q.checks()
    },
  }
}

const cases = ['prompt', 'late', 'omit', 'file', 'continuous'] as const
async function episode(name: typeof cases[number], terminal = false) {
  const f = fixture()
  const input: NewSchedule = name === 'continuous' ? { ...base, wakeIf: 'changed' } :
    { ...base, ...(terminal ? { stopOnMatch: true } : { until: 'first hit' }), ...(name === 'file' ? { action: 'notify', wakeIf: 'appears', pattern: 'ready' } : {}) }
  await f.q.add(input, 'agent')
  for (let i = 1; i <= 13; i++) {
    await f.tick()
    if (f.disk.pending?.process) await f.result(i < 3 ? 1 : 0, name === 'file' && i >= 3 ? { output: 'ready' } : {})
    if (!terminal && ((name === 'prompt' && i === 3) || (name === 'late' && i === 4))) await f.q.cancel('s', { who: 'agent' })
    if (f.disk.awaiting) await f.q.turnEnded(idleThread)
    if (i === 3) await f.reload()
  }
  const counts = ['start', 'wake', 'notice'].map(key => f.effects.filter(x => x === key).length)
  if (terminal && name !== 'continuous') {
    assert.deepEqual(counts, name === 'file' ? [3,0,1] : [3,1,0])
    assert.equal(f.disk.ended?.why, 'done')
    assert.equal(f.disk.next, null)
    if (name !== 'file') assert.match(JSON.stringify(f.trace), /its last run/)
  } else assert.deepEqual(counts, { prompt: [3,1,0], late: [4,2,0], omit: [13,11,0], file: [13,0,11], continuous: [13,12,0] }[name])
  return { counts, trace: f.trace }
}
const idleThread = { id: 't', status: { state: 'idle' } } as ThreadInfo
it.each(cases)('A/B: %s', async name => {
  console.log(name, (await episode(name)).counts, (await episode(name, true)).counts)
})

it('limits opt-in, preserves omission, asks again for expanded scope, clears inheritance', async () => {
  const f = fixture()
  f.env.ask = true
  const input = { ...base, stopOnMatch: true }
  for (const change of [{ when: 'in 5m' }, { command: '' , wakeIf: undefined }, { until: 'later' }]) {
    await assert.rejects(f.q.add({ ...input, ...change } as NewSchedule, 'agent'), /stopOnMatch/)
  }
  await f.q.add(input, 'agent')
  await f.q.allow('s')
  await f.q.update('s', { label: 'new' })
  assert.ok(f.disk.stopOnMatch)
  await f.q.update('s', { stopOnMatch: false }, 'agent')
  assert.ok(f.disk.command?.asks)
  await f.tick()
  assert.deepEqual(f.effects, [])
  assert.ok(!f.disk.stopOnMatch)
  await f.q.update('s', { stopOnMatch: true })
  await f.q.update('s', { command: '' })
  assert.ok(!f.disk.stopOnMatch)
})
