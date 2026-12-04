// The sidebar, wide, is open, collapsed to a column of its projects (sidebar/collapsed.tsx), or hidden. One state, the
// window's: whatever changes it (⌘/, its button after the window's buttons, its edge) changes this, and the sidebar
// only draws it. ⌘/ and the button go between open and collapsed, a hidden one coming back collapsed first; dragging
// the edge past the column hides it. A tight window (media.ts's TIGHT) collapses an open one by itself; opened there, it
// stays so until the window is wide again.

/** How the sidebar shows. */
export type SidebarShown = 'open' | 'collapsed' | 'hidden'

/** `state`: kept across reloads, as the window was left. `openTight`: opened in a tight window, for as long as it's tight. */
export type SidebarMode = { state: SidebarShown; openTight: boolean }

/** How the sidebar shows, `tight` or not. */
export const sidebarShown = ({ state, openTight }: SidebarMode, tight: boolean): SidebarShown =>
  state === 'open' && tight && !openTight ? 'collapsed' : state

/**
 * The sidebar shown `to`; left out, ⌘/'s way: open to collapsed, collapsed or hidden to the next step out. Tight,
 * opening only opens it there, and collapsing only takes that back: the window as it was kept comes back once it's wide.
 */
export function showSidebar(mode: SidebarMode, tight: boolean, to?: SidebarShown): SidebarMode {
  const now = sidebarShown(mode, tight)
  const next = to ?? (now === 'open' ? 'collapsed' : now === 'collapsed' ? 'open' : 'collapsed')
  if (!tight) return { state: next, openTight: false }
  if (next === 'open') return { state: 'open', openTight: true }
  if (next === 'collapsed' && mode.state === 'open') return { state: 'open', openTight: false }
  return { state: next, openTight: false }
}

/** A kept state as it reads: anything else (nothing kept yet, or an older window's) is open. */
export const sidebarStateOf = (kept: unknown): SidebarShown => kept === 'collapsed' || kept === 'hidden' ? kept : 'open'
