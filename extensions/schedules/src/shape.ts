// schedules: what a schedule is, apart from the scheduler that keeps them: what was said, shaped and checked against
// the guards (`shape`, `commandOf`), whether a command may run and whether its run matched, what a firing comes to
// (`firing`, `nextOnResume`, `upcoming`) and what the agent is told of it. Pure: no clock, host or state of its own.
import { RpcError, type ThreadInfo } from '@superegotools/protocol'
import {
  CAPS, COMMAND_TIMEOUT, phaseOf, SCHEDULED, visibleSchedule, WAKE_IFS, wakeIfWords,
  type Action, type Command, type CommandRun, type EndedWhy, type Facts, type Schedule, type WakeIf, type When,
} from './shared.ts'
import { clockTime, DAY, firstRun, howWords, MINUTE, nextAfter, parseAt, parseWhen, repeats, runsBetween, shortestGap, shortWhen, WhenError } from './when.ts'

/** The guards, as this machine's settings say (`CAPS` bound them). */
export type Limits = { minInterval: number; maxRuns: number; days: number; perThread: number }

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
function patternTest(pattern: string): (text: string) => boolean {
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
export function lastLine(output: string) {
  const line = output.split('\n').map((l) => l.trim()).filter(Boolean).at(-1)
  return line && line.length > 160 ? `${line.slice(0, 159)}…` : line
}
/** Output's last lines, for the agent: `TAIL_LINES` at most, `TAIL_CHARS` at most. */
export function lastLines(output: string) {
  const lines = output.replace(/\n+$/, '').split('\n').slice(-TAIL_LINES).join('\n')
  return lines.length > TAIL_CHARS ? `…${lines.slice(-TAIL_CHARS + 1)}` : lines
}

/** It doesn't fire: paused, or its command waits for the user's OK. */
export const idle = (s: Pick<Schedule, 'paused' | 'command'>) => s.paused || Boolean(s.command?.asks)

/** How late a run may go before it says so: a little over the minute's tick. */
const LATE = 2 * MINUTE
/** How long an archived thread's schedules wait for it before they end. */
export const HELD_FOR = 30 * DAY
/** How long an ended schedule is kept (for `schedules.list`) before it's forgotten. */
export const KEPT_FOR = 7 * DAY

export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`
const ACTIONS: readonly Action[] = ['wake', 'notify', 'both']

/** A short name from a message: its first words. */
function labelOf(message: string) {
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

export const invalid = (message: string) => new RpcError('invalid', message)

/** A time in words, read; a `WhenError` as an `invalid` one, saying `what` it was for. */
export function read<T>(work: () => T, what?: string): T {
  try { return work() } catch (error) {
    if (error instanceof WhenError) throw invalid(what ? `${what}: ${error.message}` : error.message)
    throw error
  }
}

/** Clear the live command-process receipt fields on a pending firing once the command finishes. */
export function clearCommandRun(pending: NonNullable<Schedule['pending']>) {
  delete pending.process
  delete pending.run
  delete pending.timedOut
  delete pending.deadline
}

/** Merge a partial update onto an existing schedule into the full input `shape()` validates. */
export function mergeUpdateInput(s: Schedule, change: ScheduleChange, said: string | undefined, repeating: boolean): Omit<NewSchedule, 'thread'> {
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
export function commandChanged(s: Schedule, command: Omit<Command, 'by'> | undefined, shaped: Pick<Schedule, 'maxRuns' | 'ends'>, retimed: boolean) {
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

/** What `shape` goes by: the machine's guards and timezone; the time a schedule has, the schedule it changes, who changes it. */
export type ShapeOptions = { limits: Limits; tz: string; kept?: { when: When; next: number | null }; was?: Schedule; by?: string }

/**
 * What a schedule is from what was said (`input`), checked against the guards (`limits`): its time read in `tz`
 * (unless `kept`, the time it has, which stands), its runs and end. `was`: the schedule it changes, whose runs count.
 * Throws `invalid`.
 */
export function shape(input: Omit<NewSchedule, 'thread'>, now: number, { limits, tz, kept, was, by }: ShapeOptions) {
  const message = input.message.trim()
  if (!message) throw invalid('A schedule needs a message: what the agent is told, or you are reminded of, when it fires.')
  const action = input.action ?? 'wake'
  if (!ACTIONS.includes(action)) throw invalid(`action is wake, notify or both, not ${String(action)}.`)
  const command = commandOf(input)
  const when = kept?.when ?? read(() => parseWhen(input.when, now, tz))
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
export function wakeContext(s: Schedule, { run, next, due, now, missed, late }: { run: number; next: number | null; due: number; now: number; missed: number; late: boolean }) {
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

/** What firing `s` (pending) now comes to: its run, the runs it missed, whether it's late, its next run or why it ends. */
export function firing(s: Schedule, now: number) {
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

/** Keep future times, skip missed repeats and run a past one-shot only on explicit request. */
export function nextOnResume(s: Schedule, now: number) {
  if (s.next === null) return null
  if (!repeats(s.when)) return Math.max(s.next, now)
  const next = s.next > now ? s.next : nextAfter(s.when, now)
  return next !== null && s.ends !== undefined && next > s.ends ? null : next
}

