// Clip 5, "Everything's a keystroke away" (8.2s): ⌘ held, every control's shortcut shows at its corner; let go, ⌘K's
// Commands, "canv", ↓ to Show the canvas, ↩: the Canvas pane opens beside the thread; ⌃⇥ to the canvas, ⌘⇧↩ gives it
// the thread's room too, and ⌘W closes it, back where it began. The keys shown at the corner as they're pressed.
import { clip } from './clip.mjs'

await clip({ name: '5-keystroke' }, async (c) => {
  const { t, keys } = c
  const { until } = t
  // Where it starts and ends: the thread alone, the keyboard in it (where ⌘W leaves it, so the last frame is the
  // first), no caret blinking in the composer.
  const focusThread = `(() => { const el = document.querySelector('.thread__scroll'); el.focus({ preventScroll: true, focusVisible: true }); return document.activeElement === el })()`
  await until(focusThread, 'the thread focused')
  const canvas = `Boolean(document.querySelector('.canvas-pane'))`
  const maximized = `Boolean(document.querySelector('.panes.has-maximized'))`

  const r = await c.record()
  // 0–2s: ⌘ held, the hints after the hold; let go, gone.
  await r.at(0.3)
  await keys.hold('mod')
  await until(`document.querySelectorAll('.hotkey-hint.is-placed').length >= 8`, 'the hints shown', 1_500)
  await r.at(1.9)
  await keys.release('mod')
  await until(`!document.querySelector('.hotkey-hint')`, 'the hints gone')
  // 2–4s: ⌘K, "canv", the canvas picked.
  await r.at(2.2)
  await keys.press('k', ['mod'])
  await until(`document.activeElement?.placeholder === 'Commands'`, 'Commands open', 1_000)
  await r.at(2.7)
  await keys.type('canv', 0.09)
  await until(`[...document.querySelectorAll('[role=option]')].some((el) => el.textContent.includes('Show the canvas'))`, 'Show the canvas offered', 1_000)
  await r.at(3.4)
  await keys.press('ArrowDown')
  await until(`document.querySelector('.palette .is-active')?.textContent.includes('Show the canvas')`, 'Show the canvas picked', 1_000)
  // 4–5s: ↩, the canvas beside the thread.
  await r.at(4.0)
  await keys.press('Enter')
  await until(canvas, 'the canvas open', 2_000)
  // 5–7s: the keyboard to the canvas (picked from Commands, it opens without it), the canvas over the thread's room,
  // and closed: back where it began.
  await r.at(5.0)
  await keys.press('Tab', ['ctrl'])
  await until(`document.activeElement?.closest('[data-column]')?.dataset.column !== 'thread'`, 'the canvas focused', 1_000)
  await r.at(5.6)
  await keys.press('Enter', ['mod', 'shift'])
  await until(maximized, 'the canvas maximized', 1_000)
  await r.at(6.8)
  await keys.press('w', ['mod'])
  await until(`!(${canvas})`, 'the canvas closed', 1_000)
  await r.stop(8.2)
})
