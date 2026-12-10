// The transcript kept at its end, settled rather than jumping: what it loses at its end kept as room under it until its
// height stays put a moment, then let go of with a glide; growing taken at once; scrolled up, or with motion reduced,
// nothing held or glided.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { GLIDE_MS, heightHold, SETTLE_MS } from '../src/renderer/settle-height.ts'

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

function track({ holding = true, motion = true } = {}) {
  const rooms: [number, number | undefined][] = []
  const hold = heightHold({ room: (px, glide) => { rooms.push([px, glide]) }, holding: () => holding, motion: () => motion })
  return { hold, rooms }
}

it('keeps what an answered card gives up under it, following it as its pictures load, then glides it away once settled', () => {
  const { hold, rooms } = track()
  hold.changed(943)
  expect(rooms).toEqual([[0, undefined]])
  rooms.length = 0
  // The card at the end gives way to a smaller one, whose pictures then load (growing it back some).
  hold.changed(700)
  hold.changed(760)
  vi.advanceTimersByTime(SETTLE_MS - 10)
  hold.changed(790)
  expect(rooms).toEqual([[243, undefined], [183, undefined], [153, undefined]])
  vi.advanceTimersByTime(SETTLE_MS)
  expect(rooms.at(-1)).toEqual([0, GLIDE_MS])
  // From there, its height is the new one: growing past it takes no room.
  hold.changed(800)
  expect(rooms.at(-1)).toEqual([0, undefined])
})

it('takes growing at once, letting go of any room kept', () => {
  const { hold, rooms } = track()
  hold.changed(500)
  hold.changed(400)
  hold.changed(520)
  expect(rooms).toEqual([[0, undefined], [100, undefined], [0, undefined]])
  vi.advanceTimersByTime(1_000)
  expect(rooms).toEqual([[0, undefined], [100, undefined], [0, undefined]])
})

it('holds nothing while scrolled up, and with motion reduced lets go at once', () => {
  const up = track({ holding: false })
  up.hold.changed(500)
  up.hold.changed(300)
  expect(up.rooms).toEqual([[0, undefined], [0, undefined]])
  const still = track({ motion: false })
  still.hold.changed(500)
  still.hold.changed(300)
  vi.advanceTimersByTime(SETTLE_MS)
  expect(still.rooms).toEqual([[0, undefined], [200, undefined], [0, undefined]])
})
