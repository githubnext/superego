// `snooze --until`: the times the command line reads.
import { expect, it } from 'vitest'
import { parseWhen } from '../src/when.ts'

const now = new Date(2026, 2, 10, 10, 0).getTime()
const at = (day: number, hours: number, minutes = 0) => new Date(2026, 2, day, hours, minutes).getTime()

it('reads a while, a time of day (the next one), tomorrow, and a date to come; nothing else, nor a time gone', () => {
  expect(parseWhen('30m', now)).toBe(now + 30 * 60_000)
  expect(parseWhen('2h', now)).toBe(now + 2 * 3_600_000)
  expect(parseWhen('1.5d', now)).toBe(now + 36 * 3_600_000)
  expect(parseWhen('1w', now)).toBe(now + 7 * 86_400_000)
  expect(parseWhen('14:30', now)).toBe(at(10, 14, 30))
  expect(parseWhen('9:00', now)).toBe(at(11, 9))
  expect(parseWhen('2pm', now)).toBe(at(10, 14))
  expect(parseWhen('12am', now)).toBe(at(11, 0))
  expect(parseWhen('tomorrow', now)).toBe(at(11, 9))
  expect(parseWhen('Tomorrow at 8:15', now)).toBe(at(11, 8, 15))
  expect(parseWhen('2026-03-12T07:00', now)).toBe(at(12, 7))
  for (const bad of ['', 'soon', '0m', '25:00', '13pm', 'tomorrow noon', '2026-03-01T09:00']) expect(parseWhen(bad, now), bad).toBeUndefined()
})
