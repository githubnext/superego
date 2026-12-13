// The viewport height follower (viewport.ts): leaves `--superego-viewport-height` unset while the keyboard is down
// (so iOS standalone PWAs, whose `visualViewport.height` omits `env(safe-area-inset-top)`, stay full-height via CSS),
// sets it and `data-keyboard` when the keyboard rises, and clears both when the keyboard drops or the width changes.
import { afterEach, describe, expect, it } from 'vitest'
import { followViewport } from '../src/renderer/viewport.ts'

function fakeViewport({ width = 402, height = 812, scale = 1, standalone = false, screen }: {
  width?: number; height?: number; scale?: number; standalone?: boolean; screen?: { width: number; height: number }
} = {}) {
  const listeners = new Map<string, Set<() => void>>()
  const attrs = new Set<string>()
  const props = new Map<string, string>()
  const state = { width, height, scale, scrollX: 0, scrollY: 0, scrolledTo: [] as [number, number][] }
  const viewport = {
    get height() { return state.height },
    get scale() { return state.scale },
    addEventListener(type: string, fn: () => void) {
      let set = listeners.get(type)
      if (!set) listeners.set(type, (set = new Set()))
      set.add(fn)
    },
    removeEventListener(type: string, fn: () => void) { listeners.get(type)?.delete(fn) },
  }
  const emit = (type: 'resize' | 'scroll') => { for (const fn of listeners.get(type) ?? []) fn() }
  const root = {
    style: {
      setProperty(name: string, value: string) { props.set(name, value) },
      removeProperty(name: string) { props.delete(name) },
    },
    toggleAttribute(name: string, force?: boolean) {
      if (force) attrs.add(name)
      else attrs.delete(name)
    },
  }
  const win = {
    visualViewport: viewport,
    navigator: standalone ? { standalone: true } : {},
    screen: screen ?? { width, height },
    get innerWidth() { return state.width },
    get scrollX() { return state.scrollX },
    get scrollY() { return state.scrollY },
    scrollTo(x: number, y: number) { state.scrolledTo.push([x, y]); state.scrollX = x; state.scrollY = y },
  }
  const prevWindow = globalThis.window
  const prevDocument = globalThis.document
  const prevHTMLElement = globalThis.HTMLElement
  Object.defineProperty(globalThis, 'window', { value: win, configurable: true, writable: true })
  Object.defineProperty(globalThis, 'document', { value: { documentElement: root, activeElement: null }, configurable: true, writable: true })
  if (typeof globalThis.HTMLElement === 'undefined') {
    Object.defineProperty(globalThis, 'HTMLElement', { value: class HTMLElement {}, configurable: true, writable: true })
  }
  return {
    state,
    props,
    attrs,
    emit,
    restore() {
      Object.defineProperty(globalThis, 'window', { value: prevWindow, configurable: true, writable: true })
      Object.defineProperty(globalThis, 'document', { value: prevDocument, configurable: true, writable: true })
      Object.defineProperty(globalThis, 'HTMLElement', { value: prevHTMLElement, configurable: true, writable: true })
    },
  }
}

let env: ReturnType<typeof fakeViewport> | undefined
let stop: (() => void) | undefined

afterEach(() => {
  stop?.()
  stop = undefined
  env?.restore()
  env = undefined
})

describe('followViewport', () => {
  it('leaves --superego-viewport-height unset when the keyboard is down (even if visualViewport is shorter than the screen)', () => {
    // iPhone 16 Pro standalone PWA: screen is 874px, visualViewport.height is 812px (missing 62px top safe area).
    env = fakeViewport({ width: 402, height: 812 })
    stop = followViewport()
    expect(env.props.get('--superego-viewport-height')).toBeUndefined()
    expect(env.attrs.has('data-keyboard')).toBe(false)
    expect(env.attrs.has('data-ios-standalone')).toBe(false)
  })

  it('sets --superego-viewport-height and data-keyboard when the keyboard opens, and clears both when it closes', () => {
    env = fakeViewport({ width: 402, height: 812 })
    stop = followViewport()

    // Keyboard opens (~336px tall): visualViewport shrinks to 476px.
    env.state.height = 476
    env.emit('resize')
    expect(env.props.get('--superego-viewport-height')).toBe('476px')
    expect(env.attrs.has('data-keyboard')).toBe(true)

    // Keyboard closes: back to 812px -> CSS variable removed so html, body return to 100%.
    env.state.height = 812
    env.emit('resize')
    expect(env.props.get('--superego-viewport-height')).toBeUndefined()
    expect(env.attrs.has('data-keyboard')).toBe(false)
  })

  it('ignores small browser-bar height changes below the keyboard threshold', () => {
    env = fakeViewport({ width: 402, height: 874 })
    stop = followViewport()

    env.state.height = 790
    env.emit('resize')
    expect(env.props.get('--superego-viewport-height')).toBeUndefined()
    expect(env.attrs.has('data-keyboard')).toBe(false)
  })

  it('resets baseline on orientation / width change', () => {
    env = fakeViewport({ width: 402, height: 812 })
    stop = followViewport()

    // Rotate to landscape (shorter height, wider width): not treated as keyboard.
    env.state.width = 874
    env.state.height = 380
    env.emit('resize')
    expect(env.props.get('--superego-viewport-height')).toBeUndefined()
    expect(env.attrs.has('data-keyboard')).toBe(false)
  })

  it('keeps the window scrolled to the top', () => {
    env = fakeViewport({ width: 402, height: 812 })
    stop = followViewport()

    env.state.scrollY = 48
    env.emit('scroll')
    expect(env.state.scrolledTo).toEqual([[0, 0]])
  })

  it('adds back the missing top safe area in iOS standalone PWAs both at rest and with the keyboard up', () => {
    // iPhone 16 Pro standalone PWA: screen is 402×874, WebKit's visualViewport.height omits the 62px top safe area.
    env = fakeViewport({ width: 402, height: 812, standalone: true, screen: { width: 402, height: 874 } })
    stop = followViewport()
    // Keyboard down: full 874px so drawer, scrim and composer reach the screen's foot (no 62px bottom strip).
    expect(env.props.get('--superego-viewport-height')).toBe('874px')
    expect(env.attrs.has('data-keyboard')).toBe(false)
    expect(env.attrs.has('data-ios-standalone')).toBe(true)

    // Keyboard + accessory bar (~385px tall): visualViewport shrinks to 427px -> visible height is 427 + 62 = 489px.
    env.state.height = 427
    env.emit('resize')
    expect(env.props.get('--superego-viewport-height')).toBe('489px')
    expect(env.attrs.has('data-keyboard')).toBe(true)

    // Keyboard closes: back to 874px.
    env.state.height = 812
    env.emit('resize')
    expect(env.props.get('--superego-viewport-height')).toBe('874px')
    expect(env.attrs.has('data-keyboard')).toBe(false)
  })

  it('sets explicit full screen height in standalone mode even when visualViewport already reports full screen height (CSS ICB may still be truncated)', () => {
    // iPhone 16 Pro standalone PWA: visualViewport.height is 874 while WebKit's CSS 100%/100dvh ICB is 812.
    env = fakeViewport({ width: 402, height: 874, standalone: true, screen: { width: 402, height: 874 } })
    stop = followViewport()
    expect(env.props.get('--superego-viewport-height')).toBe('874px')
    expect(env.attrs.has('data-keyboard')).toBe(false)
    expect(env.attrs.has('data-ios-standalone')).toBe(true)

    // Keyboard opens (~385px tall): visualViewport shrinks to 489px (deficit is 0, so stays 489px).
    env.state.height = 489
    env.emit('resize')
    expect(env.props.get('--superego-viewport-height')).toBe('489px')
    expect(env.attrs.has('data-keyboard')).toBe(true)

    // Keyboard closes: back to explicit 874px.
    env.state.height = 874
    env.emit('resize')
    expect(env.props.get('--superego-viewport-height')).toBe('874px')
    expect(env.attrs.has('data-keyboard')).toBe(false)
  })

  it('keeps explicit full screen height at rest after a transient full-height reading settles shorter', () => {
    // visualViewport transiently reports 874 on launch then settles at 812 at rest.
    env = fakeViewport({ width: 402, height: 874, standalone: true, screen: { width: 402, height: 874 } })
    stop = followViewport()
    expect(env.props.get('--superego-viewport-height')).toBe('874px')

    env.state.height = 812
    env.emit('resize')
    expect(env.props.get('--superego-viewport-height')).toBe('874px')
    expect(env.attrs.has('data-keyboard')).toBe(false)
  })

  it('handles iOS standalone landscape rotation (screen stays portrait-ordered) and ignores iPad Split View / Stage Manager', () => {
    env = fakeViewport({ width: 874, height: 402, standalone: true, screen: { width: 402, height: 874 } })
    stop = followViewport()
    expect(env.props.get('--superego-viewport-height')).toBe('402px')
    expect(env.attrs.has('data-keyboard')).toBe(false)
    stop?.()

    // Rotate from portrait to landscape and back.
    env.restore()
    env = fakeViewport({ width: 402, height: 874, standalone: true, screen: { width: 402, height: 874 } })
    stop = followViewport()
    expect(env.props.get('--superego-viewport-height')).toBe('874px')
    env.state.width = 874
    env.state.height = 402
    env.emit('resize')
    expect(env.props.get('--superego-viewport-height')).toBe('402px')
    expect(env.attrs.has('data-keyboard')).toBe(false)
    env.state.width = 402
    env.state.height = 812
    env.emit('resize')
    expect(env.props.get('--superego-viewport-height')).toBe('874px')
    expect(env.attrs.has('data-keyboard')).toBe(false)
    stop?.()

    // iPad full-screen standalone: gets explicit full screen height.
    env.restore()
    env = fakeViewport({ width: 834, height: 1194, standalone: true, screen: { width: 834, height: 1194 } })
    stop = followViewport()
    expect(env.props.get('--superego-viewport-height')).toBe('1194px')
    stop?.()

    // iPad Split View: width (500) matches neither screen side (834, 1194) -> unset.
    env.restore()
    env = fakeViewport({ width: 500, height: 1100, standalone: true, screen: { width: 834, height: 1194 } })
    stop = followViewport()
    expect(env.props.get('--superego-viewport-height')).toBeUndefined()
    stop?.()

    // iPad Stage Manager with matching width but shorter height (>100px below screen.height) -> unset.
    env.restore()
    env = fakeViewport({ width: 834, height: 600, standalone: true, screen: { width: 834, height: 1194 } })
    stop = followViewport()
    expect(env.props.get('--superego-viewport-height')).toBeUndefined()
  })
})
