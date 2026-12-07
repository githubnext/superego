// Keyboard capture for a Terminal pane: single Escape stays the terminal's (vim, readline, TUIs), while pressing
// Escape twice quickly releases capture to the pane's column so the window's shortcuts work. From there, Return
// re-enters the terminal.

/** How close two bare Escape presses must be (ms) to release keyboard capture. */
export const DOUBLE_ESC_MS = 350

/** The key fields checked by the double-Escape detector and Return re-enter handler. */
export type KeyLike = Pick<KeyboardEvent, 'key' | 'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey' | 'repeat'> & {
  isComposing?: boolean
}

const bare = (event: KeyLike) => !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey

/**
 * Tracks consecutive bare Escape keydowns: the first passes through to the terminal and arms the window; a second
 * within `windowMs` (not a key-repeat) returns `true` and disarms so the caller intercepts it and releases capture.
 * Any other key, modified Escape, or repeat disarms without triggering.
 */
export function createDoubleEsc(windowMs = DOUBLE_ESC_MS, now: () => number = () => Date.now()) {
  let lastEsc = 0
  return {
    /** Feed a keydown event. Returns `true` when the second Escape completes the double-Escape. */
    onKeyDown(event: KeyLike): boolean {
      if (event.isComposing) return false
      if (event.key !== 'Escape' || !bare(event)) {
        lastEsc = 0
        return false
      }
      if (event.repeat) {
        lastEsc = 0
        return false
      }
      const t = now()
      if (lastEsc > 0 && t - lastEsc <= windowMs) {
        lastEsc = 0
        return true
      }
      lastEsc = t
      return false
    },
    reset() {
      lastEsc = 0
    },
  }
}

/** Whether a keydown on a released terminal's column should re-enter the terminal (bare Return, not composing). */
export function isReenterKey(event: KeyLike): boolean {
  return event.key === 'Enter' && bare(event) && !event.repeat && !event.isComposing
}
