import { expect, it } from 'vitest'
import { emptyHistory, replace, samePlace, step, visit, type History, type Place } from '../src/renderer/history.ts'

const t = (thread: string, machine = 'local'): Place => ({ thread: { machine, thread } })
const settings: Place = { settings: true }
const all = (_place: Place) => true
const through = (...places: Place[]) => places.reduce(visit, emptyHistory)
const back = (h: History, exists = all) => step(h, -1, h.places[h.at], exists)
const forward = (h: History, exists = all) => step(h, 1, h.places[h.at], exists)

it('keeps the places visited, once each in a row', () => {
  const h = through(t('a'), t('b'), t('b'), t('c'))
  expect(h.places).toEqual([t('a'), t('b'), t('c')])
  expect(h.at).toBe(2)
  // Another machine's thread of the same id is another place.
  expect(visit(h, t('c', 'box')).places).toHaveLength(4)
})

it('goes back and forward without adding places', () => {
  let h = through(t('a'), t('b'), t('c'))
  const b = back(h)!
  expect(b.place).toEqual(t('b'))
  h = visit(b.history, b.place)
  expect(h).toEqual({ places: [t('a'), t('b'), t('c')], at: 1 })
  h = back(h)!.history
  expect(h.at).toBe(0)
  expect(back(h)).toBeUndefined()
  const f = forward(h)!
  expect(f.place).toEqual(t('b'))
  h = forward(f.history)!.history
  expect(h.at).toBe(2)
  expect(forward(h)).toBeUndefined()
})

it('drops what was ahead when going somewhere new after going back', () => {
  let h = through(t('a'), t('b'), t('c'))
  h = back(back(h)!.history)!.history
  h = visit(h, t('d'))
  expect(h).toEqual({ places: [t('a'), t('d')], at: 1 })
  expect(forward(h)).toBeUndefined()
})

it('steps over places that are gone, and over the place shown', () => {
  const h = through(t('a'), t('gone'), t('b'), t('a'), t('gone'))
  const exists = (p: Place) => !('thread' in p && p.thread.thread === 'gone')
  // From the gone one at the end, back: a; from a, back over its gone neighbour: b.
  expect(back(h, exists)?.place).toEqual(t('a'))
  const fromA = { ...h, at: 3 }
  expect(step(fromA, -1, t('a'), exists)?.place).toEqual(t('b'))
  const fromB = { ...h, at: 2 }
  // Back from b: the gone one, then a.
  expect(step(fromB, -1, t('b'), exists)).toEqual({ history: { ...h, at: 0 }, place: t('a') })
  // Forward from a, over its own repeat and the gone one at the end: nothing.
  expect(step(fromA, 1, t('a'), exists)).toBeUndefined()
})

it('takes leaving Settings for where it was opened as going back', () => {
  let h = through(t('a'), settings)
  h = visit(h, t('a'))
  expect(h).toEqual({ places: [t('a'), settings], at: 0 })
  expect(forward(h)?.place).toEqual(settings)
  // Leaving it for somewhere else goes on from it.
  h = visit(through(t('a'), settings), t('b'))
  expect(h.places).toEqual([t('a'), settings, t('b')])
})


it('takes a draft as a place, and the thread it started in its place', () => {
  const draft: Place = { draft: { machine: 'local', cwd: '/dev/site', profile: 'lead', title: 'Site' } }
  let h = through(t('a'), draft)
  // The same draft again is where it is; another (another title) is another place.
  expect(visit(h, { draft: { machine: 'local', cwd: '/dev/site', profile: 'lead', title: 'Site' } })).toBe(h)
  expect(visit(h, { draft: { machine: 'local', cwd: '/dev/site', profile: 'lead', title: 'Other' } }).places).toHaveLength(3)
  h = replace(h, t('started'))
  expect(h).toEqual({ places: [t('a'), t('started')], at: 1 })
  expect(back(h)!.place).toEqual(t('a'))
})

it("takes a project's page as a place of its own, one per project", () => {
  const page = (project: string): Place => ({ project })
  const h = through(t('a'), page('site'), page('site'), page('tuna'))
  expect(h.places).toEqual([t('a'), page('site'), page('tuna')])
  // Not a thread of the same id, nor Settings.
  expect(samePlace(page('a'), t('a'))).toBe(false)
  expect(samePlace(page('site'), settings)).toBe(false)
  expect(back(h)?.place).toEqual(page('site'))
  // A project gone (removed everywhere) is stepped over.
  expect(back(h, (p) => !('project' in p && p.project === 'site'))?.place).toEqual(t('a'))
})
