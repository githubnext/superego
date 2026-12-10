// A thread's ref (renderer/thread-mention.ts), as the title bar's Copy ref puts it on the clipboard: what an @ mention of
// it writes (the Mentions extension's tests read it back).
import { expect, it } from 'vitest'
import { threadMention } from '../src/renderer/thread-mention.ts'

it('names a thread here by its id', () => {
  expect(threadMention({ id: 'local', label: 'mbp' }, '36225')).toBe('@thread:36225')
})

it('names a thread on another machine by its name, else its id', () => {
  expect(threadMention({ id: 'm-7f3a', label: 'workbox' }, '36225')).toBe('@thread:workbox/36225')
  expect(threadMention({ id: 'm-7f3a', label: 'Mikkel’s MacBook' }, '36225')).toBe('@thread:m-7f3a/36225')
})
