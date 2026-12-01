// What both halves of worktrees agree on: what it is, and what it keeps with a thread (its fact, `facts.worktrees`).
import type { ExtensionAbout } from '@superego/protocol'

/**
 * A thread's worktree: where, on which branch, the main checkout it belongs to, and whether archiving removed it. Once
 * removed, `commit` is its branch's tip then: archiving deletes a merged branch, and unarchiving makes it again there.
 * `merged`: a commit said merged elsewhere (`MERGED`). `dirty`: how many files in it were uncommitted (changed, added or untracked) as its last run ended; none, clean.
 */
export type Worktree = { path: string; branch: string; root: string; removed?: boolean; commit?: string; dirty?: number; merged?: string }

/**
 * An action: `{ thread, commit }`, a commit of the thread's branch merged elsewhere (a pull request squashed on GitHub),
 * kept with it as `merged`: archiving deletes the branch when its tip is that commit or comes before it. Only from an
 * extension (`superego.dispatch`): refused with `forbidden` from anyone else.
 */
export const MERGED = 'worktrees.merged'

/**
 * Required: archiving removes a folder and unarchiving puts it back, so it's never switched off between the two. Its
 * threads are asked for by name, `options: { worktrees: true }`, as they start or in their profile's `options`.
 */
export const about = { name: 'worktrees', version: '1.1.0', api: '^5.35', title: 'Worktrees', description: 'Give a thread a git worktree of its own.', required: true } satisfies ExtensionAbout
