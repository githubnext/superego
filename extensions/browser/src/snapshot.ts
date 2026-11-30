// The page as the agent reads it: Chromium's accessibility tree (DevTools' `Accessibility.getFullAXTree`), pruned to
// what a person would name, as YAML-ish lines. Ignored nodes and nameless wrappers (`generic`, `none`) go, their
// children taking their place; text folds into the element it names (a button's label) or stands as `text`. States
// worth knowing stay (`checked`, `expanded`, `disabled`, `level`, a field's value; a password's as bullets, as Chromium
// gives it). What can be acted on or is named gets a ref, `e<backendDOMNodeId>`: stable for the document (the same node
// keeps its ref across snapshots, so diffs read), and gone with it on navigation.
//
// A snapshot is capped (SNAPSHOT_CAP characters): past it, the tree is cut at a depth, each cut subtree saying how
// much is under it and how to read it (`browser_snapshot { scope }`). After an action the agent gets what changed, not
// the page again (`diffLines`): lines added and removed, compared without their refs so a new document's unchanged
// parts don't show.

/** An accessibility node as DevTools gives it (the parts read here). */
export type AXNode = {
  nodeId: string
  ignored?: boolean
  role?: { value?: unknown }
  name?: { value?: unknown }
  value?: { value?: unknown }
  properties?: { name: string; value?: { value?: unknown } }[]
  childIds?: string[]
  parentId?: string
  backendDOMNodeId?: number
}

/** A line of the page: how deep it is, what it says, and its ref if it has one. */
export type Line = { depth: number; text: string; ref?: string; children: Line[] }

/** How many characters a snapshot gives at most (about 3k tokens). */
export const SNAPSHOT_CAP = 12_000
/** How many characters of changes an action's outcome gives at most. */
export const DIFF_CAP = 1_500

/** What the user acts on: these get a ref even without a name. */
const ACTIONABLE = new Set([
  'button', 'link', 'textbox', 'searchbox', 'checkbox', 'radio', 'combobox', 'listbox', 'option', 'menuitem', 'menuitemcheckbox',
  'menuitemradio', 'tab', 'switch', 'slider', 'spinbutton', 'treeitem', 'textField', 'TextField', 'PopUpButton', 'ComboBoxGrouping',
  'ComboBoxMenuButton', 'MenuListPopup', 'scrollbar', 'gridcell', 'columnheader', 'rowheader', 'cell', 'row', 'disclosureTriangle',
])
/** Wrappers that say nothing themselves: gone, their children in their place, unless they're named. */
const WRAPPERS = new Set(['generic', 'none', 'presentation', 'GenericContainer', 'Section', 'group', 'LayoutTable', 'LayoutTableRow', 'LayoutTableCell', 'Ruby', 'Pre', 'LineBreak', 'Abbr', 'LabelText'])
/** Never shown, nor their children: a text node's boxes, the document's own scroll. */
const DROPPED = new Set(['InlineTextBox'])
/** Fields whose text is their value, said as `value=`: their text children say it again. */
const FIELDS = new Set(['textbox', 'searchbox', 'combobox', 'spinbutton', 'TextField', 'textField'])
/** Text, folded into what it names. */
const TEXT = new Set(['StaticText', 'text'])
/** The states shown, in this order. */
const STATES = ['level', 'checked', 'pressed', 'selected', 'expanded', 'disabled', 'required', 'readonly', 'invalid'] as const

const str = (v: unknown) => typeof v === 'string' ? v : typeof v === 'number' || typeof v === 'boolean' ? String(v) : ''
const clean = (text: string) => text.replace(/\s+/g, ' ').trim()
const quote = (text: string, max = 200) => JSON.stringify(text.length > max ? `${text.slice(0, max - 1)}…` : text)

/** A ref by a node's DOM id: `e12`. */
export const refOf = (backend: number) => `e${backend}`
/** A ref's node: its backend DOM id, or nothing for what isn't one. */
export const backendOf = (ref: string) => /^e(\d+)$/.exec(ref.trim()) ? Number(ref.trim().slice(1)) : undefined

/** The tree, pruned, as lines; `url` turns links' addresses into paths when they're on the page's own origin. */
export function treeOf(nodes: readonly AXNode[], options: { url?: string; root?: number } = {}): Line[] {
  const byId = new Map(nodes.map((n) => [n.nodeId, n]))
  const origin = options.url ? URL.parse(options.url)?.origin : undefined
  const start = options.root !== undefined ? nodes.find((n) => n.backendDOMNodeId === options.root) : nodes.find((n) => !n.parentId) ?? nodes[0]
  if (!start) return []

  const walk = (node: AXNode, depth: number, parentName: string): Line[] => {
    const role = str(node.role?.value)
    if (DROPPED.has(role)) return []
    const kids = (node.childIds ?? []).flatMap((id) => { const child = byId.get(id); return child ? [child] : [] })
    const name = clean(str(node.name?.value))
    if (node.ignored) return kids.flatMap((k) => walk(k, depth, parentName))
    if (TEXT.has(role)) return name && name !== parentName ? [{ depth, text: `text ${quote(name)}`, children: [] }] : []
    if (role === 'RootWebArea' || role === 'WebArea') return kids.flatMap((k) => walk(k, depth, parentName))
    const props = new Map((node.properties ?? []).map((p) => [p.name, p.value?.value]))
    const actionable = ACTIONABLE.has(role) || props.get('focusable') === true && role !== 'RootWebArea'
    if (WRAPPERS.has(role) && !name && !actionable) return kids.flatMap((k) => walk(k, depth, parentName))
    let children = kids.flatMap((k) => walk(k, depth + 1, name))
    if (FIELDS.has(role)) children = children.filter((c) => !c.text.startsWith('text '))
    // A nameless element whose only content is text (a paragraph): named by it.
    let label = name
    if (!label && children.length && children.every((c) => c.text.startsWith('text ') && !c.children.length)) {
      label = clean(children.map((c) => JSON.parse(c.text.slice(5)) as string).join(' '))
      children = []
    }
    const parts = [label ? `${role} ${quote(label)}` : role]
    const states = STATES.flatMap((state) => {
      const value = props.get(state)
      if (value === undefined || value === false || value === 'false') return []
      return [value === true || value === 'true' ? state : `${state}=${str(value)}`]
    })
    if (states.length) parts.push(`[${states.join(', ')}]`)
    const backend = node.backendDOMNodeId
    const ref = backend !== undefined && (actionable || name) ? refOf(backend) : undefined
    if (ref) parts.push(`[ref=${ref}]`)
    const value = clean(str(node.value?.value))
    if (value && value !== label) parts.push(`value=${quote(value, 120)}`)
    const href = str(props.get('url'))
    if (role === 'link' && href) parts.push(`→ ${origin && href.startsWith(origin) ? href.slice(origin.length) || '/' : href}`)
    return [{ depth, text: parts.join(' '), ...(ref ? { ref } : {}), children }]
  }
  return walk(start, 0, '')
}

/** Every ref in the tree, of its document. */
export function refsOf(lines: readonly Line[], into = new Set<string>()): Set<string> {
  for (const line of lines) {
    if (line.ref) into.add(line.ref)
    refsOf(line.children, into)
  }
  return into
}

/** How many lines are under these, them included. */
export const countOf = (lines: readonly Line[]): number => lines.reduce((n, l) => n + 1 + countOf(l.children), 0)

/** The lines as text, `- ` each, indented by depth; cut below `depth` (each cut subtree saying how to read it). */
function render(lines: readonly Line[], out: string[], depth: number, base: number) {
  for (const line of lines) {
    const indent = '  '.repeat(line.depth - base)
    out.push(`${indent}- ${line.text}`)
    if (!line.children.length) continue
    if (line.depth - base >= depth) {
      const more = countOf(line.children)
      out.push(`${indent}  - … ${more} more${line.ref ? ` (browser_snapshot { scope: "${line.ref}" })` : ''}`)
    } else render(line.children, out, depth, base)
  }
}

/** The tree as text within `cap` characters: whole if it fits, else cut at the deepest depth that does. */
export function renderTree(lines: readonly Line[], cap = SNAPSHOT_CAP): string {
  const base = lines[0]?.depth ?? 0
  const deepest = (ls: readonly Line[]): number => ls.reduce((d, l) => Math.max(d, l.depth - base, deepest(l.children)), 0)
  for (let depth = deepest(lines); depth >= 0; depth--) {
    const out: string[] = []
    render(lines, out, depth, base)
    const text = out.join('\n')
    if (text.length <= cap || depth === 0) return cut(text, cap)
  }
  return ''
}

/** Text within `cap` characters, whole lines, saying how many more there were. */
function cut(text: string, cap: number): string {
  if (text.length <= cap) return text
  const lines = text.split('\n')
  const kept: string[] = []
  let length = 0
  for (const line of lines) {
    if (length + line.length + 1 > cap - 80) break
    kept.push(line)
    length += line.length + 1
  }
  return `${kept.join('\n')}\n- … ${lines.length - kept.length} more lines: read a part with browser_snapshot { scope: "<ref>" }`
}

/** Every line, flat, as it reads without its ref (what's compared between two trees). */
function flat(lines: readonly Line[], out: { key: string; text: string }[] = []) {
  for (const line of lines) {
    out.push({ key: line.text.replace(/ \[ref=e\d+\]/, ''), text: line.text })
    flat(line.children, out)
  }
  return out
}

/**
 * What changed between two trees, as `+ ` and `- ` lines (compared without refs, so a node that only got a new ref
 * isn't a change), in each tree's order, within `cap` characters. Empty when nothing did.
 */
export function diffLines(before: readonly Line[], after: readonly Line[], cap = DIFF_CAP): string {
  const was = flat(before), now = flat(after)
  const count = (list: { key: string }[]) => list.reduce((m, l) => m.set(l.key, (m.get(l.key) ?? 0) + 1), new Map<string, number>())
  const wasCount = count(was), nowCount = count(now)
  const added: string[] = [], removed: string[] = []
  const seen = new Map<string, number>()
  for (const line of now) {
    const n = (seen.get(line.key) ?? 0) + 1
    seen.set(line.key, n)
    if (n > (wasCount.get(line.key) ?? 0)) added.push(`+ ${line.text}`)
  }
  seen.clear()
  for (const line of was) {
    const n = (seen.get(line.key) ?? 0) + 1
    seen.set(line.key, n)
    if (n > (nowCount.get(line.key) ?? 0)) removed.push(`- ${line.text}`)
  }
  const all = [...added, ...removed]
  const kept: string[] = []
  let length = 0
  for (const line of all) {
    if (length + line.length + 1 > cap) break
    kept.push(line)
    length += line.length + 1
  }
  return kept.length < all.length ? `${kept.join('\n')}\n… and ${all.length - kept.length} more changes (browser_snapshot to read the page)` : kept.join('\n')
}

/** Whether a field takes what the agent must never type: a password, a one-time code, a card's number. */
export function secretField(attributes: Record<string, string>): boolean {
  const type = attributes.type?.toLowerCase()
  const autocomplete = attributes.autocomplete?.toLowerCase() ?? ''
  return type === 'password' || /\b(one-time-code|current-password|new-password)\b/.test(autocomplete) || /\bcc-/.test(autocomplete)
}

/** DevTools' flat attribute list (`[name, value, name, value…]`) as a record. */
export function attributesOf(flatList: readonly string[] | undefined): Record<string, string> {
  const out: Record<string, string> = {}
  for (let i = 0; i + 1 < (flatList?.length ?? 0); i += 2) out[flatList![i]!.toLowerCase()] = flatList![i + 1]!
  return out
}
