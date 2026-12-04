// A project's conversation, as the window reads it: the thread each machine names as the project's own
// (`Project.conversations`, by machine daemon id), which its row opens, titled with the project's name (the title bar
// too); and the profile an empty one starts on (`Project.conversationProfile`, as the machine works it out). What waits
// on the user there besides its status is its `facts.waiting` (model.ts's `waitingIn`).
import type { Project } from '@superego/protocol'

/** Lead's profile: its conversations have a board. */
export const LEAD_PROFILE = 'lead'
/** Lead's board pane, opened beside the conversation. */
export const BOARD_PANE = 'lead-board'

/** The project's conversation on the machine whose daemon is `daemon`, by its thread's id; none yet. */
export const conversationOn = (project: Pick<Project, 'conversations'>, daemon: string): string | undefined =>
  project.conversations?.[daemon] || undefined

/**
 * The project a thread is the conversation of, on the machine whose daemon is `daemon`, among that machine's
 * `projects`: the one whose record names it there. None: it's a thread like any.
 */
export function conversationOf<P extends Pick<Project, 'id' | 'conversations'>>(thread: { id: string; project: { id?: string } }, daemon: string | undefined, projects: readonly P[] | undefined): P | undefined {
  if (!daemon || !thread.project.id) return undefined
  const project = projects?.find((p) => p.id === thread.project.id)
  return project && conversationOn(project, daemon) === thread.id ? project : undefined
}
