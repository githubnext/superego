// Studio in the window (run by `test/look.sh <dir> studio`): an agent puts a brief and a round of five pages on its
// canvas; the pane it opens beside the thread draws the cards and the frames' pictures,
// fitted into view. Closed and opened again on a view that shows none of it (one an earlier fit into a box with no
// height kept), it's fitted again. Into $SUPEREGO_SHOWCASE_OUT as studio-canvas.png.
import { createServer } from 'node:http'
import { openApp } from './harness.mjs'
import { ASK, PORT, VARIANTS } from './showcase/studio-setup.mjs'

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

await openApp({ name: 'studio', timeout: 180_000 }, async (t) => {
  const { run, until } = t
  const step = (what) => console.log(`studio: ${what}`)
  await t.resize(1500, 900)
  const call = (method, params) => run(`window.superego.call('local', ${JSON.stringify(method)}, ${JSON.stringify(params)})`)
  const inView = async (what) => {
    const seen = await run(SEEN)
    if (seen.box[1] < 400) t.fail(`${what}: the board ${seen.box.join('×')}, not the pane's height`)
    const out = seen.items.filter((i) => !i.inView)
    if (seen.items.length !== 8 || out.length) t.fail(`${what}: not in view at ${seen.world}: ${out.map((i) => i.key).join(', ') || `${seen.items.length} items`}`)
  }

  step('the agent puts a round of five pages on the canvas')
  const { id } = await call('thread.start', { cwd: process.env.SUPEREGO_SHOWCASE_PROJECT, title: 'Hero directions' })
  await until(`[...document.querySelectorAll('.superego-list-item')].some((li) => li.textContent.includes('Hero directions'))`, 'the thread listed')
  await run(`[...document.querySelectorAll('.superego-list-item')].find((li) => li.textContent.includes('Hero directions'))?.click()`)
  await call('thread.send', { thread: id, text: ASK })
  await until(`document.querySelectorAll('.sc-frame img').length === 5`, 'the five frames drawn', 60_000)
  await until(`window.superego.call('local', 'thread.list', {}).then((list) => list.find((t) => t.id === '${id}')?.status?.state === 'done')`, 'the turn done', 30_000)
  await t.settled()
  await inView('opened by studio_add')
  await t.shot('studio-canvas')

  step('opened again on a view that shows none of it')
  const pane = (await call('thread.list', {})).find((th) => th.id === id).panes.find((p) => p.kind === 'studio')
  await call('pane.close', { thread: id, pane: pane.id })
  await until(`!document.querySelector('.sc')`, 'the pane closed')
  await run(`(() => {
    const key = Object.keys(localStorage).find((k) => k.endsWith('studio.view.v3.${id}'))
    localStorage.setItem(key, JSON.stringify({ z: 0.04, x: 216, y: -44 }))
  })()`)
  await call('pane.open', { thread: id, kind: 'studio' })
  await until(`document.querySelectorAll('.sc-frame img').length === 5`, 'the frames drawn again')
  await t.settled()
  await inView('opened on a view showing none of it')
  server.close()
})
