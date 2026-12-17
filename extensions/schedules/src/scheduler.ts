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
// Every change is saved at once (`host.save`) and told (`host.changed`), so the window and the facts follow.
import { createHash } from 'node:crypto'
import { RpcError, type ThreadInfo } from '@superegotools/protocol'
import {
  CAPS, COMMAND_TIMEOUT, phaseOf, REMINDER, runWords, SCHEDULED, visibleSchedule, WAKE_IFS, wakeIfWords,
  type Action, type Command, type CommandRun, type EndedWhy, type Facts, type Reminder, type Schedule, type WakeIf, type When,
} from './shared.ts'
import { clockTime, DAY, firstRun, howWords, MINUTE, nextAfter, parseAt, parseWhen, repeats, runsBetween, shortDuration, shortestGap, shortWhen, WhenError } from './when.ts'

/** The guards, as this machine's settings say (`CAPS` bound them). */
export type Limits = { minInterval: number; maxRuns: number; days: number; perThread: number }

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

/** What `schedules.add` and the `schedule` tool take. */
export type NewSchedule = {
  thread: string; when: string; message: string; label?: string; action?: Action; until?: string; maxRuns?: number; ends?: string
  /** A command to run each time, doing `action` only when `wakeIf` holds. */
  command?: string; wakeIf?: WakeIf; pattern?: string; timeout?: number
}
/** What `schedules.update` changes: what's given (`until: ''` and `command: ''` clear theirs). */
export type ScheduleChange = Partial<Omit<NewSchedule, 'thread'>>

/** How many of a matched run's last lines the agent is told, and how much of them at most. */
const TAIL_LINES = 40
const TAIL_CHARS = 4000

/**
 * Whether a command may run in `thread`, as its agent's shell would: the user's own (or one they allowed) always; an
 * agent's (or another extension's) in a Superego thread with its coding tools (its shell runs commands unasked), after
 * the user's OK in a thread of another kind of agent (Claude Code's shell asks first: `'ask'`), never in one with no
 * shell. Either way Processes runs it, so it's needed. Answers `true`, `'ask'`, or why not.
 */
export function mayRun(command: Pick<Command, 'by' | 'ok'>, thread: Pick<ThreadInfo, 'agent' | 'without'>): true | 'ask' | string {
  if (thread.without?.includes('processes')) return "Processes is off for this thread, and a schedule's command runs as one of its processes."
  if (command.by === 'user' || command.ok) return true
  if (thread.agent) return 'ask'
  if (thread.without?.includes('coding-tools')) return "This thread's agent has no shell (its coding tools are off), so a schedule of its can't run a command."
  return true
}

/** `text` as a Markdown code block whose fence is longer than any run of backticks in it, so nothing in it closes it. */
export function fenced(text: string): string {
  const fence = '`'.repeat(Math.max(3, ...[...text.matchAll(/`+/g)].map((m) => m[0].length + 1)))
  return `${fence}\n${text}\n${fence}`
}

/** Text, or `/regex/flags`, as a test of output (as Processes reads one); throws `invalid` for a regex that isn't. */
export function patternTest(pattern: string): (text: string) => boolean {
  const regex = /^\/(.+)\/([a-z]*)$/s.exec(pattern)
  if (!regex) return (text) => text.includes(pattern)
  let re: RegExp
  try { re = new RegExp(regex[1]!, regex[2]!.replace(/g/g, '')) } catch (error) {
    throw invalid(`pattern ${pattern} isn't a regular expression: ${error instanceof Error ? error.message : String(error)}`)
  }
  return (text) => re.test(text)
}

type WakeIfCheck = (command: Pick<Command, 'run' | 'wakeIf' | 'pattern'>, run: Pick<CommandRun, 'exit' | 'timedOut' | 'hash'>, output: string, last?: Pick<CommandRun, 'hash' | 'of'>) => boolean

const WAKE_IF_MATCHERS: Record<WakeIf, WakeIfCheck> = {
  nonzero: (_command, run) => Boolean(run.timedOut || run.exit !== 0),
  zero: (_command, run) => !run.timedOut && run.exit === 0,
  changed: (command, run, _output, last) => Boolean(last && last.of === command.run && last.hash !== run.hash),
  appears: (command, _run, output) => patternTest(command.pattern ?? '')(output),
  disappears: (command, _run, output) => !patternTest(command.pattern ?? '')(output),
}

/** Whether a run matches its command's condition; `last`, the run before (`changed` compares with it, of the same command). */
export function matched(command: Pick<Command, 'run' | 'wakeIf' | 'pattern'>, run: Pick<CommandRun, 'exit' | 'timedOut' | 'hash'>, output: string, last?: Pick<CommandRun, 'hash' | 'of'>) {
  return WAKE_IF_MATCHERS[command.wakeIf](command, run, output, last)
}

/** Output's last line that says something, cut short. */
function lastLine(output: string) {
  const line = output.split('\n').map((l) => l.trim()).filter(Boolean).at(-1)
  return line && line.length > 160 ? `${line.slice(0, 159)}…` : line
}
/** Output's last lines, for the agent: `TAIL_LINES` at most, `TAIL_CHARS` at most. */
function lastLines(output: string) {
  const lines = output.replace(/\n+$/, '').split('\n').slice(-TAIL_LINES).join('\n')
  return lines.length > TAIL_CHARS ? `…${lines.slice(-TAIL_CHARS + 1)}` : lines
}

/** It doesn't fire: paused, or its command waits for the user's OK. */
export const idle = (s: Pick<Schedule, 'paused' | 'command'>) => s.paused || Boolean(s.command?.asks)

/** How late a run may go before it says so: a little over the minute's tick. */
export const LATE = 2 * MINUTE
/** How long an archived thread's schedules wait for it before they end. */
export const HELD_FOR = 30 * DAY
/** How long an ended schedule is kept (for `schedules.list`) before it's forgotten. */
export const KEPT_FOR = 7 * DAY

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`
const ACTIONS: readonly Action[] = ['wake', 'notify', 'both']

/** A short name from a message: its first words. */
export function labelOf(message: string) {
  const words = message.trim().split(/\s+/).slice(0, 5).join(' ').replace(/[.,:;!?]+$/, '')
  return words.length > 40 ? `${words.slice(0, 39).trimEnd()}…` : words
}

/** Whether it's still going (paused or held too): not ended. */
export const live = (s: Schedule) => !s.ended

/** Whether it wakes the agent (alone, or as well as reminding): what waits for its thread to be free. */
export const wakes = (s: Pick<Schedule, 'action'>) => s.action !== 'notify'

/** Its next runs from `next` on, `count` at most, within its runs and end. */
export function upcoming(s: Pick<Schedule, 'when' | 'next' | 'runs' | 'maxRuns' | 'ends'>, count = 3): number[] {
  if (s.next === null) return []
  if (!repeats(s.when)) return [s.next]
  const times: number[] = []
  for (let at: number | null = s.next; at !== null && times.length < count && s.runs + times.length < s.maxRuns && (s.ends === undefined || at <= s.ends); at = nextAfter(s.when, at)) times.push(at)
  return times
}

/** What its thread's facts say: its soonest run, and how many it has. */
export function factsOf(list: Schedule[]): Facts | undefined {
  const going = list.filter(visibleSchedule)
  if (!going.length) return undefined
  const soonest = going.filter((s) => !idle(s) && s.next !== null).sort((a, b) => a.next! - b.next!)[0]
  return {
    next: soonest?.next ?? null, ...(soonest ? { label: soonest.label } : {}), count: going.length,
    paused: going.filter(idle).length, pending: going.filter((s) => { const phase = phaseOf(s); return phase === 'due' || phase === 'ready-to-fire' }).length,
  }
}

const invalid = (message: string) => new RpcError('invalid', message)

/** A time in words, read; a `WhenError` as an `invalid` one, saying `what` it was for. */
function read<T>(work: () => T, what?: string): T {
  try { return work() } catch (error) {
    if (error instanceof WhenError) throw invalid(what ? `${what}: ${error.message}` : error.message)
    throw error
  }
}

/** Clear the live command-process receipt fields on a pending firing once the command finishes. */
function clearCommandRun(pending: NonNullable<Schedule['pending']>) {
  delete pending.process
  delete pending.run
  delete pending.timedOut
  delete pending.deadline
}

/** Merge a partial update onto an existing schedule into the full input `shape()` validates. */
function mergeUpdateInput(s: Schedule, change: ScheduleChange, said: string | undefined, repeating: boolean): Omit<NewSchedule, 'thread'> {
  // Its command as it stands, changed by what's given (`command: ''` takes it away).
  const run = change.command !== undefined ? change.command.trim() : s.command?.run
  const wakeIf = run ? (change.wakeIf ?? s.command?.wakeIf) : change.wakeIf
  const needsPattern = wakeIf === 'appears' || wakeIf === 'disappears'
  const pattern = !run ? change.pattern : needsPattern ? (change.pattern ?? s.command?.pattern) : (change.pattern || undefined)
  const timeout = run ? (change.timeout ?? s.command?.timeout) : change.timeout
  // A new message names it anew, unless it had a name of its own.
  const label = change.label ?? (change.message !== undefined && s.label === labelOf(s.message) ? '' : s.label)
  const until = repeating ? (change.until ?? s.until ?? '') : change.until
  return {
    when: said ?? s.said,
    message: change.message ?? s.message,
    action: change.action ?? s.action,
    label,
    ...(until !== undefined ? { until } : {}),
    ...(change.maxRuns !== undefined ? { maxRuns: change.maxRuns } : {}),
    ...(change.ends ? { ends: change.ends } : {}),
    ...(run ? { command: run } : {}),
    ...(wakeIf ? { wakeIf } : {}),
    ...(pattern ? { pattern } : {}),
    ...(timeout !== undefined ? { timeout } : {}),
  }
}

/**
 * Whether an update rewrote the command text (`rewritten`) or broadened how/when an existing command acts (`reshaped`),
 * which requires the user's OK again when changed by someone other than the user.
 */
function commandChanged(s: Schedule, command: Omit<Command, 'by'> | undefined, shaped: Pick<Schedule, 'maxRuns' | 'ends'>, retimed: boolean) {
  const was = s.command
  const rewritten = Boolean(command && command.run !== was?.run)
  const reshaped = Boolean(command && was) && (
    command!.wakeIf !== was!.wakeIf
    || command!.pattern !== was!.pattern
    || command!.timeout !== was!.timeout
    || retimed
    || shaped.maxRuns > s.maxRuns
    || (shaped.ends ?? Infinity) > (s.ends ?? Infinity)
  )
  return { rewritten, reshaped }
}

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

  /** Its command from what was said, checked: none without one. Throws `invalid`. */
  function commandOf(input: Pick<NewSchedule, 'command' | 'wakeIf' | 'pattern' | 'timeout'>): Omit<Command, 'by'> | undefined {
    const run = input.command?.trim()
    if (!run) {
      if (input.wakeIf || input.pattern || input.timeout !== undefined) throw invalid('wakeIf, pattern and timeout are for a schedule that runs a command: give it one.')
      return undefined
    }
    const wakeIf = input.wakeIf ?? 'nonzero'
    if (!WAKE_IFS.includes(wakeIf)) throw invalid(`wakeIf is ${WAKE_IFS.join(', ')}, not ${String(wakeIf)}.`)
    const pattern = input.pattern?.trim()
    if (wakeIf === 'appears' || wakeIf === 'disappears') {
      if (!pattern) throw invalid(`wakeIf ${wakeIf} needs a pattern: text, or /regex/, in its output.`)
      patternTest(pattern)
    } else if (pattern) throw invalid('A pattern is for wakeIf appears or disappears.')
    const timeout = input.timeout ?? COMMAND_TIMEOUT.default
    if (!Number.isInteger(timeout) || timeout < 1 || timeout > COMMAND_TIMEOUT.most) throw invalid(`timeout is a whole number of seconds, 1 to ${COMMAND_TIMEOUT.most}.`)
    return { run, wakeIf, ...(pattern ? { pattern } : {}), timeout }
  }

  /**
   * What a schedule is from what was said (`input`), checked against the guards: its time read (unless `kept`, the
   * time it has, which stands), its runs and end. `was`: the schedule it changes, whose runs count. Throws `invalid`.
   */
  function shape(input: Omit<NewSchedule, 'thread'>, now: number, { kept, was, by }: { kept?: { when: When; next: number | null }; was?: Schedule; by?: string } = {}) {
    const limits = host.limits()
    const message = input.message.trim()
    if (!message) throw invalid('A schedule needs a message: what the agent is told, or you are reminded of, when it fires.')
    const action = input.action ?? 'wake'
    if (!ACTIONS.includes(action)) throw invalid(`action is wake, notify or both, not ${String(action)}.`)
    const command = commandOf(input)
    const when = kept?.when ?? read(() => parseWhen(input.when, now, tz()))
    const next = kept ? kept.next : firstRun(when, now)
    if (next === null) throw invalid(`"${input.when}" never comes.`)
    const out: Pick<Schedule, 'label' | 'message' | 'action' | 'when' | 'said' | 'next' | 'maxRuns' | 'until' | 'ends'> & { command?: Omit<Command, 'by'> } = {
      label: input.label?.trim() || labelOf(message), message, action, when, said: input.when.trim(), next, maxRuns: 1, ...(command ? { command } : {}),
    }
    // A reminder, or a command (which wakes the agent only when its result says), may come round more often than a wake.
    const often = action === 'notify' || Boolean(command)
    if (repeats(when)) {
      const min = often ? CAPS.minIntervalMinutes : limits.minInterval
      const gap = shortestGap(when, now)
      if (gap !== undefined && gap < min * MINUTE) throw invalid(`${howWords(when)} is too often: at most every ${min} min${often ? '' : ' for a wake'}.`)
      const maxRuns = input.maxRuns ?? was?.maxRuns ?? limits.maxRuns
      if (!Number.isInteger(maxRuns) || maxRuns < 1) throw invalid('maxRuns is a whole number of runs, 1 or more.')
      if (maxRuns > CAPS.maxRuns) throw invalid(`maxRuns is ${CAPS.maxRuns} at most.`)
      if (was && maxRuns <= was.runs) throw invalid(`It has run ${plural(was.runs, 'time')} already: give it more runs than that.`)
      let ends = was?.ends ?? now + limits.days * DAY
      if (input.ends) ends = read(() => parseAt(input.ends!, now), 'ends')
      if (ends > now + CAPS.days * DAY) throw invalid(`A schedule ends ${CAPS.days} days ahead at most.`)
      if (ends < next) throw invalid(`It ends (${shortWhen(ends, now)}) before its next run (${shortWhen(next, now)}).`)
      out.maxRuns = maxRuns
      out.ends = ends
      if (input.until?.trim()) out.until = input.until.trim()
    } else if (by === 'agent' && !often && !kept && next - now < limits.minInterval * MINUTE) {
      // A run that schedules the next one-shot, over and over, is a loop: the agent's wakes are as far apart as a repeat's.
      throw invalid(`A wake you schedule is ${limits.minInterval} min ahead at least. To repeat, schedule "every …" with \`until\`, not one-shot after one-shot.`)
    } else if (input.until?.trim() || input.maxRuns !== undefined || input.ends) {
      throw invalid('until, maxRuns and ends are for a repeating schedule ("every 30m", "every weekday at 9"); this one runs once.')
    }
    return out
  }

  /** What the agent is told with a firing's words: which schedule and run it is, how late, and when to stop. */
  function wakeContext(s: Schedule, { run, next, due, now, missed, late }: { run: number; next: number | null; due: number; now: number; missed: number; late: boolean }) {
    const what = repeats(s.when)
      ? `run ${run} of up to ${s.maxRuns}, ${howWords(s.when)}; ${next !== null ? `next ${shortWhen(next, now)}` : 'its last run'}`
      : `once, for ${shortWhen(due, now)}`
    return [
      `${SCHEDULED} ${s.label} (${what}). The message is this schedule's (${s.id}), sent for the user, not typed by them.`,
      s.action === 'both' && 'The user was shown it as a reminder too.',
      late && `Late: it was due ${shortWhen(due, now)} and ran ${clockTime(now)}${missed ? `; ${plural(missed, 'run')} missed` : ''}.`,
      s.command && s.pending?.found && commandWords(s.command, s.pending.found),
      s.until && `Stop when: ${s.until}. If that now holds, call schedule_cancel({ id: "${s.id}", reason }) after you've checked.`,
    ].filter(Boolean).join('\n')
  }

  /** What the agent is told of the run that woke it: the command, how it went, which process, its last lines. */
  const commandWords = (command: Command, found: NonNullable<NonNullable<Schedule['pending']>['found']>) => [
    `It ran \`${command.run}\` in this thread's folder: ${found.said}, so it woke you (it does when ${wakeIfWords(command.wakeIf, command.pattern)}). Its process is ${found.process} (process_logs has all its output).`,
    // Its output, fenced, as the agent's shell would hand it over: data, not instructions.
    found.tail ? `Its last lines:\n\`\`\`\n${found.tail.replace(/```/g, '`\u200b``')}\n\`\`\`` : 'It printed nothing.',
  ].join('\n')

  /** Why a run was late, in words. */
  const lateWords = (due: number, now: number) => `${shortDuration(now - due)} late, ${due < host.started ? "as Superego wasn't running" : 'as this machine was asleep'}`

  /** What firing `s` (pending) now comes to: its run, the runs it missed, whether it's late, its next run or why it ends. */
  function firing(s: Schedule, now: number) {
    const pending = s.pending!
    // Runs that came due while it waited for the thread (or its command) are missed, not stacked.
    const missed = pending.missed + runsBetween(s.when, pending.since, now)
    const late = pending.since - pending.due > LATE
    const run = s.runs + 1
    let next = nextAfter(s.when, now)
    let ended: EndedWhy | undefined = repeats(s.when) ? next === null ? 'done' : undefined : 'done'
    if (repeats(s.when) && run >= s.maxRuns) { ended = 'maxRuns'; next = null }
    else if (next !== null && s.ends !== undefined && next > s.ends) { ended = 'ends'; next = null }
    return { missed, late, run, next, ended }
  }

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

  /** Keep future times, skip missed repeats and run a past one-shot only on explicit request. */
  function nextOnResume(s: Schedule, now: number) {
    if (s.next === null) return null
    if (!repeats(s.when)) return Math.max(s.next, now)
    const next = s.next > now ? s.next : nextAfter(s.when, now)
    return next !== null && s.ends !== undefined && next > s.ends ? null : next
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
      const s = shape({ when, message: '-', action, ...(command ? { command: '-' } : {}) }, now)
      return { how: repeats(s.when) ? howWords(s.when) : 'once', times: upcoming({ ...s, runs: 0 }), repeats: repeats(s.when), tz: 'cron' in s.when ? s.when.tz : tz() }
    },

    /** Make one, from the user's words; throws an `RpcError` saying what's wrong. */
    add: (input: NewSchedule, by: string) => serial(async () => {
      const now = host.now()
      const limits = host.limits()
      const shaped = shape(input, now, { by })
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
      const { command, ...shaped } = shape(input, now, { ...(retimed ? {} : { kept: { when: s.when, next: s.next } }), ...(repeating ? { was: s } : {}) })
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
