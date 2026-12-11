// What both halves agree on: the tools' names and how a task can end.
import type { ExtensionAbout } from '@superegotools/protocol'

export const START = 'task_start'
export const FINISH = 'task_finish'

/** success: the goal was reached; failure: it wasn't; inconclusive: plans changed, it was dropped, or there's no proof. */
export const ENDINGS = ['success', 'failure', 'inconclusive'] as const
export type Ending = (typeof ENDINGS)[number]

export const about = { name: 'tasks', version: '1.0.0', api: '^5.80', title: 'Task reporting', group: 'agent', load: 'always', description: 'Report work as a few titled tasks, each with how it went.' } satisfies ExtensionAbout
