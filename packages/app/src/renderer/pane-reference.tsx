// A message's reference to what's beside its thread, drawn: in the composer, the target (lines selected in an editor or
// a diff, pane-target.ts) as a chip to take off, marked when it no longer holds; under a sent message, the lines it went
// with, read back from the `<selection>` block the daemon put in it (pane-context.ts). The `<panes_open>` block, what was
// open beside the thread, is the agent's alone: never drawn.
import type { PaneSelection } from '@superegotools/protocol'
import { FileTextIcon, GitDiffIcon, HoverCard } from '@superegotools/ui'
import type { SentBlock, SentWith } from './composer.ts'
import { Chip } from './marks.tsx'
import { selectionLabel } from './pane-target.ts'

/** The composer's target: where the lines are, on hover what they are; and why they're stale, when they are. */
export function TargetChip({ selection, onRemove }: { selection: PaneSelection; onRemove(): void }) {
  const Icon = selection.side ? GitDiffIcon : FileTextIcon
  const label = selectionLabel(selection)
  const chip = (
    <span className={`attachment attachment--chip composer-target ${selection.stale ? 'is-stale' : ''}`} data-pane={selection.pane}>
      <span className="attachment__icon"><Icon size={14} aria-hidden /></span>
      <span className="attachment__name">{label}</span>
      {selection.stale && <span className="composer-target__stale">Stale</span>}
      <button type="button" className="attachment__remove" aria-label={`Take ${label} off the message`} onClick={onRemove}>×</button>
    </span>
  )
  return (
    <HoverCard side="top" className="composer-item__card" card={<>
      <span className="composer-target__where">{selection.path}{selection.stale ? ` · stale: ${selection.stale}` : ''}</span>
      <code>{selection.text.split('\n').slice(0, 12).join('\n')}{selection.text.split('\n').length > 12 ? '\n…' : ''}</code>
    </>}>{chip}</HoverCard>
  )
}

/** A selection a sent message went with, as its block's opening tag says. */
export type SentSelection = { path: string; lines: [number, number]; side?: 'old' | 'new'; stale: boolean }

/** A tag's `key=value` attributes, a value quoted as JSON where it had to be. */
function attributes(tag: string): Record<string, string> {
  const found: Record<string, string> = {}
  for (const [, key, raw] of tag.matchAll(/ (\w+)(?:=("(?:[^"\\]|\\.)*"|[^\s>]+))?/g)) {
    try { found[key!] = raw === undefined ? '' : raw.startsWith('"') ? JSON.parse(raw) as string : raw } catch { /* not ours */ }
  }
  return found
}

/** What a `<selection …>` block's opening tag says, if `text` is one. */
export function sentSelection(text: string): SentSelection | undefined {
  const tag = /^<selection( [^\n>]*)>\n/.exec(text)
  if (!tag) return undefined
  const { path, lines, side, stale } = attributes(tag[1]!)
  const range = /^(\d+)-(\d+)$/.exec(lines ?? '')
  if (!path || !range) return undefined
  return { path, lines: [Number(range[1]), Number(range[2])], ...(side === 'old' || side === 'new' ? { side } : {}), stale: stale !== undefined }
}

/** Under a sent message: the lines it went with. */
function SentSelections({ items }: { items: SentSelection[] }) {
  return <>{items.map((item, index) => (
    <Chip key={index} icon={item.side ? <GitDiffIcon size={13} aria-hidden /> : <FileTextIcon size={13} aria-hidden />}
      title={`Selected as it was sent: ${item.path}${item.stale ? ' (stale)' : ''}`}>
      {selectionLabel(item)}{item.stale ? ' · stale' : ''}
    </Chip>
  ))}</>
}

/** The blocks a message went with about its thread's panes: the selection drawn under it, the panes block left out. */
export const paneReference: SentWith<SentSelection> = {
  read(blocks: readonly SentBlock[]) {
    const items: SentSelection[] = []
    const claimed: number[] = []
    blocks.forEach((block, index) => {
      if (block.type !== 'text' || !block.text) return
      if (block.text.startsWith('<panes_open>\n') && block.text.endsWith('\n</panes_open>')) return void claimed.push(index)
      const selection = block.text.endsWith('\n</selection>') ? sentSelection(block.text) : undefined
      if (selection) { items.push(selection); claimed.push(index) }
    })
    return claimed.length ? { items, blocks: claimed } : undefined
  },
  component: SentSelections,
}
