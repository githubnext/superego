// What the agent is told of the panes beside its thread: from what's kept of them (their kind, the params their kind
// says are safe to tell, who opened them, which is in front), never what they show. A message from a window comes with
// a short `<panes_open>` block when that's changed since the last (the panes as that window showed them: the one last worked
// in, those on screen; never a quiet kind's, open as a matter of course), and a `<selection>` block for lines selected
// in an editor or a diff as it was sent: what "this" is in "why this?". `pane_list` lists them all, a page at a time. A kind the thread doesn't have is told as not shown;
// a private one (a terminal's) by its id and kind alone, as is every kind that says nothing of what's safe to tell.
import { readFile, stat } from 'node:fs/promises'
import { isAbsolute, relative, resolve } from 'node:path'
import { arr, bool, int, lit, obj, opt, PANE_SELECTION_MAX, str, union, type Pane, type PaneKindAbout, type PaneSelection, type PaneView } from '@superegotools/protocol'

/** A window's view as `thread.send` takes it (`PaneView`). */
export const PANE_VIEW = obj({
  last: opt(str({ maxLength: 64 })),
  visible: opt(arr(str({ maxLength: 64 }), { maxItems: 64 })),
  selection: opt(obj({
    pane: str({ minLength: 1, maxLength: 64 }), path: str({ minLength: 1, maxLength: 4096 }),
    lines: arr(int({ minimum: 1 }), { minItems: 2, maxItems: 2 }),
    side: opt(union([lit('old'), lit('new')])),
    text: str({ maxLength: PANE_SELECTION_MAX }), cut: opt(bool()), stale: opt(str({ maxLength: 200 })),
  })),
})

/** How much the `<panes_open>` block may be (UTF-8 bytes), and how many panes it names: the rest are counted. */
export const PANES_BUDGET = 1200
export const PANES_ROWS = 8

/** The kinds a thread has, as `panesOf` says: what each shows, and what of an open one is safe to tell. */
export type PaneKinds = readonly ({ kind: string } & PaneKindAbout)[]

/** A param's value as the agent is told it: on one line, cut short, quoted where it isn't a plain word or path. */
export function told(value: unknown): string | undefined {
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  if (typeof value !== 'string' || !value) return undefined
  // eslint-disable-next-line no-control-regex
  const line = value.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim()
  const short = line.length > 80 ? `${line.slice(0, 79)}…` : line
  return /^[\w./@:+~#-]+$/.test(short) ? short : JSON.stringify(short).replace(/</g, '\\u003c').replace(/>/g, '\\u003e')
}

/** A path as the agent is told it: from the thread's folder when it's in it. */
const pathIn = (cwd: string, path: string) => {
  if (!isAbsolute(path)) return path
  const from = relative(cwd, path)
  return from && !from.startsWith('..') && !isAbsolute(from) ? from : path
}

/** One pane, as a line: its id and kind, then what its kind says is safe to tell, then whether it's in front and whose. */
export function paneLine(pane: Pane, kinds: PaneKinds, cwd: string, front?: string): string {
  const kind = kinds.find((k) => k.kind === pane.kind)
  if (!kind) return `${pane.id} ${told(pane.kind) ?? '?'} · not shown in this thread (its extension is off here)`
  if (kind.private) return `${pane.id} ${pane.kind} · private`
  const params = (pane.params && typeof pane.params === 'object' && !Array.isArray(pane.params) ? pane.params : {}) as Record<string, unknown>
  const said = (kind.shares ?? []).flatMap((key) => {
    const raw = params[key]
    const value = told(key === 'path' && typeof raw === 'string' ? pathIn(cwd, raw) : raw)
    return value === undefined ? [] : [key === 'path' ? value : `${key}=${value}`]
  })
  const flags = [pane.id === front && 'front', pane.by === 'agent' && 'opened by you'].filter(Boolean)
  return [`${pane.id} ${pane.kind}`, ...said].join(' ') + (flags.length ? ` · ${flags.join(', ')}` : '')
}

/** The panes in the order they're told: the selection's, the last worked in, those on screen, the front one, the rest. */
function ordered(panes: readonly Pane[], view: PaneView | undefined, front: string | undefined): Pane[] {
  const first = [view?.selection?.pane, view?.last, ...view?.visible ?? [], front]
  const ids = new Set<string>()
  for (const id of first) if (id && panes.some((p) => p.id === id)) ids.add(id)
  for (const pane of panes) ids.add(pane.id)
  return [...ids].map((id) => panes.find((p) => p.id === id)!)
}

/** How many panes on screen the window's line names: the rest are counted. */
export const VIEW_IDS = 6

/** What a window said it showed, of panes still open: one line, or none. Those on screen past `VIEW_IDS`, counted. */
function viewLine(panes: readonly Pane[], view: PaneView | undefined): string | undefined {
  if (!view) return undefined
  const open = (id: string) => panes.some((p) => p.id === id)
  const visible = [...new Set(view.visible ?? [])].filter(open)
  const named = visible.slice(0, VIEW_IDS).join(', ') + (visible.length > VIEW_IDS ? ` and ${visible.length - VIEW_IDS} more` : '')
  const parts = [view.last && open(view.last) && `last worked in: ${view.last}`, visible.length ? `on screen: ${named}` : 'on screen: none']
  return `In the window it was sent from: ${parts.filter(Boolean).join('; ')}.`
}

const bytes = (text: string) => Buffer.byteLength(text, 'utf8')

/**
 * The `<panes_open>` block for a message, or none when no pane is open but of quiet kinds (`PaneKindAbout.quiet`, never
 * named in it): the panes in the order that matters to it, a line each, at most `PANES_ROWS` and `PANES_BUDGET` bytes,
 * the rest counted for pane_list.
 */
export function panesBlock({ panes: open, front, kinds, cwd, view }: { panes: readonly Pane[]; front?: string; kinds: PaneKinds; cwd: string; view?: PaneView }): string | undefined {
  const panes = open.filter((pane) => !kinds.find((k) => k.kind === pane.kind)?.quiet)
  if (!panes.length) return undefined
  const head = [
    '<panes_open>',
    'Open beside this thread as this message was sent: what they are, not what they show. Read one only as its kind allows; pane_list lists them all.',
    viewLine(panes, view),
  ].filter((line): line is string => Boolean(line))
  const end = '</panes_open>'
  const all = ordered(panes, view, front)
  // As many rows as fit with the count of the rest after them (none left: no count).
  const block = (rows: string[]) => [...head, ...rows, ...rows.length < all.length ? [`+${all.length - rows.length} more`] : [], end].join('\n')
  const rows: string[] = []
  for (const pane of all.slice(0, PANES_ROWS)) {
    const line = paneLine(pane, kinds, cwd, front)
    if (bytes(block([...rows, line])) > PANES_BUDGET) break
    rows.push(line)
  }
  return block(rows)
}

/** A fence for `text`: longer than any run of backticks in it. */
const fenceFor = (text: string) => '`'.repeat(Math.max(3, ...[...text.matchAll(/`+/g)].map((m) => m[0].length + 1)))

/**
 * Why a selection may not be what the pane shows now, as the daemon sees it at send: its pane closed or showing another
 * file, or (an editor's) the file on disk without the selected text (unsaved edits in the editor, or changed since).
 */
export async function staleOf(selection: PaneSelection, panes: readonly Pane[], cwd: string): Promise<string | undefined> {
  const pane = panes.find((p) => p.id === selection.pane)
  // As the window says it (pane-target.ts), so one said by both is said once.
  if (!pane) return 'its pane is closed'
  if (pane.kind !== 'editor') return undefined
  const path = (pane.params as { path?: unknown } | undefined)?.path
  if (path !== selection.path) return 'its pane shows another file now'
  const file = resolve(cwd, selection.path)
  const size = await stat(file).then((s) => s.size, (error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return undefined
    throw error
  })
  if (size === undefined) return 'the file is gone from disk'
  if (size > 4 * 1024 * 1024) return undefined
  const lines = (await readFile(file, 'utf8')).split('\n')
  const [from, to] = selection.lines
  const around = lines.slice(from - 1, to).join('\n')
  return around.includes(selection.text) ? undefined : 'the file on disk differs from what they saw (edits not saved in the editor, or changed since)'
}

/**
 * The `<selection>` block: the lines the user had selected as they sent the message, as they saw them, where, and why
 * it may not hold now. `kind`: of the pane it's in. `busy`: the agent was working as it was sent (to steer it, or queued).
 * Cut short where the window says it was (`cut`), or it's longer than goes.
 */
export function selectionBlock(selection: PaneSelection, { kind, cwd, stale, busy }: { kind?: string; cwd: string; stale: string[]; busy: boolean }): string {
  const [from, to] = selection.lines
  const where = `${told(pathIn(cwd, selection.path))}, ${selection.side ? `${selection.side === 'old' ? 'old' : 'new'} ` : ''}line${from === to ? ` ${from}` : `s ${from}–${to}`}`
  const cut = selection.cut === true || selection.text.length > PANE_SELECTION_MAX
  const text = cut ? selection.text.slice(0, PANE_SELECTION_MAX) : selection.text
  const fence = fenceFor(text)
  const notes = [
    ...stale.map((why) => `Stale: ${why}.`),
    busy ? 'Sent while you were working: the file may have changed since. These are the lines as they saw them.' : undefined,
    cut ? `Cut short at ${PANE_SELECTION_MAX} characters.` : undefined,
  ].filter(Boolean)
  return [
    `<selection pane=${told(selection.pane)} kind=${told(kind ?? 'unknown')} path=${told(pathIn(cwd, selection.path))} lines=${from}-${to}${selection.side ? ` side=${selection.side}` : ''}${stale.length ? ' stale' : ''}>`,
    `The user had this selected in pane ${selection.pane} as they sent this message: ${where}. It's what "this" means in it unless they say otherwise.`,
    `${fence}${selection.side ? 'diff' : ''}`, text, fence,
    ...notes,
    '</selection>',
  ].join('\n')
}

/** `pane_list`'s page: the panes in their order, `limit` from `offset`, and how to ask for more. */
export function paneList({ panes, front, kinds, cwd, offset = 0, limit = 20 }: { panes: readonly Pane[]; front?: string; kinds: PaneKinds; cwd: string; offset?: number; limit?: number }): string {
  if (!panes.length) return 'No panes are open beside this thread.'
  const page = panes.slice(offset, offset + limit)
  const lines = page.map((pane) => paneLine(pane, kinds, cwd, front))
  const shown = page.length ? `${offset + 1}–${offset + page.length}` : 'none'
  const more = offset + page.length < panes.length ? ` Pass offset: ${offset + page.length} for more.` : ''
  return [
    `${panes.length} pane${panes.length === 1 ? '' : 's'} open beside this thread, in order (showing ${shown}).${more}`,
    ...lines,
    'This is what they are, not what they show: read one only as its kind allows. What a window shows comes with the user\'s messages.',
  ].join('\n')
}
