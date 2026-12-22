// Lines selected in a diff (by their numbers, as @pierre/diffs gives them: a line on the old side or the new), as the
// selection a message goes with: the rows of the patch between them, with their `+`, `-` or space, and their place.

/** A range of a diff's lines, as the list selects them: from `start` on `side` to `end` on `endSide` (default `side`). */
export type DiffRange = { start: number; end: number; side?: 'deletions' | 'additions'; endSide?: 'deletions' | 'additions' }

type Row = { text: string; old?: number; new?: number }

/** A patch's rows from its first hunk on: each line with its number on the old side, the new, or both. */
function rowsOf(patch: string): Row[] {
  const rows: Row[] = []
  let old = 0, now = 0, inHunk = false
  for (const text of patch.split('\n')) {
    const head = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(text)
    if (head) { old = Number(head[1]); now = Number(head[2]); inHunk = true; rows.push({ text }); continue }
    if (!inHunk || text.startsWith('\\')) continue
    if (text.startsWith('-')) rows.push({ text, old: old++ })
    else if (text.startsWith('+')) rows.push({ text, new: now++ })
    else if (text.startsWith(' ')) rows.push({ text, old: old++, new: now++ })
  }
  return rows
}

/** Where `line` on `side` is among the rows (a line both sides share is on either). */
const rowAt = (rows: readonly Row[], line: number, side: DiffRange['side']) =>
  rows.findIndex((row) => side === 'deletions' ? row.old === line : row.new === line)

/**
 * The rows `range` covers in `patch`, and where they are: on the old side when it's all removed lines, else by their
 * numbers on the new. None when the patch hasn't the lines (it changed since they were selected).
 */
export function diffSelection(patch: string, range: DiffRange): { text: string; lines: [number, number]; side: 'old' | 'new' } | undefined {
  const rows = rowsOf(patch)
  const a = rowAt(rows, range.start, range.side)
  const b = rowAt(rows, range.end, range.endSide ?? range.side)
  if (a < 0 || b < 0) return undefined
  const chosen = rows.slice(Math.min(a, b), Math.max(a, b) + 1)
  const news = chosen.flatMap((row) => row.new === undefined ? [] : [row.new])
  const olds = chosen.flatMap((row) => row.old === undefined ? [] : [row.old])
  const [side, numbers] = news.length ? ['new' as const, news] : ['old' as const, olds]
  return { text: chosen.map((row) => row.text).join('\n'), lines: [Math.min(...numbers), Math.max(...numbers)], side }
}
