// What may happen to a project's decisions (records.ts), one at a time as they stand: who may do what, what's refused,
// numbers, and what one list makes of another's.
import { expect, it } from 'vitest'
import { currentDecision, decisionName, type Decision } from '@superegotools/protocol'
import { answer, ask, askAgain, change, close, decide, fix, join, lineOf, NONE, prepare, problemOf, see, settle, staleOf, standing, STANDING, takeBack, type Truth } from '../src/records.ts'
import { aside, isNew, isShown, leadingRefs, named, refsIn, withoutLeadingRefs } from '../src/shared.ts'

let clock = 1_000
const made = (id: string, more: Partial<Decision> = {}): Decision =>
  ({ id, state: 'decided', weight: 'notable', choice: `Choice ${id}`, instead: 'the other', about: [], by: 'agent', at: clock++, rev: 1, words: 1, ...more })
const at = (id = '1', machine = 'mac') => ({ machine, id, title: `Thread ${id}` })
const base = (id: string, more: object = {}) => ({ id, at: clock++, thread: at(), weight: 'notable' as const, about: [], ...more })
const chose = (t: Truth, id: string, more: object = {}, choice = `Choice ${id}.`) => decide(t, base(id, more), { choice, instead: 'the other', why: 'Because.' })
const asked = (t: Truth, id: string, more: object = {}) => ask(t, { ...base(id, more), question: 'Context.\n\n**Which?**', options: [], call: `call-${id}`, via: 'lead' })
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
  for (const key of [...Object.keys(one), 'parent', 'answer', 'open', 'options', 'images', 'replaces', 'names', 'to', 'question', 'guest', 'ended']) for (const value of values) expect(() => problemOf({ ...one, [key]: value })).not.toThrow()
  expect(problemOf({ ...one, parent: null })).toContain('parent')
  expect(problemOf({ ...one, state: 'later' })).toContain('state')
  expect(problemOf({ ...one, state: 'asked' })).toContain('asks nothing')
})

it('holds an option to the words’ rule, and no id that reads as a number', () => {
  const q = { ...base('q'), question: 'Which?', call: 'c', via: 'lead' }
  for (const label of ['', '  ', 'x'.repeat(301)]) expect(() => ask(NONE, { ...q, options: [{ label: 'Yes' }, { label }] })).toThrow('An option')
  expect(ask(NONE, { ...q, options: [{ label: ' Yes ' }] }).decisions[0]!.options).toEqual([{ label: 'Yes' }])
  for (const id of ['D1', 'd12345']) expect(problemOf(made(id))).toContain('id')
})

it('takes one answer: the first, whoever answers or closes it after', () => {
  const t = answer(asked(NONE, 'q'), 'q', 'This', 5)
  expect(by(t, 'q')).toMatchObject({ state: 'decided', by: 'user', choice: 'Which?', answer: { text: 'This' } })
  expect(() => answer(t, 'q', 'That', 6)).toThrow('answered already: This')
  expect(() => close(t, 'q', 'Moot', 1)).toThrow('answered already: This')
})

it('replaces one only while it stands, and leaves one standing of two questions that would replace the same', () => {
  const t = chose(chose(NONE, 'one'), 'two', { replaces: 'one' })
  expect(by(t, 'one')).toMatchObject({ state: 'changed', to: 'two', changedBy: 'agent' })
  expect(() => chose(t, 'three', { replaces: 'one' })).toThrow('D1 no longer stands: D2 does')
  const both = asked(asked(chose(NONE, 'one'), 'q1', { replaces: 'one' }), 'q2', { replaces: 'one' })
  expect(by(both, 'q1').over).toEqual({ id: 'one', words: 1 })
  const first = answer(both, 'q1', 'A', 1)
  // The other was asked over what stood then: asked again over what does now, and only then does its answer replace that.
  expect(staleOf(first, 'q2')).toContain('D2')
  expect(() => answer(first, 'q2', 'B', 2)).toThrow('D2')
  const done = answer(askAgain(first, 'q2'), 'q2', 'B', 2)
  expect(done.decisions.filter((d) => d.state === 'decided').map((d) => d.id)).toEqual(['q2'])
  expect(currentDecision(done.decisions, by(done, 'one')).id).toBe('q2')
  // So where the user changed it themselves meanwhile, where it was reworded, and where it was taken back.
  const mine = change(both, 'mine', ['one'], 'C', 1)
  expect(answer(askAgain(mine, 'q1'), 'q1', 'A', 2).decisions.filter((d) => d.state === 'decided').map((d) => d.id)).toEqual(['q1'])
  expect(staleOf(fix(both, 'one', { choice: 'Other words' }), 'q1')).toContain('Other words')
  const gone = askAgain(takeBack(both, 'one', 'No need'), 'q1')
  expect(by(gone, 'q1').over).toBeUndefined()
  expect(answer(gone, 'q1', 'A', 2).decisions.map((d) => [d.id, d.state])).toEqual([['one', 'changed'], ['q1', 'decided'], ['q2', 'asked']])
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
  expect(() => prepare(asked(NONE, 'q'), 'c', { ...given, ids: ['q'] }, 1)).toThrow('is a question')
})

it('keeps a go-ahead one through every way it’s changed, and changes no rule together with one', () => {
  const held = answer(asked(chose(NONE, 'rule'), 'push', { once: true }), 'push', 'Hold', 5)
  expect(by(change(held, 'c', ['push'], 'push now', 6), 'c').once).toBe(true)
  expect(by(answer(asked(held, 'q', { replaces: 'push' }), 'q', 'Push', 6), 'q').once).toBe(true)
  expect(() => change(held, 'c', ['push', 'rule'], 'x', 6)).toThrow('one at a time')
  expect(standing(change(held, 'c', ['push'], 'push now', 6).decisions).map((d) => d.id)).toEqual(['rule'])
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
  const said = lineOf(made('q', { number: 4, by: 'user', choice: 'w'.repeat(900), answer: { text: 'Never on a Friday', at: 1, by: 'user' } }))
  expect(said.length).toBeLessThanOrEqual(STANDING.line)
  expect(said).toMatch(/^D4: w+… → Never on a Friday \[the user’s\]$/)
})

it('tells a new thread a bounded list: direction first, then the newest, no go-aheads, nothing that changed', () => {
  const notable = Array.from({ length: 20 }, (_, i) => made(`n${i}`, { number: i + 1 }))
  const direction = made('dir', { number: 40, weight: 'direction', at: 1 })
  const list = standing([...notable, direction, made('push', { once: true }), made('old', { state: 'changed' }), made('open', { state: 'asked' })])
  expect(list).toHaveLength(STANDING.most)
  expect(list.map((d) => d.id).slice(0, 3)).toEqual(['dir', 'n19', 'n18'])
  const long = Array.from({ length: 12 }, (_, i) => made(`l${i}`, { choice: 'x'.repeat(300) }))
  expect(standing(long).length).toBeLessThan(7)
  // One too long to fit is cut, not everything after it.
  expect(standing([made('huge', { weight: 'direction', choice: 'x'.repeat(3_000) }), made('short')]).map((d) => d.id)).toEqual(['huge', 'short'])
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

it('counts one as new until it’s been on screen, and again once reworded; Few shows direction and what’s asked', () => {
  const d = made('one')
  expect(isNew(d)).toBe(true)
  expect(isNew({ ...d, seen: 1 })).toBe(false)
  expect(isNew({ ...d, seen: 1, words: 2 })).toBe(true)
  expect(isNew({ ...d, by: 'user' })).toBe(false)
  expect([isShown(d, 'balanced'), isShown(d, 'few'), isShown({ ...d, weight: 'direction' }, 'few'), isShown({ ...d, state: 'asked' }, 'few')]).toEqual([true, false, true, true])
})
