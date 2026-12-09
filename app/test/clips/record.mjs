// A window's page recorded as video at a fixed frame rate, as it draws: Electron's frame subscription hands over each
// frame the compositor makes; each is scaled to the clip's size and piped, raw, to ffmpeg, which keeps it losslessly
// (the master clips.sh encodes MP4 and GIF from). Frames come only when something changed: a frame stands until the
// next, so the video's clock is the timeline's, not the frames'. `record(contents, { out, size, fps })` starts it and
// gives back the timeline: `at(seconds)` waits for a moment of it, `now()` says where it is, `stop(seconds)` ends the
// video there (the last frame held to it), waits for ffmpeg, and says how much of its last frame differs from its first
// (`changed`, 0–1); `skip(done)` stands the timeline still while something is waited on. With `fade` (seconds), its end
// fades into its first frame: a loop of a clip that doesn't end where it began.
import { spawn } from 'node:child_process'
import { performance } from 'node:perf_hooks'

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

export function record(contents, { out, size: [width, height] = [1920, 1080], fps = 30, fade = 0 }) {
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
  contents.beginFrameSubscription(false, (image) => {
    if (stopped) return
    // Standing still: the frame kept, as the one the timeline goes on from.
    if (skipping === undefined && last) until(tick())
    const begun = performance.now()
    last = pixels(image)
    first ??= last
    if (performance.now() - begun > 1000 / fps) slow++
  })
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
      contents.endFrameSubscription()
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
