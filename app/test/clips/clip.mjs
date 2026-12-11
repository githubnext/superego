// A clip: the app opened on the demo home (seed.mjs, scene.mjs), in light mode, at a window of `window` (CSS px) recorded at `size`
// (px; the window's pixels scaled to it), and the clip's body run against it. The body sets up what the clip starts on,
// then records: everything after `c.record()` is on the clip's timeline, every step at a time it names (`r.at(2)`), and
// `r.stop(duration)` ends it. With `loop: true` its last frame must be its first, near enough (it doesn't loop unless asked).
//
//   import { clip } from './clip.mjs'
//   await clip({ name: 'example' }, async (c) => {
//     const r = await c.record()
//     await r.at(1); await c.keys.press('k', ['mod'])
//     await r.at(3); await c.keys.press('Escape')
//     await r.stop(6)
//   })
//
// A clip is `<name>.clip.mjs`, its own seed and turns in `<name>.turns.mjs` beside it (seed.mjs). Run by clips.sh
// (`pnpm clips <name>`), which writes the home and makes the MP4 and GIF from the master this writes
// ($SUPEREGO_CLIP_OUT/<name>.mkv).
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { app } from 'electron'
// Before the app's main: the other machines are made up on their way to the window.
import './machines.mjs'
import { openApp } from '../harness.mjs'
import { keys } from './keys.mjs'
import { record } from './record.mjs'
import { seedScene } from './scene.mjs'
import { seedFor } from './seed.mjs'

// Drawn at twice its size where the screen isn't (Linux under xvfb), as on a Retina Mac: crisp when scaled to the clip.
if (process.platform !== 'darwin') app.commandLine.appendSwitch('force-device-scale-factor', '2')

/**
 * Open the app, set the scene and run `body(c)`. Options: `name` (the master's file name), `loop` (fails unless the last
 * frame is the first, near enough: off unless asked), `fade` (seconds: the end faded into the first frame, for a clip that
 * doesn't end where it began), `replaySpeed` (the replayed turns' pace in tokens a second: 0, at once, unless given), `images` (OpenAI's image
 * models answered from fixtures/: a list of `{ file, words, gate? }`, fake-images.mjs), `window` ([width, height] in
 * CSS px: 1440×810, the clip's 16:9 at a size the app reads well in), `size` (the video's, 1920×1080), `fps` (30),
 * `timeout` (ms). `c` holds `t` (the harness), `scene` (what scene.mjs made: `projects`, `threads`, `shown`), `keys` (keys.mjs, its overlay in the
 * page) and `record()`, which starts the timeline (record.mjs).
 */
export async function clip({ name, loop = false, fade = 0, replaySpeed, images = [], window = [1440, 810], size = [1920, 1080], fps = 30, timeout = 300_000 }, body) {
  const out = process.env.SUPEREGO_CLIP_OUT
  if (!out) throw new Error('clip: no SUPEREGO_CLIP_OUT (run it with clips.sh)')
  // Before the app starts its daemon, which takes it from here.
  if (replaySpeed !== undefined) process.env.SUPEREGO_REPLAY_SPEED = String(replaySpeed)
  // Images made from fixtures, each once the clip opens its gate (fake-images.mjs), with a key that's never used.
  if (images.length) {
    Object.assign(process.env, {
      NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ''} --import ${new URL('./fake-images.mjs', import.meta.url).href}`.trim(),
      CLIP_IMAGES: fileURLToPath(new URL('./fixtures', import.meta.url)), CLIP_GATES: join(process.env.SUPEREGO_HOME, 'gates'),
      CLIP_PICTURES: JSON.stringify(images),
      OPENAI_API_KEY: 'sk-demo-never-used',
    })
  }
  await openApp({ name, timeout, shots: out }, async (t) => {
    await t.resize(...window)
    await t.theme('light')
    const scene = await seedScene(t, await seedFor(name))
    await t.emulateFocus()
    await t.lights()
    const c = {
      t, scene,
      keys: await keys(t),
      /** Let a turn waiting on the gate `gate` go on (turns.mjs's `gated`, a fixture's `gate`): its command ends then. */
      gate: (gate) => writeFileSync(join(process.env.SUPEREGO_HOME, 'gates', gate), ''),
      /**
       * The page at rest, then the timeline started: `at`, `now`, `stop` (record.mjs). `phone`: another window's
       * contents, drawn in a phone's case at `at` ({ contents, at: { x, y } }, the case's top-left, in the clip's px).
       */
      async record({ phone } = {}) {
        await t.settled()
        const r = record(t.contents(), { win: t.win(), phone, out: `${out}/${name}.mkv`, size, fps, fade })
        const stop = r.stop
        r.stop = async (seconds) => {
          const { frames, slow, changed } = await stop(seconds)
          console.log(`${name}: ${frames} frames at ${fps}fps (${seconds}s), ${(changed * 100).toFixed(2)}% of the last frame unlike the first${slow ? `, ${slow} slow to copy` : ''}`)
          if (loop && changed > 0.001) t.fail(`${name}: doesn't loop: ${(changed * 100).toFixed(2)}% of its last frame differs from its first`)
        }
        // Each step on time: one that ran late says so (a wait that took longer than the clip allows for it).
        const at = r.at
        r.at = async (seconds) => {
          if (r.now() > seconds + 0.1) console.warn(`${name}: running ${(r.now() - seconds).toFixed(2)}s late for ${seconds}s`)
          await at(seconds)
        }
        const skip = r.skip
        r.skip = async (label, done, options) => {
          const at = r.now()
          const changed = await skip(done, options)
          console.log(`${name}: skipped ${label} at ${at.toFixed(2)}s, ${(changed * 100).toFixed(2)}% of the window changed meanwhile`)
        }
        return r
      },
    }
    await body(c)
  })
}
