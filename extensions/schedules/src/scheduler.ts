// schedules: the scheduler, apart from the daemon so tests drive it with their own clock and threads. It keeps every
// schedule of the machine, says which are due (`tick`, from the daemon's timer and its minute's tick), and fires them.
// A wake goes once its thread is free: not in a run, not waiting on the user (a question, a permission, a sign-in), not
// stuck. A wake due while its thread is busy waits (`pending`), one firing at most: what comes due meanwhile is missed,
// not stacked, and an interval's next run counts from when it went, so a long run doesn't bring two back to back. A
// reminder (notify) doesn't wait: a notice in the thread, no run, is fine while it works.
//
// Missed runs (the machine asleep, Superego not running) fire once, late, saying how late and how many were skipped; a
// one-shot fires however late. A repeating one whose end passed meanwhile ends instead, saying so. An archived thread's
// schedules wait (`held`) up to 30 days. On return, active ones stay paused until the user chooses to resume.
// Two wakes in a row whose run failed pause it (no burning tokens on a broken thread), as does
// the thread's wake budget (the core's) being spent.
//
// A schedule with a command runs it first, each time, as a process of its thread (host.start), without waiting for the
// thread: one run at a time, stopped past its timeout. What it does then (the wake, the reminder) goes only when the
// result matches its condition, carrying the result; else the run is kept as its last, quietly, and counts as a run but
// not in the wake budget. A command an agent wrote runs only where its shell would: a Superego thread with its coding
// tools; a thread whose shell asks before each command (Claude Code's) waits for the user's OK first.
//
// Every change is saved at once (`host.save`) and told (`host.changed`), so the window and the facts follow. What a
// schedule is, checked, and what a firing comes to, without state of their own, are in shape.ts.
import { createHash } from 'node:crypto'
import { RpcError, type ThreadInfo } from '@superegotools/protocol'
import { CAPS, phaseOf, REMINDER, runWords, visibleSchedule, wakeIfWords, type Action, type Command, type CommandRun, type EndedWhy, type Reminder, type Schedule } from './shared.ts'
import {
  clearCommandRun, commandChanged, factsOf, fenced, firing, HELD_FOR, idle, invalid, KEPT_FOR, lastLine, lastLines, live, matched, mayRun, mergeUpdateInput,
  nextOnResume, plural, read, shape, upcoming, wakeContext, wakes, type Limits, type NewSchedule, type ScheduleChange, type ShapeOptions,
} from './shape.ts'
import { howWords, parseWhen, repeats, runsBetween, shortDuration, shortWhen } from './when.ts'

/** What a notice in a thread says, beyond its text. */
export type NoticeOptions = {
  /** Tell the agent too: its text (`true`), or these words. */
  agent: boolean | string
  actions?: NoticeButton[]
  /** Drawn by the window as this kind (a reminder), given `data`. */
  kind?: string
  data?: Reminder
  /** Routine (the agent's own doing, said for the record): it doesn't make the thread unread. */
  quiet?: boolean
}

/** What the scheduler needs of the daemon. */
export type SchedulerHost = {
  now(): number
  /** When this daemon started: a run due before was missed while Superego wasn't running. */
  started: number
  /** A thread as it is now; undefined once it's gone. */
  info(thread: string): Promise<ThreadInfo | undefined>
  /** Whether it can't take a scheduled message now (in a run, waiting on the user, stuck). */
  busy(thread: ThreadInfo): boolean
  /**
   * Send the thread the firing's message (its words, as the user sees them), which starts its run; `context` goes with
   * it for the agent alone: which schedule, which run, how late, when to stop. `budgeted`: it counts in the thread's
   * wake budget (not a run the user asked for now); past it, it isn't sent, and `held` says why.
   */
  wake(schedule: Schedule, firing: { message: string; context: string; budgeted: boolean }): Promise<{ woke: boolean; held?: string }>
  /** Tell the user in the thread (a notice: unread, notified, no run). */
  notice(thread: string, text: string, options: NoticeOptions): Promise<void>
  save(all: Schedule[]): Promise<void>
  /** The threads whose schedules changed. */
  changed(threads: string[]): void
  limits(): Limits
  /** The machine's timezone now: a calendar schedule keeps the one it was made in. */
  tz?(): string
  /** A new schedule's id (`s_<rand>`, unless a test names them). */
  id?(): string
  /** Start a schedule's command, as a process of its thread, in its folder: the process and its run number. */
  start(s: Schedule & { command: Command }): Promise<{ id: string; run: number }>
  /** Wait up to `seconds` for that process to end, stopping it then: how it went, and its output (plain). */
  finish(process: string, seconds: number, run: number, timedOut: boolean, beforeStop: () => Promise<void>): Promise<CommandOutcome>
  /** Stop it: its schedule paused, changed or ended while it ran. */
  stop(process: string, run: number): Promise<void>
}

export class UnknownRun extends Error {}

/** How a command's run went: its exit (null: a signal), whether it was stopped past its timeout or by someone, its output. */
export type CommandOutcome = { exit: number | null; timedOut?: boolean; stopped?: boolean; output: string }

/** A notice's button: an action of ours, on a schedule. */
export type NoticeButton = { label: string; action: string; params: { id: string; asked?: number }; style?: 'primary' | 'danger' }

export function scheduler(host: SchedulerHost) {
  const all = new Map<string, Schedule>()
  // One change at a time: a tick, an action and a hook never interleave their reads and writes.
  let chain: Promise<unknown> = Promise.resolve()
  const serial = <T>(work: () => Promise<T>): Promise<T> => {
    const next = chain.then(work)
    chain = next.catch(() => undefined)
    return next
  }
  const touched = new Set<string>()
  const touch = (s: Schedule) => touched.add(s.thread)
  // Requests are candidates until saved. Effects already performed stay dirty until a save succeeds.
  function snapshot(candidate: Schedule) {
    const copy = new Map(all)
    copy.set(candidate.id, candidate)
    return [...copy.values()]
  }
  async function commit(candidate?: Schedule) {
    if (!candidate && !touched.size) return
    await host.save(candidate ? snapshot(candidate) : [...all.values()])
    if (candidate) {
      const previous = all.get(candidate.id)
      all.set(candidate.id, candidate)
      if (previous?.pending?.process && !candidate.pending) drop(previous)
      touch(candidate)
    }
    const threads = [...touched]
    touched.clear()
    host.changed(threads)
  }
  const find = (id: string) => {
    const s = all.get(id)
    if (!s) throw new RpcError('not_found', `No schedule ${id}`)
    return s
  }
  /** A notice in the thread; one that can't be given (the thread archived meanwhile, say) is logged, and scheduling goes on. */
  const tell = (thread: string, text: string, options: NoticeOptions) =>
    host.notice(thread, text, options).catch((error: unknown) => console.error(`schedules: telling ${thread} "${text}" failed:`, error))
  const of = (thread: string) => [...all.values()].filter((s) => s.thread === thread)
  const tz = () => host.tz?.() ?? Intl.DateTimeFormat().resolvedOptions().timeZone
  /** `shape`, by this machine's guards and timezone now. */
  const shapeHere = (input: Omit<NewSchedule, 'thread'>, now: number, options: Omit<ShapeOptions, 'limits' | 'tz'> = {}) => shape(input, now, { limits: host.limits(), tz: tz(), ...options })

  /** Whether a command `by` writes in `thread` waits for the user's OK (`mayRun`'s `'ask'`); throws `invalid` where it may not run at all. */
  async function allowed(thread: string, by: string, { lenient = false } = {}) {
    const info = await host.info(thread)
    if (!info) throw new RpcError('not_found', `No thread ${thread}`)
    const may = mayRun({ by }, info)
    if (may === 'ask') return true
    if (may !== true && !lenient) throw invalid(may)
    return false
  }

  /** Its firing waiting goes: its command, if it's running, is stopped (and what it says then is let go). */
  function drop(s: Schedule) {
    const { process, run } = s.pending ?? {}
    delete s.pending
    if (process && run) {
      host.stop(process, run).catch((error: unknown) => console.error(`schedules: stopping ${s.id}'s command (${process}) failed:`, error))
    }
  }

  function end(s: Schedule, why: EndedWhy, reason?: string) {
    s.ended = { at: host.now(), why, ...(reason ? { reason } : {}) }
    s.next = null
    drop(s)
    touch(s)
  }

  const newId = () => {
    for (;;) {
      const id = host.id?.() ?? `s_${Math.random().toString(36).slice(2, 6)}`
      if (!all.has(id)) return id
    }
  }

  /** Why a run was late, in words. */
  const lateWords = (due: number, now: number) => `${shortDuration(now - due)} late, ${due < host.started ? "as Superego wasn't running" : 'as this machine was asleep'}`

  /** A firing done (sent, or a command's run that didn't match): counted, its next run set, ended if it was its last. */
  async function complete(s: Schedule, now: number, { run, next, ended, missed }: ReturnType<typeof firing>, woke: boolean) {
    delete s.error
    delete s.pending
    s.runs = run
    s.lastRun = now
    s.missed += missed
    if (woke) s.awaiting = true
    s.next = next
    touch(s)
    if (ended) end(s, ended)
    if (ended === 'maxRuns') await tell(s.thread, `${s.label} stopped after ${plural(s.runs, 'run')}.`, { agent: false })
    if (ended === 'ends') await tell(s.thread, `${s.label} stopped: it reached its end, ${shortWhen(s.ends!, now)}.`, { agent: false })
  }

  /** Fire `s` (pending; a command's run matched): its reminder, its wake (its thread free), or both. */
  async function fire(s: Schedule, now: number) {
    const pending = s.pending!
    const at = firing(s, now)
    const { missed, late, run, next } = at
    const found = pending.found
    try {
      if (s.action !== 'wake' && !pending.reminded) {
        const data: Reminder = {
          id: s.id, label: s.label, message: s.message, run, ...(repeats(s.when) ? { maxRuns: s.maxRuns, how: howWords(s.when) } : {}), ...(late ? { late: pending.due } : {}),
          ...(found ? { result: { said: found.said, ...(found.line ? { line: found.line } : {}) } } : {}),
        }
        const ran = found && s.command ? ` Its command \`${s.command.run}\`: ${found.said}.` : ''
        await host.notice(s.thread, s.message, {
          // Doing both, the wake tells it; else it's told the user was reminded, as context.
          agent: s.action === 'both' ? false : `Reminded the user, as scheduled (${s.id}, "${s.label}"): ${s.message}${ran}`,
          kind: REMINDER, data,
        })
        pending.reminded = true
        pending.told = true
      }
      // A command's run going late says nothing of its own: what it found matters, not when.
      if (late && !pending.told && !s.command) {
        pending.told = true
        await tell(s.thread, `${s.label} ran ${lateWords(pending.due, pending.since)}.${missed ? ` ${plural(missed, 'run')} skipped.` : ''}`, { agent: false })
      }
      if (wakes(s)) {
        const { woke, held } = await host.wake(s, { message: s.message, context: wakeContext(s, { run, next, due: pending.due, now, missed, late }), budgeted: !pending.now })
        // Over the thread's wake budget: paused, said, not fired (a loop, or more than a thread should be woken).
        if (!woke) {
          s.paused = true
          delete s.pending
          touch(s)
          await tell(s.thread, `${s.label} paused. ${held ?? "The agent wasn't woken."} Resume it from the clock if that's meant.`, { agent: true })
          return
        }
      }
    } catch (error) {
      // It stays due, and goes again with the next tick; its row says why it didn't.
      const message = error instanceof Error ? error.message : String(error)
      console.error(`schedules: firing ${s.id} into ${s.thread} failed:`, error)
      if (s.error !== message) s.error = message
      touch(s)
      return
    }
    await complete(s, now, at, wakes(s))
  }

  /** Whom a notice says wrote a command: the agent, or another extension. */
  const writer = (by: string) => by === 'agent' ? 'The agent' : by

  /** A new ask of `s`'s command: an OK for an older one (its notice, say, from before the agent changed it) is refused. */
  const asking = (s: Schedule) => { s.command!.asks = true; s.command!.asked = (s.command!.asked ?? 0) + 1 }

  /**
   * Ask the user's OK for `s`'s command (an agent's, in a thread whose shell asks first), or (`by`) for a change to it:
   * the command whole, in a fence nothing in it can close.
   */
  async function ask(s: Schedule, { changedBy }: { changedBy?: string } = {}) {
    const command = s.command!
    const what = changedBy ? `${writer(changedBy)} changed ${s.label}'s command` : `${writer(command.by)} scheduled a command for ${s.label}`
    const how = `${repeats(s.when) ? howWords(s.when) : 'once'}, acting when ${wakeIfWords(command.wakeIf, command.pattern)}`
    await tell(s.thread, `${what} (${how}). It runs ${changedBy ? 'again ' : ''}once you allow it:\n${fenced(command.run)}`, {
      agent: false,
      actions: [{ label: 'Allow', action: 'schedules.allow', params: { id: s.id, asked: command.asked }, style: 'primary' }, { label: 'Cancel', action: 'schedules.cancel', params: { id: s.id } }],
    })
  }

  /** Run `s`'s command (it's due), unless it runs already; one that may not run here waits for an OK, or pauses. */
  async function check(s: Schedule, info: ThreadInfo) {
    const pending = s.pending!
    const command = s.command!
    if (pending.process) { watch(s); return }
    const may = mayRun(command, info)
    if (may !== true) {
      drop(s)
      touch(s)
      if (may === 'ask') {
        asking(s)
        await ask(s)
      } else {
        s.paused = true
        await tell(s.thread, `${s.label} paused: ${may}`, { agent: false })
      }
      return
    }
    // If the daemon dies between dispatch and saving the receipt, reload must not dispatch again.
    const fallback = { ...s, paused: true, error: 'The command may have run. Check Processes before resuming.' }
    delete fallback.pending
    await host.save(snapshot(fallback))
    try {
      const started = await host.start(s as Schedule & { command: Command })
      if (!started.id || !started.run) throw new UnknownRun(fallback.error)
      pending.process = started.id
      pending.run = started.run
    } catch (error) {
      console.error(`schedules: starting ${s.id}'s command in ${s.thread} failed:`, error)
      s.paused = true
      delete s.pending
      s.error = error instanceof Error ? error.message : String(error)
      touch(s)
      return
    }
    delete s.error
    pending.deadline = host.now() + command.timeout * 1000
    touch(s)
    watch(s)
  }

  // One observer per firing, not per process id: Processes reuses ids across runs.
  const watching = new Map<NonNullable<Schedule['pending']>, Promise<unknown>>()
  let closed = false
  function watch(schedule: Schedule) {
    const { id, pending } = schedule
    if (closed || !pending?.process || watching.has(pending)) return
    const { process, run, deadline } = pending
    const current = () => !closed && all.get(id)?.pending === pending
    const observe = async () => {
      if (!run) throw new UnknownRun(`No run number for ${process}.`)
      const seconds = Math.max(0, Math.ceil(((deadline ?? host.now()) - host.now()) / 1000))
      return host.finish(process, seconds, run, !!pending.timedOut, () => serial(async () => {
        if (!current()) throw new Error('No longer watching this run')
        pending.timedOut = true
        touch(find(id))
        // Keep the timeout dirty on save failure, but don't leave the command running.
        await commit().catch((error: unknown) => console.error(`schedules: saving ${id}'s timeout failed:`, error))
      }))
    }
    const heard = observe().then(
      outcome => serial(async () => {
        if (!current()) return
        await checked(id, process, outcome)
        await commit()
      }),
      (error: unknown) => serial(async () => {
        if (!current()) return
        console.error(`schedules: hearing how ${id}'s command (${process}) went failed:`, error)
        const s = find(id)
        s.error = error instanceof Error ? error.message : String(error)
        // A transient failure leaves the receipt intact. Never stop or consume a replacement run.
        if (error instanceof UnknownRun) {
          s.paused = true
          delete s.pending
          await tell(s.thread, `${s.label} paused: ${s.error}`, { agent: false })
        }
        touch(s)
        await commit()
      }),
    ).catch((error: unknown) => console.error(`schedules: ${id}'s command's run failed:`, error))
    watching.set(pending, heard)
    void heard.finally(() => watching.delete(pending))
  }

  /** `id`'s command ran (`process`): kept as its last run; a match fires it, else the run is done, quietly. */
  async function checked(id: string, process: string, outcome: CommandOutcome) {
    const s = all.get(id)
    // Let go meanwhile (paused, changed, ended, its thread archived): what it found isn't wanted.
    if (!s || !s.command || s.pending?.process !== process) return
    const now = host.now()
    const line = lastLine(outcome.output)
    const run: CommandRun = {
      at: now, process, exit: outcome.exit, ...(outcome.timedOut ? { timedOut: true } : {}), ...(outcome.stopped ? { stopped: true } : {}),
      ...(line ? { line } : {}), hash: createHash('sha256').update(outcome.output).digest('hex').slice(0, 16), of: s.command.run, matched: false,
    }
    // Stopped by someone (in the Processes pane): no result to judge.
    run.matched = !outcome.stopped && matched(s.command, run, outcome.output, s.last)
    s.last = run
    const pending = s.pending
    clearCommandRun(pending)
    delete s.error
    touch(s)
    if (!run.matched) {
      await complete(s, now, firing(s, now), false)
      return
    }
    pending.found = { said: runWords(run, s.command.timeout), ...(line ? { line } : {}), process, tail: lastLines(outcome.output) }
    await deliver(s.thread)
  }

  /** Whether `s` has a pending firing that can proceed now (a paused schedule only when run explicitly with `now`). */
  function isDeliverable(s: Schedule) {
    const phase = phaseOf(s)
    return phase === 'due' || phase === 'ready-to-fire' || phase === 'running-command'
      || (phase === 'paused' && Boolean(s.pending?.now))
  }

  /** Fire what's pending for a thread: its commands at once, its reminders at once, its wakes if it's free. */
  async function deliver(thread: string) {
    const waiting = of(thread).filter(isDeliverable)
    if (!waiting.length) return
    const info = await host.info(thread)
    if (!info) {
      for (const s of waiting) end(s, 'cancelled', 'its thread is gone')
      return
    }
    // Continued in another thread: its schedules go with it.
    if (info.continuedIn) {
      for (const s of of(thread).filter(live)) { touch(s); s.thread = info.continuedIn; touch(s) }
      await deliver(info.continuedIn)
      return
    }
    if (info.archived || info.without?.includes('schedules')) return
    const busy = host.busy(info)
    for (const s of waiting) {
      if (s.command && !s.pending!.found) await check(s, info)
      else if (!busy || !wakes(s)) await fire(s, host.now())
    }
  }

  async function due() {
    const now = host.now()
    for (const s of all.values()) {
      switch (phaseOf(s)) {
        case 'ended':
          if (now - s.ended!.at > KEPT_FOR) { all.delete(s.id); touch(s) }
          break
        case 'held':
          if (now - s.held! > HELD_FOR) end(s, 'archived', 'its thread stayed archived')
          break
        case 'scheduled':
          if (s.next === null || s.next > now) break
          if (repeats(s.when) && s.ends !== undefined && now >= s.ends) {
            end(s, 'ends')
            await tell(s.thread, `${s.label} ended: its end, ${shortWhen(s.ends, now)}, passed ${s.ends < host.started ? "while Superego wasn't running" : 'while this machine was asleep'}.`, { agent: true })
            break
          }
          s.pending = { since: now, due: s.next, missed: runsBetween(s.when, s.next, now) }
          touch(s)
          break
        case 'asking':
        case 'paused':
        case 'running-command':
        case 'ready-to-fire':
        case 'due':
          break
      }
    }
    for (const thread of new Set([...all.values()].filter((s) => s.pending).map((s) => s.thread))) {
      // One thread that can't be reached doesn't hold up the rest; it's tried again with the next tick.
      try { await deliver(thread) } catch (error) { console.error(`schedules: firing into ${thread} failed:`, error) }
    }
  }

  return {
    load(list: Schedule[]) {
      for (const s of list) all.set(s.id, s)
      // Commands that ran as the daemon stopped run on (Processes keeps them): heard again, within what's left of their time.
      for (const s of list) if (s.pending?.process && live(s)) watch(s)
    },
    /** Once what's under way is done, hearing no more of the commands running: for teardown. */
    settled: () => { closed = true; return chain.then(() => undefined) },
    /** Once the commands running now have been heard, and what that did is done: for a test. */
    checks: async () => { await Promise.all([...watching.values()]); await chain },
    /** Every schedule, or a thread's, ended ones too. */
    list: (thread?: string) => [...all.values()].filter((s) => !thread || s.thread === thread),
    get: (id: string) => all.get(id),
    /** A thread's schedules that are going (paused ones too), soonest first. */
    active: (thread: string) => of(thread).filter(visibleSchedule).sort((a, b) => (a.next ?? Infinity) - (b.next ?? Infinity)),
    /** Every thread's schedules that are going, soonest first. */
    going: () => [...all.values()].filter(visibleSchedule).sort((a, b) => (a.next ?? Infinity) - (b.next ?? Infinity)),
    facts: (thread: string) => factsOf(of(thread)),
    /** The soonest a schedule comes due, for the timer. */
    soonest() {
      let soonest: number | undefined
      for (const s of all.values()) if (phaseOf(s) === 'scheduled' && s.next !== null && (soonest === undefined || s.next < soonest)) soonest = s.next
      return soonest
    },
    /** What `when` comes to now, as a form shows it while it's typed; throws `invalid` saying what's wrong. */
    understand(when: string, action: Action = 'wake', command = false) {
      const now = host.now()
      const s = shapeHere({ when, message: '-', action, ...(command ? { command: '-' } : {}) }, now)
      return { how: repeats(s.when) ? howWords(s.when) : 'once', times: upcoming({ ...s, runs: 0 }), repeats: repeats(s.when), tz: 'cron' in s.when ? s.when.tz : tz() }
    },

    /** Make one, from the user's words; throws an `RpcError` saying what's wrong. */
    add: (input: NewSchedule, by: string) => serial(async () => {
      const now = host.now()
      const limits = host.limits()
      const shaped = shapeHere(input, now, { by })
      const going = [...all.values()].filter(live)
      if (going.filter((s) => s.thread === input.thread).length >= limits.perThread) throw invalid(`This thread has ${limits.perThread} schedules already, the most it may: cancel one first.`)
      if (going.length >= CAPS.perMachine) throw invalid(`This machine has ${CAPS.perMachine} schedules already, the most it may: cancel one first.`)
      const { command, ...rest } = shaped
      const asks = command ? await allowed(input.thread, by) : false
      const s: Schedule = { id: newId(), thread: input.thread, ...rest, ...(command ? { command: { ...command, by } } : {}), runs: 0, missed: 0, paused: false, by, created: now }
      if (asks) asking(s)
      await commit(s)
      if (asks) await ask(s)
      return s
    }),

    /**
     * Change one: what's given of what it says, when, what it does, its runs and end (`until: ''` clears its
     * condition). A new time counts from now; the same words keep the time it has. Throws `invalid` saying what's wrong.
     */
    update: (id: string, change: ScheduleChange, who: string = 'user') => serial(async () => {
      const s = { ...find(id) }
      if (s.ended) throw invalid(`${s.label} has ended.`)
      const now = host.now()
      const said = change.when?.trim()
      const retimed = said !== undefined && said !== s.said
      const repeating = retimed ? repeats(read(() => parseWhen(said, now, tz()))) : repeats(s.when)
      const input = mergeUpdateInput(s, change, said, repeating)
      const { command, ...shaped } = shapeHere(input, now, { ...(retimed ? {} : { kept: { when: s.when, next: s.next } }), ...(repeating ? { was: s } : {}) })
      // A command written anew is its writer's, and runs as their shell would; one kept keeps whose it was, and its OK,
      // unless someone other than the user changes what it runs, when, or when it acts: the user allowed the command as
      // it was, so where its shell asks first, that needs their OK again (once → every minute, say).
      const was = s.command
      const { rewritten, reshaped } = commandChanged(s, command, shaped, retimed)
      const fresh = rewritten || (reshaped && who !== 'user')
      // Kept words a thread's agent may not run (its shell gone) pause as they're due, as they would unchanged.
      const asks = fresh ? await allowed(s.thread, who, { lenient: !rewritten }) : Boolean(was?.asks)
      const again = fresh && asks && !was?.asks
      Object.assign(s, shaped)
      if (!shaped.until) delete s.until
      if (!repeating) { delete s.ends; s.maxRuns = 1 }
      if (command) {
        s.command = { ...command, by: rewritten || !was ? who : was.by, ...(asks ? { asks } : {}), ...(was?.asked ? { asked: was.asked } : {}), ...(!fresh && was?.ok ? { ok: true } : {}) }
        if (fresh && asks) asking(s)
      } else {
        delete s.command
        delete s.last
      }
      // Its error was the old one's; a firing waiting goes with the new time (a new time, it waits no longer), and a
      // command running goes with its old words.
      delete s.error
      if (retimed || again || (s.pending?.process && (rewritten || !command))) delete s.pending
      await commit(s)
      if (fresh && asks) await ask(s, rewritten ? {} : { changedBy: who })
      return s
    }),

    /** Cancel it: `reason` is said in the thread (and to the agent, unless it's the agent's own). */
    cancel: (id: string, { reason, who }: { reason?: string; who: 'agent' | 'user' | string }) => serial(async () => {
      const s = { ...find(id) }
      if (s.ended) return s
      s.ended = { at: host.now(), why: 'cancelled', ...(reason ? { reason } : {}) }
      s.next = null
      delete s.pending
      await commit(s)
      const why = reason ? `: ${reason.replace(/\.$/, '')}` : who === 'user' ? ': cancelled by you' : ''
      // The agent's own: said for the record, its turn tells the user what matters.
      await tell(s.thread, `${s.label} stopped${why}.`, { agent: who !== 'agent', ...(who === 'agent' ? { quiet: true } : {}) })
      return s
    }),
    pause: (id: string) => serial(async () => {
      const s = { ...find(id) }
      if (s.ended) throw invalid(`${s.label} has ended.`)
      s.paused = true
      delete s.pending
      await commit(s)
      return s
    }),
    resume: (id: string) => serial(async () => {
      const s = { ...find(id) }
      if (s.ended) throw invalid(`${s.label} has ended.`)
      const now = host.now()
      if (s.held !== undefined) throw invalid('Its thread is archived.')
      s.next = nextOnResume(s, now)
      if (s.next === null) throw invalid(`${s.label} has no runs left.`)
      s.paused = false
      s.failures = 0
      await commit(s)
      await due()
      await commit()
      return s
    }),
    /** Fire it now (a wake once its thread is free), whatever its time; paused, it stays paused after. */
    run: (id: string) => serial(async () => {
      const s = { ...find(id) }
      if (s.ended) throw invalid(`${s.label} has ended.`)
      if (s.held !== undefined) throw invalid('Its thread is archived.')
      if (s.command?.asks) throw invalid(`${s.label} waits for your OK to run its command: allow it first.`)
      const now = host.now()
      if (s.pending?.process) return s
      s.pending = { ...(s.pending ?? { since: now, due: now, missed: 0 }), now: true }
      await commit(s)
      await deliver(s.thread)
      await commit()
      return s
    }),

    /** The user's OK for its command: it runs from now on (one past its time, now). */
    allow: (id: string, asked?: number) => serial(async () => {
      const s = { ...find(id) }
      if (s.ended) throw invalid(`${s.label} has ended.`)
      if (!s.command) throw invalid(`${s.label} runs no command.`)
      if (asked !== undefined && s.command.asks && asked !== s.command.asked) throw invalid(`${s.label}'s command changed since you were asked: allow it as it is now.`)
      s.command = { ...s.command, ok: true }
      delete s.command.asks
      const now = host.now()
      if (!s.paused) {
        s.next = nextOnResume(s, now)
        if (s.next === null) throw invalid(`${s.label} has no runs left.`)
      }
      await commit(s)
      await due()
      await commit()
      return s
    }),

    /** Fire what's due and what waited: from the timer, the minute's tick, and as the daemon starts. */
    tick: () => serial(async () => { await due(); await commit() }),

    /** A thread's run ended: count a failed wake, then fire what waited for it. */
    turnEnded: (thread: ThreadInfo) => serial(async () => {
      for (const s of of(thread.id).filter((s) => s.awaiting)) {
        s.awaiting = false
        s.failures = thread.status.state === 'error' ? (s.failures ?? 0) + 1 : 0
        touch(s)
        if (s.failures >= 2 && live(s) && !s.paused) {
          s.paused = true
          await tell(s.thread, `${s.label} paused: the runs it started failed twice in a row. Resume it from the clock once the thread works again.`, { agent: false })
        }
      }
      await due()
      await commit()
    }),
    /** It's free again (a question answered, say): fire what waited. */
    free: (thread: string) => serial(async () => { await deliver(thread); await commit() }),

    archived: (thread: string) => serial(async () => {
      const now = host.now()
      // A command running is stopped by Processes, as the thread's own processes are.
      for (const s of of(thread).filter(visibleSchedule)) { s.held = now; delete s.pending; touch(s) }
      await commit()
    }),
    unarchived: (thread: string) => serial(async () => {
      const now = host.now()
      const restored: Schedule[] = []
      for (const s of of(thread)) {
        if (!live(s) || s.held === undefined) continue
        if (now - s.held > HELD_FOR) { end(s, 'archived', 'its thread stayed archived'); continue }
        delete s.held
        touch(s)
        if (nextOnResume(s, now) === null) { end(s, 'ends'); continue }
        if (idle(s)) continue
        s.paused = true
        restored.push(s)
      }
      await commit()
      for (const s of restored) {
        if (repeats(s.when) || s.next! > now) {
          await tell(thread, `Thread restored. ${s.label} is paused.`, {
            agent: false, actions: [{ label: 'Resume', action: 'schedules.resume', params: { id: s.id }, style: 'primary' }],
          })
          continue
        }
        await tell(thread, `${s.label} was due ${shortWhen(s.next!, now)}, while this thread was archived. It's paused: run it now, or cancel it.`, {
          agent: false, actions: [{ label: 'Run now', action: 'schedules.run', params: { id: s.id }, style: 'primary' }, { label: 'Cancel', action: 'schedules.cancel', params: { id: s.id } }],
        })
      }
    }),
  }
}

export type Scheduler = ReturnType<typeof scheduler>
