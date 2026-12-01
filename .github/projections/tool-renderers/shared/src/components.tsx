// Pieces the tool-surface renderers share: a selectable chip for an item (its category dot, name and status), a
// wrapping row of chips that keeps room for their status tabs, a labelled lane, a value that shows its change, and
// the panel that tells a selected item in full.
import type {ReactNode} from 'react'
import {changeMark, formatValue, token} from '@githubnext/projections/kit'
import {Identifier, Inline, Stack, StatusTab, Text, ValueChange} from '@githubnext/projections/kit/react'
import type {Palette} from '@githubnext/projections/kit'
import type {Item} from './model.js'
import {Swatch} from './palette.js'

export interface ChipProps {
  item: Item
  selected: boolean
  onSelect: (id: string) => void
  emphasis: number
  /** Says the chip's change: in words in a comparison, and painted in its hue in diff mode (`fill`). */
  marked: boolean
  /** Paints the change (diff mode); held panes and progress frames say it in words only, so their ends look plain. */
  fill?: boolean
  palette?: Palette
  category?: string
  /** A lesser item (one that only reads, a cost known only in part): its name muted. Never a dashed edge, which the kit keeps for removals. */
  quiet?: boolean
  /** What follows the name: a count, a note. */
  children?: ReactNode
  /** What the chip says to assistive technology beyond its name and status. */
  description?: string
}

/** One item as a pill: a unit the host rings, a button that selects it, its status hanging under it in a comparison. */
export function Chip({item, selected, onSelect, emphasis, marked, fill = true, palette, category, quiet, children, description}: ChipProps) {
  const said = marked && item.change !== 'unchanged' && emphasis > 0.01
  const changed = said && fill
  return (
    <button
      type="button"
      className="pk-region"
      data-entity-id={item.id}
      data-projections-unit=""
      aria-pressed={selected}
      aria-label={[item.label, description, said ? item.change[0]!.toUpperCase() + item.change.slice(1) : undefined].filter(Boolean).join(', ')}
      onClick={() => onSelect(item.id)}
      {...(changed ? changeMark(item.change) : {})}
      style={{
        ['--emphasis' as string]: emphasis,
        position: 'relative',
        display: 'inline-flex',
        alignItems: 'center',
        gap: token.space(1),
        maxWidth: '100%',
        padding: `0 ${token.space(2)}`,
        borderRadius: token.radius('sm'),
        border: `${token.var('border-width')} solid ${token.color('border')}`,
        ...(changed ? {} : {background: token.color('surface-raised')}),
        color: token.color('fg'),
        fontFamily: token.var('font-family'),
        // The kit's pill type: a label of this size and line height pads to whole pixels on the space scale.
        fontSize: token.fontSize('xs'),
        lineHeight: token.var('line-height'),
        cursor: 'pointer',
        textAlign: 'start',
      }}
    >
      {palette && category && <Swatch palette={palette} category={category} />}
      {/* Each run of text is a label centred on its capitals (`pk-label`), so the pill is whole pixels high. */}
      {/* Cut short by the label, not the identifier: an inline-block that hides its overflow takes the line's baseline with it. */}
      <span className="pk-label" style={{minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', color: token.color(quiet ? 'fg-muted' : 'fg')}}>
        <Identifier className="pk-diff-text">{item.label}</Identifier>
        {children !== undefined && children !== null && children !== false && <> {children}</>}
      </span>
      {said && <StatusTab change={item.row} emphasis={emphasis} />}
    </button>
  )
}

/** Chips in a wrapping row, with room under every row for a chip's status tab. */
export function Chips({children, label}: {children: ReactNode; label?: string}) {
  return (
    <div role="list" aria-label={label} style={{display: 'flex', flexWrap: 'wrap', alignItems: 'flex-start', columnGap: token.space(2), rowGap: token.space(6), paddingBottom: token.space(5)}}>
      {children}
    </div>
  )
}

/** A labelled part of a row: its name above, small and muted, then what it holds (or `empty`, said in words). */
export function Lane({title, children, empty}: {title: string; children?: ReactNode; empty?: string}) {
  const has = Array.isArray(children) ? children.some(Boolean) : Boolean(children)
  return (
    <Stack gap={1}>
      <Text size="xs" tone="muted">{title}</Text>
      {has ? children : <Text size="sm" tone="subtle">{empty ?? '—'}</Text>}
    </Stack>
  )
}

/** A value as it is, or its change while the comparison changed it. */
export function Diffed({item, field, format = formatValue}: {item: Item; field: string; format?: (value: unknown) => string}) {
  const was = item.was(field)
  if (was) return <ValueChange layout="inline" before={was.before === undefined ? undefined : format(was.before)} after={was.after === undefined ? undefined : format(was.after)} />
  return <>{format(field === 'label' ? item.label : item.data[field])}</>
}

/** The selected item in full: its name, kind and what the renderer says of it. */
export function Detail({item, kind, children}: {item: Item | undefined; kind?: string; children?: ReactNode}) {
  if (!item) return null
  return (
    <Stack gap={2}>
      <Inline gap={2} align="baseline">
        <Text weight="semibold"><Identifier>{item.label}</Identifier></Text>
        <Text size="sm" tone="muted">{kind ?? item.kind}</Text>
      </Inline>
      {children}
    </Stack>
  )
}

/** Long text as prose, or its change as before and after. */
export function TextChange({item, field}: {item: Item; field: string}) {
  const was = item.was(field)
  const body = (value: unknown) => <span style={{whiteSpace: 'pre-wrap'}}>{String(value ?? '')}</span>
  if (was) return <ValueChange layout="stacked" before={was.before === undefined ? undefined : body(was.before)} after={was.after === undefined ? undefined : body(was.after)} />
  return <Text size="sm">{body(item.data[field])}</Text>
}
