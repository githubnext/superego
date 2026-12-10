# Demo clips

Short looping videos of the app for presentations: scripted runs of the real app on a made-up home, recorded frame by
frame from the window and encoded as MP4 and GIF. No model is asked (every agent turn is replayed), and nothing of
yours shows: the home is made afresh for each clip.

```sh
pnpm clips 5-extension     # or `pnpm clips 5`, the start of a clip's name; several at once; or `pnpm clips all`
```

| Clip | What it shows |
| --- | --- |
| `1-lead` | Harbor's conversation, a Lead: a request typed, a lane each on the board, one looked into, green, both landed |
| `2-canvas` | Generate more: three jazz posters filling in; one picked and two more made from it, joining with their lines |
| `3-everywhere` | The desktop and a phone in its case: a message from each shows on the other as it's sent, answers in both |
| `4-show` | Three looks side by side, one picked; its padding dialled in on a live card; the page in a Browser pane |
| `5-extension` | Asked for a pomodoro timer, the agent makes it an extension of your profile; it opens live, and counts down |

Each plays through and holds its last frame (no loop), about 20 seconds.

Each clip goes to `/tmp/superego-clips/` (`CLIPS_OUT=<absolute dir>` for elsewhere):

| File | What |
| --- | --- |
| `<name>.mp4` | H.264, 1920×1080, 30fps, BT.709, `+faststart` |
| `<name>.gif` | 15fps, 960 wide (`CLIPS_GIF_WIDTH`), its palette made from the clip |
| `<name>.png` | its first frame (a poster; the last is the same) |
| `<name>.mkv` | the lossless master, with `CLIPS_KEEP=1` |
| `fail.png` | the window as a failed clip left it |

It's a heavy check, like `look.sh` (it waits for a slot, then builds the app if its sources changed). It needs ffmpeg.

## What's there

- **The home** (`harbor.mjs`, `scene.mjs`). Three projects: **Harbor ⚓**, a small booking web app, with three
  threads here (*Waitlist for full slots*, done and open as a clip starts; *Copy for the confirmation email*, asking;
  *Double booking across DST*, done and unread). Its threads on **mbp** (*Check the iPad layout*) and **workbox**
  (*Load test the booking API*). And **Dotfiles 🧰** and **Lighthouse 🗼**, a done thread each. The projects are git
  repositories in `<home>/dev/<folder>`. Tool calls in the turns run for real there.
- **The other machines** (`machines.mjs`). mbp and workbox are made up on their way to the window, as
  `projects-sidebar.mjs` makes up its workbox. The sidebar shows them beside *This computer* ("3 machines", their chips).
  Nothing runs there. Their threads open on an empty conversation, and every other call to them answers nothing.
  `setThreads(machine, list)` changes what they list (`remoteThread` makes one, `status: { state: 'working' }` at work);
  `mirror(machine, id, localId)` shows a real thread of this computer's as theirs, live, and leaves it out of this
  computer's lists.
- **A phone** (`c.record({ phone: { contents, at } })`). Another window of the app (⌘⇧N; `t.pin()` first, so the run
  keeps to the desktop's), at 390×767 CSS px, is drawn in a phone's case (`fixtures/phone.png`) with its top-left at
  `at`, its status bar and home indicator's room in the app's colours (clip 3).
- **The command line.** `superego` is on the agent's PATH, this checkout's, on the clip's daemon (clip 5).
- **The window** (`clip.mjs`). 1440×810 CSS px (16:9, a size the app reads well at), drawn at 2× and scaled to
  1920×1080. Light mode, the macOS frame with its traffic lights drawn in, the focus emulated as a window in front has it.
- **Keys** (`keys.mjs`). Pressed as the keyboard sends them (Chromium's own events, so shortcuts and hotkey hints run as
  for a person), and drawn by a small overlay at the bottom-right corner in the app's colours. Only clips have it.
- **The pointer** (`pointer.mjs`). The mouse moved, pressed and dragged as Chromium's events, by the clock, and drawn
  as macOS's arrow (a capture has no cursor in it).
- **The recording** (`record.mjs`). Electron's frame subscription hands over each frame the window draws. Frames come only
  when something changes, and each stands until the next, on the clip's clock. They're scaled to 1920×1080 and piped raw
  to ffmpeg as a lossless master, which `clips.sh` encodes. A page in a view of its own over the window (a Browser
  pane's) is screenshotted a few times a second and drawn in at its place. A window of another shape (narrowed to a
  phone's width) is put at the clip's height on a plain backdrop.
- **Images** (`fake-images.mjs`, `fixtures/`). With `images: true`, OpenAI's Images API is answered in the daemon from
  the fixtures (three jazz posters, their SVGs beside them), each once its gate (`image-1`…) opens, by the words its
  prompt has. Add a picture there, and its words, for another clip.

## Adding a clip

A clip is `test/clips/<n>-<name>.mjs`, run in Electron as the look scripts are:

```js
import { clip } from './clip.mjs'

await clip({ name: '6-example' }, async (c) => {
  const { t, keys, scene } = c
  // Before the recording: set up what the first frame shows (the waitlist thread is open already).
  await t.until(`Boolean(document.querySelector('.thread__scroll'))`, 'the thread')

  const r = await c.record()           // the timeline starts: 0s is the first frame
  await r.at(0.5)
  await keys.press('k', ['mod'])        // ⌘K, shown at the corner for 0.9s
  await t.until(`document.activeElement?.placeholder === 'Commands'`, 'Commands open', 1_000)
  await r.at(1.2)
  await keys.type('canv', 0.09)         // a letter every 90ms
  await r.at(3)
  await keys.press('Escape')
  await r.stop(r.now() + 2)             // held 2s, then the video ends
})
```

- **Every step at a time on the timeline** (`r.at(seconds)`), and after it a `t.until` for what it should do, with a short
  limit. A clip never waits on time it didn't name: what's on screen at 3s is the same every run. A step that runs late
  says so.
- **The end.** Hold the last state a moment (`r.stop(r.now() + 2)`). `loop: true` makes a clip fail unless its last
  frame is its first (`fade` fades into it).
- **Pace.** Give each beat time to read: `beat(seconds)` (`r.at(r.now() + seconds)`) between steps, and let what takes
  its own time (a report's batching, a land) take it rather than skipping it, where the clip can hold that long. End where you began: the same panes, the same focus, and nothing moving. A working
  thread's spinner, a caret blinking in a field, or the key overlay still fading all break it. The overlay hides itself
  0.9s after a press, so leave a second after the last key.
- **Keys**: `keys.hold('mod')` / `keys.release('mod')` (⌘ held, for the hints), `keys.press(key, modifiers)` (`mod`,
  `shift`, `alt`, `ctrl`; keys as the DOM names them: `Enter`, `ArrowDown`, `Tab`, `\\`), `keys.type(text, gap)`,
  `keys.show(['⌘', 'K'], seconds)` to draw keys without pressing them. The overlay draws macOS's glyphs anywhere, but
  the app's own hints say Ctrl off a Mac, so record on the Mac.
- **More of the home**: threads and turns in `harbor.mjs` (`THREADS`, `turns`, each turn keyed by its thread's first
  message), the other machines' in `REMOTE_THREADS`. Keep it made up: no real names, projects, emails or hosts.
  Something only one clip needs can be set up in its own body, before `c.record()`.
- **A clip's own turns** go in `<n>-<name>.turns.mjs` beside it: its `turns` (made with `turns.mjs`: `turn`, `text`,
  `call`, `start`/`finish` for a task, `side` for a side call such as Canvas's variants) and `files` by project, written
  with the home's. Its threads are started in its body; their first messages find their turns.
- **Turns on camera.** A turn that should be at work for a while runs a command that waits for the clip:
  `gated('name')` (`npm test`, its tests once the gate opens), or a script of the clip's own that awaits
  `gate('name')` from Harbor's `scripts/gate.mjs`; the clip opens it with `c.gate('name')` at the time it wants.
  `replaySpeed` (tokens a second) streams text in rather than at once; the home is set up at that pace too.
- **Waits the clip can't time** (a report's 5s batching, a land): `r.skip(label, done, { blend })` stands the timeline
  still until `done()` resolves, saying how much changed meanwhile, dissolving into it over `blend` seconds.
- **A clip that can't end where it began** (a thread that's moved on): `fade` (seconds) fades its end into its first
  frame.

Under Linux without a display, `clips.sh` runs under xvfb on a 3840×2160 screen and draws at 2× with
`force-device-scale-factor`. That's untested, and the app's hints read Ctrl there.
