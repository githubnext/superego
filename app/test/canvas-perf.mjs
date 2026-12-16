// Realistic heavy canvas performance & flicker benchmark (run by `test/look.sh <dir> canvas-perf`).
//
// Builds a mixed canvas modeled on heavy real sessions (brief + captured web pages + agent notes with markdown tables +
// 44 large 1–3 MB images across 18 rounds + 18 PromptNode cards + 20+ routed edges + 8 marks = 50 frames total), then
// drives and measures:
//   1a. Wheel pan (across board and back)
//   1b. Pointer drag pan (hand tool drag across board and back)
//   2.  Zoom in & out (fit -> ~100% -> ~300% -> fit)
//   3.  Rapid pan + zoom back and forth (triggers Pictures resolution swaps & nearView eviction)
//   4a. Dragging a frame with snap & edge re-routing
//   4b. Resizing a frame with snap & edge re-routing
//
// Collects per-phase frame times (p50, p95, p99, max, >16.7ms, >33ms, >50ms), longtask total ms, CDP Performance
// metrics (LayoutCount, RecalcStyleCount, LayoutDuration, RecalcStyleDuration, ScriptDuration, TaskDuration, Nodes),
// flicker signals (in-view frames missing <img>, incomplete/0-width <img>, src swaps, evictions, and pixel-verified
// blank frame captures), and memory (renderer, GPU, JS heap). Writes JSON to $SUPEREGO_SHOWCASE_OUT/canvas-perf.json.
import { app, nativeImage } from 'electron'
import { createServer } from 'node:http'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { openApp, threadRow } from './harness.mjs'

process.env.SUPEREGO_MODEL = `replay:${process.env.SUPEREGO_HOME}/turns.jsonl`
app.commandLine.appendSwitch('force-device-scale-factor', '2')
app.commandLine.appendSwitch('js-flags', '--expose-gc')
app.commandLine.appendSwitch('enable-precise-memory-info')

const PORT = 4329
const ASK = 'Set up the design exploration canvas with pages and notes.'

// Seed replay turns for the brief + 2 rounds of captured web pages + agent notes (before openApp starts the daemon).
let callSeq = 0
const toolCall = (name, args) => ({ type: 'toolCall', id: `perf-call-${++callSeq}`, name, arguments: args })
const turn = (content) => ({ content, stopReason: content.some((b) => b.type === 'toolCall') ? 'toolUse' : 'stop' })
const page = (n, label, width, height) => ({ url: `http://127.0.0.1:${PORT}/${n}.html`, label, width, height })

const TURNS = [
  turn([toolCall('canvas_add', {
    title: 'Heavy design canvas',
    brief: {
      ask: 'Explore visual directions for the brand refresh: landing pages, hero illustrations, icon sets, and packaging mockups.',
      read: '**My read:** Starting with four responsive page captures, then branching into generated visual directions across lighting, palette, and composition.',
    },
    round: {
      kind: 'Web pages',
      card: [
        '**Initial audit**',
        '',
        '| Direction | Contrast | Density | Notes |',
        '| --- | --- | --- | --- |',
        '| Editorial | High | Airy | Serif display, warm paper |',
        '| Studio | Medium | Tight | Monospace metadata, crisp grid |',
        '| Poster | High | Bold | Full-bleed art, minimal chrome |',
        '',
        '**Questions**',
        '- Should we keep the warm paper tone across dark mode?',
        '- Which hero crop works best at 390px mobile?',
      ].join('\n'),
    },
    frames: [
      page(1, 'Editorial landing', 1280, 800),
      page(2, 'Studio dashboard', 1440, 900),
      page(3, 'Mobile hero', 390, 844),
      page(4, 'Widescreen poster', 1920, 1080),
    ],
  })]),
  turn([toolCall('canvas_add', {
    pick: [{ frame: 'r1a', as: 'chosen' }, { frame: 'r1b', as: 'chosen' }],
    round: {
      kind: 'Refined pages',
      from: ['r1a', 'r1b'],
      card: '**Done:** Merged the Editorial typography with Studio density. Ready for image exploration rounds.',
    },
    frames: [
      page(5, 'Merged desktop', 1440, 900),
      page(6, 'Merged editorial', 1280, 800),
    ],
  })]),
  turn([{ type: 'text', text: 'Added the brief, six captured pages, and two notes.' }]),
]
writeFileSync(
  join(process.env.SUPEREGO_HOME, 'turns.jsonl'),
  TURNS.map((t) => JSON.stringify({ at: 0, provider: 'x', model: 'x', message: { role: 'assistant', ...t } })).join('\n') + '\n',
)

// Local HTTP server for the 6 captured web pages.
const server = createServer((req, res) => {
  const n = Number(/\/(\d+)\.html/.exec(req.url ?? '')?.[1] ?? 1)
  const hue = (n * 53) % 360
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
  res.end(`<!doctype html><html><body style="margin:0;min-height:100vh;font-family:system-ui,sans-serif;background:linear-gradient(135deg,hsl(${hue} 45% 92%),hsl(${(hue + 40) % 360} 40% 78%));padding:48px;box-sizing:border-box;color:#1a1c20">
    <h1 style="font-size:48px;margin:0 0 16px">Direction ${n}</h1>
    <p style="font-size:20px;max-width:600px;line-height:1.5">High-contrast editorial layout prototype with modular cards, structured spacing, and clear hierarchy.</p>
    <div style="display:grid;grid-template-columns:repeat(3,1fr);gap:20px;margin-top:32px">
      ${[1, 2, 3, 4, 5, 6].map((i) => `<div style="background:rgba(255,255,255,.75);border-radius:12px;padding:24px;box-shadow:0 4px 16px rgba(0,0,0,.08)"><h3>Card ${i}</h3><p>Sample metrics and copy for direction ${n}.</p></div>`).join('')}
    </div>
  </body></html>`)
})
await new Promise((resolve) => server.listen(PORT, '127.0.0.1', resolve))

// Generate realistic 1–3 MB PNG/JPEG images (1024×1024 to 2048×2048) with rich texture so they compress to realistic sizes.
const IMAGE_SPECS = [
  { w: 1536, h: 1024, fmt: 'png' },
  { w: 1024, h: 1024, fmt: 'png' },
  { w: 1024, h: 1536, fmt: 'png' },
  { w: 2048, h: 2048, fmt: 'jpeg' },
  { w: 1536, h: 1024, fmt: 'jpeg' },
]

// Pre-build one reusable noise base per dimension to keep fixture generation fast (<5s total).
const baseCache = new Map()
function baseFor(w, h) {
  const key = `${w}x${h}`
  let buf = baseCache.get(key)
  if (buf) return buf
  buf = Buffer.alloc(w * h * 4)
  let r = 1337
  for (let y = 0; y < h; y++) {
    const gy = (y * 180 / h) | 0
    for (let x = 0; x < w; x++) {
      r = (r * 1103515245 + 12345) & 0x7fffffff
      const grain = (r >> 16) & 63
      const at = (y * w + x) * 4
      buf[at] = Math.min(255, ((x * 180 / w) | 0) + grain)
      buf[at + 1] = Math.min(255, gy + grain)
      buf[at + 2] = Math.min(255, (((x ^ y) >> 2) & 127) + grain)
      buf[at + 3] = 255
    }
  }
  baseCache.set(key, buf)
  return buf
}

function makeImage(index) {
  const spec = IMAGE_SPECS[index % IMAGE_SPECS.length]
  const { w, h, fmt } = spec
  const pixels = Buffer.from(baseFor(w, h))
  // Paint a distinct colored geometric band so every image has unique bytes and high visual contrast (easy to distinguish from blank).
  const cr = (index * 67 + 40) & 255
  const cg = (index * 113 + 60) & 255
  const cb = (index * 179 + 80) & 255
  const bx = (index * 197) % Math.max(1, w - 400)
  const by = (index * 131) % Math.max(1, h - 400)
  for (let y = by; y < Math.min(h, by + 400); y++) {
    for (let x = bx; x < Math.min(w, bx + 400); x++) {
      const at = (y * w + x) * 4
      pixels[at] = cr
      pixels[at + 1] = cg
      pixels[at + 2] = cb
    }
  }
  const img = nativeImage.createFromBitmap(pixels, { width: w, height: h })
  const buf = fmt === 'png' ? img.toPNG() : img.toJPEG(90)
  return { buf, w, h, mimeType: fmt === 'png' ? 'image/png' : 'image/jpeg', ext: fmt === 'png' ? 'png' : 'jpg' }
}

const mb = (bytes) => Math.round(bytes / 1024 / 1024 * 10) / 10
const r1 = (n) => Math.round(n * 10) / 10

function memory() {
  const metrics = app.getAppMetrics()
  const of = (type) => metrics.filter((m) => m.type === type).reduce((sum, m) => sum + m.memory.workingSetSize, 0) / 1024
  return { rendererMB: Math.round(of('Tab')), gpuMB: Math.round(of('GPU')) }
}

function frameStats(frames) {
  const sorted = [...frames].sort((a, b) => a - b)
  const at = (p) => r1(sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))] ?? 0)
  return {
    count: frames.length,
    p50: at(0.5),
    p95: at(0.95),
    p99: at(0.99),
    max: r1(sorted.at(-1) ?? 0),
    over16ms: frames.filter((f) => f > 16.7).length,
    over33ms: frames.filter((f) => f > 33.3).length,
    over50ms: frames.filter((f) => f > 50).length,
  }
}

const IN_VIEW_DRAWN = `(() => {
  const box = document.querySelector('.sc')?.getBoundingClientRect()
  if (!box) return false
  const shown = [...document.querySelectorAll('.sc-frame')].filter((f) => {
    const r = f.getBoundingClientRect()
    return r.right > box.left && r.left < box.right && r.bottom > box.top && r.top < box.bottom
  })
  return shown.length > 0 && shown.every((f) => {
    const img = f.querySelector('img')
    return img && img.complete && img.naturalWidth > 0
  })
})()`

const PICTURES_INFO = `(() => {
  const frames = document.querySelectorAll('.sc-frame').length
  const imgs = [...document.querySelectorAll('.sc-frame img')]
  const drawn = imgs.filter((img) => img.complete && img.naturalWidth > 0)
  return {
    frames,
    imgs: imgs.length,
    drawn: drawn.length,
    decodedMpx: Math.round(drawn.reduce((s, i) => s + i.naturalWidth * i.naturalHeight, 0) / 1e5) / 10,
    edges: document.querySelectorAll('.sc__edges path').length,
    prompts: document.querySelectorAll('.sc-pnode').length,
    notes: document.querySelectorAll('.sc-note').length,
    marks: document.querySelectorAll('.sc-pin, .sc__ink ellipse, .sc__ink path').length,
  }
})()`

// Helper injected into page: tracks longtasks, per-frame flicker signals, and DOM style mutations during a phase.
const INSTALL_PROBE = `(() => {
  window.__perf = {
    blockedMs: 0,
    longTasks: 0,
    prevSrc: new Map(),
    inViewMissingImg: 0,
    inViewEmptyImg: 0,
    inViewTotalSamples: 0,
    srcSwaps: 0,
    evictions: 0,
    overStyleMutations: 0,
    gridAttrMutations: 0,
    worldStyleMutations: 0,
    sample() {
      const box = document.querySelector('.sc')?.getBoundingClientRect()
      if (!box) return
      for (const el of document.querySelectorAll('.sc-frame')) {
        const key = el.dataset.scItem || ''
        const img = el.querySelector('img')
        const src = img?.getAttribute('src') || undefined
        const prev = this.prevSrc.get(key)
        if (prev !== undefined && src === undefined) this.evictions++
        const r = el.getBoundingClientRect()
        const inView = r.right > box.left && r.left < box.right && r.bottom > box.top && r.top < box.bottom
        if (inView) {
          this.inViewTotalSamples++
          if (!img) this.inViewMissingImg++
          else if (!img.complete || img.naturalWidth === 0) this.inViewEmptyImg++
          if (this.prevSrc.has(key) && prev !== src) this.srcSwaps++
        }
        this.prevSrc.set(key, src)
      }
    },
    reset() {
      this.blockedMs = 0
      this.longTasks = 0
      this.inViewMissingImg = 0
      this.inViewEmptyImg = 0
      this.inViewTotalSamples = 0
      this.srcSwaps = 0
      this.evictions = 0
      this.overStyleMutations = 0
      this.gridAttrMutations = 0
      this.worldStyleMutations = 0
      this.prevSrc.clear()
      for (const el of document.querySelectorAll('.sc-frame')) {
        this.prevSrc.set(el.dataset.scItem || '', el.querySelector('img')?.getAttribute('src') || undefined)
      }
    },
    report() {
      return {
        blockedMs: Math.round(this.blockedMs),
        longTasks: this.longTasks,
        inViewMissingImg: this.inViewMissingImg,
        inViewEmptyImg: this.inViewEmptyImg,
        inViewTotalSamples: this.inViewTotalSamples,
        srcSwaps: this.srcSwaps,
        evictions: this.evictions,
        overStyleMutations: this.overStyleMutations,
        gridAttrMutations: this.gridAttrMutations,
        worldStyleMutations: this.worldStyleMutations,
      }
    },
  }
  if (!window.__perfObservers) {
    window.__perfObservers = true
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) {
        window.__perf.blockedMs += e.duration
        window.__perf.longTasks++
      }
    }).observe({ type: 'longtask', buffered: false })
  }
  const over = document.querySelector('.sc__over')
  const grid = document.querySelector('.sc__grid')
  const world = document.querySelector('.sc__world')
  window.__perfMOs?.forEach((mo) => mo.disconnect())
  window.__perfMOs = []
  if (over) {
    const mo = new MutationObserver((muts) => { window.__perf.overStyleMutations += muts.length })
    mo.observe(over, { subtree: true, attributes: true, attributeFilter: ['style'] })
    window.__perfMOs.push(mo)
  }
  if (grid) {
    const mo = new MutationObserver((muts) => { window.__perf.gridAttrMutations += muts.length })
    mo.observe(grid, { subtree: true, attributes: true })
    window.__perfMOs.push(mo)
  }
  if (world) {
    const mo = new MutationObserver((muts) => { window.__perf.worldStyleMutations += muts.length })
    mo.observe(world, { attributes: true, attributeFilter: ['style'] })
    window.__perfMOs.push(mo)
  }
  window.__perf.reset()
})()`

/** Inspect a captured Electron NativeImage bitmap for blank/uniform-color in-view `.sc-frame` regions. */
function detectBlankFramesInBitmap(image, frameRects, safeBox, dpr) {
  const { width, height } = image.getSize()
  const bitmap = image.toBitmap() // BGRA
  let checked = 0
  let blank = 0
  const blankIds = []
  for (const fr of frameRects) {
    // Clamp to unobstructed board interior (clear of top bar, left toolbar, and bottom prompt bar).
    const lx0 = Math.max(fr.x + 12, safeBox.left)
    const ly0 = Math.max(fr.y + 12, safeBox.top)
    const lx1 = Math.min(fr.x + fr.w - 12, safeBox.right)
    const ly1 = Math.min(fr.y + fr.h - 12, safeBox.bottom)
    const x0 = Math.max(0, Math.floor(lx0 * dpr))
    const y0 = Math.max(0, Math.floor(ly0 * dpr))
    const x1 = Math.min(width - 1, Math.floor(lx1 * dpr))
    const y1 = Math.min(height - 1, Math.floor(ly1 * dpr))
    if (x1 - x0 < 24 || y1 - y0 < 24) continue
    checked++
    // Sample a 6×6 grid inside the unobstructed frame interior and check RGB spread.
    let minR = 255, maxR = 0, minG = 255, maxG = 0, minB = 255, maxB = 0
    for (let gy = 0; gy < 6; gy++) {
      const py = y0 + Math.floor(((y1 - y0) * gy) / 5)
      for (let gx = 0; gx < 6; gx++) {
        const px = x0 + Math.floor(((x1 - x0) * gx) / 5)
        const off = (py * width + px) * 4
        const b = bitmap[off], g = bitmap[off + 1], r = bitmap[off + 2]
        if (r < minR) minR = r; if (r > maxR) maxR = r
        if (g < minG) minG = g; if (g > maxG) maxG = g
        if (b < minB) minB = b; if (b > maxB) maxB = b
      }
    }
    const spread = (maxR - minR) + (maxG - minG) + (maxB - minB)
    if (spread < 12) {
      blank++
      blankIds.push(fr.key)
    }
  }
  return { checked, blank, blankIds }
}

await openApp({ name: 'canvas-perf', timeout: 600_000, size: [1440, 900] }, async (t) => {
  const { run, until } = t
  const step = (what) => { t.step(what); console.log(`canvas-perf: ${what}`) }
  const outDir = process.env.SUPEREGO_SHOWCASE_OUT

  // 1. Create thread and run replay turns for brief + 6 captured web pages + 2 agent notes.
  step('creating thread and capturing web pages + notes')
  await t.call('action.run', { id: 'project.create', params: { path: process.env.SUPEREGO_SHOWCASE_PROJECT } })
  const { id } = await t.call('thread.start', { cwd: process.env.SUPEREGO_SHOWCASE_PROJECT, title: 'Heavy canvas perf' })
  await until(`Boolean(${threadRow('Heavy canvas perf')})`, 'the thread listed')
  await run(`${threadRow('Heavy canvas perf')}.click()`)
  await t.call('thread.send', { thread: id, text: ASK })
  await until(`document.querySelectorAll('.sc-frame img').length === 6`, 'the 6 captured pages drawn', 60_000)
  await until(`window.superego.call('local', 'thread.list', {}).then((list) => list.find((th) => th.id === '${id}')?.status?.state === 'done')`, 'replay turns done', 30_000)

  // 2. Add 44 large 1–3 MB images across 18 rounds arranged in a compact 3×6 studio grid below the page rounds.
  step('adding 44 large images across 18 rounds')
  const imageFrameIds = ['r1a', 'r1b', 'r1c', 'r1d', 'r2a', 'r2b']
  let totalImageBytes = 0
  let imgIdx = 0
  const imageRounds = 18
  for (let r = 0; r < imageRounds; r++) {
    const count = r < 8 ? 3 : 2 // 8*3 + 10*2 = 44 images -> 6 + 44 = 50 frames total
    const batch = []
    for (let k = 0; k < count; k++) {
      const pic = makeImage(imgIdx++)
      totalImageBytes += pic.buf.length
      batch.push({
        data: pic.buf.toString('base64'),
        mimeType: pic.mimeType,
        name: `gen-r${r + 3}-${k + 1}.${pic.ext}`,
        width: pic.w,
        height: pic.h,
      })
    }
    const col = r % 3
    const row = Math.floor(r / 3)
    const at = { x: col * 5200, y: 2600 + row * 2100 }
    const done = await t.call('action.run', { id: 'canvas.addImages', params: { thread: id, images: batch, at } })
    imageFrameIds.push(...done.frames)
  }

  // 3. Add 18 PromptNode cards connecting earlier frames across rounds (creating 18 PromptViews + 18 routed edge groups).
  step('adding 18 prompt cards with parent->child edges')
  for (let p = 0; p < 18; p++) {
    const fromA = imageFrameIds[(p * 2) % imageFrameIds.length]
    const fromB = imageFrameIds[(p * 2 + 1) % imageFrameIds.length]
    const fromC = p % 3 === 0 ? [imageFrameIds[(p * 2 + 2) % imageFrameIds.length]] : []
    await run(`window.superego.call('local', 'action.run', { id: 'canvas.generate', params: ${JSON.stringify({
      thread: id,
      prompt: `Direction ${p + 1}: refine lighting, material texture, and editorial framing from ${fromA} and ${fromB}.`,
      from: [fromA, fromB, ...fromC],
      n: 3,
      width: 1536,
      height: 1024,
      quality: 'medium',
    })} }).catch(() => {})`)
  }

  // 4. Add 8 marks (4 pins, 2 ellipses, 2 pen strokes).
  step('adding marks (pins, ellipses, pen strokes)')
  for (let m = 0; m < 4; m++) {
    await t.call('action.run', {
      id: 'canvas.mark',
      params: { thread: id, on: imageFrameIds[m * 5], shape: { kind: 'note', x: 0.3 + m * 0.1, y: 0.4 }, text: `Check framing on ${imageFrameIds[m * 5]}` },
    })
  }
  for (let m = 0; m < 2; m++) {
    await t.call('action.run', {
      id: 'canvas.mark',
      params: { thread: id, on: imageFrameIds[m * 7 + 1], shape: { kind: 'ellipse', x: 0.2, y: 0.2, w: 0.4, h: 0.3 }, text: 'Tighten contrast here' },
    })
  }
  for (let m = 0; m < 2; m++) {
    await t.call('action.run', {
      id: 'canvas.mark',
      params: {
        thread: id,
        on: imageFrameIds[m * 7 + 2],
        shape: { kind: 'pen', points: [[0.1, 0.2], [0.25, 0.35], [0.45, 0.3], [0.6, 0.5], [0.75, 0.45]] },
        text: 'Follow this curve',
      },
    })
  }

  // Reload renderer so we start from a clean renderer memory baseline (not holding base64 upload buffers).
  step('reloading renderer for clean measurement baseline')
  const pane = (await t.call('thread.list', {})).find((th) => th.id === id).panes?.find((p) => p.kind === 'canvas')
  if (pane) await t.call('pane.close', { thread: id, pane: pane.id })
  {
    const page = t.contents()
    const gone = new Promise((resolve) => page.once('render-process-gone', resolve))
    page.forcefullyCrashRenderer()
    await gone
    const loaded = new Promise((resolve) => page.once('did-finish-load', resolve))
    page.reload()
    await loaded
    await until(`window.superego?.machines().then((list) => list.find((m) => m.id === 'local')?.state === 'connected')`, 'connected again', 60_000)
    await until(`Boolean(${threadRow('Heavy canvas perf')})`, 'the thread listed')
    await run(`${threadRow('Heavy canvas perf')}.click()`)
    await new Promise((r) => setTimeout(r, 1000))
  }

  const measureMem = async () => {
    await run('window.gc?.()')
    await new Promise((r) => setTimeout(r, 300))
    return {
      ...memory(),
      heapMB: Math.round((await run('performance.memory.usedJSHeapSize')) / 1024 / 1024),
    }
  }
  const idleMem = await measureMem()

  // Open the Canvas pane, maximize it for a realistic full-width desktop canvas viewport, and wait for all in-view frames.
  step('opening canvas pane on 50-frame mixed board')
  await run(`(() => { for (const k of Object.keys(localStorage)) if (k.endsWith('canvas.view.v4.${id}')) localStorage.removeItem(k) })()`)
  const openStart = Date.now()
  await t.call('pane.open', { thread: id, kind: 'canvas' })
  await until(`document.querySelectorAll('.sc-frame').length === 50`, 'all 50 frames mounted', 30_000)
  await until(IN_VIEW_DRAWN, 'all in-view frames drawn', 120_000)
  const openDrawnMs = Date.now() - openStart
  await run(`document.querySelector('.panes__maximize[aria-label^="Maximize Canvas"]')?.click()`)
  await t.settled()
  await run(`document.querySelector('.sc__pct').click()`) // Fit to maximized canvas
  await until(IN_VIEW_DRAWN, 'frames drawn after maximize fit', 30_000)
  await t.settled()
  await new Promise((r) => setTimeout(r, 800))
  const boardSummary = await run(PICTURES_INFO)
  const openedMem = await measureMem()
  await t.shot('canvas-perf-overview')

  // Attach CDP Performance domain.
  const dbg = t.contents().debugger
  dbg.attach('1.3')
  await dbg.sendCommand('Performance.enable')
  const getCdp = async () => {
    const { metrics } = await dbg.sendCommand('Performance.getMetrics')
    const map = {}
    for (const m of metrics) map[m.name] = m.value
    return map
  }
  const diffCdp = (a, b) => ({
    LayoutCount: Math.round((b.LayoutCount ?? 0) - (a.LayoutCount ?? 0)),
    RecalcStyleCount: Math.round((b.RecalcStyleCount ?? 0) - (a.RecalcStyleCount ?? 0)),
    LayoutDurationMs: r1(((b.LayoutDuration ?? 0) - (a.LayoutDuration ?? 0)) * 1000),
    RecalcStyleDurationMs: r1(((b.RecalcStyleDuration ?? 0) - (a.RecalcStyleDuration ?? 0)) * 1000),
    ScriptDurationMs: r1(((b.ScriptDuration ?? 0) - (a.ScriptDuration ?? 0)) * 1000),
    TaskDurationMs: r1(((b.TaskDuration ?? 0) - (a.TaskDuration ?? 0)) * 1000),
    Nodes: Math.round(b.Nodes ?? 0),
  })

  await run(INSTALL_PROBE)

  /** Run a benchmark phase with CDP metrics, frame timings, sync dispatch timings, longtasks, and flicker probes. */
  async function runPhase(name, fn) {
    step(name)
    await run('window.__perf.reset()')
    const cdpBefore = await getCdp()
    const { frames, dispatch } = await fn()
    const cdpAfter = await getCdp()
    const probe = await run('window.__perf.report()')
    const mem = await measureMem()
    const pics = await run(PICTURES_INFO)
    return {
      frameMs: frameStats(frames),
      dispatchMs: dispatch?.length ? frameStats(dispatch) : undefined,
      cdp: diffCdp(cdpBefore, cdpAfter),
      probe,
      memory: mem,
      pictures: { drawn: pics.drawn, imgs: pics.imgs, frames: pics.frames, decodedMpx: pics.decodedMpx },
    }
  }

  // Helper: center a specific frame in `.sc` and zoom to a target zoom level before a phase.
  const centerOn = (key) => run(`(() => {
    const sc = document.querySelector('.sc'), box = sc.getBoundingClientRect()
    const el = document.querySelector('[data-sc-item="${key}"]')
    if (!el) return
    const r = el.getBoundingClientRect()
    const dx = (r.left + r.width / 2) - (box.left + box.width / 2)
    const dy = (r.top + r.height / 2) - (box.top + box.height / 2)
    sc.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaX: dx, deltaY: dy }))
  })()`)
  const zoomTo = (targetZ) => run(`(() => {
    const sc = document.querySelector('.sc'), r = sc.getBoundingClientRect()
    const now = Number(/scale\\(([^)]+)\\)/.exec(document.querySelector('.sc__world').style.transform)[1])
    sc.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, ctrlKey: true, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2, deltaY: -Math.log(${targetZ} / now) / 0.012 }))
  })()`)

  // ── Phase 1a: Wheel Pan (at ~35% zoom so ~8–15 frames + prompts + edges traverse the viewport) ──
  await centerOn('f:r6a')
  await zoomTo(0.35)
  await until(IN_VIEW_DRAWN, 'frames drawn at 35%', 30_000)
  await new Promise((r) => setTimeout(r, 400))
  await t.shot('canvas-perf-closeup')

  const wheelPan = await runPhase('1a. wheel pan across board and back', () => run(`(async () => {
    const sc = document.querySelector('.sc')
    const r = sc.getBoundingClientRect()
    const [cx, cy] = [r.left + r.width / 2, r.top + r.height / 2]
    const frames = [], dispatch = []
    let last = await new Promise((done) => requestAnimationFrame(done))
    for (let i = 0; i < 120; i++) {
      const dir = i < 60 ? 1 : -1
      const t0 = performance.now()
      sc.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, clientX: cx, clientY: cy, deltaX: 55 * dir, deltaY: 30 * dir }))
      dispatch.push(performance.now() - t0)
      const now = await new Promise((done) => requestAnimationFrame(done))
      window.__perf.sample()
      frames.push(now - last)
      last = now
    }
    return { frames, dispatch }
  })()`))

  // ── Phase 1b: Pointer Drag Pan (hand tool) ──
  await run(`document.querySelector('.sc__tools [aria-label="Hand"]').click()`)
  await new Promise((r) => setTimeout(r, 200))
  const dragPan = await runPhase('1b. pointer drag pan across board and back', () => run(`(async () => {
    const sc = document.querySelector('.sc')
    const r = sc.getBoundingClientRect()
    let px = r.left + r.width * 0.7, py = r.top + r.height * 0.7
    sc.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, button: 0, pointerId: 1, pointerType: 'mouse', isPrimary: true, clientX: px, clientY: py }))
    const frames = [], dispatch = []
    let last = await new Promise((done) => requestAnimationFrame(done))
    for (let i = 0; i < 100; i++) {
      const dir = i < 50 ? -1 : 1
      px += 8 * dir
      py += 5 * dir
      const t0 = performance.now()
      sc.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, cancelable: true, button: 0, pointerId: 1, pointerType: 'mouse', isPrimary: true, clientX: px, clientY: py }))
      dispatch.push(performance.now() - t0)
      const now = await new Promise((done) => requestAnimationFrame(done))
      window.__perf.sample()
      frames.push(now - last)
      last = now
    }
    sc.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, cancelable: true, button: 0, pointerId: 1, pointerType: 'mouse', isPrimary: true, clientX: px, clientY: py }))
    return { frames, dispatch }
  })()`))
  await run(`document.querySelector('.sc__tools [aria-label="Select"]').click()`)

  // ── Phase 2: Zoom In & Out (fit -> ~100% -> ~300% -> fit) ──
  await run(`document.querySelector('.sc__pct').click()`) // Fit
  await until(IN_VIEW_DRAWN, 'frames drawn at fit', 30_000)
  await new Promise((r) => setTimeout(r, 400))

  const zoomInOut = await runPhase('2. zoom fit -> 300% -> fit', () => run(`(async () => {
    const sc = document.querySelector('.sc')
    const r = sc.getBoundingClientRect()
    const [cx, cy] = [r.left + r.width / 2, r.top + r.height / 2]
    const frames = [], dispatch = []
    let last = await new Promise((done) => requestAnimationFrame(done))
    for (let i = 0; i < 70; i++) {
      const t0 = performance.now()
      sc.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, ctrlKey: true, clientX: cx, clientY: cy, deltaY: -4.5 }))
      dispatch.push(performance.now() - t0)
      const now = await new Promise((done) => requestAnimationFrame(done))
      window.__perf.sample()
      frames.push(now - last)
      last = now
    }
    for (let i = 0; i < 70; i++) {
      const t0 = performance.now()
      sc.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, ctrlKey: true, clientX: cx, clientY: cy, deltaY: 4.5 }))
      dispatch.push(performance.now() - t0)
      const now = await new Promise((done) => requestAnimationFrame(done))
      window.__perf.sample()
      frames.push(now - last)
      last = now
    }
    return { frames, dispatch }
  })()`))

  // ── Phase 3: Rapid Pan + Zoom Back & Forth (stresses Pictures resolution upgrades & nearView eviction) ──
  // Center on a dense cluster of large images, zoom to 65% so multiple frames are in view AND Pictures upgrades them
  // past KEEP_AWAY=512px (dropping <=512px thumbnails via #keepOnly), then pan far away (>150ms so onSizes fires with
  // size=0 and #settle evicts them!), then pan straight back and capture compositor pixels immediately!
  await centerOn('f:r6b')
  await zoomTo(0.65)
  await until(IN_VIEW_DRAWN, 'frames drawn at 65%', 30_000)
  await new Promise((r) => setTimeout(r, 700)) // allow 1024/2048px swaps to complete

  const pixelChecks = []
  let flickerShotSaved = false
  const rapidPanZoom = await runPhase('3. rapid pan+zoom back & forth (eviction + src swap)', async () => {
    const allFrames = [], allDispatch = []
    for (let cycle = 0; cycle < 3; cycle++) {
      const away = await run(`(async () => {
        const sc = document.querySelector('.sc'), r = sc.getBoundingClientRect()
        const [cx, cy] = [r.left + r.width / 2, r.top + r.height / 2]
        const fs = [], ds = []
        let last = await new Promise((done) => requestAnimationFrame(done))
        for (let i = 0; i < 25; i++) {
          const t0 = performance.now()
          sc.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, clientX: cx, clientY: cy, deltaX: 280, deltaY: 160 }))
          ds.push(performance.now() - t0)
          const now = await new Promise((done) => requestAnimationFrame(done))
          window.__perf.sample()
          fs.push(now - last)
          last = now
        }
        return { fs, ds }
      })()`)
      allFrames.push(...away.fs); allDispatch.push(...away.ds)

      const back = await run(`(async () => {
        const sc = document.querySelector('.sc'), r = sc.getBoundingClientRect()
        const [cx, cy] = [r.left + r.width / 2, r.top + r.height / 2]
        const fs = [], ds = []
        let last = await new Promise((done) => requestAnimationFrame(done))
        for (let i = 0; i < 25; i++) {
          const t0 = performance.now()
          sc.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, clientX: cx, clientY: cy, deltaX: -280, deltaY: -160 }))
          ds.push(performance.now() - t0)
          const now = await new Promise((done) => requestAnimationFrame(done))
          window.__perf.sample()
          fs.push(now - last)
          last = now
        }
        return { fs, ds }
      })()`)
      allFrames.push(...back.fs); allDispatch.push(...back.ds)

      // Immediately capture the compositor output before Pictures finishes reloading evicted images!
      const snap = await run(`(() => {
        const box = document.querySelector('.sc').getBoundingClientRect()
        const safeBox = { left: box.left + 64, top: box.top + 60, right: box.right - 20, bottom: box.bottom - 180 }
        const rects = [...document.querySelectorAll('.sc-frame')].map((el) => {
          const r = el.getBoundingClientRect()
          return { key: el.dataset.scItem, x: r.left, y: r.top, w: r.width, h: r.height, hasImg: Boolean(el.querySelector('img')) }
        }).filter((r) => r.x + r.w > box.left && r.x < box.right && r.y + r.h > box.top && r.y < box.bottom)
        return { safeBox, rects }
      })()`)
      const cap = await t.contents().capturePage()
      const check = detectBlankFramesInBitmap(cap, snap.rects, snap.safeBox, 2)
      const domMissingImg = snap.rects.filter((r) => !r.hasImg).length
      pixelChecks.push({ cycle, inViewCount: snap.rects.length, domMissingImg, ...check })
      if ((check.blank > 0 || domMissingImg > 0) && !flickerShotSaved && outDir) {
        writeFileSync(join(outDir, 'canvas-perf-flicker-evicted.png'), cap.toPNG())
        flickerShotSaved = true
      }

      const osc = await run(`(async () => {
        const sc = document.querySelector('.sc'), r = sc.getBoundingClientRect()
        const [cx, cy] = [r.left + r.width / 2, r.top + r.height / 2]
        const fs = [], ds = []
        let last = await new Promise((done) => requestAnimationFrame(done))
        for (let i = 0; i < 30; i++) {
          const dy = i < 15 ? 4 : -4
          const t0 = performance.now()
          sc.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, ctrlKey: true, clientX: cx, clientY: cy, deltaY: dy }))
          ds.push(performance.now() - t0)
          const now = await new Promise((done) => requestAnimationFrame(done))
          window.__perf.sample()
          fs.push(now - last)
          last = now
        }
        return { fs, ds }
      })()`)
      allFrames.push(...osc.fs); allDispatch.push(...osc.ds)
    }
    return { frames: allFrames, dispatch: allDispatch }
  })

  // ── Phase 4a: Dragging a Frame (with snap & edges re-routing) ──
  await run(`document.querySelector('.sc__pct').click()`) // Fit so frame r1a and its edges are in view
  await until(IN_VIEW_DRAWN, 'frames drawn before drag', 30_000)
  await new Promise((r) => setTimeout(r, 300))

  const dragFrame = await runPhase('4a. dragging frame with snap & edge re-routing', () => run(`(async () => {
    const el = document.querySelector('[data-sc-item="f:r1a"]')
    const sc = document.querySelector('.sc')
    const r = el.getBoundingClientRect()
    let px = r.left + r.width / 2, py = r.top + r.height / 2
    el.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, button: 0, pointerId: 1, pointerType: 'mouse', isPrimary: true, clientX: px, clientY: py }))
    const frames = [], dispatch = []
    let last = await new Promise((done) => requestAnimationFrame(done))
    for (let i = 0; i < 80; i++) {
      const dir = i < 40 ? 1 : -1
      px += 4 * dir
      py += 3 * dir
      const t0 = performance.now()
      sc.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, cancelable: true, button: 0, pointerId: 1, pointerType: 'mouse', isPrimary: true, clientX: px, clientY: py }))
      dispatch.push(performance.now() - t0)
      const now = await new Promise((done) => requestAnimationFrame(done))
      window.__perf.sample()
      frames.push(now - last)
      last = now
    }
    sc.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, cancelable: true, button: 0, pointerId: 1, pointerType: 'mouse', isPrimary: true, clientX: px, clientY: py }))
    return { frames, dispatch }
  })()`))

  // ── Phase 4b: Resizing a Frame (with snap & edges re-routing) ──
  await new Promise((r) => setTimeout(r, 300))
  const resizeFrame = await runPhase('4b. resizing frame with snap & edge re-routing', () => run(`(async () => {
    const handle = document.querySelector('.sc-sel__handle')
    const sc = document.querySelector('.sc')
    const r = handle.getBoundingClientRect()
    let px = r.left + r.width / 2, py = r.top + r.height / 2
    handle.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, button: 0, pointerId: 1, pointerType: 'mouse', isPrimary: true, clientX: px, clientY: py }))
    const frames = [], dispatch = []
    let last = await new Promise((done) => requestAnimationFrame(done))
    for (let i = 0; i < 60; i++) {
      const dir = i < 30 ? 1 : -1
      px += 3 * dir
      const t0 = performance.now()
      sc.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, cancelable: true, button: 0, pointerId: 1, pointerType: 'mouse', isPrimary: true, clientX: px, clientY: py }))
      dispatch.push(performance.now() - t0)
      const now = await new Promise((done) => requestAnimationFrame(done))
      window.__perf.sample()
      frames.push(now - last)
      last = now
    }
    sc.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, cancelable: true, button: 0, pointerId: 1, pointerType: 'mouse', isPrimary: true, clientX: px, clientY: py }))
    return { frames, dispatch }
  })()`))

  dbg.detach()
  server.close()

  const result = {
    canvas: {
      ...boardSummary,
      addedImagesMB: mb(totalImageBytes),
      devicePixelRatio: await run('devicePixelRatio'),
    },
    open: {
      inViewDrawnMs: openDrawnMs,
      idleMemory: idleMem,
      openedMemory: openedMem,
    },
    phases: {
      wheelPan,
      dragPan,
      zoomInOut,
      rapidPanZoom,
      dragFrame,
      resizeFrame,
    },
    flickerPixelChecks: pixelChecks,
  }

  console.log(JSON.stringify(result, null, 2))
  if (outDir) writeFileSync(join(outDir, 'canvas-perf.json'), JSON.stringify(result, null, 2))
})
