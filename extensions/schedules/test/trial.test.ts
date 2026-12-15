import { strict as assert } from 'node:assert'
import { it } from 'vitest'
import type { ThreadInfo } from '@superegotools/protocol'
import { scheduler, type DeliveryFacts, type Disposition, type SchedulerHost, type CommandOutcome, type NewSchedule } from '../src/scheduler.ts'
import type { Schedule } from '../src/shared.ts'
import { MINUTE } from '../src/when.ts'

const base = { thread: 't', when: 'every 5m', message: 'result', command: 'fixture', wakeIf: 'zero', maxRuns: 20 } as const
const interval = 5 * MINUTE
const rules: readonly ((f: DeliveryFacts) => Disposition | undefined)[] = [
  f => f.receipt ? 'observe' : undefined,
  f => f.checking ? 'check' : undefined,
  f => f.blocked ? 'wait' : undefined,
  f => f.terminal ? 'terminal' : undefined,
  () => 'fire',
]
function ordered(f: DeliveryFacts): Disposition {
  for (const rule of rules) {
    const decision = rule(f)
    if (decision) return decision
  }
  throw Error('No disposition')
}

type Design = 'direct' | 'ordered'
function fixture(design: Design = 'direct') {
  const trace: unknown[] = []
  const effects: string[] = []
  const observations: ((result: CommandOutcome) => void)[] = []
  let saved: Schedule[] = []
  let starts = 0
  const env = { step: 0, busy: false, hold: false, ask: false, move: false, fail: '', failSave: false }
  function attempt(event: string) {
    trace.push([env.step, event])
    if (env.fail === event) { env.fail = ''; throw new Error(event) }
  }
  const host: SchedulerHost = {
    id: () => 's', now: () => Date.UTC(2026, 4, 5) + interval * env.step, started: 0, tz: () => 'UTC',
    info: async id => ({ id, status: { state: 'idle' }, agent: env.ask ? { kind: 'other', title: 'Other' } : undefined,
      continuedIn: env.move && id === 't' ? 'u' : undefined } as ThreadInfo),
    busy: () => env.busy, limits: () => ({ minInterval: 5, maxRuns: 20, days: 1, perThread: 5 }),
    start: async () => { attempt('start'); effects.push('start'); if (env.fail === 'receipt') env.fail = 'save'; return { id: 'p', run: ++starts } },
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
    save: async all => {
      if (env.failSave) throw Error('commit')
      attempt('save'); saved = structuredClone(all); trace.push(saved) },
    changed: ids => { trace.push(ids) },
  }
  let q = scheduler(host, design === 'ordered' ? ordered : undefined)
  return { env, trace, effects, observations, get q() { return q }, get disk() { return saved[0]! },
    async reload() { await q.settled(); q = scheduler(host, design === 'ordered' ? ordered : undefined); q.load(structuredClone(saved)) },
    async tick() { env.step++; await q.tick() },
    async result(exit = 0, extra: Partial<CommandOutcome> = {}) {
      observations.at(-1)!({ exit, output: String(env.step), ...extra }); await q.checks()
    },
  }
}

const cases = ['prompt', 'late', 'omit', 'file', 'continuous'] as const
async function episode(name: typeof cases[number], terminal: boolean, design: Design) {
  const f = fixture(design)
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
    assert.deepEqual(f.effects, ['start', 'start', 'start', name === 'file' ? 'notice' : 'wake'])
    assert.equal(f.disk.ended?.why, 'done')
    assert.equal(f.disk.lastRun, Date.UTC(2026, 4, 5) + 3 * interval)
    assert.equal(f.disk.next, null)
    if (name !== 'file') assert.match(JSON.stringify(f.trace), /its last run/)
  } else assert.deepEqual(counts, { prompt: [3,1,0], late: [4,2,0], omit: [13,11,0], file: [13,0,11], continuous: [13,12,0] }[name])
  return { counts, trace: f.trace }
}
const idleThread = { id: 't', status: { state: 'idle' } } as ThreadInfo
it.each(cases)('A/C and B/D: %s', async name => {
  for (const terminal of [false, true]) {
    const a = await episode(name, terminal, 'direct')
    assert.deepEqual(await episode(name, terminal, 'ordered'), a)
    console.log(name, terminal ? 'B/D' : 'A/C', a.counts)
  }
})

it('limits opt-in, preserves omission, asks again for expanded scope, clears inheritance', async () => {
  const f = fixture()
  f.env.ask = true
  const input = { ...base, stopOnMatch: true }
  for (const change of [{ when: 'in 5m' }, { command: '', wakeIf: undefined }, { until: 'later' }]) {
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

// Same event tape per pair; vary clock skips, busy periods, receipt latency and reloads.
const actions = ['wake', 'notify', 'both'] as const
async function tape(design: Design, action: typeof actions[number], terminal: boolean, seed: number) {
  const f = fixture(design)
  let state = seed
  const draw = () => (state = (Math.imul(state, 1664525) + 1013904223) >>> 0) >>> 24
  await f.q.add({ ...base, action, ...(terminal ? { stopOnMatch: true } : {}) }, 'agent')
  for (let i = 0; i < 10; i++) {
    const event = draw()
    f.env.busy = !!(event & 1)
    f.env.step += (event >> 1) & 1
    if (event & 4) await f.reload()
    await f.tick()
    if (event & 8) await f.q.tick()
    if (event & 16 && f.disk.pending?.process) await f.result((event >> 5) & 1, { stopped: !!(event & 64) })
    if (event & 128) { f.env.busy = false; await f.q.free('t') }
    if (f.disk.awaiting) await f.q.turnEnded(idleThread)
  }
  return [f.trace, f.effects, f.q.list()]
}
it.each(actions)('100 tapes per contract: %s', async action => {
  for (const terminal of [false, true]) for (let seed = 1; seed <= 100; seed++) {
    assert.deepEqual(await tape('ordered', action, terminal, seed), await tape('direct', action, terminal, seed), `${action}/${terminal}/${seed}`)
  }
})

const hit = { ...base, action: 'both', stopOnMatch: true } as const
for (const design of ['direct', 'ordered'] as const) {
  it(`${design}: observe beats redispatch`, async () => {
    const f = fixture(design)
    await f.q.add(hit, 'agent')
    await f.tick(); await f.tick()
    assert.deepEqual(f.effects, ['start'])
    assert.equal(f.observations.length, 1)
  })
  it(`${design}: check beats busy`, async () => {
    const f = fixture(design)
    f.env.busy = true
    await f.q.add(hit, 'agent'); await f.tick()
    assert.deepEqual(f.effects, ['start'])
  })
  it(`${design}: busy beats terminal, even over restart and ten ticks`, async () => {
    const f = fixture(design)
    await f.q.add(hit, 'agent'); await f.tick()
    f.env.busy = true
    await f.result(); await f.reload()
    for (let i = 0; i < 10; i++) await f.tick()
    assert.deepEqual(f.effects, ['start'])
    assert.ok(f.disk.pending?.found)
    for (const change of [{ stopOnMatch: false }, { command: 'new' }, { action: 'notify' as const }, { when: 'every 10m' }]) {
      await assert.rejects(f.q.update('s', change), /label/)
    }
    await f.q.update('s', { label: 'new' })
    f.env.move = true; f.env.busy = false
    await f.q.free('t')
    assert.equal(f.disk.thread, 'u')
    assert.equal(f.disk.missed, 10)
    assert.deepEqual(f.effects, ['start', 'notice', 'wake'])
  })
  it(`${design}: busy beats generic on a legacy payload`, async () => {
    const f = fixture(design)
    await f.q.add({ ...base, action: 'both' }, 'agent'); await f.tick()
    f.env.busy = true; await f.result()
    assert.deepEqual(f.effects, ['start'])
    f.env.busy = false; await f.q.free('t')
    assert.deepEqual(f.effects, ['start', 'notice', 'wake'])
    assert.ok(!f.disk.ended)
  })
  it(`${design}: terminal beats generic`, async () => {
    const f = fixture(design)
    await f.q.add(hit, 'agent'); await f.tick(); await f.result()
    assert.equal(f.disk.ended?.why, 'done')
    assert.ok(f.disk.awaiting)
    await f.reload(); await f.tick()
    assert.deepEqual(f.effects, ['start', 'notice', 'wake'])
  })
  it(`${design}: caps, deadline, manual while paused, timeout and stopped`, async () => {
    for (const reason of ['maxRuns', 'ends', 'done']) {
      const f = fixture(design)
      await f.q.add({ ...hit, wakeIf: 'nonzero', ...(reason === 'maxRuns' ? { maxRuns: 2 } : reason === 'ends' ? { ends: 'in 11m' } : {}) }, 'agent')
      await f.tick(); await f.result(1, { stopped: true })
      assert.equal(f.disk.runs, 1)
      if (reason === 'done') { await f.q.pause('s'); f.env.hold = true; await f.q.run('s') }
      else await f.tick()
      await f.result(0, { timedOut: true })
      assert.equal(f.disk.ended?.why, reason)
      assert.deepEqual(f.effects, ['start', 'start', 'notice', 'wake'])
    }
  })
  it(`${design}: old hit can't opt in, pause and archive discard, stale result can't win`, async () => {
    const f = fixture(design)
    await f.q.add(base, 'agent'); await f.tick(); f.env.busy = true; await f.result()
    await assert.rejects(f.q.update('s', { stopOnMatch: true }), /label/)
    await f.q.pause('s'); await f.q.update('s', { stopOnMatch: true }); await f.q.resume('s')
    await f.tick(); await f.q.archived('t'); await f.q.unarchived('t'); await f.q.resume('s'); await f.tick()
    f.env.busy = false
    f.observations[1]!({ exit: 0, output: 'old' }); await f.result(1)
    assert.deepEqual(f.effects, ['start', 'start', 'start'])
    assert.equal(f.disk.last?.matched, false)
  })
  it(`${design}: budget held after reminder; resume starts fresh`, async () => {
    const f = fixture(design)
    await f.q.add(hit, 'agent'); f.env.hold = true; await f.tick(); await f.result()
    assert.ok(f.disk.paused && !f.disk.pending && !f.disk.ended && !f.disk.runs)
    await f.reload(); await f.q.resume('s'); await f.tick(); await f.result(1)
    assert.deepEqual(f.effects, ['start', 'notice', 'start'])
  })
  it(`${design}: retry only unacknowledged channels after saved error`, async () => {
    for (const channel of ['notice', 'wake']) {
      const f = fixture(design)
      await f.q.add(hit, 'agent'); await f.tick(); f.env.fail = channel; await f.result()
      assert.equal(f.disk.error, channel)
      assert.equal(!!f.disk.pending?.reminded, channel === 'wake')
      assert.deepEqual([f.disk.ended, f.disk.runs], [undefined, 0])
      await f.reload(); await f.tick()
      assert.deepEqual(f.effects, ['start', 'notice', 'wake'])
      assert.equal(f.disk.ended?.why, 'done')
    }
  })
}

// A reload loses all dirty state, not effects already accepted by the host.
async function fault(design: Design, terminal: boolean, cut: string) {
  const f = fixture(design)
  await f.q.add({ ...hit, stopOnMatch: terminal }, 'agent')
  if (cut === 'fallback') {
    f.env.fail = 'save'; await f.tick()
    assert.deepEqual(f.effects, [])
    await f.reload(); await f.tick()
    assert.deepEqual(f.effects, ['start'])
  } else if (cut === 'receipt') {
    f.env.fail = 'receipt'; await assert.rejects(f.tick(), /save/)
    assert.ok(f.disk.paused && f.disk.error && !f.disk.pending)
    await f.reload(); await f.tick()
    assert.deepEqual(f.effects, ['start'])
  } else {
    await f.tick()
    f.env.busy = cut === 'match'
    if (cut === 'reminded') f.env.fail = 'wake'
    f.env.failSave = true
    await f.result()
    assert.equal(f.disk.pending?.run, 1)
    f.env.failSave = false; f.env.busy = false
    if (cut === 'dirty') await f.q.tick()
    await f.reload()
    if (cut !== 'dirty') await f.result()
    const before = cut === 'match' || cut === 'dirty' ? [] : cut === 'reminded' ? ['notice'] : ['notice', 'wake']
    assert.deepEqual(f.effects, ['start', ...before, 'notice', 'wake'])
    assert.equal(f.disk.runs, 1)
    assert.equal(!!f.disk.ended, terminal)
  }
  return [f.trace, f.effects]
}
it.each(['fallback', 'receipt', 'match', 'reminded', 'accepted', 'dirty'])('save failure: %s', async cut => {
  for (const terminal of [false, true]) {
    assert.deepEqual(await fault('direct', terminal, cut), await fault('ordered', terminal, cut))
  }
})
