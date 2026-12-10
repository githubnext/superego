// A window's page recorded as video at a fixed frame rate, as it draws: Electron's frame subscription hands over each
// frame the compositor makes; each is scaled to the clip's size and piped, raw, to ffmpeg, which keeps it losslessly
// (the master clips.sh encodes MP4 and GIF from). Frames come only when something changed: a frame stands until the
// next, so the video's clock is the timeline's, not the frames'. `record(contents, { out, size, fps })` starts it and
// gives back the timeline: `at(seconds)` waits for a moment of it, `now()` says where it is, `stop(seconds)` ends the
// video there (the last frame held to it), waits for ffmpeg, and says how much of its last frame differs from its first
// (`changed`, 0–1); `skip(done)` stands the timeline still while something is waited on. With `fade` (seconds), its end
// fades into its first frame: a loop of a clip that doesn't end where it began. Pages in views of their own over the
// window (`win`'s: a Browser pane's) are drawn in where they are.
import { spawn } from 'node:child_process'
import { performance } from 'node:perf_hooks'
import { fileURLToPath } from 'node:url'
import { nativeImage } from 'electron'

/** Behind a window narrower than the clip: a quiet grey, as BGRA. */
const BACKDROP = [237, 233, 232, 255]

/** The share of pixels that differ between two frames (any channel by more than a little: scaling's rounding isn't). */
function changed(a, b) {
  let differ = 0
  for (let i = 0; i < a.length; i += 4) {
    if (Math.abs(a[i] - b[i]) > 6 || Math.abs(a[i + 1] - b[i + 1]) > 6 || Math.abs(a[i + 2] - b[i + 2]) > 6) differ++
  }
  return differ / (a.length / 4)
}

export function record(contents, { win, phone, out, size: [width, height] = [1920, 1080], fps = 30, fade = 0 }) {
  const ffmpeg = spawn('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y',
    '-f', 'rawvideo', '-pix_fmt', 'bgra', '-s', `${width}x${height}`, '-r', String(fps), '-i', '-',
    // Lossless, and quick enough to keep up: the clip's frames as drawn, for clips.sh to encode from.
    '-c:v', 'libx264rgb', '-preset', 'ultrafast', '-qp', '0', out], { stdio: ['pipe', 'inherit', 'inherit'] })
  const exited = new Promise((resolve, reject) => {
    ffmpeg.on('error', reject)
    ffmpeg.on('exit', (code) => code === 0 ? resolve() : reject(new Error(`ffmpeg exited ${code} recording ${out}`)))
  })
  // Each frame as raw pixels, scaled where the page's are more (a Retina screen's twice): the master is the clip's size.
  // A window of another shape (narrowed to a phone's width) is scaled to the clip's height, in the middle of a plain
  // backdrop.
  const backdrop = Buffer.alloc(width * height * 4)
  for (let i = 0; i < backdrop.length; i += 4) backdrop.set(BACKDROP, i)
  const pixels = (image) => {
    const got = image.getSize()
    if (got.width === width && got.height === height) return image.toBitmap()
    if (Math.abs(got.width / got.height - width / height) < 0.01) return image.resize({ width, height, quality: 'best' }).toBitmap()
    const w = Math.min(width, Math.round(got.width * height / got.height))
    const scaled = image.resize({ width: w, height, quality: 'best' }).toBitmap()
    const out = Buffer.from(backdrop)
    const left = Math.floor((width - w) / 2)
    for (let y = 0; y < height; y++) scaled.copy(out, (y * width + left) * 4, y * w * 4, (y + 1) * w * 4)
    return out
  }
  const start = performance.now()
  /** Time the timeline stood still (`skip`), and since when it stands now. */
  let skipped = 0
  let skipping
  const elapsed = () => performance.now() - start - skipped - (skipping === undefined ? 0 : performance.now() - skipping)
  const tick = () => Math.floor(elapsed() * fps / 1000)
  let first
  let last
  let written = 0
  let slow = 0
  let stopped = false
  /** The tick the video ends at, once `stop` has said. */
  let end = Infinity
  /** The last `fade` seconds' frames, held back to be faded into the first as the clip ends (`fade`). */
  const held = []
  const keep = Math.round(fade * fps)
  const write = (frame) => {
    held.push(frame)
    if (held.length > keep) ffmpeg.stdin.write(held.shift())
  }
  // The frame before stands for every tick up to this one's.
  const until = (n) => { for (; written < Math.min(n, end); written++) write(last) }
  // The window's page, and the pages laid over it in views of their own (a Browser pane's), which its frames haven't
  // got: each view's last frame drawn in at its place, scaled as the window's.
  let page
  const views = new Map()
  const compose = () => {
    const base = pixels(page)
    const [w] = win?.getContentSize() ?? []
    const views_ = w && views.size && Math.abs(page.getSize().width / page.getSize().height - width / height) <= 0.01 ? win.contentView.children : []
    const scale = width / (w || width)
    for (const view of views_) {
      const shown = views.get(view.webContents?.id)
      if (!shown?.image || !view.getVisible()) continue
      const b = view.getBounds()
      const x = Math.round(b.x * scale), y = Math.round(b.y * scale), vw = Math.round(b.width * scale), vh = Math.round(b.height * scale)
      if (vw <= 0 || vh <= 0) continue
      const bits = shown.image.resize({ width: vw, height: vh, quality: 'best' }).toBitmap()
      for (let row = Math.max(0, -y); row < vh && y + row < height; row++) {
        const from = Math.max(0, -x), to = Math.min(vw, width - x)
        if (to > from) bits.copy(base, ((y + row) * width + x + from) * 4, (row * vw + from) * 4, (row * vw + to) * 4)
      }
    }
    if (phone && phoneImage) inPhone(base, phoneImage)
    return base
  }
  // Another window, a phone's (`phone`: its contents, and where its case's top-left goes), drawn in a phone's case
  // (fixtures/phone.png) over the clip: its status bar in the app's top colour, the app under it, its home indicator's
  // room in its bottom one. The window is 390 CSS px wide and 767 tall to fill it.
  const CASE = { w: 464, h: 884, screen: { x: 52, y: 52, w: 360, h: 780 }, bar: 48, foot: 26 }
  const caseBits = phone && nativeImage.createFromPath(fileURLToPath(new URL('./fixtures/phone.png', import.meta.url))).toBitmap()
  let phoneImage
  const inPhone = (base, image) => {
    const { x: px, y: py } = phone.at
    const { screen, bar, foot } = CASE
    const tall = screen.h - bar - foot
    const app = image.resize({ width: screen.w, height: tall, quality: 'best' }).toBitmap()
    const at = (row) => app.subarray((row * screen.w + screen.w / 2) * 4, (row * screen.w + screen.w / 2) * 4 + 4)
    const fill = (from, rows, colour) => {
      for (let y = from; y < from + rows; y++) for (let x = 0; x < screen.w; x++) colour.copy(base, ((py + screen.y + y) * width + px + screen.x + x) * 4)
    }
    fill(0, bar, at(2))
    for (let y = 0; y < tall; y++) app.copy(base, ((py + screen.y + bar + y) * width + px + screen.x) * 4, y * screen.w * 4, (y + 1) * screen.w * 4)
    // (Its colour above the bottom edge, where a focused column's ring is.)
    fill(bar + tall, foot, at(tall - 8))
    // The case over it, as its alpha says (premultiplied).
    for (let y = 0; y < CASE.h; y++) {
      const row = (py + y) * width + px
      for (let x = 0; x < CASE.w; x++) {
        const i = (y * CASE.w + x) * 4, a = caseBits[i + 3]
        if (!a) continue
        const o = (row + x) * 4, keep = (255 - a) / 255
        base[o] = caseBits[i] + base[o] * keep
        base[o + 1] = caseBits[i + 1] + base[o + 1] * keep
        base[o + 2] = caseBits[i + 2] + base[o + 2] * keep
      }
    }
  }
  const drawn = () => {
    if (stopped || !page) return
    // Standing still: the frame kept, as the one the timeline goes on from.
    if (skipping === undefined && last) until(tick())
    const begun = performance.now()
    last = compose()
    first ??= last
    if (performance.now() - begun > 1000 / fps) slow++
  }
  contents.beginFrameSubscription(false, (image) => { page = image; drawn() })
  phone?.contents.beginFrameSubscription(false, (image) => { phoneImage = image; drawn() })
  phone?.contents.invalidate()
  // Each view as it comes, followed till the end: a hidden window's views have no surface of their own to follow, so
  // each is screenshotted as its page draws it (the debugger's), a few times a second.
  const follow = () => {
    for (const view of win?.contentView.children ?? []) {
      const at = view.webContents
      if (!at || at === contents || views.has(at.id) || at.isDestroyed()) continue
      const shown = { contents: at }
      views.set(at.id, shown)
      void (async () => {
        try {
          if (!at.debugger.isAttached()) at.debugger.attach()
          while (!stopped && !at.isDestroyed()) {
            if (view.getVisible() && !at.isLoading()) {
              const { data } = await at.debugger.sendCommand('Page.captureScreenshot', { format: 'png' })
              shown.image = nativeImage.createFromBuffer(Buffer.from(data, 'base64'))
              drawn()
            }
            await new Promise((resolve) => setTimeout(resolve, 120))
          }
        } catch (error) {
          if (!stopped && !at.isDestroyed()) console.error(`record: following ${at.getURL()} failed:`, error)
        }
      })()
    }
  }
  const watching = setInterval(follow, 100)
  follow()
  // A frame now, as the timeline starts: otherwise the first comes only once something changes.
  contents.invalidate()
  const wait = (seconds) => new Promise((resolve) => setTimeout(resolve, Math.max(0, seconds * 1000 - elapsed())))
  return {
    now: () => elapsed() / 1000,
    /** Wait until `seconds` into the clip (at once if it's past). */
    at: wait,
    /**
     * The timeline stood still until `done()` resolves: what's waited on (a report's batching, a build) takes no time in
     * the clip. Says how much of the window changed meanwhile (0–1), which shows as a cut: best near none, or with
     * `blend` (seconds) a dissolve from the one to the other.
     */
    async skip(done, { blend: soften = 0 } = {}) {
      until(tick())
      const before = last
      skipping = performance.now()
      try { await done() } finally {
        skipped += performance.now() - skipping
        skipping = undefined
      }
      // The window as it is now, as the timeline goes on: a frame of it drawn.
      contents.invalidate()
      await new Promise((resolve) => setTimeout(resolve, 80))
      // Softened, `blend` seconds of the window before it turning into the window now: a dissolve, not a cut. The
      // timeline goes on from there.
      const steps = Math.round(soften * fps)
      for (let i = 1; i <= steps && written < end; i++, written++) write(blend(before, last, i / (steps + 1)))
      if (steps) skipped -= steps * 1000 / fps
      return changed(before, last)
    },
    /** End the video at `seconds`, its last frame held to then, and wait until it's written. */
    async stop(seconds) {
      end = Math.round(seconds * fps)
      await wait(seconds)
      stopped = true
      clearInterval(watching)
      contents.endFrameSubscription()
      if (phone && !phone.contents.isDestroyed()) phone.contents.endFrameSubscription()
      if (!last) throw new Error('no frame was drawn while recording')
      until(end)
      // Faded into the first frame: the last is the first, the loop seamless.
      held.forEach((frame, i) => ffmpeg.stdin.write(blend(frame, first, (i + 1) / held.length)))
      const final = held.length ? first : last
      ffmpeg.stdin.end()
      await exited
      return { frames: written, slow, changed: changed(first, final) }
    },
  }
}

/** `a` turned `k` (0–1) of the way into `b`, eased. */
function blend(a, b, k) {
  const e = k * k * (3 - 2 * k)
  const out = Buffer.allocUnsafe(a.length)
  for (let i = 0; i < a.length; i++) out[i] = a[i] + (b[i] - a[i]) * e
  return out
}
