// The `suggestions` profile key: what a profile may say (checked as it loads), how it merges over `extends`, and what
// its card says it brings.
import { expect, it } from 'vitest'
import { GUIDANCE_MAX, mergeProfileSuggestions, profileSuggestionsBrings, profileSuggestionsProblem } from '../src/profile.ts'

it('takes false, or which commands and a line of guidance; refuses anything else, saying what it takes', () => {
  for (const ok of [false, {}, { commands: { archive: false, clear: true, schedule: false } }, { guidance: 'Ongoing work.' }]) expect(profileSuggestionsProblem(ok)).toBeUndefined()
  expect(profileSuggestionsProblem(true)).toBe('suggestions: false, or { commands?: { archive?, clear?, schedule?: boolean }, guidance?: string }, not true')
  expect(profileSuggestionsProblem(['archive'])).toMatch(/^suggestions: false, or/)
  expect(profileSuggestionsProblem({ archive: false })).toMatch(/^suggestions: unknown key archive/)
  expect(profileSuggestionsProblem({ commands: ['archive'] })).toBe('suggestions.commands: an object of booleans by command (archive, clear, schedule)')
  expect(profileSuggestionsProblem({ commands: { compact: false } })).toBe('suggestions.commands: unknown command compact (archive, clear, schedule)')
  expect(profileSuggestionsProblem({ commands: { archive: 'no' } })).toBe('suggestions.commands.archive: true or false')
  expect(profileSuggestionsProblem({ guidance: ' ' })).toBe('suggestions.guidance: a line or two of text')
  expect(profileSuggestionsProblem({ guidance: 'x'.repeat(GUIDANCE_MAX + 1) })).toBe(`suggestions.guidance: at most ${GUIDANCE_MAX} characters`)
})

it('merges a profile\'s own over the one it extends: its guidance, its commands by command, false either way its own', () => {
  const base = { commands: { archive: false, clear: false }, guidance: 'Leads a project.' }
  expect(mergeProfileSuggestions(base, { commands: { clear: true } })).toEqual({ commands: { archive: false, clear: true }, guidance: 'Leads a project.' })
  expect(mergeProfileSuggestions(base, { guidance: 'Mine.' })).toEqual({ ...base, guidance: 'Mine.' })
  expect(mergeProfileSuggestions(base, {})).toEqual(base)
  expect(mergeProfileSuggestions(base, false)).toBe(false)
  expect(mergeProfileSuggestions(false, { guidance: 'Back on.' })).toEqual({ guidance: 'Back on.' })
  expect(mergeProfileSuggestions({}, {})).toEqual({})
})

it('says what it brings: off, the commands taken away, its own guidance', () => {
  expect(profileSuggestionsBrings(false)).toEqual(['off'])
  expect(profileSuggestionsBrings({ commands: { archive: false, clear: true, schedule: false }, guidance: 'x' })).toEqual(['no /archive', 'no /schedule', 'own guidance'])
  expect(profileSuggestionsBrings({})).toEqual([])
})
