// @vitest-environment happy-dom
// Caching MediaQueryList per query string prevents Chromium's StyleEngine from accumulating blink::MediaQuerySet
// entries on every React render or component mount.
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { matchesMedia, mediaQuery, NARROW, useMedia, useNarrow } from '../src/media.ts'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | undefined
afterEach(() => {
  act(() => root?.unmount())
  root = undefined
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

function stubMatchMedia(initial: Record<string, boolean> = {}) {
  const listeners = new Map<string, Set<() => void>>()
  const lists = new Map<string, { matches: boolean; media: string; addEventListener: (t: string, fn: () => void) => void; removeEventListener: (t: string, fn: () => void) => void }>()
  const spy = vi.fn((query: string) => {
    const set = listeners.get(query) ?? new Set()
    listeners.set(query, set)
    const list = {
      matches: initial[query] ?? false,
      media: query,
      addEventListener: (_: string, fn: () => void) => set.add(fn),
      removeEventListener: (_: string, fn: () => void) => set.delete(fn),
    }
    lists.set(query, list)
    return list as unknown as MediaQueryList
  })
  vi.stubGlobal('matchMedia', spy)
  return {
    spy,
    listeners,
    set(query: string, matches: boolean) {
      const list = lists.get(query)
      if (list) list.matches = matches
      for (const fn of listeners.get(query) ?? []) fn()
    },
  }
}

describe('mediaQuery / matchesMedia / useMedia', () => {
  it('calls window.matchMedia at most once per distinct query string', () => {
    const { spy } = stubMatchMedia({ [NARROW]: false, '(prefers-color-scheme: dark)': true })

    const a = mediaQuery(NARROW)
    const b = mediaQuery(NARROW)
    expect(a).toBe(b)
    expect(matchesMedia(NARROW)).toBe(false)
    expect(matchesMedia('(prefers-color-scheme: dark)')).toBe(true)
    expect(matchesMedia('(prefers-color-scheme: dark)')).toBe(true)
    expect(spy).toHaveBeenCalledTimes(2)
  })

  it('reuses one MediaQueryList across many useMedia mounts, re-renders, and unmounts', async () => {
    const mock = stubMatchMedia({ [NARROW]: false })
    let seen = false
    function Probe({ tick }: { tick: number }) {
      const narrow = useNarrow()
      const narrowAgain = useMedia(NARROW)
      seen = narrow && narrowAgain
      return h('span', null, `${tick}:${narrow}`)
    }

    const host = document.body.appendChild(document.createElement('div'))
    root = createRoot(host)
    for (let i = 0; i < 20; i++) {
      await act(async () => { root!.render(h(Probe, { tick: i })) })
    }
    expect(seen).toBe(false)
    expect(mock.spy).toHaveBeenCalledTimes(1)

    await act(async () => { mock.set(NARROW, true) })
    expect(seen).toBe(true)
    expect(mock.spy).toHaveBeenCalledTimes(1)

    act(() => root!.unmount())
    root = undefined
    expect(mock.listeners.get(NARROW)?.size ?? 0).toBe(0)
  })

  it('invalidates the cache when window.matchMedia is replaced', () => {
    const first = stubMatchMedia({ [NARROW]: false })
    expect(matchesMedia(NARROW)).toBe(false)
    expect(first.spy).toHaveBeenCalledTimes(1)

    const second = stubMatchMedia({ [NARROW]: true })
    expect(matchesMedia(NARROW)).toBe(true)
    expect(second.spy).toHaveBeenCalledTimes(1)
  })
})
