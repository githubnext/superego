// Putting a machine away with what's on it: the thread it belongs to archived, or a kept one deleted. A job each: the
// machine is reserved (nothing here writes to it), its owner brings home what's to outlive it, that's checked, every
// thread there is copied whole, and it's looked at one last time with everything there stopped. Only then, in one
// transaction, are the copies kept for good and the machine being deleted: from there it only goes forward. Anything
// failing before that keeps the machine and its thread as they were.
// One that sleeps, and was packed for this as it went to sleep, is put away by that without being started (`asleep`).
import { randomUUID } from 'node:crypto'
import { keptAt, RpcError, type JobChoice, type Json, type MachineKind, type ThreadEnded, type ThreadInfo } from '@superegotools/protocol'
import { git } from '../git.ts'
import { shortPath } from '../host.ts'
import { isBusy, type CopyStore } from './copies.ts'
import type { Brought, JobHandle } from './extension.ts'
import { whileOn, type Failure, type JobRun, type Jobs } from './jobs.ts'
import type { Owners } from './machines.ts'
import type { AtMachine, Machines, Owned, Store } from './parts.ts'

/** How long an owner has to put back what a last look stopped, and to print what's there. */
const STARTING = 5 * 60_000
const PRINTING = 10 * 60_000
/** How long it has to bring home what's there, while it asks nothing. */
const ARCHIVING = 60 * 60_000
/** Before a machine that wasn't deleted is asked to be again, the last repeated. */
const AGAIN_IN = [60_000, 300_000, 900_000]
/** How often what's there may change under a last look, before it's the user's to say. */
const ROUNDS = 3
/** How long a handler is waited for once its run is over, or its extension went. */
const SETTLING = 30_000
/** How often, and how far apart, one that's there again is asked before it's taken for not being. */
const OWNER_TRIES = 20
const OWNER_WAIT = 250

/**
 * `thread`: the one the machine belongs to; none, a kept machine's. `phase`: `bringing` until it can only go forward,
 * then `deleting`. `stopped`: what's there was (or is being) stopped for the last look, and is to be put back if it isn't
 * the last. `leave`: the user keeps it: put back what was stopped, and it's over. `back`: messages not sent go back to the
 * user with the thread. `absent`: it waits for its extension, and goes on by itself.
 */
const SCHEMA = `CREATE TABLE IF NOT EXISTS archives (
  id TEXT PRIMARY KEY, machine TEXT NOT NULL UNIQUE, owner TEXT NOT NULL, thread TEXT, label TEXT NOT NULL, kind TEXT NOT NULL,
  phase TEXT NOT NULL, stopped INTEGER NOT NULL DEFAULT 0, leave INTEGER NOT NULL DEFAULT 0, back INTEGER NOT NULL DEFAULT 0, absent INTEGER NOT NULL DEFAULT 0
) STRICT`
type Row = {
  id: string; machine: string; owner: string; thread: string | null; label: string; kind: string
  phase: 'bringing' | 'deleting'; stopped: number; leave: number; back: number; absent: number
}

const AGAIN: JobChoice = { id: 'again', label: 'Try again', style: 'primary' }
const BACK: JobChoice = { id: 'back', label: 'Take them back' }

/** Why it isn't put away, as the user is told it, with what may be done besides trying again and keeping it. */
class NotPutAway extends Error {
  readonly more: JobChoice[]
  constructor(why: string, more: JobChoice[] = []) { super(why); this.more = more }
}
const reason = (error: unknown) => error instanceof Error ? error.message : String(error)
const kindOf = (error: unknown) => error instanceof RpcError ? error.kind : undefined

export type Archives = ReturnType<typeof createArchives>

export function createArchives({ store, machines, copies, jobs, owners, starting, extensionTitle, times = {} }: {
  store: Store
  machines: Machines
  copies: Pick<CopyStore, 'keep' | 'keptOf'>
  jobs: Jobs
  owners: Pick<Owners, 'ask' | 'has' | 'onChange'>
  /** Whether a thread was asked for on a machine, and may be starting there. */
  starting(machine: string): boolean
  extensionTitle(name: string): string
  times?: { again?: number[]; settling?: number; archiving?: number }
}) {
  store.run(SCHEMA)
  const { again = AGAIN_IN, settling = SETTLING, archiving = ARCHIVING } = times
  let closed = false
  const retries = new Map<string, { tries: number; timer?: ReturnType<typeof setTimeout> }>()

  const rows = () => store.all<Row>('SELECT * FROM archives')
  const rowOf = (id: string) => store.all<Row>('SELECT * FROM archives WHERE id = ?', id)[0]
  const of = (machine: string) => store.all<Row>('SELECT * FROM archives WHERE machine = ?', machine)[0]
  const nounOf = (row: Row) => (JSON.parse(row.kind) as MachineKind).noun
  /** Its thread's archive isn't, or a kept one stays. */
  const keep = (row: Row): JobChoice => ({ id: 'keep', label: row.thread ? 'Keep working' : 'Keep it', cancel: true })
  const titleOf = (row: Row) => row.phase === 'deleting' ? `Deleting the ${nounOf(row)}` : row.leave ? `Keeping the ${nounOf(row)}` : row.thread ? 'Archiving' : `Deleting ${row.label}`
  const go = (id: string) => { const row = rowOf(id)!; jobs.go(id, titleOf(row), row.phase === 'deleting' || row.leave ? [] : [keep(row)]) }

  /** Begin: called with the machine to itself (`Machines.exclusive`), and there from as it returns. */
  function begin(machine: Owned) {
    if (of(machine.id)) return
    if (starting(machine.id)) throw new RpcError('busy', `A thread is being started on the ${machine.kind.noun}`, { hint: 'Try again once it has.' })
    const id = randomUUID()
    store.transaction(() => {
      store.run("INSERT INTO archives (id, machine, owner, thread, label, kind, phase) VALUES (?, ?, ?, ?, ?, ?, 'bringing')", id, machine.id, machine.owner, machine.thread ?? null, machine.label, JSON.stringify(machine.kind))
      const row = rowOf(id)!
      machines.change(machine.id, { reserved: id })
      jobs.open({ id, at: { machine: machine.id, thread: machine.thread ?? '' }, what: machine.thread ? 'archive' : 'delete', kind: machine.kind, title: titleOf(row), choices: [keep(row)] })
    })
    go(id)
  }

  /** It's over: whatever came of it, nothing more is to be done. */
  const over = (id: string, also: () => void = () => {}) => {
    store.transaction(() => {
      also()
      store.run('DELETE FROM archives WHERE id = ?', id)
      jobs.close(id)
    })
    clearTimeout(retries.get(id)?.timer)
    retries.delete(id)
  }

  // ── Brought home ────────────────────────────────────────────────────────────────────────────────────────────────

  const working = (row: Row, threads: Pick<ThreadInfo, 'title'>[]) =>
    new NotPutAway(threads.length === 1 && threads[0]!.title ? `“${threads[0]!.title}” is working on the ${nounOf(row)}` : `${threads.length || 'Some'} threads are working there`)

  /** The handlers not over yet, by machine: one that never ends holds up its own, not the machine. */
  const handling = new Map<string, Promise<unknown>>()
  const waited = (work: Promise<unknown>) => Promise.race([work.then(() => {}, () => {}), new Promise<void>((resolve) => { setTimeout(resolve, settling).unref?.() })])

  /** Its owner's `archive`, run as a job's handler. */
  async function bring(row: Row, threads: ThreadInfo[], run: JobRun, pack?: Json): Promise<Brought | 'start'> {
    const before = handling.get(row.machine)
    if (before) await waited(before)
    run.check()
    if (handling.has(row.machine)) throw new NotPutAway(`${extensionTitle(row.owner)} hasn't stopped what it was at the last time`)
    let handler: Promise<Brought | 'start'> | undefined
    try {
      const brought = await whileOn(owners.ask(row.owner, (owner, call) => {
        const signal = AbortSignal.any([run.signal, call.signal])
        const told = <A extends unknown[]>(tell: (...args: A) => void) => (...args: A) => { if (!signal.aborted) tell(...args) }
        const handle: JobHandle = {
          id: row.id, signal, step: told(run.step), log: told(run.log),
          ask: (question) => signal.aborted ? Promise.reject(signal.reason as Error) : run.ask(question),
        }
        const thread = row.thread ? threads.find((t) => t.id === row.thread) : undefined
        if (row.thread && !thread) throw new Error("Its thread isn't there any more")
        const begun = handler = owner.archive({ machine: row.machine, ...(thread ? { thread } : {}), threads, ...(pack !== undefined ? { pack } : {}) }, handle, call)
        handling.set(row.machine, begun)
        const ended = () => { if (handling.get(row.machine) === begun) handling.delete(row.machine) }
        void begun.then(ended, ended)
        return begun
      }, archiving), run, settling)
      run.check()
      return brought
    } catch (error) {
      // Not run again beside itself, in the next of its extension.
      if (kindOf(error) === 'unowned' && handler) await waited(handler)
      // Suspended by a question, or given up: that, not what came through its extension.
      run.check()
      throw error
    }
  }

  /** Every commit it says was brought here is in a branch or tag of the user's own there. */
  async function checked(row: Row, { checkouts }: Brought) {
    // An extension's answer, whatever its types say: one that names nothing to check says so with none, not by leaving it out.
    if (!Array.isArray(checkouts)) throw new NotPutAway(`${extensionTitle(row.owner)} didn't say what it brought here`)
    for (const { checkout, commits } of checkouts) {
      if (!checkout || !Array.isArray(commits)) throw new NotPutAway(`${extensionTitle(row.owner)} didn't say where it brought what`)
      for (const commit of commits) {
        if (!/^[0-9a-f]{40,64}$/.test(commit)) throw new NotPutAway(`${extensionTitle(row.owner)} named a commit that isn't one`)
        const holds = await git(checkout, ['for-each-ref', '--count=1', '--format=%(refname)', `--contains=${commit}`, 'refs/heads', 'refs/tags']).catch((error: unknown) => {
          console.error(`Whether ${checkout} has ${commit}:`, error)
          return ''
        })
        if (!holds) throw new NotPutAway(`Commit ${commit.slice(0, 10)} isn't in any branch in ${shortPath(checkout)}`)
      }
    }
  }

  /** What a last look stopped, put back: the machine is used again. */
  async function putBack(row: Row, at: AtMachine) {
    await owners.ask(row.owner, (owner, call) => owner.start(row.machine, call), STARTING).catch(async (error: unknown) => {
      // Not there to be put back: `run` finds it off the list, its threads kept.
      if (kindOf(error) !== 'unowned' && await at.lost()) throw new RpcError('gone', `The ${nounOf(row)} is gone`)
      throw error
    })
    at.unbar()
    await at.up()
    await at.call('machine.quiesce', { off: true })
    store.run('UPDATE archives SET stopped = 0 WHERE id = ?', row.id)
  }

  /** Messages not sent keep it, until the user takes them back. */
  async function unsent(row: Row, at: AtMachine) {
    const waiting = (await at.settle()).reduce((n, { messages }) => n + messages.length, 0)
    if (waiting && !row.back) throw new NotPutAway(waiting === 1 ? "A message wasn't sent" : `${waiting} messages weren't sent`, [BACK])
  }

  /**
   * One that sleeps, put away by what was brought here as it went to sleep, without starting it: a machine that's stopped
   * doesn't change. The same is checked here as of one that's up; the last look is that it's in that sleep still. False:
   * it takes the machine itself.
   */
  async function asleep(row: Row, at: AtMachine, run: JobRun): Promise<boolean> {
    const was = await at.packed()
    run.check()
    if (!was) return false
    run.step(`Checking what the ${nounOf(row)} went to sleep with`)
    await unsent(row, at)
    run.check()
    let brought: Brought | 'start'
    try {
      brought = await bring(row, was.threads, run, was.pack)
      if (brought !== 'start') await checked(row, brought)
    } catch (error) {
      // Given up, or asking; or with nobody to go on with.
      run.check()
      if (kindOf(error) === 'unowned') throw error
      console.error(`The ${nounOf(row)} is woken to be put away:`, error)
      return false
    }
    if (brought === 'start') return false
    run.check()
    if (!await at.packed()) return false
    run.check()
    forward(rowOf(row.id)!, brought.ended)
    return true
  }

  /** All of it, with the machine to itself, up to where it's only to be deleted. */
  async function putAway(id: string, at: AtMachine, run: JobRun) {
    if (!rowOf(id)!.stopped && await asleep(rowOf(id)!, at, run)) return
    run.check()
    for (let round = 1; ; round++) {
      const row = rowOf(id)!
      if (row.stopped) { run.step('Putting back what was stopped'); await putBack(row, at); run.check() }
      if (machines.entry(row.machine)?.state !== 'connected') run.step(`Waking the ${nounOf(row)}`)
      await at.up()
      run.check()
      if (!machines.entry(row.machine)?.features?.includes('start-once')) throw new NotPutAway(`Superego on the ${nounOf(row)} is too old for this: update it first`)
      const threads = await at.threads()
      const busy = threads.filter(isBusy)
      if (busy.length) throw working(row, busy)
      await unsent(row, at)
      run.check()

      const brought = await bring(row, threads, run)
      if (brought === 'start') throw new NotPutAway(`${extensionTitle(row.owner)} didn't say what it brought here`)
      await checked(row, brought)
      run.check()
      run.step('Copying its conversations here')
      await at.copyAll(threads)
      run.check()

      // The last look: from here nothing begins there, then nothing runs.
      run.step(`Looking at the ${nounOf(row)} one last time`)
      try { await at.call('machine.quiesce', {}) } catch (error) {
        if (kindOf(error) === 'busy') throw working(row, ((error as RpcError).data?.threads as string[] | undefined ?? []).map((thread) => ({ title: threads.find((t) => t.id === thread)?.title ?? '' })))
        throw error
      }
      await at.copyAll(await at.threads())
      run.check()
      // Written before anything's stopped: whatever happens next, it's put back unless it's deleted.
      store.run('UPDATE archives SET stopped = 1 WHERE id = ?', id)
      try {
        await at.bar()
        const print = await owners.ask(row.owner, (owner, call) => owner.print(row.machine, { last: true }, call), PRINTING)
        run.check()
        if (print === brought.print) return forward(rowOf(id)!, brought.ended)
        if (round === ROUNDS) throw new NotPutAway(`What's on the ${nounOf(row)} keeps changing`)
      } catch (error) {
        run.check()
        await putBack(row, at).catch((failed: unknown) => console.error(`Putting back what was stopped on machine ${row.machine}:`, failed))
        throw error
      }
    }
  }

  /** Nothing of it is lost: its threads are this daemon's own from now, and it's only to be deleted. */
  function forward(row: Row, ended: ThreadEnded) {
    store.transaction(() => {
      const held = store.all<{ thread: string }>('SELECT DISTINCT thread FROM held WHERE machine = ?', row.machine)
      copies.keep(row.machine, () => ended)
      for (const { thread } of held) {
        const to = copies.keptOf(row.machine, thread)
        if (to) machines.giveBack({ machine: row.machine, thread }, to, `It wasn't sent before the ${nounOf(row)} was put away`)
      }
      machines.deleting(row.machine)
      const kept = row.thread ? copies.keptOf(row.machine, row.thread) : undefined
      store.run("UPDATE archives SET phase = 'deleting', stopped = 0, thread = ? WHERE id = ?", kept ?? null, row.id)
      jobs.become(row.id, { at: kept ? { machine: 'local', thread: kept } : { machine: row.machine, thread: '' }, what: 'delete', title: titleOf({ ...row, phase: 'deleting' }), choices: [] })
    })
  }

  // ── Deleted ─────────────────────────────────────────────────────────────────────────────────────────────────────

  async function erase(id: string, at: AtMachine) {
    await at.erase()
    const row = rowOf(id)!
    const daemon = machines.get(row.machine)?.daemon
    over(id, () => {
      machines.change(row.machine, 'removed')
      if (daemon) said(daemon, `The ${nounOf(row)} is deleted.`)
    })
  }
  /** What every thread kept from a machine (its daemon's id) ended with, and that the machine is deleted, now that it is. */
  function said(daemon: string, more: string) {
    for (const { thread, ended } of store.all<{ thread: string; ended: string | null }>("SELECT thread, ended FROM copies WHERE machine = ''")) {
      if (!ended || keptAt(thread)?.machine !== daemon) continue
      const was = JSON.parse(ended) as ThreadEnded
      store.run("UPDATE copies SET ended = ? WHERE machine = '' AND thread = ?", JSON.stringify({ ...was, detail: was.detail ? `${was.detail} ${more}` : more }), thread)
    }
  }

  /** One whose owner has just come back may still be told it isn't there (its link asked before it was): asked again. */
  async function withOwner(row: Row, run: JobRun, work: () => Promise<void>) {
    for (let tries = 1; ; tries++) {
      try { return await work() } catch (error) {
        if (kindOf(error) !== 'unowned' || !owners.has(row.owner) || tries === OWNER_TRIES) throw error
        await new Promise<void>((resolve) => { setTimeout(resolve, OWNER_WAIT) })
        run.check()
      }
    }
  }

  const flow = {
    async run(id: string, run: JobRun) {
      const row = rowOf(id)
      if (!row) return
      store.run('UPDATE archives SET absent = 0 WHERE id = ?', id)
      try {
        if (row.leave && !row.stopped) return over(id, () => { if (machines.get(row.machine)) machines.change(row.machine, { reserved: null }) })
        await withOwner(row, run, () => machines.exclusive(row.machine, async (at) => {
          run.check()
          if (row.leave) {
            await putBack(row, at)
            return over(id, () => machines.change(row.machine, { reserved: null }))
          }
          if (rowOf(id)!.phase === 'bringing') await putAway(id, at, run)
          await erase(id, at)
        }))
      } catch (error) {
        // Gone at its provider: what's here of its threads was kept as that was found out, and there's nothing to delete.
        if (rowOf(id) && !machines.get(row.machine)) return over(id)
        throw error
      }
    },
    failed(id: string, error: unknown): Failure {
      const row = rowOf(id)!
      const noun = nounOf(row)
      const absent = kindOf(error) === 'unowned'
      const why = absent ? `${extensionTitle(row.owner)} isn't on` : reason(error)
      if (absent) store.run('UPDATE archives SET absent = 1 WHERE id = ?', id)
      if (row.phase === 'deleting' || row.leave) {
        if (!absent) later(id)
        return row.leave
          ? { title: `The ${noun} is kept, but isn't back up yet`, detail: why, choices: [AGAIN] }
          : { title: `The ${noun} isn't deleted yet`, detail: why, choices: [AGAIN] }
      }
      return { title: `${row.thread ? 'Not archived' : 'Not deleted'}: ${why}`, detail: `The ${noun} is kept.`, choices: [AGAIN, ...(error instanceof NotPutAway ? error.more : []), keep(row)] }
    },
    pick(id: string, choice: string) {
      if (choice === BACK.id) store.run('UPDATE archives SET back = 1 WHERE id = ?', id)
      else if (choice !== AGAIN.id) throw new RpcError('invalid', `${choice} isn't something to do with this`)
      retries.delete(id)
      go(id)
    },
    /** Kept: its thread as it was, with what was brought home so far. */
    cancel(id: string) {
      const row = rowOf(id)
      if (!row || row.phase === 'deleting') throw new RpcError('too_late', row ? `The ${nounOf(row)} is being deleted` : 'It is over')
      store.run('UPDATE archives SET leave = 1 WHERE id = ?', id)
      go(id)
    },
  }
  jobs.flow('archive', flow)
  jobs.flow('delete', flow)

  /** What only goes forward is tried again by itself. */
  function later(id: string) {
    const retry = retries.get(id) ?? { tries: 0 }
    clearTimeout(retry.timer)
    retry.timer = setTimeout(() => { if (!closed && rowOf(id)) go(id) }, again[Math.min(retry.tries++, again.length - 1)])
    retry.timer.unref?.()
    retries.set(id, retry)
  }
  owners.onChange((extension) => {
    if (closed || !owners.has(extension)) return
    for (const row of rows()) if (row.absent && row.owner === extension) go(row.id)
  })

  return {
    begin,
    /** Whether a machine is wanted up now: it's being put away, and that isn't waiting on the user. */
    using: (machine: Owned) => { const row = of(machine.id); return row !== undefined && jobs.get(row.id)?.state === 'running' },
    /** Those whose machine was found gone meanwhile are over. */
    sweep() { for (const row of rows()) if (!machines.get(row.machine) && jobs.get(row.id)?.state !== 'running') over(row.id) },
    /** Taken up as this daemon starts, before `jobs.resume`: what failed and only goes forward, or waited for its extension. */
    resume() {
      for (const row of rows()) {
        if (jobs.get(row.id)?.state !== 'failed') continue
        if (row.absent ? owners.has(row.owner) : row.phase === 'deleting' || row.leave) go(row.id)
      }
    },
    end() { closed = true; for (const { timer } of retries.values()) clearTimeout(timer) },
  }
}
