# Changelog

## Unreleased

- Decisions, notices and alerts in threads now share a light tint without a left border, with buttons below the text.
- Lead keeps finished work on the board for review and follow-ups until you ask to clear it or Lead plans unrelated work.
- The Superego agent's threads show under its row in the sidebar, as a project's do, and ⌘⇧[ and ⌘⇧] step through them in the order shown.
- Lead pushes when you ask it to ("push", "ship") without asking you again.
- A browser run's filmstrip stays scrolled to its newest step as steps arrive, unless you scroll back.
- `/reload` in a thread's composer loads its profile and extensions again, as `superego extension reload` does.
- On a phone, the thread and its panes are cards on the grey ground, as on the desktop: swipe between them, the next one's edge peeking in, the composer inside the thread's. The bar's buttons are quiet, its right one opens a pane (New thread is in the drawer's head), and the tabs under it are the desktop's.
- A message one thread sends another at work (Lead's lane_send, a reply from Lead's board, thread_send) goes in after its current step, as your own steer does, rather than waiting for its turn to end; one waiting on your answer takes it in once you've answered. lane_send's `replace` and lane_drop_note are gone: a note is held only while Lead is paused or its one slot is taken.
- Settings → Image compression is built in: large images go to the model as smaller copies (a screenshot as a JPEG), off unless turned on. Your settings from the image-compression extension carry over, and that extension, now left out, can be removed.
- Archiving a cloud VM’s thread just as the VM falls asleep no longer tries to wake it twice.
- A menu you open right after closing, opening or switching panes keeps the keyboard.
- An agent's `git add` or commit no longer fails now and then because Superego was reading the same checkout.
- Archiving a thread whose cloud VM sleeps no longer wakes the VM first, where it's certain nothing on it would be lost: its branches came here as it went to sleep. It's woken as before to commit files, or when it ran since. Extensions: API 5.98 (`pack` and `slept` in `superego.machines.own`).
- Decisions: agents put a project's staying, defining decisions on record (a product decision, or a rule that has to hold for a reason; never an implementation detail like which port the dev server runs on), each a small card with a number (D9) in the thread as it's made, and listed under Direction on Lead's board, new ones marked. Smaller choices stay in the thread's words. Press the number to point at it in your message, or Change… to say what to do instead: the old one stays, crossed out, pointing at yours. New agents in the project are told what stands, Lead's lanes on other machines too.
- A question waiting on you is never a decision: it becomes one, numbered, only once you answer it, and only if it asked for a defining decision, never a go-ahead like "Land it now?". A project's row counts what waits on you ("2 for you"); pressed, it goes where that's answered: the conversation with the board in front, or the thread that asks.
- A machine keeps the decisions of its own threads: the same project worked on from two has a list on each, and a lane on another machine names what it decided in its report, for Lead to record here what you should know.
- `superego do decisions.list` lists a project's decisions: `--show changed`, `unseen` or `unopened` for how well they fit.
- Extensions: API 5.99 has a project's decisions as `Decision`, `projects.onChange`, a `key` that has `threads.send` and `notice` say one thing once (`threads.sent` tells), a message's `requestId` in `beforeSend` and `threads.message` for what the one sent under it says, the `project.badge` and `board.section` slots, and `words` on a composer chip.
- A thread whose machine sleeps lists its panes as awake: picking one wakes the machine, says so where the pane will be, and opens it once it's up.
- Nothing of your computer's ssh goes to a cloud VM with Superego's connections to it (your ssh agent, X11, ports), even where your ssh config forwards it everywhere.
- Extensions: API 5.97 lets one that makes machines answer what a process on one asks of your computer (`superego ask-home` there, `asked` in `superego.machines.own`): only that machine, over the link there is, small, and never logged. `superego.secrets.set` keeps a secret an extension was given itself, and the `project.settings` slot adds rows to a project's settings.
- Machines an extension makes (a cloud VM) may sleep: this computer's daemon alone reaches them, for the app, the browser and `superego`; asleep, their threads are read from copies here and writing in one wakes it, each message sent once. Out of reach (its provider is down), they are read and written to the same way, and what you wrote goes once it's back. Their terminals, localhost pages, driven pages and panes go through it too. `superego machines` lists them, `machines wake` wakes one and `machines rm` puts one away.
- Lead runs lanes on a cloud machine you keep, as on any other you reach; asleep, it asks you to wake it, and where a project's lanes are set to run there its board has Wake.
- Extensions: `secrets.move` (API 5.96) puts a secret of an extension's under another of its keys, so the user isn't asked for it again.
- Extensions: one that owns machines (`superego.machines.own`) has its UI drawn in their threads too, from this computer (API 5.96).
- After a machine's connection drops for a moment, its agent still knows which panes you have open beside the thread.
- A message whose answer never came (the link dropped, the app closed as it was sent) stays at the end of its thread, to send again (never delivered twice), take back or dismiss, each by itself; so does a thread asked for, in New thread or its draft. Files attached to a message, or in New thread, survive a reload, as its words do.
- Web access over plain HTTP from another computer: an element picked in a page goes in the composer, and GitHub's asks to the agent are sent, instead of failing.
- In a browser, a terminal beside a thread on another machine works too, through the machine serving the page.
- The window is ready for machines that sleep and places to start a thread: threads there stay listed and readable, writing wakes the machine (so do `/clear`, `/compact` and handing one off), and a start, an archive or a deletion says how it goes at the thread's end. Nothing offers one yet.
- `superego do thread.start`, `thread.replace` and `thread.handoff` take a `requestId`: asked again with the same one (a lost connection, a restart), you get the thread made the first time, its first message sent once.
- Extensions: API 5.96 lets one offer a place to start a thread and own the machines it makes there (`superego.place`, `superego.machines.own`): the thread is there at once and moves to the machine once it's ready, and archiving it brings its branches and conversation to this computer before the machine is deleted.
- `superego project path add <dir> -m <machine>` adds this computer's project on another machine again, instead of refusing with "project.records can't be run from cli".
- Lead's board: the plan's title and summary have room above them (under a held note, say) and below, where the rows scroll.
- The agent knows which panes are open beside its thread (sent with your messages, and its new `pane_list` tool), from what they are, never what they show; and lines you select in an editor or Changes go with your next message as a chip in the composer, so "why this?" needs no file named: take it off with ×, and it says Stale once its pane closes or the diff changes under it. Extensions: a pane kind described as `{ about, shares, private }`, and `OutgoingMessage.view`.
- The agent opening a pane you already have open no longer moves it (the line, the process selected): only its pane_act does, refused while you type or over unsaved edits; a thread's shell reads and acts in its own thread's panes alone; a long pane read is cut short, said, rather than lost.
- With two desktop windows open, the agent's reads and reveals go to the one you're in and happen once; a slow reveal (a big diff, another file) is no longer reported as not done, and Changes on your phone comes back at the line you left on the desktop.
- The agent can read a folder pane and the Processes pane too, and show you a file in the folder's tree (its folders opened, marked, with Back) or select a process and follow its output, without taking your keyboard; opening Processes for another process keeps the one pane. Browser and Terminal panes say what reads them instead (the browser tools; a terminal's output stays yours). Extensions: a pane kind's `instead` (API 5.94), and `checkPaneKind`, `askPane` and `paneKindProblems` in `superego/testing` to check a kind against what it declares.
- An editor, Changes or a thread beside yours comes back where you left it on any device: reload, or pick the thread up on the web or your phone, and it's at the same line, hunk or message (found again by its text when the file changed, and said so); a window you're using never jumps when another device scrolls, swipes or comes back from sleep, and a closed pane stays closed. The agent's reads and reveals go to the window you're in. Extensions keep their own panes' place with `usePaneResume` (extension API 5.95).
- The agent can read what an editor or Changes beside its thread shows (`pane_read`) and show you a place in it (`pane_act` reveal: lines, another file in the same editor, or a hunk), marked, with Back, in the pane you already have open: it never takes your keyboard or opens another, and it's refused, and says so, over unsaved edits, while you're working in the pane, when what it read has changed, or for another thread's pane. Opening a file that's already open keeps its pane. ⌘⌥G goes to a line in an editor, ⌥↓ ⌥↑ to the next and previous change in Changes. Extensions: a pane kind's `key`, `read` and `acts` (with `api: '^5.93'`), `usePaneActs` and `PaneMoved`, and the `pane.act` action.
- The agent knows which panes are open beside its thread (sent with a message when they've changed, and its new `pane_list` tool), from what they are, never what they show; and lines you select in an editor or Changes go with your next message as a chip in the composer, so "why this?" needs no file named: take it off with × (another pane's selection takes its place), it says Stale once its pane closes or the lines change under it (the agent's edit doesn't make it new), and it comes back with a message you take back to edit or a stop gives back. Extensions: a pane kind described as `{ about, shares, private }` (with `api: '^5.92'`), and `OutgoingMessage.view`.
- Lead's board follows a lane's pull request or Reforge Change on its row (draft or open, checks, review verdict; its name opens it beside), and a lane bound to one lands only when its own work merges into its base (the repository's default branch unless the plan names another), squash merges too, instead of by Land, archived or not; Lead keeps such a lane until it merges. In the board's ··· → Pushing and keys you can let Lead publish and update its review branches on one remote without asking each time, pinned to the URL it pushes to then: a remote pointed elsewhere since takes it back until you grant it again.
- GitHub: a thread's branch no longer picks up a pull request opened before the thread started, from an earlier branch of the same name.
- Lead's board: every row's text starts in one column, history and Now included, and every row's title is the same size.
- Claude Opus 5.6 and Sonnet 5.6 are available with an Anthropic key.
- New Anthropic sign-ins default to Claude Opus 5.6, with Sonnet 5.6 next.
- A double-click anywhere on a pane's header maximizes or restores it, not only on its title; its buttons keep their own.
- An HTML file named in a thread opens as a page in a Browser pane, with a button beside the link to open its source in the editor instead; so does any file that opens in a pane of its own kind. Extensions: `LinkWhere.openFile`'s `source` and `sourceKind`.
- Quitting the app no longer leaves a `layout.json.<pid>.tmp` file in the data folder; those already there are removed as it starts.
- New thread and New project's Folder lists the folders on the machine picked as you type a path (Tab or ⏎ goes into one), and Browse… works on another machine too, in that list; the `file.folders` action lists a folder's folders.
- A thread started by one that isn't a lead (Ego's, a plain thread's) no longer says "Can't tell whether it's landed: No Lead thread …" above its composer.
- Canvas's image models are brought up to date: GPT Image 2.6 Sunburst and Flare are recommended for an OpenAI key (GPT Image 2 stays for a ChatGPT plan), OpenRouter's FLUX 3.1 and GPT Image 2.6 Sunburst, Replicate's FLUX 3.1 and Nano Banana 3 (with Nano Banana Pro and 2.1, and GPT Image 2.6 with its quality, added); Replicate's Imagen 4 and models their providers shut down (GPT Image 1, the Nano Banana previews) move to their successors.
- A shortcut set with ⌥ on a Mac records the key pressed (⌘⌃⌥P), not the character ⌥ types with it (⌘⌃⌥π), and ⌥ with a letter that starts an accent (⌥E) can be a shortcut.
- Lead's board, empty, is its Now line alone with the last plan as a line under it (what landed, and pushed where a push gate passed); a plan whose final wave landed folds to that line, and the board the lead opened closes once it's empty again, leaving a line in the thread that opens it.
- The desktop sidebar draws each project's threads as a tree under its row, with guide lines, as the phone's drawer does (a lead's lanes a level deeper, under its title); the Threads word over a project's other threads is gone.
- The Lead profile asks you only what's yours to decide (a list in its instructions), and each decision says what changes, what's settled and how it was reviewed, with screenshots of the UI before and after, or a diagram of what changed.
- On a phone, the Projects drawer draws each project's threads as a tree under its row, with guide lines (a lead's lanes a level deeper, under its title), every thread's line 36 high as Schedules and Settings are, and the selected row a fill instead of a card.
- In a browser on Web access and in the iPhone app, Allow on another machine's profile or extension UI works (it failed with "profile.allowUi is part of the desktop app"), kept by the serving machine for that paired device; a thread or pane waiting on such UI says so there, with Allow.
- On an iPhone's home screen, the page's root attribute for the status bar's blur is `data-status-blur`, named for what it does; it was `data-ios-standalone`.
- The iPhone app fills the screen and opens straight into its one Web access address; other addresses are under Change Address, on a long press of its icon.
- In `superego extension test`, a test daemon's `idle` and a watched value's `until` wait on what changes instead of checking on a timer, and the new `daemon.waitFor(thread, check)` waits for a thread to change, saying what it last saw when it times out.
- Claude Agent starts even when its file of allowed folders or always-allowed rules is broken (set aside, and you're asked again), and keeps every allowance made at once.
- A sign-in notice dismissed for a machine that's offline stays dismissed when you dismiss another machine's.
- A canvas's view and its Generate more… mode are no longer shared with another machine's thread that has the same id.
- An MCP server's sign-in notice dismissed on one machine stays dismissed when you dismiss another machine's.
- A live list or value that can't be watched on a machine says so on that machine's row in Settings → Manage machines until it goes through.
- Canvas keeps each prompt's and frame's status as one `state` on `canvas.board` (a prompt's `running` and `error`, a frame's `capturing`, are gone; a failed frame still has its `error`), and brings canvases kept before to it as it starts.
- The iPhone app remembers Web access addresses and opens external links in the system browser.
- On a phone, the thread's sheet has tiles for Rename, Pin, Snooze and Archive at its top, rows that show their value under their name (Profile, Model, a pull request), what the thread has cost, and a chip's actions on a page of their own; destructive actions go apart at the end.
- Extensions can name a header chip and give it an icon (`HeaderChip`'s `label` and `icon`), and mark a `ThreadMenuItem` as `danger` (extension API 5.90).
- On a phone, a project's conversation is titled with the project's name, as it is on desktop.
- On a phone, a button under the composer, at the right of its footer, counts unread threads elsewhere; tapping it goes to the next, as ⌘. does.
- Extensions can put small buttons in the composer's footer row, at its right end, with the `composer.footer` slot (extension API 5.89).
- A new window opens on a quiet skeleton of its layout in light or dark, as the system is, instead of black until the app has loaded.
- Push buttons and pop-ups sit closer to their ground in dark mode, and press a notch lighter in light mode.
- Superego's accent is a brighter blue (#0257cf).
- The window's look is aligned: corners, durations, small headers, badges, shortcut hints and quiet icon buttons each follow one scale; menus and popovers share the glass edge; dialogs and alerts one shadow and backdrop; extensions get `--superego-radius-xs`, `-sm`, `-xl`, `--superego-duration-fast`, `--superego-duration`, `-slow`, `--superego-shadow-modal` and `--superego-backdrop`, and `--superego-radius-lg` is 14px; the unused `--superego-space`, `--superego-rail` and `--superego-column-margin` are gone.
- New thread keeps Profile, Thinking and "In a worktree of its own" under an Advanced section (⌃5 and ⌃7 still open them); the model stays in view, what runs it and its sign-in beside it.
- On supported mobile browsers, the page now resizes to fit above the on-screen keyboard.
- Stacked vs scrolling pane layout is now remembered per thread; the Settings option sets the default for threads without their own.
- Scrollable panes (file and Markdown editors, folder trees, diffs, and text panes) remember their scroll position across tab and thread switches, pane moves, and window reloads.
- In Markdown editors, ⌘B / Ctrl+B toggles bold (`**…**`) and ⌘I / Ctrl+I toggles italic (`*…*`).
- An agent's `thread_start` takes a `model` and `thinking`, so it can start a thread on another model without a profile for it.
- Destination pages (like Schedules) now render their title centered in the narrow/mobile top bar instead of squished into a circular button.
- On Lead's board, a failed or stalled lane that also has an open decision is no longer counted or listed twice in the needs-you bar.
- Antigravity threads no longer show a duplicate tool row when a fast Superego tool finishes before Antigravity's tool-call update arrives.
- `testDaemon`'s `daemon.idle(thread)` now also waits out a message still waiting its turn (a handoff's first message, another thread's), instead of returning before its run starts.

## 0.21.0

Cards, the deck (Later, Done, History) and project pages are gone. Questions, permissions and decisions are answered in their thread, and lanes' on the lead's board. Extensions that used `superego.cards` or `superego.projectPage` need updating (see the API note).

### Core

- Pin to project is gone from a pane's ··· menu, along with pins already made.
- Tool rows read as one line: the verb, the file or command and its details share a baseline.

### Lead

- The lead and its lanes can read and message other threads, so a lead can read a thread you point it at.

### Extensions

- An extension installed on several machines at different versions styles each machine's panes with that machine's own styles.
- The GitHub pane reads pull requests again when your shell forces colour.
- Canvas panning, zooming and frame dragging are smoother, and frames no longer flash blank when panning back into view.
- Artifacts no longer make preview images or excerpts.
- **API note:** 5.87 replaces `superego.cards` with `superego.asks`; 5.88 removes `superego.projectPage`, `select({ project })` and the `project.section`, `project.facts` and `sidebar.section` slots.

## 0.20.0

### Core

- ⌃D and ⌃U scroll whichever pane you're in.
- **Snooze a thread** to put it away while it keeps running, until you're needed or a time you pick. It comes back when it needs you, marked in the sidebar. Right-click it, use its title bar or press ⌘⇧S; All threads (⌘L) lists the snoozed ones under Snoozed (⌥S).
- **Hold several threads** with ⌘-click and ⇧-click in the sidebar to see them as a stack, then focus, snooze or archive them all at once.
- **Thread detail.** Choose Quiet, Standard or Detailed in Settings → Appearance to set how much of an agent's work threads show. Quiet folds routine work, failed commands included, into one line.
- Switch a thread's model and thinking level from its composer without changing your defaults or losing your draft.
- Hand a thread off to an editable draft in the same folder, on any agent.
- Panes share one tabbed column by default. Choose Scroll in Settings → Workspace to see them side by side.
- Process reports and config errors fit on one line; click one for the details.
- Images in an agent's or extension's UI open full size when clicked.
- A failed command from ⌘K says why.
- A project on several machines lines up its status with its machines' below it.

### Claude Agent and Antigravity

- **Use Superego's tools from Antigravity:** Processes, Browser, panes, questions, images and tasks.
- Home lets you start a thread on an installed agent without setting up another provider.
- Both show when their tools or sign-in need attention, with what to do about it.
- Both ask to retry or start fresh when a session can't be resumed.
- Antigravity's permission cards summarize what a tool is about to do, with the full input a click away.
- Archiving a thread in a worktree closes its agent first, so the worktree goes at once.
- First-run setup checks an agent's models before using it, and offers Try again if that fails.

### Lead

- **Lead runs on Claude Agent or Antigravity**, its lanes on the same agent and plan. It pauses at usage limits and shows Resume on the board.
- Decisions show what they're about: screenshots, each option's look and a link to the mockup.
- Clicking a lane on the board opens it read-only beside the board; ⌘-click goes to it.
- Lead makes small, clear edits itself instead of starting a lane.
- A lane's line counts on the board stay on one line.

### Extensions

- Agents keep Processes for background jobs such as dev servers and watchers, and a job that ends while its agent is still at work no longer posts a report.
- The Browser remembers "Don't allow" choices and page takeovers per thread across restarts.
- **API note:** API 5.85 adds snoozed threads (`ThreadInfo.snoozed`, `snoozed` on `superego.threads.list`); 5.86 adds `ThreadDraft.agent` for `starting` hooks.

## 0.19.0

### Core

- Double-click a pane title to maximize or restore it.
- **Drop text or images** from another app onto a project or thread in the sidebar to add them to its draft.
- Superego chat comes first in the sidebar footer. You can right-click a thread for its menu as soon as the window opens.
- Routine lane reports and quiet notices fold into one expandable line showing the current task and step count. Board replies stay visible.

### Extensions

- **The Schedules sidebar page is on by default.** Open it to browse, pause and resume schedules across machines or see how to ask for your first one.
- Archiving a thread hides its schedules for up to 30 days. Restore the thread to choose which schedules to resume.
- After a reconnect, Schedules waits for fresh data before showing controls.
- **Artifacts is on by default.** Reopen published reports, pages and files from the thread header.
- Terminal and Browser headers show when they have the keyboard. Where shown, press Shift+Esc to release it and Return to go back in.
- On Lead’s board, parallel lanes curve clear of the Now label. Completed lanes collapse to a row each. Expand one for its report and proof, or hide completed lanes without clearing them.
- Lead keeps notes on the board when delivery is uncertain so you can check before sending again.
- **GitHub activity.** Attach issues, workflow runs and deployments to threads, watch for changes and follow delivery for 24 hours after a pull request merges.
- GitHub pull requests opened by child threads on the same machine stay visible on the parent thread after you archive the children.
- **API note:** Extension API 5.84 adds `superego.destination` and the `Destination` type for sidebar pages. App extensions can register them; profile extensions can’t.

## 0.18.0

**Breaking change for extension authors:** cards replace asks in extension API 5.83. Replace `superego.asks` with `superego.cards`, `Ask` with `Card` (set `waits: true` for an ask), `AskOption` with `CardOption` and `useThreadAsks` with `useThreadCards`. Superego refuses extensions that still call `superego.asks` and shows why in Settings → Extensions & MCP and `superego extensions`.

**SDK on npm:** install `@superegotools/sdk` at your Superego version under the name `superego` to keep your imports unchanged. For this release, run `npm install --save-dev superego@npm:@superegotools/sdk@0.18.0`.

### Core

- **Answer in your own words.** Choose Other… on a thread question or a board decision.
- **GPT-6.3 Astra** is available with ChatGPT sign-in or an OpenAI key, and through Azure, OpenCode, OpenRouter and Vercel AI Gateway.
- **Find a project lead with @.** Search by project, “lead” or thread title. Suggestions show the project and machine.
- Open Tailscale sign-in from any thread on the machine that needs it. If a machine is offline, the thread names it and lets you retry.
- Threads and extensions catch up after a reconnect. The app retries failed connections and sign-in checks automatically.
- Archive and `/clear` refuse busy threads and protect shared worktrees. Deferred archive waits for queued messages and handoffs, and cleanup waits for terminal shells to exit.
- Failed Settings saves no longer carry over to the next save. Cleared secrets stay cleared after a restart.
- Machine updates and service installs reuse your SSH login. Before pulling, updates check that the CLI runs the checkout you chose.
- A separate daemon can no longer remove the default service. The CLI reports incomplete removals and whether a restarted daemon runs as a service.

### Phone

- Fix the iPhone home-screen app cutting off the composer and drawer, leaving a gap above the keyboard or hiding controls behind the status bar.
- Keep `@`, `$` and `/` suggestions within reach when the keyboard is open. Long links wrap instead of making the whole conversation scroll sideways.
- Drawer actions, filters and model pickers are easier to tap. Settings controls leave room for descriptions, and Wrap and Copy no longer cover code.

### Extensions

- **Review work on the Lead board.** Land a lane’s report, send it back with feedback or reply to a stalled or failed lane. The plan stays visible and the board follows current work until you scroll away.
- **Answer questions and permission requests on cards** in the thread or, for a lane, on the board. Threads now show which extension woke them.
- Lead remembers queued lanes across restarts and checks whether a remote lane started if the reply gets lost. A refused start frees its slot automatically. You can release an unconfirmed slot yourself.
- **Develop a local project profile for an hour** from Settings → Agents & Profiles. Approve the profile once, then refresh open panes with `superego extension reload`. Panes keep their last working version through compile errors and stop when permission expires.
- If a pane fails to load, approve its project profile or retry right in the pane. Agents can open inherited panes even when their profile adds its own.
- The thread header shows only long-running apps, servers and watchers. Find builds and tests in Processes.
- Processes no longer mixes up commands started under the same name. Changing a command cancels its pending retry, and jobs can’t restart during archive.
- Schedules no longer run unsaved changes or repeat a command when only its result check failed. Cancelling a run or hitting its timeout leaves its replacement alone.
- Claude Agent closes Claude Code if setup stops or fails before the turn starts.

## 0.17.0

**Upgrade note:** this version upgrades the threads' database once as the daemon starts. An earlier Superego can't open it after.

### Core

- **Copy a thread's ref.** The title bar's @ button (or ⌘K → Copy thread ref) copies `@thread:42` (`@thread:workbox/42` on another machine), ready to paste as a mention.
- **Tailscale SSH sign-in for remote machines.** When a machine asks you to authenticate, the connection waits while you do: Open sign-in at the sidebar's foot, or Authenticate in Settings → Manage machines….
- Agents' commands get your shell's environment (PATH, `NPM_CONFIG_REGISTRY` and the like) when the daemon runs as a service; Settings → Manage machines… says when it couldn't read it.
- When a thread's tools or instructions change mid-conversation, the model is sent only what changed instead of the whole prompt again.
- Messages and errors that send you to Settings name its pages as they are now.
- Fix options shown side by side with previews squeezing them unreadable.
- Fix the phone's composer sitting too high on an iPhone's home screen when the keyboard is down.
- Fix folding Inactive, Pinned or Threads in the narrow sidebar drawer closing the drawer.
- Fix the New thread folder list opening behind the Prompt field.

### Extensions

- **Browser panes ask before a page opens an app** (Okta Verify, Zoom, mail): Open, Always for this site, or Cancel. Your choices are listed in Settings → App & CLI → Site permissions.
- **Select and copy in Terminal panes on touch devices:** long-press a word, drag the handles, and tap Copy in the pane's header.
- Claude Agent threads waiting for Claude Code to be signed in keep waiting across a restart, and go on once it is.
- Lead: Lanes at once and Lanes may run on are in Settings → Agents & Profiles → Lanes; Lanes run as and Stalled after are in each project's settings, your old values carried over.
- A profile's UI file that won't load no longer takes the rest of its UI with it, and says why in Settings → Agents & Profiles and in `superego extensions`.
- **API note:** extension API 5.81: a project setting may be a profile, and `settings.retire` carries a setting you no longer declare over once. Profiles and extensions can install `superego` from npm at your Superego's version, to type-check and test them outside the app; `superego/testing`'s window now runs a test daemon's profile UI. See the skill's `profiles` and `guide` topics.

## 0.16.0

### Core

- **New thread: type to filter projects and machines.** With the focus on the projects or the machines, typing narrows them by name; arrows move among what's left, Enter picks, Escape clears.
- **Folder panes open in Finder**, and a file the editor can't show (a video, a PDF) offers Open and Reveal in Finder.
- Smoother agent forms and previews: no more jumping as they come and go, or reloading once answered.
- Fix New thread showing the last prompt again after starting a thread with it.
- Fix opening a thread leaving it scrolled up instead of at its latest message.
- Fix sidebar errors ("isn't on a machine this window reaches") staying forever: they clear once the project is in reach, and × dismisses them.

### Extensions

- **More image models on the Canvas.** Set up a list of image models in Settings → Image models, like your favourite models, and pick one per prompt: OpenAI's, Google's Nano Banana, OpenRouter's (FLUX, Seedream, Recraft…) and Replicate's, each with its key in Providers.
- **Canvas variants or alternatives.** Several images from a prompt can be distinct directions (Variants) or your words exactly for each (Alternatives); pick it beside ×n.
- Fix Canvas's Generate more opening on Pages on a canvas of images.
- Fix an extension installed on several machines failing with "Action … is already defined" (Email, Vault) and losing its UI on all but one machine.
- Lead: a lane landed after main moved on shows landed on the board at once.

## 0.15.0

### Core

- Fix the shortcut hints staying up after ⌘⇥ to another app and back: they go at the next pointer move or key press.
- Fix an extension installed on several machines showing its header button once per machine in every thread.

### Extensions

- **Canvas lines that behave.** Lines stay put while you drag: only the lines of what you move change, without jumping between routes. Lines that share a gap run side by side instead of on top of each other, several lines into one side arrive at points of their own, corners are rounded evenly, and zooming no longer moves where lines end.
- **Canvas Snap and Show grid** (S and G, beside the zoom). Things you drag or resize snap to the grid and in line with what's near them, with guides; hold ⌘ (Ctrl off macOS) to drag freely. The board shows a quiet dot grid.
- Fix panning the Canvas stopping when a prompt's text box passed under the pointer.

## 0.14.0

### Core

- **One Superego per computer.** The app, `superego daemon status` and the install script say when another Superego (a checkout, another copy of the app) runs this computer's daemon, and switch it over only when you ask: Use this app, `superego daemon install --replace`, or `install-machine.sh --checkout`.
- Fix a second daemon on the same data folder corrupting the running one's threads: it now leaves at once, naming the daemon already there.
- Fix the title bar's empty space not dragging the window over a long thread, and a phone-width window's bar not dragging it at all. Double-clicking the thread's title renames it.
- Fix the phone's top bar blurring out at the top of the screen on iOS 26.

### Extensions

- Canvas: dragging or resizing something moves only it; the rest of its row and the rows below stay put.
- Fix Canvas images staying blank when a few didn't load: one that doesn't come in 15 seconds says so on its frame, and the rest still load.
- Fix Canvas moving a prompt along with an image dragged away from it when the canvas's machine runs an older Superego: the pane now says to update it there.
- Lead: a stall you ignore or put off on the board no longer comes back for up to 30 seconds.

## 0.13.0

### Core

- **Hotkey hints.** Hold ⌘ (Ctrl on Linux and Windows) for half a second to see each control's shortcut at its corner; Show shortcuts on controls (⌘K) keeps them up.
- **Dial in a look.** Agents can ask you to tune lengths and colours against a live preview, or pick between looks side by side.
- Turn off Auto-save files (Settings → Workspace) to save file panes yourself with ⌘S; unsaved panes show a dot, and closing asks first.
- The @ mention list tells threads apart by project, machine, lane and age, and finds them by any of those.
- Settings → Model's Thinking applies to Claude Agent's and Antigravity's models too.
- Agents' commands no longer hang a thread: a command with no timeout stops after 15 minutes, and ssh and git fail instead of waiting on a prompt.
- Agents wait for a long job to end instead of sleeping and checking, and report their tasks without spending turns on it.
- Fix Restart showing a "This computer is not connected" error.
- Fix Settings → Model showing OpenAI's Fast mode while another provider's model is chosen.
- Fix resizing scroll panes past the window edge.
- Fix Claude Agent sometimes starting a thread on a Claude Code that had just signed out.

### Extensions

- **Canvas prompts on the board.** A prompt sits between its reference images and the images it made: edit it, run it again, give it other references.
- Canvas: asking for several images makes distinct variants, filled in as they finish, and retries when rate-limited.
- Canvas: rounds line up on one grid, with lines running between the pictures, never through them.
- Canvas: boards of large pictures open fast and pan and zoom smoothly.
- Fix Canvas images blinking out while panning, things flashing back when let go, and saving an image from the app.
- Lead: put off or ignore a stalled lane from its chip on the board.
- Lead: landing no longer refuses a lane over a check that never really ran or a later run fixed.
- Fix Lead's board sometimes missing a remote lane's checks and screenshots.
- Fix Browser's Select element and the agent's pointer on pages with a strict Content-Security-Policy.
- **API note:** extension API 5.80: `superego.window.projects` and a completion's detail and end (5.79), `WorkRun.answered` (5.80). See the superego skill's docs.

## 0.12.0

### Linux & Windows

- **Superego for Linux.** Ships as an AppImage and tar.gz for x64 and arm64 alongside the Mac app. The AppImage updates itself with ed25519-signed updates (Check for Updates… in Help, and warns if kept in a read-only folder).
- **One-command Windows install (WSLg).** Install Superego on Windows with a single PowerShell command that sets up WSL, installs the Linux app and adds it to the Start menu. Under WSLg, Superego matches Windows' display scale, light/dark mode and fonts (Segoe UI, Cascadia Mono/Consolas), opens links in Windows' browser, shows Windows toast notifications that open the thread on click, and warns when creating a project on a slow `/mnt/<drive>` path.
- **Native Linux chrome & tray.** Window controls and the app menu sit cleanly in the title bar, taskbar/tray use Superego's icon, Show in tray is off by default (quitting when the last window closes if no tray is present), macOS-only Zoom is hidden, and shortcuts spell keys out (Ctrl+Enter, Alt+Click, Backspace).

### Core & Performance

- **Delete project…** in a project's right-click menu and Edit project, with an opt-in checkbox to also permanently delete its folder(s) from disk.
- **Faster streaming and transcripts.** Isolated committed history, completed Markdown blocks, syntax highlighting and file-path link lookups from streaming and background thread updates; reduced daemon idle memory and IPC churn.
- **Remote extension UI approvals.** Ask to allow another machine's installed extension UI in its threads, in the pane it adds, and in Settings → Machines (`superego profile allow-ui` accepts its name too).
- Fix live-reloading Browser panes stealing keyboard focus while typing in another pane.
- Fix Web access over Tailscale returning HTTP 502 on macOS with sandboxed Tailscale.app by probing reachability and falling back to loopback TCP (paired devices only).
- Fix the app freezing on launch when probing a slow login shell for PATH/env (now times out and reports in Settings → Command line); extensions that fail to start no longer block launch and show why in Settings → Extensions with Try again.
- Links that fail to open in the browser now say so instead of failing silently; scrolls honour reduced motion; new-thread empty pages sit on a rounded sheet; narrow macOS windows keep traffic lights clear of the Projects button; message key hints are capitalised consistently.

### Extensions

- **Thread details (⌘I)** redesigned as a compact utility rail on the window's ground with active thread surfaces (Board, Canvas, Processes, open panes), related/referenced threads, and collapsible Files touched, Tools called and Metadata sections.
- **Terminal panes.** Press Shift+Esc to leave the terminal for Superego's shortcuts (Return goes back in), keeping Esc for the shell. Each pane gets its own emulator, fixing stale screen bleed when switching threads, paste after switching back, and emoji teardown crashes.
- **Lead's board** now opens automatically only when lanes, a plan or a decision appear instead of opening empty on every project click.
- **MCP & provider sign-in** now finishes on a clear "Signed in to …" state with Done, and idle MCP servers read Ready without a stale "session ended" error.

## 0.11.0

### Core

- Show distinct icons in the Open in pane menu, the pane picker (⌘⇧P) and the phone thread sheet, including icons for Changes, Processes and Lead's Board.

### Extensions

- **Antigravity (experimental).** Run threads on your own Antigravity CLI (`agy`), signed in with your Google account: pick one of its models, approve or deny what it asks to do in the thread, and check its status and settings in Settings → Antigravity.

## 0.10.0

### Projects

- **Clone projects across machines.** Clone a project onto another machine from Clone to ▸ in its right-click menu, Clone… in Edit project, or + beside a machine in New thread; it suggests a folder, remembers that machine's projects folder, and attaches an existing checkout instead of cloning again.
- **New thread (⌘N) starts with your projects.** Pick a project (and machine when it's on several), or Any folder… for anywhere else.
- Projects with no threads sit under an Inactive divider at the bottom of the sidebar, which folds them out of the way (remembered per window).
- Non-conversation threads on a project's conversation profile stay under Threads when opened instead of replacing the project's conversation row.
- Fix starting a fresh thread from a worktree failing to find its project's profile.

### Threads

- **Fork a thread** at any message: start a new thread with the conversation up to it, or just before it to rewrite, keeping the folder, profile, model and settings while leaving the original untouched.
- **Message history from the composer.** Press ↑ in an empty box to step through queued and sent messages (↓ or Esc back): e edits a queued message or forks just before a sent one, f forks from it, r reuses it, and c copies it (also on right-click).
- **Pane links.** Agents link the panes they mention (the board, the canvas, Changes): click one to open it beside the thread.
- Skill badges and attached files sit on their own row above images instead of stretching beside them; the composer scrollbar stops above Send/Steer and new-thread text wraps at full width.

### Settings

- **Reorganized and searchable Settings (⌘F).** Split into This app (Appearance, Workspace, Notifications, Shortcuts, App & CLI) and per-machine or All machines (Models & Providers, Agents & Profiles, Extensions & MCP, Remote & Access), with icons, cards and machine colour badges.
- **Storage management.** In Settings → a machine → Remote & Access → Storage, see what the database, worktrees, attachments and canvas images take, and clean up archived files, leftover worktrees or compact the database.
- Visual choice pickers: Panes and Group changes by intent show mini layout previews; Serve the app and Claude Agent's Permission mode describe each option inline.
- Settings opens tabs immediately, keeps disconnected machines visible (greyed) until they return, applies switches and choices right away, and applies Text size on slider release.
- Connected clients on Remote & Access no longer stay stuck on "active just now" from heartbeat pings, and short-lived CLI connections no longer flash in and bounce Storage below it.

### Extensions

- **Canvas.** Right-click frames, notes and the brief for quick actions (send to thread, open in Browser, recapture, zoom to fit, copy ref/prompt/URL/image, save image, remove); drop or paste images directly onto the board; Send works with selected frames alone via Include selection; connector lines route cleanly around frames with brackets over groups.
- **Lead's board.** Proof shots open in the image viewer with zoom and ←/→ (including for remote lanes), and the Now dot only spins while the project's conversation is working.
- Menus and popovers (including Canvas's right-click menu) now have a crisp border and concentric corner radii with highlighted rows.
- **API note:** extension API 5.76–5.78: pane links (`LinkWhere.openPane`), `workspace` and `notifications` tabs for `appSettings`, and `Lightbox` / `useImageSource` on `'superego/ui'`. See the skill's docs.

## 0.9.0

- **Upgrade:** Ego is now the Superego agent. `superego do ego.ask` and `ego.clear` are `superego-agent.ask` and `superego-agent.clear`, and a profile that leaves out `ego` should say `superego-agent`. Your conversation with it is kept.
- **Upgrade:** Studio is now Canvas. A profile that names `studio` in `without` or `load` should say `canvas`.
- **Upgrade:** profiles are no longer global, and a profile lists only extensions in its own folder. Install what every thread should have as an extension, in a profile source's `extensions/<name>/`.
- **Upgrade:** a profile that extends another keeps that one's `without` only until it says its own.
- **Upgrade:** a default profile you picked for a folder is now its project's setting. Make the folder a project, then pick it again in Project settings.
- **Upgrade (extension authors):** the rail, extensions' sidebars and spaces are gone: make them panes. What went says so when it's used, and what to do instead.

### The window

- **One sidebar.** The rail and the Threads sidebar are gone. One sidebar lists your projects, with Superego and Settings at its foot. Click a project to open its conversation; its lanes and other threads are listed under it.
- **All threads** (⌘L): every thread in one list, newest first, searchable, with the archived a key away (⌥A).
- **Collapse the sidebar** to a column with ⌘/: a group per project, a button per thread showing its status.
- ⌘1–⌘9 open your projects, ⌘0 opens Superego.
- Pin projects and threads, sort projects newest first or alphabetically, and fold them by their caret.
- A project's row says what it's doing, and "needs you" when something waits on you in it. ⌘U and Home's Needs you count those too.
- Superego's row unfolds your threads outside any project.
- On a phone, the drawer is the same sidebar. Swipe a thread to pin it, archive it or see more.
- Maximize is remembered per thread.
- Home has Give me a briefing: what needs you, what landed, what's running and what's next, across every project and machine.

### Projects

- **Projects.** Make a folder a project with New project: a name, an icon (an emoji, an icon's name or an image), and a folder, which it can create. A project is one project on all your machines, matched by its committed `.superego/project.json` or its git remote.
- Set the profile a project's threads start with, and what extensions add, in Project settings.
- **A project's conversation.** Each project has one, the thread its row opens, with its board beside it. Tell it what you want; it splits the work into lanes, each a thread in a worktree of its own, lands what's done and asks you what only you can decide.
- The board shows the work as a git graph: what landed, what's at work, what's planned, and gates waiting on your OK. Answer a decision on the board or in the thread.
- A lane's report stays on the board with its proof: the checks it ran and whether they came after its last edit. A lane whose proof falls short isn't landed until it's rerun or you land it anyway.
- Land a lane from the board or its own thread: if main moved on, it's rebased first, and only a conflict sends it back.
- The project's conversation stays quiet about routine and speaks when it needs you, a lane fails, or a wave is done.
- **Lanes on other machines.** Ask for a lane on another machine you reach ("start it on workbox"); it lands here like any lane.

### Threads

- Routine stretches of a thread (a lane's report, a schedule, a process ending) fold into one line, and don't mark the thread unread unless its agent said something.
- Messages from another thread or an extension fold into one line saying whose they are.
- Archive a thread with `/archive`. Suggestions are sharper, and clicking one sends it.
- Wrap long lines in code blocks with the button beside Copy.
- Hold ⌥ while dropping files on the message box to type their paths.
- On Linux and Windows, Ctrl+1–9 open projects and Ctrl+0 opens Superego, and Ctrl+I, P, T, U, N and K no longer each do two things.

### Extensions

- **Canvas.** A board beside any thread. The agent puts the pages it made on it as pictures; move, circle, draw on and pin notes to them, then send your notes back in one message. It can make images with OpenAI, on your API key or your ChatGPT plan, and works by touch.
- **Sign in with Codex** in Settings → Providers to use your ChatGPT plan: its models, and Canvas's images.
- An extension that needs one of your API keys asks once; allow or revoke it in Settings. An extension's own provider (Replicate, say) gets a key field in Settings → Providers.
- Install an extension for every thread, whatever its profile, in a profile source's `extensions/<name>/`.
- Agents start with fewer instructions: most extensions are a line each until the agent loads one it needs.
- Profiles that ship with Superego, such as Lead, show in New thread and Settings → Profiles. Make one your own with `extends: 'app:<name>'`.
- Profiles can shape their threads' prompt suggestions, or turn them off.
- Settings → Profiles and Settings → Extensions say why something didn't load.
- **API note:** extension API 5.40–5.75: projects and their settings, threads on other machines, the board's asks and quiet notices, the one sidebar, a pane beside a project's conversation, and provider keys (`superego.providerKey`, `superego.providerSignIn`). 5.73 removes the rail, sidebars and spaces. See the skill's docs.

## 0.8.0

- **Upgrade:** your theme and accent colour are reset. Pick a theme again in Settings → Appearance.
- **Upgrade (extensions):** the kit's `Diff` fills what it's in, so give that a height. `git.diff` lists files only; read their diffs with `git.patches`.

### Home and themes

- **Home.** Ego's page shows what needs you, pull requests to fix or merge, what runs next and uncommitted worktrees.
- **Themes are the window's whole look.** Pick Superego, GitHub, Catppuccin, Rosé Pine or Zenbones in Settings → Appearance, with Increase contrast. Every theme stays readable to WCAG AA.

### Threads and sidebar

- The sidebar sits flat on the window, and the list lines up on two edges with clearer rows.
- The sidebar's order no longer jumps as threads work: newest first, or Alphabetical.
- A folded thread or project says what's under it, "3 working, 1 idle", with a spinner while they work.
- Drag the rail's buttons into your own order; ⌘1–⌘9 follow it.
- The agent's questions and permission requests show in the thread, not over it.
- New thread puts the prompt first and names the thread from it.
- Choose a Quick model for small side tasks in Settings → Model.
- Threads you had open lately show at once.

### Panes

- **The agent can use a Browser pane's page.** It reads, clicks, types and takes screenshots in your sight; take over any time. It asks before using a site beyond your computer, never types passwords, and works for threads on your other machines too.
- **The empty space beside a thread** is a mat suggesting what to show there: the thread's pull request, dev server or changes.
- A thread and its panes open at a readable width; widen a pane in one drag.
- A pane's @ button adds what it shows to your message.
- Changes stays quick on huge diffs, with highlighting and lockfiles folded. Wrap lines in Changes and pull requests.
- A narrow pane's buttons move into a ··· menu.

### Extensions

- **Pull requests:** see their files and diffs, Ask to merge, archive the thread once merged, and Open pull request for a pushed branch.
- **Processes:** for dev servers and runs you'd watch; one line each in the thread, and a finished task offers Run again.
- **Schedules:** run a command and wake the agent only when it fails or changes.
- **Focus:** the ◎ turns focus mode on and off; Focus for 1 hour is gone.
- Fix the app stalling while the disk is busy.
- Fix selecting text in extensions' panes.
- Fix a second daemon starting when the machine is busy.
- Fix Superego on Linux stopping instead of restarting.

- **API note** (API 5.23–5.37): pane mentions, `asks`, pane header items (`PaneAction`, `PaneItem`, `PaneTabs`), `paneSuggestion`, a pane kind's `defaultWidth`, `superego.complete`, `useMethod` caching and `preloadMethod`, `home.section`, `superego.theme`, process `kind` and `restartAction`, `superego-selectable`, and browser driving for bundled extensions. See the skill's docs.

## 0.7.0

### Onboarding

- **Choose Core or Full.** Start with the few basics or everything, in setup or Settings → Extensions, and switch any one on or off.
- Claude Agent gets a switch of its own, as it's experimental.

### Core

- **The rail picks the whole window.** Each rail button brings its own sidebar and main area, and remembers where you were.
- A project's spaces open from Threads; Files and Skills open beside the thread.
- Messages an extension sent for you show as an outlined bubble with its name.
- Fix dialogs' padding.

### Extensions

- **Pull requests on threads.** A thread shows its pull request's checks and review, and tells you when checks fail or a review comes in, with Fix it. Uses `gh`.
- Claude Agent threads attach the pull requests they open.
- **Schedules.** "Check CI every 30 minutes", "remind me tomorrow at 9", or `/schedule`. A clock on the thread shows the next run.
- **Processes.** Servers and long builds keep running through Superego's restarts, and the agent hears when one fails.
- **Mermaid diagrams** in threads and Markdown files.

- **API note** (API 5.14–5.22): thread notices, chip menus, slash commands, `@` mentions, code block renderers, ready-made dialogs, processes, `jsonFile`, a wake budget, Claude Agent's tool calls in `toolCalls`, and presets (`group`, `core`, `experimental`). A sidebar is a window view's only. See the skill's docs.

## 0.6.0

- **Inspect views.** `⌘⇧I` (or ⌘K) outlines every view, slot, pane and space. Hover one to see what it is.
- Support OSC 7577, the Program Resume Protocol
- On phone, add Commands to the drawer's foot and in a thread's menu.
- On a phone, the composer's text sits level with + and send.
- Menus and dialogs over a browser pane show on top of the page at once.
- Fix pasting into a terminal.
- `superego do settings.set --value true` sets a switch or number setting instead of refusing the text.

## 0.5.0

- **Upgrade (extension authors):** a pane kind's `width` option is gone: every pane opens the same width. New for
  extensions (extension API 5.13): items in a thread's row menu (`thread.menu`), buttons in the Threads sidebar's
  heading (`sidebar.heading`), a filter on the sidebar's list (`superego.sidebarFilter`), a hook on each request to the
  model (`hook(GenerationTask, { beforeRequest })`), `superego.images.fit`, and `superego.loginEnv()`.

- **Focus mode.** Focus threads from their right-click menu or with `⌘⌥F`; threads they start join them. The ◎ in the
  sidebar's heading, or `⌘⇧F`, shows only those, plus any thread waiting on you. Focus for 1 hour turns itself off.
  It's the new Focus extension, which Settings → Extensions can turn off.
- New file and New folder in a folder pane: from its header, a folder's right-click menu or `⌘⌥N`. A new file opens in
  the editor, ready to type.
- Each machine has a colour, shown wherever its name is. Pick another in Settings → Machines.
- A thread no longer gets stuck on "Request Entity Too Large" (as with GitHub Copilot): requests are kept small enough
  for the provider. If one still fails, the thread offers Retry without old images, Compact and retry, or Start fresh
  thread, which continues in a new thread from a handoff.
- A new pane opens 760px wide beside the thread, and keeps the width you drag it to.
- The title bar is one line, centred on the window's buttons, with the project and the thread read as one.
- Claude Agent says when your login shell is too slow to answer, instead of that Claude Code isn't installed.
- Fixes: a file opened in an editor gets the cursor in its text, and with the sidebar folded its top lines up with the
  thread's.

## 0.4.0

- **Upgrade (extension authors):** extensions can greet new users on first-run setup with the `welcome` slot
  (extension API 5.10). A daemon older than 0.3.0 that still calls the sidebar `space` has its sidebar views left out:
  update it.

- `/clear` (or `/new`) starts over in a fresh thread with the same folder, profile and model; `/compact` summarizes
  the conversation to free its context. Both are in `⌘K` too, and `/` offers commands and skills together.
- First-run setup is a welcome again: after the model, a word on Ego and the extensions to switch on or off.
- A project's own profiles can add spaces to their project, listed under its heading and in the rail.
- Claude Agent (experimental) threads run in Auto permission mode by default; Settings → Claude Agent offers Allow all.
- Opened straight from Downloads, Superego offers to move itself to Applications, where it can update.
- On a phone, the thread list reads like Mail: one line when quiet, with the fold arrow at the end.
- In dark, the message box is flat, with a thin border instead of a shadow.
- Faster: archiving a thread with a worktree no longer stalls, and the Changes pane loads quicker.
- Fixes: a code block's scrollbar no longer shifts the layout, a compacted conversation shows as one folded row, and
  Settings opened during first-run setup stays open.

## 0.3.0

- **Upgrade (extension authors):** the place called `space` is now `sidebar`: `fits: ['sidebar']`,
  `default: 'sidebar'`, `withoutSidebar` and `SidebarRailProps`. In `~/.superego/layout.json`, `"space"` becomes
  `"sidebar"`.

- Global profiles (`global: true`): your own profiles can load with Superego and add sidebars to the rail and spaces,
  views that fill the main area (a notes page, a canvas) with a thread docked beside them.
- In dark, the message box is flat, with a thin border instead of a shadow.

## 0.2.0

- **Upgrade:** a machine still on an older Superego won't take anything only you may do (setting a secret, letting
  outside agents in) from your other machines' agents or extensions. Update it.
- **Upgrade (extension authors):** a `string` setting's `secret: true` is gone; use `type: { type: 'secret' }`. The
  onboarding slot's `use` takes `{ label, detail, model }` only. The CSS tokens `--superego-composer`,
  `--superego-rail-bg` and `--superego-rail-tab` are gone: use `--superego-glass` and `--superego-chrome`.

- A new macOS look: an inset glass sidebar, the thread and panes as rounded sheets, a soft accent ring on the one
  you're in, and softer controls and menus.
- Match window to theme (Settings → Appearance): the whole window in your theme's colours.
- Settings has Appearance and Hotkeys tabs.
- Improved model setup: every provider right in setup, paste any API key and it knows whose it is, recommended
  models by default, and clear errors. Sign-in codes are easy to copy, and closing a sign-in stops it.
- Claude Code (experimental) can be the default for new threads, and New thread says when it's signed out.
- Secrets: extensions can ask for keys and tokens, which you set in Settings or with `superego secrets set`, kept in
  the system keychain.
- Each thread remembers its column and pane widths. Widths from 0.1.10 aren't carried over.
- Safer: agents and extensions on your other machines can't do what only you may do, and agents can't add a machine
  that runs a command.
- On a phone: an iOS look, with glass buttons, sheets you swipe down to close, Settings as a list, and swipe actions
  and search in the thread list; dialogs stay above the keyboard, menus fit the screen, and wide tables scroll.
- Fixes: the dark editor's current line, Settings in narrow windows, panes restored as you left them, a maximized
  Browser pane you can click in, GitHub Copilot sign-in, and API keys kept out of the action log.

## 0.1.10

- **Upgrade:** `AGENTS.md` and project profiles are read only from the thread's project (up to its repository's top).
  Move one from above it, like `~/dev/AGENTS.md`, into `~/.agents/AGENTS.md` or the repository.
- **Upgrade:** a profile's modules can import only `'superego'`, Node's built-ins and files by path. Import packages
  and `#` aliases by their file path instead.
- **Upgrade:** Web access over Tailscale needs Tailscale 1.94 or later, and each new device now waits for your approval
  in Settings → Web access. On Linux, Settings shows a `sudo tailscale serve …` command to run once.

- Improved onboarding: setting up a model on first run, and whenever a message can't be sent for lack of one.
- API keys are tested before they're saved, and keys exported in `~/.zshrc` are found.
- Safer by default: pages agents draw can't reach the network or send for you, web images and pages agents open wait
  for a click, and allowing a profile covers every file it loads.
- Claude Agent (experimental): threads that run on your own Claude Code. Pick it in ⌘N's model menu; it asks before
  acting, has Superego's tools, and asks before loading a folder's Claude Code settings or `CLAUDE.md`. Set it up in
  Settings → Claude Agent.
- On a phone: no more zooming, the composer stays on the keyboard, and the thread's sheet is a simple menu.
- New theme: Zenbones, light and dark.
- Image files open as pictures in the editor pane.
- New models: GPT-6.2 Astra and Sol, and newer Qwen models. Dropped connections are retried.
- Electron 45.3.2, with its security fixes.

## 0.1.9

- Themes for code and the terminal, one for light and one for dark (Settings → Appearance): GitHub, One, Tokyo Night,
  Catppuccin, Solarized, Rosé Pine and Gruvbox, each with a preview. They colour code in the editor, messages and
  rendered files, diffs, the terminal, and the accent unless you chose your own. Import a VS Code theme, or a Ghostty
  or iTerm2 colour file, with Import theme…; extensions and profiles can bring themes too.
- The window uses far less CPU while an image loads in a thread (a shimmer that redrew the whole window every frame
  now costs next to nothing, and images far off the screen no longer shimmer while they wait), and while a Browser pane
  is open beside threads that are working.
- The app updates itself: it looks for a new release at launch and every few hours, downloads it in the background,
  and shows "Superego 0.1.9 is ready" with Restart in the sidebar's rail. Restarting stops this computer's daemon
  first (asking while agents work; they pick up again after). Quitting installs it too, and the daemon restarts onto it
  once its agents are idle. Check for Updates… is in the app menu and in Settings → About, which shows the version.
  This release is the last one you install by hand.
- Every model provider pi-ai supports is offered, not just Anthropic and OpenAI: Google, Vertex AI, Amazon Bedrock,
  Azure, Mistral, xAI, Groq, Cerebras, Together, Fireworks, OpenRouter, Vercel AI Gateway, Hugging Face, DeepSeek, Kimi,
  Z.ai and more, each with an API key (or its environment variable, an AWS profile, gcloud credentials). GitHub Copilot
  and OpenRouter can be signed in to from the browser, as ChatGPT can.
- Settings → Providers lists the ones you're signed in to first, then a search field and the rest, a line each.
- Add a provider of your own: any OpenAI-compatible endpoint (Ollama, LM Studio, vLLM, a company proxy), with its base
  URL, an optional key, and its models, listed from the endpoint or typed in. Edit or remove it later, or from the
  command line: `superego providers add --name … --base-url … [--key -]`.
- Favourite models: star a model in the New thread dialog's model menu (or press ⌘D on it), and the model menus list
  your favourites first. Reorder them by dragging in Settings → Favourite models. `superego models` lists the models, and
  `superego models favourite <provider/model>` stars one.
- The New thread dialog's model menu can be searched, and lists the models by provider.
- The editor opens and saves files outside the thread's folder (a whole path, or `~/…`), showing where the file
  is in its bar. Links to such files in a thread open them too, as do folder panes and images. A file that can't be
  opened says why: not there, a folder, a binary file, or no permission.
- Scrolled panes now pass beside the thread, which stays in view at the left. The pin next to the layout switch (or
  “Keep thread in view” in ⌘K) lets the thread scroll away with them again. A Browser pane's page passes under the
  thread too, rather than over it: while partly under, it shows as a still picture until it's back beside the thread.
- Select element in the Browser pane (⌘⇧C, or the cursor button in its toolbar): hover the page to outline an element,
  ↑ to its parent, click to pick it. A card shows its selector, tag, text and an image of it, to copy the selector or
  add it to your prompt as a chip; the agent gets the page's address, the selector, its HTML, its box and styles, and
  the image. Pick as many as you like. Desktop app only: a browser (Web access) can't reach into another site's page.
- Claude Agent (experimental): a profile with `agent: 'claude-agent'` runs its threads on your own Claude Code,
  signed in with its own `/login`: answers stream in, its tool calls show as rows, Stop interrupts it. Superego never
  sees your Claude sign-in, and keeps Anthropic API keys in its environment away from it.
- Settings → Machines is calmer: each machine is one line with its name and host, Update shows only when a machine is
  behind (with how far), and Settings, Connect and Remove are in the row's ··· menu, with the machine's route. A daemon
  that stops at logout gets an Install service button that runs `superego daemon install` there for you, and a
  machine's allowed profile UIs are one line that opens to the list to revoke.
- The Browser pane can show its page at a phone's, tablet's or laptop's width, or one you type in (`1024` or
  `1024×768`), from a size menu in its toolbar: the page sees that width, scaled down when the pane is narrower. Each
  pane keeps its own size.
- Superego no longer uses a Claude subscription token as an Anthropic key: one entered in Settings or with
  `superego providers key` is refused with what to use instead (an API key; Max, Team and Ultra plans include API
  credits), one already stored stops the provider until it's replaced, and `ANTHROPIC_OAUTH_TOKEN` is ignored.
- A suggestion over the composer can run one of your skills when it fits the next step, such as `$commit` after a
  change: it shows the skill's sparkle and name, with what the skill is for on hover.
- Suggestions over the composer stay on one row: more than fit scroll sideways (with a trackpad, the mouse wheel, or ←/→ picking one), fading at the edge where there's more.
- A folder opened from a link in a thread shows what's really in it on the thread's machine, git-ignored and
  untracked files too, read a folder at a time as you open them. One that can't be read says why, instead of "No files
  here.". The file tree beside the editor and ⌘P still leave out what git ignores.
- A middle click on a pane's tab in the title bar closes the pane.
- A notification stays in Notification Center until you clear it, and clicking it there later still opens its thread.
- The Browser pane shows a page loading: a thin line under its address bar that fills as it loads, a spinner on its
  tab and in the address, and Stop in place of Reload (Esc in the address bar stops it too). Quick loads show nothing.
- An agent's question and the box to answer it in are one card again, with no gap between its choices and the box.
- A save to `layout.json` made just after you changed the layout in the window is no longer sometimes undone.

## 0.1.8

- **Upgrade:** the extension API is now 5.0. A profile's extension that asks for `api: '^4'` (or `^4.x`) is refused
  until it asks for `^5`. A composer completion provider's `items(word, where)` gets `where.cwd`, and `where.thread` only
  once there is a thread: in the New thread dialog there isn't one yet.
- If you added Superego to an iPhone's home screen, remove it and add it again, so its top bar is drawn under the
  status bar.
- The image viewer behaves like the other dialogs: the window behind it can't be scrolled or reached with a screen
  reader while it's open.
- ⌘⇧↩ maximizes the thread too: with the focus in its transcript or prompt, it takes the whole width over its panes,
  until ⌘⇧↩ again, Esc, or a pane taking the focus.
- Drag a pane's tab in the title bar to move the pane: the others slide aside, the columns follow, and the order is
  kept with the thread. Esc puts it back. ⌘⌥⇧← and ⌘⌥⇧→ move the focused pane too.
- ⌃T (Focus threads list) puts the keyboard in the sidebar's threads, on the selected thread, showing the sidebar if
  it's hidden; ⌃T again goes back to the prompt. A terminal keeps ⌃T for its shell.
- In a file editor, ⌃D, ⌃O and ⌃T only do what the app binds them to, no longer editing the text as well.
- The window uses far less CPU while threads work: the working spinners no longer make it redraw the whole page every
  frame, which cost up to a third of a core at rest, and all of one with a long thread open.
- Long threads scroll smoothly and stream new answers without slowing the window: a folded run of steps is drawn once
  you open it, and what's already there isn't drawn again for every word that comes in.
- An open terminal no longer keeps the window busy while nothing happens in it, and a closed one no longer holds on to
  its memory.
- The New thread dialog asks in the order you decide: the machine, then a folder on it, then the profile, model and
  thinking, then what to work on. Picking another machine offers that machine's folders.
- Its folder field lists every folder that machine's threads have worked in, archived ones' too, most recent first,
  and narrows as you type: ↑↓ and ⏎ pick one.
- Its prompt is the full composer: attach, paste or drop files, and complete skills (`$`, `/`) and mentions (`@`, a
  folder's files too) as in a thread. ⏎ starts the thread, as it sends in a thread; ⌘⏎ starts it from any field.
- Each of its fields has a key, shown beside its name: ⌃1 machine, ⌃2 folder, ⌃3 profile, ⌃4 model, ⌃5 thinking, ⌃6
  prompt, ⌃7 name. ⌃I goes to its prompt too, as it does in a thread.
- What you write there is kept if you close it without starting, and models or profiles that can't be listed say why.
- The command palette, ⌘L, ⌘⇧P and the other pickers are lighter: tighter rows, the lit one grey as in the sidebar, no
  chevrons, and no focus ring cut off at the dialog's corners. ⌘K groups the thread's commands and the views to show
  under headings until you type.
- ⌘L can list archived threads too: ⌥A (or its Archived chip) adds them, muted, after the rest; picking one opens it.
  Its foot has chips for ⌃P, ⌃T and ⌃G as well.
- A thread opened in a pane beside another has less padding at its sides: its messages line up with the composer.
- `superego machines` no longer hangs on a machine that takes the connection but never answers: after 15 seconds it
  shows as "not answering (timed out connecting)" and the command finishes. `-m` on such a machine gives up after 30
  seconds, and closing a connection (in the app too) ends everything its command started.
- The title bar fits any window: short of room, its chips and buttons (the model, MCP servers, the profile, pin,
  archive, an extension's) move into a ··· menu at its end, the panes' tabs shrink to icons and then follow, and they
  come back as the window widens. Nothing in it overlaps or wraps any more.
- The thread's profile is a small badge right after its title; pointed at, it still shows the profile's card.
- The model in the title bar is its provider's mark (Anthropic, OpenAI and others). Pointed at, a card says the model,
  its provider, how hard it thinks, whose choice it is (the thread's, its profile's or this machine's) and what the
  thread has cost; a click still shows or hides thread details.
- The MCP chip is the plug and a count ("3"). A thread with none but some left out shows their count in the warning
  colour, and its tooltip says why.
- Pointing at a thread in the sidebar, or moving to it with the keyboard, shows a small card of it: its full title, its
  state and what it asks or did, project and machine, model, profile, branch, the thread that started it or how many
  it started, cost and when it was last active. The rail's dots show the same card.
- Extensions: a `header` view can say what its row in the title bar's ··· menu shows (`menuItem`).
- A path in a message's code is a link only when that file or folder is there on the thread's machine, untracked and
  git-ignored files included, and it opens there. Anything else stays plain code. A file that's gone by the time you
  click is struck through and says why. A remote machine needs updating before its threads' paths become links.
- A "thread" pane shows threads on remote machines too (the Chief of Staff board's "open beside" on another machine),
  and ⌘-clicking a link to a thread on another machine opens it beside the one you're in.
- The thread list no longer goes stale after a change comes in mid-update, or after a failed attempt to follow a
  machine's threads: a pane you opened, say, now shows.
- A profile's styles no longer leak into the rest of the window: with `superego.style(css)` they reach only what that
  profile draws, on its machine. The same profile from two machines at different versions, or two profiles with the
  same class names, no longer restyle each other's threads. A profile that appends a `<style>` to `document.head`
  still works, but styles the whole window: move it to `superego.style`.
- On a phone, swipe right from a thread's left edge to pull out the sidebar, and swipe it left to put it away. It
  follows your finger and slides open or shut when you let go, smoothly both ways, and slides in and out when you tap ☰
  or beside it too.
- On a phone, the thread's sheet (from its title) slides up and follows your finger: swipe it down to put it away. While
  it's open the thread behind it can't be reached by accident, Escape closes a menu in it before the sheet, and closing
  it puts the focus back on the title.
- On a phone, text is 15% bigger throughout, on top of the Text size you pick in Settings → Appearance.
- The font pickers in Settings → Appearance work from the keyboard: the arrow keys move through the fonts, typing
  highlights the first match, Enter picks the highlighted one, and screen readers hear a list. Opening one scrolls to
  the current font, and long font lists scroll smoothly.
- Screen readers read out the row you move to in the command palette, Go to (⌘L) and the other pick lists (open a
  pane, unread threads, an extension's quick open).
- Sliders, in Settings and in an agent's UI, mark their stops on the track when stepped, and take a finger anywhere
  near them on a phone.
- Settings' sections move with the arrow keys, and an agent's choices with the arrow keys within them (Enter or Space
  picks).

### Fixes

- The send button stays round when the composer is short of room, as do other icon buttons, instead of being squeezed.
- The sidebar's Archived list says why when a machine couldn't list its archived threads, rather than looking empty.
- On a phone, the page no longer zooms in when you tap into a field, so the New thread dialog fits the screen.
- On a phone, buttons and rows take one tap, not two: controls that showed on hover (the sidebar's +, ··· and fold
  carets) are always shown there.
- On a phone, the bar at the top is drawn cleanly under the status bar, its ☰ and + plain icons, and full-screen
  dialogs keep clear of the status bar and the home indicator.
- On iPhone and iPad, a link to a thread shows its status dot right before its title again, not spread across the line.
- On a phone or tablet, the keyboard no longer pops up over what you just opened: the New thread dialog, a thread,
  the palettes, a pane or a blank page leave their fields alone until you tap one. Used with a keyboard or trackpad,
  an iPad or a touchscreen laptop puts you in them as a computer does.
- On a phone or tablet, the focused pane no longer wears a blue ring while you tap; with a keyboard or trackpad it
  does.
- On an iPhone's home screen, the top of the page is no longer blurred under the status bar: the bar at the top now
  runs up under it in its own colour.

## 0.1.7

### Fixes

- Stopping a thread no longer loses the messages you'd queued: they come back into its composer, with their files.
  Messages another thread queued are withdrawn, and the thread says so.
- Allowing a remote machine's profile UI works again for profiles from a profile source.
- With panes stacked, the thread's tab stands apart from the stack's tabs.

## 0.1.6

**Upgrading:** the `preview` and `artifact` panes are now one, `browser`, with the same params (`{ url }` or
`{ path }`). Change a script or extension that opens the old kinds, and a profile going without `web-panes` to go
without `browser`. Sites start signed out, and ask again for what you'd allowed them.

### Browser

- Preview and Artifact are one Browser pane with an address bar: click it to type an address, a host like
  `localhost:5173`, an HTML file in the working folder, or a search. ⌘T, or Browser in the pane menu, opens a blank one.
  Settings → Browser picks the search engine.

### Profiles

- Install profiles from a git repo or a folder: `superego profile install git:github.com/<owner>/<repo>`, then
  `profile update`, `profile remove` and `profile sources`. Settings → Profiles says where each comes from.

### Web access

- Choose the host it's reached at (`web.host`), and on a machine running more than one tailscaled, which tailnet serves
  it (`web.tailscale.socket`).

### Fixes

- A profile linked somewhere new loads from there, instead of failing until the daemon restarts.
- A window reconnecting to a restarted daemon no longer misses what a profile's extensions bring.

## 0.1.5

**Upgrading:** extensions and profiles need `api: '^4'` (the extension API is now 4.0); one still on `'^3'` is refused
until it's changed. A tool view that shows `result.images` gets image references to show with `ImageFrame` (or read
with `image.read`), not base64.

### Images

- Threads with big images open fast: images show as thumbnails made on their machine as you scroll to them, and only
  the thumbnail crosses to a remote machine. The lightbox loads the full image.
- A very tall image, like a full-page screenshot, shows its top with Open to see it whole.
- Images keep their place while they load, and an image you sent opens in the lightbox.

### Preview

- Pages can ask for the camera, the microphone, notifications, or to reach apps on your Mac (as Okta FastPass does):
  Preview asks you under its toolbar and remembers your answer per site. Settings → Site permissions lists them.
- A proper browser toolbar: back, forward and reload as icon buttons, the address in a quiet pill, and a button to open
  the page in your browser.

### Panes

- A pane's tab is set apart by a faint tint instead of a line, with a soft shadow when content scrolls under it.

## 0.1.4

**Upgrading:** CSS in a profile or extension that draws its own status dots with `--superego-status-dot` needs
changing: that variable is gone. Use `superego/ui`'s `Glyph` or `StatusGlyph` instead (`api: '^3.1'`).

### Thread states

- Threads read like an inbox: an unread title is bold with a mark before it, and the row names what's wanted in a
  word: Question, Permission, Sign in or Failed. The same words appear in the title bar, ⌘U, the menu bar,
  `superego threads` and `superego unread`, and notifications.
- A working thread has a spinner before its title, and all spinners turn in step (still under reduced motion).
- Every state has its own shape, so none is told apart by colour alone.
- A thread working quietly for another shows a small grey spinner, and nothing new once it's done.
- An offline machine's threads show at half strength; Settings no longer marks the machine as failed.

### Sidebar

- Pin a thread from its right-click menu, the title bar or ⌘K: it sits under Pinned at the top, across projects and
  machines, and at the top of its own project. Drag to reorder. Hide Pinned from the sidebar's ··· menu.
- Collapse Pinned, a project, or a thread's sub-threads from the caret beside it (or ← and →). A collapsed group says
  how many it holds and whether any needs you.
- Sort the sidebar alphabetically.

### Finding threads

- ⌘U lists the unread threads, what needs you first, with each one's question or recap. The bell opens the same list.
- Type `@` in the composer to mention another thread or a file: the agent is told what it is and how to read it.

### Preview

- Preview shows a page as your browser does: sign-in, redirects and cookies work, and pages that refuse to be framed
  load. It has back, forward and reload, and shows where the page is now. Artifacts show the same way.
- Focusing a Preview or Artifact pane no longer puts you in the page: press Return, or click into it.

### Fixes

- An image too big for the model (a long pasted screenshot, a large photo) no longer breaks its thread: it's sent
  scaled down, and one the model still refuses is left out, with a note. Threads stuck on such an image work again
  from their next message.
- Preview and Artifact panes keep their page when you switch threads, open Settings or rearrange panes, and an
  artifact reloads when its file changes.
- Suggestions over the composer no longer turn see-through on hover.

## 0.1.3

### Fixes

- Signing in with ChatGPT works in the app again, and so does renewing the sign-in: threads no longer fail with
  "OAuth refresh failed for openai: Cannot find module …openai-chatgpt.js".
- The pane menu in the title bar highlights its items under the mouse and from the keyboard again.

### Panes

- ⌘⇧P opens a pane beside the thread: pick one of the pane menu's by typing a few letters. Change its key in
  Settings → Keyboard.
- Changes can show what's uncommitted, what's staged, everything since the branch left main, or since its upstream:
  pick it in the pane's header. A thread on a branch opens on "Since main".

### Machines

- A thread on a remote machine knows when your window is on another computer: it no longer hands you a `localhost`
  address that only works over there, or takes a `curl` on the machine as proof it works for you.
- Preview shows a remote machine's `localhost` pages: the app forwards the port to this computer, at the same port when
  it's free, so your browser here can open it too.
- A remote machine can run a release instead of main: `scripts/install-machine.sh --release` installs the release's app
  on a Mac (no checkout needed), or checks out the release's tag on Linux. Updating such a machine moves it to the
  newest release.

## 0.1.2

**Upgrading:** extensions now need `api: '^3'`. A profile's own extensions that still ask for `^2` won't load until
their `about` is updated.

### Agents and Ego

- Agents can no longer give your consent for you. Allowing an MCP server command, a project profile or web access only
  works from the window, or from your own terminal.
- Ego hears back from the threads it starts and tells you what was actually built and how to try it.
- Ego waits for an MCP server to be running before saying it works, and asks before using a server in every thread.
- Agents can draw lists: rows with a status, a thread link and buttons.

### Building extensions

- `superego extension new` has starters for a tool (`--tool`), a pane (`--ui`) and a sidebar mark (`--badge`).
- Extensions' views are drawn from the same blocks agents use, with inputs and buttons that run the extension's own
  actions.
- The guide is split into topics that agents can read whole, with a new topic on the thread tools.
- `superego/testing` gives a thread the profile under test, and can read a thread's facts and tool calls.

### Fixes

- The window says when it runs a newer build than the app, and offers a restart.
- `superego read --wait` waits on the daemon instead of polling.

## 0.1.1

### New & Improved

- Notifications and the app icon's unread count are built into the app, with one unread list behind the rail, the
  bell, ⌘. and `superego unread`.
- ask_user and the agents' UI tools share one queue of questions above the composer.
- Failed tool calls show the error, not the raw wrapper around it.
- Pane kinds like Preview and Artifact are known before any window connects.

### Fixes

- Agents can't pass an outside agent's request on to Ego to change your setup.
- The desktop notifies you of what happened while a machine was away.
- Reloading a window no longer leaks its watches or loses a notification click.
- Closing the daemon waits for everything it was saving.

## 0.1.0

The first test build: Superego runs agent threads in projects on this Mac and on machines you reach over ssh, with
panes beside each thread, worktrees for parallel work, MCP servers, notifications, multiple windows (⌘⇧N), a resizable
sidebar, Ego to set things up, and extensions and profiles to make it yours.
