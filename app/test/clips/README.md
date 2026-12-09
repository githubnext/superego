# Demo clips

Short looping videos of the app for presentations: scripted runs of the real app on a made-up home, recorded frame by
frame from the window and encoded as MP4 and GIF. No model is asked (every agent turn is replayed), and nothing of
yours shows: the home is made afresh for each clip.

```sh
pnpm clips 5-keystroke     # or `pnpm clips 5`, the start of a clip's name; several at once; or `pnpm clips all`
```

Each clip goes to `/tmp/superego-clips/` (`CLIPS_OUT=<absolute dir>` for elsewhere):

| File | What |
| --- | --- |
| `<name>.mp4` | H.264, 1920×1080, 30fps, BT.709, `+faststart` |
| `<name>.gif` | 15fps, 1280 wide (`CLIPS_GIF_WIDTH`), its palette made from the clip |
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
- **The window** (`clip.mjs`). 1440×810 CSS px (16:9, a size the app reads well at), drawn at 2× and scaled to
  1920×1080. Light mode, the macOS frame with its traffic lights drawn in, the focus emulated as a window in front has it.
- **Keys** (`keys.mjs`). Pressed as the keyboard sends them (Chromium's own events, so shortcuts and hotkey hints run as
  for a person), and drawn by a small overlay at the bottom-right corner in the app's colours. Only clips have it.
- **The recording** (`record.mjs`). Electron's frame subscription hands over each frame the window draws. Frames come only
  when something changes, and each stands until the next, on the clip's clock. They're scaled to 1920×1080 and piped raw
  to ffmpeg as a lossless master, which `clips.sh` encodes.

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
  await r.stop(4.5)                     // the video ends at 4.5s, its last frame held to then
})
```

- **Every step at a time on the timeline** (`r.at(seconds)`), and after it a `t.until` for what it should do, with a short
  limit. A clip never waits on time it didn't name: what's on screen at 3s is the same every run. A step that runs late
  says so.
- **Loop.** The last frame must be the first. `r.stop` fails the clip if more than 0.1% of the pixels differ
  (`loop: false` to allow it). End where you began: the same panes, the same focus, and nothing moving. A working
  thread's spinner, a caret blinking in a field, or the key overlay still fading all break it. The overlay hides itself
  0.9s after a press, so leave a second after the last key.
- **Keys**: `keys.hold('mod')` / `keys.release('mod')` (⌘ held, for the hints), `keys.press(key, modifiers)` (`mod`,
  `shift`, `alt`, `ctrl`; keys as the DOM names them: `Enter`, `ArrowDown`, `Tab`, `\\`), `keys.type(text, gap)`,
  `keys.show(['⌘', 'K'], seconds)` to draw keys without pressing them. The overlay draws macOS's glyphs anywhere, but
  the app's own hints say Ctrl off a Mac, so record on the Mac.
- **More of the home**: threads and turns in `harbor.mjs` (`THREADS`, `turns`, each turn keyed by its thread's first
  message), the other machines' in `REMOTE_THREADS`. Keep it made up: no real names, projects, emails or hosts.
  Something only one clip needs can be set up in its own body, before `c.record()`.
- **Turns played out on camera**: the home's turns replay at once (`SUPEREGO_REPLAY_SPEED=0`), as the scene is set before
  recording. For a reply streaming in during the clip, the daemon would need its pace per turn. That isn't there yet.

Under Linux without a display, `clips.sh` runs under xvfb on a 3840×2160 screen and draws at 2× with
`force-device-scale-factor`. That's untested, and the app's hints read Ctrl there.
