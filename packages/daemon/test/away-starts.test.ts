// Starts at a place (away/starts.ts), with the machines' half faked (parts.ts's `Machines`) and a machine there that
// starts a thread once for each request, as a real one does: this daemon stopped at each step, every answer in every
// phase, and what was made for a start that's given up deleted, all of it, however late it came.
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { type Job, type MachineEntry, RpcError, type StartRefused, type ThreadInfo, type ThreadPlace } from '@superegotools/protocol'
import { createWent } from '../src/away/ended.ts'
import type { JobHandle, PlaceSpec, PlaceStart } from '../src/away/extension.ts'
import { createJobs } from '../src/away/jobs.ts'
import type { AtMachine, Machines, Owned, Store } from '../src/away/parts.ts'
import { createPlaces } from '../src/away/places.ts'
import { createStarts, type StartParams, type StartQueue } from '../src/away/starts.ts'
import { until } from './until.ts'

const kind = { icon: 'cloud', noun: 'VM', detail: 'Cubicle' }
const MODELS = { models: [{ value: 'openrouter/sonnet', label: 'Claude Sonnet', group: 'OpenRouter', thinking: ['low'] }, { value: 'openrouter/haiku', label: 'Claude Haiku', group: 'OpenRouter', thinking: [] }], default: { thinking: null } }

let dir: string, repo: string, db: DatabaseSync, store: Store
let running: { end(): Promise<void> }[]
const git = (...args: string[]) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'superego-starts-'))
  repo = join(dir, 'farm')
  execFileSync('git', ['init', '-q', '-b', 'main', repo])
  git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'first')
  db = new DatabaseSync(':memory:')
  let inside = false
  store = {
    transaction(run) {
      if (inside) return run()
      db.exec('BEGIN'); inside = true
      try { const result = run(); db.exec('COMMIT'); return result } catch (error) { db.exec('ROLLBACK'); throw error } finally { inside = false }
    },
    run: (sql, ...values) => { db.prepare(sql).run(...values) },
    all: <Row extends object>(sql: string, ...values: (string | number | null | Uint8Array)[]) => db.prepare(sql).all(...values) as Row[],
  }
  running = []
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(async () => {
  for (const home of running) await home.end()
  vi.restoreAllMocks()
  db.close()
  rmSync(dir, { recursive: true, force: true })
})

/** The world outside this daemon: the provider's machines, and the Superego on each. It outlives home. */
function world() {
  const machines = new Map<string, Owned>()
  const threads: { machine: string; id: string; params: StartParams }[] = []
  const calls: string[] = []
  const w = {
    machines, threads, calls,
    catalog: MODELS as typeof MODELS & { favourites?: { value: string; label: string; group: string }[] },
    profiles: ['lead'], features: ['start-once'],
    refuse: undefined as string | undefined,
    /** What becomes of the next asks for a thread: refused, lost before or after it's made, or the machine gone. */
    next: [] as ('refused' | 'lost' | 'made, lost' | 'gone' | 'held' | 'held, lost')[],
    gone: new Set<string>(),
    release: undefined as (() => void) | undefined,
    moved: [] as { start: string; to: ThreadPlace; refused?: string }[],
    make(start: PlaceStart) {
      const id = `m${machines.size + 1}`
      machines.set(id, { id, owner: 'vms', label: start.title, kind, thread: start.id })
      return id
    },
    /** Why it can't be stopped, while it can't. */
    stuck: undefined as string | undefined,
    async startThread(machine: string, params: StartParams): Promise<ThreadInfo | StartRefused> {
      const how = w.next.shift()
      if (how === 'refused') throw new RpcError('profile_not_allowed', 'Not allowed there', { data: { threadNotCreated: true } })
      if (how === 'lost') throw new RpcError('undecided', 'The link went')
      if (how === 'gone') { w.gone.add(machine); machines.delete(machine); throw new RpcError('gone', 'No such machine') }
      if (how?.startsWith('held')) await new Promise<void>((resolve) => { w.release = resolve })
      let made = threads.find((t) => t.params.requestId === params.requestId)
      if (!made) threads.push(made = { machine, id: String(threads.length + 12), params })
      if (how === 'made, lost' || how === 'held, lost') throw new RpcError('undecided', 'The link went')
      const info = { id: made.id, title: params.title } as ThreadInfo
      return w.refuse ? { thread: info, refused: w.refuse } : info
    },
  }
  return w
}
type World = ReturnType<typeof world>

/** This daemon's half: opened again on the same store, it's one started again. */
function home(w: World, { absent = 40, answering = 5_000, unknown = 5_000 }: { absent?: number; answering?: number; unknown?: number } = {}) {
  let shown: Record<string, Job> = {}
  const chains = new Map<string, Promise<unknown>>()
  const machines: Pick<Machines, 'get' | 'entry' | 'exclusive' | 'change'> = {
    get: (id) => w.machines.get(id),
    entry: (id) => w.machines.has(id) ? { id, label: id, state: 'connected', features: w.features } as MachineEntry : undefined,
    exclusive(id, work) {
      const at: AtMachine = {
        async up() { w.calls.push(`up ${id}`); if (!w.machines.has(id)) throw new RpcError('gone', 'No such machine') },
        async call(method, params) {
          if (method === 'profile.list') return w.profiles.map((name) => ({ name }))
          return w.startThread(id, params as StartParams)
        },
        models: async () => w.catalog, lost: async () => false, packed: async () => undefined,
        threads: async () => [], copyAll: async () => {},
        bar: async () => {}, unbar: () => {}, settle: async () => [], erase: async () => {},
        async unlink() { w.calls.push(`unlink ${id}`) },
      }
      const mine = (chains.get(id) ?? Promise.resolve()).then(() => work(at))
      chains.set(id, mine.catch(() => {}))
      return mine
    },
    change(id, patch) {
      if (patch === 'removed') { w.machines.delete(id); return }
      const { thread } = patch
      const was = w.machines.get(id)!
      if (thread !== undefined) w.machines.set(id, { ...was, ...(thread ? { thread } : {}) })
    },
  }
  const queue: StartQueue = {
    move(start, to, refused) { w.moved.push({ start, to, ...(refused ? { refused: `${refused.text}: ${refused.why}` } : {}) }) },
    drop(start) { w.calls.push(`drop ${start}`) },
  }
  const places = createPlaces({ offerTime: 50 })
  const jobs = createJobs({ store, dir: join(dir, 'away'), publish: (value) => { shown = value }, ending: 50 })
  const went = createWent(store)
  const starts = createStarts({
    store, machines, queue, places, jobs, went, madeFor: (start) => [...w.machines.values()].find((m) => m.thread === start)?.id, stop: async (_extension, machine) => { w.calls.push(`stop ${machine}`); if (w.stuck) throw new Error(w.stuck) },
    startHere: (params) => w.startThread('local', params),
    projectOf: async (cwd) => ({ root: cwd, name: 'Farm' }), modelLabel: (model) => model === 'anthropic/opus' ? 'Claude Opus' : undefined,
    extensionTitle: () => 'Cloud machines',
    times: { absent, askAgain: [5], discardAgain: 60_000, handover: 10_000, settling: 30, answering, unknown },
  })
  let over = false
  const it = {
    places, jobs, starts, went, all: () => shown,
    job: (id: string) => shown[`local/${id}`],
    info: (id: string) => starts.synthetic.list({ archived: false }).find((t) => t.id === id),
    answer: (id: string, choice: string, value?: string) => {
      const { token } = shown[`local/${id}`]!
      return jobs.answer({ job: id, token, choice, ...(value ? { value } : {}) })
    },
    boot() { starts.resume(); jobs.resume(); return it },
    async end() { if (over) return; over = true; starts.end(); await jobs.end() },
  }
  running.push(it)
  return it
}
type Home = ReturnType<typeof home>

const place = (w: World, more: Partial<PlaceSpec> = {}): PlaceSpec => ({
  id: 'vms', label: 'New VM', kind, starting: 'Starting a cloud VM', failed: "Couldn't start a cloud VM",
  offer: () => true, describe: () => ({}),
  prepare: async (start) => ({ machine: w.make(start), cwd: '/home/me/farm' }),
  async discard(id) { w.calls.push(`discard ${id}`) },
  ...more,
})
const ask = (more: object = {}) => ({ cwd: repo, place: 'vms', prompt: 'Fix the offline earnings. They are NaN.', ...more })
const movedTo = (h: Home, id: string) => until(() => h.info(id)?.movedTo !== undefined)
const failed = (h: Home, id: string) => until(() => h.job(id)?.state === 'failed')

it('starts a thread at a place: listed at once, made from the commit it was asked at, and gone over to in one go', async () => {
  const w = world(), h = home(w)
  git('branch', 'fix-the-offline-earnings')
  let given!: PlaceStart, job!: JobHandle, go!: () => void
  const held = new Promise<void>((resolve) => { go = resolve })
  h.places.add('vms', place(w, { async prepare(start, handle) { given = start; job = handle; handle.step('Running setup'); handle.log('line one\n'); await held; return { machine: w.make(start), cwd: '/home/me/farm' } } }))
  const attachments = [{ name: 'a.png', mimeType: 'image/png', data: 'AAAA' }]
  const asked = ask({ model: 'openrouter/sonnet', requestId: 'w1', options: { x: 1 }, attachments })
  const [start, twice] = await Promise.all([h.starts.start(asked), h.starts.start(asked)])
  expect(twice.id).toBe(start.id)
  expect(start).toMatchObject({ title: 'Fix the offline earnings.', cwd: repo, project: { name: 'Farm' }, chosen: { model: 'openrouter/sonnet' }, status: { state: 'working' } })
  await expect(h.starts.start({ ...asked, prompt: 'Else' })).rejects.toMatchObject({ kind: 'conflict' })
  await until(() => h.job(start.id)?.detail === 'Running setup')
  const commit = git('rev-parse', 'HEAD')
  expect(given).toEqual({ id: start.id, title: 'Fix the offline earnings.', cwd: repo, from: { commit, branch: 'main' }, branch: 'fix-the-offline-earnings-2' })
  // Held here whatever becomes of its branch.
  expect(git('rev-parse', `refs/superego/starts/${start.id}`)).toBe(commit)
  expect(h.starts.prompt(start.id)).toMatchObject({ id: start.id, prompt: true, attachments: [{ name: 'a.png', bytes: 3 }] })
  expect(h.job(start.id)).toMatchObject({ what: 'start', state: 'running', title: 'Starting a cloud VM', log: true, kind, choices: [{ id: 'here' }, { id: 'cancel', cancel: true }] })
  expect(h.jobs.log({ job: start.id })).toEqual({ text: 'line one\n', next: 9 })
  expect(h.jobs.log({ job: start.id, from: 9 })).toEqual({ text: '', next: 9 })
  go()
  await movedTo(h, start.id)
  expect(h.info(start.id)?.movedTo).toEqual({ machine: 'm1', thread: '12' })
  expect(w.threads).toHaveLength(1)
  expect(w.threads[0]!.params).toEqual({ model: 'openrouter/sonnet', prompt: asked.prompt, attachments, title: 'Fix the offline earnings.', cwd: '/home/me/farm', requestId: start.id, conversation: false, options: { x: 1, worktrees: false } })
  expect(w.machines.get('m1')?.thread).toBe('12')
  expect(w.moved).toEqual([{ start: start.id, to: { machine: 'm1', thread: '12' } }])
  expect(h.went.where({ machine: 'local', thread: start.id })).toEqual({ machine: 'm1', thread: '12' })
  await until(() => h.job(start.id) === undefined)
  expect(() => h.jobs.log({ job: start.id })).toThrow(/output is gone/)
  // What its handler says after is ignored.
  job.log('late'); job.step('late')
  expect(h.starts.prompt(start.id)).toBeUndefined()
  await until(() => !git('for-each-ref', 'refs/superego'))
  // Asked again under the same request, still it.
  expect(await h.starts.start(asked)).toMatchObject({ id: start.id, movedTo: { thread: '12' } })
})

it('goes on after this daemon stopped at each step: one machine, one thread', async () => {
  const w = world()
  let h = home(w)
  // While it's being made: run again from its top with the same id, taking up what's there.
  const prepare: PlaceSpec['prepare'] = async (start) => ({ machine: [...w.machines.values()].find((m) => m.thread === start.id)?.id ?? w.make(start), cwd: '/x' })
  let begun = 0
  h.places.add('vms', place(w, { async prepare(start, job) { begun++; w.make(start); await new Promise<void>((done) => { job.signal.addEventListener('abort', () => done()) }); return prepare(start, job) } }))
  const { id } = await h.starts.start(ask())
  await until(() => begun === 1)
  await h.end()
  expect(w.threads).toEqual([])
  // Asked for its thread, and stopped before the answer: which was made.
  h = home(w)
  h.places.add('vms', place(w, { prepare }))
  w.next = ['held, lost']
  h.boot()
  await until(() => w.release !== undefined)
  expect(h.job(id)?.choices).toBeUndefined()
  expect(h.starts.prompt(id)).toMatchObject({ sending: true })
  const ended = h.end()
  w.release!()
  await ended
  expect(w.threads).toHaveLength(1)
  expect(w.moved).toEqual([])
  h = home(w)
  h.places.add('vms', place(w, { prepare }))
  h.boot()
  await movedTo(h, id)
  expect(w.threads).toHaveLength(1)
  expect(w.machines.size).toBe(1)
  expect(w.moved).toHaveLength(1)
  await h.end()
  // Gone over to: nothing more is done, and it's still found.
  h = home(w).boot()
  expect(h.info(id)?.movedTo).toEqual({ machine: 'm1', thread: '12' })
  expect(w.moved).toHaveLength(1)
})

it("asks again for as long as nobody knows whether it started, refusing to give it up, and once it surely didn't, may be given up", async () => {
  const w = world(), h = home(w)
  h.places.add('vms', place(w))
  w.next = ['lost', 'made, lost', 'held']
  const { id } = await h.starts.start(ask())
  await until(() => w.release !== undefined)
  expect(h.job(id)?.detail).toBe('Finding out whether it started')
  await expect(h.answer(id, 'cancel')).rejects.toMatchObject({ kind: 'invalid' })
  await expect(h.starts.synthetic.answer(id, 'thread.archive', {}, {})).rejects.toMatchObject({ kind: 'too_late' })
  w.release!()
  await movedTo(h, id)
  expect(w.threads).toHaveLength(1)

  w.next = ['refused']
  const other = await h.starts.start(ask({ title: 'Other' }))
  await failed(h, other.id)
  expect(h.job(other.id)).toMatchObject({ title: "Couldn't start a cloud VM", detail: 'Not allowed there', choices: [{ id: 'again' }, { id: 'here' }, { id: 'cancel' }] })
  expect(h.info(other.id)?.status).toEqual({ state: 'error', msg: "Couldn't start a cloud VM: Not allowed there" })
  await h.answer(other.id, 'again')
  await movedTo(h, other.id)
  // The same machine, tried again.
  expect(w.machines.size).toBe(2)
})

it('goes over to a thread whose first message was refused, the message before what else is held', async () => {
  const w = world(), h = home(w)
  h.places.add('vms', place(w))
  w.refuse = 'Too long'
  const { id } = await h.starts.start(ask())
  await movedTo(h, id)
  expect(w.moved).toEqual([{ start: id, to: { machine: 'm1', thread: '12' }, refused: `${ask().prompt}: Too long` }])
})

it('is given up: listed as not started with its message until forgotten, and all that was made deleted, even what comes late', async () => {
  const w = world(), h = home(w)
  let finish!: () => void
  let fail = 2
  h.places.add('vms', place(w, {
    // Deaf to being given up: what it makes, it makes after.
    async prepare(start) { await new Promise<void>((resolve) => { finish = resolve }); w.make(start); return { machine: 'm1', cwd: '/x' } },
    async discard(id) {
      w.calls.push(`discard ${id}`)
      if (fail-- > 0) throw new Error('Cubicle answered 500')
      for (const [machine, { thread }] of w.machines) if (thread === id) w.machines.delete(machine)
    },
  }))
  const { id } = await h.starts.start(ask({ attachments: [{ name: 'a.txt', mimeType: 'text/plain', data: 'aGk=' }] }))
  await until(() => finish !== undefined)
  const { token } = h.job(id)!
  // Two windows at once: one is taken.
  const two = await Promise.allSettled([h.jobs.answer({ job: id, token, choice: 'cancel' }), h.jobs.answer({ job: id, token, choice: 'here' })])
  expect(two.map((t) => t.status)).toEqual(['fulfilled', 'rejected'])
  expect((two[1] as PromiseRejectedResult).reason).toMatchObject({ kind: 'stale' })
  await until(() => h.job(id) === undefined)
  expect(h.info(id)?.status).toEqual({ state: 'idle', msg: 'Not started' })
  // Not before what's making it is over.
  expect(w.calls).toEqual([])
  finish()
  await until(() => h.all()[`local/${id}`]?.state === 'failed')
  expect(h.all()[`local/${id}`]?.detail).toBe('Cubicle answered 500')
  // Still on record for the next daemon.
  await h.end()
  const after = home(w)
  after.places.add('vms', place(w, { async discard(start) { for (const [machine, { thread }] of w.machines) if (thread === start) w.machines.delete(machine) } }))
  after.boot()
  await until(() => w.machines.size === 0)
  await until(() => store.all('SELECT * FROM discards').length === 0)
  expect(w.threads).toEqual([])
  const answer = (method: string, params = {}) => after.starts.synthetic.answer(id, method, { thread: id, ...params }, {})
  expect(after.starts.prompt(id)?.text).toBe(ask().prompt)
  expect(await answer('thread.withdraw', { submission: id })).toEqual({ status: 'withdrawn', returned: { content: ask().prompt, attachments: [{ name: 'a.txt', mimeType: 'text/plain', data: 'aGk=' }] } })
  // Taken back: out of what's held, and answered the same until it's safe with who took it.
  expect(after.starts.prompt(id)).toBeUndefined()
  expect(await answer('thread.withdraw', { submission: id })).toMatchObject({ status: 'withdrawn' })
  await answer('thread.forget')
  expect(after.info(id)).toBeUndefined()
  expect(w.calls).toContain(`drop ${id}`)
  await expect(answer('thread.read')).rejects.toMatchObject({ kind: 'not_found' })
})

it('runs here instead, as it was asked for: from a question, a failure, or while it is made; its machine stopped, then deleted', async () => {
  for (const from of ['running', 'failed', 'asking'] as const) {
    const w = world(), h = home(w)
    let making = false
    h.places.add('vms', place(w, from === 'running' ? { prepare: (start, job) => new Promise((_done, fail) => { making = true; w.make(start); job.signal.addEventListener('abort', () => fail(new Error('stopped'))) }) } : {}))
    if (from === 'failed') w.next = ['refused']
    const { id } = await h.starts.start(ask({ title: from, ...(from === 'asking' ? { model: 'anthropic/opus' } : {}) }))
    await until(() => from === 'running' ? making : h.job(id)?.state === from)
    await h.answer(id, 'here')
    await movedTo(h, id)
    expect(w.threads).toEqual([{ machine: 'local', id: '12', params: { prompt: ask().prompt, cwd: repo, title: from, requestId: id, ...(from === 'asking' ? { model: 'anthropic/opus' } : {}) } }])
    expect(h.info(id)?.movedTo).toEqual({ machine: 'local', thread: '12' })
    await until(() => store.all('SELECT * FROM discards').length === 0)
    const deleted = w.calls.filter((c) => !c.startsWith('up'))
    // Made while it was running, too, though it never got to say so.
    expect(deleted).toEqual(['unlink m1', 'stop m1', `discard ${id}`])
    expect(w.machines.size).toBe(0)
    await h.end()
  }
})

it("asks which model when the one picked isn't there, and about a profile that isn't, never swapping by itself", async () => {
  const w = world()
  let h = home(w)
  w.catalog = { ...MODELS, favourites: [{ value: 'openrouter/haiku', label: 'Claude Haiku', group: 'OpenRouter' }] }
  h.places.add('vms', place(w))
  const { id } = await h.starts.start(ask({ model: 'anthropic/opus', thinking: 'high', profile: 'mine' }))
  await until(() => h.job(id)?.state === 'asking')
  expect(h.job(id)).toMatchObject({
    title: "Claude Opus isn't on this VM. Which model instead?", models: w.catalog,
    choices: [{ id: 'model:openrouter/haiku', label: 'Claude Haiku', detail: 'OpenRouter' }, { id: 'model:openrouter/sonnet' }, { id: 'model', pick: 'model' }, { id: 'here' }, { id: 'cancel' }],
  })
  expect(h.info(id)?.status).toMatchObject({ state: 'blocked', kind: 'question' })
  await expect(h.answer(id, 'model')).rejects.toMatchObject({ kind: 'invalid' })
  // One that isn't there either: asked again.
  await h.answer(id, 'model', 'anthropic/other')
  await until(() => h.job(id)?.state === 'asking')
  await h.answer(id, 'model:openrouter/haiku')
  await until(() => h.job(id)?.state === 'asking' && h.job(id)!.title.includes('profile'))
  // Remembered across a restart, which leaves the question as it was.
  await h.end()
  h = home(w)
  h.places.add('vms', place(w))
  h.boot()
  await until(() => h.job(id)?.state === 'asking')
  expect(h.job(id)?.title).toBe("The mine profile isn't on this VM")
  await h.answer(id, 'without')
  await movedTo(h, id)
  expect(w.threads[0]!.params).toMatchObject({ model: 'openrouter/haiku', noProfile: true })
  expect(w.threads[0]!.params).not.toHaveProperty('thinking')
  expect(w.threads[0]!.params).not.toHaveProperty('profile')
  expect(w.machines.size).toBe(1)
})

it('says what a machine lacks: a Superego that starts a thread once, any model at all', async () => {
  const w = world(), h = home(w)
  h.places.add('vms', place(w))
  w.features = []
  const { id } = await h.starts.start(ask())
  await failed(h, id)
  expect(h.job(id)?.detail).toBe('Superego on the VM is too old')
  w.features = ['start-once']
  w.catalog = { models: [], default: { thinking: null } }
  await h.answer(id, 'again')
  await until(() => h.job(id)?.detail === 'No model is signed in on this VM')
  w.catalog = MODELS
  await h.answer(id, 'again')
  await movedTo(h, id)
})

it('makes another machine once the first is gone, saying the thread may have run when it was asked for', async () => {
  const w = world(), h = home(w)
  h.places.add('vms', place(w))
  w.next = ['gone']
  const { id } = await h.starts.start(ask())
  await failed(h, id)
  expect(h.job(id)).toMatchObject({ detail: 'The VM is gone. The thread may have run on it for a while.', choices: [{ id: 'again' }, { id: 'cancel' }] })
  await h.answer(id, 'again')
  await movedTo(h, id)
  expect(w.threads).toHaveLength(1)
})

it("waits for its extension, says it isn't on, and goes on by itself once it is; one reloaded meanwhile makes it again", async () => {
  const w = world(), h = home(w)
  let begun = 0
  const seen: AbortSignal[] = []
  const slow = place(w, { prepare: (_start, job) => new Promise((_done, fail) => { begun++; seen.push(job.signal); job.signal.addEventListener('abort', () => fail(new Error('torn down'))) }) })
  const off = h.places.add('vms', slow)
  const { id } = await h.starts.start(ask())
  await until(() => begun === 1)
  off()
  expect(seen[0]!.aborted).toBe(true)
  h.places.add('vms', slow)()
  await failed(h, id)
  expect(h.job(id)?.detail).toBe("Cloud machines isn't on")
  await h.end()
  const after = home(w)
  after.boot()
  after.places.add('vms', place(w))
  await movedTo(after, id)
  expect(w.machines.size).toBe(1)
})

it('starts on a kept machine that sleeps, by its id: woken, in a folder of its own, and never deleted', async () => {
  const w = world(), h = home(w)
  w.machines.set('box', { id: 'box', owner: 'vms', label: 'Beefy', kind })
  w.next = ['refused']
  const { id } = await h.starts.start({ cwd: '/home/me/x', place: 'box', prompt: 'Go', profile: 'lead' })
  await failed(h, id)
  expect(h.job(id)).toMatchObject({ title: "Couldn't start it on Beefy", choices: [{ id: 'again' }, { id: 'cancel' }] })
  await h.answer(id, 'again')
  await movedTo(h, id)
  expect(w.threads[0]).toMatchObject({ machine: 'box', params: { cwd: '/home/me/x', profile: 'lead', conversation: false } })
  expect(w.machines.get('box')).not.toHaveProperty('thread')
  w.next = ['refused']
  const other = await h.starts.start({ cwd: '/home/me/x', place: 'box', prompt: 'Go' })
  await failed(h, other.id)
  await h.answer(other.id, 'cancel')
  expect(store.all('SELECT * FROM discards')).toEqual([])
  w.machines.set('own', { id: 'own', owner: 'vms', label: 'x', kind, thread: '9' })
  await expect(h.starts.start({ cwd: '/x', place: 'own' })).rejects.toThrow(/belongs to another thread/)
})

it("refuses what can't start at a place, before anything is kept", async () => {
  const w = world(), h = home(w)
  h.places.add('vms', place(w))
  await expect(h.starts.start(ask({ place: 'nope' }))).rejects.toMatchObject({ kind: 'not_found' })
  for (const more of [{ conversation: true }, { parent: '1' }, { parentAt: { machine: 'a', thread: '1' } }]) await expect(h.starts.start(ask(more))).rejects.toMatchObject({ kind: 'invalid' })
  const empty = join(dir, 'empty')
  execFileSync('git', ['init', '-q', empty])
  await expect(h.starts.start(ask({ cwd: empty }))).rejects.toThrow(/no commit to start from/)
  expect(h.starts.synthetic.list({ archived: false })).toEqual([])
  // A folder that's no repository starts from nothing.
  let given: PlaceStart | undefined
  h.places.add('files', place(w, { id: 'files', prepare: async (start) => { given = start; return { machine: w.make(start), cwd: '/x' } } }))
  const plain = join(dir, 'plain')
  execFileSync('mkdir', [plain])
  writeFileSync(join(plain, 'a'), '')
  await h.starts.start(ask({ cwd: plain, place: 'files' }))
  await until(() => given !== undefined)
  expect(given).not.toHaveProperty('from')
  expect(given).not.toHaveProperty('branch')
})

it('lists what is offered in a folder, one that fails or is slow with why, and asks nothing more of it', async () => {
  const w = world(), h = home(w)
  h.places.add('a', place(w, { id: 'a', label: 'A' }))
  h.places.add('b', place(w, { id: 'b', offer: () => ({ unavailable: 'No key' }) }))
  h.places.add('c', place(w, { id: 'c', offer: () => undefined }))
  h.places.add('d', place(w, { id: 'd', offer: () => new Promise(() => {}) }))
  h.places.add('e', place(w, { id: 'e', offer: () => { throw new Error('Broken') } }))
  const list = await h.places.list({ cwd: repo })
  expect(list.map(({ id, unavailable }) => [id, unavailable])).toEqual([['a', undefined], ['b', 'No key'], ['d', "It didn't answer in time"], ['e', 'Broken']])
  await expect(h.places.describe({ place: 'zzz', cwd: repo })).rejects.toMatchObject({ kind: 'not_found' })
})

it("runs a job from its top after each answer, asks once for what's answered, and again for what failed again", async () => {
  const w = world(), h = home(w)
  let runs = 0, tries = 0
  const swallowed: string[] = []
  h.places.add('vms', place(w, { async prepare(start, job) {
    runs++
    const size = await job.ask({ id: 'size', title: 'Which size?', choices: [{ id: 's', label: 'S' }, { id: 'l', label: 'L' }] }).catch((error: Error) => { swallowed.push(error.message); return 's' })
    for (;;) {
      if (++tries > 3) break
      const next = await job.ask({ id: 'room', title: 'No room', failed: true, choices: [{ id: 'again', label: 'Again' }, { id: 'stop', label: 'Stop', cancel: true }] })
      expect(next).toBe('again')
    }
    return { machine: w.make({ ...start, title: size }), cwd: '/x' }
  } }))
  const { id } = await h.starts.start(ask())
  await until(() => h.job(id)?.state === 'asking')
  // A handler that caught what ended it goes on for nobody: nothing it does after counts.
  await until(() => swallowed.length === 1)
  expect(w.machines.size).toBe(0)
  tries = 0
  await h.answer(id, 'l')
  await failed(h, id)
  expect(h.job(id)?.title).toBe('No room')
  expect(runs).toBe(2)
  await h.answer(id, 'again')
  // Given the answer once in this run, then asked anew.
  await failed(h, id)
  expect(runs).toBe(3)
  await h.answer(id, 'again')
  await movedTo(h, id)
  expect([...w.machines.values()][0]!.label).toBe('l')
})

it("keeps the newest of a job's output, by where it was in all there ever was, its owner's alone to read", async () => {
  const w = world(), h = home(w)
  let job!: JobHandle
  h.places.add('vms', place(w, { prepare: (_start, handle) => { job = handle; return new Promise(() => {}) } }))
  const { id } = await h.starts.start(ask())
  await until(() => job !== undefined)
  const line = `${'x'.repeat(999)}\n`
  for (let n = 0; n < 3_100; n++) job.log(line)
  job.log('the end')
  const { text, next } = h.jobs.log({ job: id })
  expect(next).toBe(3_100_007)
  expect(text).toHaveLength(400_000)
  expect(text.endsWith('the end')).toBe(true)
  expect(h.jobs.log({ job: id, from: next - 7 })).toEqual({ text: 'the end', next })
  const { statSync } = await import('node:fs')
  const { size, mode } = statSync(join(dir, 'away', `${id}.log`))
  expect(size).toBeLessThan(3_000_001)
  expect(mode & 0o777).toBe(0o600)
})

it('given up twice, keeps its messages until it is forgotten: archived by two windows at once, and again after a restart', async () => {
  const w = world()
  let h = home(w)
  h.places.add('vms', place(w, { prepare: (_start, job) => new Promise((_done, fail) => { job.signal.addEventListener('abort', () => fail(new Error('stopped'))) }) }))
  const { id } = await h.starts.start(ask())
  await until(() => h.job(id) !== undefined)
  const archive = () => h.starts.synthetic.answer(id, 'thread.archive', { thread: id }, {})
  expect(await Promise.all([archive(), archive()])).toEqual([{ notes: {} }, { notes: {} }])
  await h.end()
  h = home(w).boot()
  expect(await archive()).toEqual({ notes: {} })
  expect(h.starts.prompt(id)?.text).toBe(ask().prompt)
  expect(w.calls).not.toContain(`drop ${id}`)
})

it('starts nothing on a kept machine that is being put away: asked for then, or waiting to be tried again', async () => {
  const w = world(), h = home(w)
  w.machines.set('box', { id: 'box', owner: 'vms', label: 'Beefy', kind })
  w.next = ['refused']
  const { id } = await h.starts.start({ cwd: '/home/me/x', place: 'box', prompt: 'Go' })
  await failed(h, id)
  w.machines.set('box', { ...w.machines.get('box')!, reserved: 'job' })
  await expect(h.starts.start({ cwd: '/home/me/x', place: 'box', prompt: 'Go' })).rejects.toMatchObject({ kind: 'busy' })
  const ups = w.calls.length
  await h.answer(id, 'again')
  await until(() => h.job(id)?.detail === 'Beefy is being deleted')
  expect(w.threads).toEqual([])
  expect(w.calls).toHaveLength(ups)
})

it('says what of a given up start is left, and may cost, until it is gone: forgotten or run here, with Try again', async () => {
  for (const how of ['cancel', 'here'] as const) {
    const w = world(), h = home(w)
    let broken = true
    h.places.add('vms', place(w, { async discard() { if (broken) throw new Error('Cubicle answered 500') } }))
    w.next = ['refused']
    w.stuck = 'no answer'
    const { id } = await h.starts.start(ask())
    await failed(h, id)
    await h.answer(id, how)
    if (how === 'here') await movedTo(h, id)
    const at = how === 'here' ? 'local/12' : `local/${id}`
    await until(() => h.all()[at]?.state === 'failed')
    expect(h.all()[at]).toMatchObject({ what: 'delete', title: "The VM isn't deleted yet, and may still cost", detail: 'Cubicle answered 500', choices: [{ id: 'again', label: 'Try again' }] })
    if (how === 'cancel') {
      // Its messages taken back, it stays listed for what's left of it alone.
      await h.starts.synthetic.answer(id, 'thread.forget', { thread: id }, {})
      expect(h.info(id)?.status).toMatchObject({ state: 'error', msg: expect.stringContaining('may still cost') })
      expect(h.starts.prompt(id)).toBeUndefined()
    }
    // Stopped, it costs nothing: only that it's there is said.
    w.stuck = undefined
    const again = () => { const { id: job, token } = h.all()[at]!; return h.jobs.answer({ job, token, choice: 'again' }) }
    await again()
    await until(() => h.all()[at]?.title === "The VM isn't deleted yet" && h.all()[at]?.state === 'failed')
    broken = false
    await again()
    await until(() => h.all()[at] === undefined)
    if (how === 'cancel') await until(() => h.info(id) === undefined)
    expect(store.all('SELECT * FROM discards')).toEqual([])
    expect(store.all('SELECT * FROM jobs')).toEqual([])
    await h.end()
  }
})

it("says what's left is there while its extension isn't on, or what was making it won't stop, and runs here all the same", async () => {
  const w = world(), h = home(w)
  const off = h.places.add('vms', place(w))
  w.next = ['refused']
  const { id } = await h.starts.start(ask())
  await failed(h, id)
  off()
  await h.answer(id, 'cancel')
  await until(() => h.all()[`local/${id}`]?.state === 'failed')
  expect(h.all()[`local/${id}`]?.detail).toBe("Cloud machines isn't on")
  h.places.add('vms', place(w))
  await until(() => h.all()[`local/${id}`] === undefined)
  // Deaf to being given up: it's not waited for to go on here, only to delete what it makes.
  let making!: (at: { machine: string; cwd: string }) => void
  h.places.add('deaf', place(w, { id: 'deaf', prepare: () => new Promise((resolve) => { making = resolve }) }))
  const other = await h.starts.start(ask({ place: 'deaf' }))
  await until(() => making !== undefined)
  await h.answer(other.id, 'here')
  await movedTo(h, other.id)
  await until(() => h.all()['local/12']?.state === 'failed')
  expect(h.all()['local/12']?.detail).toBe("What was making it hasn't stopped yet")
  expect(w.calls).not.toContain(`discard ${other.id}`)
  making({ machine: 'none', cwd: '/' })
  await until(() => w.calls.includes(`discard ${other.id}`))
  await until(() => h.all()['local/12'] === undefined)
})

it('lists the starts there are without reading those long gone over, nor their files, each time it is asked', async () => {
  const w = world(), h = home(w)
  h.places.add('vms', place(w))
  const { id } = await h.starts.start(ask())
  await movedTo(h, id)
  await new Promise((resolve) => setTimeout(resolve, 20))
  store.run('UPDATE starts SET went = 1')
  const { id: other } = await h.starts.start(ask({ title: 'Other' }))
  await movedTo(h, other)
  await new Promise((resolve) => setTimeout(resolve, 20))
  const reads = vi.spyOn(store, 'all')
  expect(h.starts.synthetic.list({ archived: false }).map((t) => t.id)).toEqual([other])
  h.starts.synthetic.list({ archived: false })
  h.starts.synthetic.list({ archived: false })
  expect(reads.mock.calls.filter(([sql]) => /FROM starts/.test(sql)).length).toBeLessThanOrEqual(1)
})

it("stops finding out whether it started after a while: failed, with its VM to be deleted, its messages kept, and another made", async () => {
  const w = world(), h = home(w, { answering: 20, unknown: 60 })
  h.places.add('vms', place(w))
  // Asked for, and never answered: it doesn't hold the machine for ever.
  w.next = Array.from({ length: 50 }, () => 'held' as const)
  const { id } = await h.starts.start(ask())
  await failed(h, id)
  expect(h.job(id)).toMatchObject({ detail: "Couldn't find out whether it started. It may have run.", choices: [{ id: 'again' }, { id: 'delete', label: 'Delete the VM', style: 'danger' }] })
  // It may rest meanwhile; and it's still not known, so it isn't given up.
  expect(h.starts.using(w.machines.get('m1')!)).toBe(false)
  await expect(h.starts.synthetic.answer(id, 'thread.archive', { thread: id }, {})).rejects.toMatchObject({ kind: 'too_late' })
  await h.answer(id, 'again')
  await until(() => h.job(id)?.state === 'running')
  await failed(h, id)
  expect(w.machines.size).toBe(1)
  await h.answer(id, 'delete')
  await until(() => h.job(id)?.detail === 'The VM is deleted. The thread may have run on it for a while.')
  expect(h.job(id)?.choices).toMatchObject([{ id: 'again' }, { id: 'cancel' }])
  expect(w.calls.filter((c) => !c.startsWith('up'))).toEqual(['unlink m1', 'stop m1', `discard ${id}`])
  expect(w.machines.size).toBe(0)
  expect(h.starts.prompt(id)?.text).toBe(ask().prompt)
  w.next = []
  await h.answer(id, 'again')
  await movedTo(h, id)
  expect(w.threads).toHaveLength(1)
})

it("on a kept machine that never answers, is let go of rather than its machine deleted", async () => {
  const w = world(), h = home(w, { answering: 20, unknown: 30 })
  w.machines.set('box', { id: 'box', owner: 'vms', label: 'Beefy', kind })
  w.next = Array.from({ length: 50 }, () => 'held' as const)
  const { id } = await h.starts.start({ cwd: '/home/me/x', place: 'box', prompt: 'Go' })
  await failed(h, id)
  expect(h.job(id)?.choices).toMatchObject([{ id: 'again' }, { id: 'leave', label: 'Stop waiting' }])
  await h.answer(id, 'leave')
  await until(() => h.job(id) === undefined)
  expect(h.info(id)?.status).toEqual({ state: 'idle', msg: 'Not started' })
  expect(h.starts.prompt(id)?.text).toBe('Go')
  expect(w.machines.has('box')).toBe(true)
  expect(store.all('SELECT * FROM discards')).toEqual([])
})

it('takes the machine its extension made though it was reloaded as it answered, and makes no other', async () => {
  const w = world(), h = home(w)
  let made = 0
  const spec = place(w, { async prepare(start) { made++; const machine = w.make(start); off(); return { machine, cwd: '/x' } } })
  const off = h.places.add('vms', spec)
  const { id } = await h.starts.start(ask())
  await movedTo(h, id)
  expect(made).toBe(1)
  expect(w.machines.size).toBe(1)
})
