// The Changes scope, folded: lists keep what the scope shows and fold each run of what it doesn't into one entry (the
// kit's `foldList` and `Fold`), at every level a renderer nests them. Which folds the person opened is kept until the
// scope shows something else.
import {useCallback, useMemo, useState, type ReactNode} from 'react'
import {foldList, type ChangesScope, type Folded} from '@githubnext/projections/kit'
import {Fold} from '@githubnext/projections/kit/react'

export interface Folds {
  /** Whether the host shows the Changes scope. */
  scoped: boolean
  /** A list folded by `shown` (the scope's, by default); every item when there's no scope or `shown` is undefined. */
  fold<T>(items: readonly T[], idOf: (item: T) => string, shown?: ReadonlySet<string> | undefined): Folded<T>[]
  /** Draws a list folded: each item by `draw`, each fold as the kit's `Fold`, which says "N unchanged <noun>". */
  draw<T>(entries: Folded<T>[], draw: (item: T) => ReactNode, noun: string, as?: 'div' | 'li'): ReactNode[]
  /** The scope's shown rows. */
  shown: ReadonlySet<string> | undefined
}

export function useFolds(scope: ChangesScope | undefined): Folds {
  const shownKey = useMemo(() => (scope ? [...scope.shown].sort().join('\n') : ''), [scope])
  const [state, setState] = useState<{key: string; open: Set<string>}>({key: shownKey, open: new Set()})
  const open = state.key === shownKey ? state.open : new Set<string>()
  const toggle = useCallback(
    (key: string) =>
      setState(prev => {
        const next = new Set(prev.key === shownKey ? prev.open : [])
        if (next.has(key)) next.delete(key)
        else next.add(key)
        return {key: shownKey, open: next}
      }),
    [shownKey],
  )
  return useMemo<Folds>(
    () => ({
      scoped: Boolean(scope),
      shown: scope?.shown,
      fold: (items, idOf, shown = scope?.shown) => foldList(items, idOf, scope ? shown : undefined, open),
      draw: (entries, draw, noun, as = 'div') =>
        entries.map(entry =>
          entry.type === 'item'
            ? draw(entry.item)
            : <Fold key={`fold:${entry.key}`} count={entry.items.length} noun={noun} open={entry.open} onToggle={() => toggle(entry.key)} as={as} />,
        ),
    }),
    [scope, open, toggle],
  )
}
