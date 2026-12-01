// Extensions as categories: one color each from the kit's categorical palette, ranked over both revisions so a key
// keeps its color from Before to After, with the host's legend. Parts painted with it are marked
// `data-projections-category`, as the renderer checks expect.
import {useMemo} from 'react'
import {categoryPalette, paletteLegend, plainCategory, token, type Palette} from '@githubnext/projections/kit'
import {useLegend, type RendererProps} from '@githubnext/projections/kit/react'
import {bothSides} from './model.js'

export function useCategories(props: RendererProps, keyOf: (entity: {kind: string; data?: Record<string, unknown>}) => string | undefined, title: string): Palette {
  const palette = useMemo(() => {
    const weights = new Map<string, number>()
    for (const key of bothSides(props, keyOf)) weights.set(key, (weights.get(key) ?? 0) + 1)
    return categoryPalette([...weights].map(([key, weight]) => ({category: plainCategory(key), weight})), props.colorMode, {distinct: true})
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.model, props.colorMode])
  const legend = useMemo(() => paletteLegend(palette, title, 12), [palette, title])
  useLegend(props.reportLegend, legend)
  return palette
}

/** A category's dot. */
export function Swatch({palette, category, size = 2}: {palette: Palette; category: string; size?: 2 | 3}) {
  return (
    <span
      aria-hidden
      data-projections-category={category}
      style={{display: 'inline-block', flex: 'none', width: token.space(size), height: token.space(size), borderRadius: token.radius('full'), background: palette.paintOf(category)}}
    />
  )
}
