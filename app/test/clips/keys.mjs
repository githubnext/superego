// Keys for a clip: each pressed as the keyboard sends it (Chromium's own key events, so the app's shortcuts and hotkey
// hints run as for a person), and shown in the recording by a small overlay at the window's bottom-right corner, in the
// app's own colours: keycaps as the app's hotkey hints draw them, a size up to read on a projector. Only in clips: the
// overlay is put in the page by `keys(t)`.
//
//   const k = await keys(t)
//   k.hold('mod')         // ⌘ down, shown until let go
//   k.release('mod')
//   await k.press('k', ['mod'])   // ⌘K, shown a moment
//   await k.type('canv', 0.08)    // typed a letter at a time (not shown: the field shows it)
import { CHOICE, MOD } from '../harness.mjs'

/** Electron's names for the modifiers, from the clip's: `mod` the app's command key, `choice` its picking one. */
const SENT = { mod: MOD, choice: CHOICE, shift: 'shift', alt: 'alt', ctrl: 'control', meta: 'meta' }
/** A key's keyCode as Electron sends a modifier alone. */
const CODE = { meta: 'Meta', control: 'Control', shift: 'Shift', alt: 'Alt' }
/** How the overlay draws a key: macOS's glyphs, as a clip is made to look like the Mac. */
const GLYPH = {
  mod: '⌘', meta: '⌘', choice: '⌃', ctrl: '⌃', control: '⌃', alt: '⌥', shift: '⇧',
  enter: '↩', return: '↩', escape: 'esc', backspace: '⌫', tab: '⇥', space: 'space', arrowup: '↑', arrowdown: '↓', arrowleft: '←', arrowright: '→',
}
/** Keys Electron names otherwise than the DOM does (its accelerators'). */
const ELECTRON = { arrowup: 'Up', arrowdown: 'Down', arrowleft: 'Left', arrowright: 'Right' }
const glyph = (key) => GLYPH[key.toLowerCase()] ?? (key.length === 1 ? key.toUpperCase() : key)

const OVERLAY = `(() => {
  if (document.getElementById('clip-keys')) return
  const style = document.createElement('style')
  style.textContent = \`
    #clip-keys { position: fixed; right: 20px; bottom: 20px; z-index: 2147483647; display: flex; gap: 6px; padding: 8px;
      border-radius: 14px; background: color-mix(in srgb, var(--superego-bg) 82%, transparent); backdrop-filter: blur(12px);
      box-shadow: var(--superego-shadow-float); pointer-events: none; opacity: 0; transform: translateY(6px) scale(.96);
      transition: opacity .16s ease-out, transform .16s ease-out; }
    #clip-keys.is-on { opacity: 1; transform: none; }
    #clip-keys kbd { min-width: 36px; height: 36px; padding: 0 10px; box-sizing: border-box; display: inline-flex; align-items: center;
      justify-content: center; border-radius: 8px; font: 500 17px/1 var(--superego-font); color: var(--superego-text);
      background: var(--superego-raised); box-shadow: var(--superego-control-edge), 0 1px 0 var(--superego-line); }
  \`
  document.head.append(style)
  const el = Object.assign(document.createElement('div'), { id: 'clip-keys' })
  document.body.append(el)
  let timer
  window.__clipKeys = (keys, ms) => {
    clearTimeout(timer)
    if (keys.length) {
      el.replaceChildren(...keys.map((k) => Object.assign(document.createElement('kbd'), { textContent: k })))
      el.classList.add('is-on')
    } else el.classList.remove('is-on')
    if (ms) timer = setTimeout(() => el.classList.remove('is-on'), ms)
  }
})()`

/** The overlay put in `t`'s page, and the keys to press with it. */
export async function keys(t, { shown = 0.9 } = {}) {
  await t.run(OVERLAY)
  const held = []
  const show = (list, ms) => t.run(`window.__clipKeys(${JSON.stringify(list)}, ${ms ?? 0})`)
  const send = (type, keyCode, modifiers) => t.contents().sendInputEvent({ type, keyCode, modifiers })
  const heldSent = () => held.map((m) => SENT[m])
  const sleep = (seconds) => new Promise((resolve) => setTimeout(resolve, seconds * 1000))
  return {
    /** A modifier (`mod`, `shift`…) pressed and held, shown until it's let go. */
    async hold(modifier) {
      // Seen up first: a hold counts only once the key's been seen up since the window last had the keyboard or came
      // into sight (hotkey-hints.tsx), which emulated focus and frame capture make it think it just did.
      send('keyUp', CODE[SENT[modifier]], heldSent())
      held.push(modifier)
      send('keyDown', CODE[SENT[modifier]], heldSent())
      await show(held.map(glyph))
    },
    /** A held modifier let go. */
    async release(modifier) {
      held.splice(held.indexOf(modifier), 1)
      send('keyUp', CODE[SENT[modifier]], heldSent())
      await show(held.map(glyph))
    },
    /**
     * A key pressed with `modifiers` (as harness's `key`: `['mod']` is ⌘ on macOS), shown for `shown` seconds: the
     * modifiers go down first and come up last, as fingers press them. `show: false` presses it unseen.
     */
    async press(key, modifiers = [], { show: seen = true } = {}) {
      const mods = modifiers.map((m) => SENT[m])
      for (const [i, m] of mods.entries()) send('keyDown', CODE[m], mods.slice(0, i + 1))
      const code = ELECTRON[key.toLowerCase()] ?? key
      send('keyDown', code, mods)
      if (key.length === 1 && !mods.some((m) => m !== 'shift')) send('char', key, mods)
      send('keyUp', code, mods)
      for (let i = mods.length - 1; i >= 0; i--) send('keyUp', CODE[mods[i]], mods.slice(0, i))
      if (seen) await show([...modifiers.map(glyph), glyph(key)], shown * 1000)
    },
    /** Text typed where the keyboard is, a letter each `gap` seconds, as the keyboard types it. */
    async type(text, gap = 0.08) {
      for (const [i, letter] of [...text].entries()) {
        if (i) await sleep(gap)
        t.contents().insertText(letter)
      }
    },
    /** Shown by hand: `keys` (glyphs, or names `glyph` knows) for `seconds`, or until shown again (none: hidden). */
    show: (list, seconds) => show(list.map(glyph), seconds ? seconds * 1000 : 0),
    /** Whether the overlay is down (its fade done): a clip's last frame should match its first. */
    hidden: () => t.until(`getComputedStyle(document.getElementById('clip-keys')).opacity === '0'`, 'the key overlay gone'),
  }
}
