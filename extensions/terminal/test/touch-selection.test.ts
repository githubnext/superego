// @vitest-environment happy-dom
// Mobile/touch selection in the Terminal pane:
// - Tap focuses the hidden textarea (opening the on-screen keyboard) and clears any active selection.
// - Long-press selects the word under the finger without focusing the textarea, shows draggable start/end handles
//   and a Copy action in the pane header, and dragging extends the selection across cells and lines.
// - Dragging a handle adjusts that end of the selection; tapping Copy copies the selected text via a user gesture;
//   tapping Clear dismisses the selection.
// - Vertical touch-drag scrolls the terminal's scrollback without popping the keyboard.
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { Ghostty, Terminal } from 'ghostty-web'
import type { Pane } from '@superegotools/protocol'
import { mountUi, testDaemon, type TestDaemon, type TestWindow } from '@superegotools/sdk/testing'
import { terminalExtension } from '../src/daemon.ts'
import { attachTouchSelection, LONG_PRESS_MS, wordAt, type TouchSelectionState } from '../src/touch-selection.ts'
import terminal from '../src/ui.tsx'

beforeAll(() => {
  const metrics = { width: 8, actualBoundingBoxAscent: 10, actualBoundingBoxDescent: 3, fontBoundingBoxAscent: 10, fontBoundingBoxDescent: 3 }
  const context = new Proxy({} as Record<string | symbol, unknown>, {
    get: (set, key) => key in set ? set[key] : key === 'measureText' ? () => metrics
      : key === 'getImageData' ? () => ({ data: [0, 0, 0, 255] }) : () => undefined,
    set: (set, key, value) => { set[key] = value; return true },
  })
  HTMLCanvasElement.prototype.getContext = (() => context) as never
})

/** Construct a TouchEvent in happy-dom with a single touch point. */
function touchEvent(type: 'touchstart' | 'touchmove' | 'touchend' | 'touchcancel', target: EventTarget, x: number, y: number, id = 1): TouchEvent {
  const touch = {
    identifier: id,
    target,
    clientX: x,
    clientY: y,
    pageX: x,
    pageY: y,
    screenX: x,
    screenY: y,
    radiusX: 1,
    radiusY: 1,
    rotationAngle: 0,
    force: 1,
  } as unknown as Touch
  const active = type === 'touchend' || type === 'touchcancel' ? [] : [touch]
  const event = new Event(type, { bubbles: true, cancelable: true }) as TouchEvent
  Object.defineProperties(event, {
    touches: { value: active },
    targetTouches: { value: active },
    changedTouches: { value: [touch] },
  })
  return event
}

function mockRect(el: Element, rect: { left: number; top: number; width: number; height: number }) {
  vi.spyOn(el, 'getBoundingClientRect').mockReturnValue({
    ...rect,
    right: rect.left + rect.width,
    bottom: rect.top + rect.height,
    x: rect.left,
    y: rect.top,
    toJSON: () => rect,
  } as DOMRect)
}

let daemon: TestDaemon | undefined
let ui: TestWindow | undefined
afterEach(async () => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  await ui?.unmount()
  ui = undefined
  await daemon?.close()
  daemon = undefined
  document.body.innerHTML = ''
})

describe('wordAt', () => {
  it('finds word boundaries including paths and flags, and returns null on spaces', () => {
    const line = 'git diff src/touch-selection.ts --stat'
    expect(wordAt(line, 1)).toEqual({ startCol: 0, endCol: 2 })
    expect(wordAt(line, 15)).toEqual({ startCol: 9, endCol: 30 })
    expect(wordAt(line, 34)).toEqual({ startCol: 32, endCol: 37 })
    expect(wordAt(line, 3)).toBeNull()
  })
})

describe('attachTouchSelection', () => {
  async function setup(lines: string[], cols = 40, rows = 10) {
    const ghostty = await Ghostty.load()
    const host = document.body.appendChild(document.createElement('div'))
    const term = new Terminal({ ghostty, cols, rows, scrollback: 100, smoothScrollDuration: 0 })
    term.open(host)
    for (let i = 0; i < lines.length; i++) {
      term.write(i < lines.length - 1 ? `${lines[i]}\r\n` : lines[i]!)
    }
    const canvas = host.querySelector('canvas')!
    const textarea = host.querySelector('textarea')!
    // 8px x 16px cells
    mockRect(host, { left: 10, top: 20, width: cols * 8, height: rows * 16 })
    mockRect(canvas, { left: 10, top: 20, width: cols * 8, height: rows * 16 })
    let state: TouchSelectionState = { active: false, text: '', geometry: null }
    const handle = attachTouchSelection(term, host, (next) => { state = next })
    return { term, host, canvas, textarea, handle, getState: () => state }
  }

  it('tap focuses the textarea and clears an existing touch selection', async () => {
    vi.useFakeTimers()
    const { term, canvas, textarea, handle, getState } = await setup(['hello world', 'second line'])
    try {
      // Plain tap focuses the textarea.
      canvas.dispatchEvent(touchEvent('touchstart', canvas, 10 + 16, 20 + 8))
      vi.advanceTimersByTime(50)
      canvas.dispatchEvent(touchEvent('touchend', canvas, 10 + 16, 20 + 8))
      expect(document.activeElement).toBe(textarea)
      expect(getState().active).toBe(false)

      // Long-press selects 'hello' and blurs the textarea.
      canvas.dispatchEvent(touchEvent('touchstart', canvas, 10 + 16, 20 + 8))
      vi.advanceTimersByTime(LONG_PRESS_MS)
      expect(getState().active).toBe(true)
      expect(getState().text).toBe('hello')
      expect(document.activeElement).not.toBe(textarea)
      canvas.dispatchEvent(touchEvent('touchend', canvas, 10 + 16, 20 + 8))
      expect(document.activeElement).not.toBe(textarea)

      // Subsequent tap clears the selection and focuses the textarea again.
      canvas.dispatchEvent(touchEvent('touchstart', canvas, 10 + 64, 20 + 8))
      vi.advanceTimersByTime(40)
      canvas.dispatchEvent(touchEvent('touchend', canvas, 10 + 64, 20 + 8))
      expect(term.hasSelection()).toBe(false)
      expect(getState().active).toBe(false)
      expect(document.activeElement).toBe(textarea)
    } finally {
      handle.dispose()
      term.dispose()
    }
  })

  it('long-press and drag extends selection across words and lines, and handle drag refines it', async () => {
    vi.useFakeTimers()
    const { term, canvas, textarea, handle, getState } = await setup(['alpha beta gamma', 'delta epsilon'])
    try {
      // Long-press on 'alpha' (col 2, row 0) -> selects 'alpha'.
      canvas.dispatchEvent(touchEvent('touchstart', canvas, 10 + 2 * 8 + 4, 20 + 8))
      vi.advanceTimersByTime(LONG_PRESS_MS)
      expect(getState().text).toBe('alpha')
      expect(getState().geometry).toEqual({
        start: { x: 0, y: 0 },
        end: { x: 5 * 8, y: 0 },
        cellHeight: 16,
      })

      // Drag finger to col 9 ('beta' end) on row 0 -> extends to 'alpha beta'.
      canvas.dispatchEvent(touchEvent('touchmove', canvas, 10 + 9 * 8 + 4, 20 + 8))
      expect(getState().text).toBe('alpha beta')

      // Drag down to row 1 col 4 ('delta' end) -> multi-line selection.
      canvas.dispatchEvent(touchEvent('touchmove', canvas, 10 + 4 * 8 + 4, 20 + 16 + 8))
      expect(getState().text).toBe('alpha beta gamma\ndelta')

      // Lift finger: selection stays active, keyboard does NOT focus.
      canvas.dispatchEvent(touchEvent('touchend', canvas, 10 + 4 * 8 + 4, 20 + 16 + 8))
      expect(document.activeElement).not.toBe(textarea)
      expect(getState().active).toBe(true)

      // Drag the start handle forward to col 6 ('beta') on row 0.
      handle.startHandleDrag('start', touchEvent('touchstart', canvas, 10, 20))
      document.dispatchEvent(touchEvent('touchmove', document, 10 + 6 * 8 + 4, 20 + 8))
      document.dispatchEvent(touchEvent('touchend', document, 10 + 6 * 8 + 4, 20 + 8))
      expect(getState().text).toBe('beta gamma\ndelta')
      expect(document.activeElement).not.toBe(textarea)

      // Drag the end handle back to row 0 col 9 ('beta' end).
      handle.startHandleDrag('end', touchEvent('touchstart', canvas, 10 + 5 * 8, 20 + 16))
      document.dispatchEvent(touchEvent('touchmove', document, 10 + 9 * 8 + 4, 20 + 8))
      document.dispatchEvent(touchEvent('touchend', document, 10 + 9 * 8 + 4, 20 + 8))
      expect(getState().text).toBe('beta')
    } finally {
      handle.dispose()
      term.dispose()
    }
  })

  it('vertical touch-drag scrolls scrollback without popping keyboard, and long-press selects in scrollback', async () => {
    vi.useFakeTimers()
    const lines = Array.from({ length: 30 }, (_, i) => `line-${String(i).padStart(2, '0')} token-${i}`)
    const { term, canvas, textarea, handle, getState } = await setup(lines, 40, 10)
    try {
      expect(term.getViewportY()).toBe(0)
      // Drag down by 5 rows (80px) -> scrolls back into history (viewportY increases).
      canvas.dispatchEvent(touchEvent('touchstart', canvas, 10 + 40, 20 + 20))
      canvas.dispatchEvent(touchEvent('touchmove', canvas, 10 + 40, 20 + 20 + 12)) // past slop
      canvas.dispatchEvent(touchEvent('touchmove', canvas, 10 + 40, 20 + 20 + 12 + 80)) // 5 rows down
      canvas.dispatchEvent(touchEvent('touchend', canvas, 10 + 40, 20 + 20 + 12 + 80))
      expect(term.getViewportY()).toBeGreaterThan(0)
      expect(document.activeElement).not.toBe(textarea)

      // Long-press on the top visible row in scrollback selects the word from that scrolled-back line, not row 0 of screen.
      const scrolledBack = term.getViewportY()
      const expectedLineIdx = lines.length - 10 - scrolledBack
      canvas.dispatchEvent(touchEvent('touchstart', canvas, 10 + 2 * 8 + 4, 20 + 8))
      vi.advanceTimersByTime(LONG_PRESS_MS)
      canvas.dispatchEvent(touchEvent('touchend', canvas, 10 + 2 * 8 + 4, 20 + 8))
      expect(getState().text).toBe(`line-${String(expectedLineIdx).padStart(2, '0')}`)
    } finally {
      handle.dispose()
      term.dispose()
    }
  })
})

describe('TerminalPane touch selection UI', () => {
  it('shows selection handles and header Copy/Clear actions on long-press, and Copy writes to the clipboard', async () => {
    daemon = await testDaemon({ model: 'echo', extensions: [terminalExtension({ shell: () => ({ file: '/bin/bash', args: ['--norc', '--noprofile'] }) })] })
    const thread = await daemon.thread(undefined, { title: 'Touch Terminal', cwd: daemon.dataDir })
    const pane = await daemon.dispatch<Pane>('pane.open', { thread: thread.id, kind: 'terminal' })
    await daemon.dispatch('pane.focus', { thread: thread.id, pane: pane.id })
    ui = await mountUi({ window: true, extensions: [terminal], machines: [daemon], select: { thread: thread.id } })

    const screen = () => document.querySelector<HTMLElement & { text?: () => string }>('.terminal-pane__screen')
    const canvas = () => screen()?.querySelector('canvas')
    const textarea = () => screen()?.querySelector('textarea')
    await ui.until(() => Boolean(canvas()) && Boolean(screen()?.text?.()), 'the terminal drawn')

    // Print a known token on a clean screen (clear puts it on row 0).
    const data = new DataTransfer()
    data.setData('text/plain', 'printf "\\033[2J\\033[H"; echo "MOBILE_TOKEN_99"')
    textarea()!.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }))
    textarea()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true, cancelable: true }))
    await ui.until(() => screen()!.text!().split('\n').some((line) => line.trim() === 'MOBILE_TOKEN_99'), 'token printed')

    // Stub rects so cell coordinates match the terminal's actual canvas dimensions (8px x 16px per cell).
    const c = canvas()!
    const s = screen()!
    const dpr = window.devicePixelRatio || 1
    const cols = Math.max(1, Math.round(c.width / dpr / 8))
    const rows = Math.max(1, Math.round(c.height / dpr / 16))
    mockRect(s, { left: 0, top: 0, width: cols * 8, height: rows * 16 })
    mockRect(c, { left: 0, top: 0, width: cols * 8, height: rows * 16 })

    // Locate the line containing MOBILE_TOKEN_99 in the visible viewport.
    const lines = screen()!.text!().split('\n')
    const tokenLineIdx = lines.findIndex((line) => line.trim() === 'MOBILE_TOKEN_99')
    // When scrollback exists, the visible viewport is the last `rows` lines of the buffer; here clear put it at row 0
    // of the screen (after any scrollback).
    const screenStart = Math.max(0, lines.length - rows)
    const viewportRow = tokenLineIdx - screenStart
    const targetX = 4 * 8 + 4
    const targetY = viewportRow * 16 + 8

    // Long-press on MOBILE_TOKEN_99.
    c.dispatchEvent(touchEvent('touchstart', c, targetX, targetY))
    await new Promise((resolve) => setTimeout(resolve, LONG_PRESS_MS + 40))
    c.dispatchEvent(touchEvent('touchend', c, targetX, targetY))

    await ui.until(() => Boolean(document.querySelector('.terminal-pane__handle--start')), 'selection handles rendered')
    expect(document.querySelector('.terminal-pane__handle--end')).toBeTruthy()
    expect(document.activeElement).not.toBe(textarea())

    // Copy action is in the pane header; clicking it copies the selected text via copyText.
    const copyButton = () => document.querySelector<HTMLButtonElement>('button[aria-label="Copy"], button[aria-label="Copied"]')
    await ui.until(() => Boolean(copyButton()), 'Copy button in header')

    let copied = ''
    const doc = document as unknown as { execCommand?: (cmd: string) => boolean }
    const prevExecCommand = doc.execCommand
    doc.execCommand = (cmd: string) => {
      if (cmd === 'copy') {
        const areas = document.querySelectorAll('textarea')
        const temp = areas[areas.length - 1]
        if (temp) copied = temp.value
        return true
      }
      return false
    }
    try {
      copyButton()!.click()
      await ui.until(() => copied === 'MOBILE_TOKEN_99', 'token copied to clipboard')
    } finally {
      if (prevExecCommand) doc.execCommand = prevExecCommand
      else delete doc.execCommand
    }

    expect(document.activeElement).not.toBe(textarea())
    expect(document.querySelector('.pane-header__keyboard')).toBeNull()
    // Clear selection button dismisses handles and header actions.
    const clearButton = document.querySelector<HTMLButtonElement>('button[aria-label="Clear selection"]')!
    expect(clearButton).toBeTruthy()
    clearButton.click()
    await ui.until(() => !document.querySelector('.terminal-pane__handle--start'), 'handles cleared')
  })
})
