import { describe, expect, it, vi } from 'vitest'
import { createThreadGate } from '../src/thread-gate.ts'

describe('thread-gate', () => {
  it('normalizes thread ids in isHeld and markProgress like input and reserved do', async () => {
    let resolveWork!: (working: boolean) => void
    const isWorking = vi.fn(() => new Promise<boolean>((resolve) => { resolveWork = resolve }))
    const onBusyWithProgress = vi.fn()
    const gate = createThreadGate({
      isArchived: async () => false,
      isWorking,
      onIdle: () => {},
    })

    const reservation = gate.reserved('01', async () => 'done', { onBusyWithProgress })
    expect(gate.isHeld('1')).toBe(true)
    expect(gate.isHeld('01')).toBe(true)

    await Promise.resolve()
    gate.markProgress('001')
    resolveWork(true)

    await expect(reservation).rejects.toThrow(/working/)
    await Promise.resolve()
    expect(onBusyWithProgress).toHaveBeenCalledTimes(1)
    expect(gate.isHeld('1')).toBe(false)
  })
})
