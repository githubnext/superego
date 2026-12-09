// Clip 2, "Canvas" (~9s): a thread's canvas, over the window; "poster for a jazz night" typed into Generate more, as
// three images, variants; Generate: a prompt card and three frames beside it, lines drawn from the prompt, each filling
// in as its image comes (fixtures, fake-images.mjs); ⇧1 to see it all; one dragged aside, snapping in line with a guide,
// the lines going with it, and back. Fades into its first frame.
import { clip } from './clip.mjs'
import { pointer } from './pointer.mjs'
import { PROMPT } from './2-canvas.turns.mjs'

await clip({ name: '2-canvas', images: true, fade: 0.6 }, async (c) => {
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
  const box = (i) => run(`(() => { const r = ${frames}[${i}].getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height } })()`)

  const r = await c.record()
  // 0–2s: the prompt typed, and Generate.
  await r.at(0.3)
  await keys.type(PROMPT, 0.05)
  await r.at(1.7)
  await keys.press('Enter', [], { show: false })
  await until(`${frames}.length === 3`, 'three frames', 3_000)
  // 2.5–4.5s: each fills in as its image comes.
  await r.at(2.6); c.gate('image-1')
  await r.at(3.2); c.gate('image-2')
  await r.at(3.8); c.gate('image-3')
  await until(`document.querySelectorAll('.sc-frame img').length === 3`, 'three images', 3_000)
  // 4.3s: ⇧1, all of it in view: the prompt, its lines and what it made.
  await r.at(4.3)
  await run(`document.querySelector('.sc').focus()`)
  await keys.press('1', ['shift'])
  await t.settled()
  // 5–7.5s: the third dragged aside, snapping in line with the others (a guide), the lines going with it, and back.
  const art = await box(2)
  const grab = { x: art.x + art.w / 2, y: art.y + art.h * 0.35 }
  await r.at(4.9)
  await p.to(grab.x, grab.y, 0.5)
  await r.at(5.5)
  // A few pixels below the others' tops: it snaps up in line with them, its guide drawn as it goes.
  await p.drag(grab.x + art.w * 0.45, grab.y + 4, 0.8)
  await t.shot('2-dragged')
  await r.at(6.7)
  await p.drag(grab.x, grab.y, 0.7)
  // Let go of it (a click on the board), the pointer gone.
  await r.at(7.5)
  await p.to(art.x + art.w * 0.5, art.y + art.h + 60, 0.4)
  await p.down()
  await p.up()
  await p.hide()
  await r.stop(9.4)
})
