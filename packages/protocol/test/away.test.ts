import { expect, it } from 'vitest'
import { FEATURES, isAway, isKept, isShared, isStart, keptAt, keptId, placeKey } from '../src/index.ts'

it('names a thread whose machine is gone by where it was, and back', () => {
  const at = { machine: '0b8f2c1e-6a0e-4c55-9d1e-2f6f3a7c9b11', thread: '12' }
  const id = keptId(at)
  expect(keptAt(id)).toEqual(at)
  expect([isKept(id), isStart(id), isAway(id)]).toEqual([true, false, true])
  for (const other of ['12', 'kept.', 'kept.x', 'kept.x.', 'start.x.1']) expect(keptAt(other), other).toBeUndefined()
  expect([isAway('start.1'), isAway('12')]).toEqual([true, false])
  expect(placeKey({ machine: 'local', thread: '12' })).toBe('local/12')
})

it('offers a machine that belongs to a thread to no other', () => {
  expect(isShared({})).toBe(true)
  expect(isShared({ thread: '12' })).toBe(false)
})

// Until a daemon does it, it doesn't say so: a window asks `has(machine, 'away')` before any of it.
it('announces none of it before it is built', () => {
  for (const feature of ['away', 'places', 'start-once']) expect(FEATURES).not.toContain(feature)
})
