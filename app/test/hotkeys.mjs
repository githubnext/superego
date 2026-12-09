// Hotkey hints (`test/look.sh <dir> hotkeys`): the README header's scene (showcase/header-scene.mjs) with the command key
// held, alone, past the hold: every control a shortcut reaches with its keycap at its corner, none over another nor out
// of the window; let go, they're gone. Light and dark, at 1440×760, as hotkeys-light.png and hotkeys-dark.png.
import { MOD, openApp } from './harness.mjs'
import { farmScene } from './showcase/header-scene.mjs'

const KEY = process.platform === 'darwin' ? 'Meta' : 'Control'

await openApp({ name: 'hotkeys', timeout: 420_000 }, async (t) => {
  const { run, until } = t
  await t.resize(1440, 760)
  const scene = await farmScene(t)
  const placed = `[...document.querySelectorAll('.hotkey-hint.is-placed')]`
  for (const theme of ['light', 'dark']) {
    await t.theme(theme)
    t.contents().sendInputEvent({ type: 'keyDown', keyCode: KEY, modifiers: [MOD] })
    await until(`${placed}.length >= 10`, 'the hints, after the hold', 5_000)
    const clashes = await run(`(() => {
      const boxes = ${placed}.map((h) => ({ text: h.textContent, r: h.getBoundingClientRect() }))
      const out = boxes.filter(({ r }) => r.left < 0 || r.top < 0 || r.right > innerWidth || r.bottom > innerHeight).map((b) => b.text + ' out of the window')
      for (const [i, a] of boxes.entries()) for (const b of boxes.slice(i + 1))
        if (a.r.left < b.r.right && b.r.left < a.r.right && a.r.top < b.r.bottom && b.r.top < a.r.bottom) out.push(a.text + ' over ' + b.text)
      return out
    })()`)
    if (clashes.length) t.fail(`hints overlap: ${clashes.join(', ')}`)
    await scene.shot(`hotkeys-${theme}`)
    t.contents().sendInputEvent({ type: 'keyUp', keyCode: KEY, modifiers: [] })
    await until(`!document.querySelector('.hotkey-hint')`, 'gone as the key is let go')
  }
  scene.close()
})
