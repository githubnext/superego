// A message from another thread, signed for the agent ("From [Lead](thread:7):"), and its words without the signature,
// as a window shows them under its own line saying whose it is.
import { expect, it } from 'vitest'
import { signedBy, unsigned } from '../src/index.ts'

it('signs a message with a link to the thread, its title without brackets', () => {
  expect(signedBy({ id: '7', title: 'Lead [v2]' })).toBe('From [Lead v2](thread:7):')
})

it("leaves out its own thread's signature, and nothing else", () => {
  expect(unsigned('From [Lead](thread:7):\n\nRebase, then land it.', '7')).toBe('Rebase, then land it.')
  expect(unsigned('From [Lane](thread:3): finished.\n\nAll green.', '3')).toBe('finished.\n\nAll green.')
  // Another thread's, or words that only look like one.
  expect(unsigned('From [Lane](thread:3): finished.', '4')).toBe('From [Lane](thread:3): finished.')
  expect(unsigned('From [a] and [b](thread:3): hi', '3')).toBe('From [a] and [b](thread:3): hi')
  expect(unsigned('Rebase, then land it.', '7')).toBe('Rebase, then land it.')
})
