// The sidebar's edge, wide: dragged, it makes the sidebar wider or narrower (between MIN_WIDTH and MAX_WIDTH, and no
// more than MAX_SHARE of the window, kept as an app setting); let go short of HIDE_AT, the sidebar hides (the open sidebar
// showing in the rail what it draws there while hidden, if anything). A double click puts the width back. Hidden, the
// edge is the rail's, and dragging out from it shows the sidebar at the width it's dragged to. Clicked (let go before it's
// moved sidebar-width.ts's CLICK_SLOP), it hides or shows the sidebar: shown at a width a double click would put back, a moment after the
// click, once it's clear no second one is coming.
import { useEffect, useRef, useState, type CSSProperties, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent } from 'react'
import { useAppSetting } from './client.ts'
import { useSidebar } from './state.tsx'
import { DEFAULT_WIDTH, dragSidebar, isClick, release, SIDEBAR_WIDTH, sidebarWidth } from './sidebar-width.ts'

/** How long a click on the edge waits for a second one (a double click puts the width back) before it hides the sidebar. */
const DOUBLE_CLICK_MS = 250

type Drag = { width: number; hides: boolean; done?: boolean }

/**
 * For the window: the sidebar's width as a style for `.app` (`--superego-sidebar`, which the
 * title bar's measures follow too), its class while a drag would hide it, and the edge to drag, to go after the sidebar.
 */
export function useSidebarEdge() {
  const [kept, keep] = useAppSetting<number>(SIDEBAR_WIDTH)
  const stored = sidebarWidth(kept)
  const windowWidth = useWindowWidth()
  const sidebar = useSidebar()
  // While dragged, and after until the setting comes back with the new width: then it's the setting's again.
  const [drag, setDrag] = useState<Drag>()
  useEffect(() => setDrag((d) => d?.done ? undefined : d), [stored])
  const width = sidebarWidth(drag?.width ?? stored, windowWidth)

  const hide = () => sidebar.show(false)
  const show = () => sidebar.show(true)
  // The sidebar is beside its edge, shown while what's in it draws something (app.css hides it otherwise).
  const shown = (edge: Element) => edge.previousElementSibling?.matches('.app__sidebar') === true && edge.previousElementSibling.getBoundingClientRect().width > 0

  // A new width: shown at once, and kept.
  const settle = (next: number) => {
    setDrag({ width: next, hides: false, done: true })
    void keep(next).catch((error) => { console.error(error); setDrag(undefined) })
  }
  // A click's hiding, waiting to see whether it's a double click's first.
  const pending = useRef<ReturnType<typeof setTimeout>>(undefined)
  useEffect(() => () => clearTimeout(pending.current), [])
  const down = (event: ReactPointerEvent<HTMLElement>) => {
    if (event.button !== 0) return
    const startX = event.clientX
    const startY = event.clientY
    const out = shown(event.currentTarget)
    // Dragged from the rail, the sidebar starts at no width, and comes out once it's dragged past HIDE_AT.
    const start = out ? width : 0
    let showing = out
    let last: Drag | undefined
    // Moved no further than CLICK_SLOP yet: let go now, it's a click.
    let still = true
    const move = (e: PointerEvent) => {
      if (still && isClick(e.clientX - startX, e.clientY - startY)) return
      still = false
      const next = dragSidebar(start + e.clientX - startX, window.innerWidth)
      if (!showing) {
        if (next.hides) return
        showing = true
        show()
      }
      last = next
      setDrag(next)
    }
    const root = document.documentElement
    const up = (e: PointerEvent) => {
      root.classList.remove('is-resizing-columns')
      window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); window.removeEventListener('pointercancel', up)
      if (still) {
        if (e.type === 'pointerup') click(out)
        return
      }
      const then = release(last, stored)
      if (typeof then !== 'number') {
        setDrag(undefined)
        if (then === 'hide') hide()
      } else settle(then)
    }
    root.classList.add('is-resizing-columns')
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
    window.addEventListener('pointercancel', up)
    event.preventDefault()
    event.stopPropagation()
  }
  /** A click on the edge: hidden, it shows at once; shown, it hides, after a moment if a double click would reset it. */
  const click = (out: boolean) => {
    if (pending.current !== undefined) { clearTimeout(pending.current); pending.current = undefined; return }
    if (!out) return show()
    if (stored === DEFAULT_WIDTH) return hide()
    pending.current = setTimeout(() => { pending.current = undefined; hide() }, DOUBLE_CLICK_MS)
  }
  const reset = (event: ReactMouseEvent<HTMLElement>) => {
    clearTimeout(pending.current)
    pending.current = undefined
    if (shown(event.currentTarget) && stored !== DEFAULT_WIDTH) settle(DEFAULT_WIDTH)
  }
  const hint = sidebar.hidden ? 'Click to show the sidebar, drag to resize' : 'Click to hide the sidebar, drag to resize, double-click to reset'
  return {
    style: { '--superego-sidebar': `${width}px` } as CSSProperties,
    hiding: Boolean(drag?.hides),
    edge: (
      <div className={`app__edge ${drag && !drag.done ? 'is-dragged' : ''}`} onPointerDown={down} onDoubleClick={reset}
        role="separator" aria-orientation="vertical" aria-label={sidebar.hidden ? 'Resize or show sidebar' : 'Resize or hide sidebar'} title={hint} />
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
