// @vitest-environment happy-dom
// A window's first frames: its own colour (the ground, light or dark with the system), and index.html's skeleton on
// it before the app's script has run, in Superego's own colours, its sidebar placed as the window had it.
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULTS } from '@superegotools/ui/themes'

const renderer = join(import.meta.dirname, '../../../app/src/renderer')
const html = readFileSync(join(renderer, 'index.html'), 'utf8')
const script = readFileSync(join(renderer, 'public/skeleton.js'), 'utf8')

/** Anything asked of it is a function answering another: what a window's webContents is to code that only wires it up. */
const anything = (): unknown => new Proxy(() => {}, { get: (_target, key) => key === 'then' ? undefined : anything(), apply: () => anything() })

const electron = vi.hoisted(() => ({ dark: false, made: [] as Record<string, unknown>[], themeChanged: [] as (() => void)[], backgrounds: [] as string[] }))
vi.mock('electron', () => {
  class BrowserWindow {
    webContents = anything()
    constructor(options: Record<string, unknown>) { electron.made.push(options) }
    static getFocusedWindow() { return null }
    on() { return this }
    isDestroyed() { return false }
    getBounds() { return { x: 0, y: 0, width: 1100, height: 760 } }
    getNormalBounds() { return this.getBounds() }
    loadFile() { return Promise.resolve() }
    loadURL() { return Promise.resolve() }
    setBackgroundColor(colour: string) { electron.backgrounds.push(colour) }
  }
  return {
    app: { isPackaged: true, focus() {} }, BrowserWindow, screen: { getAllDisplays: () => [] }, session: {},
    nativeTheme: { get shouldUseDarkColors() { return electron.dark }, on: (_event: string, then: () => void) => electron.themeChanged.push(then) },
  }
})
const { createWindows, windowGround } = await import('../src/main/app-windows.ts')

describe("a window's own colour", () => {
  let dataDir: string
  beforeEach(() => { dataDir = mkdtempSync(join(tmpdir(), 'skeleton-')); electron.made.length = 0; electron.backgrounds.length = 0; electron.themeChanged.length = 0 })
  afterEach(() => rmSync(dataDir, { recursive: true, force: true }))
  const windows = () => createWindows({
    app: { id: 'superego', name: 'Superego' } as never, dataDir, headless: true, methods: () => ({}) as never,
    changed() {}, lookedAtChanged() {}, closed() {}, leave: async () => true, sidebarWidth: () => 300,
  })

  it('is the ground, light or dark as the system is', () => {
    expect(windowGround(false)).toBe(DEFAULTS['--superego-ground']![0])
    expect(windowGround(true)).toBe(DEFAULTS['--superego-ground']![1])
    const all = windows()
    electron.dark = false
    all.create()
    electron.dark = true
    all.create()
    expect(electron.made.map((options) => options.backgroundColor)).toEqual([windowGround(false), windowGround(true)])
  })

  it('follows the system turning light or dark', () => {
    const all = windows()
    all.create()
    electron.dark = false
    for (const changed of electron.themeChanged) changed()
    expect(electron.backgrounds).toEqual([windowGround(false)])
  })
})

describe("index.html's skeleton", () => {
  it('is in the root the app mounts in, to go as it draws', () => {
    const page = new DOMParser().parseFromString(html, 'text/html')
    const root = page.getElementById('root')!
    expect(root.firstElementChild?.className).toBe('skeleton')
    for (const part of ['.skeleton__side', '.skeleton__crumb', '.skeleton__sheet', '.skeleton__composer']) expect(root.querySelector(part)).not.toBeNull()
    // Its styles in the head, and skeleton.js there (the app's script after the root, in the body): nothing waits on a load.
    expect([...page.head.querySelectorAll('script')].map((s) => s.getAttribute('src'))).toEqual(['/skeleton.js'])
    expect(page.head.querySelector('style')?.textContent).toContain('.skeleton {')
    expect(page.body.querySelector('#root + script[type="module"]')).not.toBeNull()
  })

  it("draws in Superego's own colours, light and dark", () => {
    const colours = [...html.matchAll(/--skeleton-[\w-]+: light-dark\((#\w+), (#\w+)\); \/\* (--superego-[\w-]+) \*\//g)]
    expect(colours.length).toBeGreaterThanOrEqual(5)
    for (const [, light, dark, token] of colours) expect([light, dark], token).toEqual(DEFAULTS[token as keyof typeof DEFAULTS])
    expect(html).toContain(`--skeleton-ground: light-dark(${windowGround(false)}, ${windowGround(true)})`)
  })

  it('respects reduced motion', () => {
    expect(html).toMatch(/@media \(prefers-reduced-motion: no-preference\) \{[^}]*animation:/)
  })
})

describe('skeleton.js', () => {
  beforeEach(() => { localStorage.clear(); document.documentElement.removeAttribute('style'); delete document.documentElement.dataset.skeletonSide })
  /** The skeleton's sidebar, for a window at `search` `innerWidth` wide. */
  function run(search: string, width = 1280) {
    history.replaceState(null, '', `/index.html${search}`)
    vi.stubGlobal('innerWidth', width)
    new Function(script)()
    vi.unstubAllGlobals()
    const root = document.documentElement
    return { shown: root.dataset.skeletonSide, width: root.style.getPropertyValue('--skeleton-side') }
  }

  it('is open at the width the main process gives, held to the window as the sidebar is', () => {
    expect(run('?window=a&sidebar=300')).toEqual({ shown: 'open', width: '300px' })
    expect(run('?window=a&sidebar=400', 700)).toEqual({ shown: 'open', width: '280px' })
    expect(run('?window=a&sidebar=90')).toEqual({ shown: 'open', width: '180px' })
  })

  it('is collapsed in a window too tight for the whole desktop, open again either side of it', () => {
    expect(run('?window=a&sidebar=300', 1100)).toEqual({ shown: 'collapsed', width: '52px' })
    expect(run('?window=a&sidebar=300', 900)).toEqual({ shown: 'collapsed', width: '52px' })
    expect(run('?window=a&sidebar=300', 1200)).toEqual({ shown: 'open', width: '300px' })
    expect(run('?window=a&sidebar=300', 899)).toEqual({ shown: 'open', width: '300px' })
  })

  it("is the app's default with nothing given: a browser's, a phone's", () => {
    expect(run('')).toEqual({ shown: 'open', width: '232px' })
  })

  it('is collapsed or hidden as the window left it, or the one it was opened from', () => {
    localStorage.setItem('superego.window.a.sidebar', '"collapsed"')
    expect(run('?window=a&sidebar=300')).toEqual({ shown: 'collapsed', width: '52px' })
    localStorage.setItem('superego.sidebar', '"hidden"')
    expect(run('')).toEqual({ shown: 'hidden', width: '0px' })
    expect(run(`?window=b&seed=${encodeURIComponent(JSON.stringify({ sidebar: '"hidden"' }))}`)).toEqual({ shown: 'hidden', width: '0px' })
  })
})
