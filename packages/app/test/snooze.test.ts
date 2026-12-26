// Snooze's choices and words (renderer/snooze.tsx): later today, tomorrow and next week as of a time; how long a thread
// is snoozed, and why one came back, briefly; and where the window goes as the thread shown is snoozed.
import { expect, it } from 'vitest'
import type { Project } from '../src/renderer/projects.ts'
import { backWords, localInput, nextAfter, snoozeChoices, untilWords, whenWords } from '../src/renderer/snooze.tsx'

const at = (y: number, m: number, d: number, h = 0, min = 0) => new Date(y, m - 1, d, h, min).getTime()
const until = (now: number) => Object.fromEntries(snoozeChoices(now).map((c) => [c.id, c.until]))

it('offers until needed, three hours on, tomorrow at 9:00 and the next Monday at 9:00', () => {
  // A Wednesday afternoon.
  const wednesday = at(2025, 1, 15, 14, 20)
  expect(snoozeChoices(wednesday).map((c) => c.label)).toEqual(['Until I’m needed', 'Later today', 'Tomorrow', 'Next week'])
  expect(until(wednesday)).toEqual({ needed: undefined, later: at(2025, 1, 15, 17, 20), tomorrow: at(2025, 1, 16, 9), week: at(2025, 1, 20, 9) })
  // On a Monday, next week is a week on; on a Sunday, it's tomorrow; across a month's end, the next month.
  expect(until(at(2025, 1, 20, 8)).week).toBe(at(2025, 1, 27, 9))
  expect(until(at(2025, 1, 19, 22)).week).toBe(at(2025, 1, 20, 9))
  expect(until(at(2025, 1, 31, 10)).tomorrow).toBe(at(2025, 2, 1, 9))
  // Late in the day, three hours on is tomorrow: no Later today.
  expect(snoozeChoices(at(2025, 1, 15, 22)).map((c) => c.id)).toEqual(['needed', 'tomorrow', 'week'])
})

it('says until when briefly: the time today, the weekday within the week, else the date', () => {
  const now = at(2025, 1, 15, 14)
  const time = (t: number) => new Date(t).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })
  const weekday = (t: number) => new Date(t).toLocaleDateString(undefined, { weekday: 'short' })
  expect(whenWords(at(2025, 1, 15, 17), now)).toBe(time(at(2025, 1, 15, 17)))
  expect(whenWords(at(2025, 1, 21, 9), now)).toBe(`${weekday(at(2025, 1, 21))} ${time(at(2025, 1, 21, 9))}`)
  expect(whenWords(at(2025, 2, 3, 9), now)).not.toContain(weekday(at(2025, 2, 3)))
  expect(whenWords(at(2026, 2, 3, 9), now)).toContain('2026')
  expect(untilWords({ at: now }, now)).toBe('until needed')
  expect(untilWords({ at: now, until: at(2025, 1, 21, 9) }, now)).toBe(`until ${weekday(at(2025, 1, 21))} ${time(at(2025, 1, 21, 9))}`)
})

it('says why a thread came back by itself, and nothing for one brought back', () => {
  const now = at(2025, 1, 15, 14)
  expect(backWords({ at: now, woke: 'needed' }, now)).toBe('Back from snooze: needs you')
  expect(backWords({ at: at(2025, 1, 15, 9), woke: 'time' }, now)).toContain('Back from snooze at ')
  expect(backWords({ at: now, woke: 'user' }, now)).toBeUndefined()
  expect(backWords(undefined, now)).toBeUndefined()
})

it('writes a time as a local date and time field takes it', () => {
  expect(localInput(at(2025, 3, 7, 9, 5))).toBe('2025-03-07T09:05')
})

it('goes on to the next thread not snoozed with it, or nowhere', () => {
  const t = (thread: string) => ({ machine: 'local', thread })
  const steps = { threads: [t('a'), t('b'), t('c')] }
  expect(nextAfter({ steps, selection: t('a') }, [t('a')])).toEqual(t('b'))
  expect(nextAfter({ steps, selection: t('a') }, [t('a'), t('b')])).toEqual(t('c'))
  expect(nextAfter({ steps, selection: t('c') }, [t('c')])).toEqual(t('a'))
  expect(nextAfter({ steps, selection: t('a') }, [t('a'), t('b'), t('c')])).toBeUndefined()
  expect(nextAfter({ steps: { threads: [t('a')] }, selection: t('a') }, [t('a')])).toBeUndefined()
  // Outside any project, where the sidebar doesn't step past it (Superego's threads folded, the one shown alone in
  // sight): the next in its folder's threads, else the one before.
  const loose = { machine: { id: 'local' }, threads: [{ id: 'x' }, { id: 'y' }, { id: 'z' }] } as unknown as Project
  expect(nextAfter({ steps: { threads: [t('y')] }, selection: t('y'), projects: [loose] }, [t('y')])).toEqual(t('z'))
  expect(nextAfter({ steps, selection: t('y'), projects: [loose] }, [t('y')])).toEqual(t('z'))
  expect(nextAfter({ steps, selection: t('z'), projects: [loose] }, [t('z')])).toEqual(t('y'))
  expect(nextAfter({ steps, selection: t('z'), projects: [loose] }, [t('x'), t('y'), t('z')])).toBeUndefined()
})
