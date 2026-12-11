// Typing over a row of choices (New thread's projects, its machines) narrows it: what's typed, ranked as ⌘K ranks
// (score.ts), Backspace widening it and Escape clearing it (a second Escape is the dialog's). Space isn't typed: it
// picks, as Enter does.
import { useState, type KeyboardEvent } from 'react'
import { MagnifyingGlassIcon } from '@superegotools/ui'
import { score } from './score.ts'

export type TypeFilter = {
  query: string
  clear(): void
  /** `items` that match what's typed, best first (all of them, as they are, with nothing typed). */
  rank<T>(items: readonly T[], name: (item: T) => string): T[]
  /** Takes a key that types, widens or clears; whether it did. */
  onKeyDown(event: KeyboardEvent): boolean
}

export function useTypeFilter(): TypeFilter {
  const [query, setQuery] = useState('')
  return {
    query,
    clear: () => setQuery(''),
    rank(items, name) {
      if (!query) return [...items]
      return items.map((item, at) => ({ item, at, score: score(name(item), query) })).filter((m) => m.score > 0)
        .sort((a, b) => b.score - a.score || a.at - b.at).map((m) => m.item)
    },
    onKeyDown(event) {
      if (event.metaKey || event.ctrlKey || event.altKey) return false
      // As updates: keys typed faster than it's drawn each count.
      const key = event.key
      let next: ((was: string) => string) | undefined
      if (key === 'Escape' && query) next = () => ''
      else if (key === 'Backspace' && query) next = (was) => was.slice(0, -1)
      else if (key.length === 1 && key !== ' ') next = (was) => was + key
      if (!next) return false
      event.preventDefault()
      event.stopPropagation()
      setQuery(next)
      return true
    },
  }
}

/** What's typed, beside the row it narrows. */
export function FilterPill({ query, none }: { query: string; none?: boolean }) {
  if (!query) return null
  return (
    <span className={`type-filter${none ? ' type-filter--none' : ''}`} aria-live="polite" aria-label={`Filtered by ${query}`}>
      <MagnifyingGlassIcon size={11} aria-hidden /><span>{query}</span>
    </span>
  )
}
