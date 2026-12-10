// Clip 4, "Agents show, not tell" (~20s): asked for the booking confirmation card, the agent shows three looks of the
// real card side by side; Roomy picked; it asks to dial in the padding against a live preview, the slider dragged and
// the card redrawn as it goes; answered, it styles the page and shows it in a Browser pane beside the thread. Holds on
// it.
import { createServer } from 'node:http'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { clip } from './clip.mjs'
import { pointer } from './pointer.mjs'
import { ASK, PORT } from './4-show.turns.mjs'

await clip({ name: '4-show', replaySpeed: 2500 }, async (c) => {
  const { t, scene } = c
  const { until, run } = t
  // Harbor's public/, as the Browser pane loads it.
  const server = createServer((q, r) => {
    try {
      const path = join(scene.shown.cwd, 'public', q.url.slice(1).split('?')[0] || 'confirm.html')
      r.setHeader('content-type', path.endsWith('.css') ? 'text/css' : 'text/html; charset=utf-8')
      r.end(readFileSync(path))
    } catch {
      // Not written yet, or never: a 404, as a browser would see.
      r.statusCode = 404
      r.end()
    }
  })
  await new Promise((resolve, reject) => server.once('error', reject).listen(PORT, '127.0.0.1', resolve))
  const thread = await t.call('thread.start', { cwd: scene.shown.cwd, title: 'Confirmation card' })
  await run(`[...document.querySelectorAll('.app__sidebar .psb-other')].find((li) => li.textContent.includes('Confirmation card')).click()`)
  await until(`document.querySelector('.app__titlebar .thread__title')?.textContent === 'Confirmation card'`, 'the thread shown')
  await t.call('thread.send', { thread: thread.id, text: ASK })
  const ask = '.thread .ask'
  await until(`document.querySelectorAll('${ask} .blocks-tile').length === 3`, 'three looks')
  const framesDrawn = `[...document.querySelectorAll('.thread iframe.blocks-html')].every((f) => f.getBoundingClientRect().height > 40)`
  await until(framesDrawn, 'the looks drawn')
  await t.settled()
  const centre = (selector, text) => run(`(() => { const el = [...document.querySelectorAll(${JSON.stringify(selector)})].find((el) => ${text === undefined ? 'true' : `el.textContent.trim() === ${JSON.stringify(text)}`}); const r = el.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 } })()`)
  const roomy = await run(`(() => { const tile = [...document.querySelectorAll('${ask} .blocks-tile')].find((t) => t.textContent.includes('Roomy')); const r = tile.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height * 0.45 } })()`)
  const p = await pointer(t, { x: roomy.x + 260, y: roomy.y + 260 })

  const r = await c.record()
  const beat = (s) => r.at(r.now() + s)
  // The three looks, a moment to read them; Roomy picked.
  await beat(2.0)
  await p.to(roomy.x, roomy.y, 1.1)
  await beat(0.8)
  await p.down(); await p.up()
  // The dial: its preview drawn, a moment, then the padding dragged slowly, the card redrawn as it goes.
  await until(`Boolean(document.querySelector('${ask} .blocks-length .superego-slider__thumb'))`, 'the dial', 5_000)
  await until(framesDrawn, 'its preview drawn', 5_000)
  await t.settled()
  await beat(1.8)
  const thumb = await centre(`${ask} .blocks-length .superego-slider__thumb`)
  const end = await run(`(() => { const r = document.querySelector('${ask} .blocks-length .superego-slider__track').getBoundingClientRect(); return r.right - 2 })()`)
  await p.to(thumb.x, thumb.y, 1.0)
  await beat(0.4)
  await p.drag(end, thumb.y, 1.8)
  await until(`document.querySelector('${ask} input[aria-label="Padding, px"]')?.value === '32'`, 'padding at 32px', 2_000)
  await beat(1.4)
  // Answered: the page styled and shown beside the thread.
  const use = await centre(`${ask} .blocks-actions button`, 'Use this')
  await p.to(use.x, use.y, 0.9)
  await beat(0.5)
  await p.down(); await p.up()
  await beat(0.4)
  await p.to(use.x + 260, use.y + 200, 0.8)
  await p.hide()
  await until(() => t.win().contentView.children.some((v) => v.webContents?.getURL().includes('confirm.html') && !v.webContents.isLoading() && v.getVisible()), 'the page beside the thread', 8_000)
  await beat(4.0)
  await r.stop(r.now() + 2)
  server.close()
})
