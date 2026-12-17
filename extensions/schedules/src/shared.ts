// schedules: what both halves agree on. A schedule belongs to one thread and, when due, wakes it with a message, reminds
// the user (a notice, no run), or both: once ("in 30m", "tomorrow 9:00"), every so often ("every 30m") or on the
// calendar ("every weekday at 9", cron), until the agent cancels it, a number of runs or an end time. Or it runs a
// command each time (`gh pr checks`, `curl -f …/health`), as a process of its thread, and does that only when the
// result says so: the command failed, succeeded, its output changed, or shows (or lacks) a pattern. The daemon half
// keeps them (a file of its own, per machine) and fires them; the UI half draws a thread's.
import type { ExtensionAbout } from '@superegotools/protocol'

export const about = {
  name: 'schedules', version: '1.4.0', api: '^5.75', title: 'Schedules', group: 'agent',
  description: 'Wake a thread or remind you at a time, every so often or on the calendar: "check CI every 30 minutes", "remind me tomorrow at 9". Or run a command then, and wake it only when the result matters: a job hours away, watched without sleeping on it.',
} satisfies ExtensionAbout

export const TOOLS = { schedule: 'schedule', list: 'schedule_list', cancel: 'schedule_cancel' } as const

export const ACTIONS = {
  add: 'schedules.add', update: 'schedules.update', pause: 'schedules.pause', resume: 'schedules.resume', run: 'schedules.run', cancel: 'schedules.cancel',
  /** The user's OK for a command an agent scheduled in a thread whose shell asks first (their consent: never an agent's). */
  allow: 'schedules.allow',
  /** The window's: the form for a new schedule in the shown thread, and the machine's every schedule. */
  new: 'schedules.new', all: 'schedules.all',
} as const

/** What a schedule does when due: wake the agent with its message (a run), remind the user (a notice, no run), or both. */
export type Action = 'wake' | 'notify' | 'both'
export const ACTION_WORDS: Record<Action, string> = { wake: 'Wake the agent', notify: 'Remind me', both: 'Both' }

/** The kind of a reminder's notice (`threads.notice`), drawn by the window. */
export const REMINDER = 'schedules.reminder'
/**
 * A reminder's notice's data: which schedule, its run (of how many, repeating), and when it was due if it went late;
 * a command's, how it went (`exit 1`, `timed out after 60s`) and its last line.
 */
export type Reminder = { id: string; label: string; message: string; run: number; maxRuns?: number; how?: string; late?: number; result?: { said: string; line?: string } }

/**
 * When a command's run does what its schedule does (wakes the agent, reminds the user): it exits non-zero (or times
 * out), it exits 0, its output differs from the last run's, or `pattern` is in its output (`appears`) or isn't
 * (`disappears`). Otherwise the run is kept as its last, quietly.
 */
export type WakeIf = 'nonzero' | 'zero' | 'changed' | 'appears' | 'disappears'
export const WAKE_IFS: readonly WakeIf[] = ['nonzero', 'zero', 'changed', 'appears', 'disappears']
const WAKE_IF_WORDS: Record<WakeIf, (pattern?: string) => string> = {
  nonzero: () => 'it fails',
  zero: () => 'it succeeds',
  changed: () => 'its output changes',
  appears: (pattern) => `${JSON.stringify(pattern ?? '')} shows`,
  disappears: (pattern) => `${JSON.stringify(pattern ?? '')} is gone`,
}
/** A condition, as a row says it after "when": "it fails", "\"ready\" shows". */
export function wakeIfWords(wakeIf: WakeIf, pattern?: string) {
  return WAKE_IF_WORDS[wakeIf](pattern)
}
/** The command's timeout, unless it says, and at most (seconds). */
export const COMMAND_TIMEOUT = { default: 60, most: 600 } as const

/** A schedule's command: run on each firing as a process of its thread, in its folder. */
export type Command = {
  /** The shell line. */
  run: string
  wakeIf: WakeIf
  /** Text, or `/regex/`, for `appears` and `disappears`. */
  pattern?: string
  /** Seconds it may run before it's stopped (and counts as failed). */
  timeout: number
  /** Who wrote it: the user, the thread's agent, or another extension (its name). */
  by: string
  /**
   * It waits for the user's OK before it runs: an agent wrote it in a thread whose shell asks before it runs a command
   * (Claude Code's). `ok`: they gave it.
   */
  asks?: boolean
  ok?: boolean
  /** Which ask an OK answers (each counts one more): one for an older ask is refused, the command having changed since. */
  asked?: number
}

/** How a command's last run went: its process, exit (null: killed, or timed out), last line, and whether it matched. */
export type CommandRun = {
  at: number
  process: string
  exit: number | null
  timedOut?: boolean
  /** It was stopped (its thread archived, say) before it ended. */
  stopped?: boolean
  /** Its output's last line that says something, cut short. */
  line?: string
  /** Its output's hash, and the command it was of: `changed` compares the next run's with it. */
  hash: string
  of: string
  /** Its condition held: it woke the agent (or reminded the user). */
  matched: boolean
}

/** How a run went, in words: "exit 1", "exit 0", "timed out after 60s", "stopped". */
export function runWords(r: Pick<CommandRun, 'exit' | 'timedOut' | 'stopped'>, timeout?: number) {
  if (r.timedOut) return `timed out${timeout ? ` after ${timeout}s` : ''}`
  if (r.stopped) return 'stopped'
  return r.exit === null ? 'killed' : `exit ${r.exit}`
}

/** How the context a firing gives the agent starts (`⏰ Scheduled: Check CI (run 1 of up to 48, …).`), for the window to find it. */
export const SCHEDULED = '⏰ Scheduled:'

/** What the window reads of a firing's context: the schedule's name, and the run it was (`run 1 of 48`, `once`), late or not. */
export function readFiring(text: string): { label: string; what: string; late: boolean } | undefined {
  const m = /^⏰ Scheduled: (.+) \((run \d+ of up to \d+|once)[^)]*\)\./.exec(text)
  return m ? { label: m[1]!, what: m[2]!.replace(' of up to ', ' of '), late: /\nLate: /.test(text) } : undefined
}

/** The scoped live value (scope: a thread's id) of its schedules, active and paused, soonest first. */
export const THREAD_VALUE = 'schedules.thread'
/** The method listing schedules (`{ thread? }`), ended ones too. */
export const LIST_METHOD = 'schedules.list'
/** The live value of the machine's schedules that are going, every thread's, soonest first. */
export const ALL_VALUE = 'schedules.all'
/** The method saying what a time in words comes to (`{ when, action? }` → `Understood`), for a form to show as it's typed. */
export const UNDERSTAND_METHOD = 'schedules.understand'
/** The live value of what's wrong with the machine's schedules, if anything (its file unreadable): a string, or null. */
export const PROBLEM_VALUE = 'schedules.problem'
/** Its section in Settings (the machine's), and the UI drawn under it. */
export const SECTION = 'schedules'

/** The method finding a time in what was said (`{ text }` → `{ when, message, action? }` or null), for `/schedule …`. */
export const SPLIT_METHOD = 'schedules.split'

/** What a time in words comes to: how it repeats in words, its next runs, and the zone they're in. */
export type Understood = { how: string; times: number[]; repeats: boolean; tz: string }

/** Machine settings (Settings → Extensions & MCP → Schedules). */
export const SETTINGS = {
  minInterval: 'schedules.minInterval',
  maxRuns: 'schedules.maxRuns',
  days: 'schedules.days',
  perThread: 'schedules.perThread',
} as const

/**
 * The guards no setting goes past: what a recurring schedule may cost at most. How often one thread is woken in an hour,
 * all told (one-shots the agent chains one after another too), is the core's wake budget (`WAKES_PER_HOUR`).
 */
export const CAPS = { maxRuns: 500, days: 30, perMachine: 100, minIntervalMinutes: 1 } as const
/** The settings' defaults. */
export const DEFAULTS = { minIntervalMinutes: 5, maxRuns: 48, days: 7, perThread: 10 } as const

/**
 * When a schedule fires: once, at a time (epoch ms); every `every` ms, the first at `anchor + every`; or on the
 * calendar, as `cron` says (five fields), on the wall clock of `tz` (the machine's zone when it was made).
 */
export type When = { at: number } | { every: number; anchor: number } | { cron: string; tz: string }

/** Why a schedule ended. */
export type EndedWhy = 'done' | 'cancelled' | 'maxRuns' | 'ends' | 'archived'

export type Schedule = {
  /** `s_<rand>` */
  id: string
  /** The thread it wakes (its owner): it lives on, and fires from, that thread's machine. */
  thread: string
  /** A short name for the UI ("Check CI"). */
  label: string
  /** What the agent is told when it fires (wake), or the user is reminded of (notify). */
  message: string
  /** What it does when due. */
  action: Action
  when: When
  /** The words it was made from ("every 30m"), as the user or agent said them. */
  said: string
  /** Recurring: a condition the agent checks each run, and cancels it once it holds ("CI is green"). */
  until?: string
  /** A command it runs each time, doing what it does only when the result says so. */
  command?: Command
  /** How its command's last run went. */
  last?: CommandRun
  maxRuns: number
  /** Recurring: when it stops, whatever else (epoch ms). */
  ends?: number
  /** Its next run, while it has one. */
  next: number | null
  runs: number
  /** Runs it missed (the machine asleep, the daemon down, the thread busy past another), all told. */
  missed: number
  lastRun?: number
  /** Paused by the user, after restore or after two failed wakes: it doesn't fire until resumed. */
  paused: boolean
  /** Held out of live lists since its thread was archived. */
  held?: number
  /** Who made it: the thread's agent, the user, or another extension (its name). */
  by: string
  created: number
  /**
   * Due, and waiting for its thread to be free (not working, not waiting on the user): `since` when it came due,
   * `due` the time it was due, `missed` the runs it skipped to get here; `now`, run now by the user (paused or not);
   * `told`, its lateness said already; `reminded`, its reminder given already (one that does both, its wake yet to go).
   */
  pending?: {
    since: number; due: number; missed: number; now?: boolean; told?: boolean; reminded?: boolean
    /** Its command runs, as this process, until `deadline` (epoch ms): then it's stopped. */
    process?: string; run?: number; deadline?: number; timedOut?: boolean
    /** Its command's run matched: how (for the agent's words and the reminder), and its last lines. */
    found?: { said: string; line?: string; process: string; tail: string }
  }
  /** Why its last firing couldn't be sent, if it couldn't: it's tried again with the next tick. */
  error?: string
  /** Wakes in a row whose run failed: two pause it. */
  failures?: number
  /** It woke the thread and that run hasn't ended yet. */
  awaiting?: boolean
  ended?: { at: number; why: EndedWhy; reason?: string }
}

/** What the sidebar and the header read of a thread (`thread.facts.schedules`): its soonest run, and how many it has. */
export type Facts = { next: number | null; label?: string; count: number; paused: number; pending: number }

/** A `schedule` call's details, for its row: what was understood. */
export type ScheduleDetails = {
  id: string; label: string; said: string; action: Action; next: number | null; times: number[]; how: string; every?: number; until?: string; maxRuns: number; ends?: number
  command?: { run: string; when: string; asks?: boolean }
}

/** Live lists include paused schedules. Older daemons also send held schedules. */
export const visibleSchedule = (s: Schedule) => !s.ended && s.held === undefined

/**
 * A schedule's lifecycle phase, derived from its persisted fields in precedence order:
 * ended → held (thread archived) → asking (command waits for user OK) → paused →
 * running-command → ready-to-fire (command matched) → due → scheduled.
 */
export type SchedulePhase = 'ended' | 'held' | 'asking' | 'paused' | 'running-command' | 'ready-to-fire' | 'due' | 'scheduled'

export function phaseOf(s: Pick<Schedule, 'ended' | 'held' | 'paused' | 'command' | 'pending'>): SchedulePhase {
  if (s.ended) return 'ended'
  if (s.held !== undefined) return 'held'
  if (s.command?.asks) return 'asking'
  if (s.paused) return 'paused'
  if (s.pending?.process) return 'running-command'
  if (s.pending?.found) return 'ready-to-fire'
  if (s.pending) return 'due'
  return 'scheduled'
}
