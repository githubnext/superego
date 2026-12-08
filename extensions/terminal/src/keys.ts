// Keyboard capture for a Terminal pane: Shift+Escape leaves the terminal, releasing the keyboard to the pane's column
// so the window's shortcuts work, and never reaches the shell; Escape alone is always the shell's (vim, readline,
// TUIs), sent at once. From the column, Return re-enters the terminal.

/** The key fields checked here. */
export type KeyLike = Pick<KeyboardEvent, 'key' | 'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey' | 'repeat'> & {
  isComposing?: boolean
}

/** The key going back into the terminal, as the window spells a shortcut (for `keyLabel`). */
export const REENTER_KEYS = 'enter'

/** Whether a keydown in the terminal leaves it: Shift+Escape, no other modifier, not composing. */
export function isReleaseKey(event: KeyLike): boolean {
  return event.key === 'Escape' && event.shiftKey && !event.metaKey && !event.ctrlKey && !event.altKey && !event.isComposing
}

/** Whether a keydown on a released terminal's column re-enters the terminal (bare Return, not composing). */
export function isReenterKey(event: KeyLike): boolean {
  return event.key === 'Enter' && !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey && !event.repeat && !event.isComposing
}
