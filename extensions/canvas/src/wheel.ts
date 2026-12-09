/** Whose a wheel is (a trackpad's two-finger scroll or pinch, or a mouse's wheel) over the board: the board's, which pans
 *  or zooms, or an element's that scrolls itself. A gesture is whose it began on, to its end: a pan carries on over a
 *  prompt's field or a pin's note slid under the pointer, a field's scroll doesn't turn into a pan at its end. Begun on
 *  a field being edited that can scroll that way, it's the field's (a pinch never: that's the board's zoom); on a pane
 *  of its own over the board (`data-sc-scroll`: the drawer, a focused frame), the pane's; anywhere else, the board's. */
export type WheelOwner = 'board' | Element
export type WheelGesture = { owner: WheelOwner; at: number }

/** Wheel events further apart than this (ms) are gestures of their own; a trackpad's, momentum too, come every frame. */
export const GESTURE_GAP = 200

const FIELD = 'textarea, input, [contenteditable]:not([contenteditable="false"])'

export function wheelOwner(e: WheelEvent, board: Element, last: WheelGesture | undefined, now: number): WheelOwner {
  const zoom = e.ctrlKey || e.metaKey
  if (last && now - last.at < GESTURE_GAP && (last.owner === 'board' || (board.contains(last.owner) && !(zoom && last.owner.matches(FIELD))))) return last.owner
  for (let el = e.target instanceof Element ? e.target : null; el && el !== board && board.contains(el); el = el.parentElement) {
    if (el.matches(FIELD)) {
      if (!zoom && el === document.activeElement && canScroll(el, e.deltaX, e.deltaY)) return el
    } else if (el.hasAttribute('data-sc-scroll')) return el
  }
  return 'board'
}

/** Whether a scroll by this much would move it at all: some of it is out of sight that way. */
export function canScroll(el: Element, dx: number, dy: number): boolean {
  const down = el.scrollHeight - el.clientHeight - el.scrollTop
  const right = el.scrollWidth - el.clientWidth - el.scrollLeft
  return (dy > 0 && down > 1) || (dy < 0 && el.scrollTop > 0) || (dx > 0 && right > 1) || (dx < 0 && el.scrollLeft > 0)
}
