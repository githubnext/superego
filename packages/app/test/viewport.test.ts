// The viewport height follower (viewport.ts): leaves `--superego-viewport-height` unset while the keyboard is down
// (so iOS standalone PWAs, whose `visualViewport.height` omits `env(safe-area-inset-top)`, stay full-height via CSS),
// sets it and `data-keyboard` when the keyboard rises, and clears both when the keyboard drops or the width changes.
import { afterEach, describe, expect, it } from 'vitest'
import { followViewport } from '../src/renderer/viewport.ts'

function fakeViewport({ width = 402, height = 812, scale = 1 } = {}) {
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
})
