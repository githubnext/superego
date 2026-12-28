// A place in a diff to show (an agent's reveal, the user's next or previous change), as the list draws it: a file's hunk
// (1 the first) or lines on one side, as the range of lines @pierre/diffs selects and scrolls to. And what a pane of
// diffs tells when it's read: its files, the hunks of those loaded, numbered as a reveal takes them.
import { revOf } from '@superegotools/protocol'
import type { DiffEntry, FileState } from './files.ts'
import { diffSelection, type DiffRange } from './selection.ts'

/** A hunk of a patch: its head (`@@ -10,6 +10,8 @@ …`), and where it is on each side (first line, how many). */
export type Hunk = { head: string; old: [number, number]; new: [number, number] }

/** A patch's hunks, in order. */
export function hunksOf(patch: string): Hunk[] {
  return patch.split('\n').flatMap((line) => {
    const at = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line)
    return at ? [{ head: line, old: [Number(at[1]), Number(at[2] ?? 1)], new: [Number(at[3]), Number(at[4] ?? 1)] } satisfies Hunk] : []
  })
}

/** The lines a hunk covers: on the new side, or (all removed) the old. */
export function hunkRange(hunk: Hunk): DiffRange {
  const [start, count] = hunk.new[1] > 0 ? hunk.new : hunk.old
  const side = hunk.new[1] > 0 ? 'additions' : 'deletions'
  return { start, end: start + Math.max(1, count) - 1, side }
}

/** What a reveal in a diff asks: a file, and in it a hunk, or lines (`side` old: removed ones). */
export type DiffPlace = { path: string; hunk?: number; line?: number; to?: number; side?: 'old' | 'new' }

/**
 * The range to show for `place` in a file's `patch`, said as words too, or why there's none: a hunk past its last,
 * lines its hunks don't have (a diff shows the lines changed and a few around them).
 */
export function placeIn(patch: string, place: DiffPlace): { range: DiffRange; said: string } | { problem: string } {
  const hunks = hunksOf(patch)
  if (place.line === undefined) {
    const n = place.hunk ?? 1
    const hunk = hunks[n - 1]
    if (!hunk) return { problem: `${place.path} has ${hunks.length} hunk${hunks.length === 1 ? '' : 's'} in this diff: there's no hunk ${n}.` }
    return { range: hunkRange(hunk), said: `hunk ${n} (${hunk.head.replace(/^(@@[^@]*@@).*/, '$1')})` }
  }
  const side = place.side === 'old' ? 'deletions' : 'additions'
  const range: DiffRange = { start: place.line, end: Math.max(place.line, place.to ?? place.line), side }
  if (!diffSelection(patch, range)) {
    return { problem: `${place.side === 'old' ? 'Old' : 'New'} line${range.start === range.end ? ` ${range.start} isn't` : `s ${range.start}–${range.end} aren't`} in ${place.path}'s hunks here (a diff shows the lines changed and a few around them). Its hunks: ${hunks.map((h, i) => `${i + 1} ${h.head.replace(/^(@@[^@]*@@).*/, '$1')}`).join(', ') || 'none'}.` }
  }
  return { range, said: `${place.side === 'old' ? 'old ' : ''}line${range.start === range.end ? ` ${range.start}` : `s ${range.start}–${range.end}`}` }
}

/**
 * The version of a list of changed files: what they are, how much each changed, and the text of each patch loaded (its
 * hunks: an edit that keeps the counts but moves them is another version). More of it loaded is another version too.
 */
export const diffRev = (files: readonly DiffEntry[], patchOf: (index: number) => string | undefined) =>
  revOf(files.map((f, i) => { const patch = patchOf(i); return `${f.path}\t${f.change}\t${f.additions}\t${f.deletions}${patch ? `\t${revOf(patch)}` : ''}` }).join('\n'))

/** At most this much of a read, the rest counted. */
const READ_FILES = 60
const READ_CHARS = 12_000

/** What a pane of diffs tells when it's read: its files, the hunks of those loaded, what's on screen. */
export function diffRead({ pane, files, stateOf, folded, onScreen }: {
  pane: string; files: readonly DiffEntry[]; stateOf(index: number): FileState; folded(index: number): string | undefined; onScreen: readonly string[]
}): string {
  const lines = [
    `Pane ${pane} (diff): ${files.length} file${files.length === 1 ? '' : 's'} changed.${onScreen.length ? ` On screen: ${onScreen.slice(0, 6).join(', ')}${onScreen.length > 6 ? ` and ${onScreen.length - 6} more` : ''}.` : ''}`,
    'Files (path, lines added and removed; the hunks of those loaded, numbered for reveal { path, hunk }):',
  ]
  let size = lines.join('\n').length
  let told = 0
  for (const [i, file] of files.slice(0, READ_FILES).entries()) {
    const { patch, note, additions } = stateOf(i).patch ?? {}
    const added = file.uncounted ? additions : file.additions
    const why = folded(i)
    const head = `- ${file.path}${added === undefined ? '' : ` +${added} −${file.deletions}`} (${file.change}${why ? `, folded: ${why}` : ''})${patch ? '' : note ? `: ${note}` : ": hunks not loaded (reveal { path } loads them)"}`
    const hunks = patch ? hunksOf(patch).map((h, n) => `    ${n + 1}: ${h.head.length > 120 ? `${h.head.slice(0, 119)}…` : h.head}`) : []
    const add = [head, ...hunks].join('\n')
    if (size + add.length > READ_CHARS) break
    lines.push(add)
    size += add.length + 1
    told++
  }
  if (told < files.length) lines.push(`+${files.length - told} more files`)
  return lines.join('\n')
}

/**
 * The next change from `at` (the file and hunk last shown, else the file at the top), `by` 1 or −1: the hunk after it in
 * its file, else the next file's first (or the one before's last, −1). `hunks`: a file's count, when its patch is here.
 */
export function stepFrom(files: readonly DiffEntry[], hunks: (index: number) => number | undefined, at: { path: string; hunk?: number } | undefined, by: 1 | -1): { path: string; hunk: number | 'last' } | undefined {
  const index = at ? files.findIndex((f) => f.path === at.path) : -1
  if (index < 0) return files[0] && { path: files[0].path, hunk: 1 }
  const count = hunks(index)
  const hunk = at!.hunk ?? (by > 0 ? 0 : 1)
  if (count !== undefined) {
    if (by > 0 && hunk < count) return { path: at!.path, hunk: hunk + 1 }
    if (by < 0 && hunk > 1) return { path: at!.path, hunk: hunk - 1 }
  }
  const next = files[index + by]
  return next && { path: next.path, hunk: by > 0 ? 1 : 'last' }
}
