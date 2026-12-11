// A key as the agent names it (`Enter`, `Meta+A`, `ArrowDown`, `a`), as DevTools' key events for it
// (`Input.dispatchKeyEvent`): what the page sees as the user pressing it. Editing shortcuts on a Mac take a command
// too (`selectAll`), as Chromium's own key bindings would give them. None that copies, cuts or pastes, on any platform:
// the clipboard is the user's (the app refuses them too).
import { clipboardKey } from '@superegotools/protocol'

/** A key's events: down (with text, if it types), up. */
export type KeyPress = { key: string; code: string; keyCode: number; text?: string; modifiers: number; commands?: string[] }

const MODIFIERS: Record<string, number> = { alt: 1, option: 1, control: 2, ctrl: 2, meta: 4, cmd: 4, command: 4, shift: 8 }

const NAMED: Record<string, { key: string; code: string; keyCode: number; text?: string }> = {
  enter: { key: 'Enter', code: 'Enter', keyCode: 13, text: '\r' },
  return: { key: 'Enter', code: 'Enter', keyCode: 13, text: '\r' },
  tab: { key: 'Tab', code: 'Tab', keyCode: 9 },
  escape: { key: 'Escape', code: 'Escape', keyCode: 27 },
  esc: { key: 'Escape', code: 'Escape', keyCode: 27 },
  backspace: { key: 'Backspace', code: 'Backspace', keyCode: 8 },
  delete: { key: 'Delete', code: 'Delete', keyCode: 46 },
  space: { key: ' ', code: 'Space', keyCode: 32, text: ' ' },
  arrowup: { key: 'ArrowUp', code: 'ArrowUp', keyCode: 38 },
  arrowdown: { key: 'ArrowDown', code: 'ArrowDown', keyCode: 40 },
  arrowleft: { key: 'ArrowLeft', code: 'ArrowLeft', keyCode: 37 },
  arrowright: { key: 'ArrowRight', code: 'ArrowRight', keyCode: 39 },
  home: { key: 'Home', code: 'Home', keyCode: 36 },
  end: { key: 'End', code: 'End', keyCode: 35 },
  pageup: { key: 'PageUp', code: 'PageUp', keyCode: 33 },
  pagedown: { key: 'PageDown', code: 'PageDown', keyCode: 34 },
}
for (let n = 1; n <= 12; n++) NAMED[`f${n}`] = { key: `F${n}`, code: `F${n}`, keyCode: 111 + n }

/**
 * The editing commands Chromium binds to ⌘ and a key on a Mac (⌘⇧ for redo): without them a dispatched ⌘A selects
 * nothing. Not the clipboard's (⌘C, ⌘X, ⌘V).
 */
const MAC_COMMANDS: Record<string, string> = { a: 'selectAll', z: 'undo' }
const MAC_SHIFT_COMMANDS: Record<string, string> = { z: 'redo' }

/** `combo` (`Meta+A`, `Shift+Tab`, `Enter`, `a`) as a key press; why not, for what isn't one. */
export function keyPress(combo: string, mac = true): KeyPress | { error: string } {
  const parts = combo.split('+').map((p) => p.trim())
  // `Meta++`: the last part is `+` itself.
  if (combo.endsWith('++')) { parts.splice(-2, 2, '+') }
  const name = parts.pop() ?? ''
  let modifiers = 0
  for (const part of parts) {
    const bit = MODIFIERS[part.toLowerCase()]
    if (!bit) return { error: `"${part}" isn't a modifier (Alt, Control, Meta, Shift)` }
    modifiers |= bit
  }
  const named = NAMED[name.toLowerCase()]
  let press: KeyPress
  if (named) press = { ...named, modifiers }
  else if ([...name].length === 1) {
    const char = name
    const upper = char.toUpperCase()
    const letter = /[a-z]/i.test(char)
    const digit = /\d/.test(char)
    // A letter as typed: capital only with Shift (`Meta+A` is ⌘ and a).
    const shifted = letter ? (modifiers & 8 ? upper : char.toLowerCase()) : char
    press = {
      key: letter ? shifted : char, code: letter ? `Key${upper}` : digit ? `Digit${char}` : '', keyCode: letter ? upper.charCodeAt(0) : char.charCodeAt(0), modifiers,
      // A character with a modifier other than Shift types nothing.
      ...(modifiers & ~8 ? {} : { text: letter ? shifted : char }),
    }
  } else return { error: `"${name}" isn't a key: name one as Enter, Tab, Escape, ArrowDown, Backspace, a single character, with modifiers as Meta+A` }
  if (clipboardKey({ key: press.key, code: press.code, windowsVirtualKeyCode: press.keyCode, modifiers })) {
    return { error: `${combo} copies, cuts or pastes, and the clipboard is the user's: type the text itself (browser_type)` }
  }
  const command = !mac ? undefined : modifiers === 4 ? MAC_COMMANDS[press.key.toLowerCase()] : modifiers === (4 | 8) ? MAC_SHIFT_COMMANDS[press.key.toLowerCase()] : undefined
  return command ? { ...press, commands: [command] } : press
}
