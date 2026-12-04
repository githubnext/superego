# Changelog

## Unreleased

- **Upgrade:** rail buttons, sidebars and spaces are gone from the extension API: a view placed in `sidebar`, `rail` or `drawer`, or a `superego.space`, now shows a problem on its extension's row in Settings → Extensions; make it a pane. Your layout's entries for those places are dropped. (`RailButton`, `useRailShortcut`, `section.show`, `space.open` and `projects-sidebar.focus`, now `project.focus`, go with them.)
- **Upgrade:** Ego is now the Superego agent: `superego do ego.ask` and `ego.clear` are `superego-agent.ask` and `superego-agent.clear`, and its MCP tool is `superego-agent_ask`. Your conversation with it and its switch are kept; a profile that leaves out `ego` should say `superego-agent`.
- **Upgrade:** a profile that extends another now keeps that one's `without` only until it says its own: its own list replaces the other's, so `without: []` brings back what the other left out. If yours adds to the list, repeat what the other leaves out.
- **Upgrade:** a profile lists only extensions in its own folder: one that lists another's (`../default/run/daemon.ts`) no longer loads. Install a shared one instead, in a profile source's `extensions/<name>/`, and every thread has it.
- **Upgrade:** profiles are no longer global (`global: true`): an extension whose sidebar, spaces and tools should be part of the app is installed instead, in a profile source's `extensions/<name>/`, and a profile keeps its prompt. A profile that still says `global` loads, and says so in Settings → Profiles.
- **Upgrade:** a default profile you picked for a folder is now its project's setting, the same on every machine: make the folder a project, then pick it again in its Project settings.
- **Upgrade (extension authors):** what went with the rail now says so: calling `superego.space` or drawing `RailButton` (and the like) fails with "gone in 5.73: make it a pane", shown on the extension's row in Settings → Extensions, or on the profile's row in Settings → Profiles for a profile's own UI. A data view that fits a gone place and another is shown in the other.
- **One sidebar.** Your projects, with Superego's own conversation and Settings at its foot; the rail is gone. A project's row opens its conversation, its lanes and other threads under it. ⌘1–⌘9 open the projects in order, ⌘0 Superego, ⌕ (⌘L) every thread.
- The sidebar's button sits right after the window's buttons, back and forward at the sidebar's edge.
- **All threads** (⌘L, or ⌕ in the sidebar): every thread in one list, newest first under the day, each saying where it lives (its project, a lane of it, or its folder). Type to search titles, projects and folders, ⌥A to add the archived, ⌘⏎ to open one beside the thread you're in. On a phone it's a full-height sheet.
- **Collapse the sidebar** with ⌘/ or its button to a narrow column: a group per project, a button per thread showing its status; point at one for its card, click to open it. Drag its edge past the column to hide it; ⌘/ brings it back collapsed. A window too tight for the open sidebar collapses it by itself.
- Point at a thread in the sidebar to see its card.
- On a phone, the drawer is the desktop sidebar, a little bigger, with the thread peeking out beside it; swipe a thread's line to pin it, archive it or see more.
- Next and previous project go through the sidebar's projects in order, each at its conversation.
- Fix two rows lit in the sidebar while Settings shows.
- Notices (an update ready, a restart required) sit at the sidebar's foot, above Superego.
- Superego's caret unfolds your threads outside any project over its row, the most recent first, then "N more · All threads". Folded, the one you're on stays in sight.
- A project's row says "needs you" whenever something waits on you in it (a decision, a stalled or failed lane), even while its conversation is quiet.
- A project's conversation is titled as the project in the title bar (🧾 Ledger · Question), without its plan's title or a profile chip; Superego's own shows its mark.
- Right-click a project for New thread in it.
- Maximize is remembered per thread: a thread you keep maximized (a Mail pane, say) is still maximized when you come back to it.
- Home has Give me a briefing beside its modes: Superego says what needs you, what landed, what's running and what runs next, across every project and machine.
- Your pinned projects, and the sidebar's order, folds and focus, carry over from the Projects sidebar; the rail's and the Threads sidebar's old settings are cleaned up.
- ⌘0 (Ctrl+0) opens Superego everywhere: the View menu's Actual Size no longer takes it.
- A thread whose news couldn't be worked out says so and shows as unread, rather than keeping a stale status.
- Fix an empty project conversation saying the conversation had already started when it was another thread: it goes by the project's conversation profile, not Lead's.
- Superego's row at the foot of the sidebar and ⌘0 are there only while its agent is on, instead of failing when it's off.
- All schedules opens from ⌘K, and from Home's Next up heading.
- Settings → Profiles says why a profile's UI didn't load or start.
- Fix a schedule's message no longer saying which schedule and run it is.
- Install an extension for every thread, whatever its profile: put it in a profile source's `extensions/<name>/` (or `~/.superego/user-extensions/<name>/`), with `daemon.ts` and `ui.tsx`. Settings → Extensions lists it with a switch, and a profile can still leave it out.
- A profile can give its threads extensions from their first turn rather than on request: `load: ['processes']`.
- Agents start with fewer instructions: most extensions (Browser, Processes, Canvas, Terminal, GitHub, Schedules, thread tools) are a line each until the agent loads one when the work calls for it, and then stay for the rest of the thread.
- An agent knows which extensions its thread doesn't have and why (switched off on this machine, left out by a profile, another profile's), and can tell you how to get one when you ask for what it brings.
- **Projects sidebar.** Pick a project and talk to its lead; the Threads sidebar is a click away. It comes up the first time you make a project. Nothing starts a lead for you: a project with no lead on this machine (a new one too) opens an empty conversation with Lead, and your first message starts it.
- **Canvas.** A board beside any thread (pane menu → Canvas): the agent puts directions on it as pictures of its pages, and you move, resize, circle, draw on and pin notes to them, then send your notes back as one message with a picture of them. Prompt from the bar at the bottom to make images, with the frames you select as what they're made from; each new image sits beside its inputs, joined by a line. Images are made by OpenAI: set a key in Settings → Canvas, or export OPENAI_API_KEY in your shell.
- **A project's conversation.** Each project has one on each machine, the thread its row opens: titled after what it's working on, its board beside it, and saying "Ledger asks" or "Closed in Ledger" rather than "the lead". It runs on Lead unless you pick another profile in its Project settings (Conversation profile). The lead threads you had are kept as each machine's.
- **Lead.** A profile that runs your work through parallel threads and keeps a board of it drawn as a git graph: what landed above a Now line (with what the lead itself is running, such as a check on main), lanes at work branching off and merging into what waits on them, gates for your OK and scheduled work with its next check, each lane badged with what it's at (Test, Push, Deploy…). Your decisions and lanes' questions show on their lane, with their options; Answer one in your own words with Other…, or Mention it (m) in the message box to talk it over in the thread; Show context (o) opens the thread each was asked in, at the question. Clear landed (x) takes what's landed or done off the plan, and the lead plans without it. Pick it in New thread or make it your default; set how many lanes run at once, and as which profile, in Settings → Projects.
- A lead is quieter: it lands, archives and puts a lane's report on the board without a message to you, and speaks for a decision, a failure, a caveat worth reading, a wave done or a push. A lane started from the queue, a machine back or a lane you took over is a folded line, not a card.
- A thread that an extension or another thread woke (a lane's report, a schedule, a process ending) is unread only if its agent said something, not every time it handled one; and each stretch of that routine is one line ("Landed Docs, Icons"), opened to see it.
- The lead's board keeps each lane's report on its row, with its proof: the checks it ran (and whether they came after its last edit), the screenshots it looked at, and what it says is worth knowing. A lane whose proof falls short (a failed or stale check, or one its report names that never ran) isn't landed until it runs them again, or the lead lands it anyway knowing why. Click a name on the line to see its row.
- Fix a lead landing a lane whose proof couldn't be read, or that changed code and ran no checks: it's sent back as short, unless the lead lands it anyway. A check piped through `tail` counts only as its output says, and a rebase that conflicted or a `sed -i` after a check makes it stale, as an edit does.
- Land in a lane's own thread says where the lane's proof falls short before you press it.
- Land (the lead's, or in a lane's own thread) lands a lane main has moved past without a round trip: its branch is rebased onto main and landed, and only sent back when that conflicts, the files named. Archiving it then deletes its branch.
- A lane's proof counts only its checks (tests, typecheck, smoke, look, lint): a script it tried something with no longer holds it back, and a narrow test run while it worked stands down for the wider one it ran at the end.
- Fix a schedule's thread, or one started from the command line, becoming a project's conversation when its own was archived. A `lead` profile you add is picked up for projects' conversations without a restart.
- Fix a project's conversation going missing when one of your machines ran an older Superego.
- Fix a quiet lead hiding a failure: a lane that errored, failing checks or a failed process stays in sight in the thread and makes it unread, though the lead said nothing. A folded line says how many of its steps failed.
- Rename a project's conversation and it keeps your title: the lead no longer retitles it from its plan.
- **Lanes on other machines.** A lead can run a lane on another machine you reach over ssh ("start it on workbox"): it works in the project's checkout there, from this machine's unpushed main, and the lead hears when it finishes, fails or asks, as from a lane here. The lead lands its work here with a fast-forward, rebasing it onto main first when main moved on. Set which machines take lanes in Settings → Projects → Lanes may run on; the lane cap is each machine's. Both machines need this version of Superego.
- Wrap long lines in a message's code blocks with the button beside Copy: it sticks for every block. Plain text and Markdown blocks wrap by default, code doesn't; change either in Settings → Appearance.
- On Linux and Windows, Alt+1–9 pick a question's options, send a suggestion, pick in a list and go to New thread's fields; Ctrl+1–9 go to the rail's tabs. On a Mac it's ⌃1–9, as before.
- Fix Ctrl+I, Ctrl+P, Ctrl+T and Ctrl+U on Linux and Windows each doing two things: they're thread details, Open a file, New browser and Unread threads there, as ⌘ ones are on a Mac. The Mac's ⌃ shortcuts on those keys (focus the prompt, focus the sidebar, scroll up, the navigator's Projects and Threads filters) have none there.
- Fix Ctrl+N, Ctrl+P, Ctrl+K and Ctrl+U on Linux and Windows also moving through the list in Commands, Go to and quick open: there they're only New thread, Open a file, Commands and Unread threads; the arrow keys move. And a key a list takes (⌃D in Go to) no longer runs the window's shortcut on it as well.
- New project offers to create a folder that doesn't exist yet (Create it, under the Folder field), on any machine with this version.
- Fix the Projects sidebar leaving out a lead's lane that works in a folder outside the project: it's listed under its lead, as its other lanes are.
- Fix the fold chevron of a task, a run of steps or a step sitting against the pane's edge in a narrow thread: it's after the title now, on the same line.
- The agent's cards on the canvas are notes you can read: each shows its first lines (a table as a compact grid, how many questions it asks), and a click opens it whole in a drawer beside the board, where you can select and copy it; in a narrow pane it opens over the board.
- Comment on the agent's notes on the canvas: pick words in a note you're reading and say something about them, or pin a note on the board (C); they're sent with your other notes.
- The canvas's prompt box is "Generate more…": ask the agent for a round of pages from the frames you selected, with no OpenAI key, or switch to Images; without a key, Images says where to set one.
- The canvas's Send sends: no preview to read first, just a box for anything you'd like to say with your notes.
- The canvas's tools show their keys (V, H, C, O, P), and the keys keep working after you write a note or leave the prompt.
- At 100% the canvas shows a page at its own size; the canvas's headings, the brief and the agent's notes are drawn larger, so they still read zoomed out.
- Fix pen strokes, circles and lines on the canvas growing fat and coarsely dashed as you zoom in: they keep their width on the screen.
- Fix the Canvas pane showing a blank board: it opens fitted to the brief and the agent's frames, also on a canvas left at a view that shows none of them. A frame whose picture can't be read says why.
- A lead's lanes on other machines sit under it in the Projects sidebar, that machine's chip after them, and no longer among that machine's own threads. A lane's title bar names its lead and its machine ("from Superego on Mac"); click it to go there.
- A lead hears from its lanes on other machines the moment they finish, fail or ask, rather than up to 30 seconds later, and is told once when an unreachable machine is back.
- An empty conversation not started yet (a project's lead, say) has a Send button, as a thread's message box does.
- Name the machine a project's lanes run on in its Project settings (Lanes run on): the lead starts them there unless told otherwise.
- Name this machine in Settings → This machine: it's what a lead calls it to its lanes on other machines, instead of a hostname that may mean nothing. Renaming it doesn't disturb lanes at work.
- Write to a lead's lane on its own machine and it's yours: the lead is told once and stops hearing from it.
- Land a lane from its own thread: once it's done with work its lead hasn't landed, Land is above its message box, here or on another machine, and also once you've taken it over. It lands on the lead's machine as the board's Land does, says where it landed (or why not), and the lead is told.
- A lane on another machine whose lead is gone (archived, or its machine gone for good) becomes an ordinary thread there after three days, unread once it finishes.
- A machine whose Superego data folder was copied from this one (a cloned VM, a restored backup) is refused with how to give it its own, rather than taken for this machine.
- The lead's board shows its lanes on other machines as rows like any other, the machine's chip after the title, with what each is doing there; answer a lane's question, Show context or Mention it as for a lane here. A lane whose machine is out of reach stays on the board, muted, saying since when. One that's done with work to land has Land (l).
- A lead lands every lane itself, here or on another machine, with a fast-forward onto main in your main checkout. It won't land a lane with uncommitted work, or while your main checkout is on another branch or has uncommitted changes to files the lane changed, and says which.
- A lane on another machine always works in a worktree from your main, briefed how to land it.
- Fix a lead never hearing a lane on another machine finish when its daemon stopped or stumbled at the wrong moment.
- Fix a lead waking twice each time your laptop sleeps and wakes: a machine is said unreachable only once it's been for two minutes, and its coming back is said with the next report.
- A lead is told when its lane on another machine is archived there (or from the board) with work not landed, with its branch; the board keeps it until it's landed or let go.
- Fix pressing Land on the board while the lead lands the same lane failing confusingly.
- The board says when it can't keep up, and why; a lane on another machine that stalls is drawn stalled.
- Fix lane_start refusing every lane once the machine a project's lanes run on is no longer one lanes may run on: they start here.
- Fix mentioning a question of a lane on a machine whose name has a slash in it.
- Fix the board's spinners wobbling around their node as they turn; a spinner anywhere now turns on its own centre.
- Fix a long question on the lead's board breaking its layout: the question reads as Markdown, a few lines with "more" to read it whole, and each option's description sits under its label at full width.
- A decision on the lead's board is one question, also a card at the end of the lead's thread: answer it in either and it's answered in both, and where the lead asked it says so ("Answered on the board: Hold").
- Answer a lane's question on the board and the lane says so ("Answered on the board: Wipe"), linking back to the board.
- The lead's own question shows on its board too, answered there as in its thread.
- The lead asks each question once: it no longer repeats a board question in its message or asks it again, and won't put a lane's question on the board a second time.
- Pick the profile new threads start with in Settings → Profiles, and a project's own by right-clicking its heading in the sidebar (or `superego profile default`). New thread shows which one it'll use.
- A project's lead always runs on Lead (your own `lead` profile if you have one) and is named after the project.
- Each machine can have its own lead of a project, and two machines' leads no longer take the project from each other.
- Upgrading keeps every machine's lead of a project, not only the one that took it last.
- A project removed from one machine no longer lists that machine's lead on the others.
- An empty lead conversation says which machine it's on and names the project's lead on another machine.
- An empty conversation (a project's lead before it starts) lets you pick its profile, model and thinking beside Attach before your first message. Pick another profile than Lead and it starts as an ordinary thread.
- Pick the machine an empty conversation starts on, beside Attach: a project's lead offers each machine with a folder of the project (offline ones greyed) and moves to its folder there, keeping what you typed and attached.
- An empty lead conversation suggests up to three ways to start, from the folder's recent work, its open tickets and the project's other leads. Click one to send it, or right-click to edit it first. They're asked only of your Quick model or a light one, and use your other machines' leads only if you turn on Settings → General → Prompt suggestions → Use other machines' leads for openers.
- A project running on several machines (a lead or a thread on each, not just a folder) lists each machine's lead under it, with what each is doing. Clicking the project opens the lead you last opened; its word is the most pressing across them. A project running on one machine reads as one, its machine named only when it isn't this computer.
- Machines in the Projects sidebar are a two-letter chip in their colour after a project's name or a thread's title, two machines with similar names told apart ("wb" and "ws"); point at it for the full name.
- Every project lists all its threads under it, newest first by when they started, so they no longer jump around or fold after three.
- The Projects sidebar lists each lead's lanes under it (on several machines, under that machine's lead), and any thread's own sub-threads under it, as Threads nests them. Fold a lead's lanes by its arrow; ⌘⇧[ / ⌘⇧] go through them as shown.
- Fold a project in the Projects sidebar by its arrow (or ← and →) to keep just its row and what it's doing; folds are remembered, and ⌘⇧[ / ⌘⇧] skip what's folded away.
- The Projects sidebar has Pinned at its top, the same pins as Threads: pin or unpin a thread by right-clicking it (a project's row pins its lead). Pinned folds, ⌘⇧[ / ⌘⇧] go through it first, and Show pinned is in its ··· menu.
- Projects with no threads sit at the bottom, dimmed; they still open as before.
- Pin a project from its right-click in the Projects sidebar: pinned projects sit at the top, in the order you pinned them.
- Start a project's lead on any of its machines from its right-click in the Projects sidebar: New lead on ▸ lists each machine with a folder of it, in its colour; one that already has a lead says so and opens it. On one machine it's just New lead, or Open lead.
- Focus on a project from its right-click: the Projects sidebar shows only that project and its pinned threads, Threads narrows to it too, and ⌘⇧[ / ⌘⇧] stay inside it. × on the Focused bar, or Esc in the sidebar, shows every project again.
- ⌃T puts the keyboard in whichever sidebar is shown, Threads or Projects, on the selected row: ↑ ↓ move, ⏎ opens, ← → fold. ⌃T again or Esc goes back to the message box.
- A machine going offline no longer takes its leads and projects out of the Projects sidebar: they stay, muted, saying "offline", after a reload or restart too.
- Fix the Projects sidebar on a phone: each thread is one line with its time at the end, in evenly spaced rows. The drawer fills the screen, and its foot is two capsules: your sidebars, then Commands and Settings.
- A project with no lead says "No lead yet" instead of "new".
- A project with no lead yet says "new"; one whose leads are all on machines that are offline says "workbox · offline".
- New project on a folder whose repository is already a project on one of your machines offers to add the folder to that project (pick which, when it's several), or to make a separate one that stays apart from all of them.
- New project says so when it can't tell whether the folder's repository is a project already.
- Sending an empty conversation's first message shows "Starting…" until the thread is there, instead of a blank screen.
- New thread opened as the window starts fills in the folder once your threads are listed, instead of leaving it empty.
- A thread that finishes opening behind a dialog (New thread, the palette) no longer takes the keyboard from it.
- An empty lead conversation you come back to after its machine got a lead offers to open that lead, instead of starting a second one.
- Files attached in an empty conversation stay with it when you go elsewhere, as its text does.
- Fix a project's icon briefly showing its old image after you changed it.
- Mentioning a thread with @ shows its profile beside its title, so a project's lead and another thread of the same name are told apart.
- Make a project of a folder with `superego project add`, and rename it, give it an icon or more folders (`superego project`). A repository with a committed `.superego/project.json` is one wherever it's checked out.
- A project is one project on all your machines: a checkout elsewhere joins it by its committed `.superego/project.json`, or by the same git remote (not a fork's), and a rename, icon or setting reaches every machine. Undo a join from its heading's right-click or `superego project unjoin`.
- Add a folder on another machine to a project: `superego project path add <dir> -m <machine>`.
- `superego machines --timeout <seconds>` lists your machines without waiting the full 15 seconds for one that doesn't answer.
- **New project** (⌘K): pick a folder, name it and give it an icon: an emoji, any Phosphor icon by name, or an image. Make it a project on a folder's heading opens it too.
- Projects show their icons in the sidebar.
- A project's row in the Projects sidebar says "needs you" or "has news" from what's unread in it: its lead, a lane's question, any other thread of it, and the lead's open decisions. It no longer sticks on "needs you" after a lane failed that its lead has dealt with, and it clears wherever you've seen it.
- A project's unread threads show bold with their status, as in the Threads sidebar.
- The Projects sidebar's foot counts the threads outside projects and how many of them are unread ("8 outside projects · 2 unread", "1 thread outside projects"), and the Threads button's dot beside it marks only those.
- ⌘⇧] and ⌘⇧[ go down and up the sidebar you're in: in Projects, each project's leads and threads, as it lists them. The thread you're on always shows under its project there.
- Right-click a project's heading in the sidebar to edit the settings extensions add (Project settings…).
- Rename a project or change its icon with Edit project…: right-click it in the Projects sidebar or its heading in Threads.
- Fix two repositories with the same folder name sharing a worktrees folder: a project's worktrees go under its own.
- A thread started where the projects list or a repository's `.superego/project.json` can't be read starts anyway, and says why in the thread.
- An extension's error after setup (a failed new-project hook) shows under it in Settings and in `superego extensions`.
- Profiles that ship with Superego show in New thread and Settings → Profiles, marked as Superego's. Make one your own with a profile of its name that `extends: 'app:<name>'`.
- A profile that extends another keeps the other's panes and tool rows: no more symlinking its files.
- Hold ⌥ while dropping files on the message box to type their paths instead of attaching them.
- The sidebar's Archived lists the 50 most recently archived threads, then a link to search them all in ⌘L.
- Clicking a suggestion sends it right away; right-click one to edit it before sending.
- Archive a thread from the message box with `/archive`.
- The pane map in the title bar shows what's in view: drag it to scroll the panes, or click a bar to jump to that pane.
- Suggestions are sharper: none while the agent is still on it or waiting on something it handles, short answers to what it asked, `$ship` or `$commit` when work isn't landed, and Archive or a scheduled check when those fit. Archive is never offered while a thread has uncommitted or unpushed work.
- Lead no longer suggests archiving or starting over: its suggestions are about the next step. A `lead` profile of yours that extends it does the same.
- Fix a merged pull request offering to archive a thread whose work it wasn't, such as a lead merging a lane's: Archive this thread shows only once the thread's own pull request merges, and never while it has threads of its own at work.
- Fix an empty gap between a thread's last message and the message box.
- Fix the phone's sidebar scrolling sideways when its bottom bar had too many buttons: what doesn't fit goes to a ··· menu.
- Fix a hard line cutting through a thread's text under the phone's top bar: it fades out smoothly as it scrolls under.
- Fix typing in the thread's prompt scrolling its panes back to the start while the thread is kept in view.
- A thread opened beside another (⌘-click a thread link) is read-only there and says so: its questions can still be answered with their buttons, and **Open thread** shows it in full, with its composer and its own panes. A plain click on a thread link opens it in full, as before.
- Messages from another thread or an extension fold into one line saying whose they are. Click to read the whole message.
- Fix profiles whose `extends` come back round to one another: the profile is refused, naming the chain.
- Profiles can shape their threads' prompt suggestions with `suggestions`: `false` turns them off, `commands: { archive: false }` never suggests `/archive` (also `clear`, `schedule`; a finished thread that may not be archived is offered `/clear`, Start over, instead), and `guidance` tells the suggesting model what kind of thread it is.
- Extensions (API 5.40): orchestrate threads: a profile's own threads through `extends` (`threads.list({ mine })`), the tool call a thread is in (`threads.activity`), threads started without an extension (`without`), the default profile for a folder (`profiles.defaultFor`), and a worktree's state (`worktrees.status`).
- Extensions (API 5.41): projects: `superego.projects` (list, get, update, `onCreated`), project settings of their own (`superego.projectSetting`), and a thread's project on its `starting` draft and in `ThreadInfo.project` (`id`, `icon`).
- Extensions (API 5.42): a profile's `scope` may be `app`, one of Superego's own.
- Extensions (API 5.43): `useThreadAsks` gives another thread's questions and permission requests, to show and answer in a pane.
- Extensions (API 5.44): `useComposer().send(text)` sends a message through the composer.
- Extensions (API 5.45): a `profile` setting picks one of the machine's profiles, or none; a daemon half's settings declared as data (`settings`) show in Settings before a thread loads its profile; `<ThreadRef glyph={false}>` leaves out the status glyph.
- Extensions (API 5.46): projects across machines: `Project.joined`, and a project's default profile is its `profile` setting (`ProfileDefault.project` says which project).
- Extensions (API 5.47): `threads.list({ mine })` finds a profile's threads before it loads, archived ones too; `profiles.find(cwd, name)` says whether a profile has your half; `threads.send(…, { from })` signs the message for the agent, so send bare words.
- Extensions (API 5.48): `ProjectIcon` draws a project's icon; `useShell()` is stable, with `showSection(id)` to show another sidebar and `newProject()`; the `project.created` window event (`first` once), and the `section.show` and `project.new` window actions.
- Extensions can take a still of a web page as the thread's agent may see it (`superego.pages.capture`), a profile's too: off-screen, in the app, under the same site rules.
- Extensions can send a message with files (`threads.send`'s `attachments`), and what they tell the agent alone (`context`) no longer shows in the message.
- An action's files are logged by name and size, not their contents.
- A sidebar extension says which threads it marks unread itself (`useCovers`), and other sidebars' rail buttons leave those out of their marks (`covered`).
- A sidebar extension says what ⌘⇧] and ⌘⇧[ step through in it (`useSteps`), and `useAllProjects()` reads every machine's projects.
- Extensions can open Edit project (`useShell().editProject()`, the `project.edit` action).
- `useAllProjects({ offline: true })` keeps a machine's projects, as last heard, while it's offline, across reloads too.
- Extensions can keep a project setting per machine (`projectSetting({ machine: true })`), open an empty conversation whose first message starts a thread (`useShell().draftThread`), and hear a project made in New project (`project.made`).
- `superego extension test` runs a profile folder you're in that no source lists (a worktree of your profiles), and a profile's dialogs and menus open in its tests.
- Extensions (API 5.51): `ThreadInfo.archivedAt` says when a thread was archived, `thread.archived` lists the most recently archived (`limit`, with the `total`), and the `app.navigator` action's `archived` opens ⌘L with archived threads listed.
- Extensions (API 5.55): a draft's `heading` and `note` say what its screen shows, and the `draft.below` slot draws under its composer, whose `useComposer()` sends the first message.
- Extensions (API 5.58): `superego.complete({ fallback: false })` runs a quick completion only on the Quick model or a light one, never the thread's own.
- Extensions (API 5.59): `thread.draft` takes the draft's `options`, as `useShell().draftThread` does.
- Extensions (API 5.60): `superego.problem(message)` tells you something went wrong after setup, under the extension in Settings and in `superego extensions`. Lead uses it when it can't remember a project's lead.
- Extensions (API 5.61): `threads.activity` gives the call's whole `command` (every line), beside its first-line `subject`.
- Extensions (API 5.62): ⌃T and Esc in a sidebar view are the window's (`focus.sidebar`, which replaces `threads.focus`): Esc gives the prompt the keyboard back unless your view handles it and calls `preventDefault`. Window actions can focus a sidebar by its id (`focusSidebar(id)`), list them (`sidebars()`) and leave one (`leaveSidebar()`).
- Extensions (API 5.63): `thread.select` shows a thread at a tool call (`call`) or a question it asks (`ask`), scrolled there and lit.
- Extensions (API 5.64): `insertInComposer(where, text)` puts words (a mention, say) in a thread's message box where its caret was, and gives it the keyboard.
- Extensions (API 5.65): threads on other machines for one of yours: `thread.start`'s `parentAt` (a parent on another machine, kept as `ThreadInfo.parentAt`, quiet there while it works for it), the `thread.activity` method, `machines.git.mirror` and `machines.git.fetch` (this machine's main copied into a project's checkout there, a branch fetched back), a worktree started from a ref (`options: { worktrees: { base } }`) and `WorktreeStatus.tip`, and `testDaemon({ reaches })` for two machines in a test.
- Extensions (API 5.66): follow another machine's threads live (`superego.machines.watchThreads`); `superego.machine.name`, what this machine calls itself; `describeReport` and `reportExcerpt` from 'superego', to word a child's report as Thread reports does; a project setting declared again replaces the one before (its choices as they change), and `projectSetting` returns how to withdraw it.
- Extensions (API 5.67): `machines.git.mirror` writes `refs/superego/mirrors/<this machine's id>/main` (`ref`), the same whatever the machine is named, and `machines.git.fetch` fetches into a ref of each fetch's own. Thread reports 1.1's `thread-reports.claim` keeps a thread started from another machine its parent's and says which the user took over; Worktrees 1.4's `WorktreeStatus.problem` says when the ref a worktree started from is gone.
- Extensions (API 5.69): an ask can stand beside the conversation (`Ask.aside`): its card answers it and the composer stays the thread's; an ask answered elsewhere is told where (`pick(index, from)`, `reply.send(text, from)`), and Agent UI's questions and forms say so where they were asked.
- Extensions (API 5.71): a quiet notice (`threads.notice(…, { quiet: true })`) is routine: folded to a line, never unread. A tool row's `done` names what a call did on a routine stretch's line. `silent()` in `superego/testing` scripts a turn that ends without a word.
- Extensions (API 5.72): a profile's slot can draw in the threads its threads started too (`slot(…, { children: true })`), here or on another machine.
- Extensions know which machine they're on (`superego.machine`: its id and hostname).
- `project.folder` tells what a folder would be as a project (its root, its remote, the project it's in), and `project.create`'s `apart` keeps a new project separate from others of its remote; extensions and `superego do` both have them.
- A profile that extends one of Superego's own (`extends: 'app:lead'`) loads in its tests (`testDaemon`), as it does in the app.
- Extensions (API 5.74): a notice or message can say something failed (`threads.notice`'s and `threads.send`'s `failed`), so it's never folded away as routine and leaves the thread unread. `threads.rename` leaves a title the user gave, and answers whether it renamed.
- Fix a profile's `claudeAgent` failing its type check (`superego extension test`, an editor): it's typed as the other profile keys are.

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
