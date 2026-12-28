// What may happen to a project's decisions (records.ts), one at a time as they stand: who may do what, what's refused,
// numbers, what one list makes of another's, and what the first version's records are now.
import { expect, it } from 'vitest'
import { currentDecision, decisionName, type Decision } from '@superegotools/protocol'
import { change, clear, clearFrom, decide, fix, join, keep, lineOf, NONE, prepare, problemOf, see, settle, standing, STANDING, takeBack, upgrade, upgradeAll, type Truth } from '../src/records.ts'
import { aside, isCleared, isNew, leadingRefs, named, refsIn, withoutLeadingRefs } from '../src/shared.ts'

let clock = 1_000
const made = (id: string, more: Partial<Decision> = {}): Decision =>
  ({ id, state: 'decided', choice: `Choice ${id}`, instead: 'the other', about: [], by: 'agent', at: clock++, rev: 1, words: 1, ...more })
const at = (id = '1', machine = 'mac') => ({ machine, id, title: `Thread ${id}` })
const base = (id: string, more: object = {}) => ({ id, at: clock++, thread: at(), about: [], ...more })
const chose = (t: Truth, id: string, more: object = {}, choice = `Choice ${id}.`) => decide(t, base(id, more), { choice, instead: 'the other', why: 'Because.' })
const kept = (t: Truth, id: string, text: string, more: object = {}) => keep(t, { ...base(id, more), question: 'Context.\n\n**Which?**', answer: text })
const by = (t: Truth, id: string) => t.decisions.find((d) => d.id === id)!
const names = (t: Truth) => t.decisions.map((d) => [d.id, decisionName(d), d.names])

it('gives each its number once, however often it’s made', () => {
  const t = chose(chose(chose(NONE, 'one'), 'two'), 'one')
  expect(t.decisions.map(decisionName)).toEqual(['D1', 'D2'])
  expect(by(t, 'one')).toMatchObject({ choice: 'Choice one', state: 'decided', by: 'agent', words: 1 })
})

it('refuses words that say nothing, and tells what isn’t a record from any value, without a throw', () => {
  for (const choice of ['.', '  ', '...']) expect(() => chose(NONE, 'x', {}, choice)).toThrow('says nothing')
  const t = chose(NONE, 'one')
  expect(() => fix(t, 'one', { instead: ' . ' })).toThrow('says nothing')
  const one = by(t, 'one')
  expect(problemOf(one)).toBeUndefined()
  const values = [null, undefined, 0, '', 'x', true, [], {}, [null], { a: null }]
  for (const value of values) expect(problemOf(value)).toBeTypeOf('string')
  // Every field, anything in it.
  for (const key of [...Object.keys(one), 'parent', 'answer', 'replaces', 'names', 'to', 'question', 'guest', 'ended']) for (const value of values) expect(() => problemOf({ ...one, [key]: value })).not.toThrow()
  expect(problemOf({ ...one, parent: null })).toContain('parent')
  expect(problemOf({ ...one, state: 'later' })).toContain('state')
  // Nothing waits on the user as a record.
  expect(problemOf({ ...one, state: 'asked' })).toContain('state')
  for (const id of ['D1', 'd12345']) expect(problemOf(made(id))).toContain('id')
})

it('keeps the user’s answer as theirs, numbered once it’s given; the same again is the same one', () => {
  const t = kept(chose(NONE, 'one'), 'q', 'This')
  expect(by(t, 'q')).toMatchObject({ number: 2, state: 'decided', by: 'user', choice: 'Which?', question: 'Context.\n\n**Which?**', answer: { text: 'This' }, seen: 1 })
  expect(kept(t, 'q', 'That')).toBe(t)
  expect(() => kept(NONE, 'x', ' ')).toThrow('An answer')
})

it('replaces one only while it stands; an answer, what stands in its place by then', () => {
  const t = chose(chose(NONE, 'one'), 'two', { replaces: 'one' })
  expect(by(t, 'one')).toMatchObject({ state: 'changed', to: 'two', changedBy: 'agent' })
  expect(() => chose(t, 'three', { replaces: 'one' })).toThrow('D1 no longer stands: D2 does')
  // By its number too: D1 is D2 by now, so that's what's replaced.
  const answered = kept(t, 'q', 'A', { replaces: 'D1' })
  expect(by(answered, 'q').replaces).toEqual(['two'])
  expect(currentDecision(answered.decisions, by(answered, 'one')).id).toBe('q')
  // Taken back meanwhile: kept, replacing nothing.
  expect(by(kept(takeBack(chose(NONE, 'one'), 'one', 'No need'), 'q', 'A', { replaces: 'one' }), 'q').replaces).toBeUndefined()
})
it('does the change its message carried, once, to what stands by then; none of the others sent under that request', () => {
  const t = chose(chose(NONE, 'one'), 'two')
  const given = { request: 'r1', ids: ['one'], text: 'the other way', thread: at() }
  let ready = prepare(prepare(t, 'c1', given, 6), 'c1', given, 7)
  ready = prepare(ready, 'c2', { ...given, ids: ['two'] }, 7)
  ready = prepare(ready, 'c3', { ...given, thread: at('2') }, 7)
  expect(ready.decisions).toBe(t.decisions)
  const done = settle(settle(ready, '1', 'r1', (id) => id === 'c1', 8), '1', 'r1', () => true, 9)
  expect(done.decisions.map((d) => [d.id, d.state])).toEqual([['one', 'changed'], ['two', 'decided'], ['c1', 'decided']])
  expect(done.decisions[2]).toMatchObject({ number: 3, by: 'user', choice: 'The other way', replaces: ['one'] })
  expect(Object.keys(done.prepared)).toEqual(['c3'])
  expect(settle(ready, '1', 'r1', () => false, 8).decisions).toBe(t.decisions)
  expect(() => prepare(takeBack(t, 'one', 'No'), 'c', given, 1)).toThrow('no longer stands')
})

it('makes the first version’s questions what they are: open ones, go-aheads and closed ones no decision, answered ones the user’s', () => {
  const q = { id: 'q', number: 3, weight: 'notable', choice: 'Which?', question: 'Which?', options: [{ label: 'A' }], about: [], at: 1, rev: 1, words: 1, call: 'c', via: 'lead', thread: at() }
  expect(upgrade({ ...q, state: 'asked', by: 'agent' })).toEqual({ asked: true })
  expect(upgrade({ ...q, state: 'decided', by: 'user', once: true, answer: { text: 'Push', at: 2, by: 'user' } })).toEqual({ asked: true })
  expect(upgrade({ ...q, state: 'changed', by: 'agent', changedBy: 'agent', answer: { text: 'Moot', at: 2, by: 'agent' } })).toEqual({ asked: true })
  // The user's change of a go-ahead was one too.
  expect(upgrade({ ...made('c', { by: 'user' }), once: true })).toEqual({ asked: true })
  const { decision, asked } = upgrade({ ...q, state: 'decided', by: 'user', over: { id: 'x', words: 1 }, answer: { text: 'A', at: 2, by: 'user', on: 'pane' } })
  expect(asked).toBe(true)
  expect(decision).toEqual({ id: 'q', number: 3, weight: 'notable', choice: 'Which?', question: 'Which?', about: [], at: 1, rev: 1, words: 1, thread: at(), state: 'decided', by: 'user', answer: { text: 'A', at: 2, by: 'user' } })
  expect(problemOf(decision)).toBeUndefined()
  // An agent's, and anything that isn't one, as it is.
  const one = made('one')
  expect(upgrade(one)).toEqual({ decision: one, asked: false })
  expect(upgrade('x')).toEqual({ decision: 'x', asked: false })
})

it('upgrades a list by what’s in it, once: none that has nothing of the first version’s, and one a dropped go-ahead replaced stands again', () => {
  expect(upgradeAll([made('one'), made('two', { state: 'changed', to: 'one', changedBy: 'user' })])).toBeUndefined()
  const d3 = made('d3', { number: 3, state: 'changed', to: 'go', changedBy: 'user' })
  const go = { ...made('go', { number: 4, by: 'user', answer: { text: 'Push', at: 2 } }), question: 'Push?', once: true, via: 'lead', replaces: ['d3'] }
  const now = upgradeAll([d3, go, made('mine', { state: 'changed', to: 'd3', changedBy: 'agent' })])!
  expect(now.asked).toEqual([go])
  const [stands, still] = now.decisions as Decision[]
  expect(stands).toEqual({ ...d3, state: 'decided', to: undefined, changedBy: undefined })
  expect(stands).not.toHaveProperty('to')
  expect(still).toMatchObject({ id: 'mine', state: 'changed', to: 'd3' })
  expect(upgradeAll(now.decisions)).toBeUndefined()
})

it('takes another list whole into an empty one, else with new numbers, the old ones its names; again is nothing', () => {
  const from = takeBack(chose(chose(NONE, 'c1'), 'c2'), 'c1', 'No')
  expect(names(join(NONE, from))).toEqual([['c1', 'D1', undefined], ['c2', 'D2', undefined]])
  const t = join(chose(NONE, 'one'), from)
  expect(names(t)).toEqual([['one', 'D1', undefined], ['c1', 'D2', ['D1']], ['c2', 'D3', ['D2']]])
  expect(join(t, from)).toBe(t)
  expect(named(t.decisions, 'D1')!.id).toBe('one')
  expect(named(t.decisions, 'D3')!.id).toBe('c2')
})

it('is seen only as it was on screen: reworded since, it’s new', () => {
  const t = fix(chose(NONE, 'one'), 'one', { choice: 'Other words' })
  expect(isNew(by(see(t, [{ id: 'one', words: 1 }]), 'one'))).toBe(true)
  expect(isNew(by(see(t, [{ id: 'one', words: 2 }]), 'one'))).toBe(false)
})

it('keeps the answer and whose it is, however long the question', () => {
  const said = lineOf(made('q', { number: 4, by: 'user', choice: 'w'.repeat(900), answer: { text: 'Never on a Friday', at: 1 } }))
  expect(said.length).toBeLessThanOrEqual(STANDING.line)
  expect(said).toMatch(/^D4: w+… → Never on a Friday \[the user’s\]$/)
})

it('tells a new thread a bounded list: the newest first, nothing that changed', () => {
  const many = Array.from({ length: 20 }, (_, i) => made(`n${i}`, { number: i + 1 }))
  // What the first version weighed one by counts for nothing now.
  const weighed = made('dir', { number: 40, weight: 'direction', at: 1 } as Partial<Decision>)
  const list = standing([...many, weighed, made('old', { state: 'changed' })])
  expect(list).toHaveLength(STANDING.most)
  expect(list.map((d) => d.id).slice(0, 3)).toEqual(['n19', 'n18', 'n17'])
  const long = Array.from({ length: 12 }, (_, i) => made(`l${i}`, { choice: 'x'.repeat(300) }))
  expect(standing(long).length).toBeLessThan(7)
  // One too long to fit is cut, not everything after it.
  expect(standing([made('short'), made('huge', { choice: 'x'.repeat(3_000) })]).map((d) => d.id)).toEqual(['huge', 'short'])
})

it('reads what a message points at, and what a row says beside the choice', () => {
  expect(refsIn('@decision:D9 @decision:D10 Do this instead: x (not me@decision:D3)')).toEqual(['D9', 'D10'])
  expect(leadingRefs('@decision:D4 Do this instead: as @decision:D7')).toEqual(['D4'])
  expect(withoutLeadingRefs('@decision:D9 @decision:D10 Do this')).toBe('Do this')
  const nine = made('nine', { number: 9 }), ten = made('ten', { number: 10, by: 'user', instead: undefined as never, replaces: ['nine'] })
  expect(named([nine, ten], 'd10')).toBe(ten)
  expect(aside(nine, [nine, ten])).toBe('instead of the other')
  expect(aside(ten, [nine, ten])).toBe('replaces D9')
  expect(aside({ ...nine, state: 'changed', to: 'ten' }, [nine, ten])).toBe('now D10')
})

it('counts one as new until it’s been on screen, and again once reworded', () => {
  const d = made('one')
  expect(isNew(d)).toBe(true)
  expect(isNew({ ...d, seen: 1 })).toBe(false)
  expect(isNew({ ...d, seen: 1, words: 2 })).toBe(true)
  expect(isNew({ ...d, by: 'user' })).toBe(false)
})

it('is cleared from one board and stands as before, there again once it’s reworded', () => {
  const t = clearFrom(chose(chose(NONE, 'one'), 'two'), '1')
  expect(t.decisions.map((d) => [d.state, d.clearedFrom])).toEqual([['decided', ['1']], ['decided', ['1']]])
  expect(standing(t.decisions).map((d) => d.id)).toEqual(['two', 'one'])
  expect(clearFrom(t, '1')).toBe(t)
  expect(problemOf(by(t, 'one'))).toBeUndefined()
  const more = clearFrom(chose(t, 'three'), '2')
  expect(more.decisions.map((d) => d.clearedFrom)).toEqual([['1', '2'], ['1', '2'], ['2']])
  expect(by(fix(more, 'one', { choice: 'Another' }), 'one').clearedFrom).toBeUndefined()
})

it('clears just those confirmed, the user’s too, or none where one is no longer as confirmed', () => {
  const t = kept(chose(NONE, 'one'), 'q', 'This')
  const both = [{ id: 'one', words: 1 }, { id: 'q', words: 1 }]
  const done = clear(chose(t, 'since'), both)
  expect(done.decisions.map((d) => d.state)).toEqual(['changed', 'changed', 'decided'])
  expect(done.decisions.map(isCleared)).toEqual([true, true, false])
  expect(aside(by(done, 'one'), done.decisions)).toBe('cleared')
  expect(by(done, 'q')).toMatchObject({ number: 2, answer: { text: 'This' }, changedBy: 'user' })
  expect(standing(done.decisions).map((d) => d.id)).toEqual(['since'])
  expect(() => clear(fix(t, 'one', { choice: 'Another' }), both)).toThrow('D1 was reworded meanwhile. Nothing was cleared')
  expect(() => clear(change(t, 'c', ['q'], 'That', 9), both)).toThrow('D2 no longer stands: D3 does. Nothing was cleared')
  expect(() => clear(done, both)).toThrow('D1 no longer stands. Nothing was cleared')
})
