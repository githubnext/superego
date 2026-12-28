// The board's graph (graph.ts) and its wires (metro.ts): what each lane is (landed worked out, titles, `after`'s
// default, gates, scheduled lanes), where its row goes and on which track, and the wires drawn as Metro b2 draws them:
// the mock's own plan, at the mock's own node positions, gives the mock's paths exactly.
import { describe, expect, it } from 'vitest'
import { graphOf, nodesOf, planDone, planOf, storedPlan, TRACKS, withReviews, type GraphInput, type LiveLane } from '../graph.ts'
import { layoutOf, MAIN_X, RING, wiresOf, type Placed } from '../metro.ts'
import type { DrawnAsk, Known, LaneReview, Plan } from '../shared.ts'

const plan = (waves: Parameters<typeof planOf>[0]['waves'], more: Partial<Parameters<typeof planOf>[0]> = {}): Plan => planOf({ waves, ...more }, 1)
const input = (given: Partial<GraphInput>): GraphInput => ({ known: {}, live: [], reports: [], queued: [], asks: [], ...given })
const asked = (id: string, about: string[], answer?: string): DrawnAsk => ({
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

  it('refuses a lane waiting on a later one, a cycle, itself by its title, and names that name two lanes', () => {
    expect(() => plan([{ lanes: [{ ref: 'P', after: ['Q'] }] }, { lanes: ['Q'] }])).toThrow(`"P" waits on "Q", which comes after it in the plan`)
    expect(() => plan([{ lanes: [{ ref: 'X', after: ['Y'] }, { ref: 'Y', after: ['X'] }] }])).toThrow(`"X" waits on "Y", which comes after it`)
    expect(() => plan([{ lanes: [{ ref: '12', title: 'Fix', after: ['fix'] }] }])).toThrow('"12" waits on itself')
    // Its thread's title is a name of it too.
    expect(() => planOf({ waves: [{ lanes: [{ ref: '12', after: ['The fix'] }] }] }, 1, { 12: 'The fix' })).toThrow('"12" waits on itself')
    expect(() => plan([{ lanes: ['a', 'A'] }])).toThrow('"A" is in the plan twice')
    expect(() => plan([{ lanes: [{ ref: '1', title: 'Review' }, { ref: '2', title: 'review' }] }])).toThrow('"review" names both "1" and "2"')
    expect(() => planOf({ waves: [{ lanes: ['12', 'The fix'] }] }, 1, { 12: 'The Fix' })).toThrow('"The fix" names both "12" and "The fix"')
    // Waiting on an earlier lane of its own wave is fine.
    expect(plan([{ lanes: ['A', { ref: 'B', after: ['a'] }] }]).waves[0]!.lanes[1]).toEqual({ ref: 'B', after: ['a'] })
  })

  it('takes `landed: true`, or a commit', () => {
    expect(plan([{ lanes: [{ ref: 'Notes', landed: true }, { ref: 'Fix', landed: { sha: ' a6d7c0f4 ' } }] }]).waves[0]!.lanes)
      .toEqual([{ ref: 'Notes', landed: true }, { ref: 'Fix', landed: { sha: 'a6d7c0f4' } }])
    const nodes = byRef(nodesOf(input({ plan: plan([{ lanes: [{ ref: 'Notes', landed: true }] }]) })))
    expect(nodes.Notes).toMatchObject({ state: 'landed' })
    expect(nodes.Notes).not.toHaveProperty('sha')
  })
})

describe('a stored plan', () => {
  it('reads one of an older Lead: bare-string lanes, a step, `landed: {}`', () => {
    expect(storedPlan({ title: 'Old', at: 5, waves: [{ title: 'One', lanes: ['A', ' B '] }, { lanes: [{ ref: 'Notes', kind: 'step', landed: {} }, { ref: 'Fix', landed: { sha: 'a6d7' } }] }] })).toEqual({
      plan: { title: 'Old', at: 5, waves: [{ title: 'One', lanes: [{ ref: 'A' }, { ref: 'B' }] }, { lanes: [{ ref: 'Notes', landed: true }, { ref: 'Fix', landed: { sha: 'a6d7' } }] }] },
    })
    expect(storedPlan(undefined)).toEqual({})
  })

  it("is none, saying why, when it won't read as a plan; never throws", () => {
    for (const bad of ['plan', 3, [], { waves: 'nope' }, { waves: [{ lanes: [{}] }] }, { waves: [{ lanes: [null] }] }, { waves: [{}] }]) {
      const read = storedPlan(bad)
      expect(read.plan).toBeUndefined()
      expect(read.problem).toBeTruthy()
    }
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
      { id: '11', title: 'Merged, at rest', state: 'ready', work: true, merged: true },
      { id: '12', title: 'Not merged', state: 'ready', work: true, merged: false },
      { id: '13', title: 'Merged, still checking', state: 'working', work: true, merged: true },
    ]
    const nodes = byRef(nodesOf(input({
      plan: plan([{ lanes: ['11', '12', '13', '21', '23', { ref: 'Before', landed: { sha: 'a6d7c0f4e5' } }, 'Later'] }]),
      live,
      reports: [{ id: '21', title: 'Reported merged', at: 1, outcome: 'done', answer: '', branch: 'b', work: true, merged: true }],
      known: { '23': { title: 'Archived, merged', thread: true, archived: true, ended: 'done', work: true, merged: true } },
    })))
    expect(Object.fromEntries(Object.values(nodes).map((n) => [n.ref, n.state]))).toEqual({
      11: 'landed', 12: 'ready', 13: 'working', 21: 'landed', 23: 'landed', Before: 'landed', Later: 'planned',
    })
    expect(nodes.Before!.sha).toBe('a6d7c0f4e5')
    expect(nodes['12']!.toLand).toBe(true)
  })

  it('is never landed for being archived: done with nothing to land, dropped if it failed or its work is out, else just archived', () => {
    const archived = (more: Partial<Known>): Known => ({ title: 'x', thread: true, archived: true, ...more })
    const nodes = byRef(nodesOf(input({
      plan: plan([{ lanes: ['31', '32', '33', '34', '35', '36', '37', '38', '39', '40'] }]),
      known: {
        31: archived({}), // no worktree, how it ended can't be told
        32: archived({ ended: 'done', work: null }), // no worktree, it finished
        33: archived({ ended: 'done', work: false, merged: false }), // a worktree with no commits: a review
        34: archived({ ended: 'error', work: null }),
        35: archived({ ended: 'done', work: true, merged: false }),
        36: archived({ work: false, merged: false }),
      },
      reports: [
        { id: '37', title: 'Reported, no branch', at: 1, outcome: 'done', answer: '' },
        { id: '38', title: 'Reported, no commits', at: 1, outcome: 'done', answer: '', branch: 'b', work: false, merged: false },
        { id: '39', title: 'Failed', at: 1, outcome: 'error', answer: 'boom' },
      ],
      live: [
        { id: '40', title: 'A review at rest', state: 'ready', work: false, merged: false },
      ],
    })))
    expect(Object.fromEntries(Object.values(nodes).map((n) => [n.ref, n.state]))).toEqual({
      31: 'archived', 32: 'done', 33: 'done', 34: 'dropped', 35: 'dropped', 36: 'archived', 37: 'done', 38: 'done', 39: 'dropped', 40: 'ready',
    })
    // Nothing to land: done, not "to land".
    expect(nodes['40']!.toLand).toBeUndefined()
    expect(nodesOf(input({ live: [{ id: '41', title: 'No branch', state: 'ready', merged: null }] }))[0]!.toLand).toBeUndefined()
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

  it('draws a question on the gate it’s about, the answered one under its lane, and one about nothing above the graph', () => {
    const g = graphOf(input({
      plan: plan([{ lanes: ['Build'] }, { lanes: [{ ref: 'Push', kind: 'gate' }, { ref: 'Tag', kind: 'gate' }] }]),
      asks: [asked('push', ['Push']), asked('build', ['build'], 'Per machine'), asked('loose', [])],
    }))
    const nodes = Object.fromEntries([...g.nodes.values()].map((n) => [n.ref, n]))
    expect(nodes.Push).toMatchObject({ mark: 'asks', question: { id: 'push' } })
    expect(nodes.Tag).toMatchObject({ mark: 'gate', state: 'planned' })
    expect(nodes.Build!.answered?.id).toBe('build')
    expect(g.loose.map((d) => d.id)).toEqual(['loose'])
  })

  it('a gate: not asked yet, asking, then decided whatever the answer, asking again if asked again; passed once landed', () => {
    const gate = (asks: DrawnAsk[]) => graphOf(input({ plan: plan([{ lanes: ['Build'] }, { lanes: [{ ref: 'Push', kind: 'gate' }] }]), asks })).nodes.get('lane:Push')!
    expect(gate([])).toMatchObject({ state: 'planned', mark: 'gate' })
    expect(gate([asked('push', ['Push'])])).toMatchObject({ state: 'planned', mark: 'asks' })
    for (const answer of ['Push + update', 'Hold']) {
      const decided = gate([asked('push', ['push'], answer)])
      expect(decided).toMatchObject({ state: 'planned', mark: 'decided', answered: { answer: { text: answer } } })
      expect(decided.question).toBeUndefined()
    }
    // Still waited on until the plan says it's through.
    const passed = graphOf(input({ plan: plan([{ lanes: ['Build'] }, { lanes: [{ ref: 'Push', kind: 'gate', landed: true }] }]), asks: [asked('push', ['Push'], 'Push')] })).nodes.get('lane:Push')!
    expect(passed).toMatchObject({ state: 'landed', mark: 'landed' })
    expect(gate([asked('push', ['Push'], 'Not yet'), asked('again', ['Push'])])).toMatchObject({ state: 'planned', mark: 'asks', question: { id: 'again' } })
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
      '0.9.0 release notes',
    ] },
  ]),
  known: { 101: { title: 'Rows for several leads', thread: true, archived: true, merged: true } },
  live: [
    { id: '102', title: 'The lead draft’s screen and opening', state: 'working' },
    { id: '103', title: 'Profile switching', state: 'asks' },
    { id: '248567', title: 'Archived lanes keep their unread dot', state: 'ready', merged: false },
  ],
  asks: [asked('push', ['Push main + update machines']), asked('draft', ['102'], 'Per machine')],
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

  it(`keeps live lanes on tracks of their own past ${TRACKS}: only lanes at rest or queued fold, into a row on the last, opened in place`, () => {
    const live: LiveLane[] = ['working', 'ready', 'asks', 'working', 'ready', 'stalled'].map((state, i) => ({ id: `${50 + i}`, title: `L${i}`, state: state as LiveLane['state'] }))
    const at = input({ plan: plan([{ lanes: live.map((l) => l.id) }, { lanes: ['Review'] }]), live })
    const folded = graphOf(at)
    const tracks = (g: typeof folded) => g.rows.filter((r) => r.track > 0).map((r) => [r.key, r.track])
    // What needs the user and what works keep their tracks, past five; the two at rest fold.
    expect(tracks(folded)).toEqual([['lane:52', 1], ['lane:55', 2], ['lane:50', 3], ['lane:53', 4], ['more', 5]])
    expect(folded.rows.find((r) => r.type === 'more')).toMatchObject({ wave: 0, nodes: [{ ref: '51' }, { ref: '54' }] })
    const opened = graphOf(at, { more: true })
    expect(tracks(opened)).toEqual([['lane:52', 1], ['lane:55', 2], ['lane:50', 3], ['lane:53', 4], ['more', 5], ['lane:51', 5], ['lane:54', 5]])
    expect(opened.edges.filter((e) => e.shape === 'rail' || e.from === 'lane:54')).toEqual([
      { from: 'more', to: 'lane:51', kind: 'past', shape: 'rail' },
      { from: 'lane:51', to: 'lane:54', kind: 'past', shape: 'rail' },
      { from: 'lane:54', to: 'lane:Review', kind: 'next', shape: 'merge' },
    ])
  })

  it('never folds a lane at work, however many: eight working, eight tracks', () => {
    const live: LiveLane[] = Array.from({ length: 8 }, (_, i) => ({ id: `${70 + i}`, title: `L${i}`, state: i % 3 ? 'working' : i % 2 ? 'failed' : 'stalled' }))
    const g = graphOf(input({ plan: plan([{ lanes: live.map((l) => l.id) }, { lanes: ['Review'] }]), live, queued: [{ id: 'q1', title: 'Q1', at: 1 }, { id: 'q2', title: 'Q2', at: 2 }] }))
    expect(g.rows.filter((r) => r.type === 'node' && r.track > 0)).toHaveLength(8)
    expect(g.rows.find((r) => r.type === 'more')).toMatchObject({ track: 9, nodes: [{ ref: 'q1' }, { ref: 'q2' }] })
    // One lane past the room: drawn, rather than a "+1 more" in its place.
    const one = graphOf(input({ live: [...live.slice(0, 4), { id: '79', title: 'At rest', state: 'ready' }] }))
    expect(one.rows.some((r) => r.type === 'more')).toBe(false)
    expect(one.rows.filter((r) => r.type === 'node' && r.track > 0)).toHaveLength(5)
  })
})

describe('the layout across', () => {
  it('puts every row\'s text in one column, clear of the outer track: history, Now, the lanes and the plan alike', () => {
    const g = graphOf(MOCK)
    const { tracks, col, gutter, beforeMerge } = layoutOf(g.rows, g.edges)
    expect(tracks).toBe(4)
    expect([0, 1, 2, 3, 4].map(col)).toEqual([MAIN_X, MAIN_X + 16, MAIN_X + 32, MAIN_X + 48, MAIN_X + 64])
    expect(gutter).toBe(col(4) + 20)
    expect(beforeMerge?.key).toBe('lane:cross-spawn 7.0.6 → 7.1.2')
  })

  it('packs tracks closer from five, and keeps main\'s gutter with no lane at work', () => {
    const crowded = graphOf(input({
      plan: plan([{ lanes: ['50', '51', '52', '53', '54'] }, { lanes: ['Review'] }]),
      live: ['50', '51', '52', '53', '54'].map((id) => ({ id, title: id, state: 'working' as const })),
    }))
    const wide = layoutOf(crowded.rows, crowded.edges)
    expect(wide.tracks).toBe(5)
    expect(wide.col(5) - wide.col(4)).toBe(13)
    const idle = graphOf(input({ plan: plan([{ lanes: ['Review'] }]) }))
    expect(layoutOf(idle.rows, idle.edges)).toMatchObject({ tracks: 0, gutter: MAIN_X + 20, beforeMerge: undefined })
  })
})

describe('nothing asking is out of sight', () => {
  it('never folds a landed wave with a decision on it', () => {
    const g = graphOf(input({
      plan: plan([{ lanes: [{ ref: 'A', landed: true }, { ref: 'B', landed: true }] }, { lanes: ['C'] }]),
      asks: [asked('push', ['A'])],
    }))
    expect(g.rows.map((r) => r.key)).toEqual(['lane:A', 'lane:B', 'now', 'lane:C'])
    expect(g.nodes.get('lane:A')).toMatchObject({ mark: 'asks', question: { id: 'push' } })
    expect(g.loose).toEqual([])
  })

  it('keeps every lane asking or with a decision on its track; a decision on a lane at rest folded away is drawn above the graph', () => {
    // Three asking, three working, the lead's decision on the last working one: none folds.
    const live: LiveLane[] = ['asks', 'asks', 'asks', 'working', 'working', 'working'].map((state, i) => ({ id: `${60 + i}`, title: `L${i}`, state: state as LiveLane['state'] }))
    const at = input({ plan: plan([{ lanes: live.map((l) => l.id) }, { lanes: ['Review'] }]), live, asks: [asked('six', ['65'])] })
    const g = graphOf(at)
    expect(g.nodes.get('lane:65')).toMatchObject({ mark: 'asks' })
    expect(g.rows.some((r) => r.type === 'more')).toBe(false)
    expect(g.rows.filter((r) => r.track > 0).map((r) => r.key)).toEqual(['lane:60', 'lane:61', 'lane:62', 'lane:65', 'lane:63', 'lane:64'])
    expect(g.loose).toEqual([])
    // A lane at rest asks nothing of its own: a decision about it is drawn on it once it shows, above the graph till then.
    const resting: LiveLane[] = ['working', 'working', 'working', 'working', 'ready', 'ready'].map((state, i) => ({ id: `${80 + i}`, title: `R${i}`, state: state as LiveLane['state'] }))
    const rest = input({ plan: plan([{ lanes: resting.map((l) => l.id) }]), live: resting, asks: [asked('land', ['85'], undefined)] })
    // It has a decision on it, so it's no longer only at rest: it keeps a track.
    expect(graphOf(rest).nodes.get('lane:85')).toMatchObject({ mark: 'asks' })
    expect(graphOf(rest).loose).toEqual([])
  })

  it('merges a lane at work that another at work waits on where that one merges, beside it', () => {
    const g = graphOf(input({
      plan: plan([{ lanes: ['1'] }, { lanes: ['2'] }, { lanes: ['Rev'] }]),
      live: [{ id: '1', title: 'One', state: 'ready', work: true, merged: false }, { id: '2', title: 'Two', state: 'working' }],
    }))
    expect(g.rows.map((r) => [r.key, r.track])).toEqual([['now', 0], ['lane:2', 1], ['lane:1', 2], ['lane:Rev', 0]])
    expect(g.edges.filter((e) => e.shape === 'merge')).toEqual([
      { from: 'lane:2', to: 'lane:Rev', kind: 'next', shape: 'merge' },
      { from: 'lane:1', to: 'lane:Rev', kind: 'next', shape: 'merge' },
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
    const wires = wiresOf(graphOf(MOCK).edges, at)
    const drawn = Object.fromEntries(wires.map((w) => [w.d, w]))
    // The mock's paths (its wireB2), with their dashes.
    const mock: [string, string, string?, number?][] = [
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

  it('turns over 48px at both ends of a parallel run, but stays compact for one track', () => {
    const positions = new Map<string, Placed>([
      ['now', { x: 18, y: 16, r: RING.now }], ['a', { x: 34, y: 76, r: RING.working }],
      ['b', { x: 50, y: 146, r: RING.ready }], ['end', { x: 18, y: 206, r: RING.planned }],
    ])
    const edges = ['a', 'b'].flatMap((lane) => [
      { from: 'now', to: lane, kind: 'live' as const, shape: 'branch' as const },
      { from: lane, to: 'end', kind: 'next' as const, shape: 'merge' as const },
    ])
    expect(wiresOf(edges, positions).map((w) => w.d)).toEqual([
      'M18 16C25 36 34 46 34 64V76', 'M34 76V158C34 176 25 186 18 206',
      'M18 16C38 23 50 46 50 64V146', 'M50 146V158C50 176 38 199 18 206',
    ])
    positions.set('a', { x: 34, y: 55, r: RING.working })
    expect(wiresOf(edges.slice(0, 2), positions)[0]!.d).toBe('M18 16C28 26 34 36 34 48V55')
  })

  it('draws no dashed wire between rings too close for a dash, and never a negative gap', () => {
    const near = new Map<string, Placed>([['now', { x: 14, y: 10, r: RING.now }], ['a', { x: 14, y: 19, r: RING.planned }], ['b', { x: 14, y: 32, r: RING.planned }]])
    const wires = wiresOf([{ from: 'now', to: 'a', kind: 'next', shape: 'main' }, { from: 'a', to: 'b', kind: 'next', shape: 'main' }], near)
    expect(wires.map((w) => w.d)).toEqual(['M14 19V32'])
    for (const w of wires) if (w.dash) expect(Number(w.dash.split(' ')[1])).toBeGreaterThanOrEqual(0)
  })

  it('stops three or more merges into one node a dash short of its ring', () => {
    const three = new Map<string, Placed>([
      ['now', { x: 14, y: 10, r: RING.now }], ['a', { x: 27, y: 40, r: RING.working }], ['b', { x: 40, y: 60, r: RING.working }],
      ['c', { x: 53, y: 80, r: RING.working }], ['t', { x: 14, y: 160, r: RING.planned }],
    ])
    const edges = ['a', 'b', 'c'].map((from) => ({ from, to: 't', kind: 'next' as const, shape: 'merge' as const }))
    const two = wiresOf(edges.slice(0, 2), three).find((w) => w.d.startsWith('M27'))!
    const all = wiresOf(edges, three).filter((w) => w.kind === 'next')
    expect(all).toHaveLength(3)
    for (const w of all) {
      // Its dashes end a dash short of the ring: the fitted run is 4px shorter.
      const [dash, gap] = w.dash!.split(' ').map(Number)
      expect(dash).toBe(4)
      expect(gap).toBeGreaterThanOrEqual(0)
    }
    // Two merging fit right up to the ring.
    expect(two.dash).toBeDefined()
    const a3 = all.find((w) => w.d.startsWith('M27'))!
    expect(a3.dash).not.toBe(two.dash)
  })

  it('puts every point on whole pixels, and fits each dashed wire to whole dashes between its rings', () => {
    for (const wire of wiresOf(graphOf(MOCK).edges, at)) {
      for (const n of wire.d.match(/-?\d+(\.\d+)?/g)!) expect(Number.isInteger(Number(n)), `${wire.d}: ${n}`).toBe(true)
    }
    // Main, Now to the review: 317px less both rings, in 4px dashes and even gaps.
    const main = wiresOf(graphOf(MOCK).edges, at).find((w) => w.d === 'M14 96V413')!
    const [dash, gap] = main.dash!.split(' ').map(Number)
    const span = 317 - RING.now - RING.planned
    const n = Math.round((span + 4) / 8)
    expect(n * dash! + (n - 1) * gap!).toBeCloseTo(span, 6)
  })
})

describe('a lane bound to a review', () => {
  const review = (more: Partial<LaneReview> = {}): LaneReview => ({
    provider: 'github', key: 'github.com/acme/app#12', repo: 'acme/app', number: 12, url: 'https://github.com/acme/app/pull/12', bound: 'branch',
    state: 'open', checks: 'pending', failing: 0, review: 'required', ...more,
  })
  const ready: LiveLane = { id: '7', title: 'Fix', state: 'ready', work: true, merged: false }
  const one = (given: Partial<GraphInput>) => byRef(nodesOf(input({ plan: plan([{ lanes: ['7'] }, { lanes: [{ ref: 'Next', after: ['7'] }] }]), ...given })))

  it('isn\'t landed while open or approved, nor offered Land: its review replaces it', () => {
    for (const r of [review(), review({ review: 'approved', checks: 'passing' }), review({ state: 'draft' })]) {
      const nodes = one({ live: [ready], reviews: { 7: r } })
      expect(nodes['7']).toMatchObject({ state: 'ready', review: r })
      expect(nodes['7']).not.toHaveProperty('toLand')
    }
    // Unbound, the same lane is to land.
    expect(one({ live: [ready] })['7']).toMatchObject({ toLand: true })
  })

  it('lands once its merge into its base is confirmed, squash merges too, and stays landed archived', () => {
    const landed = review({ state: 'merged', landed: { base: 'main', head: 'abc', at: 2 } })
    expect(one({ live: [ready], reviews: { 7: landed } })['7']).toMatchObject({ state: 'landed' })
    // Its worktree as git sees it (a squash merge: not merged) doesn't matter: its review's merge does.
    expect(one({ live: [{ ...ready, merged: false }], reviews: { 7: landed } })['7']!.state).toBe('landed')
    expect(one({ known: { 7: { thread: true, archived: true, work: true, merged: false } }, reviews: { 7: landed } })['7']!.state).toBe('landed')
    // Merged but not confirmed yet, or into another base: not landed.
    expect(one({ live: [ready], reviews: { 7: review({ state: 'merged' }) } })['7']!.state).toBe('ready')
    expect(one({ live: [ready], reviews: { 7: review({ state: 'merged', elsewhere: 'release' }) } })['7']!.state).toBe('ready')
  })

  it('is never landed by the plan saying so, nor by its branch merged, nor when closed', () => {
    const planned = plan([{ lanes: [{ ref: '7', landed: true }] }])
    expect(byRef(nodesOf(input({ plan: planned, live: [ready], reviews: { 7: review() } })))['7']!.state).toBe('ready')
    expect(byRef(nodesOf(input({ plan: planned, known: { 7: { thread: true, archived: true, work: true } }, reviews: { 7: review() } })))['7']!.state).toBe('archived')
    expect(one({ live: [{ ...ready, merged: true }], reviews: { 7: review() } })['7']!.state).toBe('ready')
    // Closed without merging: dropped once archived, never landed, and what waits on it still waits.
    const closed = one({ known: { 7: { thread: true, archived: true, work: true, merged: true } }, reviews: { 7: review({ state: 'closed' }) } })
    expect(closed['7']!.state).toBe('dropped')
    expect(closed.Next!.state).toBe('planned')
  })

  it('keeps newer work its merged review left out in view: the lane live, its row never folded or hidden', () => {
    const newer = review({ state: 'merged', landed: { base: 'main', head: 'abc', at: 2 }, newer: true })
    expect(one({ live: [{ ...ready, state: 'working' }], reviews: { 7: newer } })['7']!.state).toBe('working')
    expect(one({ live: [ready], reviews: { 7: newer } })['7']!.state).toBe('ready')
    // Archived with it: landed, but kept in view when the rest of its wave folds or past rows are hidden.
    const g = graphOf(input({
      plan: plan([{ lanes: ['7', '8'] }]),
      known: { 7: { thread: true, archived: true, work: true }, 8: { thread: true, archived: true, work: true, merged: true } },
      reviews: { 7: newer },
    }), { hidePast: true })
    expect(g.rows.map((r) => r.key)).toEqual(['lane:7', 'now'])
  })

  it('keeps its review across plans that leave it out, by ref or by its thread\'s title', () => {
    const before = planOf({ waves: [{ lanes: [{ ref: 'Fix', review: 'acme/app#12', base: 'release' }, 'Docs'] }] }, 1)
    expect(withReviews(planOf({ waves: [{ lanes: ['Fix', 'Docs'] }] }, 2), before)).toMatchObject({ plan: { waves: [{ lanes: [{ ref: 'Fix', review: 'acme/app#12', base: 'release' }, { ref: 'Docs' }] }] }, kept: ['Fix'] })
    // Started since: planned by its thread's id, its thread titled as the plan named it.
    expect(withReviews(planOf({ waves: [{ lanes: ['7'] }] }, 2, { 7: 'Fix' }), before, { 7: 'Fix' }).plan.waves[0]!.lanes[0]).toEqual({ ref: '7', review: 'acme/app#12', base: 'release' })
    // Given anew: the new one.
    expect(withReviews(planOf({ waves: [{ lanes: [{ ref: 'Fix', review: '#13' }] }] }, 2), before).plan.waves[0]!.lanes[0]).toEqual({ ref: 'Fix', review: '#13' })
    expect(() => planOf({ waves: [{ lanes: [{ ref: 'Fix', review: 'the big one' }] }] }, 1)).toThrow('names no pull request or Change')
    expect(storedPlan({ waves: [{ lanes: [{ ref: 'Fix', review: 'acme/app#12', base: 'release' }] }] }).plan!.waves[0]!.lanes[0]).toEqual({ ref: 'Fix', review: 'acme/app#12', base: 'release' })
    // Unbound ('none'): valid, and kept so; a base alone too.
    const unbound = planOf({ waves: [{ lanes: [{ ref: '7', review: 'none' }, { ref: '8', base: 'develop' }] }] }, 3)
    expect(withReviews(planOf({ waves: [{ lanes: ['7', '8'] }] }, 4), unbound).plan.waves[0]!.lanes).toEqual([{ ref: '7', review: 'none' }, { ref: '8', base: 'develop' }])
  })

  it("never takes another lane's review by title: planned by its thread, or a title two lanes share", () => {
    // Planned before by its thread's id: a lane of the same title isn't it.
    const byThread = planOf({ waves: [{ lanes: [{ ref: '7', review: 'acme/app#12' }] }] }, 1)
    expect(withReviews(planOf({ waves: [{ lanes: ['8'] }] }, 2, { 8: '7' }), byThread, { 8: '7' }).kept).toEqual([])
    // Two lanes titled "Fix CI" now (a plan stored so; board_plan refuses one): neither takes the one planned by that title.
    const titled = planOf({ waves: [{ lanes: [{ ref: 'Fix CI', review: 'acme/app#12' }] }] }, 1)
    expect(withReviews({ waves: [{ lanes: [{ ref: '7' }, { ref: '8' }] }], at: 2 }, titled, { 7: 'Fix CI', 8: 'Fix CI' }).kept).toEqual([])
    // One: it does.
    expect(withReviews(planOf({ waves: [{ lanes: ['7'] }] }, 2, { 7: 'Fix CI' }), titled, { 7: 'Fix CI' }).kept).toEqual(['7'])
  })

  it('keeps a taken landed lane out of folded waves, hidden past, and finished plans', () => {
    const p = plan([{ lanes: ['7', '8'] }])
    const base = input({ plan: p, live: [
      { id: '7', title: 'Lane A', state: 'ready', work: true, merged: true, taken: true },
      { id: '8', title: 'Lane B', state: 'ready', work: true, merged: true },
    ] })
    expect(graphOf(base, { hidePast: true }).rows.map((r) => r.key)).toEqual(['lane:7', 'now'])
    expect(graphOf(base).rows.some((r) => r.type === 'wave')).toBe(false)
    expect(planDone(p, [...graphOf(base).nodes.values()])).toBe(false)
  })
})
