// @vitest-environment happy-dom
// The model menu's groups: the favourites first, then each provider's; and, while it's open, a star that never moves a row.
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ModelCatalog } from '@superegotools/protocol'
import { ModelPicker, modelGroups, withFavourites } from '../src/renderer/model-picker.tsx'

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

  it('filters groups strictly by allowed agent runtimes (none, allowlist with native, and external-only allowlist)', () => {
    const withAgents: ModelCatalog = {
      ...catalog,
      agents: [
        { kind: 'claude-agent', title: 'Claude Agent', description: 'Claude', profile: 'claude', models: [{ value: 'claude-agent/sonnet', label: 'Sonnet', thinking: [] }] },
        { kind: 'antigravity-agent', title: 'Antigravity', description: 'Agy', profile: 'antigravity', models: [{ value: 'antigravity-agent/gemini', label: 'Gemini', thinking: [] }] },
        { kind: 'other-agent', title: 'Other', description: 'Other', profile: 'other', models: [{ value: 'other-agent/big', label: 'Big', thinking: [] }] },
      ],
    }
    expect(layout(modelGroups(withAgents, { nullLabel: 'Default', agents: 'none' }))).toEqual([
      ['', ['null']], ['Favourites', ['a/two*']], ['A', ['a/one']], ['B', ['b/three']],
    ])
    expect(layout(modelGroups(withAgents, { nullLabel: 'Default', agents: { allow: ['claude-agent', 'antigravity-agent'], native: true } }))).toEqual([
      ['', ['null']], ['Favourites', ['a/two*']], ['Claude Agent', ['claude-agent/sonnet']], ['Antigravity', ['antigravity-agent/gemini']], ['A', ['a/one']], ['B', ['b/three']],
    ])
    expect(layout(modelGroups(withAgents, { nullLabel: 'Default', agents: { allow: ['claude-agent', 'antigravity-agent'], native: false } }))).toEqual([
      ['', ['null']], ['Claude Agent', ['claude-agent/sonnet']], ['Antigravity', ['antigravity-agent/gemini']],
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

  let host: HTMLDivElement | undefined
  let root: Root | undefined
  afterEach(async () => {
    await act(async () => { root?.unmount() })
    root = undefined
    host?.remove()
    host = undefined
  })

  it('toggles only that group inline note when clicking or pressing Enter/Space on a Limited badge, keeps Tools offline visible, and never selects a model', async () => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    const withAgents: ModelCatalog = {
      ...catalog,
      agents: [
        {
          kind: 'claude-agent', title: 'Claude Agent', description: 'Runs your installed Claude Code', profile: 'claude',
          models: [{ value: 'claude-agent/opus', label: 'Opus', thinking: ['high'] }],
          capabilities: [
            { id: 'host-tools', label: 'Superego tools', status: 'supported' },
            { id: 'fork', label: 'Thread fork', status: 'unsupported', reason: "You can't fork a Claude Agent thread.", remedy: 'Hand off to a new thread in the same folder instead.' },
          ],
        },
        {
          kind: 'antigravity-agent', title: 'Antigravity', description: 'Runs your Antigravity CLI', profile: 'antigravity',
          models: [{ value: 'antigravity-agent/gemini-4-neon', label: 'Gemini 4 Neon', thinking: ['high'] }],
          capabilities: [
            { id: 'host-tools', label: 'Superego tools', status: 'supported' },
            { id: 'fork', label: 'Thread fork', status: 'unsupported', reason: "You can't fork an Antigravity thread.", remedy: 'Hand off to a new thread in the same folder instead.' },
          ],
        },
        {
          kind: 'offline-agent', title: 'Offline', description: 'Runs Offline', profile: 'offline',
          models: [{ value: 'offline-agent/one', label: 'One', thinking: [] }],
          capabilities: [
            { id: 'host-tools', label: 'Superego tools', status: 'offline', reason: "Superego tools didn't connect.", remedy: 'Reconnect to restart the tool bridge on your next message.' },
          ],
        },
      ],
    }

    const onChange = vi.fn()
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
    await act(async () => {
      root!.render(createElement(ModelPicker, {
        catalog: withAgents,
        value: null,
        nullLabel: 'Default',
        label: 'Model',
        agents: 'all',
        onChange,
      }))
    })

    const trigger = host.querySelector<HTMLButtonElement>('.model-picker__button')!
    await act(async () => { trigger.click() })

    const notes = () => [...document.querySelectorAll<HTMLElement>('.model-picker__capability-note')].map((el) => el.textContent)
    // Tools offline is visible immediately; Limited notes start collapsed.
    expect(notes()).toEqual(["Superego tools didn't connect. Reconnect to restart the tool bridge on your next message."])

    const claudeBadge = document.querySelector<HTMLButtonElement>('button.model-picker__badge[aria-label^="Claude Agent Limited"]')!
    const agyBadge = document.querySelector<HTMLButtonElement>('button.model-picker__badge[aria-label^="Antigravity Limited"]')!
    expect(claudeBadge.getAttribute('aria-expanded')).toBe('false')
    expect(agyBadge.getAttribute('aria-expanded')).toBe('false')

    // Click Claude Agent Limited badge: opens only Claude Agent's note without selecting any model.
    await act(async () => { claudeBadge.click() })
    expect(claudeBadge.getAttribute('aria-expanded')).toBe('true')
    expect(agyBadge.getAttribute('aria-expanded')).toBe('false')
    expect(notes()).toEqual([
      "You can't fork a Claude Agent thread. Hand off to a new thread in the same folder instead.",
      "Superego tools didn't connect. Reconnect to restart the tool bridge on your next message.",
    ])
    expect(onChange).not.toHaveBeenCalled()

    // Keyboard Space on Antigravity Limited badge: opens Antigravity's note without selecting any model.
    await act(async () => {
      agyBadge.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true }))
    })
    expect(agyBadge.getAttribute('aria-expanded')).toBe('true')
    expect(notes()).toHaveLength(3)
    expect(onChange).not.toHaveBeenCalled()

    // Clicking Claude Agent Limited badge again collapses only Claude Agent's note.
    await act(async () => { claudeBadge.click() })
    expect(claudeBadge.getAttribute('aria-expanded')).toBe('false')
    expect(agyBadge.getAttribute('aria-expanded')).toBe('true')
    expect(notes()).toEqual([
      "You can't fork an Antigravity thread. Hand off to a new thread in the same folder instead.",
      "Superego tools didn't connect. Reconnect to restart the tool bridge on your next message.",
    ])
    expect(onChange).not.toHaveBeenCalled()
  })
})
