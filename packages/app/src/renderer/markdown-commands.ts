// Markdown inline formatting commands for CodeMirror: Cmd/Ctrl+B toggles bold (**…**) and Cmd/Ctrl+I toggles italic
// (*…*). Uses the Markdown syntax tree (with a direct marker check for empty pairs like `**|**`) so bold+italic
// (`***…***`) and underscore variants (`__…__`, `_…_`) unwrap cleanly without corrupting surrounding marks.
import { ensureSyntaxTree, syntaxTree } from '@codemirror/language'
import { EditorSelection, type ChangeSpec, type EditorState, type SelectionRange } from '@codemirror/state'
import type { Command, KeyBinding } from '@codemirror/view'
import type { SyntaxNode } from '@lezer/common'

type FormatKind = 'bold' | 'italic'

const FORMAT = {
  bold: { marker: '**', node: 'StrongEmphasis', markLength: 2 },
  italic: { marker: '*', node: 'Emphasis', markLength: 1 },
} as const

type Bounds = { openFrom: number; openTo: number; closeFrom: number; closeTo: number }

/** Opening and closing `EmphasisMark` ranges of an `Emphasis` or `StrongEmphasis` node, when both are present. */
function markBounds(node: SyntaxNode): Bounds | undefined {
  let open: SyntaxNode | undefined
  let close: SyntaxNode | undefined
  for (let child = node.firstChild; child; child = child.nextSibling) {
    if (child.name !== 'EmphasisMark') continue
    if (!open) open = child
    close = child
  }
  if (!open || !close || open.from === close.from) return undefined
  return { openFrom: open.from, openTo: open.to, closeFrom: close.from, closeTo: close.to }
}

const ONLY_MARKS = /^[*_]*$/

/**
 * Find a matching emphasis node (`StrongEmphasis` or `Emphasis`) for `range`:
 * - For a collapsed cursor, an ancestor whose inner content contains `pos` (`openTo <= pos <= closeFrom`), so pressing
 *   the shortcut right outside `**word**|` inserts a new pair instead of unwrapping `word`.
 * - For a selection, an ancestor enclosing `range`, or an inner node whose surrounding characters in `range` are only
 *   emphasis marks (e.g. selecting all of `***hello***` and toggling bold or italic).
 */
function matchingNode(state: EditorState, range: SelectionRange, nodeName: string): Bounds | undefined {
  const tree = ensureSyntaxTree(state, Math.max(range.to, state.doc.length), 50) ?? syntaxTree(state)
  const probes: [number, -1 | 1][] = range.empty
    ? [[range.from, -1], [range.from, 1]]
    : [[range.from, 1], [Math.floor((range.from + range.to) / 2), 1]]
  for (const [pos, side] of probes) {
    for (let node: SyntaxNode | null = tree.resolveInner(pos, side); node; node = node.parent) {
      if (node.name !== nodeName) continue
      const bounds = markBounds(node)
      if (!bounds) continue
      if (range.empty) {
        if (range.from >= bounds.openTo && range.from <= bounds.closeFrom) return bounds
      } else if (node.from <= range.from && node.to >= range.to) {
        return bounds
      } else if (
        range.from <= node.from && node.to <= range.to
        && ONLY_MARKS.test(state.doc.sliceString(range.from, node.from))
        && ONLY_MARKS.test(state.doc.sliceString(node.to, range.to))
      ) {
        return bounds
      }
    }
  }
  return undefined
}

/** Count consecutive occurrences of `ch` going left or right from `pos`. */
function countChar(state: EditorState, pos: number, ch: string, dir: -1 | 1): number {
  const line = state.doc.lineAt(pos)
  const text = line.text
  let i = pos - line.from + (dir === -1 ? -1 : 0)
  let count = 0
  while (i >= 0 && i < text.length && text[i] === ch) {
    count++
    i += dir
  }
  return count
}

/**
 * An empty marker pair directly around a collapsed cursor (`**|**`, `*|*`, `***|***`, `__|__`, `_|_`).
 * CommonMark doesn't parse empty pairs as emphasis nodes, so the syntax tree won't see them.
 * For italic, an even count of `*`/`_` on both sides (`**|**`) is bold, not italic, so we don't unwrap it.
 */
function emptyPairAround(state: EditorState, pos: number, kind: FormatKind): Bounds | undefined {
  const len = FORMAT[kind].markLength
  for (const ch of ['*', '_'] as const) {
    const before = countChar(state, pos, ch, -1)
    const after = countChar(state, pos, ch, 1)
    if (before < len || after < len) continue
    if (kind === 'italic' && (before % 2 === 0 || after % 2 === 0)) continue
    return { openFrom: pos - len, openTo: pos, closeFrom: pos, closeTo: pos + len }
  }
  return undefined
}

/** Map a position through removing `[openFrom, openTo]` and `[closeFrom, closeTo]`. */
function mapAfterUnwrap(pos: number, bounds: Bounds): number {
  const openLen = bounds.openTo - bounds.openFrom
  const closeLen = bounds.closeTo - bounds.closeFrom
  if (pos <= bounds.openFrom) return pos
  if (pos <= bounds.openTo) return bounds.openFrom
  if (pos <= bounds.closeFrom) return pos - openLen
  if (pos <= bounds.closeTo) return bounds.closeFrom - openLen
  return pos - openLen - closeLen
}

/** Toggle bold (`**…**`) or italic (`*…*`) on every selection range in the editor. */
function toggleFormat(kind: FormatKind): Command {
  const { marker, node: nodeName } = FORMAT[kind]
  return (view) => {
    if (view.state.readOnly) return false
    const { state } = view
    const tr = state.changeByRange((range) => {
      const existing = matchingNode(state, range, nodeName)
        ?? (range.empty ? emptyPairAround(state, range.from, kind) : undefined)

      if (existing) {
        const changes: ChangeSpec[] = [
          { from: existing.openFrom, to: existing.openTo, insert: '' },
          { from: existing.closeFrom, to: existing.closeTo, insert: '' },
        ]
        return {
          changes,
          range: EditorSelection.range(mapAfterUnwrap(range.anchor, existing), mapAfterUnwrap(range.head, existing)),
        }
      }

      if (range.empty) {
        const pos = range.from
        return {
          changes: { from: pos, to: pos, insert: marker + marker },
          range: EditorSelection.cursor(pos + marker.length),
        }
      }

      const len = marker.length
      return {
        changes: [
          { from: range.from, insert: marker },
          { from: range.to, insert: marker },
        ],
        range: EditorSelection.range(range.anchor + len, range.head + len),
      }
    })
    view.dispatch(tr)
    return true
  }
}

export const toggleBold: Command = toggleFormat('bold')
export const toggleItalic: Command = toggleFormat('italic')

/** Markdown inline formatting shortcuts: Mod-b (bold) and Mod-i (italic). */
export const markdownFormattingKeymap: readonly KeyBinding[] = [
  { key: 'Mod-b', run: toggleBold },
  { key: 'Mod-i', run: toggleItalic },
]
