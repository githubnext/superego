// Work done for a thread that the user follows and answers (the protocol's `Job`): a start at a place, an archive with
// its machine. Each has a row in the away database until it's over, and its output in a file beside it.
//
// A job is run from its top, by its `Flow`, as often as it takes: again after the daemon stopped, after the user tried
// again, and after each answer. A question ends the run it's asked in (`Suspended` is thrown through the handler), so
// nothing is held while the user thinks, however long; the answer is kept, and the next run is given it as it asks again.
import { AsyncLocalStorage } from 'node:async_hooks'
import { randomUUID } from 'node:crypto'
import { appendFileSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { placeKey, RpcError, type Job, type JobChoice, type MachineKind, type ModelCatalog, type ThreadPlace } from '@superegotools/protocol'
import type { JobHandle, JobQuestion } from './extension.ts'
import type { Store } from './parts.ts'

/** How much of a job's output is kept (characters, its newest), and how much one `job.log` gives. */
const LOG_KEPT = 2_000_000
const LOG_GIVEN = 400_000
/** How long the daemon, closing, waits for handlers to stop. */
const ENDING = 5_000
/** What the ids of jobs for what's left of a start begin with. */
export const LEFT = 'left.'

const SCHEMA = `CREATE TABLE IF NOT EXISTS jobs (
  id TEXT PRIMARY KEY, machine TEXT NOT NULL, thread TEXT NOT NULL, what TEXT NOT NULL, kind TEXT, token TEXT NOT NULL,
  running TEXT NOT NULL, shown TEXT NOT NULL, question TEXT, answers TEXT NOT NULL DEFAULT '{}', dropped INTEGER NOT NULL DEFAULT 0, logged INTEGER NOT NULL DEFAULT 0
) STRICT`

/** What of a job is drawn, besides what it's for: kept as its state changes, not at each step. */
type Shown = Pick<Job, 'state' | 'title' | 'detail' | 'items' | 'choices' | 'dialog' | 'since' | 'models'>
type Row = { id: string; machine: string; thread: string; what: Job['what']; kind: string | null; token: string; running: string; shown: string; question: string | null; answers: string; dropped: number; logged: number }
type Answer = { choice: string; value?: string }
/** How it shows while it runs: its title, and what may be done meanwhile. */
type Running = { title: string; choices?: JobChoice[] }
/** The question it's at: `once`, one that says what didn't work, whose answer is for that once in a run. */
type Asked = { id: string; once?: true }

/** A question of the core's own: as an extension's, but it may have a model picked. */
export type CoreQuestion = Omit<JobQuestion, 'choices'> & { choices: JobChoice[]; models?: ModelCatalog }

/** One run of a job, as its flow has it. After it ended, all it's told is ignored, and `ask` and `check` throw. */
export type JobRun = JobHandle & {
  question(question: CoreQuestion): Promise<Answer>
  /** Forget an answer: it turned out not to do. */
  forget(question: string): void
  /** Aborted as this run is over: given up, or a question asked. */
  readonly over: AbortSignal
  /** Throws if this run is over (given up, or suspended by a question a handler caught): called after what it waited on. */
  check(): void
}

/** What a failure is told as, and what may be done about it. */
export type Failure = { title: string; detail?: string; choices: JobChoice[] }
export type Flow = {
  /** Do it, from the top. Whoever finishes it closes the job. */
  run(job: string, run: JobRun): Promise<void>
  failed(job: string, error: unknown): Failure
  /** A choice of a failure's, or of those there are while it runs. */
  pick(job: string, choice: string): void | Promise<void>
  /** Given up, by a `cancel` choice. */
  cancel(job: string): void | Promise<void>
}

/**
 * `work`, an extension's, for as long as its run goes on. The run over, it's given `ms` to stop, and isn't waited for
 * after that: whoever began it sees that it isn't begun again beside itself.
 */
export async function whileOn<T>(work: Promise<T>, run: Pick<JobRun, 'over'>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  let over!: () => void
  const left = new Promise<never>((_done, fail) => { over = () => { timer = setTimeout(() => fail(new Error("It hasn't stopped")), ms) } })
  if (run.over.aborted) over()
  else run.over.addEventListener('abort', over, { once: true })
  try { return await Promise.race([work, left]) } finally { clearTimeout(timer); run.over.removeEventListener('abort', over) }
}

/** Thrown through a run that's over: at a question, or given up. */
class Ended extends Error {}

export type Jobs = ReturnType<typeof createJobs>

export function createJobs({ store, dir, publish, ending = ENDING }: {
  store: Store
  /** Where their output is kept: a folder of its own. */
  dir: string
  /** The JOBS value, as it changes. */
  publish(jobs: Record<string, Job>): void
  ending?: number
}) {
  store.run(SCHEMA)
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const flows = new Map<string, Flow>()
  /** Whose a job is: by what it is, or, for what a start left behind, by its id. */
  const flowOf = (row: Pick<Row, 'id' | 'what'>) => flows.get(row.id.startsWith(LEFT) ? LEFT : row.what)
  /** What each is at, by its id: said as it runs, not kept. */
  const steps = new Map<string, string>()
  const listeners = new Set<() => void>()
  type Live = { stop: AbortController; over: boolean; settled: Promise<void> }
  const live = new Map<string, Live>()
  let closed = false

  const rowOf = (id: string) => store.all<Row>('SELECT * FROM jobs WHERE id = ?', id)[0]
  const said = (row: Row): Job => {
    const shown = JSON.parse(row.shown) as Shown
    const step = shown.state === 'running' ? steps.get(row.id) : undefined
    return {
      id: row.id, token: row.token, what: row.what, ...shown, ...(step ? { detail: step } : {}),
      ...(row.logged ? { log: true } : {}), ...(row.kind ? { kind: JSON.parse(row.kind) as MachineKind } : {}),
    }
  }
  let telling = false
  const changed = () => {
    if (telling) return
    telling = true
    queueMicrotask(() => {
      telling = false
      if (closed) return
      publish(Object.fromEntries(store.all<Row>('SELECT * FROM jobs').map((row) => [placeKey(row), said(row)])))
      for (const listener of listeners) listener()
    })
  }
  /** What it shows from now, under a token of its own: an answer to what it showed before is stale. */
  const show = (id: string, shown: Shown, asked?: Asked) => {
    store.run('UPDATE jobs SET shown = ?, question = ?, token = ? WHERE id = ?', JSON.stringify(shown), asked ? JSON.stringify(asked) : null, randomUUID(), id)
    changed()
  }

  const file = (id: string) => join(dir, `${id}.log`)
  const read = (id: string) => { try { return readFileSync(file(id), 'utf8') } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return ''; throw error } }
  /** How many characters each one's file has, once counted. */
  const sizes = new Map<string, number>()
  function log(id: string, text: string) {
    if (!text) return
    const size = (sizes.get(id) ?? read(id).length) + text.length
    sizes.set(id, size)
    // Cut back only once it's half as much again, not at each line.
    if (size <= LOG_KEPT * 1.5) appendFileSync(file(id), text, { mode: 0o600 })
    else {
      const all = read(id) + text
      const kept = all.slice(-LOG_KEPT)
      writeFileSync(`${file(id)}.tmp`, kept, { mode: 0o600 })
      renameSync(`${file(id)}.tmp`, file(id))
      store.run('UPDATE jobs SET dropped = dropped + ? WHERE id = ?', all.length - kept.length, id)
      sizes.set(id, kept.length)
    }
    if (!rowOf(id)?.logged) { store.run('UPDATE jobs SET logged = 1 WHERE id = ?', id); changed() }
  }

  /** Run it from its top, once the run before it (if any) has settled. */
  // A run outlives whoever starts it. Use the daemon's context, not the caller's:
  // an archive begun inside machines.exclusive needs its own turn on that machine.
  const drive = AsyncLocalStorage.bind((id: string) => {
    const before = live.get(id)
    before?.stop.abort()
    const stop = new AbortController()
    const mine: Live = { stop, over: false, settled: Promise.resolve() }
    live.set(id, mine)
    mine.settled = (async () => {
      await before?.settled
      const row = rowOf(id)
      if (closed || stop.signal.aborted || !row) return
      const flow = flowOf(row)
      if (!flow) throw new Error(`Nothing runs a job that's a ${row.what}`)
      try {
        await flow.run(id, runOf(id, mine))
      } catch (error) {
        if (closed || mine.over || stop.signal.aborted || error instanceof Ended || !rowOf(id)) return
        const { title, detail, choices } = flow.failed(id, error)
        // Its detail is what the user is told; the rest is for the console.
        console.error(`${title}:`, error)
        show(id, { state: 'failed', title, ...(detail ? { detail } : {}), choices, since: Date.now() })
      } finally {
        mine.over = true
        steps.delete(id)
      }
    })().catch((error: unknown) => console.error(`Job ${id}:`, error)).finally(() => { if (live.get(id) === mine) live.delete(id) })
  })

  function runOf(id: string, mine: Live): JobRun {
    const over = () => closed || mine.over || mine.stop.signal.aborted || !rowOf(id)
    const check = () => { if (over()) throw new Ended('This run of the job is over') }
    const ended = new AbortController()
    /** Asked in this run already: a question that says what failed is asked anew when it fails again. */
    const seen = new Set<string>()
    async function question({ id: name, failed, choices, title, detail, items, dialog, models }: CoreQuestion): Promise<Answer> {
      check()
      const row = rowOf(id)!
      const answers = JSON.parse(row.answers) as Record<string, Answer>
      const given = Object.hasOwn(answers, name) ? answers[name] : undefined
      // An answer holds for the choices it was given among.
      if (given && !(failed && seen.has(name)) && choices.some((c) => c.id === given.choice)) { seen.add(name); return given }
      if (!choices.length) throw new Error(`${name}: a question with nothing to pick`)
      mine.over = true
      ended.abort()
      show(id, {
        state: failed ? 'failed' : 'asking', title, ...(detail ? { detail } : {}), ...(items ? { items } : {}), choices,
        ...(dialog ? { dialog } : {}), ...(models ? { models } : {}), since: Date.now(),
      }, { id: name, ...(failed ? { once: true } : {}) })
      throw new Ended(`Asked ${name}: the job goes on once it's answered`)
    }
    return {
      id, signal: mine.stop.signal, over: AbortSignal.any([ended.signal, mine.stop.signal]), check, question,
      step(text) { if (over()) return; steps.set(id, text); changed() },
      log(text) { if (!over()) log(id, text) },
      forget(name) {
        check()
        const answers = JSON.parse(rowOf(id)!.answers) as Record<string, Answer>
        delete answers[name]
        store.run('UPDATE jobs SET answers = ? WHERE id = ?', JSON.stringify(answers), id)
      },
      ask: async (asked) => (await question(asked)).choice,
    }
  }

  const running = ({ title, choices }: Running): Shown => ({ state: 'running', title, ...(choices?.length ? { choices } : {}), since: Date.now() })
  /** Shown running from now, and as it is each time it goes on. */
  const run = (id: string, how: Running) => {
    store.run('UPDATE jobs SET running = ? WHERE id = ?', JSON.stringify(how), id)
    show(id, running(how))
  }

  return {
    flow(what: Job['what'] | typeof LEFT, flow: Flow) { flows.set(what, flow) },
    get: (id: string): Job | undefined => { const row = rowOf(id); return row && said(row) },
    onChange(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener) } },
    /** A job there's to be, not run yet: inside a `Store.transaction`, with what it's about. */
    open({ id, at, what, kind, title, choices }: { id: string; at: ThreadPlace; what: Job['what']; kind?: MachineKind; title: string; choices: JobChoice[] }) {
      store.run('INSERT INTO jobs (id, machine, thread, what, kind, token, running, shown) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
        id, at.machine, at.thread, what, kind ? JSON.stringify(kind) : null, randomUUID(), JSON.stringify({ title, choices } satisfies Running), JSON.stringify(running({ title, choices })))
      changed()
    },
    /** Run it (again): shown running, by `title`. */
    go(id: string, title: string, choices: JobChoice[] = []) {
      steps.delete(id)
      run(id, { title, choices })
      drive(id)
    },
    /** It couldn't be done, and says so, though nothing's running it: what's been tried without a word. */
    fail(id: string, { title, detail, choices }: Failure) { show(id, { state: 'failed', title, ...(detail ? { detail } : {}), choices, since: Date.now() }) },
    /** Those cut short by the daemon stopping go on; one asking, or failed, waits as it did. */
    resume() {
      for (const row of store.all<Row>('SELECT * FROM jobs')) if ((JSON.parse(row.shown) as Shown).state === 'running') drive(row.id)
      changed()
    },
    /** It's another thread's from now, and about something else: the run it's in goes on. Inside a `Store.transaction`. */
    become(id: string, { at, what, title, choices }: { at: ThreadPlace; what: Job['what']; title: string; choices: JobChoice[] }) {
      store.run('UPDATE jobs SET machine = ?, thread = ?, what = ? WHERE id = ?', at.machine, at.thread, what, id)
      steps.delete(id)
      run(id, { title, choices })
    },
    /** What may be done while it runs, from now. */
    choices(id: string, choices: JobChoice[]) {
      const row = rowOf(id)
      if (!row) return
      const shown = JSON.parse(row.shown) as Shown
      const how = { title: (JSON.parse(row.running) as Running).title, choices }
      store.run('UPDATE jobs SET running = ? WHERE id = ?', JSON.stringify(how), id)
      if (shown.state === 'running') show(id, { ...running(how), since: shown.since })
    },
    /** End its run, if it has one: what its handler does after is ignored. Resolves once the handler has settled. */
    async stop(id: string) {
      const now = live.get(id)
      now?.stop.abort()
      await now?.settled
    },
    /** It's over: inside a `Store.transaction`, with what came of it. */
    close(id: string) {
      store.run('DELETE FROM jobs WHERE id = ?', id)
      steps.delete(id)
      sizes.delete(id)
      // Not the transaction's to undo, and nothing to it if it's rolled back: the job goes on with its output anew.
      rmSync(file(id), { force: true })
      changed()
    },
    /** `job.answer`. */
    async answer({ job: id, token, choice, value }: { job: string; token: string; choice: string; value?: string }) {
      const row = rowOf(id)
      // Checked and marked in one go: of two windows' answers, the second is stale.
      if (!row || row.token !== token) throw new RpcError('stale', 'This was answered already, or is over')
      const shown = JSON.parse(row.shown) as Shown
      const picked = shown.choices?.find((c) => c.id === choice)
      if (!picked) throw new RpcError('invalid', `${choice} isn't one of its choices`)
      if (picked.pick && !value) throw new RpcError('invalid', `${picked.label} needs what was picked`)
      const flow = flowOf(row)!
      if (!picked.cancel && row.question) {
        const asked = JSON.parse(row.question) as Asked
        const answers = { ...JSON.parse(row.answers) as Record<string, Answer>, [asked.id]: { choice, ...(value !== undefined ? { value } : {}) } }
        store.run('UPDATE jobs SET answers = ? WHERE id = ?', JSON.stringify(answers), id)
        show(id, running(JSON.parse(row.running) as Running))
        drive(id)
        return
      }
      show(id, shown, row.question ? JSON.parse(row.question) as Asked : undefined)
      await (picked.cancel ? flow.cancel(id) : flow.pick(id, choice))
    },
    /** `job.log`: from character `from` on, of all there ever was. */
    log({ job: id, from = 0 }: { job: string; from?: number }): { text: string; next: number } {
      const row = rowOf(id)
      if (!row) throw new RpcError('not_found', 'This is over: its output is gone')
      const text = read(id)
      const end = row.dropped + text.length
      const start = Math.max(from, row.dropped, end - LOG_GIVEN)
      return { text: start < end ? text.slice(start - row.dropped) : '', next: end }
    },
    /** As the daemon closes: every run is ended, and nothing's written after. */
    async end() {
      closed = true
      const runs = [...live.values()]
      for (const run of runs) run.stop.abort()
      // One deaf to that isn't waited on for ever: what it does after is ignored.
      let timer: ReturnType<typeof setTimeout> | undefined
      await Promise.race([Promise.all(runs.map((run) => run.settled)), new Promise<void>((resolve) => { timer = setTimeout(resolve, ending) })])
      clearTimeout(timer)
    },
  }
}
