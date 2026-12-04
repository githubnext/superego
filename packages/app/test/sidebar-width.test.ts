// The sidebar's width as kept, and as its edge is dragged: held within its bounds, collapsing when let go short and
// hiding past the column.
import { describe, expect, it } from 'vitest'
import { CLICK_SLOP, COLLAPSE_AT, COLLAPSED_WIDTH, DEFAULT_WIDTH, dragSidebar, HIDE_AT, isClick, MAX_WIDTH, MIN_WIDTH, release, sidebarWidth, widest } from '../src/renderer/sidebar-width.ts'

describe('the width kept', () => {
  it('is the default until one is kept', () => {
    expect(sidebarWidth(undefined)).toBe(DEFAULT_WIDTH)
    expect(sidebarWidth(null)).toBe(DEFAULT_WIDTH)
    expect(sidebarWidth('300')).toBe(DEFAULT_WIDTH)
    expect(sidebarWidth(Number.NaN)).toBe(DEFAULT_WIDTH)
  })

  it('is brought within its bounds', () => {
    expect(sidebarWidth(300)).toBe(300)
    expect(sidebarWidth(MAX_WIDTH + 200)).toBe(MAX_WIDTH)
    expect(sidebarWidth(20)).toBe(MIN_WIDTH)
    expect(sidebarWidth(250.6)).toBe(251)
  })

  it('shows no wider than 40% of the window, nor narrower than its least, and comes back as the window widens', () => {
    expect(widest(1100)).toBe(MAX_WIDTH)
    expect(widest(800)).toBe(320)
    expect(widest(601)).toBe(240)
    expect(widest(400)).toBe(MIN_WIDTH)
    expect(sidebarWidth(400, 800)).toBe(320)
    expect(sidebarWidth(300, 800)).toBe(300)
    expect(sidebarWidth(undefined, 500)).toBe(200)
    expect(sidebarWidth(400, 300)).toBe(MIN_WIDTH)
    expect(sidebarWidth(400, 1200)).toBe(400)
  })
})

describe('dragging its edge', () => {
  it('follows the pointer between its least and its most', () => {
    expect(dragSidebar(300)).toEqual({ width: 300, to: 'open' })
    expect(dragSidebar(MAX_WIDTH + 1)).toEqual({ width: MAX_WIDTH, to: 'open' })
    expect(dragSidebar(2000)).toEqual({ width: MAX_WIDTH, to: 'open' })
  })

  it('holds at its least past it, collapses short of COLLAPSE_AT, and hides past the column', () => {
    expect(dragSidebar(MIN_WIDTH - 1)).toEqual({ width: MIN_WIDTH, to: 'open' })
    expect(dragSidebar(COLLAPSE_AT)).toEqual({ width: MIN_WIDTH, to: 'open' })
    expect(dragSidebar(COLLAPSE_AT - 1)).toEqual({ width: MIN_WIDTH, to: 'collapsed' })
    expect(dragSidebar(COLLAPSED_WIDTH)).toEqual({ width: MIN_WIDTH, to: 'collapsed' })
    expect(dragSidebar(HIDE_AT)).toEqual({ width: MIN_WIDTH, to: 'collapsed' })
    expect(dragSidebar(HIDE_AT - 1)).toEqual({ width: MIN_WIDTH, to: 'hidden' })
    expect(dragSidebar(-50)).toEqual({ width: MIN_WIDTH, to: 'hidden' })
  })

  it('stops at 40% of the window', () => {
    expect(dragSidebar(300, 700)).toEqual({ width: 280, to: 'open' })
    expect(dragSidebar(250, 700)).toEqual({ width: 250, to: 'open' })
  })
})

describe('letting go', () => {
  it('collapses or hides it short, keeps a new width, and opens it as it was for the same one', () => {
    expect(release(dragSidebar(HIDE_AT - 1), 300)).toBe('hidden')
    expect(release(dragSidebar(COLLAPSED_WIDTH), 300)).toBe('collapsed')
    expect(release(dragSidebar(150), 300)).toBe(MIN_WIDTH)
    expect(release(dragSidebar(360), 300)).toBe(360)
    expect(release(dragSidebar(300), 300)).toBe('open')
  })

  it('keeps the capped width when let go at the window\'s cap', () => {
    expect(release(dragSidebar(500, 700), 400)).toBe(280)
  })

  it('does nothing without a drag', () => {
    expect(release(undefined, 300)).toBeUndefined()
  })
})

describe('a press on the edge', () => {
  it('is a click until it moves further than CLICK_SLOP either way, then a drag', () => {
    expect(isClick(0, 0)).toBe(true)
    expect(isClick(CLICK_SLOP, -CLICK_SLOP)).toBe(true)
    expect(isClick(CLICK_SLOP + 1, 0)).toBe(false)
    expect(isClick(0, -(CLICK_SLOP + 1))).toBe(false)
  })
})
