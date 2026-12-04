// A thread's card (card.tsx, drawn by the sidebar's rows once they have cards): how it says when.
import { expect, it } from 'vitest'
import { when } from '../src/card.tsx'

it('says when, briefly', () => {
  const at = Date.UTC(2026, 0, 10, 12)
  expect(when(at, at + 20_000)).toBe('just now')
  expect(when(at, at + 4 * 60_000)).toBe('4m ago')
  expect(when(at, at + 2 * 3_600_000)).toBe('2h ago')
  expect(when(at, at + 30 * 24 * 3_600_000)).not.toMatch(/ago/)
})
