# Web pages and minimized panes

**A web page:** `<WebView src partition="browser" title sandbox onEvent ref>` shows one as Browser does: a browser tab
on the desktop (own cookies), a frame in a browser (`sandbox` is the frame's); `hasWebViews()` says which.

- `ref`: `go(-1)`, `reload()`, `stop()`, `load(url)`, `focus()`; `run(fn, ...args)` runs a self-contained function in
  the page (`(window, ...args) => …`, only its source goes; on the desktop in the app's own world, framed only on the
  window's origin) and returns its result; `capture(rect)` a PNG of part of the page (not framed). Framed, `go` moves
  among the addresses you sent it to: a frame doesn't say where its own links led.
- `onEvent`: where it is, `state.loading`, `state.progress`, a file it saved, what it was refused, and `state.dialog`
  (`PageDialog`: the page's `alert`, `confirm`, `prompt` or asking to stay, which no native sheet shows on the desktop:
  draw it and answer with `ref.answerDialog(id, { accept, value? })`, or the page waits).
- `onOpenWindow(url)` (API ^5.102): the page opens a web page in a new window (`target="_blank"`). Unset, it opens in
  the user's browser.
- `drivingControls={{ onStop }}` (API ^5.104): on the desktop, Take over and Stop float over the page while the agent
  drives it: the app's own, above the page, and in the window for the keyboard and screen readers. Take over is done for
  you; stop the thread in `onStop`. Leave it unset while the pane says it another way. Framed, there are none.
- `onEvent`'s `access` (API ^5.104): the site the page is on, and whether the agent may use it there.
- Focused, the pane keeps the keyboard until Return (or a click) passes it in; `onWaiting(waiting)` says when, for a
  hint.

**Minimizing a pane** (API ^5.104), in this window alone: `minimizePane({ machine: machine.id, thread: thread.id, pane:
pane.id })` takes it out of the thread's row, still open. `useMinimizedPanes(machine.id, thread.id)` are the ids of those
minimized: draw what stands for yours (a card in `composer.above`), or nothing in the thread leads back to it.
`expandPane(…)`, or the user going to it (`pane.focus`), puts it back with the focus; the agent using it doesn't. Its
component goes, but its `WebView`'s page stays live: `useKeptPage(…)` is that page (`state`, `driving`, `access`,
`drive('take')`), undefined while the window keeps none: one the agent opened out of sight isn't in it until its pane is
drawn. Its `driving` is null when nobody has the page, undefined until that's said.
