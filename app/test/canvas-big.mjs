// What a canvas of many large pictures costs (run by `test/look.sh <dir> canvas-big`): fifty 6000×4000 photos added to
// a thread's canvas, the pane opened on all of them, then zoomed in, panned across, zoomed out and zoomed to one at its
// own size, on a Retina-like window (device pixel ratio 2). Printed, and kept in $SUPEREGO_SHOWCASE_OUT/canvas-big.json:
// how long until the pictures in view are drawn (just added; again in a reloaded window; and with none of their sizes
// kept, as a canvas from before them), how long the page's main thread was blocked, the frame times while zooming and
// panning, the pixels decoded for the pictures in the page, and the window's memory before the pane's opened and after
// each step (its renderer's and GPU process's working set, and the page's JS heap, once garbage is collected).
// Screenshots as canvas-big-*.png. `SUPEREGO_CANVAS_BIG_N` adds fewer (or more).
import { app, nativeImage } from 'electron'
import { readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { openApp, threadRow } from './harness.mjs'

process.env.SUPEREGO_MODEL = 'faux'
app.commandLine.appendSwitch('force-device-scale-factor', '2')
// Garbage collected before each measure, so what's held is what's counted (not what's not been collected yet).
app.commandLine.appendSwitch('js-flags', '--expose-gc')
app.commandLine.appendSwitch('enable-precise-memory-info')

const N = Number(process.env.SUPEREGO_CANVAS_BIG_N ?? 50)
const [W, H] = [6000, 4000]

/** A photo's worth of pixels: smooth colour with grain, as a camera's JPEG weighs; each picture's own patch on top. */
const base = (() => {
  const pixels = Buffer.alloc(W * H * 4)
  let r = 7
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      r = (r * 1103515245 + 12345) & 0x7fffffff
      const grain = (r >> 16) & 31
      const at = (y * W + x) * 4
      pixels[at] = (x * 200 / W + grain) | 0; pixels[at + 1] = (y * 200 / H + grain) | 0; pixels[at + 2] = (((x + y) >> 4) & 127) + grain; pixels[at + 3] = 255
    }
  }
  return pixels
})()
function photo(n) {
  const pixels = Buffer.from(base)
  // A block of its own colour, where it differs from the others: each is its own file (its own bytes).
  const [bx, by] = [(n * 997) % (W - 1500), (n * 613) % (H - 1500)]
  for (let y = by; y < by + 1500; y++) for (let x = bx; x < bx + 1500; x++) {
    const at = (y * W + x) * 4
    pixels[at] = (n * 53) & 255; pixels[at + 1] = (n * 97) & 255; pixels[at + 2] = 255 - ((n * 31) & 255)
  }
  return nativeImage.createFromBitmap(pixels, { width: W, height: H }).toJPEG(85)
}

const mb = (bytes) => Math.round(bytes / 1024 / 1024 * 10) / 10

/** The window's processes' memory, in MB: its page's (the renderer) and the GPU's, which holds what's drawn. */
function memory() {
  const metrics = app.getAppMetrics()
  const of = (type) => metrics.filter((m) => m.type === type).reduce((sum, m) => sum + m.memory.workingSetSize, 0) / 1024
  return { renderer: Math.round(of('Tab')), gpu: Math.round(of('GPU')) }
}

/** In the page: the frames' pictures, how many are drawn, and the pixels decoded for them. */
const PICTURES = `(() => {
  const drawn = [...document.querySelectorAll('.sc-frame img')].filter((img) => img.complete && img.naturalWidth)
  return { frames: document.querySelectorAll('.sc-frame').length, drawn: drawn.length, pixels: drawn.reduce((sum, img) => sum + img.naturalWidth * img.naturalHeight, 0) }
})()`
/** In the page: whether every frame in the board's box has its picture drawn (none there: so it is). */
const IN_VIEW_DRAWN = `(() => {
  const box = document.querySelector('.sc')?.getBoundingClientRect()
  if (!box) return false
  const shown = [...document.querySelectorAll('.sc-frame')].filter((f) => { const r = f.getBoundingClientRect(); return r.right > box.left && r.left < box.right && r.bottom > box.top && r.top < box.bottom })
  return shown.every((f) => { const img = f.querySelector('img'); return img && img.complete && img.naturalWidth > 0 })
})()`

/** In the page: `steps` wheel events on the board, one a frame, and how long each frame took (ms). */
const drive = (steps, wheel) => `(async () => {
  const sc = document.querySelector('.sc')
  const r = sc.getBoundingClientRect()
  const [cx, cy] = [r.left + r.width / 2, r.top + r.height / 2]
  const frames = []
  let last = await new Promise((done) => requestAnimationFrame(done))
  for (let i = 0; i < ${steps}; i++) {
    sc.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, clientX: cx, clientY: cy, ...${JSON.stringify(wheel)} }))
    const now = await new Promise((done) => requestAnimationFrame(done))
    frames.push(now - last)
    last = now
  }
  return frames
})()`

const stats = (frames) => {
  const sorted = [...frames].sort((a, b) => a - b)
  const at = (p) => Math.round(sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))])
  return { frames: frames.length, p50: at(0.5), p95: at(0.95), max: Math.round(sorted.at(-1)), over50ms: frames.filter((f) => f > 50).length }
}

await openApp({ name: 'canvas-big', timeout: 900_000, size: [1400, 860] }, async (t) => {
  const { run, until } = t
  const measured = async () => {
    await run('window.gc?.()')
    await new Promise((resolve) => setTimeout(resolve, 500))
    return { ...memory(), heap: Math.round(await run('performance.memory.usedJSHeapSize') / 1024 / 1024) }
  }
  const step = (what) => { t.step(what); console.log(`canvas-big: ${what}`) }
  const { id } = await t.call('thread.start', { title: 'Big pictures' })

  step(`${N} photos of ${W}×${H} added`)
  let round
  let added = 0
  let bytes = 0
  let batch = []
  const flush = async () => {
    const done = await t.call('action.run', { id: 'canvas.addImages', params: { thread: id, images: batch, ...(round ? { round } : {}) } })
    batch = []
    // Rows of ten (a round each), so they fit the view together.
    round = ++added % 5 ? done.round : undefined
  }
  for (let n = 1; n <= N; n++) {
    const jpeg = photo(n)
    bytes += jpeg.length
    batch.push({ data: jpeg.toString('base64'), mimeType: 'image/jpeg', name: `photo-${n}.jpg`, width: W, height: H })
    if (batch.length === 2) await flush()
  }
  if (batch.length) await flush()

  const blocking = `window.__blocked = 0; new PerformanceObserver((list) => { for (const e of list.getEntries()) window.__blocked += e.duration }).observe({ type: 'longtask', buffered: false })`
  /** The pane opened (afresh) on all of them: how long until the pictures in view are drawn. */
  const open = async () => {
    await run(`(() => { for (const k of Object.keys(localStorage)) if (k.endsWith('canvas.view.v4.${id}')) localStorage.removeItem(k) })()`)
    await t.call('pane.open', { thread: id, kind: 'canvas' })
    await until(`document.querySelectorAll('.sc-frame').length === ${N}`, 'the frames')
    await run(blocking)
    const started = Date.now()
    await until(IN_VIEW_DRAWN, 'the pictures in view drawn', 600_000)
    await run(`new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))`)
    return { drawnMs: Date.now() - started, blockedMs: Math.round(await run('window.__blocked')) }
  }
  const reload = async () => {
    const pane = (await t.call('thread.list', {})).find((th) => th.id === id).panes?.find((p) => p.kind === 'canvas')
    if (pane) await t.call('pane.close', { thread: id, pane: pane.id })
    // In a new renderer: not the one the photos were sent through, still holding what that took.
    const page = t.contents()
    const gone = new Promise((resolve) => page.once('render-process-gone', resolve))
    page.forcefullyCrashRenderer()
    await gone
    const loaded = new Promise((resolve) => page.once('did-finish-load', resolve))
    page.reload()
    await loaded
    await until(`window.superego?.machines().then((list) => list.find((m) => m.id === 'local')?.state === 'connected')`, 'connected again', 60_000)
    await until(`Boolean(${threadRow('Big pictures')})`, 'the thread listed')
    await run(`${threadRow('Big pictures')}.click()`)
    await new Promise((resolve) => setTimeout(resolve, 1500))
    return measured()
  }

  step('the pane opened on them, just added')
  await reload()
  const first = await open()
  step('opened again, the window reloaded')
  const idle = await reload()
  const again = await open()
  step('opened again, none of their sizes kept (as a canvas from before them)')
  const kept = readdirSync(process.env.SUPEREGO_HOME, { recursive: true }).find((path) => String(path).endsWith('extensions/canvas/sizes'))
  if (kept) rmSync(join(process.env.SUPEREGO_HOME, kept), { recursive: true })
  await reload()
  const cold = kept ? await open() : again
  await t.settled()
  await new Promise((resolve) => setTimeout(resolve, 1500))
  const opened = { ...await measured(), pictures: await run(PICTURES) }
  await t.shot('canvas-big-fit')

  /** A phase of wheel events, then the board at rest: its frame times, and what's decoded and held after. */
  const phase = async (what, steps, wheel) => {
    step(what)
    await run(blocking)
    const frames = await run(drive(steps, wheel))
    await new Promise((resolve) => setTimeout(resolve, 600))
    await until(IN_VIEW_DRAWN, `the pictures in view drawn after ${what}`, 600_000)
    await new Promise((resolve) => setTimeout(resolve, 1500))
    return { ...stats(frames), blockedMs: Math.round(await run('window.__blocked')), ...await measured(), pictures: await run(PICTURES) }
  }
  const zoomIn = await phase('zoomed in', 60, { deltaY: -4, ctrlKey: true })
  await t.shot('canvas-big-zoomed')
  const pan = await phase('panned across', 120, { deltaX: 40, deltaY: 0 })
  const zoomOut = await phase('zoomed out', 60, { deltaY: 4, ctrlKey: true })

  step('one zoomed to its own size')
  // The frame nearest the board's middle, brought there, then zoomed about it to 400% (a 6000-wide photo in a
  // 1536-wide frame at device pixel ratio 2: about one picture pixel to one screen pixel).
  await run(`(() => {
    const sc = document.querySelector('.sc').getBoundingClientRect()
    const [cx, cy] = [sc.left + sc.width / 2, sc.top + sc.height / 2]
    const f = [...document.querySelectorAll('.sc-frame')].map((el) => ({ el, r: el.getBoundingClientRect() }))
      .sort((a, b) => Math.hypot(a.r.left + a.r.width / 2 - cx, a.r.top + a.r.height / 2 - cy) - Math.hypot(b.r.left + b.r.width / 2 - cx, b.r.top + b.r.height / 2 - cy))[0]
    document.querySelector('.sc').dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaX: f.r.left + f.r.width / 2 - cx, deltaY: f.r.top + f.r.height / 2 - cy }))
  })()`)
  const close = await phase('zoomed to 400%', 80, { deltaY: -8, ctrlKey: true })
  const z = await run(`document.querySelector('.sc__pct').textContent`)
  const middle = await run(`(() => {
    const sc = document.querySelector('.sc').getBoundingClientRect()
    const el = document.elementsFromPoint(sc.left + sc.width / 2, sc.top + sc.height / 2).find((e) => e.matches?.('.sc-frame'))
    const img = el?.querySelector('img')
    return img ? { natural: [img.naturalWidth, img.naturalHeight], shown: [Math.round(img.getBoundingClientRect().width * devicePixelRatio), Math.round(img.getBoundingClientRect().height * devicePixelRatio)] } : undefined
  })()`)
  await t.shot('canvas-big-close')

  const at = (p) => ({ renderer: p.renderer, gpu: p.gpu, heap: p.heap, drawn: `${p.pictures.drawn} of ${p.pictures.frames}`, decoded: `${Math.round(p.pictures.pixels / 1e6)} Mpx (${mb(p.pictures.pixels * 4)} MB as RGBA)` })
  const frames = (p) => ({ p50: p.p50, p95: p.p95, max: p.max, over50ms: `${p.over50ms} of ${p.frames}`, blockedMs: p.blockedMs })
  const result = {
    photos: `${N} of ${W}×${H}, ${mb(bytes)} MB as JPEG`,
    devicePixelRatio: await run('devicePixelRatio'),
    inViewDrawnMs: { justAdded: first.drawnMs, reloaded: again.drawnMs, noSizesKept: cold.drawnMs },
    mainThreadBlockedMs: { justAdded: first.blockedMs, reloaded: again.blockedMs, noSizesKept: cold.blockedMs },
    frameMs: { zoomIn: frames(zoomIn), pan: frames(pan), zoomOut: frames(zoomOut), toOwnSize: frames(close) },
    afterMB: { idle, opened: at(opened), zoomedIn: at(zoomIn), panned: at(pan), zoomedOut: at(zoomOut), ownSize: { ...at(close), zoom: z, middle } },
  }
  console.log(JSON.stringify(result, null, 2))
  if (process.env.SUPEREGO_SHOWCASE_OUT) writeFileSync(join(process.env.SUPEREGO_SHOWCASE_OUT, 'canvas-big.json'), JSON.stringify(result, null, 2))
})
