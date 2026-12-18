// The sidebar's edge, wide: dragged, it makes the open sidebar wider or narrower (between MIN_WIDTH and MAX_WIDTH, and
// no more than MAX_SHARE of the window, kept as an app setting); dragged short of COLLAPSE_AT it collapses to its column,
// and past the column it hides, the sidebar dimmed meanwhile. Collapsed or hidden, dragging it out opens it again at the
// width it's dragged to. A double click puts the width back. Clicked (let go before it's moved sidebar-width.ts's
// CLICK_SLOP), it collapses the open sidebar or opens the collapsed one (a hidden one shows collapsed): open at a width a
// double click would put back, a moment after the click, once it's clear no second one is coming.
import { useEffect, useRef, useState, type CSSProperties, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent } from 'react'
import { useAppSetting } from './client.ts'
import { useSidebar } from './state.tsx'
import type { SidebarShown } from './sidebar-mode.ts'
import { COLLAPSED_WIDTH, DEFAULT_WIDTH, dragSidebar, isClick, release, SIDEBAR_WIDTH, sidebarWidth, type Dragged } from '../shared/sidebar-width.ts'

/** How long a click on the edge waits for a second one (a double click puts the width back) before it hides the sidebar. */
const DOUBLE_CLICK_MS = 250

type Drag = Dragged & { done?: boolean }

/**
 * The width as the window opened (the setting's, in its address from the main process: the skeleton's in index.html
 * too), until the setting itself comes: the app's first frames as wide as what they take the place of.
 */
const OPENED_WIDTH = typeof location === 'undefined' ? undefined : Number(new URLSearchParams(location.search).get('sidebar')) || undefined

/**
 * For the window: how the sidebar shows (as kept, or as a drag would leave it: `shown`), its width as a style for
 * `.app` (`--superego-sidebar`, which the title bar's measures follow too; the column's, collapsed), whether a drag
 * would hide it, and the edge to drag, to go after the sidebar.
 */
export function useSidebarEdge() {
  const [kept, keep] = useAppSetting<number>(SIDEBAR_WIDTH)
  const stored = sidebarWidth(kept ?? OPENED_WIDTH)
  const windowWidth = useWindowWidth()
  const sidebar = useSidebar()
  // While dragged, and after until the setting comes back with the new width: then it's the setting's again.
  const [drag, setDrag] = useState<Drag>()
  useEffect(() => setDrag((d) => d?.done ? undefined : d), [stored])
  const width = sidebarWidth(drag?.width ?? stored, windowWidth)
  // Dragged to hide it, it stays as it was meanwhile, dimmed; dragged out from hidden, it shows nothing until collapsed.
  const shown: SidebarShown = drag && !drag.done ? (drag.to === 'hidden' ? sidebar.shown : drag.to) : sidebar.shown

  const show = (to: SidebarShown) => sidebar.show(to)
  // A new width: shown at once, and kept.
  const settle = (next: number) => {
    setDrag({ width: next, to: 'open', done: true })
    void keep(next).catch((error) => { console.error(error); setDrag(undefined) })
  }
  // A click's collapsing, waiting to see whether it's a double click's first.
  const pending = useRef<ReturnType<typeof setTimeout>>(undefined)
  useEffect(() => () => clearTimeout(pending.current), [])
  const down = (event: ReactPointerEvent<HTMLElement>) => {
    if (event.button !== 0) return
    const startX = event.clientX
    const startY = event.clientY
    const was = sidebar.shown
    const start = was === 'open' ? width : was === 'collapsed' ? COLLAPSED_WIDTH : 0
    let last: Dragged | undefined
    // Moved no further than CLICK_SLOP yet: let go now, it's a click.
    let still = true
    const move = (e: PointerEvent) => {
      if (still && isClick(e.clientX - startX, e.clientY - startY)) return
      still = false
      last = dragSidebar(start + e.clientX - startX, window.innerWidth)
      setDrag(last)
    }
    const root = document.documentElement
    const up = (e: PointerEvent) => {
      root.classList.remove('is-resizing-columns')
      window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); window.removeEventListener('pointercancel', up)
      if (still) {
        if (e.type === 'pointerup') click(was)
        return
      }
      const then = release(last, stored)
      if (typeof then === 'number') { settle(then); show('open') } else {
        setDrag(undefined)
        if (then) show(then)
      }
    }
    root.classList.add('is-resizing-columns')
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
    window.addEventListener('pointercancel', up)
    event.preventDefault()
    event.stopPropagation()
  }
  /** A click on the edge: collapsed or hidden, it shows a step out at once; open, it collapses, after a moment if a double click would reset it. */
  const click = (was: SidebarShown) => {
    if (pending.current !== undefined) { clearTimeout(pending.current); pending.current = undefined; return }
    if (was !== 'open') return show(was === 'hidden' ? 'collapsed' : 'open')
    if (stored === DEFAULT_WIDTH) return show('collapsed')
    pending.current = setTimeout(() => { pending.current = undefined; show('collapsed') }, DOUBLE_CLICK_MS)
  }
  const reset = (event: ReactMouseEvent<HTMLElement>) => {
    clearTimeout(pending.current)
    pending.current = undefined
    if (sidebar.shown === 'open' && stored !== DEFAULT_WIDTH) { event.preventDefault(); settle(DEFAULT_WIDTH) }
  }
  const hint = sidebar.shown === 'open' ? 'Click to collapse the sidebar, drag to resize, double-click to reset' : 'Click to open the sidebar, drag to resize'
  return {
    shown,
    style: { '--superego-sidebar': `${shown === 'collapsed' ? COLLAPSED_WIDTH : width}px` } as CSSProperties,
    hiding: drag?.to === 'hidden' && !drag.done,
    edge: (
      <div className={`app__edge ${drag && !drag.done ? 'is-dragged' : ''}`} onPointerDown={down} onDoubleClick={reset}
        role="separator" aria-orientation="vertical" aria-label={sidebar.shown === 'open' ? 'Resize or collapse sidebar' : 'Open sidebar'} title={hint} />
    ),
  }
}

/** The window's width, as it's resized. */
function useWindowWidth() {
  const [width, setWidth] = useState(window.innerWidth)
  useEffect(() => {
    const resize = () => setWidth(window.innerWidth)
    window.addEventListener('resize', resize)
    return () => window.removeEventListener('resize', resize)
  }, [])
  return width
}
