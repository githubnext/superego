// The pane row's arithmetic: where columns start, as dragged, kept in view, scrolled and stacked, and which pane a
// stack shows.
import { describe, expect, it } from 'vitest'
import { arranged, besideThread, columnVisibility, columnWidths, MAP_GAP, MAP_LEAST, MAP_WIDTH, mapBars, rowMap, draggedWidth, dropIndex, EDGE, EDGE_SPEED, edgeScroll, END, FLOOR, frontOf, GAP, keepInWindow, keptPx, keptWidths, MAT_END, matFits, MIN_COLUMN, moved, nearestScroll, paneDefault, phoneRestingAt, phoneRests, phoneStep, placeAmong, REST_MAT, roomOf, rowLength, rowMode, rowTail, scrollWidths, settledScroll, sideDefault, slideOf, SNAP, stackWidths, tailWidth, thumbAt, WIDE, wholeOf, windowFactor, type DefaultWidth } from '../src/renderer/pane-layout.ts'

/**
 * The pane row in a window `width` wide: the window less the side (the rail, 48, and with the sidebar shown its 232)
 * and the room at the row's start (the side's inset, 8).
 */
const rowOf = (width: number, sidebar: boolean) => width - (sidebar ? 280 : 48) - 8

/**
 * Where a thread and `panes` panes start in a row `rowWidth` wide, nothing dragged, the thread kept in view (`kept`)
 * or not, each pane's kind saying its own default (`own`) or not; and what's past the last: the mat (its width) where
 * there's room for it, else the tail's room.
 */
function opened(rowWidth: number, panes: number, { kept = true, own = [] as (DefaultWidth | undefined)[] } = {}) {
  const room = roomOf(rowWidth)
  const defaults = [sideDefault(room), ...Array.from({ length: panes }, (_, i) => paneDefault(room, own[i]))]
  const widths = (kept ? keptWidths : scrollWidths)(rowWidth, defaults.map(() => undefined), defaults)
  const tail = tailWidth(rowWidth, rowLength(widths), undefined)
  return { widths, mat: tail - MAT_END >= REST_MAT ? tail - MAT_END : 0, scrolls: rowLength(widths) + tail > rowWidth }
}

describe('where columns start', () => {
  it('starts the thread and a pane at half the room, no wider than its reading width, no narrower than its text column', () => {
    expect(WIDE).toBe(760)
    expect(FLOOR).toBe(640)
    expect(sideDefault(2000)).toBe(WIDE)
    expect(sideDefault(1400)).toBe(700)
    expect(sideDefault(1000)).toBe(FLOOR)
    // A row with less than the text column: all of it.
    expect(sideDefault(600)).toBe(600)
    // Two at half the room, with the room after each and past the last, fill the row.
    expect(2 * sideDefault(roomOf(1400)) + 2 * GAP + END).toBe(1400)
  })

  // Every window size, the sidebar shown: [thread, ...panes], and the mat past them (0: none, the row scrolls).
  const shown: [width: number, one: number[], two: number[], three: number[], mats: [number, number, number]][] = [
    // 1280: a row of 992. Kept in view, the thread gives a pane its least beside it; the rest scroll.
    [1280, [576, 380], [576, 380, 380], [576, 380, 380, 380], [0, 0, 0]],
    // 1440: a row of 1152. The thread its text column; a pane what's in view beside it.
    [1440, [640, 476], [640, 476, 476], [640, 476, 476, 476], [0, 0, 0]],
    // 1600: a row of 1312: half its room is under the text column, so the thread takes that and a pane the rest.
    [1600, [640, 636], [640, 636, 636], [640, 636, 636, 636], [0, 0, 0]],
    // 1920: a row of 1632: each its reading width, the mat past one.
    [1920, [760, 760], [760, 760, 760], [760, 760, 760, 760], [88, 0, 0]],
    [2560, [760, 760], [760, 760, 760], [760, 760, 760, 760], [728, 0, 0]],
  ]
  for (const [width, one, two, three, mats] of shown) {
    it(`opens one, two and three panes in a ${width} window, the sidebar shown`, () => {
      const row = rowOf(width, true)
      expect([1, 2, 3].map((n) => opened(row, n).widths)).toEqual([one, two, three])
      expect([1, 2, 3].map((n) => opened(row, n).mat)).toEqual(mats)
      // Two or more panes never fit: the row scrolls rather than squeeze them.
      expect(opened(row, 2).scrolls).toBe(true)
    })
  }

  it('opens them as wide with the sidebar hidden, the room it leaves going to the mat', () => {
    expect([1280, 1440, 1600, 1920, 2560].map((width) => opened(rowOf(width, false), 1).widths)).toEqual([[640, 548], [674, 674], [754, 754], [760, 760], [760, 760]])
    expect([1280, 1440, 1600, 1920, 2560].map((width) => opened(rowOf(width, false), 1).mat)).toEqual([0, 0, 0, 320, 960])
    expect(opened(rowOf(2560, false), 2)).toEqual({ widths: [760, 760, 760], mat: 192, scrolls: false })
    expect(opened(rowOf(2560, false), 3).scrolls).toBe(true)
  })

  it('lets the row scroll, the thread not kept in view, rather than make any column narrower than it starts', () => {
    expect(opened(rowOf(1280, true), 1, { kept: false })).toEqual({ widths: [640, 640], mat: 0, scrolls: true })
    expect(opened(rowOf(1440, true), 3, { kept: false }).widths).toEqual([640, 640, 640, 640])
    expect(opened(rowOf(1920, true), 1, { kept: false })).toEqual({ widths: [760, 760], mat: 88, scrolls: false })
  })

  it('starts a pane as its kind says: a width, or a formula over the room', () => {
    const row = rowOf(1920, true)
    const room = roomOf(row)
    const wide = (r: number) => Math.min(900, r * 0.6)
    expect(paneDefault(room, wide)).toBe(900)
    expect(paneDefault(roomOf(rowOf(1440, true)), wide)).toBe(670)
    expect(opened(row, 1, { own: [500] })).toEqual({ widths: [760, 500], mat: 348, scrolls: false })
    expect(opened(row, 2, { own: [wide, undefined], kept: false }).widths).toEqual([760, 900, 760])
    // Kept in view, no wider than what shows beside the thread.
    expect(opened(row, 1, { own: [wide] }).widths).toEqual([760, 836])
    // Never under the least, nor wider than the row.
    expect(opened(row, 1, { own: [100], kept: false }).widths).toEqual([760, MIN_COLUMN])
    expect(opened(row, 1, { own: [9000], kept: false }).widths).toEqual([760, wholeOf(row)])
  })

  it('refuses a kind\'s default that is not a width', () => {
    expect(() => paneDefault(1000, () => Number.NaN)).toThrow('not a width in px')
    expect(() => paneDefault(1000, () => -5)).toThrow('not a width in px')
    expect(() => paneDefault(1000, (() => '700') as unknown as DefaultWidth)).toThrow('not a width in px')
    expect(() => paneDefault(1000, () => { throw new Error('no room') })).toThrow('no room')
    expect(paneDefault(1000, 700.4)).toBe(700)
  })

  it('shows the mat beside a thread alone only where a pane\'s least fits past the thread at its default', () => {
    expect(matFits(rowOf(1280, true))).toBe(false)
    expect(matFits(rowOf(1440, true))).toBe(true)
    expect(matFits(rowOf(1280, false))).toBe(true)
    expect(matFits(0)).toBe(false)
  })

  it('gives way to the least pane beside the thread kept in view, as far as half, in a row too narrow for both', () => {
    expect(besideThread(roomOf(992), 640)).toBe(roomOf(992) - MIN_COLUMN)
    expect(besideThread(600, 640)).toBe(300)
    expect(keptWidths(636, [undefined, undefined], [600, 600])).toEqual([300, 300])
    expect(scrollWidths(636, [undefined, undefined], [600, 600])).toEqual([600, 600])
  })
})

describe('widths dragged', () => {
  // A window 1920 wide, the sidebar shown: a row of 1632.
  const windowWidth = 1920
  const row = rowOf(windowWidth, true)
  const defaults = [760, 760, 760]

  it('keeps each as a factor of the window, the others where they start', () => {
    const kept = [windowFactor(600, windowWidth), undefined, windowFactor(1200, windowWidth)].map((f) => keptPx(f, windowWidth))
    expect(kept).toEqual([600, undefined, 1200])
    expect(scrollWidths(row, kept, defaults)).toEqual([600, 760, 1200])
    // Kept in view, a dragged pane can grow past what fits beside the thread, up to the row's width.
    expect(keptWidths(row, kept, defaults)).toEqual([600, 760, 1200])
  })

  it('holds its proportions as the window resizes, and in another window', () => {
    const kept = windowFactor(600, 1920)
    expect(keptPx(kept, 1920)).toBe(600)
    expect(keptPx(kept, 2560)).toBe(800)
    expect(keptPx(kept, 1440)).toBe(450)
  })

  it('shows what does not fit a smaller window clamped, the factor kept as it was', () => {
    const saved = { width: 0.9 }
    expect(keptWidths(rowOf(1280, true), [keptPx(saved.width, 1280), undefined], [640, 640])).toEqual([roomOf(992) - MIN_COLUMN, MIN_COLUMN])
    expect(saved.width).toBe(0.9)
  })

  it('takes its default again let go within SNAP of where it starts, unless the row is scrolling on', () => {
    expect(draggedWidth(760 + SNAP, row, 760)).toBeUndefined()
    expect(draggedWidth(760 - SNAP, row, 760)).toBeUndefined()
    expect(draggedWidth(760 + SNAP + 1, row, 760)).toBe(773)
    expect(draggedWidth(760 + SNAP, row, undefined)).toBe(772)
    // No narrower than the least, nor wider than the row.
    expect(draggedWidth(100, row, 760)).toBe(MIN_COLUMN)
    expect(draggedWidth(5000, row, 760)).toBe(wholeOf(row))
  })

  it('rounds the factor kept, never to nothing nor past the window', () => {
    expect(windowFactor(1000 / 3, 1000)).toBe(0.3333)
    expect(windowFactor(0, 1000)).toBeGreaterThan(0)
    expect(windowFactor(1500, 1000)).toBe(1)
  })
})

describe('widths kept in the window, where the machine cannot keep them', () => {
  it('keeps a column its own width and the thread its width alone apart, for the columns it has now', () => {
    const one = keepInWindow(undefined, ['thread', 'p1'], 'thread', false, 0.3)
    expect(one).toEqual({ thread: { width: 0.3 } })
    const two = keepInWindow(one, ['thread', 'p1'], 'thread', true, 0.8)
    expect(two).toEqual({ thread: { width: 0.3, lastWidth: 0.8 } })
    // p1 closed: only what's there now is kept.
    expect(keepInWindow({ ...two, gone: { width: 0.2 } }, ['thread', 'p2'], 'p2', false, 0.25)).toEqual({ thread: { width: 0.3, lastWidth: 0.8 }, p2: { width: 0.25 } })
  })

  it('forgets a width put back to its default, and the thread once none is left', () => {
    const kept = { thread: { width: 0.3 }, p1: { width: 0.2 } }
    expect(keepInWindow(kept, ['thread', 'p1'], 'p1', false, undefined)).toEqual({ thread: { width: 0.3 } })
    expect(keepInWindow({ thread: { width: 0.3 } }, ['thread'], 'thread', false, undefined)).toBeUndefined()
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
    // Dragged on toward it: faster the nearer, at the edge itself EDGE_SPEED a frame, past it capping gently at 1.5x.
    const near = edgeScroll(right - EDGE / 2, 1000, left, right)
    expect(near).toBeGreaterThan(0)
    expect(edgeScroll(right, 1000, left, right)).toBe(EDGE_SPEED)
    expect(edgeScroll(right, 1000, left, right)).toBeGreaterThan(near)
    expect(edgeScroll(right + 500, 1000, left, right)).toBe(Math.round(EDGE_SPEED * 1.5))
    // Just inside, never less than a step that shows.
    expect(edgeScroll(right - EDGE + 0.1, 1000, left, right)).toBe(2)
  })

  it('scrolls back near the start of what scrolls, dragged that way', () => {
    expect(edgeScroll(left + EDGE + 1, from, left, right)).toBe(0)
    expect(edgeScroll(left, from, left, right)).toBe(-EDGE_SPEED)
    expect(edgeScroll(0, from, left, right)).toBe(-Math.round(EDGE_SPEED * 1.5))
    // Not dragged that way: pressed there and dragged right, it doesn't.
    expect(edgeScroll(left + 4, left + 2, left, right)).toBe(0)
  })

  it('keeps the row from getting shorter while a handle is dragged, and lets it go after', () => {
    const widths = [760, 380, 380, 380]
    expect(rowLength(widths)).toBe(1900 + 4 * GAP)
    // Not dragging: the room past the last handle, END, in a row the columns pass; else what they leave of it.
    expect(tailWidth(1500, 1600, undefined)).toBe(END)
    expect(tailWidth(1500, 1000, undefined)).toBe(500)
    // Dragged 120 narrower than the row was at its longest: as much more, so its scroll doesn't give way.
    expect(tailWidth(1500, 1880, 2000)).toBe(END + 120)
    expect(tailWidth(1500, 2100, 2000)).toBe(END)
    // In a row they leave room in, as much as that.
    expect(tailWidth(2400, 1880, 2000)).toBe(520)
    // Let go with 120 held at the end of the scroll: it eases back by that; with some of it out of view, by what's in view.
    expect(settledScroll(1000, 2600, 1480, 120)).toBe(1000)
    expect(settledScroll(1120, 2600, 1480, 120)).toBe(1000)
    expect(settledScroll(1060, 2600, 1480, 120)).toBe(1000)
    expect(settledScroll(900, 2600, 1480, 120)).toBe(900)
    expect(settledScroll(50, 1000, 1480, 120)).toBe(0)
  })
})

describe('scrolled, the thread kept in view', () => {
  it('fits default panes beside the thread while letting dragged panes grow up to the row width', () => {
    const row = 1236
    const [thread, ...panes] = keptWidths(row, [600, 1100, 900, undefined], [640, 640, 640, 640])
    expect(thread).toBe(600)
    // Dragged panes can exceed `beside` (up to wholeOf(row)).
    expect(panes[0]).toBe(1100)
    expect(panes[1]).toBe(900)
    // Default pane stays clamped to what fits beside the thread.
    expect(panes[2]).toBe(roomOf(row) - thread!)
    // Dragged panes still cap at wholeOf(row).
    expect(keptWidths(row, [600, 5000], [640, 640])[1]).toBe(wholeOf(row))
  })

  it('leaves the panes room however wide the thread is dragged', () => {
    expect(keptWidths(1236, [1100, undefined], [640, 640])).toEqual([1200 - MIN_COLUMN, MIN_COLUMN])
    expect(keptWidths(636, [1100, undefined], [640, 640])).toEqual([300, 300])
  })
})

describe('stacked', () => {
  it('gives the thread where it starts, the stack the rest; giving way to the stack where that leaves too little', () => {
    expect(stackWidths(2036, undefined, 760)).toEqual([760, 1240])
    expect(stackWidths(1036, undefined, 640)).toEqual([1000 - MIN_COLUMN, MIN_COLUMN])
    expect(stackWidths(736, undefined, 640)).toEqual([350, 350])
    expect(stackWidths(1236, 480, 640)).toEqual([480, 720])
  })

  it('never passes the window, however the thread was dragged', () => {
    for (const row of [536, 936, 1636]) {
      for (const width of [undefined, 100, 700, 1500]) {
        const [thread, stack] = stackWidths(row, width, sideDefault(roomOf(row)))
        expect(thread + stack).toBe(roomOf(row))
        expect(Math.min(thread, stack)).toBeGreaterThanOrEqual(Math.min(MIN_COLUMN, Math.floor(roomOf(row) / 2)))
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

describe("the phone's tabs", () => {
  // Thread, a.md and longer-name.md: tabs of different widths; their cards in a 400 row rest at 0, 350 (in the middle)
  // and 700 (the row's end).
  const slots = [{ left: 2, width: 60 }, { left: 62, width: 40 }, { left: 102, width: 140 }]
  const rests = phoneRests(400, 700, 3)

  it('sits on the tab of the card the row rests on', () => {
    expect(rests).toEqual([0, 350, 700])
    expect(thumbAt(slots, 0, rests)).toEqual(slots[0])
    expect(thumbAt(slots, 350, rests)).toEqual(slots[1])
    expect(thumbAt(slots, 700, rests)).toEqual(slots[2])
  })

  it('glides between two tabs as the row scrolls between their cards, taking on the next one’s width', () => {
    expect(thumbAt(slots, 175, rests)).toEqual({ left: 32, width: 50 })
    expect(thumbAt(slots, 87.5, rests)).toEqual({ left: 17, width: 55 })
    expect(thumbAt(slots, 525, rests)).toEqual({ left: 82, width: 90 })
  })

  it('stays on the end tabs past either end (a rubber band), and on the first before the row is measured', () => {
    expect(thumbAt(slots, -80, rests)).toEqual(slots[0])
    expect(thumbAt(slots, 1100, rests)).toEqual(slots[2])
    expect(thumbAt(slots, 0, phoneRests(0, 0, 3))).toEqual(slots[0])
    expect(thumbAt([], 300, rests)).toBeUndefined()
  })
})

describe('a column brought into view the least way', () => {
  // In view from 600 to 1200, scrolled 400.
  it('stays, whole in view or over all of it', () => {
    expect(nearestScroll(400, 700, 1100, 600, 1200)).toBe(400)
    expect(nearestScroll(400, 500, 1300, 600, 1200)).toBe(400)
  })
  it('scrolls back to show one to the left beside what stands still', () => {
    expect(nearestScroll(400, 300, 700, 600, 1200)).toBe(100)
  })
  it('scrolls on to show one to the right whole', () => {
    expect(nearestScroll(400, 1000, 1400, 600, 1200)).toBe(600)
  })
  it('wider than the view, brings its near edge to the view', () => {
    expect(nearestScroll(400, 1000, 1800, 600, 1200)).toBe(800)
    expect(nearestScroll(400, 0, 800, 600, 1200)).toBe(0)
  })
})

describe('the row in small', () => {
  it('draws a bar for each column, as wide as its share of the map, none narrower than its least', () => {
    expect(mapBars([500, 500])).toEqual([{ left: 0, width: 26 }, { left: 28, width: 26 }])
    expect(mapBars([600, 300, 300])).toEqual([{ left: 0, width: 26 }, { left: 28, width: 13 }, { left: 43, width: 13 }])
    // Twice as wide, the same bars: they're shares of the map.
    expect(mapBars([1200, 600, 600])).toEqual(mapBars([600, 300, 300]))
    // A column next to nothing still shows.
    expect(mapBars([2000, 10])).toEqual([{ left: 0, width: MAP_WIDTH }, { left: MAP_WIDTH + MAP_GAP, width: MAP_LEAST }])
    // Not measured yet: each at its least.
    expect(mapBars([0, 0]).map((bar) => bar.width)).toEqual([MAP_LEAST, MAP_LEAST])
    expect(mapBars([])).toEqual([])
  })

  // Three columns 400 wide (the room after each GAP): the row is 1224 long; the bars 17 wide, 19 apart.
  const widths = [400, 400, 400]
  const map = rowMap(widths, 800, false)
  it('maps the row onto the bars, a column onto its bar and the room after it onto the gap', () => {
    expect(map.bars).toEqual([{ left: 0, width: 17 }, { left: 19, width: 17 }, { left: 38, width: 17 }])
    expect(map.toMap(0)).toBe(0)
    expect(map.toMap(200)).toBeCloseTo(8.5)
    expect(map.toMap(400)).toBe(17)
    expect(map.toMap(404)).toBe(18)
    expect(map.toMap(408)).toBe(19)
    expect(map.toMap(1216)).toBe(55)
    for (const x of [0, 8.5, 17, 18, 30, 55]) expect(map.toRow(map.toMap(map.toRow(x)))).toBeCloseTo(map.toRow(x))
    // Past either end, on as the end's part goes.
    expect(map.toMap(1316)).toBeCloseTo(55 + 100 * 17 / 400)
    expect(map.toRow(-17)).toBe(-400)
  })

  it('puts the lens over what is in view of the whole row, scrolled to its start, middle and end', () => {
    expect(map.lens(0)).toEqual({ left: 0, width: map.toMap(800) })
    const middle = map.lens(200)
    expect(middle.left).toBeCloseTo(8.5)
    expect(middle.left + middle.width).toBeCloseTo(map.toMap(1000))
    // At the end, the room past the last column is in view: the lens stops at the last bar's end.
    const end = map.lens(1244 - 800)
    expect(end.left).toBeCloseTo(map.toMap(444))
    expect(end.left + end.width).toBe(55)
  })

  it('keeps the thread out of the lens while it is kept in view, the lens over the panes in view beside it', () => {
    const kept = rowMap(widths, 800, true)
    // The panes in view start past the thread and its handle: the second bar, at the start.
    expect(kept.lens(0)).toEqual({ left: 19, width: kept.toMap(800) - 19 })
    const middle = kept.lens(204)
    expect(middle.left).toBeCloseTo(kept.toMap(612))
    expect(middle.left + middle.width).toBeCloseTo(kept.toMap(1004))
    const end = kept.lens(444)
    expect(end.left).toBeCloseTo(kept.toMap(852))
    expect(end.left + end.width).toBe(55)
    // A thread alone isn't kept apart: there's nothing beside it.
    expect(rowMap([400], 800, true).lens(0)).toEqual({ left: 0, width: MAP_WIDTH })
  })

  it('puts the lens over every bar while it all fits', () => {
    const fits = rowMap([400, 400], 1600, false)
    expect(fits.lens(0)).toEqual({ left: 0, width: 54 })
    expect(rowMap([400, 400], 1600, true).lens(0)).toEqual({ left: 28, width: 26 })
  })

  it('scrubs with the lens held where it was pressed, so it follows the pointer without a jump', () => {
    const at = 100
    const lens = map.lens(at)
    const x = lens.left + 5
    const held = map.grab(x, at)
    expect(held).toBeCloseTo(map.toRow(x) - at)
    // Not moved yet, it stays put; moved a bar along, the row a column along.
    expect(map.scrollFor(x, held, 444)).toBe(at)
    expect(map.scrollFor(x + 19, held, 1000)).toBe(at + 408)
    // Never past either end.
    expect(map.scrollFor(x - 30, held, 444)).toBe(0)
    expect(map.scrollFor(x + 40, held, 444)).toBe(444)
    // Off the lens, nothing held.
    expect(map.grab(lens.left + lens.width + 1, at)).toBeUndefined()
  })

  it('scrubs with the middle of what is in view under the pointer, pressed off the lens', () => {
    expect(map.grab(50, 0)).toBeUndefined()
    // The middle of the second column: 400 of the row in view either side of it.
    expect(map.scrollFor(19 + 8.5, undefined, 444)).toBe(608 - 400)
    expect(map.scrollFor(0, undefined, 444)).toBe(0)
    expect(map.scrollFor(55, undefined, 444)).toBe(444)
    // Kept in view, what's in view is beside the thread: its middle 296 past where the panes in view start.
    const kept = rowMap(widths, 800, true)
    expect(kept.scrollFor(19 + 8.5, undefined, 444)).toBe(608 - 408 - 196)
    // A row that doesn't scroll stays put.
    expect(map.scrollFor(40, undefined, 0)).toBe(0)
    expect(map.scrollFor(40, undefined, -20)).toBe(0)
  })

  it('takes a press on a bar, or the gap beside it, for its column', () => {
    expect([0, 16, 17.9, 18.1, 30, 36.9, 38, 55, 70, -5].map(map.barAt)).toEqual([0, 0, 0, 1, 1, 1, 2, 2, 2, 0])
  })
})

describe('row mode, column visibility and tail', () => {
  it('picks one explicit mode from narrow, panes, layout, keepThread, matOn and rowWidth', () => {
    const base = { narrow: false, hasPanes: true, layout: 'scroll' as const, keepThread: true, matOn: true, rowWidth: 1400 }
    expect(rowMode({ ...base, narrow: true })).toBe('narrow')
    expect(rowMode({ ...base, hasPanes: false })).toBe('mat')
    expect(rowMode({ ...base, hasPanes: false, matOn: false })).toBe('alone')
    expect(rowMode({ ...base, hasPanes: false, rowWidth: 900 })).toBe('alone')
    expect(rowMode({ ...base, layout: 'stack' })).toBe('stack')
    expect(rowMode(base)).toBe('kept')
    expect(rowMode({ ...base, keepThread: false })).toBe('scroll')
    // Undefined layout setting defaults to scrolling.
    expect(rowMode({ ...base, layout: undefined })).toBe('kept')
  })

  it('computes column widths for each mode', () => {
    // On a phone, cards: alone, the ground either side; beside others, the next one's edge peeking in too.
    expect(columnWidths('narrow', 400, [undefined], [640])).toEqual([384])
    expect(columnWidths('narrow', 400, [undefined, undefined], [640, 640])).toEqual([356, 356])
    expect(phoneStep(400)).toBe(364)
    expect(columnWidths('stack', 1236, [480, undefined, undefined], [640, 640, 640])).toEqual([480, 720, 720])
    expect(columnWidths('mat', 1436, [undefined], [700])).toEqual([700])
    expect(columnWidths('alone', 1000, [undefined], [wholeOf(1000)])).toEqual([wholeOf(1000)])
    expect(columnWidths('kept', 1236, [600, undefined], [640, 640])).toEqual([600, 600])
    expect(columnWidths('scroll', 1236, [600, undefined], [640, 640])).toEqual([600, 640])
  })

  it('uses the row less a peek for portrait tablet scroll defaults only', () => {
    const px = [undefined, 475, undefined]
    const defaults = [640, 640, 420]
    expect(columnWidths('scroll', 960, px, defaults, true)).toEqual([924, 475, 924])
    expect(columnWidths('scroll', 960, px, defaults, false)).toEqual([640, 475, 420])
    expect(columnWidths('kept', 960, px, defaults, true)).toEqual([544, 475, 380])
    expect(columnWidths('stack', 960, px, defaults, true)).toEqual([544, 380, 380])
  })

  it("finds the card a phone's row rests on, and none between two", () => {
    // Three cards 356 wide in a 400 row: 1100 long, scrolling 700; the middle one centred at 350, the last at the end.
    const rests = phoneRests(400, 700, 3)
    expect(rests).toEqual([0, 350, 700])
    expect(phoneRestingAt(0, rests)).toBe(0)
    expect(phoneRestingAt(350, rests)).toBe(1)
    expect(phoneRestingAt(700, rests)).toBe(2)
    expect(phoneRestingAt(12, rests)).toBeUndefined()
    expect(phoneRestingAt(520, rests)).toBeUndefined()
    // Alone, the card fills the row less the ground: it rests at the start.
    expect(phoneRests(400, 0, 1)).toEqual([0])
  })

  it('computes each column visibility for maximized, stacked, kept and scrolling modes', () => {
    const keys = ['thread', 'a', 'b']
    const widths = [400, 400, 400]
    // Maximized: only the maximized column is shown; the rest are behind.
    expect(columnVisibility({ mode: 'scroll', keys, widths, scrolled: 0, rowWidth: 800, front: 'a', maximized: 'b' })).toEqual([
      { shown: 0, away: 'behind' },
      { shown: 0, away: 'behind' },
      { shown: 1, away: undefined },
    ])
    // Stacked: thread and front pane are shown; others behind.
    expect(columnVisibility({ mode: 'stack', keys, widths, scrolled: 0, rowWidth: 800, front: 'a', maximized: undefined })).toEqual([
      { shown: 1, away: undefined },
      { shown: 1, away: undefined },
      { shown: 0, away: 'behind' },
    ])
    // Kept: thread is always shown; a scrolled past the thread is left, b is in view.
    expect(columnVisibility({ mode: 'kept', keys, widths, scrolled: 408, rowWidth: 808, front: 'a', maximized: undefined })).toEqual([
      { shown: 1, away: undefined },
      { shown: 0, away: 'left' },
      { shown: 1, away: undefined },
    ])
    // Scrolled: column 0 is to the left, column 1 is in view, column 2 is to the right.
    expect(columnVisibility({ mode: 'scroll', keys, widths, scrolled: 408, rowWidth: 400, front: 'a', maximized: undefined })).toEqual([
      { shown: 0, away: 'left' },
      { shown: 1, away: undefined },
      { shown: 0, away: 'right' },
    ])
  })

  it('decides what sits past the last column', () => {
    expect(rowTail('narrow', 200, true)).toBe('none')
    expect(rowTail('stack', 200, true)).toBe('none')
    expect(rowTail('alone', 200, true)).toBe('none')
    expect(rowTail('mat', 200, true)).toBe('mat')
    expect(rowTail('scroll', REST_MAT + MAT_END, true)).toBe('bare-mat')
    expect(rowTail('kept', REST_MAT + MAT_END - 1, true)).toBe('tail')
    expect(rowTail('scroll', REST_MAT + MAT_END + 100, false)).toBe('tail')
  })
})
