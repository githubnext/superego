// The pane row's arithmetic: column widths kept, scrolled and stacked, and which pane a stack shows.
import { describe, expect, it } from 'vitest'
import { arranged, columnShares, DEFAULT_SHARE, dropIndex, endShare, frontOf, GAP, keepInWindow, keptWidths, MIN_COLUMN, moved, PANE_WIDTH, placeAmong, roomFor, scrollWidths, slideOf, SNAP, stackWidths, thumbAt, windowFactor } from '../src/renderer/pane-layout.ts'

describe('widths kept with the thread', () => {
  // A window 1400 wide, its row (the sidebar beside) leaving the columns 1000 between them.
  const windowWidth = 1400
  const room = 1000

  it('takes each kept width as a factor of the window, the rest their defaults and the last what the others leave', () => {
    const shares = columnShares([{ width: 0.3 }, {}, {}], 2, windowWidth, room)
    expect(shares).toEqual([0.42, PANE_WIDTH / room, undefined])
    expect(scrollWidths(room, shares)).toEqual([420, PANE_WIDTH, MIN_COLUMN])
  })

  it('opens a pane PANE_WIDTH wide, the last one too, the row\'s ground past it', () => {
    // A wide window: the thread half of a room of 2000, a pane beside it 760, not the 1000 left.
    expect(PANE_WIDTH).toBe(760)
    const shares = columnShares([{}, {}], 1, 2400, 2000)
    expect(shares).toEqual([DEFAULT_SHARE, undefined])
    expect(scrollWidths(2000, shares)).toEqual([1000, PANE_WIDTH])
    expect(keptWidths(2000, shares)).toEqual([1000, PANE_WIDTH])
    // One beside others the same; the last what they leave, no less than the least (the row scrolls).
    expect(scrollWidths(2000, columnShares([{}, {}, {}], 2, 2400, 2000))).toEqual([1000, PANE_WIDTH, MIN_COLUMN])
    // The thread alone still takes the row.
    expect(scrollWidths(2000, columnShares([{}], 0, 2400, 2000))).toEqual([2000])
  })

  it('opens a pane no wider than fits beside the thread, nor narrower than the least', () => {
    const shares = columnShares([{}, {}], 1, 1400, 1000)
    expect(scrollWidths(1000, shares)).toEqual([500, 500])
    expect(keptWidths(1000, shares)).toEqual([500, 500])
    // Beside another pane, kept in view: what's in view beside the thread (its room and a gap).
    expect(keptWidths(1000, columnShares([{}, {}, {}], 2, 1400, 1000))).toEqual([500, 500 + GAP, MIN_COLUMN])
    // A room too small for the least beside the thread: kept in view, they halve it; scrolled, each the least.
    expect(keptWidths(600, columnShares([{}, {}], 1, 800, 600))).toEqual([300, 300])
    expect(scrollWidths(600, columnShares([{}, {}], 1, 800, 600))).toEqual([MIN_COLUMN, MIN_COLUMN])
  })

  it('keeps a dragged pane its width over PANE_WIDTH, wider or narrower', () => {
    // Dragged at the end to 0.5 of the window (1200 of 2400): that, not 760, nor what the others leave.
    expect(scrollWidths(2000, columnShares([{}, { lastWidth: 0.5 }], 1, 2400, 2000))).toEqual([1000, 1200])
    // Dragged beside others to 0.2 (480): that beside others, and while it's last with no width of its own there.
    expect(scrollWidths(2000, columnShares([{}, { width: 0.2 }, {}], 2, 2400, 2000))).toEqual([1000, 480, 520])
    expect(scrollWidths(2000, columnShares([{}, { width: 0.2 }], 1, 2400, 2000))).toEqual([1000, 480])
  })

  it('keeps a pane its width while it is last apart from the one beside others', () => {
    const saved = [{}, { width: 0.2, lastWidth: 0.3 }]
    expect(columnShares(saved, 1, windowWidth, room)).toEqual([DEFAULT_SHARE, 0.42])
    expect(columnShares([...saved, {}], 2, windowWidth, room)).toEqual([DEFAULT_SHARE, 0.28, undefined])
    // With no panes the thread is the last: it takes the row unless its own was kept.
    expect(columnShares([{ width: 0.25 }], 0, windowWidth, room)).toEqual([undefined])
  })

  it('holds its proportions as the window resizes, and in another window', () => {
    // Dragged to 420 in the 1400 window: 0.3 of it, kept.
    const kept = windowFactor(420, windowWidth)
    expect(kept).toBe(0.3)
    const at = (width: number, columns: number) => scrollWidths(columns, columnShares([{ width: kept }, {}], 1, width, columns))[0]!
    expect(at(1400, 1000)).toBe(420)
    expect(at(2000, 1600)).toBe(600)
    expect(at(2000, 1600) / 2000).toBe(420 / 1400)
  })

  it('clamps what does not fit a smaller window for show, the kept factor as it was', () => {
    const saved = [{ width: 0.9 }, {}]
    // 0.9 of a 900 window is 810, more than a room of 600: shown no wider than the room allows beside a pane.
    const shares = columnShares(saved, 1, 900, 600)
    expect(keptWidths(600, shares)[0]).toBe(600 - Math.min(MIN_COLUMN, 300))
    expect(saved[0]!.width).toBe(0.9)
  })

  it('rounds the factor kept, never to nothing nor past the window', () => {
    expect(windowFactor(1000 / 3, 1000)).toBe(0.3333)
    expect(windowFactor(0, 1000)).toBeGreaterThan(0)
    expect(windowFactor(1500, 1000)).toBe(1)
  })
})

describe('widths kept in the window, where the machine cannot keep them', () => {
  it('keeps a column its own width and its width while last apart, for the columns it has now', () => {
    const one = keepInWindow(undefined, ['thread', 'p1'], 'thread', false, 0.3)
    expect(one).toEqual({ thread: { width: 0.3 } })
    const two = keepInWindow(one, ['thread', 'p1'], 'p1', true, 0.4)
    expect(two).toEqual({ thread: { width: 0.3 }, p1: { lastWidth: 0.4 } })
    // p1 closed: only what's there now is kept.
    expect(keepInWindow({ ...two, gone: { width: 0.2 } }, ['thread', 'p2'], 'p2', false, 0.25)).toEqual({ thread: { width: 0.3 }, p2: { width: 0.25 } })
  })

  it('forgets a width put back to its default, and the thread once none is left', () => {
    const kept = { thread: { width: 0.3 }, p1: { width: 0.2, lastWidth: 0.4 } }
    expect(keepInWindow(kept, ['thread', 'p1'], 'p1', true, undefined)).toEqual({ thread: { width: 0.3 }, p1: { width: 0.2 } })
    expect(keepInWindow({ thread: { width: 0.3 } }, ['thread'], 'thread', false, undefined)).toBeUndefined()
  })
})

describe('scrolled', () => {
  it('gives each column its share and the last what the others leave', () => {
    const room = roomFor(1200 + 3 * GAP, 3)
    expect(room).toBe(1200)
    expect(scrollWidths(room, [0.5, 0.4, undefined])).toEqual([600, 480, MIN_COLUMN])
    expect(scrollWidths(room, [0.4, undefined])).toEqual([480, 720])
  })

  it('keeps a dragged last column its own width', () => {
    expect(scrollWidths(1200, [0.5, 0.35])).toEqual([600, 420])
  })

  it('lets the row run past the window rather than squeeze a column under its least', () => {
    const widths = scrollWidths(1000, [0.5, 0.5, 0.2, undefined])
    expect(widths).toEqual([500, 500, MIN_COLUMN, MIN_COLUMN])
    expect(widths.reduce((sum, w) => sum + w, 0)).toBeGreaterThan(1000)
  })

  it('lets the last column be dragged wider than what the others leave, and takes its default again near it', () => {
    // The others leave 600: dragged out to 900, it's its own width and the row scrolls; back near 600, it fills.
    expect(endShare(900, 1200, 600, true)).toBe(0.75)
    expect(endShare(600 + SNAP, 1200, 600, true)).toBeUndefined()
    expect(endShare(500, 1200, 600, true)).toBeCloseTo(500 / 1200)
    // The row scrolls already (the others leave less than the least): it still grows, from the least.
    expect(endShare(MIN_COLUMN + 100, 1200, 1100, true)).toBeCloseTo((MIN_COLUMN + 100) / 1200)
    expect(endShare(MIN_COLUMN, 1200, 1100, true)).toBeUndefined()
    expect(endShare(5000, 1200, 0, false)).toBe(1)
    // The others leave 1000: a pane's default is PANE_WIDTH, near it; dragged to fill the row, that's its own.
    expect(endShare(PANE_WIDTH + SNAP, 2000, 1000, true)).toBeUndefined()
    expect(endShare(1000, 2000, 1000, true)).toBe(0.5)
    // The thread alone fills the row by default.
    expect(endShare(1200 - SNAP, 1200, 0, false)).toBeUndefined()
  })

  it('never makes a column wider than the room', () => {
    expect(scrollWidths(300, [0.5, undefined])).toEqual([300, 300])
  })
})

describe('scrolled, the thread kept in view', () => {
  it('fills the row as scrolled does while the panes fit', () => {
    expect(keptWidths(1200, [0.5, undefined])).toEqual(scrollWidths(1200, [0.5, undefined]))
    expect(keptWidths(1200, [0.4, undefined])).toEqual([480, 720])
  })

  it('keeps every pane narrow enough to show whole beside the thread', () => {
    // Four columns' room of 1200 (the row 1232): the thread 600; in view beside it, 1232 less it and two gaps.
    const room = 1200
    const [thread, ...panes] = keptWidths(room, [0.5, 0.9, 0.8, undefined])
    expect(thread).toBe(600)
    for (const pane of panes) expect(pane).toBeLessThanOrEqual(room + 4 * GAP - thread! - 2 * GAP)
    expect(panes.at(-1)).toBe(MIN_COLUMN)
  })

  it('leaves the panes room however wide the thread is dragged', () => {
    expect(keptWidths(1200, [0.85, undefined])).toEqual([1200 - MIN_COLUMN, MIN_COLUMN])
    expect(keptWidths(600, [0.85, undefined])).toEqual([300, 300])
  })
})

describe('stacked', () => {
  it('splits the room between the thread and its panes', () => {
    expect(stackWidths(1200, undefined)).toEqual([600, 600])
    expect(stackWidths(1200, 0.4)).toEqual([480, 720])
  })

  it('never passes the window, however the thread was dragged', () => {
    for (const room of [500, 900, 1600]) {
      for (const share of [0.15, 0.5, 0.85]) {
        const [thread, stack] = stackWidths(room, share)
        expect(thread + stack).toBe(room)
        expect(Math.min(thread, stack)).toBeGreaterThanOrEqual(Math.min(MIN_COLUMN, Math.floor(room / 2)))
      }
    }
  })

  it('shows the pane last brought forward, else the focused one, else the last', () => {
    const panes = ['a', 'b', 'c']
    expect(frontOf(panes, 'b', 'a')).toBe('b')
    expect(frontOf(panes, 'gone', 'a')).toBe('a')
    expect(frontOf(panes, undefined, undefined)).toBe('c')
    expect(frontOf([], 'a', 'a')).toBeUndefined()
  })
})

describe('moving a pane', () => {
  it('moves one to a place, clamped to the ends', () => {
    expect(moved(['a', 'b', 'c'], 'c', 0)).toEqual(['c', 'a', 'b'])
    expect(moved(['a', 'b', 'c'], 'a', 9)).toEqual(['b', 'c', 'a'])
    expect(moved(['a', 'b', 'c'], 'b', 1)).toEqual(['a', 'b', 'c'])
    expect(moved(['a', 'b'], 'z', 0)).toEqual(['a', 'b'])
  })

  it('shows the order asked for while it is the same panes, else the thread\'s', () => {
    const panes = [{ id: 'a' }, { id: 'b' }]
    expect(arranged(panes, ['b', 'a']).map((p) => p.id)).toEqual(['b', 'a'])
    expect(arranged(panes, undefined)).toBe(panes)
    expect(arranged(panes, ['b', 'a', 'c'])).toBe(panes)
    expect(arranged(panes, ['b', 'c'])).toBe(panes)
  })

  it('drops a dragged tab past each whose middle its leading edge has passed', () => {
    const slots = [{ left: 0, width: 100 }, { left: 104, width: 60 }, { left: 168, width: 40 }]
    expect(dropIndex(slots, 0, 20)).toBe(0)
    // Its right edge (100 + 40) past the second's middle (134).
    expect(dropIndex(slots, 0, 40)).toBe(1)
    // As far as it goes (its right edge at the last's): last, however narrow the last.
    expect(dropIndex(slots, 0, 108)).toBe(2)
    expect(dropIndex(slots, 2, -50)).toBe(1)
    expect(dropIndex(slots, 2, -130)).toBe(0)
    expect(dropIndex(slots, 1, 0)).toBe(1)
  })

  it('slides the tabs between where it was and where it is aside by its size', () => {
    expect([0, 1, 2, 3].map((i) => slideOf(i, 0, 2, 50))).toEqual([0, -50, -50, 0])
    expect([0, 1, 2, 3].map((i) => slideOf(i, 3, 1, 50))).toEqual([0, 50, 50, 0])
    expect([0, 1, 2].map((i) => slideOf(i, 1, 1, 50))).toEqual([0, 0, 0])
  })

  it('places it among all the panes by the ones shown, those out of sight keeping theirs', () => {
    // b is out of sight (the title bar's ···, a kind not drawn here): d dropped first among the shown goes before a.
    expect(placeAmong(['a', 'b', 'c', 'd'], ['a', 'c', 'd'], 'd', 0)).toBe(0)
    // Between a and c: before c, so after b.
    expect(placeAmong(['a', 'b', 'c', 'd'], ['a', 'c', 'd'], 'd', 1)).toBe(2)
    // Last among the shown: after c, the last other shown.
    expect(placeAmong(['a', 'b', 'c', 'd'], ['a', 'c', 'd'], 'a', 2)).toBe(3)
    expect(placeAmong(['a', 'b', 'c'], ['a', 'b', 'c'], 'a', 2)).toBe(2)
  })
})

describe("the phone's segmented control", () => {
  // Thread, a.md and longer-name.md: tabs of different widths, each column 400 wide.
  const slots = [{ left: 2, width: 60 }, { left: 62, width: 40 }, { left: 102, width: 140 }]

  it('sits on the tab of the column in view', () => {
    expect(thumbAt(slots, 0, 400)).toEqual(slots[0])
    expect(thumbAt(slots, 400, 400)).toEqual(slots[1])
    expect(thumbAt(slots, 800, 400)).toEqual(slots[2])
  })

  it('glides between two tabs as the row scrolls between their columns, taking on the next one’s width', () => {
    expect(thumbAt(slots, 200, 400)).toEqual({ left: 32, width: 50 })
    expect(thumbAt(slots, 100, 400)).toEqual({ left: 17, width: 55 })
    expect(thumbAt(slots, 600, 400)).toEqual({ left: 82, width: 90 })
  })

  it('stays on the end tabs past either end (a rubber band), and on the first before the row is measured', () => {
    expect(thumbAt(slots, -80, 400)).toEqual(slots[0])
    expect(thumbAt(slots, 1100, 400)).toEqual(slots[2])
    expect(thumbAt(slots, 300, 0)).toEqual(slots[0])
    expect(thumbAt([], 300, 400)).toBeUndefined()
  })
})
