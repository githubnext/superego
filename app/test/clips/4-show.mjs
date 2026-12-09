// Clip 4, "Agents show, not tell" (~9s): asked for the booking confirmation card, the agent shows three looks of the
// real card side by side; Roomy picked; it asks to dial in the padding against a live preview, the slider dragged and
// the card redrawn as it goes; answered, it styles the page and shows it in a Browser pane beside the thread. Fades
// into its first frame, the question again.
import { createServer } from 'node:http'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { clip } from './clip.mjs'
import { pointer } from './pointer.mjs'
import { ASK, PORT } from './4-show.turns.mjs'

await clip({ name: '4-show', fade: 0.6 }, async (c) => {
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
  // 0–1.5s: Roomy picked.
  await r.at(0.3)
  await p.to(roomy.x, roomy.y, 0.7)
  await r.at(1.2)
  await p.down(); await p.up()
  // 1.5–4.5s: the padding dialled in, the card redrawn as it goes.
  await until(`Boolean(document.querySelector('${ask} .blocks-length .superego-slider__thumb'))`, 'the dial', 3_000)
  await until(framesDrawn, 'its preview drawn', 3_000)
  await run(`document.querySelectorAll('.thread__scroll').forEach((el) => { el.scrollTop = el.scrollHeight })`)
  const thumb = await centre(`${ask} .blocks-length .superego-slider__thumb`)
  const end = await run(`(() => { const r = document.querySelector('${ask} .blocks-length .superego-slider__track').getBoundingClientRect(); return r.right - 2 })()`)
  await r.at(2.0)
  await p.to(thumb.x, thumb.y, 0.6)
  await r.at(2.8)
  await p.drag(end, thumb.y, 1.0)
  await until(`document.querySelector('${ask} input[aria-label="Padding, px"]')?.value === '32'`, 'padding at 32px', 2_000)
  // 4.5–6.5s: answered; the page styled and shown beside the thread.
  const use = await centre(`${ask} .blocks-actions button`, 'Use this')
  await r.at(4.2)
  await p.to(use.x, use.y, 0.5)
  await r.at(4.9)
  await p.down(); await p.up()
  await p.hide()
  await until(() => t.win().contentView.children.some((v) => v.webContents?.getURL().includes('confirm.html') && !v.webContents.isLoading() && v.getVisible()), 'the page beside the thread', 6_000)
  await t.shot('4-page')
  await r.stop(8.8)
  server.close()
})
