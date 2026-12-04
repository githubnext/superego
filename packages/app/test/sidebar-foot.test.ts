// Superego's threads at the sidebar's foot (renderer/sidebar/foot-model.ts): how many fit (about 40% of the sidebar's
// height, never fewer than three), and which show unfolded (the first that fit, the one shown kept, "N more") and folded
// (only the one shown).
import { expect, it } from 'vitest'
import { testThread } from '../../sdk/src/testing.ts'
import { FOOT_LINE, footLines, footRoom } from '../src/renderer/sidebar/foot-model.ts'
import type { At, Line } from '../src/renderer/sidebar/model.ts'
import { withUnder } from '../src/renderer/sidebar/foot-model.ts'

const at = (id: string, machine = 'local'): At => ({ machine, thread: testThread({ id, title: id }) })
const ids = (list: readonly (At | Line)[]) => list.map((a) => 'depth' in a ? a.at.thread.id : a.thread.id)
const lines = (list: At[]) => list.map((a) => ({ at: a, depth: 0, lead: false, folded: false }))
const outside = ['a', 'b', 'c', 'd', 'e', 'f'].map((id) => at(id))

it('fits about 40% of the sidebar, and never fewer than three', () => {
  expect(footRoom(1000)).toBe(Math.floor(400 / FOOT_LINE))
  expect(footRoom(100)).toBe(3)
  expect(footRoom(0)).toBe(3)
  expect(footRoom(Number.NaN)).toBe(3)
})

it('unfolded, shows them all where they fit', () => {
  expect(footLines(outside, true, 6)).toEqual({ lines: lines(outside), more: 0 })
  expect(footLines([], true, 6)).toEqual({ lines: [], more: 0 })
})

it("unfolded, shows what fits with a line for how many more, the one shown kept in sight", () => {
  const { lines, more } = footLines(outside, true, 4)
  expect(ids(lines)).toEqual(['a', 'b', 'c'])
  expect(more).toBe(3)
  const kept = footLines(outside, true, 4, { machine: 'local', thread: 'f' })
  expect(ids(kept.lines)).toEqual(['a', 'b', 'c', 'f'])
  expect(kept.more).toBe(2)
  // Shown on another machine, it's another thread.
  expect(ids(footLines(outside, true, 4, { machine: 'box', thread: 'f' }).lines)).toEqual(['a', 'b', 'c'])
})

it('folded, shows only the one shown, if it is one of them', () => {
  expect(footLines(outside, false, 10)).toEqual({ lines: [], more: 0 })
  expect(ids(footLines(outside, false, 10, { machine: 'local', thread: 'd' }).lines)).toEqual(['d'])
  expect(footLines(outside, false, 10, { machine: 'local', thread: 'elsewhere' }).lines).toEqual([])
})

it('lists under each thread those it started, a step in, folded down to the one shown', () => {
  const [a, b] = outside
  const kid = { ...at('kid'), parent: 'local/a' }
  const grandkid = { ...at('grandkid'), parent: 'local/kid' }
  const under = new Map([['local/a', [kid]], ['local/kid', [grandkid]]])
  const open = footLines([a!, b!], true, 6, undefined, under)
  expect(open.lines.map((l) => [l.at.thread.id, l.depth])).toEqual([['a', 0], ['kid', 1], ['grandkid', 2], ['b', 0]])
  expect(open.more).toBe(0)
  // Folded, the one shown alone, even one a thread started.
  expect(ids(footLines([a!, b!], false, 6, { machine: 'local', thread: 'grandkid' }, under).lines)).toEqual(['grandkid'])
  // Its parent past what fits: the one shown after them, the parent still counted among the more.
  const past = footLines(outside, true, 3, { machine: 'local', thread: 'kid' }, new Map([['local/f', [kid]]]))
  expect(ids(past.lines)).toEqual(['a', 'b', 'kid'])
  expect(past.more).toBe(4)
  expect(ids(withUnder([a!, b!], under))).toEqual(['a', 'kid', 'grandkid', 'b'])
})
