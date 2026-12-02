// Bringing a column of the pane row (panes.tsx) into view: just far enough to show it whole, and beside what stands still
// at the row's start (the thread kept in view), not under it.
//
// That room isn't the row's scroll-padding: the thread kept in view is inside it, and the browser, bringing the caret of
// the thread's prompt into view as it's focused or typed in, would scroll the row back to show it beyond that padding.
// So the row's own scroll-padding is only the room at its sides, and the room the thread takes is reckoned here.
import { nearestScroll } from './pane-layout.ts'

export function bringColumnIntoView(column: HTMLElement, behavior: ScrollBehavior = 'auto') {
  const row = column.parentElement
  if (!row?.matches('.panes')) return
  const own = getComputedStyle(column)
  // Standing still itself (the thread kept in view), it's in view already.
  if (own.position === 'sticky') return
  const style = getComputedStyle(row)
  // What stands still at the start (the thread kept in view and its handle): the view starts after the last of them.
  let stuck = 0
  for (const child of row.children) {
    const at = getComputedStyle(child)
    if (at.position !== 'sticky' || at.left === 'auto' || at.visibility === 'hidden') continue
    stuck = Math.max(stuck, (parseFloat(at.left) || 0) + (child as HTMLElement).offsetWidth)
  }
  const scroll = row.scrollLeft
  const box = row.getBoundingClientRect()
  const it = column.getBoundingClientRect()
  const start = it.left - box.left - row.clientLeft + scroll - (parseFloat(own.scrollMarginLeft) || 0)
  const end = it.right - box.left - row.clientLeft + scroll + (parseFloat(own.scrollMarginRight) || 0)
  const from = scroll + (parseFloat(style.scrollPaddingLeft) || 0) + stuck
  const to = scroll + row.clientWidth - (parseFloat(style.scrollPaddingRight) || 0)
  const left = nearestScroll(scroll, start, end, from, to)
  if (Math.abs(left - scroll) >= 0.5) row.scrollTo({ left, behavior })
}
