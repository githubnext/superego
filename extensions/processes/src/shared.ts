// processes: what it is, for both halves, and the names and shapes they share.
import { obj, opt, str, type Static } from '@earendil-works/pi-schema'
import type { ExtensionAbout } from '@superegotools/protocol'

/** The pane: the processes of a thread and its folder, the selected one's output below. Params: `{}` or `{ id }`. */
export const PANE = 'processes'

/** What the pane's `select` takes: a process it lists, by its id. */
export const SELECT = obj({ id: str({ minLength: 1 }) })
export type SelectArgs = Static<typeof SELECT>
/** What its `follow` takes: the process whose output to follow (selected first), or the one selected. */
export const FOLLOW = obj({ id: opt(str({ minLength: 1 })) })
export type FollowArgs = Static<typeof FOLLOW>

export const about = {
  name: 'processes', version: '1.10.0', api: '^5.93', title: 'Processes', group: 'beside',
  description: 'Background jobs beside the thread, run by the machine: dev servers, watchers, a long build or test run not to block on. Their output, a wait that ends the moment one does (not a sleep), and a word when one ends after your turn. Not for ordinary commands.',
  panes: {
    // One pane shows them all: its `id` is which is selected, not what it is (`key` names none), so opening it with
    // another keeps the pane and selects that one.
    [PANE]: {
      about: "the processes of this thread and its folder, the selected one's output below. Params: {} or { id }", shares: ['id'], key: [],
      read: 'the processes it lists (id, name, state), the one selected, and whether its output follows the end (process_logs reads the output)',
      acts: {
        select: { about: '{ id }: show a process, selected and marked, its output below', params: SELECT },
        follow: { about: "{ id? }: scroll a process's output (the selected one's, unless id) to its end and follow it", params: FOLLOW },
      },
    },
  },
} satisfies ExtensionAbout

/** A thread's processes and its folder's, as a live value scoped by the thread's id: `ProcessInfo[]`. */
export const LIST = 'processes.list'
/** Where a process's output stands, scoped by its id: `OutputMark`. Changes as output arrives (at most every 100ms). */
export const OUTPUT = 'processes.output'

/** What last went wrong that no action's caller heard of (a save, reading output, taking processes back), or null. */
export const TROUBLE = 'processes.trouble'

/** Its output, from a position: `processes.read`. */
export const READ = 'processes.read'

/** The `process:<id>` links that open one in the pane. */
export const SCHEME = 'process'
/**
 * The kind of mention that names one, `@process:<id>`: the pane's Add to message, and `@` offering the thread's. Sent,
 * it's drawn as a `process:<id>` link, which opens it in the pane.
 */
export const MENTION = SCHEME
export const linkTo = (process: Pick<ProcessInfo, 'id' | 'name' | 'command'>) => `[${titleOf(process).replace(/[[\]\\]/g, '\\$&')}](${SCHEME}:${process.id})`

/** A report's entry kind in the transcript (a notice of processes'). */
export const REPORT = 'processes.report'

export type ProcessState = 'idle' | 'starting' | 'running' | 'stopping' | 'exited' | 'failed' | 'lost'

/** Whom a process belongs to: a thread (agent-started), a folder (shared by every thread there), or the machine. */
export type Owner = { thread: string } | { folder: string } | { machine: true }

/** When its owner thread is woken by its end: any end, only a failure, or never. A stop never wakes it. */
export type Notify = 'exit' | 'failure' | 'never'

/**
 * What it's for: a `server` is meant to stay up (a dev server, a watcher), so it's restarted when it dies; a `task` runs
 * to completion (a build, a test run, a script), and what it came to is its result.
 */
export type ProcessKind = 'server' | 'task'

/** The kind a process is when it isn't said: a server if it says when it's ready or where it serves, or is kept up across restarts, else a task. */
export const kindOf = (spec: { ready?: string; keep?: boolean; preferredUrl?: string }): ProcessKind => spec.ready || spec.keep || spec.preferredUrl ? 'server' : 'task'

/** When a thread is woken by its end, unless it said: a task's any end, a server's only a failure. */
export const notifyOf = (p: { notify?: Notify; kind: ProcessKind }): Notify => p.notify ?? (p.kind === 'server' ? 'failure' : 'exit')

/** A process as Processes keeps it (its env aside: that stays on the machine). */
export type ProcessInfo = {
  /** `p_<8 hex>`, unique on the machine. */
  id: string
  /** Unique among its owner's live processes. */
  name?: string
  owner: Owner
  cwd: string
  command: string
  /**
   * (1.4) A `server` (meant to stay up) or a `task` (runs to completion). Unless said, a server if it has `ready`,
   * `keep` or `preferredUrl`, or once a run prints where it serves (`urls`); else a task.
   */
  kind: ProcessKind
  /** Text (or `/regex/`) in its output that marks it ready: till then it's `starting`. */
  ready?: string
  /** Milliseconds between SIGTERM and SIGKILL as it's stopped. */
  grace: number
  /** (1.4) As it was given; unset, by its kind (`notifyOf`). */
  notify?: Notify
  /** `on-failure`: started again after a failure (1s, then longer, up to 60s; given up after 5 in 2 minutes). */
  restart: 'never' | 'on-failure'
  /** Started again when the daemon starts after a restart of the machine, if it was running then. */
  keep: boolean
  /**
   * (1.5) The action that restarts it, an extension's own (`run.restart`): wherever the window offers its Start or
   * Restart (the chip's menu, the pane, a report), it shows that action's keys, and runs it as its keys would, with the
   * thread it's offered in (`{ thread }`), instead of `processes.restart` (still used while that action isn't there).
   * Only an extension's, for an action of its own: see `ownRestart`.
   */
  restartAction?: string
  /** (1.10) The address to open, as it was started with (`url`): the first of each run's `urls`, printed or not. */
  preferredUrl?: string
  /** Who started it. */
  by: { thread?: string; extension?: string; user?: true }
  state: ProcessState
  pid?: number
  /** How many times it has run. */
  run: number
  startedAt?: number
  endedAt?: number
  /** Its exit code; null when a signal ended it (or it's unknown: killed after its grace). */
  exitCode?: number | null
  signal?: string | null
  /** It was stopped (by the user, an agent, its thread's archiving), not ended on its own. */
  stopped?: boolean
  /** Why it couldn't start, or what became of it ("stopped by a restart of the machine"). */
  error?: string
  /** It ended while no daemon ran: found so as the daemon started. */
  whileAway?: boolean
  /** Its failure was seen (in the pane, or acted on): no longer marked on its thread's row. */
  seen?: boolean
  /**
   * (1.10) Where its servers are, while it runs: `preferredUrl`, then the web addresses on this machine or its network
   * its run printed (`http://localhost:5173/`), one per origin.
   */
  urls?: string[]
  /** (1.3) The one of `urls` to open in a Browser pane: the one the user picked (`processes.pickUrl`), else the first. */
  url?: string
}

/**
 * Whether `action` may restart a process `by` started: only an extension's, for an action in its own namespace
 * (`<name>.…`). An agent's shell or another extension naming one would make the user's Restart run what they chose.
 */
export const mayRestartWith = (action: string, by: ProcessInfo['by']) => Boolean(by.extension && action.startsWith(`${by.extension}.`))

/** A process's own restart action, when it has one it may use (`mayRestartWith`); else Processes' restart is used. */
export const ownRestart = (p: Pick<ProcessInfo, 'restartAction' | 'by'>) =>
  p.restartAction && mayRestartWith(p.restartAction, p.by) ? p.restartAction : undefined

/** Where its output stands, in bytes of all it ever wrote: `end` grows; `start` is where its current (or last) run began. */
export type OutputMark = { end: number; start: number }

/** A slice of its output, from `processes.read`. */
export type OutputSlice = {
  text: string
  /** Where `text` starts: later than asked when that part is gone (rotated away, or past what one read gives). */
  from: number
  end: number
  /** Where its current (or last) run's output begins. */
  start: number
  /** Where the oldest output kept begins: what's before it is gone. */
  first: number
}

/** A thread's processes, as `thread.facts.processes`: for its row's mark. Absent when none run or failed unseen. */
export type ProcessFacts = { running: number; starting: number; failed: number }

/** What a report in the transcript carries: the process, how it ended, and its last lines. */
export type ReportData = { id: string; title: string; how: string; failed: boolean; tail: string; whileAway?: boolean }

/**
 * What a process_* tool's call says of it, for its row's one line (`ToolDetails`): what it's called, how it stands (or how
 * the call went: "done in 6m", "ready on :5173", "timed out after 30s"), and, when it failed, its last line.
 */
export type ToolDetails = { id: string; title: string; state: string; failed: boolean; last?: string }

/** Where it serves, short: `:5173` on this machine, else its host. */
export function servedAt(url: string) {
  const u = URL.parse(url)
  if (!u) return url
  return /^(localhost|127\.0\.0\.1|\[::1\]|0\.0\.0\.0)$/.test(u.hostname) && u.port ? `:${u.port}` : u.host
}

/** How it stands, in a few words: "starting", "ready on :5173", "running", "done in 6m", "exited with 1 after 4m". */
export function stateWords(p: Pick<ProcessInfo, 'state' | 'kind' | 'url' | 'exitCode' | 'signal' | 'stopped' | 'error' | 'startedAt' | 'endedAt'>) {
  if (p.state === 'idle') return 'not started'
  if (p.state === 'starting' || p.state === 'stopping') return p.state
  if (p.state === 'running') return p.url ? `ready on ${servedAt(p.url)}` : p.kind === 'server' ? 'up' : 'running'
  return endedHow(p)
}

/** Its last line of output worth showing: not a blank one, nor one of Processes' own (`── exited with 1 ──`). */
export function lastLine(text: string) {
  const lines = text.split('\n')
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i]!.trim()
    if (line && !/^── .* ──$/.test(line)) return line.length > 200 ? `${line.slice(0, 199)}…` : line
  }
  return undefined
}

/** Live: it runs, or is on its way up or down. */
export const live = (state: ProcessState) => state === 'starting' || state === 'running' || state === 'stopping'
/** Ended: it ran and isn't running now. */
export const ended = (state: ProcessState) => state === 'exited' || state === 'failed' || state === 'lost'

/** What to call it: its name, else its command, cut short. */
export function titleOf({ name, command }: Pick<ProcessInfo, 'name' | 'command'>) {
  if (name) return name
  const line = command.replace(/\s+/g, ' ').trim()
  return line.length > 48 ? `${line.slice(0, 47)}…` : line
}

/** A span of time, short: `8s`, `4m`, `2h`, `3d`. */
export function span(ms: number) {
  const s = Math.max(0, Math.round(ms / 1000))
  if (s < 60) return `${s}s`
  if (s < 3600) return `${Math.round(s / 60)}m`
  if (s < 86400) return `${Math.round(s / 3600)}h`
  return `${Math.round(s / 86400)}d`
}

/** How it ended, in words: "exited with 1 after 4m", "done in 41s", "stopped", "gone with a restart". */
export function endedHow(p: Pick<ProcessInfo, 'state' | 'exitCode' | 'signal' | 'stopped' | 'error' | 'startedAt' | 'endedAt'>) {
  const after = p.startedAt && p.endedAt ? span(p.endedAt - p.startedAt) : undefined
  if (p.state === 'lost') return 'gone with a restart'
  if (p.stopped) return 'stopped'
  if (p.error && p.exitCode === undefined) return `couldn't start: ${p.error}`
  if (p.exitCode === 0) return after ? `done in ${after}` : 'done'
  const how = typeof p.exitCode === 'number' ? `exited with ${p.exitCode}` : p.signal ? `killed by ${p.signal}` : 'ended'
  return after ? `${how} after ${after}` : how
}
