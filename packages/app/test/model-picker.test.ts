// The model menu's groups: the favourites first, then each provider's; and, while it's open, a star that never moves a row.
import { describe, expect, it } from 'vitest'
import type { ModelCatalog } from '@superegotools/protocol'
import { modelGroups, withFavourites } from '../src/renderer/model-picker.tsx'

const model = (value: string, group: string) => ({ value, label: value.split('/')[1]!, group, thinking: [] })
const catalog: ModelCatalog = {
  models: [model('a/one', 'A'), model('a/two', 'A'), model('b/three', 'B')],
  default: { thinking: null },
  favourites: [{ value: 'a/two', label: 'two', group: 'A' }],
}
const layout = (groups: ReturnType<typeof modelGroups>) => groups.map((g) => [g.group, g.items.map((row) => `${row.value}${row.starred ? '*' : ''}`)])

describe('the model menu', () => {
  it('lists the favourites first, then each provider\'s others', () => {
    expect(layout(modelGroups(catalog, { nullLabel: 'Default' }))).toEqual([
      ['', ['null']], ['Favourites', ['a/two*']], ['A', ['a/one']], ['B', ['b/three']],
    ])
  })

  it('keeps each row where it was as it opened, whatever is starred since', () => {
    const placed = catalog.favourites!
    // a/one starred, a/two unstarred: each keeps its place, its star saying how it stands now.
    const now = withFavourites(catalog, ['a/one'])
    expect(layout(modelGroups(now, { placed }))).toEqual([['Favourites', ['a/two']], ['A', ['a/one*']], ['B', ['b/three']]])
    // Opened again, the favourites come first.
    expect(layout(modelGroups(now, {}))).toEqual([['Favourites', ['a/one*']], ['A', ['a/two']], ['B', ['b/three']]])
  })
})
