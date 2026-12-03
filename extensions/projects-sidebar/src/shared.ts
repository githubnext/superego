// What the Projects sidebar is, and the names it shares with Lead.
import type { ExtensionAbout } from '@superego/protocol'

export const about = {
  name: 'projects-sidebar', version: '1.1.0', api: '^5.65', title: 'Projects sidebar', group: 'around',
  description: 'A sidebar of projects instead of threads: pick a project and talk to its lead.',
} satisfies ExtensionAbout

/** The sidebar, a section of the window's (beside Threads). */
export const LIST = 'projects-sidebar.list'

/**
 * The project setting naming the thread that leads it on a machine, each machine's own (Lead declares it, and sets
 * its machine's as a Lead thread starts in a project, or is first used in one there). Read from a project's
 * `machineSettings[<machine id>]`.
 */
export const LEAD_THREAD = 'leadThread'

/** Lead's board, scoped by the lead's thread: what the sidebar reads of it. */
export const BOARD = 'lead.board'
/** Lead's board pane, opened beside the lead. */
export const BOARD_PANE = 'lead-board'
/** The profile a lead runs on: a project's empty lead conversation starts its thread with it. */
export const LEAD_PROFILE = 'lead'

/** App setting: the projects you pinned (their ids), first pinned first: the same in every window, as thread pins are. */
export const PROJECT_PINS = 'projects-sidebar.pins'
/** The window action that focuses the sidebar (and Threads) on a project, or leaves it. */
export const FOCUS = 'projects-sidebar.focus'
