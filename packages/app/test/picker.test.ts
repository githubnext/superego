// The Picker's keys beyond the Autocomplete's own (↑↓, ⏎): ⌃N/⌃P, ⌘⏎ and ⌃1–⌃9; its runs by group; All threads' keys.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { pickerKey, pickerRuns, type PickerKey } from '../src/renderer/picker.tsx'
import { allThreadsFilters as navigatorFilters, allThreadsKey as navigatorKey } from '../src/renderer/AllThreads.tsx'

const key = (key: string, more: Partial<PickerKey> = {}): PickerKey => ({ key, code: '', ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...more })
const digit = (n: number, more: Partial<PickerKey> = {}) => key(String(n), { code: `Digit${n}`, ctrlKey: true, ...more })

const none = new Set<string>()

describe('picker keys', () => {
  afterEach(() => { vi.unstubAllGlobals() })
  const does = (event: PickerKey, taken = none) => pickerKey(event, { taken })

  it('moves with ⌃N/⌃P as with ↓/↑, leaving those to the Autocomplete', () => {
    vi.stubGlobal('navigator', { platform: 'MacIntel' })
    expect(does(key('n', { ctrlKey: true }))).toEqual({ as: 'ArrowDown' })
    expect(does(key('p', { ctrlKey: true }))).toEqual({ as: 'ArrowUp' })
    expect(does(key('n'))).toBeUndefined()
    expect(does(key('n', { ctrlKey: true, metaKey: true }))).toBeUndefined()
    expect(does(key('ArrowDown'))).toBeUndefined()
    // The window's ⌘N and ⌘P are other keys here.
    expect(does(key('n', { ctrlKey: true }), new Set(['mod+n', 'mod+p']))).toEqual({ as: 'ArrowDown' })
  })

  it('leaves Ctrl+N/Ctrl+P to the window\'s shortcuts off macOS, where they\'re mod+N and mod+P', () => {
    vi.stubGlobal('navigator', { platform: 'Linux x86_64' })
    expect(does(key('n', { ctrlKey: true }), new Set(['mod+n', 'mod+p']))).toBeUndefined()
    expect(does(key('p', { ctrlKey: true }), new Set(['mod+n', 'mod+p']))).toBeUndefined()
    // Where nothing claims them, they move.
    expect(does(key('n', { ctrlKey: true }), new Set(['mod+p']))).toEqual({ as: 'ArrowDown' })
  })

  it('picks the lit row beside with ⌘⏎, leaving ⏎ to the Autocomplete', () => {
    vi.stubGlobal('navigator', { platform: 'MacIntel' })
    expect(does(key('Enter', { metaKey: true }))).toEqual({ lit: true, beside: true })
    expect(does(key('Enter'))).toBeUndefined()
  })

  it('picks by ⌃1–⌃9 (⌃⌘ beside) only with digits on macOS, by the key and not what it types', () => {
    vi.stubGlobal('navigator', { platform: 'MacIntel' })
    expect(pickerKey(digit(3), { digits: true, taken: none })).toEqual({ pick: 2, beside: false })
    expect(pickerKey({ ...digit(1, { metaKey: true }), key: '¡' }, { digits: true, taken: none })).toEqual({ pick: 0, beside: true })
    expect(pickerKey(digit(3, { altKey: true }), { digits: true, taken: none })).toBeUndefined()
    expect(pickerKey(digit(3), { taken: none })).toBeUndefined()
  })
  it('picks by Alt+1–9 (Ctrl+Alt beside) elsewhere, Ctrl+1–9 being the window\'s', () => {
    vi.stubGlobal('navigator', { platform: 'Win32' })
    const alt = (n: number, more: Partial<PickerKey> = {}) => key(String(n), { code: `Digit${n}`, altKey: true, ...more })
    expect(pickerKey(alt(3), { digits: true, taken: none })).toEqual({ pick: 2, beside: false })
    expect(pickerKey(alt(1, { ctrlKey: true }), { digits: true, taken: none })).toEqual({ pick: 0, beside: true })
    expect(pickerKey(digit(3), { digits: true, taken: none })).toBeUndefined()
  })
})

describe('picker runs', () => {
  it('runs each group together where its first item is, named; ungrouped, one run', () => {
    const items = ['a', 'T1', 'b', 'V1', 'T2']
    const group = (item: string) => item.startsWith('T') ? 'This thread' : item.startsWith('V') ? 'Views' : undefined
    expect(pickerRuns(items, group)).toEqual([{ items: ['a', 'b'] }, { group: 'This thread', items: ['T1', 'T2'] }, { group: 'Views', items: ['V1'] }])
    expect(pickerRuns(items)).toEqual([{ items }])
  })
})

describe('All threads keys', () => {
  afterEach(() => { vi.unstubAllGlobals() })
  const press = (key: string, more: Partial<Parameters<typeof navigatorKey>[0]> = {}, taken: string[] = []) =>
    navigatorKey({ key, code: '', ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...more }, new Set(taken))
  it('flips the archived threads on ⌥A, by the key and not what it types', () => {
    expect(press('å', { code: 'KeyA', altKey: true })).toBe('archived')
    expect(press('a', { code: 'KeyA', altKey: true, metaKey: true })).toBeUndefined()
    expect(press('a', { code: 'KeyA' })).toBeUndefined()
  })
  it('shows one kind on ⌃P ⌃T ⌃G, everything on ⌃A', () => {
    vi.stubGlobal('navigator', { platform: 'MacIntel' })
    expect(press('p', { ctrlKey: true })).toEqual({ only: 'project' })
    expect(press('t', { ctrlKey: true })).toEqual({ only: 'thread' })
    expect(press('g', { ctrlKey: true })).toEqual({ only: 'pane' })
    expect(press('a', { code: 'KeyA', ctrlKey: true })).toBe('all')
    expect(press('t', { ctrlKey: true, metaKey: true })).toBeUndefined()
  })
  it('moves on ⌃J ⌃K ⌃D ⌃U', () => {
    vi.stubGlobal('navigator', { platform: 'MacIntel' })
    expect(['j', 'k', 'd', 'u'].map((k) => press(k, { ctrlKey: true }, ['mod+k', 'mod+u']))).toEqual([{ by: 1 }, { by: -1 }, { by: 10 }, { by: -10 }])
    expect(press('j')).toBeUndefined()
  })
  it('lets the window\'s mod shortcuts have their keys off macOS, the chips there showing ⌥ and the letter instead', () => {
    vi.stubGlobal('navigator', { platform: 'Linux x86_64' })
    expect(press('p', { ctrlKey: true }, ['mod+p'])).toBeUndefined()
    expect(press('g', { ctrlKey: true }, ['mod+p'])).toEqual({ only: 'pane' })
    expect(press('k', { ctrlKey: true }, ['mod+k'])).toBeUndefined()
    expect(press('u', { ctrlKey: true }, ['mod+u'])).toBeUndefined()
    expect(press('j', { ctrlKey: true }, ['mod+k'])).toEqual({ by: 1 })
    expect(press('j', { ctrlKey: true }, ['mod+j'])).toBeUndefined()
    expect(navigatorFilters(new Set(['mod+p', 'mod+t'])).map((f) => [f.label, f.keys])).toEqual([['Projects', 'alt+p'], ['Threads', 'alt+t'], ['Panes', 'mod+g']])
    expect(press('π', { code: 'KeyP', altKey: true }, ['mod+p'])).toEqual({ only: 'project' })
    expect(press('t', { code: 'KeyT', altKey: true }, ['mod+t'])).toEqual({ only: 'thread' })
    expect(press('g', { code: 'KeyG', altKey: true })).toEqual({ only: 'pane' })
    expect(press('x', { code: 'KeyX', altKey: true })).toBeUndefined()
    vi.stubGlobal('navigator', { platform: 'MacIntel' })
    expect(press('p', { ctrlKey: true }, ['mod+p'])).toEqual({ only: 'project' })
    expect(navigatorFilters(new Set(['mod+p'])).map((f) => f.keys)).toEqual(['ctrl+p', 'ctrl+t', 'ctrl+g'])
  })
})
