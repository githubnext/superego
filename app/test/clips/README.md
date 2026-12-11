# Clips

Short videos of the app: scripted runs of the real app on a made-up home, recorded frame by frame from the window and
encoded as MP4 and GIF. No model is asked (every agent turn is replayed), and nothing of yours shows: the home is made
afresh for each clip.

```sh
pnpm clips example     # a clip by name, or the start of one; several at once; or `pnpm clips all`
```

`example.clip.mjs` is the smallest clip there is: a thread opened from the sidebar, a question typed, the scripted
answer streaming in, held. Record it after changing the kit, to keep the kit working.

## Recording and export

Each clip goes to `/tmp/superego-clips/` (`CLIPS_OUT=<absolute dir>` for elsewhere):

| File | What |
| --- | --- |
| `<name>.mp4` | H.264, 1920×1080, 30fps, BT.709, `+faststart` |
| `<name>.gif` | 15fps, 960 wide (`CLIPS_GIF_WIDTH`), its palette made from the clip |
| `<name>.png` | its first frame |
| `<name>.mkv` | the lossless master, with `CLIPS_KEEP=1` |
| `fail.png` | the window as a failed clip left it |

The window is 1440×810 CSS px, drawn at 2× and scaled to the video's 1920×1080, in light mode, with the macOS frame and
its traffic lights. `clip({ window, size, fps })` changes them. `clips.sh` does the encoding, so change the MP4's
quality or the GIF's frame rate there.

`clips.sh` is a heavy check, like `look.sh`. It waits for a slot, builds the app if its sources changed, and stops
after 10 minutes (`SUPEREGO_CLIPS_TIMEOUT`, in seconds); a clip on its own fails after `clip({ timeout })` ms (5
minutes). It needs ffmpeg.

**Record on the Mac.** The key overlay draws macOS's glyphs anywhere, but the app's own hotkey hints say Ctrl off a
Mac. Under Linux without a display, `clips.sh` runs under xvfb on a 3840×2160 screen and draws at 2× with
`force-device-scale-factor`. That's untested.

## The home

`seed.mjs` writes it before the app starts, and `scene.mjs` makes it in the app. By default it's one project,
**Example 🌱**, a git repository in `<home>/dev/example` with a tiny module and its test. It has one done thread,
*Tidy the README*, open as a clip starts, and a thread on workbox. `c.scene` holds what the app made: `projects` by
folder, `threads` by title, and `shown`.

A clip adds to the home in `<name>.turns.mjs` beside it. Every export is optional:

```js
import { text, turn } from './turns.mjs'

export const projects = { notes: { name: 'Notes', icon: '📝' } }    // by folder, under <home>/dev
export const files = { notes: { 'README.md': '# Notes\n' } }        // by project
export const threads = [{ project: 'notes', title: 'Sort the notes', prompt: 'Sort them.', state: 'done' }]
export const remote = { mbp: [{ id: 'mbp-1', title: 'Check the layout', ago: 3_600_000 }] }
export const turns = [turn('Sort them.', [text('Sorted.')])]
```

- **Threads** start in order (the sidebar lists the newest first), and each is left in its `state` (`done`, `blocked`
  for one that asks). `unread: true` leaves one unread, `conversation: true` makes it its project's conversation, and
  `shown: true` opens it as the clip starts.
- **Turns** (`turns.mjs`) are keyed by text from their thread's first message, so each thread takes its own whichever
  asks first. Use `text`, `call(name, args)` for a tool call, `start`/`finish` for a task, and `commit(message)` for a
  commit command. `side(prompt, content)` answers a side call (`superego.complete`, such as Canvas's variants) whose
  prompt holds `prompt`. Tool calls run for real in the project, so their results look real.
- **Keep it made up.** No real names, projects, emails or hosts.

Anything only one clip needs can also be set up in its body, before `c.record()`. Use `t.call(...)` for the daemon and
`t.run(...)` for the page.

## Writing a clip

A clip is `test/clips/<name>.clip.mjs`, run in Electron as the look scripts are:

```js
import { clip } from './clip.mjs'
import { pointer } from './pointer.mjs'

await clip({ name: 'notes', replaySpeed: 60 }, async (c) => {
  const { t, keys, scene } = c
  // Before the recording: set up what the first frame shows.
  const p = await pointer(t, { x: 900, y: 500 })

  const r = await c.record()            // the timeline starts: 0s is the first frame
  const beat = (s) => r.at(r.now() + s)
  await beat(0.5)
  await keys.press('k', ['mod'])        // ⌘K, shown at the corner for 0.9s
  await t.until(`document.activeElement?.placeholder === 'Commands'`, 'Commands open', 1_000)
  await beat(0.7)
  await keys.type('canv', 0.09)         // a letter every 90ms
  await beat(1.5)
  await keys.press('Escape')
  await keys.hidden()
  await r.stop(r.now() + 2)             // held 2s, then the video ends
})
```

### Timing and holding

- **Every step at a time on the timeline.** `r.at(seconds)` waits for that moment, or `beat(s)` waits that long after
  the last step. After each step, a `t.until` checks it did what it should, with a short limit. A clip never waits on
  time it didn't name, so what's on screen at 3s is the same every run. A step that runs late says so.
- **Pace.** Give each beat time to read. `replaySpeed` (tokens a second) streams answers in rather than at once, and
  the home is set up at that pace too.
- **The end.** `r.stop(seconds)` ends the video there, holding the last frame until then. Hold the last state a
  moment, as in `r.stop(r.now() + 2)`.
- **Loops.** A clip doesn't loop unless asked: `loop: true` fails the clip unless its last frame is its first: the same panes, the same focus, nothing
  moving. A spinner, a blinking caret, or the key overlay still fading all break it, so `await keys.hidden()` first.
  `fade: <seconds>` fades the end into the first frame, for a clip that can't end where it began.
- **Waits the clip can't time** (a report's batching, a build): `r.skip(label, done, { blend })` stands the timeline
  still until `done()` resolves, says how much changed meanwhile, and dissolves into it over `blend` seconds.
- **Turns at work on camera.** `gated('name')` is a command (`npm test -- name` in the example project) that waits
  until the clip calls `c.gate('name')`, then runs the tests.

### Pointer and keys

- **The pointer** (`pointer.mjs`) is moved, pressed and dragged as Chromium's own events, so the page handles it as it
  would a person's. It's drawn as macOS's arrow, since a capture has no cursor. Use `p.to(x, y, seconds)` to glide
  (eased, by the clock), `p.down()`/`p.up()` for a click, `p.drag(x, y, seconds)`, and `p.hide()`. Coordinates are the
  window's CSS px.
- **Keys** (`keys.mjs`) are pressed as the keyboard sends them, so shortcuts and hotkey hints run as for a person. A
  small overlay at the bottom-right corner shows them in the app's colours. Use `keys.press(key, modifiers)` (`mod`,
  `shift`, `alt`, `ctrl`; keys as the DOM names them: `Enter`, `ArrowDown`, `Tab`), with `{ show: false }` to press
  unseen. `keys.hold('mod')`/`keys.release('mod')` hold ⌘ down, for the hints. `keys.type(text, gap)` types where the
  focus is, unseen. `keys.show(['⌘', 'K'], seconds)` draws keys without pressing them.

### Stand-in machines

`machines.mjs` makes up **mbp** and **workbox** on their way to the window, so the sidebar shows them beside *This
computer*. A seed's `remote` threads are listed there under the first project. Nothing runs on them. Their threads open
on an empty conversation, and every other call to them answers nothing.

- `setThreads(machine, list)` changes what one lists. `remoteThread({ id, title, root, project, ago, ...rest })` makes
  a thread, and `status: { state: 'working' }` puts it to work.
- `mirror(machine, id, localId)` shows a real thread of this computer's as theirs, live, and leaves it out of this
  computer's lists.

### Fixture images

`clip({ images: [{ file, words, gate }] })` answers OpenAI's Images API in the daemon with pictures from `fixtures/`
(`fake-images.mjs`), so a clip can make images without asking a model. Each image asked for gets the last picture whose
`words` its prompt has, or the first if none do. It comes once the clip opens its `gate` with `c.gate(gate)`, or at
once without one. Add a picture to `fixtures/` for the clip that needs it.

### A phone

`c.record({ phone: { contents, at } })` draws another window of the app in a phone's case (`fixtures/phone.png`), with
its top-left at `at` in the video's px. Open the window with ⌘⇧N after `t.pin()`, so the run keeps to the main window,
and size it to 390×767 CSS px. Pages in views of their own over the window, such as a Browser pane's, are drawn in at
their place.

### The command line

`superego` is on the agent's PATH. It's this checkout's, talking to the clip's daemon.
