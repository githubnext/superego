// What the Projects sidebar is, for both halves, and the names they share.
import type { ExtensionAbout } from '@superego/protocol'

export const about = {
  name: 'projects-sidebar', version: '1.0.0', api: '^5.52', title: 'Projects sidebar', group: 'around',
  description: 'A sidebar of projects instead of threads: pick a project and talk to its lead.',
} satisfies ExtensionAbout

/** The sidebar, a section of the window's (beside Threads). */
export const LIST = 'projects-sidebar.list'

/** The action that starts a project's lead (`{ id }`): a thread on the Lead profile named after it, remembered as its lead. Answers its `ThreadInfo`. */
export const START_LEAD = 'projects-sidebar.startLead'

/** Setting: whether a project made on this machine starts its lead at once. */
export const START_ON_CREATE = 'projects-sidebar.startOnCreate'

/**
 * The project setting naming the thread that leads it (Lead declares it, and sets it as a Lead thread starts in a
 * project, or is first used in one; starting a lead from here sets it too). Read from a project's `settings`.
 */
export const LEAD_THREAD = 'leadThread'

/** Lead's board, scoped by the lead's thread: what the sidebar reads of it. */
export const BOARD = 'lead.board'
/** Lead's board pane, opened beside the lead. */
export const BOARD_PANE = 'lead-board'
/** The profile whose threads are leads, when a project names none, and that the leads started here run on. */
export const LEAD_PROFILE = 'lead'
