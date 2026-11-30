// The pane row's arithmetic: column widths kept, scrolled and stacked, and which pane a stack shows.
import { describe, expect, it } from 'vitest'
import { arranged, columnShares, dropIndex, EDGE, EDGE_SPEED, edgeScroll, END, endShare, frontOf, GAP, keepInWindow, keptWidths, MIN_COLUMN, moved, placeAmong, rowLength, scrollWidths, settledScroll, slideOf, SNAP, stackWidths, tailWidth, thumbAt, windowFactor } from '../src/renderer/pane-layout.ts'

describe('widths kept with the thread', () => {
  // A window 1400 wide, its row (the sidebar beside) leaving the columns 1000 between them.
  const windowWidth = 1400
  const room = 1000

  it('takes each kept width as a factor of the window, leaving the rest to their defaults', () => {
    expect(columnShares([{ width: 0.3 }, {}, {}], 2, windowWidth, room)).toEqual([0.42, undefined, undefined])
    expect(scrollWidths(room, [0.42, undefined, undefined], READING)).toEqual([420, 380, 380])
  })

  it('keeps a pane its width while it is last apart from the one beside others', () => {
    const saved = [{}, { width: 0.2, lastWidth: 0.3 }]
    expect(columnShares(saved, 1, windowWidth, room)).toEqual([undefined, 0.42])
    expect(columnShares([...saved, {}], 2, windowWidth, room)).toEqual([undefined, 0.28, undefined])
    // With no panes the thread is the last: it takes the row unless its own was kept.
    expect(columnShares([{ width: 0.25 }], 0, windowWidth, room)).toEqual([undefined])
    expect(scrollWidths(room, [undefined], READING)).toEqual([room])
  })

  it('holds its proportions as the window resizes, and in another window', () => {
    // Dragged to 420 in the 1400 window: 0.3 of it, kept.
    const kept = windowFactor(420, windowWidth)
    expect(kept).toBe(0.3)
    const at = (width: number, columns: number) => scrollWidths(columns, columnShares([{ width: kept }, {}], 1, width, columns), READING)[0]!
    expect(at(1400, 1000)).toBe(420)
    expect(at(2000, 1600)).toBe(600)
    expect(at(2000, 1600) / 2000).toBe(420 / 1400)
  })

  it('clamps what does not fit a smaller window for show, the kept factor as it was', () => {
    const saved = [{ width: 0.9 }, {}]
    // 0.9 of a 900 window is 810, more than a room of 600: shown no wider than the room allows beside a pane.
    const shares = columnShares(saved, 1, 900, 600)
    expect(keptWidths(600, shares, READING)[0]).toBe(600 - Math.min(MIN_COLUMN, 300))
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

// The thread's reading width beside its panes: its 640 column and 60 either side, as the stylesheet has them.
const READING = 760
/** Each layout's widths for columns none of which was dragged. */
const fresh = (layout: typeof scrollWidths, room: number, columns: number) => layout(room, Array<undefined>(columns).fill(undefined), READING)

describe('defaults', () => {
  for (const [name, layout] of [['scrolled', scrollWidths], ['kept in view', keptWidths]] as const) {
    describe(name, () => {
      it('opens the thread at its reading width, one pane filling the rest', () => {
        expect(fresh(layout, 2000, 2)).toEqual([READING, 1240])
        expect(fresh(layout, 1200, 2)).toEqual([READING, 440])
        // Just room for the least beside it.
        expect(fresh(layout, READING + MIN_COLUMN, 2)).toEqual([READING, MIN_COLUMN])
      })

      it('gives several panes equal parts of the rest, to the pixel', () => {
        expect(fresh(layout, 2000, 3)).toEqual([READING, 620, 620])
        expect(fresh(layout, 2000, 4)).toEqual([READING, 413, 413, 414])
        expect(fresh(layout, 2000, 4).reduce((sum, w) => sum + w, 0)).toBe(2000)
      })

      it('lets the row run past the window rather than squeeze a pane under the least', () => {
        // Two panes beside the thread in 1200: 220 each would be too narrow.
        const widths = fresh(layout, 1200, 3)
        expect(widths).toEqual([READING, MIN_COLUMN, MIN_COLUMN])
        expect(widths.reduce((sum, w) => sum + w, 0)).toBeGreaterThan(1200)
      })

      it('gives way to the least pane in a room too narrow for both, as far as half', () => {
        // A 1440 window's room, 4 short: the thread gives the pane its least.
        expect(fresh(layout, 1136, 2)).toEqual([1136 - MIN_COLUMN, MIN_COLUMN])
        expect(fresh(layout, 2 * MIN_COLUMN + 40, 2)).toEqual([MIN_COLUMN + 40, MIN_COLUMN])
        // Narrower than two at their least: half each.
        expect(fresh(layout, 2 * MIN_COLUMN, 2)).toEqual([MIN_COLUMN, MIN_COLUMN])
        expect(fresh(layout, 700, 2)).toEqual(name === 'scrolled' ? [MIN_COLUMN, MIN_COLUMN] : [350, 350])
        // No stylesheet to say: half.
        expect(layout(2000, [undefined, undefined], undefined)).toEqual([1000, 1000])
      })

      it('keeps dragged widths: the others share what they leave', () => {
        // The thread dragged to 0.3 of a room of 2000: the pane fills the rest.
        expect(layout(2000, [0.3, undefined], READING)).toEqual([600, 1400])
        // A pane dragged beside others to 0.2: the last fills the rest.
        expect(layout(2000, [undefined, 0.2, undefined], READING)).toEqual([READING, 400, 840])
        // The last dragged: only it; the others keep their parts.
        expect(layout(2000, [undefined, undefined, undefined, 0.3], READING)).toEqual([READING, 413, 413, 600])
        expect(layout(2000, [undefined, 0.5], READING)).toEqual([READING, 1000])
      })
    })
  }

  it('scrolled, lets a pane be dragged wider than in view beside the thread; kept in view, no wider', () => {
    expect(scrollWidths(2000, [undefined, 0.9], READING)).toEqual([READING, 1800])
    expect(keptWidths(2000, [undefined, 0.9], READING)).toEqual([READING, 1240])
  })

  it('kept in view, halves a room too narrow for the least on both sides', () => {
    expect(fresh(keptWidths, 600, 2)).toEqual([300, 300])
    expect(fresh(scrollWidths, 600, 2)).toEqual([MIN_COLUMN, MIN_COLUMN])
  })
})

describe('scrolled', () => {
  it('lets the last column be dragged wider than where it fills the rest, and fills it again near there', () => {
    // It fills 600: dragged out to 900, it's its own width and the row scrolls; back near 600, it fills again.
    expect(endShare(900, 1200, 600)).toBe(0.75)
    expect(endShare(600 + SNAP, 1200, 600)).toBeUndefined()
    expect(endShare(500, 1200, 600)).toBeCloseTo(500 / 1200)
    // Where it fills, as the layout has it: the rest beside the thread.
    const fill = fresh(scrollWidths, 2000, 2)[1]!
    expect(endShare(fill - SNAP, 2000, fill)).toBeUndefined()
    expect(endShare(fill + 100, 2000, fill)).toBe(0.67)
    // The thread alone fills the row by default; never wider than the row as a share.
    expect(endShare(1200 - SNAP, 1200, 1200)).toBeUndefined()
    expect(endShare(5000, 1200, 1200)).toBe(1)
  })

  it('never makes a column wider than the room', () => {
    expect(scrollWidths(300, [0.5, undefined], READING)).toEqual([300, 300])
  })

  it('does not snap the last column while the row scrolls on', () => {
    expect(endShare(600 + SNAP, 1200, undefined)).toBe(0.51)
  })
})

describe('dragging a handle along a scrolling row', () => {
  // What scrolls: from 800 to 1600 (beside a thread kept in view), a handle pressed at 1570.
  const [left, right, from] = [800, 1600, 1570]

  it('scrolls on only once the handle is dragged to near the edge, the way it was dragged', () => {
    // Pressed already within EDGE of the edge: nothing until it's dragged toward it.
    expect(edgeScroll(from, from, left, right)).toBe(0)
    expect(edgeScroll(from - 4, from, left, right)).toBe(0)
    expect(edgeScroll(right - EDGE - 1, 1000, left, right)).toBe(0)
    // Dragged on toward it: faster the nearer, at the edge itself EDGE_SPEED a frame, past it as far as twice that.
    const near = edgeScroll(right - EDGE / 2, 1000, left, right)
    expect(near).toBeGreaterThan(0)
    expect(edgeScroll(right, 1000, left, right)).toBe(EDGE_SPEED)
    expect(edgeScroll(right, 1000, left, right)).toBeGreaterThan(near)
    expect(edgeScroll(right + 500, 1000, left, right)).toBe(2 * EDGE_SPEED)
    // Just inside, never less than a step that shows.
    expect(edgeScroll(right - EDGE + 0.1, 1000, left, right)).toBe(2)
  })

  it('scrolls back near the start of what scrolls, dragged that way', () => {
    expect(edgeScroll(left + EDGE + 1, from, left, right)).toBe(0)
    expect(edgeScroll(left, from, left, right)).toBe(-EDGE_SPEED)
    expect(edgeScroll(0, from, left, right)).toBe(-2 * EDGE_SPEED)
    // Not dragged that way: pressed there and dragged right, it doesn't.
    expect(edgeScroll(left + 4, left + 2, left, right)).toBe(0)
  })

  it('keeps the row from getting shorter while a handle is dragged, and lets it go after', () => {
    const widths = [760, 380, 380, 380]
    expect(rowLength(widths)).toBe(1900 + 4 * GAP)
    // Not dragging: the room past the last handle, END.
    expect(tailWidth(1000, undefined)).toBe(END)
    // Dragged 120 narrower than the row was at its longest: as much more, so its scroll doesn't give way.
    expect(tailWidth(1880, 2000)).toBe(END + 120)
    expect(tailWidth(2100, 2000)).toBe(END)
    // Let go with 120 held at the end of the scroll: it eases back by that; with some of it out of view, by what's in view.
    expect(settledScroll(1000, 2600, 1480, 120)).toBe(1000)
    expect(settledScroll(1120, 2600, 1480, 120)).toBe(1000)
    expect(settledScroll(1060, 2600, 1480, 120)).toBe(1000)
    expect(settledScroll(900, 2600, 1480, 120)).toBe(900)
    expect(settledScroll(50, 1000, 1480, 120)).toBe(0)
  })
})

describe('scrolled, the thread kept in view', () => {
  it('keeps every pane narrow enough to show whole beside the thread', () => {
    // Four columns' room of 1200 (the row 1232): the thread 600; in view beside it, 1232 less it and two gaps.
    const room = 1200
    const [thread, ...panes] = keptWidths(room, [0.5, 0.9, 0.8, undefined], READING)
    expect(thread).toBe(600)
    for (const pane of panes) expect(pane).toBeLessThanOrEqual(room + 4 * GAP - thread! - 2 * GAP)
    expect(panes.at(-1)).toBe(MIN_COLUMN)
  })

  it('leaves the panes room however wide the thread is dragged', () => {
    expect(keptWidths(1200, [0.85, undefined], READING)).toEqual([1200 - MIN_COLUMN, MIN_COLUMN])
    expect(keptWidths(600, [0.85, undefined], READING)).toEqual([300, 300])
  })
})

describe('stacked', () => {
  it('gives the thread its reading width, the stack the rest; giving way to the stack where that leaves too little', () => {
    expect(stackWidths(2000, undefined, READING)).toEqual([READING, 1240])
    expect(stackWidths(1000, undefined, READING)).toEqual([1000 - MIN_COLUMN, MIN_COLUMN])
    expect(stackWidths(700, undefined, READING)).toEqual([350, 350])
    expect(stackWidths(1200, 0.4, READING)).toEqual([480, 720])
  })

  it('never passes the window, however the thread was dragged', () => {
    for (const room of [500, 900, 1600]) {
      for (const share of [undefined, 0.15, 0.5, 0.85]) {
        const [thread, stack] = stackWidths(room, share, READING)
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
