// The board's graph (graph.ts) and its wires (metro.ts): what each lane is (landed worked out, titles, `after`'s
// default, gates, scheduled lanes), where its row goes and on which track, and the wires drawn as Metro b2 draws them:
// the mock's own plan, at the mock's own node positions, gives the mock's paths exactly.
import { describe, expect, it } from 'vitest'
import { graphOf, nodesOf, planOf, TRACKS, type GraphInput, type LiveLane } from '../graph.ts'
import { RING, wiresOf, type Placed } from '../metro.ts'
import type { Decision, Plan } from '../shared.ts'

const plan = (waves: Parameters<typeof planOf>[0]['waves'], more: Partial<Parameters<typeof planOf>[0]> = {}): Plan => planOf({ waves, ...more }, 1)
const input = (given: Partial<GraphInput>): GraphInput => ({ known: {}, live: [], reports: [], queued: [], decisions: [], ...given })
const decision = (id: string, about: string[], answer?: string): Decision => ({
  id, question: `${id}?`, options: [{ label: 'Yes' }, { label: 'No' }], about, at: 1, ...(answer ? { answer: { text: answer, at: 2, by: 'user' } } : {}),
})
const byRef = (nodes: ReturnType<typeof nodesOf>) => Object.fromEntries(nodes.map((n) => [n.ref, n]))

describe('the plan', () => {
  it('takes bare strings as lanes, and refuses what it can’t draw', () => {
    expect(plan([{ title: 'One', lanes: ['A', { ref: 'B', after: [] }] }]).waves[0]!.lanes).toEqual([{ ref: 'A' }, { ref: 'B', after: [] }])
    expect(() => plan([{ lanes: ['A', 'A'] }])).toThrow('"A" is in the plan twice')
    expect(() => plan([{ lanes: [{ ref: 'A', after: ['Z'] }] }])).toThrow(`"A" waits on "Z", which isn't a lane of the plan`)
    expect(() => plan([{ lanes: [{ ref: 'Bump', kind: 'scheduled' }] }])).toThrow('say when')
    expect(() => plan([{ lanes: [{ ref: 'Bump', when: 'later' }] }])).toThrow("isn't scheduled")
  })
})

describe('a lane', () => {
  it('waits on every lane of the wave before unless it says, by ref or by title', () => {
    const nodes = byRef(nodesOf(input({
      plan: plan([{ lanes: ['A', 'B'] }, { lanes: ['C', { ref: 'D', after: [] }, { ref: 'E', after: ['c'] }] }]),
    })))
    expect(nodes.A!.after).toEqual([])
    expect(nodes.C!.after).toEqual(['lane:A', 'lane:B'])
    expect(nodes.D!.after).toEqual([])
    expect(nodes.E!.after).toEqual(['lane:C'])
  })

  it('is landed once its thread is merged, its report says so, or the plan does; never planned once it’s in', () => {
    const live: LiveLane[] = [
      { id: '11', title: 'Merged, at rest', state: 'ready', merged: true },
      { id: '12', title: 'Not merged', state: 'ready', merged: false },
      { id: '13', title: 'Merged, still checking', state: 'working', merged: true },
    ]
    const nodes = byRef(nodesOf(input({
      plan: plan([{ lanes: ['11', '12', '13', '21', '22', '23', '24', { ref: 'Before', landed: { sha: 'a6d7c0f4e5' } }, 'Later'] }]),
      live,
      reports: [
        { id: '21', title: 'Reported merged', at: 1, outcome: 'done', answer: '', branch: 'b', merged: true },
        { id: '22', title: 'Reported, no branch', at: 1, outcome: 'done', answer: '' },
      ],
      known: { '23': { title: 'Archived, merged', thread: true, archived: true, merged: true }, '24': { title: 'Archived, unmerged', thread: true, archived: true, merged: false } },
    })))
    expect(Object.fromEntries(Object.values(nodes).map((n) => [n.ref, n.state]))).toEqual({
      11: 'landed', 12: 'ready', 13: 'working', 21: 'landed', 22: 'landed', 23: 'landed', 24: 'dropped', Before: 'landed', Later: 'planned',
    })
    expect(nodes.Before!.sha).toBe('a6d7c0f4e5')
  })

  it("is named by its thread, archived ones too, never by a bare id; and is its thread's once started under its title", () => {
    const nodes = nodesOf(input({
      plan: plan([{ lanes: ['248567', '300', { ref: '301', title: 'Better name' }, 'Sound'] }]),
      known: { '248567': { title: 'Archived lanes keep their unread dot', thread: true, archived: true }, '300': { missing: true }, '301': { title: 'thread title', thread: true } },
      live: [{ id: '400', title: 'Sound', state: 'working' }],
    }))
    expect(nodes.map((n) => [n.ref, n.title, n.missing ?? false])).toEqual([
      ['248567', 'Archived lanes keep their unread dot', false],
      ['300', 'Thread 300', true],
      ['301', 'Better name', false],
      ['400', 'Sound', false],
    ])
    expect(nodes[3]).toMatchObject({ thread: '400', state: 'working' })
  })

  it('draws a decision on the gate it’s about, the answered one under its lane, and one about nothing above the graph', () => {
    const g = graphOf(input({
      plan: plan([{ lanes: ['Build'] }, { lanes: [{ ref: 'Push', kind: 'gate' }, { ref: 'Tag', kind: 'gate' }] }]),
      decisions: [decision('push', ['Push']), decision('build', ['build'], 'Per machine'), decision('loose', [])],
    }))
    const nodes = Object.fromEntries([...g.nodes.values()].map((n) => [n.ref, n]))
    expect(nodes.Push).toMatchObject({ mark: 'asks', decision: { id: 'push' } })
    expect(nodes.Tag).toMatchObject({ mark: 'gate', state: 'planned' })
    expect(nodes.Build!.decided?.id).toBe('build')
    expect(g.loose.map((d) => d.id)).toEqual(['loose'])
  })

  it('scheduled: its condition and next check, on a track of its own merging dotted into what waits on it', () => {
    const g = graphOf(input({
      plan: plan([{ lanes: [{ ref: 'Bump', kind: 'scheduled', when: 'when the mirror has 7.1.2' }] }, { lanes: [{ ref: 'Push', kind: 'gate' }] }]),
      known: { Bump: { next: 1_000, schedule: 'Bump' } },
    }))
    const bump = g.nodes.get('lane:Bump')!
    expect(bump).toMatchObject({ state: 'scheduled', when: 'when the mirror has 7.1.2', next: 1_000 })
    expect(g.rows.find((r) => r.key === 'lane:Bump')?.track).toBe(1)
    expect(g.edges.filter((e) => e.from === 'lane:Bump' || e.to === 'lane:Bump')).toEqual([{ from: 'lane:Bump', to: 'lane:Push', kind: 'soft', shape: 'merge' }])
  })
})

/** Metro b2's plan (the mock's), as the lead would plan it now. */
const MOCK = input({
  plan: plan([
    { title: 'Foundations', lanes: [
      { ref: 'Leads per machine + draft', landed: { sha: 'a6d7c0f4' } }, { ref: 'Unread rows + foot', landed: { sha: 'e5ac9b73' } }, { ref: 'Edit project', landed: { sha: 'f301c689' } },
    ] },
    { title: 'Wave 2', lanes: ['101', '102', '103', '248567'] },
    { title: 'Review', lanes: [
      { ref: 'cross-spawn 7.0.6 → 7.1.2', kind: 'scheduled', when: 'when the mirror has 7.1.2', after: [] },
      { ref: 'Review of waves 1 and 2', after: ['102', '248567', 'Leads per machine + draft', 'Unread rows + foot', 'Edit project'] },
    ] },
    { title: 'Ship', lanes: [
      { ref: 'Push main + update machines', kind: 'gate', after: ['Review of waves 1 and 2', '103', 'cross-spawn 7.0.6 → 7.1.2'] },
      { ref: '0.9.0 release notes', kind: 'step' },
    ] },
  ]),
  known: { 101: { title: 'Rows for several leads', thread: true, archived: true, merged: true } },
  live: [
    { id: '102', title: 'The lead draft’s screen and opening', state: 'working' },
    { id: '103', title: 'Profile switching', state: 'asks' },
    { id: '248567', title: 'Archived lanes keep their unread dot', state: 'ready', merged: false },
  ],
  decisions: [decision('push', ['Push main + update machines']), decision('draft', ['102'], 'Per machine')],
})

describe('the graph', () => {
  it('lays out Metro b2: landed on main, Now, lanes merging into earlier lanes on the inner tracks, then the plan', () => {
    const g = graphOf(MOCK)
    expect(g.rows.map((r) => [r.key, r.track])).toEqual([
      ['wave:0', 0], ['lane:101', 0], ['now', 0],
      ['lane:102', 1], ['lane:248567', 2], ['lane:103', 3], ['lane:cross-spawn 7.0.6 → 7.1.2', 4],
      ['lane:Review of waves 1 and 2', 0], ['lane:Push main + update machines', 0], ['lane:0.9.0 release notes', 0],
    ])
    expect(g.edges).toEqual([
      { from: 'wave:0', to: 'now', kind: 'past', shape: 'main' },
      { from: 'now', to: 'lane:102', kind: 'live', shape: 'branch' },
      { from: 'lane:102', to: 'lane:Review of waves 1 and 2', kind: 'next', shape: 'merge' },
      { from: 'now', to: 'lane:248567', kind: 'past', shape: 'branch' },
      { from: 'lane:248567', to: 'lane:Review of waves 1 and 2', kind: 'next', shape: 'merge' },
      { from: 'now', to: 'lane:103', kind: 'ask', shape: 'branch' },
      { from: 'lane:103', to: 'lane:Push main + update machines', kind: 'next', shape: 'merge' },
      { from: 'lane:cross-spawn 7.0.6 → 7.1.2', to: 'lane:Push main + update machines', kind: 'soft', shape: 'merge' },
      { from: 'now', to: 'lane:Review of waves 1 and 2', kind: 'next', shape: 'main' },
      { from: 'lane:Review of waves 1 and 2', to: 'lane:Push main + update machines', kind: 'next', shape: 'main' },
      { from: 'lane:Push main + update machines', to: 'lane:0.9.0 release notes', kind: 'next', shape: 'main' },
    ])
  })

  it(`keeps ${TRACKS} tracks at most: the least urgent lanes fold into a row on the last, opened in place`, () => {
    const live: LiveLane[] = ['working', 'ready', 'asks', 'working', 'ready', 'stalled'].map((state, i) => ({ id: `${50 + i}`, title: `L${i}`, state: state as LiveLane['state'] }))
    const folded = graphOf(input({ plan: plan([{ lanes: live.map((l) => l.id) }, { lanes: ['Review'] }]), live }))
    const tracks = (g: typeof folded) => g.rows.filter((r) => r.track > 0).map((r) => [r.key, r.track])
    // What needs the user and what works keep their tracks; the two at rest fold.
    expect(tracks(folded)).toEqual([['lane:52', 1], ['lane:55', 2], ['lane:50', 3], ['more', 4]])
    expect(folded.rows.find((r) => r.type === 'more')).toMatchObject({ wave: 0, nodes: [{ ref: '51' }, { ref: '53' }, { ref: '54' }] })
    const opened = graphOf(input({ plan: plan([{ lanes: live.map((l) => l.id) }, { lanes: ['Review'] }]), live }), { more: true })
    expect(tracks(opened)).toEqual([['lane:52', 1], ['lane:55', 2], ['lane:50', 3], ['more', 4], ['lane:51', 4], ['lane:53', 4], ['lane:54', 4]])
    expect(opened.edges.filter((e) => e.shape === 'rail' || e.from === 'lane:54')).toEqual([
      { from: 'more', to: 'lane:51', kind: 'past', shape: 'rail' },
      { from: 'lane:51', to: 'lane:53', kind: 'live', shape: 'rail' },
      { from: 'lane:53', to: 'lane:54', kind: 'past', shape: 'rail' },
      { from: 'lane:54', to: 'lane:Review', kind: 'next', shape: 'merge' },
    ])
  })
})

describe('the wires', () => {
  // The mock's node centres (index.html?v=b2&w=520), by its rows: as board.tsx places them, on whole pixels.
  const at = new Map<string, Placed>(Object.entries({
    'wave:0': [14, 14, 'landed'], 'lane:101': [14, 45, 'landed'], now: [14, 96, 'now'], 'lane:102': [27, 128, 'working'],
    'lane:103': [53, 195, 'asks'], 'lane:248567': [40, 316, 'ready'], 'lane:cross-spawn 7.0.6 → 7.1.2': [66, 364, 'scheduled'],
    'lane:Review of waves 1 and 2': [14, 413, 'planned'], 'lane:Push main + update machines': [14, 462, 'asks'], 'lane:0.9.0 release notes': [14, 541, 'planned'],
  } as Record<string, [number, number, keyof typeof RING]>).map(([key, [x, y, mark]]) => [key, { x, y, r: RING[mark] }]))

  it('draws what Metro b2 draws, to the pixel', () => {
    const wires = wiresOf(graphOf(MOCK).edges, at, 492)
    const drawn = Object.fromEntries(wires.map((w) => [w.d, w]))
    // The mock's paths (its wireB2), with their dashes.
    const mock: [string, string, string?, number?][] = [
      ['rule', 'M14 96H492'],
      ['past', 'M14 14V96'],
      ['next', 'M14 96V413', '4 4', -5.5],
      ['next', 'M14 413V462', '4 3.2', -3.5],
      ['next', 'M14 462V541', '4 4.25', -5.5],
      ['next', 'M27 128V381C27 393 19 400 14 413', '4 4.08503', -5.5],
      ['next', 'M40 316V381C40 393 27 408 14 413', '4 4.14676', -3],
      ['next', 'M53 195V430C53 442 19 449 14 462', '4 3.99722', -5.5],
      ['soft', 'M66 364V430C66 442 27 457 14 462', '0 6.09476', -6.5],
      ['past', 'M14 96C24 106 40 116 40 128V316'],
      ['ask', 'M14 96C27 101 53 116 53 128V195'],
      ['live', 'M14 96C19 109 27 116 27 128V128'],
    ]
    expect(wires).toHaveLength(mock.length)
    for (const [kind, d, dash, offset] of mock) {
      const wire = drawn[d]
      expect(wire, d).toBeDefined()
      expect(wire!.kind).toBe(kind)
      if (!dash) { expect(wire!.dash).toBeUndefined(); continue }
      const [on, gap] = dash.split(' ').map(Number)
      const [ours, oursGap] = wire!.dash!.split(' ').map(Number)
      expect(ours).toBe(on)
      expect(oursGap).toBeCloseTo(gap!, 2)
      expect(wire!.offset).toBeCloseTo(offset!, 3)
    }
  })

  it('puts every point on whole pixels, and fits each dashed wire to whole dashes between its rings', () => {
    for (const wire of wiresOf(graphOf(MOCK).edges, at, 492)) {
      for (const n of wire.d.match(/-?\d+(\.\d+)?/g)!) expect(Number.isInteger(Number(n)), `${wire.d}: ${n}`).toBe(true)
    }
    // Main, Now to the review: 317px less both rings, in 4px dashes and even gaps.
    const main = wiresOf(graphOf(MOCK).edges, at, 492).find((w) => w.d === 'M14 96V413')!
    const [dash, gap] = main.dash!.split(' ').map(Number)
    const span = 317 - RING.now - RING.planned
    const n = Math.round((span + 4) / 8)
    expect(n * dash! + (n - 1) * gap!).toBeCloseTo(span, 6)
  })
})
