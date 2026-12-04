// A project's conversation, as the sidebar reads it: the thread each machine names as the project's own
// (`Project.conversations`, by machine daemon id), which its row opens, titled with the project's name; and the profile
// an empty one starts on (`Project.conversationProfile`, as the machine works it out). Lead's board, beside a
// conversation on Lead, says what waits on the user there (until rows read `facts.waiting`).
import type { Project } from '@superego/protocol'

/** Lead's profile: its conversations have a board. */
export const LEAD_PROFILE = 'lead'
/** Lead's board, scoped by the conversation's thread: what a row reads of it. */
export const BOARD = 'lead.board'
/** Lead's board pane, opened beside the conversation. */
export const BOARD_PANE = 'lead-board'

/** The project's conversation on the machine whose daemon is `daemon`, by its thread's id; none yet. */
export const conversationOn = (project: Pick<Project, 'conversations'>, daemon: string): string | undefined =>
  project.conversations?.[daemon] || undefined
