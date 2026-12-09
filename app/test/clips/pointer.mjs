import { performance } from 'node:perf_hooks'
// A pointer for a clip: the mouse moved, pressed and dragged as Chromium's own events (so the page's pointer handling
// runs as for a person: a drag on the canvas, its snapping), and drawn in the recording as macOS's arrow, since a
// window's capture has no cursor in it. Only in clips: `pointer(t)` puts it in the page, hidden until it first moves.
//
//   const p = await pointer(t)
//   await p.to(600, 400)               // glides there (0.5s), shown
//   await p.drag(700, 520, 0.8)        // pressed, moved there, let go
//   await p.hide()
const ARROW = `<svg xmlns="http://www.w3.org/2000/svg" width="22" height="30" viewBox="0 0 22 30"><path d="M2 2 L2 24 L7.5 18.5 L11 27 L14.5 25.5 L11 17 L18.5 17 Z" fill="#111" stroke="#fff" stroke-width="1.6" stroke-linejoin="round"/></svg>`

const PAGE = `(() => {
  if (document.getElementById('clip-pointer')) return
  const el = Object.assign(document.createElement('div'), { id: 'clip-pointer' })
  el.innerHTML = ${JSON.stringify(ARROW)}
  el.style.cssText = 'position: fixed; left: 0; top: 0; z-index: 2147483647; pointer-events: none; opacity: 0; transition: opacity .2s; filter: drop-shadow(0 1px 1.5px rgba(0,0,0,.35)); transform-origin: 2px 2px'
  document.body.append(el)
  window.__clipPointer = (x, y, shown, pressed) => {
    el.style.transform = 'translate(' + (x - 2) + 'px,' + (y - 2) + 'px) scale(' + (pressed ? 0.92 : 1) + ')'
    el.style.opacity = shown ? '1' : '0'
  }
})()`

const ease = (k) => k < 0.5 ? 4 * k * k * k : 1 - (-2 * k + 2) ** 3 / 2
const frame = () => new Promise((resolve) => setTimeout(resolve, 1000 / 60))

/** The pointer put in `t`'s page, starting at (`x`, `y`), CSS px. */
export async function pointer(t, { x = 0, y = 0 } = {}) {
  await t.run(PAGE)
  let at = { x, y }
  let pressed = false
  let shown = false
  const draw = () => t.run(`window.__clipPointer(${at.x}, ${at.y}, ${shown}, ${pressed})`)
  const send = (type) => t.contents().sendInputEvent({ type, x: Math.round(at.x), y: Math.round(at.y), button: 'left', clickCount: 1, ...(type === 'mouseMove' && pressed ? { modifiers: ['leftButtonDown'] } : {}) })
  const p = {
    /** Where it is. */
    get at() { return { ...at } },
    /** Shown where it is, without moving. */
    async show() { shown = true; await draw() },
    async hide() { shown = false; await draw() },
    /** Glides to (`x`, `y`) over `seconds`, eased, the page told of every step; shown. */
    async to(x, y, seconds = 0.5) {
      shown = true
      const from = at
      const start = performance.now()
      // By the clock, not by steps: as long as it's asked to take, however long each step takes.
      for (let done = false; !done;) {
        await frame()
        const linear = Math.min(1, (performance.now() - start) / 1000 / seconds)
        done = linear === 1
        const k = ease(linear)
        at = { x: from.x + (x - from.x) * k, y: from.y + (y - from.y) * k }
        send('mouseMove')
        await draw()
      }
    },
    async down() { pressed = true; send('mouseDown'); await draw() },
    async up() { pressed = false; send('mouseUp'); await draw() },
    /** Pressed where it is, moved to (`x`, `y`) over `seconds`, let go. */
    async drag(x, y, seconds = 0.8) {
      await p.down()
      await frame()
      await p.to(x, y, seconds)
      await p.up()
    },
  }
  return p
}
