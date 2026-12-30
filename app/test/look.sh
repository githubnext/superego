#!/bin/bash
# The window's layout in the states the design covers, screenshotted:
# `test/look.sh <dir> [look|tooltips|focus|focus-mode|panes|panehead|composer|images|big-images|mcp|web|terminal|terminal-machines|toolbar|titlebar|titlebar-fit|titlebar-drag|pins|folds|states|cards|dialogs|machines|lead|lead-looks|lead-close|picker|providers|keptpage|themes|theme-ui|mac-look|claude-agent|antigravity-agent|setup|extensions|phone-look|header|hotkeys|files|github|schedules|processes|home|home-agent|browser-drive|questions|mat|paneheader-fit|bubbles|default-profile|projects|thread-messages|projects-sidebar|draft|cloud|cloud-real|join|canvas|canvas-lines|canvas-big|work-folds|storage|settings-choices|unsaved|mentions|fast-mode|tuning|lead-settings|tiles|snooze|bundle|quiet-failed|unread-pill|skeleton|thread-sheet|folders|pane-target|pane-reveal|pane-kit|pane-resume|decisions|ipad-look|diff-folders|profile-approval]` (look, unless given), each a script of
# that name here:
# - `pane-target`: lines selected in an editor and in Changes as the composer's chip ("why this?"), its card, the
#   message sent with it (the chip under it, what the agent was given printed), a selection whose pane closed (Changes'
#   the target again; that taken off, the closed one's, stale) and one taken off; light and dark (pane-target.mjs).
# - `pane-reveal`: an editor and Changes beside a thread, before and after the agent's reveal in each (pane_act): the
#   test shown in the editor already open, its lines marked, and a hunk of Changes, each with what the agent showed;
#   no pane opened, the keyboard left in the composer, and a reveal refused over unsaved edits; light and dark.
# - `pane-kit`: a folder pane and Processes beside a thread, before and after the agent's acts in each (pane_act): a
#   file deep in the folder revealed (its folders opened, marked), and another process selected, its output followed;
#   each with what the agent showed; no pane opened, the keyboard left in the composer; light and dark (pane-kit.mjs).
# - `pane-resume`: an editor and Changes beside a thread left at line 120 and a hunk on the desktop, reloaded there,
#   then a phone opening the thread at the same line and hunk (a swipe apart) while the desktop stays put, and back at the
#   same text after the file changed, said so; light and dark (the desktop's).
# - `diff-folders`: Changes and a pull request's Files by folder: over the diffs in a narrow pane, beside them in a wide
#   one, checked as they're scrolled, picked from and resized; 10,000 files, their numbers in folders-numbers.json; light and dark.
# - `folders`: ⌘N's Folder listing the folders in the folder typed, and Browse… on a second machine, in the list;
# - `look`: the sidebar shown, dragged and hidden, the thread alone and with panes, details, a phone; ⌘N's dialog, Settings' Appearance, Workspace, Notifications, a machine's Models & Providers, a search and Shortcuts (a clash too);
# - `tooltips`: the window's chrome in light and dark, a title bar button's tooltip with its keycaps, the next along the
#   row shown at once, a detail's (the project's path) and the rail's;
# - `focus`: each region holding the focus;
# - `focus-mode`: focus mode: threads in focus marked, a row's menu, the list narrowed from the sidebar heading's ◎,
#   and a phone's drawer; light and dark;
# - `panes`: a thread's panes scrolled and stacked; Changes from each base, and on a huge diff (10,000 files, a
#   20,000-line file: its numbers in changes-numbers.json); its lines wrapped (Wrap lines), and 2,000 long lines
#   wrapped and scrolled through (their numbers there too);
# - `paneheader-fit`: the pull-request pane's header from roomy to a phone's width, its items giving way to its ···,
#   checked for overlaps, spills and wraps and its title's room, and the ··· open at the narrowest; light and dark.
# - `panehead`: panes' heads (a tab, an editor's bar, the Browser pane's toolbar) at rest and with what's under them scrolled;
# - `composer`: the composer and what's around it;
# - `questions`: what the agent waits on, in the thread: a question with a long context at the end of the transcript and
#   the line above the composer, scrolled up to read it, an option highlighted, then answered; three at once (a form
#   among them), and shown read-only in a pane beside another thread; a form alone; on a phone too; light and dark.
# - `bubbles`: the user's own bubbles: a long thread mention with a skill's chip under it and without, a long URL and a
#   long word; checked that each holds what it draws, wide and on a phone; light and dark.
# - `images`: an agent's images in a thread, the lightbox, a message's own images, on a phone too;
# - `big-images`: what opening a thread with very large pasted screenshots costs (bytes, time to draw, main thread blocked,
#   memory), printed and kept in big-images.json; `SUPEREGO_BIG_IMAGES` names a folder of PNGs to paste instead;
# - `mcp`: Settings → Extensions & MCP → MCP servers, a thread's MCP calls, its chip and details;
# - `web`: Settings → Remote & Access → Web access, pairing and devices and each Tailscale state (a stub `tailscale` on PATH: the machine's
#   own is never touched); serve failing with a long address, on a phone 390 and 430 wide, checked not to spill sideways;
# - `terminal`: the terminal pane, reloaded, and in a browser;
# - `terminal-machines`: terminals on this machine and a second one (reached `via` a command), switched between, two
#   beside one thread and in two windows: each shows its own shell's output only, and its keys go to it only;
# - `toolbar`: the Browser pane's toolbar, a web page's and an HTML file's, with and without history, with its hint;
# - `titlebar`: the title bar, a profile's card, the sidebar's heading;
# - `titlebar-fit`: the title bar from 700 to 1800 wide with few to many things in it, checked for overlaps and wraps,
#   its ··· menu, and a contact sheet;
# - `titlebar-drag`: what drags the window: the title bar's empty room drags and its controls don't, a long thread
#   scrolled to its end, alone, with a pane, the sidebar collapsed, in focus mode, narrow and a phone's; the region painted;
# - `pins`: pinned threads at the top of the sidebar, a row's menu, the rail's dots.
# - `snooze`: a line's Snooze ▸, the title bar's, Pick a time…, ⌘⇧S; a project's "N snoozed", All threads' Snoozed, a
#   snoozed thread shown and one back by itself; light and dark.
# - `folds`: the sidebar with a project and a thread's offshoots folded.
# - `states`: every thread state in the sidebar, the rail, the title bar and ⌘U.
# - `cards`: a thread's card, pointed at in the sidebar (in a worktree, waiting on you, folded) and in the rail.
# - `dialogs`: the palette, ⌘L (archived threads too), the pane picker and ⌘N's fields.
# - `machines`: the sidebar with three machines' projects, each named in its colour; Settings → Manage machines… with two other
#   machines, one behind and needing a service, wide and narrow, a row's menu and its colour's swatches.
# - `lead`: a thread on Superego's Lead profile at work, its lanes, its board (a gate asking, one not asked yet) and its
#   question, light and dark (the public site's hero); a lane's report handled without a word, one line in the thread
#   (opened: `lead-batch`), its report and proof on its board row (`lead-proof`); then seven lanes live at once, at 420px (`lead-board-many`); then
#   a gate asked at length (a long Markdown question, three long options with long descriptions), at 420px, 520px and
#   maximized, folded and opened, each at 4× too, checked that nothing spills or is clipped (`lead-gate-*`), and its
#   card at the end of the lead's thread, the message box left the lead's, answered there (`lead-gate-card`); then
#   lanes on other machines (made up): their machines' chips, one at its tests, one to land, one away (`lead-board-remote`);
#   then the one at its tests stalled: its chip, its menu, and ignored (`lead-stalled`, `lead-stalled-menu`, `lead-stalled-ignored`).
# - `lead-looks`: a lead's decision about something visual: four directions, each its screenshot, an overview and the
#   mockup page, on the board's row, in the lightbox and on its card in the lead's thread; light and dark.
# - `lead-close`: a lead's board as its work ends: the plan whole once its final wave landed, folded to its line under
#   Now, the board the lead opened closed by board_clear with a receipt in the thread, and opened again from it: Now
#   and the last plan's line; light and dark.
# - `decisions`: a project's decisions as the mockup has them: in a lane's thread between its tasks, in the project's
#   conversation, on the board under the lane, in the Decisions pane (rows opened, one pointed at with Change…, changed),
#   the count on the project, Few, a phone; light and dark. `SUPEREGO_MOCKUP=<mockup.html>` puts each beside the mockup's.
# - `lead-settings`: Settings → Agents & Profiles with Lead's Lanes section, and a project's Project settings… with
#   Lanes run as and Stalled after; light and dark.
# - `picker`: Select element in the Browser pane: the page in pick mode, the element picked in its card, its chip in the composer.
# - `keptpage`: an editor and a Browser pane's page scrolled partly under the thread kept in view (a still of it, under the thread),
#   beside it (the page itself, with the focus), maximized, and in front of a stack: the page an inset, rounded sheet in
#   its column.
# - `providers`: Settings → Models & Providers (signed in, added, searched, the add form), Favourite models, Canvas's image models (and adding one; Replicate's field), ⌘N's model menu.
# - `setup`: first-run setup on a fresh home with no model: what it finds (a stand-in Ollama and `claude`), a key's
#   field, a composer's card when sending failed, a model saying hi, Claude Code used.
# - `extensions`: first-run setup's extensions: Core and Full as cards (Claude Agent's switch apart), Full's whole
#   list, GitHub switched off making it Custom, a phone's; Settings → Extensions & MCP from Custom (the changed switch marked) and from Full; light and dark.
# - `claude-agent`: a Claude Agent thread waiting on a permission, its model card, the plan's limit noted, a thread
#   waiting for Claude Code to be signed in, Settings → Agents & Profiles → Claude Agent, and ⌘N's model menu with its group (needs `claude`
#   installed; nothing is signed in or spent).
# - `antigravity-agent`: an Antigravity thread waiting on a permission from the fake `agy acp`, its model card, a thread
#   waiting for `agy` to be signed in, Settings → Agents & Profiles → Antigravity, and ⌘N's model menu with its group;
# - `themes`: code in a message, the editor and the terminal under each built-in family, light and dark, and Settings →
#   Appearance's theme picker.
# - `theme-ui`: the whole window (sidebar, a thread with a task's tool calls and a code block, the Diff pane, the
#   composer) under each built-in family, light and dark, as <family>-<appearance>.png.
# - `mac-look`: the window's macOS look, light and dark: the sidebar open, folded (a narrow window too) and full screen,
#   a menu, and Settings (a narrow window too).
# - `phone-look`: the web build on an iPhone (402×874 at 3×, a finger, its safe areas), paired by Web access: the drawer (a row swiped open; its foot narrowed, to its ···),
#   its search (empty, with matches, with none), a thread, the keyboard up, the thread's menu, New thread, a pane, Settings;
#   the thread as a home-screen web app and in the iPhone app (host-standalone, host-wrapper), its bar padded once in each.
# - `ipad-look`: the web build on an iPad (a finger, its safe areas, 2×) at each iPad size, portrait and landscape, and
#   Split View's ⅔ and ½, then the desktop window at 1280, 1100 and 743: media.ts's three bands (cards, the sidebar's
#   column, the whole desktop); stacked panes, the mini’s sidebar opened and the cards' drawer; dark (ipad-look.mjs).
# - `header`: threads in three projects, one building a page with the page in a Browser pane beside it (the README's
#   header and the site's link preview: ../site/shots.sh).
# - `hotkeys`: the header's scene with the command key held: every control's shortcut at its corner, none overlapping;
#   light and dark.
# - `processes`: a thread woken by its tests done, its build failing and its watcher dying (each report a folded line: a
#   task's, a server's with its Restart; the build's opened; the chip, the row's mark), the Processes pane on the build's
#   output and on a process gone with a restart of the machine, the chip's menu, and a phone's reports, sheet and pane.
# - `files`: a folder pane's New file: the name typed in place, a taken one refused there, the file made open in the
#   editor, light and dark.
# - `unsaved`: a file pane with auto-save off: edits not yet saved (the tab's dot, Save in its header) and closing it
#   asking first; light and dark.
# - `github`: threads' pull requests in every state, from a stand-in `gh` on PATH (the machine's own never runs): the
#   title bar's chip and its menu, a row and its card, the pull-request pane (its header's @ and the mention it puts in
#   the composer) and its Files (a diff with a comment at its line, a folded lockfile, a huge file; a 10,000-file pull
#   request scrolled through, its numbers in github-files-numbers.json), a PR link in a message, notices of failed
#   checks and a review, Settings → Extensions & MCP → GitHub; merged, the notice, chip, menu and pane offering to archive the thread; a
#   worktree's pushed branch with no pull request offering Open pull request; light and dark.
# - `schedules`: a thread's schedules: the agent's `schedule` row with its next times, the clock chip and its popover, the
#   sidebar's clock, a firing, a run that went late while Superego wasn't running, a schedule that runs a command (its
#   row, its form, its failing run waking the agent), and the phone's sheet; the long case (a long `until`, a long
#   command and label) on one line each, wide, narrow, on a phone and opened; light and dark.
# - `browser-drive`: the agent using a Browser pane's page on a dev server: its steps as rows (a crop, a screenshot),
#   the bar under the page as it asks, the page taken over by a click, minimized, and a run's steps as a filmstrip; then the
#   ask before it uses a site beyond this computer, in the thread with a question of the agent's (on a phone too), a
#   confirm there it answers, and one the user answers by hand, drawn
#   in the pane over the page; a page framing another site's (allowed) read and clicked into; last, the page used out of
#   sight while the user is on another thread (its thread's row says so), and the same page back in its pane after;
#   light and dark.
# - `mat`: the mat beside a thread with no pane open: its changes, a dev server's page and a pull request each leading
#   it in turn, a thread with nothing of its own (and the ask in its composer), a window too narrow for it, the sidebar
#   hidden, the mat bare past a pane in a wide window, and the mat hidden from its corner; light and dark.
# - `home-agent`: Superego's page where this machine's Model is Antigravity's: Home with the agent's own model gone and
#   replaced, its menu of models to ask Superego on,
#   Ask Superego once one's picked, and Settings → Models & Providers; light and dark.
# - `home`: Home, the main area with no thread shown: calm on a fresh home, then with what runs next and a worktree
#   left with uncommitted changes.
# - `thread-messages`: messages from other threads folded to a line each: a lead's reports from the threads it started
#   (one opened), and a lane's brief whole with the lead's message to it folded; light and dark.
# - `default-profile`: Settings → Agents & Profiles with your default picked, New thread on it, a folder's heading's right-click
#   making it a project and picking its own, and New thread there; light and dark.
# - `projects`: the sidebar's headings with each kind of project icon (an image, an emoji, a named icon, a folder's), and
#   New project from a folder's Make it a project: an icon named, a name Phosphor lacks, an emoji; light and dark.
# - `projects-sidebar`: the sidebar before any project (the folders used; Superego and Settings at its foot), then six
#   projects and their conversations (needs you, lanes working, unread, quiet, not started): the window with Hamster Farm's
#   conversation and board open, the sidebar alone (three threads pinned above the projects, Field notes idle at the
#   bottom, dimmed; lanes under their conversations, however deep, one on workbox under this computer's, one in a
#   folder of no project), a project on two machines open (`several`), that lane shown, its title bar naming its lead
#   (`remote-lane`), a thread's right-click (`thread-menu`), a project's with Start on ▸ open (`menu`), the keyboard in
#   it (`keyboard`), a conversation's lanes folded (`lead-folded`), two folded (`folded`), a project pinned
#   (`pinned-project`), focused on one (`focused`), workbox gone (its conversation muted, a project only there greyed
#   in its place, its pinned thread muted: `offline`), on a phone, workbox there too (`phone`, `phone-end`), Superego's
#   row pressed (`superego`) and Settings beside it (`settings`); light and dark (projects-sidebar.mjs).
# - `bundle`: threads held in the sidebar: one shown, two and five held as the bundle on the mat, Snooze all's choices,
#   and archived with Undo; light and dark (bundle.mjs).
# - `draft`: a project's empty conversation ("Message Hamster Farm…"), its machine, model and thinking beside Attach (no
#   profile) and its openers under the composer (`suggestions.opening` stubbed), the machine's menu (workbox has a folder
#   of it too) and the model's open, and the sidebar collapsed beside it; light and dark (draft.mjs).
# - `join`: New project on a folder whose repository is a project already (Add to …, or a separate project), then one
#   whose repository is two projects, picked between; light and dark (join.mjs).
# - `canvas`: the Canvas pane an agent's round of five pages and a merge round opened, its notes and frames checked in
#   view; opened again on a kept view that shows none of them, fitted again; the merge round's note (a long read, a
#   wide table) at 40% and 25%, read in full in the drawer (a wide pane; words of it picked and commented on) and over
#   the board (a narrow one); a pen stroke at 100% and 400%, checked thin; "Generate more…" on Pages and on Images with
#   no key; the tools with their keys; a prompt made with Nano Banana and no Gemini key, and its model menu; a picture dragged over the board (its drop zone) and dropped; Send's box for a note to go with the marks (canvas.mjs).
# - `canvas-lines`: the lines between what was made from what: a brief, two pages, two made from both, one from the
#   second and three variants of it, with notes, in rows, moved beside what they're made from, dragged up, and dragged
#   left of and above them; checked that no line passes through a frame, a prompt, a note or a head; then a prompt from
#   both pages (kept with why it couldn't run, no key here), zoomed to (a wheel's pan carrying on over its field being
#   edited, a wheel begun on the field scrolling it), and duplicated, and another from two variants:
#   the busy board; a variant dragged out of its row, nothing else on the board moved; then snapped in line with
#   another, its guides drawn mid-drag, and Show grid and Snap off; closer, about the first round (canvas-lines.mjs).
# - `canvas-big`: what fifty 6000×4000 photos on a canvas cost: time to draw, frame times zooming and panning,
#   pixels decoded and memory (canvas-big.json), as canvas-big.mjs says.
# - `work-folds`: a thread's task group, its fold's chevron after its title on its line (nothing in the gutter), at a
#   normal width and a narrow one, closed and opened; folded by a click and by Enter and Space (work-folds.mjs).
# - `quiet-failed`: Quiet detail on a turn whose commands failed: the failed calls in the fold, counted on its line, the
#   answer outside; light and dark, then opened (quiet-failed.mjs).
# - `storage`: Settings → Remote & Access → Storage: what the data folder holds, a worktree with uncommitted changes'
#   removal confirmed, and what a cleanup freed; light and dark (storage.mjs).
# - `settings-choices`: Settings' choices spelled out: Workspace's Panes and Group changes by intent as drawn cards, Remote
#   & Access's Serve the app as radios, wide and on a phone's width; light and dark (settings-choices.mjs).
# - `mentions`: the @ menu's threads: a project's conversation by its project's name and its own title, lanes, another
#   machine's threads, a row for the rest; found by project, machine and title; light and dark (mentions.mjs).
# - `tuning`: an agent asking to dial in a release card's look with the real blocks: three looks as tiles side by side, three
#   lengths against a live preview (dragged and keyed), lengths, a colour, a switch and a choice moved and held for the
#   original, each answered compactly in the transcript; light and dark (tuning.mjs).
# - `tiles`: options as tiles side by side, each a page drawn 300px wide, in a wide window, a narrower one, a phone's
#   width and a pane: breaking into rows rather than squeezing their pages; light and dark (tiles.mjs).
# - `unread-pill`: a phone's count of unread threads elsewhere, at the composer footer's right end, with the thread's suggestions
#   over the box, without, with the agent working (after Queue and Stop), then tapped; light and dark (unread-pill.mjs).
# - `skeleton`: the window before its app has loaded: index.html's skeleton, the app drawn at the same size, and the two
#   laid over each other, the sidebar at its default width, wider and collapsed, and a phone's; checked that the app's
#   side, sheet, title and composer land on the skeleton's; light and dark (skeleton.mjs).
# - `thread-sheet`: a phone's thread sheet (390 wide) on a lead lane with a parent, a pull request and a cost, at its top
#   and its end, and the pull request's page; light and dark (thread-sheet.mjs).
# - `fast-mode`: Settings → Models & Providers' Model section with Fast mode on: shown with an OpenAI model, not with an
#   Anthropic one; light and dark (fast-mode.mjs).
# - `profile-approval`: an agent's `superego profile allow` asking in its thread, a file of the profile opened, on a
#   phone's width, then allowed and the agent told; light and dark (profile-approval.mjs).
# - `cloud`: threads on VMs of their own, as the window draws what this computer's daemon says of them (its answers made up
#   on their way to the window: no VM is): New cloud VM in a draft's machine menu, one place and two, picked, its models, and
#   in New thread; a start at work, its log, failed, and asking for a model; a thread asleep, waking with a message held,
#   refused one; archiving, asked over the window, failed, done; Keep this VM; a phone and its drawer; light and dark
#   (cloud.mjs).
# - `cloud-real`: the same for real, the VMs apart (daemons of their own here, reached over a stand-in ssh): started, asleep,
#   a pane picked there (its menu, why it couldn't be woken, waking, opened), woken by writing, archived, one started over asleep, one kept; one left open here and in a browser (its terminal too)
#   while its VM sleeps and wakes and this computer's daemon restarts; checked that the transcript stays, each message
#   arrives once and no stopped machine is reached for
#   (cloud-real.mjs, showcase/cloud-setup.mjs).
set -e
cd "$(dirname "$0")/.."
# A heavy check: it waits for a slot (../scripts/check.ts), is stopped after 8 minutes (SUPEREGO_SHOWCASE_TIMEOUT, in
# seconds), and builds the app first if its sources changed.
[ "$SUPEREGO_CHECK_COMMAND" = test/look.sh ] || exec node ../scripts/check.ts --timeout SUPEREGO_SHOWCASE_TIMEOUT=480 test/look.sh "$@"
# A Linux box without a display (a server, CI): under a virtual one, once it has its slot.
if [ "$(uname)" = Linux ] && [ -z "$DISPLAY" ] && [ -z "$WAYLAND_DISPLAY" ] && [ -z "$SUPEREGO_XVFB" ]; then
  command -v xvfb-run >/dev/null || { echo "look: no display, and no xvfb-run to make one" >&2; exit 1; }
  # Its windows shown there (harness.mjs): a hidden one on X has nothing drawn to capture.
  exec env SUPEREGO_XVFB=1 SUPEREGO_XVFB_SHOW=1 xvfb-run -a bash "$0" "$@"
fi
node scripts/build.ts
OUT="$(cd "$(dirname "${1:?usage: look.sh <dir> [look|tooltips|focus|focus-mode|panes|panehead|composer|images|big-images|mcp|web|terminal|terminal-machines|toolbar|titlebar|titlebar-fit|titlebar-drag|pins|folds|states|cards|dialogs|machines|lead|lead-looks|lead-close|picker|providers|keptpage|themes|theme-ui|mac-look|claude-agent|antigravity-agent|setup|extensions|phone-look|header|hotkeys|files|github|schedules|processes|home|home-agent|browser-drive|questions|mat|paneheader-fit|bubbles|default-profile|projects|thread-messages|projects-sidebar|draft|join|canvas|canvas-lines|canvas-big|work-folds|storage|settings-choices|unsaved|mentions|fast-mode|tuning|lead-settings|tiles|snooze|bundle|quiet-failed|unread-pill|skeleton|thread-sheet|folders|pane-target|pane-reveal|pane-kit|pane-resume|decisions|ipad-look|diff-folders|profile-approval]}")" && pwd)/$(basename "$1")"
mkdir -p "$OUT"
unset ANTHROPIC_API_KEY ANTHROPIC_OAUTH_TOKEN OPENAI_API_KEY GEMINI_API_KEY OPENROUTER_API_KEY REPLICATE_API_TOKEN
export SUPEREGO_HOME="$(mktemp -d)" SUPEREGO_HEADLESS=1 SUPEREGO_SHOWCASE_OUT="$OUT" SUPEREGO_REPLAY_SPEED=0 TZ=Europe/Copenhagen
export SUPEREGO_SHOWCASE_PROJECT="$SUPEREGO_HOME/hamster-farm"
node test/showcase/setup.mjs "$SUPEREGO_SHOWCASE_PROJECT" "$SUPEREGO_HOME/turns.jsonl"
(cd "$SUPEREGO_SHOWCASE_PROJECT" && git init -q && git add -A && git -c user.name=x -c user.email=x@x commit -qm init)
export SUPEREGO_MODEL="replay:$SUPEREGO_HOME/turns.jsonl"
# `mcp`: this machine's MCP servers in each state, one of them real, and a thread calling its tools.
if [ "$2" = mcp ]; then
  node test/showcase/mcp-setup.mjs "$SUPEREGO_HOME" "$SUPEREGO_HOME/mcp-turns.jsonl"
  export SUPEREGO_MODEL="replay:$SUPEREGO_HOME/mcp-turns.jsonl"
fi
# `quiet-failed`: a turn whose commands fail, then its answer.
if [ "$2" = quiet-failed ]; then
  node test/showcase/quiet-failed-setup.mjs "$SUPEREGO_HOME/quiet-failed-turns.jsonl"
  export SUPEREGO_MODEL="replay:$SUPEREGO_HOME/quiet-failed-turns.jsonl"
fi
# `themes`: an answer with code and a diff in it.
if [ "$2" = themes ]; then
  node test/showcase/themes-setup.mjs "$SUPEREGO_HOME/themes-turns.jsonl"
  export SUPEREGO_MODEL="replay:$SUPEREGO_HOME/themes-turns.jsonl"
fi
# `claude-agent`: a Claude Agent thread on this machine's own `claude` (a wrapper pointing it at the scene's stand-in
# for the Messages API, in a config folder of its own), with a profile that picks it.
if [ "$2" = claude-agent ]; then
  CLAUDE="$(command -v claude || true)"
  [ -n "$CLAUDE" ] || { echo "look.sh claude-agent: needs claude (Claude Code) installed" >&2; exit 1; }
  mkdir -p "$SUPEREGO_HOME/bin" "$SUPEREGO_HOME/profiles/claude"
  # Its sign-in, as Settings tells it, a plan's (it's the stand-in's API key that really answers); signed out while
  # $SUPEREGO_HOME/claude-signed-out is there. What $SUPEREGO_HOME/claude-inject holds goes out after Claude Code's next
  # `system:init` (the plan's limits, which Claude Code reports only on a plan's sign-in). What Claude Code says is kept in
  # $SUPEREGO_HOME/claude-stream.jsonl, for when the scene fails.
  cat > "$SUPEREGO_HOME/bin/claude" <<EOF
#!/bin/bash
if [ -f "$SUPEREGO_HOME/claude-signed-out" ]; then
  [ "\$1 \$2" = "auth status" ] && { echo '{"loggedIn":false,"authMethod":"none"}'; exit 0; }
  exec env ANTHROPIC_BASE_URL="\$(cat "$SUPEREGO_HOME/claude-mock-url")" CLAUDE_CONFIG_DIR="$SUPEREGO_HOME/claude-config" CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1 "$CLAUDE" "\$@"
fi
[ "\$1 \$2" = "auth status" ] && { echo '{"loggedIn":true,"authMethod":"claude.ai","subscriptionType":"max"}'; exit 0; }
env ANTHROPIC_BASE_URL="\$(cat "$SUPEREGO_HOME/claude-mock-url")" ANTHROPIC_API_KEY=sk-ant-api03-look CLAUDE_CONFIG_DIR="$SUPEREGO_HOME/claude-config" CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1 "$CLAUDE" "\$@" | tee -a "$SUPEREGO_HOME/claude-stream.jsonl" | "$(command -v node)" "$PWD/../extensions/claude-agent/test/inject.mjs" "$SUPEREGO_HOME/claude-inject"
EOF
  chmod +x "$SUPEREGO_HOME/bin/claude"
  # Asking before tools run, as `default` does: Auto (the default) asks Anthropic's servers instead, which the stand-in
  # can't answer, and refuses the call without asking the user.
  echo "export default { agent: 'claude-agent', claudeAgent: { permissionMode: 'default' } }" > "$SUPEREGO_HOME/profiles/claude/profile.ts"
  export SUPEREGO_CLAUDE="$SUPEREGO_HOME/bin/claude"
  # What's always allowed, as Settings lists it to revoke.
  mkdir -p "$SUPEREGO_HOME/extensions/claude-agent"
  echo '{"/Users/me/code/hamster-farm":["Bash(npm run lint:*)","WebFetch(domain:nodejs.org)"],"/Users/me/code/site":["Edit"]}' > "$SUPEREGO_HOME/extensions/claude-agent/always-allowed.json"
fi
# `antigravity-agent`, `home-agent`: Antigravity on the fake ACP server (`extensions/antigravity-agent/test/fake-agy.mjs`).
if [ "$2" = antigravity-agent ] || [ "$2" = home-agent ]; then
  mkdir -p "$SUPEREGO_HOME/bin" "$SUPEREGO_HOME/profiles/antigravity" "$SUPEREGO_HOME/fake-agy"
  printf 'ok\n' > "$SUPEREGO_HOME/fake-agy/signed-in"
  cat > "$SUPEREGO_HOME/bin/agy" <<EOF
#!/bin/bash
exec "$(command -v node)" "$PWD/../extensions/antigravity-agent/test/fake-agy.mjs" "\$@"
EOF
  chmod +x "$SUPEREGO_HOME/bin/agy"
  echo "export default { agent: 'antigravity-agent', antigravityAgent: { mode: 'default' } }" > "$SUPEREGO_HOME/profiles/antigravity/profile.ts"
  export FAKE_AGY_DIR="$SUPEREGO_HOME/fake-agy"
  export SUPEREGO_AGY="$SUPEREGO_HOME/bin/agy"
fi
# `home-agent`: the Superego agent's saved model, one this machine no longer has.
[ "$2" = home-agent ] && echo '{"agent.superego":"anthropic/claude-gone"}' > "$SUPEREGO_HOME/settings.json"
# `lead`: its scene's turns (Lead itself is the app's own).
if [ "$2" = lead ]; then
  node test/showcase/lead.mjs "$SUPEREGO_HOME/lead-turns.jsonl"
  export SUPEREGO_MODEL="replay:$SUPEREGO_HOME/lead-turns.jsonl"
fi
if [ "$2" = lead-close ]; then
  node test/showcase/lead-close.mjs "$SUPEREGO_HOME/lead-close-turns.jsonl"
  export SUPEREGO_MODEL="replay:$SUPEREGO_HOME/lead-close-turns.jsonl"
fi
if [ "$2" = lead-looks ]; then
  node test/showcase/lead-looks.mjs "$SUPEREGO_HOME/lead-looks-turns.jsonl"
  export SUPEREGO_MODEL="replay:$SUPEREGO_HOME/lead-looks-turns.jsonl"
fi
# `projects-sidebar`: the lead scene's turns, and the other projects' leads'.
if [ "$2" = decisions ]; then
  node test/showcase/decisions.mjs "$SUPEREGO_HOME/decisions-turns.jsonl"
  export SUPEREGO_MODEL="replay:$SUPEREGO_HOME/decisions-turns.jsonl"
fi
if [ "$2" = projects-sidebar ]; then
  node test/showcase/projects-sidebar.mjs "$SUPEREGO_HOME/projects-sidebar-turns.jsonl"
  export SUPEREGO_MODEL="replay:$SUPEREGO_HOME/projects-sidebar-turns.jsonl"
fi
# `processes`: the project's scripts, a process an earlier daemon left (lost as this one starts), the thread's turns;
# zsh without the user's own startup files, so what a process prints is the scene's.
if [ "$2" = processes ]; then
  node test/showcase/processes-setup.mjs "$SUPEREGO_HOME" "$SUPEREGO_SHOWCASE_PROJECT" "$SUPEREGO_HOME/processes-turns.jsonl"
  export SUPEREGO_MODEL="replay:$SUPEREGO_HOME/processes-turns.jsonl"
  mkdir -p "$SUPEREGO_HOME/zdot"
  [ -x /bin/zsh ] && export SHELL=/bin/zsh ZDOTDIR="$SUPEREGO_HOME/zdot"
fi
# `panes` and `diff-folders`: a repository with a huge diff, for Changes.
if [ "$2" = panes ] || [ "$2" = diff-folders ]; then
  node test/showcase/changes-setup.mjs "$SUPEREGO_HOME/huge" "$SUPEREGO_HOME/long"
fi
# `browser-drive`: its scene's turns.
if [ "$2" = browser-drive ]; then
  node test/showcase/browser-drive-setup.mjs "$SUPEREGO_HOME/browser-drive-turns.jsonl"
  export SUPEREGO_MODEL="replay:$SUPEREGO_HOME/browser-drive-turns.jsonl"
fi
# `header` (and `hotkeys`, over the same scene): its scene's turns.
if [ "$2" = header ] || [ "$2" = hotkeys ]; then
  node test/showcase/header.mjs "$SUPEREGO_HOME/header-turns.jsonl"
  export SUPEREGO_MODEL="replay:$SUPEREGO_HOME/header-turns.jsonl"
fi
# `github`: a stand-in gh, first on PATH (run-app.sh keeps the login shell's PATH out; we leave system dirs alone in
# case /usr/bin/gh is installed), its world, and the scene's turns.
# `mat`, `paneheader-fit`, `thread-sheet` and `diff-folders` take the stand-in gh alone, for its pull requests, and keep the showcase's turns.
if [ "$2" = github ] || [ "$2" = mat ] || [ "$2" = paneheader-fit ] || [ "$2" = thread-sheet ] || [ "$2" = diff-folders ]; then
  node test/showcase/github-setup.mjs "$SUPEREGO_HOME" "$SUPEREGO_HOME/github-turns.jsonl"
  [ "$2" = github ] && export SUPEREGO_MODEL="replay:$SUPEREGO_HOME/github-turns.jsonl"
  export PATH="$SUPEREGO_HOME/gh/bin:$(printf %s "$PATH" | tr ':' '\n' | while read -r d; do
    case "$d" in (/bin|/usr/bin|/sbin|/usr/sbin) printf '%s:' "$d" ;; (*) [ -e "$d/gh" ] || printf '%s:' "$d" ;; esac
  done)"
fi
# `canvas`, `canvas-lines`: their scenes' turns.
if [ "$2" = canvas ]; then
  node test/showcase/canvas-setup.mjs "$SUPEREGO_HOME/canvas-turns.jsonl"
  export SUPEREGO_MODEL="replay:$SUPEREGO_HOME/canvas-turns.jsonl"
fi
if [ "$2" = canvas-lines ]; then
  node test/showcase/canvas-lines-setup.mjs "$SUPEREGO_HOME/canvas-lines-turns.jsonl"
  export SUPEREGO_MODEL="replay:$SUPEREGO_HOME/canvas-lines-turns.jsonl"
fi
# `cloud-real`: its machines, their stand-in ssh first on PATH, and the extension that makes them.
if [ "$2" = cloud-real ]; then
  node test/showcase/cloud-setup.mjs "$SUPEREGO_HOME"
  export PATH="$SUPEREGO_HOME/bin:$PATH"
fi
# `schedules`: its scene's turns.
if [ "$2" = schedules ]; then
  node test/showcase/schedules-setup.mjs "$SUPEREGO_HOME/schedules-turns.jsonl"
  export SUPEREGO_MODEL="replay:$SUPEREGO_HOME/schedules-turns.jsonl"
fi
# Skills of its own (shown in the Skills data view), not this machine's ~/.agents.
export SUPEREGO_AGENTS="$SUPEREGO_HOME/agents"
for skill in commit:'Write commit messages in the house style.' release:'Cut a release and write its notes.' review:'Review a change for bugs and missing tests.'; do
  mkdir -p "$SUPEREGO_AGENTS/skills/${skill%%:*}"
  printf -- '---\nname: %s\ndescription: %s\n---\n\nDo it.\n' "${skill%%:*}" "${skill#*:}" > "$SUPEREGO_AGENTS/skills/${skill%%:*}/SKILL.md"
done
if [ "$2" = web ]; then
  export SUPEREGO_TAILSCALE_SKIP_PROBE=1
  mkdir -p "$SUPEREGO_HOME/bin"
  cp test/showcase/tailscale.sh "$SUPEREGO_HOME/bin/tailscale"
  chmod +x "$SUPEREGO_HOME/bin/tailscale"
  # Only the stub: no folder with a real one stays on PATH (web.mjs takes the stub away to show "not installed"). A
  # folder holding one (/usr/bin, where a Linux package puts it) is stood in for by a copy of it in links, all but
  # tailscale, so rm, ps and the rest stay.
  n=0
  export PATH="$SUPEREGO_HOME/bin:$(printf %s "$PATH" | tr ':' '\n' | while read -r d; do
    if [ -e "$d/tailscale" ]; then
      n=$((n + 1)) && mkdir -p "$SUPEREGO_HOME/path/$n"
      ln -s "$d"/* "$SUPEREGO_HOME/path/$n/" && rm "$SUPEREGO_HOME/path/$n/tailscale"
      printf '%s:' "$SUPEREGO_HOME/path/$n"
    else printf '%s:' "$d"; fi
  done)"
fi
. test/run-app.sh
cleanup() {
  stop_started
  rm -rf "$SUPEREGO_HOME"
}
trap cleanup EXIT
run_app node_modules/.bin/electron "test/${2:-look}.mjs"
