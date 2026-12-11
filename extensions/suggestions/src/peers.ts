// A draft's peers, for its openers: the conversations like it in its project, on any machine (a project's leads on the
// others, for a lead's draft). Like it: on the same profile, top-level, in use. Pure: the window hands what it has here.
import type { Project, ThreadInfo } from '@superegotools/protocol'

/** At most this many peers go with the ask, the most recently active. */
export const PEERS = 3

/** A peer where it is: its machine (the window's id and label) and the thread. */
export type PeerAt = { machine: { id: string; label: string }; thread: ThreadInfo }

/** Whether `cwd` is `path` or in it. */
const within = (cwd: string, path: string) => cwd === path || cwd.startsWith(path.endsWith('/') ? path : `${path}/`)

/**
 * The threads like a draft (on `machine`, in `cwd`, starting on `profile`) in its project: the project of the draft's
 * machine whose folder it's in, then each machine's threads of that project on that profile, not under another thread
 * nor archived; the most recently active first, `PEERS` at most. None for a draft outside any project or with no profile.
 */
export function peersOf(
  draft: { machine: string; cwd?: string; profile?: string },
  machines: readonly { id: string; label: string }[],
  projects: Readonly<Record<string, readonly Project[] | undefined>>,
  threads: Readonly<Record<string, readonly ThreadInfo[] | undefined>>,
): PeerAt[] {
  const { cwd, profile } = draft
  if (!cwd || !profile) return []
  const project = projects[draft.machine]?.find((p) => p.paths.some((path) => within(cwd, path)))
  if (!project) return []
  return machines.flatMap((machine) => (threads[machine.id] ?? [])
    .filter((t) => t.project.id === project.id && t.profile?.name === profile && !t.parent && !t.archived && !t.hidden)
    .map((thread) => ({ machine: { id: machine.id, label: machine.label }, thread })))
    .sort((a, b) => b.thread.activeAt - a.thread.activeAt)
    .slice(0, PEERS)
}
