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

  it('surfaces agent capability badges and reasons before selection, with no false positives when healthy', () => {
    const withAgents: ModelCatalog = {
      ...catalog,
      agents: [
        {
          kind: 'antigravity-agent', title: 'Antigravity', description: 'Runs your Antigravity CLI', profile: 'antigravity',
          models: [{ value: 'antigravity-agent/gemini-2.5-pro', label: 'Gemini 2.5 Pro', thinking: ['medium'] }],
          capabilities: [
            { id: 'host-tools', label: 'Superego tools', status: 'unsupported', reason: "Antigravity can't use Superego tools yet." },
            { id: 'fork', label: 'Thread fork', status: 'unsupported', reason: "You can't fork an Antigravity thread." },
          ],
        },
        {
          kind: 'claude-agent', title: 'Claude Agent', description: 'Runs your Claude Code', profile: 'claude',
          models: [{ value: 'claude-agent/opus', label: 'Opus', thinking: ['high'] }],
          capabilities: [
            { id: 'host-tools', label: 'Superego tools', status: 'supported' },
            { id: 'fork', label: 'Thread fork', status: 'unsupported', reason: "You can't fork a Claude Agent thread." },
          ],
        },
        {
          kind: 'healthy-agent', title: 'Healthy', description: 'Runs Healthy', profile: 'healthy',
          models: [{ value: 'healthy-agent/one', label: 'One', thinking: [] }],
          capabilities: [
            { id: 'host-tools', label: 'Superego tools', status: 'supported' },
            { id: 'fork', label: 'Thread fork', status: 'supported' },
          ],
        },
        {
          kind: 'offline-agent', title: 'Offline', description: 'Runs Offline', profile: 'offline',
          models: [{ value: 'offline-agent/one', label: 'One', thinking: [] }],
          capabilities: [
            { id: 'host-tools', label: 'Superego tools', status: 'offline', reason: "Superego tools didn't connect." },
          ],
        },
      ],
    }
    const groups = modelGroups(withAgents, { agents: 'all' })
    const agy = groups.find((g) => g.group === 'Antigravity')!
    expect(agy.capabilityState).toBe('limited')
    expect(agy.capabilityBadge).toBe('Limited')
    expect(agy.capabilityGaps?.map((g) => g.id)).toEqual(['host-tools', 'fork'])
    expect(agy.items[0]!.capabilityBadge).toBe('Limited')

    const claude = groups.find((g) => g.group === 'Claude Agent')!
    expect(claude.capabilityState).toBe('limited')
    expect(claude.capabilityBadge).toBe('Limited')
    expect(claude.capabilityGaps?.map((g) => g.id)).toEqual(['fork'])

    const healthy = groups.find((g) => g.group === 'Healthy')!
    expect(healthy.capabilityBadge).toBeUndefined()
    expect(healthy.capabilityGaps).toBeUndefined()
    expect(healthy.items[0]!.capabilityBadge).toBeUndefined()

    const offline = groups.find((g) => g.group === 'Offline')!
    expect(offline.capabilityState).toBe('tools-offline')
    expect(offline.capabilityBadge).toBe('Tools offline')
    expect(offline.items[0]!.capabilityBadge).toBe('Tools offline')
  })
})
