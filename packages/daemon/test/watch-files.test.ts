import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { watchFiles } from '../src/watch-files.ts'

describe('watchFiles', () => {
  let dir: string

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'superego-watch-files-'))
    await writeFile(join(dir, 'a.txt'), 'a')
    await writeFile(join(dir, 'b.txt'), 'b')
  })

  afterEach(async () => {
    vi.useRealTimers()
    await rm(dir, { recursive: true, force: true })
  })

  it('coalesces lookAgain timers across many open/close calls instead of firing O(W^2) passes', () => {
    vi.useFakeTimers()
    const calls: string[] = []
    const watchers = Array.from({ length: 10 }, (_, i) => watchFiles(dir, [`f${i}.txt`], (name) => calls.push(name)))
    try {
      // Before 100ms, nothing has fired yet.
      vi.advanceTimersByTime(99)
      expect(calls).toHaveLength(0)

      // At 100ms, each of the 10 open watchers is notified once (10 calls, not 100).
      vi.advanceTimersByTime(1)
      expect(calls).toHaveLength(10)

      // At 1000ms, each of the 10 open watchers is notified once more (20 total, not 200).
      vi.advanceTimersByTime(900)
      expect(calls).toHaveLength(20)
    } finally {
      for (const w of watchers) w.close()
    }
    // Once all watchers are closed, pending timers are cancelled and nothing further fires.
    calls.length = 0
    vi.advanceTimersByTime(2000)
    expect(calls).toHaveLength(0)
  })
})
