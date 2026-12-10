// Clip 2, "Canvas" (~25s): a thread's canvas, over the window; "poster for a jazz night" typed into Generate more, as
// three portrait images, variants; Generate: a prompt and three frames beside it, lines drawn from the prompt, each
// filling in as its image comes (fixtures, fake-images.mjs); ⇧1 to see it all; the art deco one picked and two more
// asked of it, in new colours; the new round beside it, its lines from that one, filling in; one dragged a little,
// snapping in line with a guide. Holds there.
import { clip } from './clip.mjs'
import { pointer } from './pointer.mjs'
import { AGAIN, PROMPT } from './2-canvas.turns.mjs'

await clip({ name: '2-canvas', images: true }, async (c) => {
  const { t, keys, scene } = c
  const { until, run } = t
  // The thread, its canvas over the window, set to make three portrait images as variants.
  const thread = await t.call('thread.start', { cwd: scene.shown.cwd, title: 'Jazz night poster' })
  await run(`[...document.querySelectorAll('.app__sidebar .psb-other')].find((li) => li.textContent.includes('Jazz night poster')).click()`)
  await until(`document.querySelector('.app__titlebar .thread__title')?.textContent === 'Jazz night poster'`, 'the thread shown')
  await t.call('action.run', { id: 'pane.open', params: { thread: thread.id, kind: 'canvas' } })
  await until(`Boolean(document.querySelector('.sc-gen'))`, 'the canvas')
  await run(`document.querySelector('.canvas-pane').closest('[data-column]').querySelector('.panes__maximize').click()`)
  await until(`Boolean(document.querySelector('.panes > .is-maximized .canvas-pane'))`, 'the canvas over the window')
  await run(`[...document.querySelectorAll('.sc-gen__modes button')].find((b) => b.textContent === 'Images').click()`)
  const pick = async (choice, option) => {
    await t.mouse(`.sc-gen [aria-label="${choice}"]`)
    await until(`[...document.querySelectorAll('[role=menuitemradio]')].some((el) => el.textContent.includes(${JSON.stringify(option)}))`, `${choice} open`)
    await run(`[...document.querySelectorAll('[role=menuitemradio]')].find((el) => el.textContent.includes(${JSON.stringify(option)})).click()`)
    await until(`![...document.querySelectorAll('[role=menuitemradio]')].length`, `${choice} closed`)
  }
  await pick('How many', '3 images')
  await pick('Shape', 'Portrait')
  await run(`document.querySelector('.sc-gen textarea').focus()`)
  const p = await pointer(t, { x: 1100, y: 640 })
  const frames = `[...document.querySelectorAll('.sc-frame')]`

  const centre = (js) => run(`(() => { const r = (${js}).getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2, w: r.width, h: r.height } })()`)
  const click = async (at, seconds = 0.8) => { await p.to(at.x, at.y, seconds); await beat(0.3); await p.down(); await p.up() }
  const fit = async () => { await run(`document.querySelector('.sc').focus()`); await keys.press('1', ['shift']); await t.settled() }
  let beat

  const r = await c.record()
  beat = (s) => r.at(r.now() + s)
  // The prompt typed into Generate more, and Generate.
  await beat(0.8)
  await keys.type(PROMPT, 0.05)
  await beat(0.6)
  await keys.press('Enter', [], { show: false })
  await until(`${frames}.length === 3`, 'three frames', 5_000)
  // Each fills in as its image comes; all of it in view.
  await beat(1.0); c.gate('image-1')
  await beat(0.8); c.gate('image-2')
  await beat(0.8); c.gate('image-3')
  await until(`document.querySelectorAll('.sc-frame img').length === 3`, 'three images', 5_000)
  await beat(1.0)
  await fit()
  await beat(1.0)
  // The art deco one picked, two more asked of it: two images, its colours changed.
  await click(await centre(`${frames}[2]`), 1.0)
  await until(`Boolean(document.querySelector('.sc-gen .sc-chip'))`, 'it, in the prompt', 3_000)
  await beat(1.0)
  await click(await centre(`document.querySelector('.sc-gen [aria-label="How many"]')`))
  await until(`[...document.querySelectorAll('[role=menuitemradio]')].some((el) => el.textContent.includes('2 images'))`, 'how many', 3_000)
  await beat(0.5)
  await click(await centre(`[...document.querySelectorAll('[role=menuitemradio]')].find((el) => el.textContent.includes('2 images'))`), 0.5)
  await beat(0.6)
  await click(await centre(`document.querySelector('.sc-gen textarea')`), 0.7)
  await p.hide()
  await keys.type(AGAIN, 0.05)
  await beat(0.6)
  await keys.press('Enter', [], { show: false })
  // The new round beside it, its lines from the one it's made from, filling in.
  await until(`${frames}.length === 5`, 'two more frames', 5_000)
  await beat(0.6)
  await fit()
  await beat(0.8); c.gate('image-4')
  await beat(1.0); c.gate('image-5')
  await until(`document.querySelectorAll('.sc-frame img').length === 5`, 'five images', 5_000)
  await beat(1.4)
  // The burgundy one dragged a little aside: it snaps in line with the emerald, a guide drawn as it goes.
  const last = await centre(`${frames}[4]`)
  const grab = { x: last.x, y: last.y - last.h * 0.15 }
  await p.to(grab.x, grab.y, 1.0)
  await beat(0.3)
  await p.drag(grab.x + last.w * 0.25, grab.y + 5, 1.2)
  await beat(0.4)
  await p.to(grab.x + last.w * 0.6, grab.y + last.h * 0.7, 0.7)
  await p.hide()
  await beat(2.5)
  await r.stop(r.now() + 2)
})
