// The page as the agent reads it: Chromium's accessibility tree (DevTools' `Accessibility.getFullAXTree`), pruned to
// what a person would name, as YAML-ish lines. Ignored nodes and nameless wrappers (`generic`, `none`) go, their
// children taking their place; text folds into the element it names (a button's label) or stands as `text`. States
// worth knowing stay (`checked`, `expanded`, `disabled`, `level`, a field's value; a secret field's as `•••`: a
// password's, as Chromium gives it, and a one-time code's or a card's, as the Driver says which they are). What can be acted on or is named gets a ref, `e<backendDOMNodeId>`: stable for the document (the same node
// keeps its ref across snapshots, so diffs read), and gone with it on navigation. The page's frames are read too, under
// their `<iframe>` as `frame "<host>"`: one of the page's process with refs as the page's; one run apart from it
// (another site's, in a process of its own, numbering its nodes anew) with refs saying which, `f<n>e<id>`. One the
// agent may not read says why.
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

/** A frame as DevTools' `Page.getFrameTree` gives it (the parts read here). */
export type FrameTree = { frame: { id: string; url: string; parentId?: string }; childFrames?: FrameTree[] }

/**
 * A frame of the page as a read has it, by its `<iframe>`'s DOM id: its tree, or why it wasn't read (`site`: one the
 * user hasn't let the agent use, to ask about). A frame run apart says its refs' prefix (`f1`) and the frames whose
 * `<iframe>`s are in its process (`owners`); one of its parent's process shares its parent's.
 */
export type FrameRead = { url: string; nodes?: AXNode[]; why?: string; site?: string; prefix?: string; owners?: ReadonlyMap<number, FrameRead> }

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
export const FIELDS = new Set(['textbox', 'searchbox', 'combobox', 'spinbutton', 'TextField', 'textField'])
/** Text, folded into what it names. */
const TEXT = new Set(['StaticText', 'text'])
/** The states shown, in this order. */
const STATES = ['level', 'checked', 'pressed', 'selected', 'expanded', 'disabled', 'required', 'readonly', 'invalid'] as const

const str = (v: unknown) => typeof v === 'string' ? v : typeof v === 'number' || typeof v === 'boolean' ? String(v) : ''
const clean = (text: string) => text.replace(/\s+/g, ' ').trim()
const quote = (text: string, max = 200) => JSON.stringify(text.length > max ? `${text.slice(0, max - 1)}…` : text)

/** A ref by a node's DOM id: `e12`; in a frame run apart, with its prefix: `f1e12`. */
export const refOf = (backend: number, prefix = '') => `${prefix}e${backend}`
/** A ref's node: its backend DOM id, and the prefix of the frame run apart it's in (`f1`; none: the page's process). */
export function nodeOf(ref: string): { backend: number; prefix: string } | undefined {
  const found = /^(f\d+)?e(\d+)$/.exec(ref.trim())
  return found ? { backend: Number(found[2]), prefix: found[1] ?? '' } : undefined
}
/** A ref's backend DOM id (of whichever process), or nothing for what isn't one. */
export const backendOf = (ref: string) => nodeOf(ref)?.backend

/** A secret field's value, as a snapshot says it. */
export const MASKED = '•••'

/** How `treeOf` reads: see there. */
export type TreeOptions = {
  url?: string; root?: string; secrets?: ReadonlySet<string>; frames?: ReadonlyMap<number, FrameRead>; prefix?: string; depth?: number
  /** The frames looked into for `root` already. */
  searched?: Set<FrameRead>
}

/**
 * The tree, pruned, as lines; `url` turns links' addresses into paths when they're on the page's own origin; `root`
 * (a ref) reads only under it; the values of `secrets` (fields by their refs: a one-time code's, a card's) are said as
 * `•••`; `frames`, the frames whose `<iframe>`s are in these nodes' process, read under them; `prefix`, these nodes'
 * refs' (a frame run apart's).
 */
export function treeOf(nodes: readonly AXNode[], options: TreeOptions = {}): Line[] {
  const byId = new Map(nodes.map((n) => [n.nodeId, n]))
  const origin = options.url ? URL.parse(options.url)?.origin : undefined
  const prefix = options.prefix ?? ''
  const start = options.root !== undefined ? nodes.find((n) => n.backendDOMNodeId !== undefined && refOf(n.backendDOMNodeId, prefix) === options.root) : nodes.find((n) => !n.parentId) ?? nodes[0]
  if (!start) {
    // A part asked for that's in a frame: read from there.
    if (options.root === undefined) return []
    const searched = options.searched ?? new Set<FrameRead>()
    for (const frame of options.frames?.values() ?? []) {
      if (!frame.nodes || searched.has(frame)) continue
      searched.add(frame)
      const found = treeOf(frame.nodes, { ...options, url: frame.url, frames: frame.owners ?? options.frames, prefix: frame.prefix ?? prefix, searched })
      if (found.length) return found
    }
    return []
  }

  const walk = (node: AXNode, depth: number, parentName: string): Line[] => {
    const role = str(node.role?.value)
    if (DROPPED.has(role)) return []
    // An <iframe>: its frame's own tree under it, or why there's none.
    const frame = node.backendDOMNodeId !== undefined ? options.frames?.get(node.backendDOMNodeId) : undefined
    if (frame) {
      const host = URL.parse(frame.url)?.host || frame.url || 'about:blank'
      const name = clean(str(node.name?.value))
      const { root: _whole, searched: _none, ...rest } = options
      const inner = frame.nodes ? treeOf(frame.nodes, { ...rest, url: frame.url, frames: frame.owners ?? options.frames, prefix: frame.prefix ?? prefix, depth: depth + 2 }) : []
      // Its ref: to read it alone (`scope`), which for a site not allowed asks the user first.
      const ref = refOf(node.backendDOMNodeId!, prefix)
      const why = frame.why ? ` (${frame.why}: not read${frame.site ? `; browser_snapshot { scope: "${ref}" } asks them` : ''})` : ''
      return [{ depth, text: `${name ? `iframe ${quote(name)}` : 'iframe'} [ref=${ref}]`, ref, children: [{ depth: depth + 1, text: `frame ${quote(host)}${why}`, children: inner }] }]
    }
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
    const ref = backend !== undefined && (actionable || name) ? refOf(backend, prefix) : undefined
    if (ref) parts.push(`[ref=${ref}]`)
    const value = clean(str(node.value?.value))
    if (value && backend !== undefined && options.secrets?.has(refOf(backend, prefix))) parts.push(`value=${MASKED}`)
    else if (value && value !== label) parts.push(`value=${quote(value, 120)}`)
    const href = str(props.get('url'))
    if (role === 'link' && href) parts.push(`→ ${origin && href.startsWith(origin) ? href.slice(origin.length) || '/' : href}`)
    return [{ depth, text: parts.join(' '), ...(ref ? { ref } : {}), children }]
  }
  return walk(start, options.depth ?? 0, '')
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
    out.push({ key: line.text.replace(/ \[ref=(f\d+)?e\d+\]/, ''), text: line.text })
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
