// The lines between what was made from what (run by `test/look.sh <dir> canvas-lines`): a brief, two pages, two made
// from both, one from the second of those and three variants of it, with the agent's notes, as the canvas puts them (each
// round in a row under the one before), then moved beside what they're made from (where a prompt's images go) and
// dragged up; checked that no line passes through a frame, a prompt, a note, the brief or a head. Then a prompt from the
// two pages, kept with why it couldn't run, zoomed to (a real wheel's pan begun beside it carrying on over its
// field being edited, and a wheel begun on that field scrolling it, not the board) and duplicated, and another from two of the variants: the busy
// board; a variant dragged out of its row by the pointer, alone (the rest of its row, the rows below and the heads
// where they were), kept where it was let go (the command key held: unsnapped); then dragged to 3px off in line with
// the one it was beside, snapped there with its guides drawn mid-drag (canvas-snap-guides), and Show grid and Snap
// switched off (canvas-snap-off); and closer, about the first round and the prompts from it. Into
// $SUPEREGO_SHOWCASE_OUT as canvas-lines-*.png and canvas-snap-*.png.
import { createServer } from 'node:http'
import { openApp } from './harness.mjs'
import { ASK, PORT } from './showcase/canvas-lines-setup.mjs'

const server = createServer((req, res) => {
  const n = Number(/\/(\d)\.html/.exec(req.url ?? '')?.[1] ?? 1)
  res.writeHead(200, { 'content-type': 'text/html' })
  res.end(`<!doctype html><body style="margin:0;height:100vh;background:linear-gradient(135deg,hsl(${n * 55} 55% 88%),hsl(${n * 55 + 40} 50% 70%))"></body>`)
})
await new Promise((resolve) => server.listen(PORT, '127.0.0.1', resolve))

/** In the page: what's on the board (frames, prompts, notes, the brief, heads), the lines' sampled points, and which lines pass through which. */
const CROSSED = `(() => {
  const frames = [...document.querySelectorAll('.sc__world [data-sc-item], .sc-head')].map((el) => ({ key: el.dataset.scItem ?? el.textContent, r: el.getBoundingClientRect() }))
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
  await until(`document.querySelectorAll('.sc-frame img').length === 8`, 'the eight frames drawn', 60_000)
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
  // A path for each group of what was made from what.
  await until(lines(3), 'the lines drawn')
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
  const node = `document.querySelector('[data-sc-item="p:r5-p"]')`
  await until(`Boolean(${node}?.querySelector('.sc-pnode__error'))`, 'the prompt, with why')
  await until(lines(4), 'the lines into the prompt')
  await shot('canvas-lines-prompt')
  // Selected and zoomed to: the card read at its size.
  await run(`(() => { const el = ${node}.querySelector('.sc-pnode__head'); const r = el.getBoundingClientRect(); for (const type of ['pointerdown', 'pointerup']) el.dispatchEvent(new PointerEvent(type, { bubbles: true, button: 0, clientX: r.left + 4, clientY: r.top + 4 })) })()`)
  await run(`document.querySelector('.sc').dispatchEvent(new KeyboardEvent('keydown', { key: '@', shiftKey: true, bubbles: true }))`)
  await t.settled()
  // No key here: Run can't be pressed.
  if (!(await run(`[...${node}.querySelectorAll('button')].find((b) => b.textContent === 'Run').disabled`))) t.fail('Run pressable with no key')
  await t.shot('canvas-lines-prompt-card')
  step('a pan over the prompt being edited carries on; begun on its field, the field scrolls')
  {
    const field = `${node}.querySelector('.sc-pnode__text')`
    const said = await run(`${field}.value`)
    await t.type('[data-sc-item="p:r5-p"] .sc-pnode__text', Array.from({ length: 30 }, (_, i) => `Line ${i + 1} of a long prompt`).join('\n'))
    await t.settled()
    const at = await run(`(() => { const r = ${field}.getBoundingClientRect(); return { x: r.left + r.width / 2, above: r.top - 120, scroll: ${field}.scrollHeight - ${field}.clientHeight } })()`)
    if (at.scroll < 50) t.fail(`the long prompt doesn't overflow its field (${at.scroll}px)`)
    const view = () => run(`document.querySelector('.sc__world').style.transform`)
    const was = await view()
    // Begun beside the card, then over the field as the board slides it under the pointer.
    const middle = () => run(`(() => { const r = ${field}.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 } })()`)
    t.wheel(at.x, at.above, { deltaY: -30 })
    t.wheel(at.x, at.above, { deltaY: -30 })
    const over = await middle()
    if (!(await run(`document.elementFromPoint(${over.x}, ${over.y}) === ${field}`))) t.fail('the field isn\'t under the pointer')
    for (let i = 0; i < 4; i++) t.wheel(over.x, over.y, { deltaY: 30 })
    await t.settled()
    // As long as a wheel's scroll of the field would take to show; and the gesture at rest after.
    await new Promise((done) => setTimeout(done, 400))
    if ((await view()) === was) t.fail('the pan begun beside the prompt did nothing')
    if (await run(`${field}.scrollTop`)) t.fail('the prompt\'s field took a pan begun beside it')
    if (!(await run(`document.activeElement === ${field}`))) t.fail('the prompt\'s field lost the focus')
    // Rested: a wheel begun on the field being edited scrolls it, and the board stays.
    const panned = await view()
    const on = await middle()
    for (let i = 0; i < 3; i++) t.wheel(on.x, on.y, { deltaY: 40 })
    await t.settled()
    // A wheel's scroll is animated: it gets there in a while.
    await until(`${field}.scrollTop > 0`, 'the edited field scrolled by a wheel begun on it')
    if ((await view()) !== panned) t.fail('a wheel begun on the edited field panned the board')
    await t.type('[data-sc-item="p:r5-p"] .sc-pnode__text', said)
    await run(`${field}.blur()`)
  }
  step('duplicated: a prompt of its own, nothing made')
  await run(`[...${node}.querySelectorAll('button')].find((b) => b.textContent === 'Duplicate').click()`)
  await until(`Boolean(document.querySelector('[data-sc-item="p:r6-p"]'))`, 'the copy')
  await until(lines(5), 'the lines into the copy')
  await shot('canvas-lines-prompt-copy')

  step('another prompt, from two of the variants: the busy board')
  await run(`window.superego.call('local', 'action.run', { id: 'canvas.generate', params: ${JSON.stringify({ thread: id, prompt: 'The wide one as a poster', from: ['r4a', 'r4c'], n: 3 })} }).catch(() => {})`)
  await until(`Boolean(document.querySelector('[data-sc-item="p:r7-p"]'))`, 'the third prompt')
  await until(lines(6), 'the lines into it')
  // The canvas maximized, in a bigger window: read whole.
  await t.resize(2200, 1400)
  await run(`document.querySelector('.panes__maximize[aria-label^="Maximize Canvas"]').click()`)
  await t.settled()
  await shot('canvas-lines-busy')

  step('a variant dragged down out of its row by the pointer: it alone moves (not the rest of its row, the rows below or a head), and stays where it was let go')
  /** Where everything on the board is drawn: items by key, heads by their words. */
  const drawn = () => run(`[...document.querySelectorAll('.sc__world [data-sc-item], .sc-head')].map((el) => [el.dataset.scItem ?? el.textContent, el.style.left, el.style.top, el.style.width].join(' '))`)
  const before = (await drawn()).filter((d) => !d.startsWith('f:r4b '))
  const was = await rect('f:r4b')
  const z = await run(`parseFloat(document.querySelector('.sc__pct').textContent) / 100`)
  await run(`(() => {
    const el = document.querySelector('[data-sc-item="f:r4b"]')
    const sc = document.querySelector('.sc')
    const r = el.getBoundingClientRect()
    // The command key held as it moves: where the pointer puts it, not snapped (to the grid, or in line with another).
    const at = (dy) => ({ bubbles: true, cancelable: true, button: 0, pointerId: 1, pointerType: 'mouse', isPrimary: true, clientX: r.left + 20, clientY: r.top + 20 + dy, ...(dy ? { metaKey: true, ctrlKey: true } : {}) })
    el.dispatchEvent(new PointerEvent('pointerdown', at(0)))
    sc.dispatchEvent(new PointerEvent('pointermove', at(150)))
    sc.dispatchEvent(new PointerEvent('pointermove', at(300)))
    sc.dispatchEvent(new PointerEvent('pointerup', at(300)))
  })()`)
  await t.settled()
  // Where it was let go (the zoom's percent is rounded), and the canvas has it there.
  const now = await rect('f:r4b')
  if (now.x !== was.x || Math.abs(now.y - was.y - 300 / z) > 300 / z * 0.03) t.fail(`r4b drawn at ${now.x},${now.y}, let go about ${was.x},${Math.round(was.y + 300 / z)}`)
  await until(`window.superego.call('local', 'value.watch', { key: 'canvas.board', scope: '${id}' }).then(({ value }) => value.rounds.find((r) => r.id === 'r4').frames[1].pos?.y === ${now.y})`, 'the canvas has it where it was let go')
  const after = (await drawn()).filter((d) => !d.startsWith('f:r4b '))
  const moved = before.filter((d) => !after.includes(d))
  if (moved.length || after.length !== before.length) t.fail(`moved with r4b: ${moved.join(', ') || 'something drawn or gone'}`)
  await shot('canvas-lines-moved')

  step('snapped: the variant dragged to 3px off in line with the one it was beside, its guides drawn mid-drag; let go, in line')
  const drag = (end) => `(() => {
    const el = document.querySelector('[data-sc-item="f:r4b"]'), to = document.querySelector('[data-sc-item="f:r4a"]').getBoundingClientRect()
    const r = el.getBoundingClientRect(), sc = document.querySelector('.sc')
    const at = (x, y) => ({ bubbles: true, cancelable: true, button: 0, pointerId: 1, pointerType: 'mouse', isPrimary: true, clientX: x, clientY: y })
    const [x, y] = [r.left + 20, r.top + 20]
    if (!${end}) el.dispatchEvent(new PointerEvent('pointerdown', at(x, y)))
    sc.dispatchEvent(new PointerEvent(${end} ? 'pointerup' : 'pointermove', at(x + (${end} ? 0 : to.left - r.left + 3), y + (${end} ? 0 : 40))))
  })()`
  await run(drag(false))
  await t.settled()
  const lined = await run(`document.querySelector('[data-sc-item="f:r4b"]').style.left === document.querySelector('[data-sc-item="f:r4a"]').style.left`)
  const guides = await run(`document.querySelectorAll('.sc-guide').length`)
  if (!lined || !guides) t.fail(`r4b mid-drag: ${lined ? '' : 'not in line with r4a, '}${guides} guides`)
  await t.shot('canvas-snap-guides')
  await run(drag(true))
  await t.settled()
  if (await run(`document.querySelectorAll('.sc-guide').length`)) t.fail('guides left after the drag')

  step('Show grid and Snap off: the plain board')
  for (const label of ['Show grid', 'Snap']) await run(`document.querySelector('.sc__zoom [aria-label="${label}"]').click()`)
  await until(`!document.querySelector('.sc__grid') && document.querySelector('.sc__zoom [aria-label="Snap"]').getAttribute('aria-pressed') === 'false'`, 'both off')
  await t.shot('canvas-snap-off')

  step('closer: the first round and the prompts from it, zoomed to the second page and out a little')
  const sheet = `document.querySelector('[data-sc-item="f:r1b"]')`
  await run(`(() => { const el = ${sheet}; const r = el.getBoundingClientRect(); for (const type of ['pointerdown', 'pointerup']) el.dispatchEvent(new PointerEvent(type, { bubbles: true, button: 0, pointerId: 1, isPrimary: true, clientX: r.left + 20, clientY: r.top + 20 })) })()`)
  await run(`document.querySelector('.sc').dispatchEvent(new KeyboardEvent('keydown', { key: '@', shiftKey: true, bubbles: true }))`)
  for (let i = 0; i < 5; i++) await run(`document.querySelector('.sc [aria-label="Zoom out"]').click()`)
  await t.settled()
  await t.shot('canvas-lines-closer')

  step('Show grid at 44%, 100% and 25%, light and dark; at 44% panned by bits of a pixel, the dots one grid with the board')
  await run(`document.querySelector('.sc__zoom [aria-label="Show grid"]').click()`)
  const world = `document.querySelector('.sc__world').style.transform`
  const zoomTo = (z) => run(`(() => {
    const sc = document.querySelector('.sc'), r = sc.getBoundingClientRect(), now = Number(/scale\\(([^)]+)\\)/.exec(${world})[1])
    sc.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, ctrlKey: true, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2, deltaY: -Math.log(${z} / now) / 0.012 }))
  })()`)
  const pan = (dx, dy) => run(`document.querySelector('.sc').dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaX: ${dx}, deltaY: ${dy} }))`)
  // One grid, placed by the world's own view: the pattern's tile centred on the world's origin, whatever the pan (to
  // what the transform's text keeps of it).
  const oneGrid = async (what) => {
    const got = await run(`(() => {
      const g = document.querySelector('.sc__grid'), p = document.querySelectorAll('.sc__grid pattern')
      const [, x, y] = /translate\\(([-\\d.e]+)px, ([-\\d.e]+)px\\)/.exec(${world}).map(Number)
      const [, ox = 0, oy = 0] = (/translate3d\\(([-\\d.e]+)px, ([-\\d.e]+)px/.exec(g?.style.transform ?? '') ?? []).map(Number)
      const w = p[0] && Number(p[0].getAttribute('width'))
      const wrap = (d) => ((d % w) + w + w / 2) % w - w / 2
      return { grids: document.querySelectorAll('.sc__grid').length, patterns: p.length, dx: p[0] && wrap(Number(p[0].getAttribute('x')) + w / 2 + ox - x), dy: p[0] && wrap(Number(p[0].getAttribute('y')) + w / 2 + oy - y) }
    })()`)
    if (got.grids !== 1 || got.patterns !== 1 || Math.abs(got.dx) > 0.01 || Math.abs(got.dy) > 0.01) t.fail(`${what}: ${JSON.stringify(got)}`)
  }
  for (const z of [0.44, 1, 0.25]) {
    await zoomTo(z)
    await t.settled()
    await oneGrid(`at ${z * 100}%`)
    await t.both(`canvas-grid-${Math.round(z * 100)}`)
  }
  await zoomTo(0.44)
  await t.theme('dark')
  for (let i = 1; i <= 3; i++) {
    await pan(7.3, 3.7)
    await t.settled()
    await oneGrid(`panned ${i}`)
    await t.shot(`canvas-grid-pan-${i}`)
  }
  server.close()
})
