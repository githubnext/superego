// Snapping what's dragged or resized: lined up with what's near (edges and centres) within SNAP_PX on the screen, at any
// zoom; else to the grid; the guides for what it's lined up with; and the dot grid's levels as the view zooms out.
import { describe, expect, it } from 'vitest'
import { GRID, gridLevels, snapMove, snapResize, SNAP_PX } from '../src/snap.ts'

const box = (x: number, y: number, w = 100, h = 100) => ({ x, y, w, h })

describe('moving', () => {
  it('puts its top left on the grid where nothing is near', () => {
    expect(snapMove(box(1013, 1987), [], { z: 1, grid: GRID })).toMatchObject({ dx: 1000 - 1013, dy: 2000 - 1987, guides: [] })
    expect(snapMove(box(1021, -21), [], { z: 1, grid: GRID })).toMatchObject({ dx: 1040 - 1021, dy: -40 + 21 })
    // No grid: where it was put.
    expect(snapMove(box(1013, 1987), [], { z: 1, grid: false })).toMatchObject({ dx: 0, dy: 0 })
  })

  it('lines its edges and centre up with another\'s within SNAP_PX on the screen, guides drawn', () => {
    const other = box(500, 0, 200, 100)
    // Its left 4 px right of the other's right edge: lined up with it, by a line spanning both (down on the grid).
    const s = snapMove(box(704, 300), [other], { z: 1, grid: GRID })
    expect([s.dx, s.dy]).toEqual([-4, 20])
    expect(s.guides).toEqual([{ axis: 'x', at: 700, from: 0, to: 420 }])
    // Centres: 650 + 3 against 600.
    expect(snapMove(box(553, 300), [other], { z: 1, grid: false }).dx).toBe(-3)
    // Top edges, on the other axis, while across it's on the grid.
    const t = snapMove(box(1013, 5), [other], { z: 1, grid: GRID })
    expect([t.dx, t.dy]).toEqual([-13, -5])
    // As tall as it: its top, middle and bottom all lined up.
    expect(t.guides).toEqual([0, 50, 100].map((at) => ({ axis: 'y', at, from: 500, to: 1100 })))
  })

  it('takes the nearest, and lines up past what a grid step would', () => {
    // Left 5 off 500 (the other's left), centre 3.5 off 600, right 2 off 700 (its right): the right wins.
    expect(snapMove(box(505, 300, 197), [box(500, 0, 200, 100)], { z: 1, grid: GRID }).dx).toBe(-2)
    // 3 px off another's edge at 707: there, not the grid's 720.
    expect(snapMove(box(710, 300), [box(607, 0)], { z: 1, grid: GRID }).dx).toBe(-3)
  })

  it('reaches as far on the screen at every zoom', () => {
    const other = box(0, 0, 1000, 1000)
    const off = (px: number, z: number) => box(1000 + px / z, 5000, 400, 400)
    for (const z of [0.05, 0.25, 1, 4]) {
      expect(snapMove(off(SNAP_PX - 1, z), [other], { z, grid: false }).dx).toBeCloseTo(-(SNAP_PX - 1) / z)
      expect(snapMove(off(SNAP_PX + 1, z), [other], { z, grid: false }).dx).toBe(0)
    }
  })

  it('a guide spans everything on its line', () => {
    const s = snapMove(box(1002, 500), [box(1000, 0), box(1000, 1000), box(2000, 500)], { z: 1, grid: false })
    expect(s.dx).toBe(-2)
    expect(s.guides.filter((g) => g.axis === 'x' && g.at === 1000)).toEqual([{ axis: 'x', at: 1000, from: 0, to: 1100 }])
    // And level with the one beside it, across.
    expect(s.guides.filter((g) => g.axis === 'y').map((g) => g.at).sort()).toEqual([500, 550, 600])
  })
})

describe('resizing', () => {
  it('puts its right edge on the grid, or lines it up with what is near', () => {
    expect(snapResize(box(0, 0, 1000, 500), 1013, [], { z: 1, grid: GRID })).toEqual({ w: 1000, guides: [] })
    expect(snapResize(box(20, 0, 1000, 500), 1013, [], { z: 1, grid: GRID }).w).toBe(1020)
    const r = snapResize(box(0, 0, 1000, 500), 1196, [box(1200, 700, 300, 100)], { z: 1, grid: GRID })
    expect(r.w).toBe(1200)
    expect(r.guides).toEqual([{ axis: 'x', at: 1200, from: 0, to: 800 }])
  })

  it('with a ratio, lines its bottom up too, whichever is nearer', () => {
    // Half as tall as wide: at 1013 wide its bottom's at 506.5, 1.5 over another's top at 505.
    const r = snapResize(box(0, 0, 1000, 500), 1013, [box(3000, 505, 100, 100)], { z: 1, grid: GRID, ratio: 0.5 })
    expect(r.w).toBe(1010)
    expect(r.guides).toEqual([{ axis: 'y', at: 505, from: 0, to: 3100 }])
  })

  it('no narrower than it may be', () => {
    expect(snapResize(box(0, 0, 100, 100), 61, [box(57, 300)], { z: 1, grid: GRID, least: 60 }).w).toBe(61)
  })
})

it('the dot grid thins out zoomed out: never closer than 8px, the finer fading in from 8 to 16', () => {
  expect(gridLevels(1)).toEqual({ fine: 40, coarse: 200, fade: 1 })
  expect(gridLevels(0.3)).toMatchObject({ fine: 12, fade: 0.5 })
  expect(gridLevels(0.1)).toMatchObject({ fine: 20, coarse: 100, fade: 1 })
  for (let z = 0.02; z < 4; z *= 1.1) expect(gridLevels(z).fine).toBeGreaterThanOrEqual(8)
})
