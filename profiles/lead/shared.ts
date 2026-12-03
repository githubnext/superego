// What Lead is, for both halves (spread into each), and what they share: the board's value and its shapes.
import type { ThreadActivity, WorktreeChanges } from 'superego'
import type { Intent } from './intent.ts'

export const about = {
  name: 'lead', api: '^5.61', title: 'Lead',
  panes: {
    'lead-board': "the user's overview of this thread's work: the plan's waves, what needs the user (decisions from " +
      "board_ask, lanes' questions, stalls, failures), lanes at work with what they're doing and any held note, lanes " +
      'ready to land, and what landed; no params',
  },
}

/** What the board shows besides what the window knows of threads, scoped by the lead's thread. */
export const BOARD = 'lead.board'
/** The board pane's kind. */
export const PANE = 'lead-board'
/** The method: each lane's last answer in a line, and whether its work is merged (`Lane[]`). */
export const LANES = 'lead.lanes'

/**
 * The project setting naming the thread that leads a project on a machine (its id), each machine's own
 * (`Project.machineSettings[<machine id>]`): a Lead thread sets its machine's (lead.ts).
 */
export const LEAD_THREAD = 'leadThread'

/** Settings, a section "Lead" (`superego.settings`): lanes at once, minutes until a lane counts as stalled, the profile lanes run as. */
export const SETTINGS = { cap: 'lead.cap', stalled: 'lead.stalledAfter', profile: 'lead.laneProfile' } as const

/** A lane's report as the board keeps it until dismissed: how it ended, what it said, its branch and what it changed. */
export type Report = {
  id: string; title: string; at: number; outcome: 'done' | 'error' | 'question'; answer: string
  branch?: string; changes?: WorktreeChanges; merged?: boolean
}

/** An answer offered to a decision, with a line about it where the label needs one. */
export type Option = { label: string; description?: string }

/**
 * A decision the lead put on the board (board_ask) for the user: the question, its options, the lanes it's about (ids
 * or titles), and its answer once given: by the user on the board, or by the lead closing it (board_close).
 */
export type Decision = {
  id: string; question: string; options: Option[]; about: string[]; at: number
  answer?: { text: string; at: number; by: 'user' | 'lead' }
}

/**
 * The work as the lead lays it out (board_plan): a title, a line on where it stands, its waves of lanes. A lane is a
 * thread's id, a queued start's (until it starts, when it becomes its thread's), or a title for one not started yet.
 */
export type Plan = { title?: string; summary?: string; waves: { title: string; lanes: string[] }[]; at: number }

/** A follow-up held for a working lane, delivered as one message when it's free (or dropped). */
export type HeldNote = { text: string; at: number; count: number }

/**
 * The tool call a lane is in, as the board has it: its command left out (it can be long: a heredoc), what it's at
 * (`intentOf` its command) in its place.
 */
export type LaneActivity = Omit<ThreadActivity, 'command'> & { intent?: Intent }

/**
 * One lead's board: what each working lane is doing, stalled lanes, held notes, queued starts, each lane's changes,
 * its reports, the plan and the decisions.
 */
export type Board = {
  activity: Record<string, LaneActivity>
  stalled: Record<string, { since: number; activity?: LaneActivity }>
  held: Record<string, HeldNote>
  queued: { id: string; title: string; at: number }[]
  changes: Record<string, WorktreeChanges>
  /** What went wrong reading a lane (its worktree), by lane: said on its row. */
  problems: Record<string, string>
  reports: Report[]
  plan?: Plan
  decisions: Decision[]
}
export const EMPTY_BOARD: Board = { activity: {}, stalled: {}, held: {}, queued: [], changes: {}, problems: {}, reports: [], decisions: [] }

/** `lead.lanes`: a lane's last answer in a line, and whether its branch is merged (null: no branch, or unknown). */
export type Lane = { id: string; answer: string | null; merged: boolean | null }

/** A tool call as a line: `bash · sleep 3`. */
export const describe = (activity: LaneActivity) => activity.subject ? `${activity.tool} · ${activity.subject}` : activity.tool
