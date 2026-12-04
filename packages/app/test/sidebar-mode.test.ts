// The sidebar, open, collapsed or hidden: one state, which ⌘/, its button and its edge all change; ⌘/ going between
// open and collapsed, a hidden one coming back collapsed; a tight window collapsing an open one by itself.
import { describe, expect, it } from 'vitest'
import { showSidebar, sidebarShown, sidebarStateOf, type SidebarMode } from '../src/renderer/sidebar-mode.ts'

const open: SidebarMode = { state: 'open', openTight: false }
const collapsed: SidebarMode = { state: 'collapsed', openTight: false }
const hidden: SidebarMode = { state: 'hidden', openTight: false }

describe('a wide window', () => {
  it('shows it as kept', () => {
    expect(sidebarShown(open, false)).toBe('open')
    expect(sidebarShown(collapsed, false)).toBe('collapsed')
    expect(sidebarShown(hidden, false)).toBe('hidden')
  })

  it('goes between open and collapsed; hidden, it comes back collapsed first', () => {
    expect(showSidebar(open, false)).toEqual(collapsed)
    expect(showSidebar(collapsed, false)).toEqual(open)
    expect(showSidebar(hidden, false)).toEqual(collapsed)
  })

  it('shows as asked, whatever it was', () => {
    expect(showSidebar(open, false, 'hidden')).toEqual(hidden)
    expect(showSidebar(hidden, false, 'open')).toEqual(open)
    expect(showSidebar(collapsed, false, 'collapsed')).toEqual(collapsed)
  })
})

describe('a tight window', () => {
  it('collapses an open one by itself', () => {
    expect(sidebarShown(open, true)).toBe('collapsed')
    expect(sidebarShown(hidden, true)).toBe('hidden')
  })

  it('opens it for as long as it is tight, and collapses it again without forgetting the window was left open', () => {
    const openTight = showSidebar(open, true)
    expect(openTight).toEqual({ state: 'open', openTight: true })
    expect(sidebarShown(openTight, true)).toBe('open')
    const again = showSidebar(openTight, true)
    expect(again).toEqual(open)
    expect(sidebarShown(again, true)).toBe('collapsed')
    expect(sidebarShown(again, false)).toBe('open')
  })

  it('collapsed there stays so once wide; hidden there, hidden', () => {
    expect(showSidebar(collapsed, true)).toEqual({ state: 'open', openTight: true })
    expect(showSidebar(hidden, true)).toEqual(collapsed)
    expect(showSidebar(open, true, 'hidden')).toEqual(hidden)
  })
})

it('reads what was kept: an older window’s, or nothing, as open', () => {
  expect(sidebarStateOf('collapsed')).toBe('collapsed')
  expect(sidebarStateOf('hidden')).toBe('hidden')
  expect(sidebarStateOf(true)).toBe('open')
  expect(sidebarStateOf(undefined)).toBe('open')
})
