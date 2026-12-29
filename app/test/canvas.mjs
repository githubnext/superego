// Canvas in the window (run by `test/look.sh <dir> canvas`): an agent puts a brief, a round of five pages and a merge
// round on its canvas; the pane it opens beside the thread draws the cards and the frames' pictures, fitted into view.
// Closed and opened again on a view that shows none of it, it's fitted again. Then the merge round's card at 100% and
// 60%, read in the drawer (a wide pane, words of it picked and commented on) and over the board (a narrow one), a pen stroke at 400% (checked as thin as at 100%), "Generate more…" on Pages and on Images with no key, the
// tools with their keys, a prompt made with Nano Banana and no Gemini key (its model menu open), a picture dragged over the board and dropped on it, and Send's box for a note. Into $SUPEREGO_SHOWCASE_OUT as canvas-*.png.
import { createServer } from 'node:http'
import { openApp } from './harness.mjs'
import { ASK, PORT, VARIANTS } from './showcase/canvas-setup.mjs'

const server = createServer((req, res) => {
  const n = Number(/\/(\d)\.html/.exec(req.url ?? '')?.[1] ?? 1)
  res.writeHead(200, { 'content-type': 'text/html' })
  res.end(`<!doctype html><body style="margin:0;font:64px system-ui;display:grid;place-items:center;height:100vh;background:hsl(${n * 60} 60% 85%)"><h1>${VARIANTS[n - 1]}</h1></body>`)
})
await new Promise((resolve) => server.listen(PORT, '127.0.0.1', resolve))

/** In the page: the board's box, and each card's and frame's box, whether it's in the board's. */
const SEEN = `(() => {
  const sc = document.querySelector('.sc')
  const box = sc.getBoundingClientRect()
  const items = [...document.querySelectorAll('[data-sc-item]')].map((el) => {
    const r = el.getBoundingClientRect()
    return { key: el.dataset.scItem, inView: r.width > 0 && r.left >= box.left && r.right <= box.right && r.top >= box.top && r.bottom <= box.bottom }
  })
  return { box: [box.width, box.height].map(Math.round), world: document.querySelector('.sc__world').style.transform, items }
})()`

await openApp({ name: 'canvas', timeout: 180_000 }, async (t) => {
  const { run, until } = t
  const step = (what) => console.log(`canvas: ${what}`)
  await t.resize(1500, 900)
  const call = (method, params) => run(`window.superego.call('local', ${JSON.stringify(method)}, ${JSON.stringify(params)})`)
  const inView = async (what) => {
    const seen = await run(SEEN)
    if (seen.box[1] < 400) t.fail(`${what}: the board ${seen.box.join('×')}, not the pane's height`)
    const out = seen.items.filter((i) => !i.inView)
    if (seen.items.length !== 11 || out.length) t.fail(`${what}: not in view at ${seen.world}: ${out.map((i) => i.key).join(', ') || `${seen.items.length} items`}`)
  }

  step('the agent puts a round of five pages on the canvas')
  // In a project, so the sidebar lists the thread, and it's opened from its line there.
  await call('action.run', { id: 'project.create', params: { path: process.env.SUPEREGO_SHOWCASE_PROJECT } })
  const { id } = await call('thread.start', { cwd: process.env.SUPEREGO_SHOWCASE_PROJECT, title: 'Hero directions' })
  const line = `[...document.querySelectorAll('.app__sidebar .psb-other')].find((li) => li.textContent.includes('Hero directions'))`
  await until(`Boolean(${line})`, 'the thread listed')
  await run(`${line}.click()`)
  await call('thread.send', { thread: id, text: ASK })
  await until(`document.querySelectorAll('.sc-frame img').length === 7`, 'the seven frames drawn', 60_000)
  await until(`window.superego.call('local', 'thread.list', {}).then((list) => list.find((t) => t.id === '${id}')?.status?.state === 'done')`, 'the turn done', 30_000)
  await t.settled()
  await inView('opened by canvas_add')
  await t.shot('canvas-canvas')

  step('opened again on a view that shows none of it')
  const pane = (await call('thread.list', {})).find((th) => th.id === id).panes.find((p) => p.kind === 'canvas')
  await call('pane.close', { thread: id, pane: pane.id })
  await until(`!document.querySelector('.sc')`, 'the pane closed')
  await run(`(() => {
    const key = Object.keys(localStorage).find((k) => k.endsWith('canvas.view.v4.local.${id}'))
    localStorage.setItem(key, JSON.stringify({ z: 0.02, x: 216, y: -400 }))
  })()`)
  await call('pane.open', { thread: id, kind: 'canvas' })
  await until(`document.querySelectorAll('.sc-frame img').length === 7`, 'the frames drawn again')
  await t.settled()
  await inView('opened on a view showing none of it')

  // At 100%, round 2's card (a long read, a wide table, questions) and the brief's, as they read on the board.
  const reopenAt = async (key, z) => {
    const at = await run(`(() => { const el = document.querySelector('[data-sc-item="${key}"]'); return { x: parseFloat(el.style.left), y: parseFloat(el.style.top) } })()`)
    await call('pane.close', { thread: id, pane: (await call('thread.list', {})).find((th) => th.id === id).panes.find((p) => p.kind === 'canvas').id })
    await until(`!document.querySelector('.sc')`, 'the pane closed')
    const view = { z, x: 70 - at.x * z, y: 70 - at.y * z }
    await run(`(() => {
      const key = Object.keys(localStorage).find((k) => k.endsWith('canvas.view.v4.local.${id}'))
      localStorage.setItem(key, ${JSON.stringify(JSON.stringify(view))})
    })()`)
    await call('pane.open', { thread: id, kind: 'canvas' })
    await until(`document.querySelectorAll('.sc-frame img').length === 7`, 'the frames drawn again')
    await t.settled()
  }
  // A note at 40% is at its own CSS size (the board's things are drawn 2.5× in the world); at 25% the pages fit.
  await reopenAt('c:r2-1', 0.4)
  await t.shot('canvas-card')
  await reopenAt('c:r2-1', 0.25)
  await t.shot('canvas-card-fit')

  // Pressed, the note is read in full: in a drawer beside the board in a wide pane, the board slid so the round's
  // frames sit left of it; over the board in a narrow one.
  const press = (key) => run(`(() => {
    const el = document.querySelector('[data-sc-item="${key}"]')
    const r = el.getBoundingClientRect()
    const at = { bubbles: true, button: 0, clientX: r.left + 20, clientY: r.top + 20, pointerId: 1 }
    el.dispatchEvent(new PointerEvent('pointerdown', at))
    return new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => { el.dispatchEvent(new PointerEvent('pointerup', at)); done(true) })))
  })()`)
  await t.resize(2200, 1000)
  await t.settled()
  await press('c:r2-1')
  await until(`Boolean(document.querySelector('.sc-reader.is-drawer'))`, 'the note in the drawer')
  await t.settled()
  const beside = await run(`(() => {
    const drawer = document.querySelector('.sc-reader').getBoundingClientRect()
    return ['f:r2a', 'f:r2b', 'c:r2-1'].filter((k) => document.querySelector('[data-sc-item="' + k + '"]').getBoundingClientRect().right > drawer.left)
  })()`)
  if (beside.length) t.fail(`under the drawer: ${beside.join(', ')}`)
  await t.shot('canvas-note-drawer')

  // Words picked in the note: Comment, said, and a pin on the note on the board, listed under it in the drawer.
  await run(`(() => {
    const p = [...document.querySelectorAll('.sc-reader__text p')].find((el) => el.textContent.startsWith('I kept the hero image'))
    const range = document.createRange()
    range.setStart(p.firstChild, 0)
    range.setEnd(p.firstChild, 'I kept the hero image off both'.length)
    getSelection().removeAllRanges()
    getSelection().addRange(range)
    p.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }))
  })()`)
  await until(`Boolean(document.querySelector('.sc-reader__comment'))`, 'Comment by the words')
  await t.settled()
  await t.shot('canvas-note-pick')
  await run(`document.querySelector('.sc-reader__comment').click()`)
  await until(`Boolean(document.querySelector('.sc-reader__write textarea'))`, 'the field')
  await t.type('.sc-reader__write textarea', 'Keep the image, smaller.', { enter: true })
  await until(`document.querySelector('.sc-reader__marks')?.textContent.includes('Keep the image, smaller.')`, 'the note listed')
  await until(`Boolean(document.querySelector('.sc-pin.is-pending'))`, 'its pin on the note')
  await t.settled()
  await t.shot('canvas-note-marked')
  await run(`document.querySelector('.sc-reader').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`)
  await until(`!document.querySelector('.sc-reader')`, 'the drawer closed')
  await t.resize(1500, 900)
  await t.settled()
  await press('c:r2-1')
  await until(`Boolean(document.querySelector('.sc-reader.is-sheet'))`, 'the note over the board')
  await t.settled()
  await t.shot('canvas-note-sheet')
  await run(`[...document.querySelectorAll('.sc-reader button')].find((b) => b.textContent === '← Board').click()`)
  await until(`!document.querySelector('.sc-reader')`, 'back to the board')

  // A stroke on r2a at 100%, the page at its own size, and at 400%: as thin on the screen at either.
  await call('action.run', { id: 'canvas.mark', params: { thread: id, on: 'r2a', shape: { kind: 'pen', points: [[0.05, 0.1], [0.12, 0.16], [0.2, 0.12], [0.28, 0.2]] } } })
  await reopenAt('f:r2a', 1)
  await t.shot('canvas-pen-100')
  await reopenAt('f:r2a', 4)
  const stroke = await run(`getComputedStyle(document.querySelector('.sc__ink path')).strokeWidth`)
  if (parseFloat(stroke) * 4 > 3) t.fail(`the pen's stroke at 400% is ${stroke} in the world: ${parseFloat(stroke) * 4}px on the screen`)
  await t.shot('canvas-pen-400')

  // "Generate more…" switched to Images with no key: why not, and Send off.
  await run(`[...document.querySelectorAll('.sc-gen__modes button')].find((b) => b.textContent === 'Images').click()`)
  await until(`Boolean(document.querySelector('.sc-gen__note'))`, 'images need a key')
  await t.shot('canvas-generate-images', `document.querySelector('.sc-gen')`)
  await run(`[...document.querySelectorAll('.sc-gen__modes button')].find((b) => b.textContent === 'Pages').click()`)
  await until(`!document.querySelector('.sc-gen__note')`, 'pages')
  await t.shot('canvas-generate-pages', `document.querySelector('.sc-gen')`)
  await t.shot('canvas-tools', `document.querySelector('.sc__tools')`)

  // Three alternatives with Nano Banana, set up with no Gemini key here: its card says no quality to pick, and how to add a key.
  await call('settings.set', { key: 'canvas.image-models', value: ['openai/gpt-image-2', 'google/gemini-nano-banana-3', 'google/gemini-3-pro-image'] })
  await run(`window.superego.call('local', 'action.run', { id: 'canvas.generate', params: { thread: '${id}', prompt: 'A hero image, warm light', n: 3, mode: 'alternatives', model: 'google/gemini-nano-banana-3' } }).catch(() => null)`)
  await until(`Boolean(document.querySelector('.sc-pnode .sc-noquality')) && document.querySelector('.sc-pnode').textContent.includes('Gemini API key')`, 'the Nano Banana prompt')
  const prompt = await run(`document.querySelector('.sc-pnode').dataset.scItem`)
  await reopenAt(prompt, 0.4)
  await until(`Boolean(document.querySelector('.sc-pnode .sc-noquality'))`, 'the prompt drawn again')
  await t.settled()
  const spill = await run(`[...document.querySelectorAll('.sc-pnode > *')].filter((el) => el.scrollWidth > el.clientWidth + 1).map((el) => el.className)`)
  if (spill.length) t.fail(`the Nano Banana prompt's ${spill.join(', ')} spill out of it`)
  await t.shot('canvas-prompt-nano-banana', `document.querySelector('.sc-pnode')`)
  // Its model menu: the models set up, by provider, to search.
  await run(`document.querySelector('.sc-pnode .canvas-model').click()`)
  await until(`document.querySelectorAll('.model-picker__item').length === 3`, 'the image models')
  await t.settled()
  await t.shot('canvas-model-picker')
  t.key('Escape', [])
  await until(`!document.querySelector('.model-picker__popover')`, 'the menu closed')

  // A picture dragged over the board from outside: a drop zone; dropped, a frame where it landed, named by its file.
  await run(`(async () => {
    const el = document.createElement('canvas')
    el.width = 1200; el.height = 800
    const g = el.getContext('2d')
    const grad = g.createLinearGradient(0, 0, 1200, 800)
    grad.addColorStop(0, '#f2a65a'); grad.addColorStop(1, '#5b7cfa')
    g.fillStyle = grad; g.fillRect(0, 0, 1200, 800)
    const blob = await new Promise((done) => el.toBlob(done, 'image/png'))
    window.__drop = new DataTransfer()
    window.__drop.items.add(new File([blob], 'reference.png', { type: 'image/png' }))
    const sc = document.querySelector('.sc')
    const r = sc.getBoundingClientRect()
    window.__at = { clientX: r.left + r.width * 0.6, clientY: r.top + r.height * 0.45 }
    sc.dispatchEvent(new DragEvent('dragenter', { bubbles: true, cancelable: true, dataTransfer: window.__drop, ...window.__at }))
    sc.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: window.__drop, ...window.__at }))
  })()`)
  await until(`Boolean(document.querySelector('.sc__drop'))`, 'the drop zone')
  await t.settled()
  await t.shot('canvas-drop-zone')
  await run(`document.querySelector('.sc').dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: window.__drop, ...window.__at }))`)
  await until(`!document.querySelector('.sc__drop') && [...document.querySelectorAll('.sc-frame img')].some((i) => i.alt === 'reference')`, 'the dropped picture drawn', 20_000)
  await t.settled()
  await t.shot('canvas-dropped')

  // Send: a note to go with the marks, if any; nothing else to decide.
  await run(`[...document.querySelectorAll('.sc__head button')].find((b) => b.textContent.startsWith("Send ")).click()`)
  await until(`Boolean(document.querySelector('.canvas-sendbox textarea'))`, 'the send box')
  await t.settled()
  await t.shot('canvas-send')
  server.close()
})
