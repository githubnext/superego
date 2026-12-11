// Touch selection on the terminal's canvas: ghostty-web's SelectionManager listens only to mouse events, and its
// canvas's touchend focuses the hidden textarea (popping the on-screen keyboard). On a touch screen:
//   - Tap: clears any selection and lets the tap focus the terminal (opening the keyboard).
//   - Vertical drag: scrolls the terminal's scrollback without focusing the keyboard.
//   - Long-press (~400ms): selects the word under the finger (or the cell, if whitespace) without focusing the
//     keyboard; keeping the finger down and dragging extends the selection across cells and lines.
//   - Draggable start/end handles appear at the selection's edges so the user can fine-tune either end after lifting
//     their finger, alongside a Copy action (a direct tap, which iOS Safari requires for clipboard writes).
import type { Terminal } from 'ghostty-web'

export const LONG_PRESS_MS = 400
const MOVE_SLOP_PX = 8

export type Cell = { col: number; row: number }

export type SelectionGeometry = {
  start: { x: number; y: number }
  end: { x: number; y: number }
  cellHeight: number
}

export type TouchSelectionState = {
  /** Whether a touch-driven selection is active (controls handles and the Copy action). */
  active: boolean
  /** Selected text, trimmed as ghostty-web returns it. */
  text: string
  /** Pixel coordinates of the selection's start/end edges relative to the screen element, when visible. */
  geometry: SelectionGeometry | null
}

export type TouchSelectionHandle = {
  /** Begin dragging the 'start' or 'end' selection handle from a touchstart event. */
  startHandleDrag(which: 'start' | 'end', event: TouchEvent): void
  /** Clear the current selection and exit touch selection state. */
  clear(): void
  /** Recompute handle geometry (after resize or scroll). */
  refresh(): void
  /** Detach all listeners and timers. */
  dispose(): void
}

type CellRange = { startCol: number; startRow: number; endCol: number; endRow: number }

/** Cell dimensions in CSS pixels for `term`'s canvas. */
export function cellMetrics(term: Terminal, canvas: HTMLCanvasElement): { width: number; height: number } {
  const rect = canvas.getBoundingClientRect()
  const width = rect.width > 0 && term.cols > 0 ? rect.width / term.cols : 8
  const height = rect.height > 0 && term.rows > 0 ? rect.height / term.rows : 16
  return { width, height }
}

/** Convert a viewport client point to a clamped terminal cell (col, viewport row). */
export function clientToCell(term: Terminal, canvas: HTMLCanvasElement, clientX: number, clientY: number): Cell {
  const rect = canvas.getBoundingClientRect()
  const { width, height } = cellMetrics(term, canvas)
  const col = Math.floor((clientX - rect.left) / width)
  const row = Math.floor((clientY - rect.top) / height)
  return {
    col: Math.max(0, Math.min(col, Math.max(0, term.cols - 1))),
    row: Math.max(0, Math.min(row, Math.max(0, term.rows - 1))),
  }
}

/** Read the visible line at viewport `row` (0 = top of visible viewport) as a string. */
function viewportLineText(term: Terminal, row: number): string {
  const buffer = term.buffer.active
  // `buffer.length` is scrollback + rows; `term.getViewportY()` is lines scrolled back from the bottom.
  const scrollback = Math.max(0, buffer.length - term.rows)
  const viewportY = Math.max(0, Math.floor(term.getViewportY()))
  const absRow = scrollback - viewportY + row
  return buffer.getLine(absRow)?.translateToString(false) ?? ''
}

/** Word boundaries (inclusive columns) around `col` on `line`, or null if `col` is not on a word character. */
export function wordAt(line: string, col: number): { startCol: number; endCol: number } | null {
  const isWord = (ch: string | undefined) => Boolean(ch && /[\w./:@~-]/.test(ch))
  if (!isWord(line[col])) return null
  let startCol = col
  while (startCol > 0 && isWord(line[startCol - 1])) startCol--
  let endCol = col
  while (endCol < line.length - 1 && isWord(line[endCol + 1])) endCol++
  return { startCol, endCol }
}

/** Compare two cells in reading order (negative if a < b, 0 if equal, positive if a > b). */
function compareCells(a: Cell, b: Cell): number {
  return a.row !== b.row ? a.row - b.row : a.col - b.col
}

/** Apply an inclusive viewport range `(from .. to)` to `term` using `term.select`. */
function selectRange(term: Terminal, from: Cell, to: Cell) {
  const [start, end] = compareCells(from, to) <= 0 ? [from, to] : [to, from]
  const length = (end.row - start.row) * term.cols + (end.col - start.col) + 1
  term.select(start.col, start.row, Math.max(1, length))
}

/** Compute handle positions relative to `screen` from `term.getSelectionPosition()`. */
function selectionGeometry(term: Terminal, screen: HTMLElement, canvas: HTMLCanvasElement): SelectionGeometry | null {
  const pos = term.getSelectionPosition()
  if (!pos) return null
  const screenRect = screen.getBoundingClientRect()
  const canvasRect = canvas.getBoundingClientRect()
  const { width, height } = cellMetrics(term, canvas)
  const offsetX = canvasRect.left - screenRect.left
  const offsetY = canvasRect.top - screenRect.top
  return {
    start: { x: offsetX + pos.start.x * width, y: offsetY + pos.start.y * height },
    end: { x: offsetX + (pos.end.x + 1) * width, y: offsetY + pos.end.y * height },
    cellHeight: height,
  }
}

/**
 * Attach mobile/touch selection, scroll, and handle-drag behaviour to a mounted ghostty-web `Terminal`.
 * Mouse interaction is left completely untouched.
 */
export function attachTouchSelection(
  term: Terminal,
  screen: HTMLElement,
  onChange: (state: TouchSelectionState) => void,
): TouchSelectionHandle {
  const canvas = screen.querySelector('canvas')
  if (!canvas) {
    return { startHandleDrag() {}, clear() {}, refresh() {}, dispose() {} }
  }

  let touchOwned = false
  let mode: 'idle' | 'pending' | 'selecting' | 'scrolling' | 'handle' = 'idle'
  let touchId: number | null = null
  let startX = 0
  let startY = 0
  let lastScrollY = 0
  let scrollRemainder = 0
  let pressTimer: ReturnType<typeof setTimeout> | undefined
  let anchorStart: Cell | null = null
  let anchorEnd: Cell | null = null
  let activeHandle: 'start' | 'end' | null = null
  let handleFixed: Cell | null = null

  const clearTimer = () => {
    if (pressTimer !== undefined) {
      clearTimeout(pressTimer)
      pressTimer = undefined
    }
  }

  const emit = () => {
    if (!touchOwned || !term.hasSelection()) {
      touchOwned = false
      onChange({ active: false, text: '', geometry: null })
      return
    }
    const text = term.getSelection()
    onChange({
      active: true,
      text,
      geometry: selectionGeometry(term, screen, canvas),
    })
  }

  const findTouch = (list: TouchList, id: number | null): Touch | undefined => {
    if (id === null) return list[0]
    for (let i = 0; i < list.length; i++) {
      if (list[i]!.identifier === id) return list[i]
    }
    return undefined
  }

  const startLongPressSelection = (clientX: number, clientY: number) => {
    mode = 'selecting'
    touchOwned = true
    const cell = clientToCell(term, canvas, clientX, clientY)
    const word = wordAt(viewportLineText(term, cell.row), cell.col)
    if (word) {
      anchorStart = { col: word.startCol, row: cell.row }
      anchorEnd = { col: word.endCol, row: cell.row }
      selectRange(term, anchorStart, anchorEnd)
    } else {
      anchorStart = cell
      anchorEnd = cell
      // Ensure a single cell selects at least 1 character (hasSelection() requires start != end unless length >= 2;
      // selecting to col + 1 when possible gives a visible 1-cell highlight).
      selectRange(term, cell, { col: Math.min(cell.col + 1, Math.max(0, term.cols - 1)), row: cell.row })
    }
    // Blur the hidden textarea so the on-screen keyboard stays down while selecting.
    const active = document.activeElement
    if (active instanceof HTMLElement && screen.contains(active)) active.blur()
    emit()
  }

  const onCanvasTouchStart = (event: TouchEvent) => {
    if (event.touches.length !== 1) {
      clearTimer()
      if (mode === 'pending') mode = 'idle'
      return
    }
    const touch = event.touches[0]!
    touchId = touch.identifier
    startX = touch.clientX
    startY = touch.clientY
    lastScrollY = touch.clientY
    scrollRemainder = 0
    mode = 'pending'
    clearTimer()
    pressTimer = setTimeout(() => {
      pressTimer = undefined
      if (mode === 'pending') startLongPressSelection(startX, startY)
    }, LONG_PRESS_MS)
  }

  const onCanvasTouchMove = (event: TouchEvent) => {
    const touch = findTouch(event.touches, touchId)
    if (!touch) return
    if (mode === 'pending') {
      const dx = touch.clientX - startX
      const dy = touch.clientY - startY
      if (Math.hypot(dx, dy) > MOVE_SLOP_PX) {
        clearTimer()
        // Vertical drag scrolls the terminal's scrollback; horizontal drag is left to the pane strip's swipe.
        if (Math.abs(dy) >= Math.abs(dx)) {
          mode = 'scrolling'
          lastScrollY = touch.clientY
        } else {
          mode = 'idle'
        }
      }
      return
    }
    if (mode === 'scrolling') {
      event.preventDefault()
      const { height } = cellMetrics(term, canvas)
      const deltaY = lastScrollY - touch.clientY + scrollRemainder
      lastScrollY = touch.clientY
      const lines = Math.trunc(deltaY / height)
      scrollRemainder = deltaY - lines * height
      if (lines !== 0) {
        term.scrollLines(lines)
        if (touchOwned) emit()
      }
      return
    }
    if (mode === 'selecting' && anchorStart && anchorEnd) {
      event.preventDefault()
      const cell = clientToCell(term, canvas, touch.clientX, touch.clientY)
      if (compareCells(cell, anchorStart) < 0) {
        selectRange(term, cell, anchorEnd)
      } else {
        selectRange(term, anchorStart, cell)
      }
      emit()
    }
  }

  const onCanvasTouchEnd = (event: TouchEvent) => {
    const touch = findTouch(event.changedTouches, touchId)
    if (!touch && mode !== 'idle') return
    clearTimer()
    const ended = mode
    mode = 'idle'
    touchId = null
    if (ended === 'selecting' || ended === 'scrolling') {
      // Prevent ghostty-web's canvas touchend listener from focusing the hidden textarea (popping the keyboard).
      event.preventDefault()
      return
    }
    // Plain tap: if a touch selection was up, clear it and still let the tap focus the terminal.
    if (ended === 'pending' && (touchOwned || term.hasSelection())) {
      touchOwned = false
      if (term.hasSelection()) term.clearSelection()
      onChange({ active: false, text: '', geometry: null })
    }
  }

  const onCanvasTouchCancel = () => {
    clearTimer()
    mode = 'idle'
    touchId = null
  }

  const onDocumentTouchMove = (event: TouchEvent) => {
    if (mode !== 'handle' || !activeHandle || !handleFixed) return
    const touch = findTouch(event.touches, touchId)
    if (!touch) return
    event.preventDefault()
    const cell = clientToCell(term, canvas, touch.clientX, touch.clientY)
    selectRange(term, handleFixed, cell)
    emit()
  }

  const onDocumentTouchEnd = (event: TouchEvent) => {
    if (mode !== 'handle') return
    if (!findTouch(event.changedTouches, touchId)) return
    event.preventDefault()
    mode = 'idle'
    touchId = null
    activeHandle = null
    handleFixed = null
    emit()
  }

  const onContextMenu = (event: MouseEvent) => {
    // Suppress the browser's context menu while a touch selection gesture is active.
    if (mode === 'selecting' || touchOwned) event.preventDefault()
  }

  // Capture on touchend so we can call preventDefault() before ghostty-web's own canvas touchend listener runs.
  canvas.addEventListener('touchstart', onCanvasTouchStart, { passive: true })
  canvas.addEventListener('touchmove', onCanvasTouchMove, { passive: false })
  canvas.addEventListener('touchend', onCanvasTouchEnd, { capture: true, passive: false })
  canvas.addEventListener('touchcancel', onCanvasTouchCancel, { passive: true })
  canvas.addEventListener('contextmenu', onContextMenu)
  document.addEventListener('touchmove', onDocumentTouchMove, { passive: false })
  document.addEventListener('touchend', onDocumentTouchEnd, { passive: false })
  document.addEventListener('touchcancel', onDocumentTouchEnd, { passive: true })

  const selSub = term.onSelectionChange(() => {
    if (touchOwned) emit()
  })
  const scrollSub = term.onScroll(() => {
    if (touchOwned) emit()
  })
  const resizeSub = term.onResize(() => {
    if (touchOwned) emit()
  })

  const currentRange = (): CellRange | null => {
    const pos = term.getSelectionPosition()
    if (!pos) return null
    return { startCol: pos.start.x, startRow: pos.start.y, endCol: pos.end.x, endRow: pos.end.y }
  }

  return {
    startHandleDrag(which, event) {
      const range = currentRange()
      const touch = event.touches[0]
      if (!range || !touch) return
      event.preventDefault()
      event.stopPropagation()
      clearTimer()
      touchOwned = true
      mode = 'handle'
      activeHandle = which
      touchId = touch.identifier
      handleFixed = which === 'start'
        ? { col: range.endCol, row: range.endRow }
        : { col: range.startCol, row: range.startRow }
    },
    clear() {
      clearTimer()
      touchOwned = false
      mode = 'idle'
      touchId = null
      activeHandle = null
      handleFixed = null
      if (term.hasSelection()) term.clearSelection()
      onChange({ active: false, text: '', geometry: null })
    },
    refresh() {
      if (touchOwned) emit()
    },
    dispose() {
      clearTimer()
      canvas.removeEventListener('touchstart', onCanvasTouchStart)
      canvas.removeEventListener('touchmove', onCanvasTouchMove)
      canvas.removeEventListener('touchend', onCanvasTouchEnd, { capture: true })
      canvas.removeEventListener('touchcancel', onCanvasTouchCancel)
      canvas.removeEventListener('contextmenu', onContextMenu)
      document.removeEventListener('touchmove', onDocumentTouchMove)
      document.removeEventListener('touchend', onDocumentTouchEnd)
      document.removeEventListener('touchcancel', onDocumentTouchEnd)
      selSub.dispose()
      scrollSub.dispose()
      resizeSub.dispose()
    },
  }
}
