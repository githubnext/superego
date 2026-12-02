// Extensions as categories: the kit's `categoriesOf`, ranked over both revisions so a key keeps its color from Before
// to After, with the host's legend reported and a swatch per category.
import {useMemo, type ReactElement} from 'react'
import {categoriesOf, type Categories} from '@githubnext/projections/kit'
import {Swatch, useLegend, type RendererProps} from '@githubnext/projections/kit/react'

export type ExtensionCategories = Categories & {swatch: (key: string) => ReactElement}

type Keyed = {kind: string; data?: Record<string, unknown>}

export function useCategories(props: RendererProps, keyOf: (entity: Keyed) => string | undefined, title: string): ExtensionCategories {
  const categories = useMemo(
    () => categoriesOf(props.model.entities as Iterable<{before?: Keyed; after?: Keyed}>, keyOf, {colorMode: props.colorMode, title, limit: 12, distinct: true}),
    // keyOf is the renderer's own, the same on every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [props.model, props.colorMode, title],
  )
  useLegend(props.reportLegend, categories.legend)
  return useMemo(() => ({...categories, swatch: (key: string) => <Swatch category={key} color={categories.color(key)} />}), [categories])
}
