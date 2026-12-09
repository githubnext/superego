// A window's page recorded as video at a fixed frame rate, as it draws: Electron's frame subscription hands over each
// frame the compositor makes; each is scaled to the clip's size and piped, raw, to ffmpeg, which keeps it losslessly
// (the master clips.sh encodes MP4 and GIF from). Frames come only when something changed: a frame stands until the
// next, so the video's clock is the timeline's, not the frames'. `record(contents, { out, size, fps })` starts it and
// gives back the timeline: `at(seconds)` waits for a moment of it, `now()` says where it is, `stop(seconds)` ends the
// video there (the last frame held to it), waits for ffmpeg, and says how much of its last frame differs from its first
// (`changed`, 0–1).
import { spawn } from 'node:child_process'
import { performance } from 'node:perf_hooks'

/** The share of pixels that differ between two frames (any channel by more than a little: scaling's rounding isn't). */
function changed(a, b) {
  let differ = 0
  for (let i = 0; i < a.length; i += 4) {
    if (Math.abs(a[i] - b[i]) > 6 || Math.abs(a[i + 1] - b[i + 1]) > 6 || Math.abs(a[i + 2] - b[i + 2]) > 6) differ++
  }
  return differ / (a.length / 4)
}

export function record(contents, { out, size: [width, height] = [1920, 1080], fps = 30 }) {
  const ffmpeg = spawn('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y',
    '-f', 'rawvideo', '-pix_fmt', 'bgra', '-s', `${width}x${height}`, '-r', String(fps), '-i', '-',
    // Lossless, and quick enough to keep up: the clip's frames as drawn, for clips.sh to encode from.
    '-c:v', 'libx264rgb', '-preset', 'ultrafast', '-qp', '0', out], { stdio: ['pipe', 'inherit', 'inherit'] })
  const exited = new Promise((resolve, reject) => {
    ffmpeg.on('error', reject)
    ffmpeg.on('exit', (code) => code === 0 ? resolve() : reject(new Error(`ffmpeg exited ${code} recording ${out}`)))
  })
  // Each frame as raw pixels, scaled where the page's are more (a Retina screen's twice): the master is the clip's size.
  const pixels = (image) => {
    const got = image.getSize()
    return (got.width === width && got.height === height ? image : image.resize({ width, height, quality: 'best' })).toBitmap()
  }
  const start = performance.now()
  const tick = () => Math.floor((performance.now() - start) * fps / 1000)
  let first
  let last
  let written = 0
  let slow = 0
  let stopped = false
  /** The tick the video ends at, once `stop` has said. */
  let end = Infinity
  // The frame before stands for every tick up to this one's.
  const until = (n) => { for (; written < Math.min(n, end); written++) ffmpeg.stdin.write(last) }
  contents.beginFrameSubscription(false, (image) => {
    if (stopped) return
    const n = tick()
    if (last) until(n)
    const begun = performance.now()
    last = pixels(image)
    first ??= last
    if (performance.now() - begun > 1000 / fps) slow++
  })
  // A frame now, as the timeline starts: otherwise the first comes only once something changes.
  contents.invalidate()
  const now = () => (performance.now() - start) / 1000
  return {
    now,
    /** Wait until `seconds` into the clip (at once if it's past). */
    at: (seconds) => new Promise((resolve) => setTimeout(resolve, Math.max(0, seconds * 1000 - (performance.now() - start)))),
    /** End the video at `seconds`, its last frame held to then, and wait until it's written. */
    async stop(seconds) {
      end = Math.round(seconds * fps)
      await new Promise((resolve) => setTimeout(resolve, Math.max(0, seconds * 1000 - (performance.now() - start))))
      stopped = true
      contents.endFrameSubscription()
      if (!last) throw new Error('no frame was drawn while recording')
      until(end)
      ffmpeg.stdin.end()
      await exited
      return { frames: written, slow, changed: changed(first, last) }
    },
  }
}
