// What both halves of worktrees agree on: what it is, and what it keeps with a thread (its fact, `facts.worktrees`).
import type { ExtensionAbout } from '@superegotools/protocol'

/**
 * A thread's worktree: where, on which branch, the main checkout it belongs to, and whether archiving removed it. Once
 * removed, `commit` is its branch's tip then: archiving deletes a merged branch, and unarchiving makes it again there.
 * `merged`: a commit said merged elsewhere (`MERGED`). `base`: the commit it was made at. `onto`: the ref it was started
 * from, when one was asked for (`options: { worktrees: { base } }`), its main branch from then on. `dirty`: how many files in it were uncommitted (changed, added or untracked) as its last run ended; none, clean.
 */
export type Worktree = { path: string; branch: string; root: string; removed?: boolean; commit?: string; dirty?: number; merged?: string; base?: string; onto?: string }

/** What a branch changed since it left the main branch, committed work only: its files (the first 30, `more` past them) and lines. */
export type WorktreeChanges = { files: { path: string; added: number; removed: number }[]; added: number; removed: number; more?: number }

/**
 * A thread's worktree as it stands (`worktrees.status`): its branch and folder, whether archiving removed it, whether
 * its work is merged (into the main branch or its upstream, or said merged elsewhere: `MERGED`; a branch with no
 * commits of its own isn't), how many commits it has that the main branch hasn't (`ahead`), and what it changed. The
 * main branch is the ref it started from, when it was asked to (`onto`). `tip`: its branch's newest commit (or the one
 * kept when archiving deleted it); none in a repository with no commits. `problem` (1.4): why `ahead` and `merged`
 * can't be told: the ref it started from is gone (they're 0 and false then, never measured against another branch).
 */
export type WorktreeStatus = { branch: string; path: string; removed: boolean; merged: boolean; ahead: number; changes: WorktreeChanges; tip?: string; problem?: string }

/** The method: `{ thread }` → `WorktreeStatus`, or null for a thread with no worktree of its own. */
export const STATUS = 'worktrees.status'

/**
 * An action: `{ thread, commit }`, a commit of the thread's branch merged elsewhere (a pull request squashed on GitHub),
 * kept with it as `merged`: archiving deletes the branch when its tip is that commit or comes before it. Only from an
 * extension (`superego.dispatch`): refused with `forbidden` from anyone else.
 */
export const MERGED = 'worktrees.merged'

/**
 * Required: archiving removes a folder and unarchiving puts it back, so it's never switched off between the two. Its
 * threads are asked for by name, `options: { worktrees: true }` (from HEAD) or `{ worktrees: { base: '<ref>' } }` (from
 * that ref, 1.3), as they start or in their profile's `options`.
 */
export const about = { name: 'worktrees', version: '1.5.0', api: '^5.82', title: 'Worktrees', description: 'Give a thread a git worktree of its own.', required: true } satisfies ExtensionAbout
