// What both halves of git agree on: what it is (its pane described to the agent, so pane_open can show the user the
// changes), the reads the Changes pane makes, and its kind.
import { int, lit, obj, opt, str, union, type Static } from '@earendil-works/pi-schema'
import type { ExtensionAbout } from '@superegotools/protocol'

/**
 * What the changes are measured from: `uncommitted`, the working tree against HEAD; `staged`, the index against HEAD;
 * `branch`, the working tree against where the branch left the default branch; `upstream`, the working tree against
 * where it left the branch it tracks.
 */
export const BASES = ['uncommitted', 'staged', 'branch', 'upstream'] as const
export type Base = (typeof BASES)[number]
/** A base a folder offers, with the branch it's measured from (for `branch` and `upstream`). */
export type BaseChoice = { base: Base; branch?: string }

/**
 * What changed in a thread's folder (not in the rest of its repository; every path is from that folder), from `base` (or
 * the folder's own default: `branch` off the default branch, `uncommitted` on it): the files changed (no patches: those are fetched apart, `PATCHES`, as they're looked at) and the
 * lines they add and remove in all, the commit it's against (`ref`), the bases the folder offers, and the files git
 * doesn't track yet (but for `staged`): by path alone, none of them read, so neither counted nor in the lines in all;
 * `generated`, those of them .gitattributes marks `linguist-generated`.
 */
export const DIFF = 'git.diff'
export type Changes =
  | { repo: false }
  | { repo: true; base: Base; ref: string; files: ChangedFile[]; additions: number; deletions: number; untracked: string[]; generated?: string[]; bases: BaseChoice[] }

/**
 * A file changed, as listed: how (git's status letter, in words), the lines it adds and removes (none counted for a
 * binary file), its path before a rename, and whether .gitattributes marks it `linguist-generated`. `onDisk`: removed, yet
 * a file git doesn't track is there (kept, or made again since): never read here, only opened.
 */
export type ChangedFile = {
  path: string; previous?: string; additions: number; deletions: number; binary?: boolean; generated?: boolean; onDisk?: boolean
  change: 'added' | 'removed' | 'modified' | 'renamed' | 'copied' | 'changed'
}

/**
 * Reads: the patches of a few files of the changes from `base`, against `ref` (as `DIFF` answered): each file's hunks
 * (from its first `@@`, git's head left out), none for a binary file or one with no changes to its text, `tooLarge`
 * past `MAX_PATCH` characters. An `untracked` one's is all it holds, added, with how many lines (`additions`): read only
 * if it's a regular file git still lists as untracked, else a `note` says why there's none.
 */
export const PATCHES = 'git.patches'
export type PatchesParams = { thread: string; base: Base; ref: string; files: AskedFile[] }
export type AskedFile = { path: string; previous?: string; untracked?: boolean }
export type FilePatch = { patch?: string; previous?: string; tooLarge?: boolean; note?: string; additions?: number }
export type Patches = { patches: FilePatch[] }
/** Over this many characters, a file's patch isn't sent to the window (nor an untracked file over as many bytes read). */
export const MAX_PATCH = 4_000_000
/** The bases a thread's folder offers, `{ thread }`: `BaseChoice[]` (none, when it isn't a git repository). */
export const BASES_OF = 'git.bases'
/** Changes as a mention, `@changes:<base>` (`@changes:staged`): the agent's told which, and how to read them. */
export const MENTION = 'changes'
/**
 * The changes from `base` (as `DIFF` picks it), their whole diff grouped by intent (`intentGrouper`)
 * (`IntentsAnswer`): kept groupings answer at once; the model is asked only when the user says to (`group: true`), else
 * it's `ungrouped`. Files git doesn't track yet aren't in it, so no model is sent them. Past `MAX_INTENTS_DIFF`
 * characters, the diff isn't grouped.
 */
export const INTENTS = 'git.intents'
export type IntentsParams = { thread: string; base?: Base; group?: boolean }
/** Over this many characters, the changes' whole diff is too much to group by intent (or to send the window). */
export const MAX_INTENTS_DIFF = 8_000_000
/** How a Changes pane shows the changes: file by file, or by intent (when the `diff.intents` setting offers it). */
export type ChangesView = 'files' | 'intents'
/** A Changes pane's params: the base it shows, once one is picked; how it shows them, once the user picks. */
export type ChangesParams = { base?: Base; view?: ChangesView }
/** The kind of pane that shows them (Changes). */
export const CHANGES = 'diff'

/** A base, as the pane's picker names it: "Since main". */
export const baseLabel = ({ base, branch }: BaseChoice) =>
  base === 'uncommitted' ? 'Uncommitted' : base === 'staged' ? 'Staged' : `Since ${branch}`
/** A base's changes, as a mention's title: "Staged changes", "Changes since main". */
export const changesLabel = ({ base, branch }: BaseChoice) =>
  base === 'uncommitted' ? 'Uncommitted changes' : base === 'staged' ? 'Staged changes' : `Changes since ${branch}`

/**
 * What a Changes pane's `reveal` takes: a file of the changes, and in it a hunk (1 the first, as `pane_read` numbers
 * them) or lines (on the new side, unless `side: 'old'`: lines removed).
 */
export const REVEAL = obj({
  path: str({ minLength: 1 }), hunk: opt(int({ minimum: 1 })), line: opt(int({ minimum: 1 })), to: opt(int({ minimum: 1 })), side: opt(union([lit('old'), lit('new')])),
})
export type RevealArgs = Static<typeof REVEAL>

export const about = {
  name: 'git', version: '2.6.1', api: '^5.101', title: 'Git', group: 'beside', core: true, description: 'Changes (⌘⇧D): what changed in a thread\'s folder, in a pane.',
  panes: {
    [CHANGES]: {
      about: `the changes in the working folder; optional { base: ${BASES.map((b) => `"${b}"`).join(' | ')} }`, shares: ['base'], key: ['base'],
      read: "the files changed, the hunks of those loaded (numbered), what's on screen, and its rev",
      acts: { reveal: { about: "{ path, hunk? | line?, to?, side? }: show a file's hunk, or its lines (new side; side: \"old\" for removed ones), marked", params: REVEAL } },
      resume: { about: 'the file and line at the top, or its hunk when the lines moved' },
    },
  },
} satisfies ExtensionAbout
