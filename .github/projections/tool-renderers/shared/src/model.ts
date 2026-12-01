// One list of items for every mode: in diff mode the union of both revisions, each with its change; otherwise the
// revision shown (a held pane's, or After), every item unchanged. Renderers draw items and links once, the same way.
import {useMemo} from 'react'
import {classifyChange, diffModel, presentedEmphasis, type ChangeClassification} from '@githubnext/projections/kit'
import type {RendererProps} from '@githubnext/projections/kit/react'

export type Data = Record<string, unknown>

export interface Item {
  /** The entity row ID: the element's `data-entity-id`. */
  id: string
  kind: string
  label: string
  data: Data
  confidence: string | undefined
  change: ChangeClassification
  /** The comparison row, for status components and `props.emphasis`. */
  row: any
  /** A field's two values when the comparison changed it (`label`, or a `data` key), else undefined. */
  was(key: string): {before: unknown; after: unknown} | undefined
}

export interface Link {
  /** The relationship row ID: the element's `data-entity-id`. */
  id: string
  /** Unique per drawn part (a rewired relationship is two). */
  key: string
  kind: string
  from: string
  to: string
  change: ChangeClassification
  row: any
}

export interface View {
  items: Item[]
  links: Link[]
  item(id: string): Item | undefined
  /** Whether items carry their changes: in diff mode, and in a comparison's held pane (shown as its emphasis rises). */
  marked: boolean
  /** Diff mode: the union of both revisions. Otherwise one revision, `side`, drawn as it is. */
  diff: boolean
  side: 'before' | 'after'
}

const none = () => undefined

export function useView(props: RendererProps): View {
  const {model, diff, pane, comparing, progress} = props
  return useMemo(() => {
    let items: Item[]
    let links: Link[]
    if (diff) {
      const union = diffModel(model)
      items = union.entities.map(e => {
        const fields = new Map(e.fields.map(f => [f.key, f]))
        return {
          id: e.id, kind: e.entity.kind, label: e.entity.label, data: (e.entity.data ?? {}) as Data,
          confidence: (e.entity as any).confidence, change: e.change, row: e.row,
          was: (key: string) => {
            const f = fields.get(key)
            return f ? {before: f.before, after: f.after} : undefined
          },
        }
      })
      links = union.relationships.map(part => ({id: part.id, key: part.key, kind: part.relationship.kind, from: part.from, to: part.to, change: part.change, row: part.row}))
    } else {
      const side: 'before' | 'after' = pane ?? (comparing && progress < 0.5 ? 'before' : 'after')
      items = model.entities.filter(row => row[side]).map(row => {
        const e = row[side]!
        return {id: row.id, kind: e.kind, label: e.label, data: (e.data ?? {}) as Data, confidence: (e as any).confidence, change: comparing ? classifyChange(row) : ('unchanged' as const), row, was: none}
      })
      const entityRow = model.entityRow[side]
      links = model.relationships.filter(row => row[side]).flatMap(row => {
        const r = row[side]!
        const from = entityRow.get(r.from), to = entityRow.get(r.to)
        return from && to ? [{id: row.id, key: row.id, kind: r.kind, from, to, change: comparing ? classifyChange(row) : ('unchanged' as const), row}] : []
      })
    }
    const byId = new Map(items.map(i => [i.id, i]))
    const side: 'before' | 'after' = pane ?? (comparing && progress < 0.5 ? 'before' : 'after')
    return {items, links, item: (id: string) => byId.get(id), marked: diff || comparing, diff, side}
  }, [model, diff, pane, comparing, progress])
}

/**
 * An item's emphasis for its change: the host's, scoped to its step; at an endpoint (a revision shown whole, where
 * Before states its removals as After its additions) the host's highlighting; 0 for an unchanged one.
 */
export const emphasisOf = (props: RendererProps, item: {change: ChangeClassification; row: any}) =>
  item.change === 'unchanged' || !props.comparing ? 0
    : !props.diff && (props.progress === 0 || props.progress === 1) ? presentedEmphasis(item.row, props.highlighting)
      : props.emphasis(item.row)

/** Both revisions' values of `key` on every entity row, for things (palettes, scales) that must be the same at both ends. */
export function bothSides<T>(props: RendererProps, pick: (entity: {kind: string; data?: Data}) => T | undefined): T[] {
  const out: T[] = []
  for (const row of props.model.entities) {
    for (const e of [row.before, row.after]) {
      if (!e) continue
      const value = pick(e as any)
      if (value !== undefined) out.push(value)
    }
  }
  return out
}
