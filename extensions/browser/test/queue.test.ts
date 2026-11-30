// Steps on one pane run one at a time, in the order called, each whatever the one before it did; other panes' don't wait.
import { expect, it } from 'vitest'
import { createQueue } from '../src/queue.ts'

const later = () => { let done!: () => void; const promise = new Promise<void>((resolve) => { done = resolve }); return { promise, done } }

it('runs steps on one key one at a time, in order, the next after one that failed; other keys at once', async () => {
  const serial = createQueue()
  const log: string[] = []
  const first = later()
  const a = serial('t\np1', async () => { log.push('a starts'); await first.promise; log.push('a ends'); throw new Error('a failed') })
  const b = serial('t\np1', async () => { log.push('b'); return 'b' })
  const c = serial('t\np2', async () => { log.push('c'); return 'c' })
  await c
  expect(log).toEqual(['a starts', 'c'])
  first.done()
  await expect(a).rejects.toThrow('a failed')
  expect(await b).toBe('b')
  expect(log).toEqual(['a starts', 'c', 'a ends', 'b'])
})
