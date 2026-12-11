// @vitest-environment happy-dom
// Hotkey hints: holding the command key alone a moment shows every control's shortcut at its corner; anything else
// first cancels it. Where they go (a row of small buttons alternates corners), and what they say: the window's own
// bindings, the user's keymap included, read off the controls (`data-shortcut`).
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ariaKeyShortcuts, shortcutAttributes } from '@superegotools/ui'
import { HOLD_MS, holdWatcher, placeHints, toggleHotkeyHints, type Box } from '../src/renderer/hotkey-hints.tsx'
import { commandKey, keyLabel } from '../src/shared/shortcuts.ts'
import { FEATURES, type Project } from '@superegotools/protocol'
import { fakeMachine, mountUi, testThread, type TestWindow } from '../../sdk/src/testing.ts'

const press = (key: string, mods: Partial<Record<'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey' | 'repeat', boolean>> = {}) =>
  ({ key, metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, repeat: false, ...mods })

describe('holding the key', () => {
  afterEach(() => { vi.useRealTimers() })
  const watch = (key = 'Meta') => {
    vi.useFakeTimers()
    const seen: boolean[] = []
    return { watcher: holdWatcher({ key, onChange: (held) => seen.push(held) }), seen }
  }

  it('shows after the hold, and hides as it is let go', () => {
    const { watcher, seen } = watch()
    watcher.keydown(press('Meta', { metaKey: true }))
    vi.advanceTimersByTime(HOLD_MS - 1)
    expect(seen).toEqual([])
    vi.advanceTimersByTime(1)
    expect(seen).toEqual([true])
    watcher.keydown(press('Meta', { metaKey: true, repeat: true }))
    watcher.keyup(press('Meta'))
    expect(seen).toEqual([true, false])
  })

  it('is cancelled by another key, a chord or a click before then', () => {
    const { watcher, seen } = watch()
    watcher.keydown(press('Meta', { metaKey: true }))
    watcher.keydown(press('c', { metaKey: true }))
    vi.advanceTimersByTime(HOLD_MS * 2)
    watcher.keydown(press('Meta', { metaKey: true, shiftKey: true }))
    vi.advanceTimersByTime(HOLD_MS * 2)
    watcher.keyup(press('Meta'))
    watcher.keydown(press('Meta', { metaKey: true }))
    watcher.interrupt()
    vi.advanceTimersByTime(HOLD_MS * 2)
    expect(seen).toEqual([])
  })

  it('stays up as a modifier joins, and goes as the shortcut is pressed, a click, or the window losing the keyboard', () => {
    const { watcher, seen } = watch('Control')
    watcher.keydown(press('Control', { ctrlKey: true }))
    vi.advanceTimersByTime(HOLD_MS)
    watcher.keydown(press('Shift', { ctrlKey: true, shiftKey: true }))
    expect(seen).toEqual([true])
    watcher.keydown(press('P', { ctrlKey: true, shiftKey: true }))
    expect(seen).toEqual([true, false])
    watcher.keyup(press('Control'))
    watcher.keydown(press('Control', { ctrlKey: true }))
    vi.advanceTimersByTime(HOLD_MS)
    watcher.interrupt()
    expect(seen).toEqual([true, false, true, false])
  })

  it('starts nothing held while a pointer is pressed (a drag with the key held), and again once it is let go', () => {
    const { watcher, seen } = watch()
    watcher.pressing(true)
    watcher.keydown(press('Meta', { metaKey: true }))
    vi.advanceTimersByTime(HOLD_MS * 2)
    watcher.keyup(press('Meta'))
    expect(seen).toEqual([])
    watcher.pressing(false)
    watcher.keydown(press('Meta', { metaKey: true }))
    vi.advanceTimersByTime(HOLD_MS)
    expect(seen).toEqual([true])
  })

  // macOS keeps from the page what the app switcher takes: ⌘⇥ the ⇥, and ⇧⌘⇥ back here the ⌘'s release too.
  it('goes as anything says the key is up, its keyup never seen', () => {
    const { watcher, seen } = watch()
    watcher.keydown(press('Meta', { metaKey: true }))
    vi.advanceTimersByTime(HOLD_MS)
    watcher.sense({ metaKey: true, ctrlKey: false })
    expect(seen).toEqual([true])
    watcher.sense({ metaKey: false, ctrlKey: false })
    expect(seen).toEqual([true, false])
    // A pending hold too, and a key's own keyup that says so.
    watcher.keydown(press('Meta', { metaKey: true }))
    watcher.keyup(press('Shift'))
    vi.advanceTimersByTime(HOLD_MS)
    expect(seen).toEqual([true, false])
  })

  it('does not outlive the window losing the keyboard, nor start from a press begun before', () => {
    const { watcher, seen } = watch()
    // Held, then away and back, its keyup never delivered: gone, and not back.
    watcher.keydown(press('Meta', { metaKey: true }))
    vi.advanceTimersByTime(HOLD_MS)
    watcher.away()
    watcher.away()
    vi.advanceTimersByTime(HOLD_MS * 2)
    expect(seen).toEqual([true, false])
    // A keydown for the ⌘ still down from then (the switch back) doesn't start one,
    watcher.keydown(press('Meta', { metaKey: true }))
    vi.advanceTimersByTime(HOLD_MS * 2)
    expect(seen).toEqual([true, false])
    // until it's been seen up: then it's a hold again.
    watcher.sense({ metaKey: false, ctrlKey: false })
    watcher.keydown(press('Meta', { metaKey: true }))
    vi.advanceTimersByTime(HOLD_MS)
    expect(seen).toEqual([true, false, true])
    // A pending hold is cancelled by it too, and its keyup makes the next press count.
    watcher.keyup(press('Meta'))
    watcher.keydown(press('Meta', { metaKey: true }))
    watcher.away()
    vi.advanceTimersByTime(HOLD_MS * 2)
    watcher.keyup(press('Meta'))
    watcher.keydown(press('Meta', { metaKey: true }))
    vi.advanceTimersByTime(HOLD_MS)
    expect(seen).toEqual([true, false, true, false, true])
  })
})

describe('placing them', () => {
  const overlaps = (a: Box, b: Box) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h
  const bounds = { w: 1200, h: 800 }

  it('pins one to its target\'s top-left corner, inside the window', () => {
    expect(placeHints([{ x: 100, y: 40, w: 200, h: 28 }], [{ w: 28, h: 17 }], bounds)).toEqual([{ x: 96, y: 35 }])
    expect(placeHints([{ x: 0, y: 0, w: 24, h: 24 }], [{ w: 28, h: 17 }], bounds)).toEqual([{ x: 2, y: 2 }])
    expect(placeHints([{ x: 1190, y: 790, w: 10, h: 10 }], [{ w: 28, h: 17 }], bounds)).toEqual([{ x: 1170, y: 781 }])
  })

  it.each([30, 40])('keeps %ipx hints apart over a row of 24px icon buttons', (width) => {
    const row = Array.from({ length: 8 }, (_, i) => ({ x: 400 + i * 28, y: 10, w: 24, h: 24 }))
    const sizes = row.map(() => ({ w: width, h: 17 }))
    const places = placeHints(row, sizes, bounds).map((p, i) => ({ ...p, ...sizes[i]! }))
    for (const [i, a] of places.entries()) for (const b of places.slice(i + 1)) expect(overlaps(a, b), JSON.stringify([a, b])).toBe(false)
    // Each still on its own button's corner, top or bottom.
    for (const [i, p] of places.entries()) expect(p.x).toBe(row[i]!.x - 4)
  })
})

it('spells a label as aria-keyshortcuts does', () => {
  expect(ariaKeyShortcuts('⌘⇧P')).toBe('Meta+Shift+P')
  expect(ariaKeyShortcuts('⌃⇥')).toBe('Control+Tab')
  expect(ariaKeyShortcuts('⌘⌥→')).toBe('Meta+Alt+ArrowRight')
  expect(ariaKeyShortcuts('Ctrl+Shift+Enter')).toBe('Control+Shift+Enter')
  expect(ariaKeyShortcuts('↩')).toBe('Enter')
  expect(shortcutAttributes(undefined)).toEqual({})
  expect(shortcutAttributes('⌘,')).toEqual({ 'data-shortcut': '⌘,', 'aria-keyshortcuts': 'Meta+,' })
})

describe('in the window', () => {
  let ui: TestWindow
  afterEach(async () => { toggleHotkeyHints(false); await ui?.unmount() })

  const $$ = (selector: string) => [...document.querySelectorAll<HTMLElement>(selector)]
  const hints = () => $$('.hotkey-hint').map((h) => h.textContent)
  const key = (type: 'keydown' | 'keyup', name: string, mods: KeyboardEventInit = {}) =>
    window.dispatchEvent(new KeyboardEvent(type, { key: name, bubbles: true, ...mods }))
  const command = commandKey()
  const held = command === 'Meta' ? { metaKey: true } : { ctrlKey: true }

  it('shows each marked control\'s shortcut from the bindings while the key is held, and the keymap\'s change', async () => {
    const now = Date.now()
    const project: Project = { id: 'site', name: 'Site', settings: {}, createdAt: now, updatedAt: now, paths: ['/dev/site'] }
    const thread = testThread({ id: 'hinted', title: 'hinted', cwd: '/dev/site', project: { root: '/dev/site', name: 'site', id: 'site' }, profile: null })
    const m = fakeMachine({
      threads: [thread], features: [...FEATURES], values: { projects: [project] as never },
      methods: { 'thread.watch': () => new Promise(() => {}), 'pane.open': () => null, 'profile.ui': () => ({ hash: 'none', entries: [] }) },
    })
    ui = await mountUi({ window: true, machines: [m], select: { thread: 'hinted' } })
    await ui.until(() => Boolean(document.querySelector('.psb-row[data-project]')), 'the project in the sidebar')

    key('keydown', command, held)
    await new Promise((resolve) => setTimeout(resolve, HOLD_MS / 2))
    expect(hints()).toEqual([])
    await ui.until(() => hints().length > 0, 'hints after the hold', HOLD_MS * 4)
    // The sidebar's button, the prompt (⌃I), the first project (⌘1), Settings: as the window binds them.
    expect(hints()).toEqual(expect.arrayContaining([keyLabel('mod+/'), keyLabel('ctrl+i'), keyLabel('mod+1'), keyLabel('mod+,')]))
    // One per marked control that can be used; each says it to assistive tech, the hints themselves hidden from it.
    const marked = $$('[data-shortcut]').filter((el) => !el.matches(':disabled, [aria-disabled="true"]'))
    expect(hints().sort()).toEqual(marked.map((el) => el.dataset.shortcut).sort())
    for (const el of marked) expect(el.getAttribute('aria-keyshortcuts')).toBe(ariaKeyShortcuts(el.dataset.shortcut!))
    expect(document.querySelector('.hotkey-hints')?.getAttribute('aria-hidden')).toBe('true')

    key('keyup', command)
    await ui.until(() => hints().length === 0, 'gone as the key is let go')

    // A shortcut pressed before the hold is up (⌘C, a copy) shows nothing.
    key('keydown', command, held)
    key('keydown', 'c', held)
    await new Promise((resolve) => setTimeout(resolve, HOLD_MS * 1.5))
    expect(hints()).toEqual([])
    key('keyup', command)

    // The user's key for collapsing the sidebar, and kept up from the palette's command until Esc.
    await ui.dispatch('app.settings.set', { key: 'app.keys', value: { 'app.sidebar': 'mod+shift+r' } })
    await ui.dispatch('app.hotkeys')
    await ui.until(() => hints().includes(keyLabel('mod+shift+r')), 'the keymap\'s key')
    expect(hints()).not.toContain(keyLabel('mod+/'))
    key('keydown', 'Escape')
    await ui.until(() => hints().length === 0, 'gone on Esc')

    // ⌘⇥ to the app switcher and ⇧⌘⇥ back: the window none the wiser (no ⇥, no keyup), or blurred and back with the
    // ⌘ still down. Moving the pointer says it's up; the window losing the keyboard says enough.
    key('keydown', command, held)
    await ui.until(() => hints().length > 0, 'hints after the hold', HOLD_MS * 4)
    window.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, ...held }))
    expect(hints().length).toBeGreaterThan(0)
    window.dispatchEvent(new PointerEvent('pointermove', { bubbles: true }))
    await ui.until(() => hints().length === 0, 'gone as the pointer says the key is up')
    key('keydown', command, held)
    await ui.until(() => hints().length > 0, 'hints after the hold', HOLD_MS * 4)
    window.dispatchEvent(new FocusEvent('blur'))
    window.dispatchEvent(new FocusEvent('focus'))
    await ui.until(() => hints().length === 0, 'gone as the window lost the keyboard')
    key('keydown', command, held)
    await new Promise((resolve) => setTimeout(resolve, HOLD_MS * 1.5))
    expect(hints()).toEqual([])

    // Kept up from the palette, the key's state doesn't take them down.
    await ui.dispatch('app.hotkeys')
    await ui.until(() => hints().length > 0, 'kept up')
    window.dispatchEvent(new PointerEvent('pointermove', { bubbles: true }))
    window.dispatchEvent(new FocusEvent('blur'))
    expect(hints().length).toBeGreaterThan(0)
  })
})
