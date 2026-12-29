// Shortcuts as data. A shortcut is `[mod+][ctrl+][meta+][alt+][shift+]<key>`, with `mod` ⌘ on macOS and iOS and Ctrl elsewhere,
// and `choice` (spelled, never stored: it's `ctrl` or `alt` once normalized) the key that picks among what's offered by
// number: ⌃ on macOS, Alt elsewhere, where Ctrl+1–9 are mod's (the rail's tabs). And the key as the keyboard reports it (`k`, `,`, `\`, `arrowdown`, `space`, `f5`). Actions carry a default; the app
// setting `KEYMAP` (shared/app-settings.ts) holds what the user changed, by action id (`null`: no shortcut).
import type { ActionInfo } from '@superegotools/protocol'

export type Keymap = Record<string, string | null>

// iPadOS may report MacIntel or iPad; both use the Mac's modifiers.
// The window asks its navigator; the main process (which reads key presses on the window's behalf) its process.
const mac = () => typeof navigator !== 'undefined' && navigator.platform ? /^(Mac|iPhone|iPad|iPod)/.test(navigator.platform) : typeof process !== 'undefined' && process.platform === 'darwin'
const MODIFIERS = ['mod', 'ctrl', 'meta', 'alt', 'shift'] as const

/** One spelling per shortcut: modifiers in a fixed order, `mod` for the platform's command key. */
export function normalize(keys: string): string {
  const parts = keys.toLowerCase().split('+')
  // `mod++` is mod and the plus key.
  const key = parts.at(-1) === '' && parts.at(-2) === '' ? (parts.splice(-2), '+') : parts.pop()!
  const set = new Set(parts.map((p) => p === 'cmd' || p === 'command' ? 'meta' : p === 'control' ? 'ctrl' : p === 'option' ? 'alt' : p === 'choice' ? (mac() ? 'ctrl' : 'alt') : p))
  if (mac() ? set.delete('meta') : set.delete('ctrl')) set.add('mod')
  return [...MODIFIERS.filter((m) => set.has(m)), key === ' ' ? 'space' : key].join('+')
}

/** Punctuation by the key pressed, not the character it typed: ⌘⇧] is `mod+shift+]`, not `mod+shift+}`. */
const PUNCTUATION: Record<string, string> = {
  BracketLeft: '[', BracketRight: ']', Comma: ',', Period: '.', Slash: '/', Backslash: '\\', Semicolon: ';', Quote: "'",
  Minus: '-', Equal: '=', Backquote: '`',
}

/**
 * A letter or digit by the key pressed, where the character it typed isn't one a shortcut is spelled with: macOS's ⌥
 * types `π` for P and `¡` for 1, or starts an accent (`Dead`, ⌥E). A layout's own letters (Dvorak, AZERTY) are kept.
 */
const physical = (code: string | undefined) => /^(?:Key([A-Z])|Digit([0-9]))$/.exec(code ?? '')?.slice(1).find(Boolean)?.toLowerCase()
const plain = (key: string) => /^[ -~]$/.test(key)

/** The shortcut a key press is, or undefined for a bare modifier. */
export function shortcutOf(event: Pick<KeyboardEvent, 'key' | 'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey'> & { code?: string }): string | undefined {
  if (['meta', 'control', 'alt', 'shift', 'os', 'capslock', 'fn'].includes(event.key.toLowerCase())) return undefined
  const parts = [event.metaKey && 'meta', event.ctrlKey && 'ctrl', event.altKey && 'alt', event.shiftKey && 'shift'].filter(Boolean)
  const modified = event.metaKey || event.ctrlKey || event.altKey
  const composed = event.key === 'Dead' || (event.key.length === 1 && !plain(event.key))
  const key = (modified && event.code && PUNCTUATION[event.code]) || (modified && composed && physical(event.code)) || event.key
  if (key === 'Dead') return undefined
  return normalize([...parts, key].join('+'))
}

/** The command key's name as a key press reports it (`KeyboardEvent.key`): Meta (⌘) on macOS, Control elsewhere. */
export const commandKey = () => mac() ? 'Meta' : 'Control'

/** The choice key for `n` (1–9): ⌃n on macOS, Alt+n elsewhere (see the top of this file), with `mod` too for `beside`. */
export const choiceKeys = (n: number, { beside = false }: { beside?: boolean } = {}) => normalize(`${beside ? 'mod+' : ''}choice+${n}`)

/**
 * A choice key pressed (`choiceKeys`): its digit, by the key's place, as ⌃ or Alt may change what the key types; with
 * `beside`, held with `mod` too (⌃⌘1, Ctrl+Alt+1), which only a caller that offers it asks for.
 */
export function choiceDigit(event: Pick<KeyboardEvent, 'code' | 'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey'>, { beside = false }: { beside?: boolean } = {}): number | undefined {
  const digit = /^Digit([1-9])$/.exec(event.code)?.[1]
  if (!digit) return undefined
  // Its modifiers read one by one: a DOM event's are its prototype's, which spreading it leaves behind.
  const { metaKey, ctrlKey, altKey, shiftKey } = event
  return shortcutOf({ key: digit, metaKey, ctrlKey, altKey, shiftKey }) === choiceKeys(Number(digit), { beside }) ? Number(digit) : undefined
}

/** Whether a shortcut leaves plain typing alone: it has a modifier other than shift, or is a function or navigation key. */
export function safe(keys: string): boolean {
  const parts = normalize(keys).split('+')
  const key = parts.pop()!
  return parts.some((p) => p !== 'shift') || key.length > 1 && key !== 'space'
}

// macOS's glyphs, as its menus draw them (Return is ↩); elsewhere keys are spelled out as GNOME and Windows do (Ctrl+Shift+Enter,
// Backspace, Esc), the arrows kept as arrows, as GTK's shortcut labels draw them (and shorter than Windows' Left Arrow).
const MAC_KEYS: Record<string, string> = {
  arrowup: '↑', arrowdown: '↓', arrowleft: '←', arrowright: '→', enter: '↩', escape: 'Esc', backspace: '⌫', delete: '⌦', tab: '⇥', space: 'Space',
}
const KEYS: Record<string, string> = {
  arrowup: '↑', arrowdown: '↓', arrowleft: '←', arrowright: '→', enter: 'Enter', escape: 'Esc', backspace: 'Backspace', delete: 'Delete',
  tab: 'Tab', space: 'Space', pageup: 'Page Up', pagedown: 'Page Down',
}
const MAC_MODIFIERS: Record<string, string> = { mod: '⌘', ctrl: '⌃', meta: '⌘', alt: '⌥', shift: '⇧' }
const windows = () => typeof navigator !== 'undefined' && navigator.platform ? navigator.platform.startsWith('Win') : typeof process !== 'undefined' && process.platform === 'win32'

/** A modifier's name (`mod`, `ctrl`, `meta`, `alt`, `shift`): ⌘ ⌃ ⌥ ⇧ on macOS, Ctrl, Alt, Shift and Super (Win) elsewhere. */
export function modifierLabel(modifier: string): string {
  const m = normalize(`${modifier}+x`).split('+')[0]!
  return mac() ? MAC_MODIFIERS[m]! : { mod: 'Ctrl', ctrl: 'Ctrl', meta: windows() ? 'Win' : 'Super', alt: 'Alt', shift: 'Shift' }[m]!
}

/**
 * How a shortcut looks: `⌘⇧↩` on macOS, `Ctrl+Shift+Enter` elsewhere. A click with keys held (`alt+click`) reads as
 * macOS writes it, `⌥-click`, and elsewhere as a key: `Alt+Click`.
 */
export function keyLabel(keys: string): string {
  const parts = normalize(keys).split('+')
  const key = parts.pop()!
  if (key === 'click' && mac()) return `${parts.map(modifierLabel).join('')}-click`
  const name = (mac() ? MAC_KEYS : KEYS)[key] ?? (key.length === 1 ? key.toUpperCase() : key[0]!.toUpperCase() + key.slice(1))
  if (mac()) return parts.map(modifierLabel).join('') + name
  return [...parts.map(modifierLabel), name].join('+')
}

/**
 * Whether a shortcut is one of the Mac's ⌃ ones, spelled with `ctrl` and not `mod` (`ctrl+i`). Off macOS ⌃ is the
 * command key too, so it lands where `mod` with the same key does.
 */
function controlOnly(keys: string): boolean {
  const parts = keys.toLowerCase().split('+').slice(0, -1)
  return parts.some((p) => p === 'ctrl' || p === 'control') && !parts.some((p) => p === 'mod' || p === 'cmd' || p === 'command' || p === 'meta')
}

/**
 * Whether a ⌃ shortcut of the app's own (an action's default, the navigator's ⌃P) gives way here: off macOS, where it's
 * a key `taken` (`claimed`: what the window's other shortcuts are bound to) already has, `mod` wins and it isn't bound.
 */
export function yields(keys: string, taken: ReadonlySet<string>): boolean {
  return !mac() && controlOnly(keys) && taken.has(normalize(keys))
}

/**
 * A view's own keys in a field of its (the picker's ⌃N, the navigator's ⌃J), by shortcut: what each does, for those bound
 * here. Off macOS, a ⌃ one on a key the window's shortcuts claim (`taken`, `claimed`) isn't (`yields`: mod wins), so
 * the window's runs; its hint goes with it. One that's bound is the field's alone: the window leaves a key press its
 * focus took (preventDefault) be.
 */
export function fieldKeys<T>(keys: Readonly<Record<string, T>>, taken: ReadonlySet<string>): Map<string, T> {
  return new Map(Object.entries(keys).filter(([k]) => !yields(k, taken)).map(([k, does]) => [normalize(k), does]))
}

/**
 * Every action's shortcut, by its id: the user's, else its own (none for an action without one). An action's own ⌃
 * shortcut that lands, off macOS, on another's `mod` one (`ctrl+i` and `mod+i`) gives way to it (`yields`); one the user
 * chose never does (a clash, `conflicts`).
 */
export function bindings(actions: readonly Pick<ActionInfo, 'id' | 'keys'>[], keymap: Keymap | undefined): Map<string, string> {
  const all = shortcuts(actions, keymap)
  const taken = claimed(actions, keymap)
  return new Map(all.filter((b) => !b.weak || !yields(b.keys, taken)).map((b) => [b.id, normalize(b.keys)]))
}

/**
 * The keys the window's shortcuts claim over the app's own ⌃ ones (`yields`): every action's but those, the user's
 * included. Two ⌃ ones on a key (an action's, the navigator's own in its field) stay as on macOS: what has the focus first.
 */
export function claimed(actions: readonly Pick<ActionInfo, 'id' | 'keys'>[], keymap: Keymap | undefined): Set<string> {
  return new Set(shortcuts(actions, keymap).filter((b) => !b.weak).map((b) => normalize(b.keys)))
}

/** Each action's shortcut as spelled, the user's or its own; `weak`, its own ⌃ one (`controlOnly`). */
function shortcuts(actions: readonly Pick<ActionInfo, 'id' | 'keys'>[], keymap: Keymap | undefined) {
  const chosen = (action: Pick<ActionInfo, 'id'>) => Boolean(keymap && action.id in keymap)
  return actions.flatMap((action) => {
    const keys = chosen(action) ? keymap![action.id] : action.keys
    return keys ? [{ id: action.id, keys, weak: !chosen(action) && controlOnly(keys) }] : []
  })
}

/** The shortcuts that more than one action is bound to (`bindings`), with those actions. */
export function conflicts(bound: ReadonlyMap<string, string>): Map<string, string[]> {
  const by = new Map<string, string[]>()
  for (const [id, keys] of bound) by.set(keys, [...by.get(keys) ?? [], id])
  return new Map([...by].filter(([, ids]) => ids.length > 1))
}
