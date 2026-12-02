// The host's summary bar: domain facts the kind counts can't say, with what a comparison added or took away.
import {countFact as kitCountFact, type ComparisonModel} from '@githubnext/projections/kit'

export const plural = (n: number, singular: string, plural = `${singular}s`) => (n === 1 ? singular : plural)

/** Tokens as people read them: 812, 6.6k. */
export const formatTokens = (n: number) => (n >= 1000 ? `${(n / 1000).toFixed(n >= 10_000 ? 0 : 1)}k` : String(n))

/** A signed difference: +212, −40. */
export const signed = (n: number, format: (n: number) => string = String) => (n > 0 ? `+${format(n)}` : n < 0 ? `−${format(-n)}` : '±0')

/** Entities of either side, for facts computed the same at every progress. */
export function sides(model: ComparisonModel) {
  const before: any[] = []
  const after: any[] = []
  for (const row of model.entities) {
    if (row.before) before.push({row, entity: row.before})
    if (row.after) after.push({row, entity: row.after})
  }
  return {before, after}
}

/** A fact counted on After by the kit's `countFact`: the rows that `holds`, with what the comparison added or took away. */
export function countFact(model: ComparisonModel, id: string, holds: (entity: any) => boolean, noun: {singular: string; plural: string}, description: string, tone: 'added' | 'removed' | 'modified' | 'neutral' = 'neutral') {
  return kitCountFact(model.entities as Iterable<{id: string; before?: any; after?: any}>, {
    id, noun, description, ...(tone !== 'neutral' ? {tone} : {}),
    key: (item: any, row) => (holds(item) ? row.id : undefined),
  })
}
