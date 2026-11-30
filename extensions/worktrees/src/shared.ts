// What both halves of worktrees agree on: what it is, and what it keeps with a thread (its fact, `facts.worktrees`).
import type { ExtensionAbout } from '@superego/protocol'

/**
 * A thread's worktree: where, on which branch, the main checkout it belongs to, and whether archiving removed it. Once
 * removed, `commit` is its branch's tip then: archiving deletes a merged branch, and unarchiving makes it again there.
 * `dirty`: how many files in it were uncommitted (changed, added or untracked) as its last run ended; none, clean.
 */
export type Worktree = { path: string; branch: string; root: string; removed?: boolean; commit?: string; dirty?: number }

/**
 * Required: archiving removes a folder and unarchiving puts it back, so it's never switched off between the two. Its
 * threads are asked for by name, `options: { worktrees: true }`, as they start or in their profile's `options`.
 */
export const about = { name: 'worktrees', version: '1.0.0', api: '^5.35', title: 'Worktrees', description: 'Give a thread a git worktree of its own.', required: true } satisfies ExtensionAbout
