import { afterEach, describe, expect, it, vi } from 'vitest'
import { bindings, choiceDigit, choiceKeys, claimed, conflicts, fieldKeys, keyLabel, modifierLabel, normalize, safe, shortcutOf, yields } from '../src/shared/shortcuts.ts'
import { cachedBindings, cachedClaimed } from '../src/renderer/keys.ts'
import { createWindowRouter, defineWindowAction } from '../src/renderer/actions.tsx'
import { PICKER_KEYS } from '../src/renderer/picker.tsx'
import { ALL_THREADS_KEYS as NAVIGATOR_KEYS } from '../src/renderer/AllThreads.tsx'

const press = (key: string, mods: Partial<Record<'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey', boolean>> = {}) =>
  ({ key, metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, ...mods })

afterEach(() => { vi.unstubAllGlobals() })

describe.each([['MacIntel', true], ['iPad', true], ['iPhone', true], ['Win32', false]])('shortcuts on %s', (platform, mac) => {
  const stub = () => vi.stubGlobal('navigator', { platform })

  it('spells each shortcut one way', () => {
    stub()
    expect(normalize('Shift+Mod+K')).toBe('mod+shift+k')
    expect(normalize(mac ? 'cmd+k' : 'control+k')).toBe('mod+k')
    expect(normalize(mac ? 'ctrl+k' : 'meta+k')).toBe(mac ? 'ctrl+k' : 'meta+k')
    expect(normalize('mod++')).toBe('mod++')
    expect(normalize('mod+\\')).toBe('mod+\\')
  })

  it('turns a key press into the shortcut it is', () => {
    stub()
    expect(shortcutOf(press('K', mac ? { metaKey: true, shiftKey: true } : { ctrlKey: true, shiftKey: true }))).toBe('mod+shift+k')
    expect(shortcutOf(press(' ', { altKey: true }))).toBe('alt+space')
    expect(shortcutOf(press('Meta', { metaKey: true }))).toBeUndefined()
    expect(shortcutOf(press('Shift', { shiftKey: true }))).toBeUndefined()
  })

  it('reads a letter or digit ⌥ turned into another character by the key pressed', () => {
    stub()
    const mod = mac ? { metaKey: true } : { ctrlKey: true }
    expect(shortcutOf({ ...press('π', { ...mod, ctrlKey: true, altKey: true }), code: 'KeyP' })).toBe(mac ? 'mod+ctrl+alt+p' : 'mod+alt+p')
    expect(shortcutOf({ ...press('∏', { altKey: true, shiftKey: true }), code: 'KeyP' })).toBe('alt+shift+p')
    expect(shortcutOf({ ...press('¡', { altKey: true }), code: 'Digit1' })).toBe('alt+1')
    expect(shortcutOf({ ...press('Dead', { altKey: true }), code: 'KeyE' })).toBe('alt+e')
    expect(shortcutOf({ ...press('Dead'), code: 'KeyE' })).toBeUndefined()
    // A layout's own letters stay its own: Dvorak's P key types L.
    expect(shortcutOf({ ...press('l', mod), code: 'KeyP' })).toBe('mod+l')
    // Plain typing keeps its character.
    expect(shortcutOf({ ...press('é'), code: 'KeyE' })).toBe('é')
  })

  it('keeps plain typing out of shortcuts', () => {
    stub()
    expect(safe('k')).toBe(false)
    expect(safe('shift+k')).toBe(false)
    expect(safe('space')).toBe(false)
    expect(safe('mod+k')).toBe(true)
    expect(safe('f5')).toBe(true)
    expect(safe('arrowdown')).toBe(true)
  })

  it('labels shortcuts the platform’s way', () => {
    stub()
    expect(keyLabel('mod+shift+k')).toBe(mac ? '⌘⇧K' : 'Ctrl+Shift+K')
    expect(keyLabel('alt+arrowdown')).toBe(mac ? '⌥↓' : 'Alt+↓')
    expect(keyLabel('mod+shift+enter')).toBe(mac ? '⌘⇧↩' : 'Ctrl+Shift+Enter')
    expect(keyLabel('ctrl+enter')).toBe(mac ? '⌃↩' : 'Ctrl+Enter')
    expect(keyLabel('enter')).toBe(mac ? '↩' : 'Enter')
    expect(keyLabel('backspace')).toBe(mac ? '⌫' : 'Backspace')
    expect(keyLabel('delete')).toBe(mac ? '⌦' : 'Delete')
    expect(keyLabel('ctrl+shift+tab')).toBe(mac ? '⌃⇧⇥' : 'Ctrl+Shift+Tab')
    expect(keyLabel('escape')).toBe('Esc')
    expect(keyLabel('mod+alt+arrowleft')).toBe(mac ? '⌘⌥←' : 'Ctrl+Alt+←')
    expect(keyLabel('alt+click')).toBe(mac ? '⌥-click' : 'Alt+Click')
    expect(keyLabel('mod+click')).toBe(mac ? '⌘-click' : 'Ctrl+Click')
    expect(keyLabel('f5')).toBe('F5')
  })

  it('names the modifiers the platform’s way', () => {
    stub()
    expect(['mod', 'ctrl', 'alt', 'shift'].map(modifierLabel)).toEqual(mac ? ['⌘', '⌃', '⌥', '⇧'] : ['Ctrl', 'Ctrl', 'Alt', 'Shift'])
  })
})

it.each([['Win32', 'Win+E'], ['Linux x86_64', 'Super+E']])('names the meta key as %s does', (platform, label) => {
  vi.stubGlobal('navigator', { platform })
  expect(keyLabel('meta+e')).toBe(label)
  expect(keyLabel('shift+pagedown')).toBe('Shift+Page Down')
})

describe.each([['MacIntel', true], ['iPad', true], ['iPhone', true], ['Linux x86_64', false]])('choice keys on %s', (platform, mac) => {
  const press = (code: string, mods: Partial<Record<'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey', boolean>> = {}) =>
    ({ code, metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, ...mods })
  // ⌃ on macOS; Alt elsewhere, where Ctrl+1–9 are mod's (the rail's tabs).
  const own = mac ? { ctrlKey: true } : { altKey: true }
  const other = mac ? { altKey: true } : { ctrlKey: true }

  it('spells and labels them the platform’s way', () => {
    vi.stubGlobal('navigator', { platform })
    expect(choiceKeys(3)).toBe(mac ? 'ctrl+3' : 'alt+3')
    expect(choiceKeys(3, { beside: true })).toBe(mac ? 'mod+ctrl+3' : 'mod+alt+3')
    expect(keyLabel(choiceKeys(1))).toBe(mac ? '⌃1' : 'Alt+1')
  })

  it('reads one by the key’s place, and nothing else', () => {
    vi.stubGlobal('navigator', { platform })
    expect(choiceDigit(press('Digit1', own))).toBe(1)
    expect(choiceDigit(press('Digit9', own))).toBe(9)
    expect(choiceDigit(press('Digit0', own))).toBeUndefined()
    expect(choiceDigit(press('Numpad1', own))).toBeUndefined()
    expect(choiceDigit(press('Digit1'))).toBeUndefined()
    expect(choiceDigit(press('Digit1', other))).toBeUndefined()
    expect(choiceDigit(press('Digit1', { ...own, shiftKey: true }))).toBeUndefined()
    expect(choiceDigit(press('Digit1', { ...own, metaKey: true, ctrlKey: true }))).toBeUndefined()
    expect(choiceDigit(press('Digit2', { ...own, ...(mac ? { metaKey: true } : { ctrlKey: true }) }), { beside: true })).toBe(2)
    // A browser's event, whose fields are its prototype's getters, not its own.
    const event = Object.create(Object.fromEntries(Object.entries(press('Digit4', own)).map(([k, v]) => [k, v])))
    expect(Object.keys(event)).toEqual([])
    expect(choiceDigit(event)).toBe(4)
  })
})

describe('keymaps', () => {
  const actions = [{ id: 'a.one', keys: 'mod+k' }, { id: 'a.two', keys: 'mod+i' }, { id: 'a.three' }]

  it('takes the user’s shortcut over the action’s own, and null for none', () => {
    vi.stubGlobal('navigator', { platform: 'MacIntel' })
    expect(bindings(actions, undefined)).toEqual(new Map([['a.one', 'mod+k'], ['a.two', 'mod+i']]))
    expect(bindings(actions, { 'a.one': 'mod+shift+K' }).get('a.one')).toBe('mod+shift+k')
    expect(bindings(actions, { 'a.one': null }).has('a.one')).toBe(false)
    expect(bindings(actions, { 'a.three': 'cmd+3' }).get('a.three')).toBe('mod+3')
  })

  it('finds shortcuts that two actions share', () => {
    vi.stubGlobal('navigator', { platform: 'MacIntel' })
    expect(conflicts(bindings(actions, undefined)).size).toBe(0)
    expect([...conflicts(bindings(actions, { 'a.three': 'cmd+k' }))]).toEqual([['mod+k', ['a.one', 'a.three']]])
    expect(conflicts(bindings(actions, { 'a.three': 'cmd+k', 'a.one': null })).size).toBe(0)
  })

  // Off macOS ⌃ is the command key: an action's own ⌃I (focus the prompt) and another's ⌘I land on one key, Ctrl+I.
  const both = [{ id: 'details', keys: 'mod+i' }, { id: 'prompt', keys: 'ctrl+i' }, { id: 'down', keys: 'ctrl+d' }]
  // The window's mod shortcuts on the keys of a field's own ⌃ ones (the picker's, the navigator's): Ctrl+N is New
  // thread off macOS, Ctrl+K the palette, and a mod+J the user chose.
  const windowKeys = [{ id: 'new', keys: 'mod+n' }, { id: 'open', keys: 'mod+p' }, { id: 'palette', keys: 'mod+k' }, { id: 'unread', keys: 'mod+u' }, ...both]
  const fields: Record<string, Readonly<Record<string, unknown>>> = { picker: PICKER_KEYS, navigator: NAVIGATOR_KEYS }
  it.each(['MacIntel', 'Win32', 'Linux x86_64'])('binds no two shortcuts to one key on %s', (platform) => {
    vi.stubGlobal('navigator', { platform })
    expect(conflicts(bindings(both, undefined))).toEqual(new Map())
    // Nor a field's own key to one the window's shortcuts claim: there, the window's runs (mod wins).
    const keymap = { mine: 'mod+j' }
    const actions = [...windowKeys, { id: 'mine' }]
    const taken = claimed(actions, keymap)
    for (const [field, keys] of Object.entries(fields)) {
      const own = [...fieldKeys(keys, taken).keys()]
      expect(own.filter((k) => taken.has(k)), field).toEqual([])
    }
    // On macOS a field keeps all its ⌃ keys; elsewhere it gives way where mod has one.
    if (platform === 'MacIntel') expect([...fieldKeys(NAVIGATOR_KEYS, taken).keys()]).toHaveLength(Object.keys(NAVIGATOR_KEYS).length)
    else {
      expect([...fieldKeys(PICKER_KEYS, taken).keys()]).toEqual([])
      expect([...fieldKeys(NAVIGATOR_KEYS, taken).keys()]).toEqual(['mod+d', 'mod+t', 'mod+g', 'mod+a'])
    }
  })

  it('gives an action’s own ⌃ shortcut way to a mod one off macOS, and only there', () => {
    vi.stubGlobal('navigator', { platform: 'MacIntel' })
    expect(bindings(both, undefined)).toEqual(new Map([['details', 'mod+i'], ['prompt', 'ctrl+i'], ['down', 'ctrl+d']]))
    vi.stubGlobal('navigator', { platform: 'Win32' })
    expect(bindings(both, undefined)).toEqual(new Map([['details', 'mod+i'], ['down', 'mod+d']]))
    expect(yields('ctrl+i', new Set(['mod+i']))).toBe(true)
    // What a ⌃ key of a view's own (the navigator's ⌃T) gives way to: a mod one, never another ⌃ one.
    expect(claimed(both, undefined)).toEqual(new Set(['mod+i']))
    expect(yields('mod+i', new Set(['mod+i']))).toBe(false)
    // One the user chose is theirs: a clash, said so, not dropped.
    expect([...conflicts(bindings(both, { prompt: 'ctrl+i' }))]).toEqual([['mod+i', ['details', 'prompt']]])
  })

  it('caches router.all, cachedBindings and cachedClaimed across calls and invalidates on changes', () => {
    vi.stubGlobal('navigator', { platform: 'MacIntel' })
    const router = createWindowRouter()
    const off1 = router.register(defineWindowAction({ id: 'a.one', title: 'One', keys: 'mod+k', run: () => {} }))
    const list1 = router.all('local')
    expect(router.all('local')).toBe(list1)

    const b1 = cachedBindings(list1, undefined)
    expect(cachedBindings(list1, undefined)).toBe(b1)
    expect(b1.get('a.one')).toBe('mod+k')

    const c1 = cachedClaimed(list1, undefined)
    expect(cachedClaimed(list1, undefined)).toBe(c1)
    expect(c1.has('mod+k')).toBe(true)

    // Changing the keymap invalidates the cached Map/Set and returns the overridden binding.
    const override = { 'a.one': 'mod+shift+k' }
    const b2 = cachedBindings(list1, override)
    expect(b2).not.toBe(b1)
    expect(b2.get('a.one')).toBe('mod+shift+k')
    expect(cachedBindings(list1, override)).toBe(b2)
    const c2 = cachedClaimed(list1, override)
    expect(c2).not.toBe(c1)
    expect(c2.has('mod+shift+k')).toBe(true)

    // Registering or unregistering an action bumps router.version and invalidates router.all().
    const vBefore = router.version()
    const off2 = router.register(defineWindowAction({ id: 'a.two', title: 'Two', keys: 'mod+j', run: () => {} }))
    expect(router.version()).toBeGreaterThan(vBefore)
    const list2 = router.all('local')
    expect(list2).not.toBe(list1)
    expect(cachedBindings(list2, undefined).get('a.two')).toBe('mod+j')

    off2()
    const list3 = router.all('local')
    expect(list3).not.toBe(list2)
    expect(cachedBindings(list3, undefined).has('a.two')).toBe(false)
    off1()
  })
})
