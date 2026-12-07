// @vitest-environment happy-dom
// Double-Escape keyboard capture release and Return re-enter for Terminal panes.
import { describe, expect, it } from 'vitest'
import { createDoubleEsc, DOUBLE_ESC_MS, isReenterKey, type KeyLike } from '../src/keys.ts'

const key = (k: string, extra: Partial<KeyLike> = {}): KeyLike => ({
  key: k,
  metaKey: false,
  ctrlKey: false,
  altKey: false,
  shiftKey: false,
  repeat: false,
  isComposing: false,
  ...extra,
})

describe('createDoubleEsc', () => {
  it('lets a single Escape pass through to the terminal', () => {
    let t = 1000
    const esc = createDoubleEsc(DOUBLE_ESC_MS, () => t)
    expect(esc.onKeyDown(key('Escape'))).toBe(false)
  })

  it('triggers on a second bare Escape within DOUBLE_ESC_MS and disarms', () => {
    let t = 1000
    const esc = createDoubleEsc(DOUBLE_ESC_MS, () => t)
    expect(esc.onKeyDown(key('Escape'))).toBe(false)
    t += DOUBLE_ESC_MS
    expect(esc.onKeyDown(key('Escape'))).toBe(true)
    // A third Escape right after starts a fresh sequence rather than triggering again.
    t += 50
    expect(esc.onKeyDown(key('Escape'))).toBe(false)
  })

  it('passes through two Escapes farther apart than DOUBLE_ESC_MS', () => {
    let t = 1000
    const esc = createDoubleEsc(DOUBLE_ESC_MS, () => t)
    expect(esc.onKeyDown(key('Escape'))).toBe(false)
    t += DOUBLE_ESC_MS + 1
    expect(esc.onKeyDown(key('Escape'))).toBe(false)
    // The second Escape re-armed the window, so a quick follow-up triggers.
    t += 100
    expect(esc.onKeyDown(key('Escape'))).toBe(true)
  })

  it('resets when another key is pressed between Escapes', () => {
    let t = 1000
    const esc = createDoubleEsc(DOUBLE_ESC_MS, () => t)
    expect(esc.onKeyDown(key('Escape'))).toBe(false)
    t += 50
    expect(esc.onKeyDown(key('j'))).toBe(false)
    t += 50
    expect(esc.onKeyDown(key('Escape'))).toBe(false)
  })

  it('ignores modified Escape and resets the window', () => {
    let t = 1000
    const esc = createDoubleEsc(DOUBLE_ESC_MS, () => t)
    expect(esc.onKeyDown(key('Escape'))).toBe(false)
    t += 50
    expect(esc.onKeyDown(key('Escape', { shiftKey: true }))).toBe(false)
    t += 50
    expect(esc.onKeyDown(key('Escape'))).toBe(false)
    t += 50
    expect(esc.onKeyDown(key('Escape', { metaKey: true }))).toBe(false)
    t += 50
    expect(esc.onKeyDown(key('Escape', { ctrlKey: true }))).toBe(false)
    t += 50
    expect(esc.onKeyDown(key('Escape', { altKey: true }))).toBe(false)
  })

  it('does not trigger on held/repeated Escape and disarms the window', () => {
    let t = 1000
    const esc = createDoubleEsc(DOUBLE_ESC_MS, () => t)
    expect(esc.onKeyDown(key('Escape'))).toBe(false)
    t += 50
    expect(esc.onKeyDown(key('Escape', { repeat: true }))).toBe(false)
    t += 50
    expect(esc.onKeyDown(key('Escape'))).toBe(false)
  })

  it('ignores IME composing events', () => {
    let t = 1000
    const esc = createDoubleEsc(DOUBLE_ESC_MS, () => t)
    expect(esc.onKeyDown(key('Escape'))).toBe(false)
    t += 50
    expect(esc.onKeyDown(key('Escape', { isComposing: true }))).toBe(false)
  })

  it('supports manual reset()', () => {
    let t = 1000
    const esc = createDoubleEsc(DOUBLE_ESC_MS, () => t)
    expect(esc.onKeyDown(key('Escape'))).toBe(false)
    esc.reset()
    t += 50
    expect(esc.onKeyDown(key('Escape'))).toBe(false)
  })
})

describe('isReenterKey', () => {
  it('matches bare Return and rejects modifiers, repeat, composing, and other keys', () => {
    expect(isReenterKey(key('Enter'))).toBe(true)
    expect(isReenterKey(key('Enter', { shiftKey: true }))).toBe(false)
    expect(isReenterKey(key('Enter', { metaKey: true }))).toBe(false)
    expect(isReenterKey(key('Enter', { ctrlKey: true }))).toBe(false)
    expect(isReenterKey(key('Enter', { altKey: true }))).toBe(false)
    expect(isReenterKey(key('Enter', { repeat: true }))).toBe(false)
    expect(isReenterKey(key('Enter', { isComposing: true }))).toBe(false)
    expect(isReenterKey(key('Escape'))).toBe(false)
    expect(isReenterKey(key(' '))).toBe(false)
  })
})

describe('terminal double-Escape release and Return re-enter wiring', () => {
  it('releases capture to the column without sending the second Escape, and Return re-enters', () => {
    document.body.innerHTML = `
      <div class="app__main">
        <div data-column="term-1" tabindex="-1">
          <div class="terminal-pane">
            <div class="terminal-pane__screen" data-focus tabindex="-1"></div>
          </div>
        </div>
      </div>
    `
    const column = document.querySelector<HTMLElement>('[data-column="term-1"]')!
    const screen = document.querySelector<HTMLElement>('.terminal-pane__screen')!

    let now = 1000
    const doubleEsc = createDoubleEsc(DOUBLE_ESC_MS, () => now)
    const sentToTerminal: string[] = []
    const windowSaw: string[] = []
    let releasedEvent: KeyboardEvent | undefined
    let focusedCount = 0
    const termFocus = () => {
      focusedCount += 1
      screen.focus({ preventScroll: true })
    }

    // Mirrors ghostty-web's InputHandler + TerminalPane's custom handler and `own` listener.
    const onScreenKeyDown = (event: KeyboardEvent) => {
      const handled = doubleEsc.onKeyDown(event)
      if (handled) {
        releasedEvent = event
        column.focus({ preventScroll: true })
        event.preventDefault()
        return
      }
      sentToTerminal.push(event.key)
    }
    const own = (event: KeyboardEvent) => {
      if (event === releasedEvent) {
        releasedEvent = undefined
        event.stopPropagation()
        return
      }
      event.stopPropagation()
    }
    const onColumnKeyDown = (event: KeyboardEvent) => {
      if (event.target !== column || !isReenterKey(event)) return
      event.preventDefault()
      event.stopPropagation()
      termFocus()
    }
    const onWindowKeyDown = (event: KeyboardEvent) => { windowSaw.push(event.key) }

    screen.addEventListener('keydown', onScreenKeyDown)
    screen.addEventListener('keydown', own)
    column.addEventListener('keydown', onColumnKeyDown)
    window.addEventListener('keydown', onWindowKeyDown)

    try {
      termFocus()
      expect(document.activeElement).toBe(screen)

      // First Escape goes to the terminal, stays captured.
      screen.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
      expect(sentToTerminal).toEqual(['Escape'])
      expect(document.activeElement).toBe(screen)
      expect(windowSaw).toEqual([])

      // Second Escape within DOUBLE_ESC_MS releases capture to the column and does not reach the terminal or window.
      now += 150
      const second = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
      screen.dispatchEvent(second)
      expect(second.defaultPrevented).toBe(true)
      expect(sentToTerminal).toEqual(['Escape'])
      expect(document.activeElement).toBe(column)
      expect(windowSaw).toEqual([])

      // While on the column, host shortcuts bubble to the window.
      column.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', metaKey: true, bubbles: true, cancelable: true }))
      expect(windowSaw).toEqual(['k'])

      // Pressing Return on the column re-enters the terminal.
      const enter = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })
      column.dispatchEvent(enter)
      expect(enter.defaultPrevented).toBe(true)
      expect(document.activeElement).toBe(screen)
      expect(focusedCount).toBe(2)
      expect(windowSaw).toEqual(['k'])
    } finally {
      window.removeEventListener('keydown', onWindowKeyDown)
    }
  })
})
