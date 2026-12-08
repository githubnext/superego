// The lines between what was made from what (run by `test/look.sh <dir> canvas-lines`): two pages, two made from both
// and one from the second of those, as the canvas puts them (each round in a row under the one before), then moved
// beside what they're made from (where a prompt's images go) and dragged up; checked that no line passes through a
// frame. Then a prompt from the two pages, kept with why it couldn't run, zoomed to and duplicated. Into
// $SUPEREGO_SHOWCASE_OUT as canvas-lines-*.png.
import { createServer } from 'node:http'
import { openApp } from './harness.mjs'
import { ASK, PORT } from './showcase/canvas-lines-setup.mjs'

const server = createServer((req, res) => {
  const n = Number(/\/(\d)\.html/.exec(req.url ?? '')?.[1] ?? 1)
  res.writeHead(200, { 'content-type': 'text/html' })
  res.end(`<!doctype html><body style="margin:0;height:100vh;background:linear-gradient(135deg,hsl(${n * 55} 55% 88%),hsl(${n * 55 + 40} 50% 70%))"></body>`)
})
await new Promise((resolve) => server.listen(PORT, '127.0.0.1', resolve))

/** In the page: frames on the screen, the lines' sampled points, and which lines pass through which frame. */
const CROSSED = `(() => {
  const frames = [...document.querySelectorAll('.sc-frame[data-sc-item]')].map((el) => ({ key: el.dataset.scItem, r: el.getBoundingClientRect() }))
  const out = []
  for (const path of document.querySelectorAll('.sc__edges path')) {
    const n = path.getTotalLength()
    const m = path.getScreenCTM()
    for (let i = 0; i <= 200; i++) {
      const p = path.getPointAtLength(n * i / 200).matrixTransform(m)
      for (const f of frames) if (p.x > f.r.left + 2 && p.x < f.r.right - 2 && p.y > f.r.top + 2 && p.y < f.r.bottom - 2) out.push(f.key)
    }
  }
  return [...new Set(out)]
})()`

await openApp({ name: 'canvas-lines', timeout: 180_000 }, async (t) => {
  const { run, until } = t
  const step = (what) => console.log(`canvas-lines: ${what}`)
  await t.resize(1500, 900)
  const call = (method, params) => run(`window.superego.call('local', ${JSON.stringify(method)}, ${JSON.stringify(params)})`)

  step('the agent puts its rounds on the canvas')
  await call('action.run', { id: 'project.create', params: { path: process.env.SUPEREGO_SHOWCASE_PROJECT } })
  const { id } = await call('thread.start', { cwd: process.env.SUPEREGO_SHOWCASE_PROJECT, title: 'Hero poses' })
  const line = `[...document.querySelectorAll('.app__sidebar .psb-other')].find((li) => li.textContent.includes('Hero poses'))`
  await until(`Boolean(${line})`, 'the thread listed')
  await run(`${line}.click()`)
  await call('thread.send', { thread: id, text: ASK })
  await until(`document.querySelectorAll('.sc-frame img').length === 5`, 'the five frames drawn', 60_000)
  await until(`window.superego.call('local', 'thread.list', {}).then((list) => list.find((t) => t.id === '${id}')?.status?.state === 'done')`, 'the turn done', 30_000)

  const rect = (key) => run(`(() => { const s = document.querySelector('[data-sc-item="${key}"]').style; return { x: parseFloat(s.left), y: parseFloat(s.top), w: parseFloat(s.width), h: parseFloat(s.height) } })()`)
  const lines = (n) => `document.querySelectorAll('.sc__edges path').length === ${n}`
  const shot = async (name) => {
    await run(`document.querySelector('.sc__pct').click()`)
    await t.settled()
    const crossed = await run(CROSSED)
    if (crossed.length) t.fail(`${name}: a line through ${crossed.join(', ')}`)
    await t.shot(name)
  }
  const place = (items) => call('action.run', { id: 'canvas.place', params: { thread: id, items } })

  step('each round in a row under the one before')
  await until(lines(6), 'the lines drawn')
  await shot('canvas-lines-stacked')

  step("moved beside what they're made from")
  const [r1a, r1b, r2a, r2b, r3a] = await Promise.all(['f:r1a', 'f:r1b', 'f:r2a', 'f:r2b', 'f:r3a'].map(rect))
  const x2 = r1b.x + r1b.w + 320
  const x3 = x2 + 2 * r2a.w + 80 + 320
  await place([
    { key: 'f:r2a', x: x2, y: r1a.y, w: r2a.w }, { key: 'f:r2b', x: x2 + r2a.w + 80, y: r1a.y, w: r2b.w },
    { key: 'f:r3a', x: x3, y: r1a.y, w: r3a.w },
  ])
  await until(`parseFloat(document.querySelector('[data-sc-item="f:r3a"]').style.left) === ${x3}`, 'r3a moved')
  await shot('canvas-lines-beside')

  step('the images dragged up, as in the report')
  await place([
    { key: 'f:r2a', x: x2, y: r1a.y - 500, w: r2a.w }, { key: 'f:r2b', x: x2 + r2a.w + 80, y: r1a.y - 500, w: r2b.w },
    { key: 'f:r3a', x: x3, y: r1a.y + 400, w: r3a.w },
  ])
  await until(`parseFloat(document.querySelector('[data-sc-item="f:r2a"]').style.top) === ${r1a.y - 500}`, 'r2a moved')
  await shot('canvas-lines-dragged')

  step('the images dragged left of and above what they are made from')
  await place([
    { key: 'f:r2a', x: r1a.x - 3000, y: r1a.y - 1900, w: r2a.w }, { key: 'f:r2b', x: r1a.x - 3000 + r2a.w + 80, y: r1a.y - 1900, w: r2b.w },
    { key: 'f:r3a', x: r1a.x - 3000 - r3a.w - 400, y: r1a.y - 1900 + 600, w: r3a.w },
  ])
  await until(`parseFloat(document.querySelector('[data-sc-item="f:r2a"]').style.top) === ${r1a.y - 1900}`, 'r2a moved')
  await shot('canvas-lines-above-left')

  step('a prompt from two pages, kept with why it could not run (no key here)')
  const said = await run(`window.superego.call('local', 'action.run', { id: 'canvas.generate', params: ${JSON.stringify({ thread: id, prompt: 'As a pencil sketch, warm paper', from: ['r1a', 'r1b'], n: 2 })} }).then(() => 'ran', (e) => e.message)`)
  if (!/OpenAI API key/.test(said)) t.fail(`the prompt ran, or failed otherwise: ${said}`)
  const node = `document.querySelector('[data-sc-item="p:r4-p"]')`
  await until(`Boolean(${node}?.querySelector('.sc-pnode__error'))`, 'the prompt, with why')
  await until(lines(9), 'the lines into the prompt')
  await shot('canvas-lines-prompt')
  // Selected and zoomed to: the card read at its size.
  await run(`(() => { const el = ${node}.querySelector('.sc-pnode__head'); const r = el.getBoundingClientRect(); for (const type of ['pointerdown', 'pointerup']) el.dispatchEvent(new PointerEvent(type, { bubbles: true, button: 0, clientX: r.left + 4, clientY: r.top + 4 })) })()`)
  await run(`document.querySelector('.sc').dispatchEvent(new KeyboardEvent('keydown', { key: '@', shiftKey: true, bubbles: true }))`)
  await t.settled()
  // No key here: Run can't be pressed.
  if (!(await run(`[...${node}.querySelectorAll('button')].find((b) => b.textContent === 'Run').disabled`))) t.fail('Run pressable with no key')
  await t.shot('canvas-lines-prompt-card')
  step('duplicated: a prompt of its own, nothing made')
  await run(`[...${node}.querySelectorAll('button')].find((b) => b.textContent === 'Duplicate').click()`)
  await until(`Boolean(document.querySelector('[data-sc-item="p:r5-p"]'))`, 'the copy')
  await shot('canvas-lines-prompt-copy')
  server.close()
})
