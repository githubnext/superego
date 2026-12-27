// A unified diff (git's) as both halves read it: its files, and each file's hunks with an id both agree on
// (`f<file>h<hunk>`, by position). The daemon asks a model to group a diff's hunks by intent and answers with their
// ids; the window draws each group from the same diff, read the same way. Grouping only ever rearranges these hunks:
// no line of them is written by the model.

/** One file's part of a diff: its path, how many lines it adds and removes, and its lines from the first hunk on. */
export type DiffFile = { path: string; added: number; removed: number; lines: string[] }

/**
 * One hunk of a file: its id (`f<file>h<hunk>`), the file's path and index, its lines (its `@@` header first), and how
 * many it adds and removes. A file without `@@` (binary, a rename or mode change only) is one hunk of whatever lines it has.
 */
export type DiffHunk = { id: string; file: number; path: string; lines: string[]; added: number; removed: number }

/** A group of a diff's hunks by what they're for: a short title, why in plain words, and its hunks' ids, in diff order. */
export type Intent = { title: string; why: string; hunks: string[] }

/** The title of the group that takes every hunk a grouping left out. */
export const OTHER_CHANGES = 'Other changes'

/** The files of a unified diff (`git diff`), in order. */
export function parseDiff(diff: string): DiffFile[] {
  const files: DiffFile[] = []
  let file: DiffFile | undefined
  for (const line of diff.split('\n')) {
    if (line.startsWith('diff --git ')) {
      // Its path now (after a rename, the new one), as the kit's list names it.
      file = { path: /^diff --git a\/.* b\/(.*)$/.exec(line)?.[1] ?? line.slice(11), added: 0, removed: 0, lines: [] }
      files.push(file)
    } else if (!file || /^(index |--- |\+\+\+ |new file|deleted file|similarity|rename |old mode|new mode)/.test(line)) continue
    else {
      file.lines.push(line)
      if (line.startsWith('+')) file.added++
      else if (line.startsWith('-')) file.removed++
    }
  }
  return files
}

/** A hunk's id: the `index`th hunk of the `file`th file. */
export const hunkId = (file: number, hunk: number) => `f${file}h${hunk}`

/** The hunks of `file`, the `index`th of its diff: each `@@` starts one; lines before the first go with it. */
export function hunksOf(file: DiffFile, index: number): DiffHunk[] {
  const starts = file.lines.flatMap((line, i) => line.startsWith('@@') ? [i] : [])
  const bounds = starts.length ? starts.map((start, i) => [i === 0 ? 0 : start, starts[i + 1] ?? file.lines.length] as const) : [[0, file.lines.length] as const]
  return bounds.map(([from, to], i) => {
    const lines = file.lines.slice(from, to)
    return {
      id: hunkId(index, i), file: index, path: file.path, lines,
      added: lines.filter((l) => l.startsWith('+')).length, removed: lines.filter((l) => l.startsWith('-')).length,
    }
  })
}

/** Every hunk of a diff's files, in order. */
export const hunksOfDiff = (files: readonly DiffFile[]): DiffHunk[] => files.flatMap((file, i) => hunksOf(file, i))

/** Why grouping by intent cannot run yet, shown before the user asks. */
export type IntentsUnavailable = { message: string; hint?: string }

/** How the model that will group a diff was chosen. */
export type IntentsModelBy = 'quick' | 'light' | 'thread'

/**
 * What a diff's grouping by intent answers (git's `git.intents`, github's `github.intents`): the diff it grouped, and its
 * hunks' groups (`model`: which wrote them; `cached`: kept from before). `ungrouped`: nothing kept for this diff, and
 * the model is asked only when the user says so (`group: true`), its tokens theirs to spend. When resolved by the
 * daemon, `ungrouped` also says which model will run (`model`, `by`), or why none can (`unavailable`).
 */
export type IntentsAnswer =
  | { state: 'grouped'; diff: string; intents: Intent[]; model: string; cached: boolean }
  | { state: 'ungrouped'; diff: string; model?: string; by?: IntentsModelBy; unavailable?: IntentsUnavailable }
