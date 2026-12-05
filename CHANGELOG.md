# Changelog

## Unreleased

- **Upgrade:** Ego is now the Superego agent: `superego do ego.ask` and `ego.clear` are `superego-agent.ask` and `superego-agent.clear`, and its MCP tool is `superego-agent_ask`. Your conversation with it and its switch are kept; a profile that leaves out `ego` should say `superego-agent`.
- **Upgrade:** a profile that extends another keeps that one's `without` only until it says its own: its own list replaces the other's, so `without: []` brings back what the other left out. If yours adds to the list, repeat what the other leaves out.
- **Upgrade:** a profile lists only extensions in its own folder: one that lists another's (`../default/run/daemon.ts`) no longer loads. Install a shared one instead, in a profile source's `extensions/<name>/`, and every thread has it.
- **Upgrade:** profiles are no longer global (`global: true`): install what should be part of the app as an extension, in a profile source's `extensions/<name>/`, and keep the profile for its prompt. A profile that still says `global` loads, and says so in Settings → Profiles.
- **Upgrade:** a default profile you picked for a folder is now its project's setting, the same on every machine: make the folder a project, then pick it again in its Project settings.
- **Upgrade (extension authors):** the rail, extensions' sidebars and spaces are gone. A view placed in `sidebar`, `rail` or `drawer`, or a `superego.space`, shows a problem on its extension's row in Settings → Extensions (on the profile's row in Settings → Profiles for a profile's own UI): make it a pane. Layout entries for those places are dropped. `RailButton`, `useRailShortcut`, `useSteps`, `useCovers`, `showSection`, `section.show` and `space.open` go with them, and `projects-sidebar.focus` is `project.focus`. The Threads list's leftovers went too: `useProjects()` gives `projects` and `pins` only (its `sidebar`, `lastThread` and `hold` are gone), a window action's context lost `sidebar`, `lastThread` and `fold()` (open a project with `openProject(id)`), and `superego/unstable` lost `useFold`, `fold`, `shownRows`, `NarrowedFooter`, `showProject`, `SORT`, `sortOf`, `GROUP_BY_NAME`, `groupProjects` and `unreadList` (use `useProjects().projects` and the protocol's `unreadThreads`). Each says it's gone, and what to do instead, when it's used.

### The window

- **One sidebar.** The rail and the Threads sidebar are gone. One sidebar lists your projects, with Superego and Settings at its foot. Click a project to open its conversation; its lanes and other threads are listed under it.
- ⌘1–⌘9 open the projects in the sidebar's order, and ⌘0 opens Superego. Actual Size in the View menu no longer takes ⌘0.
- Pin a project or a thread from its right-click: pinned projects come first, pinned threads sit in Pinned at the top. The sidebar's ··· menu sorts projects newest first or alphabetically, and has Show pinned.
- Fold a project or a thread by its caret, or ← and →. Projects with no threads sit at the end, dimmed.
- Right-click a project for New thread, its conversation on each of its machines, Pin project, Focus on project, Edit project… and Project settings….
- A project's row says what it's doing, and "needs you" whenever something waits on you in it: a question, a decision, a stalled or failed lane. Point at a thread for its card.
- Superego's row opens its conversation and Home. Its caret unfolds your threads outside any project, the most recent first, each with the threads it started under it, then "N more · All threads". Notices, such as an update ready, sit above it.
- With the Superego agent off, your threads outside any project stay at the sidebar's foot under a plain Threads heading.
- **All threads** (⌘L, or ⌕ in the sidebar): every thread in one list, newest first under the day, each saying where it lives. Type to search titles, projects and folders, ⌥A to add the archived, ⌘⏎ to open one beside the thread you're in. It replaces the sidebar's Archived list.
- In All threads, ⌥P, ⌥T and ⌥G show only projects, threads or panes, wherever ⌃P, ⌃T and ⌃G are taken by the window (off macOS).
- ⌘U, ⌘. and Home's Needs you include threads where a decision or a stalled lane waits on you, after the unread ones.
- **Collapse the sidebar** with ⌘/ or its button to a column: a group per project, a button per thread showing its status. A project's icon has a dot when its row says it needs you or has something unread. Drag its edge past the column to hide it. A window too narrow for the open sidebar collapses it by itself.
- ⌘⇧[ and ⌘⇧] go through the threads as the sidebar lists them, skipping what's folded. ⌃T puts the keyboard on the sidebar's selected row.
- On a phone, the drawer is the desktop sidebar, a little bigger, with the thread peeking out beside it. Swipe a thread's line to pin it, archive it or see more. All threads is a full-height sheet.
- Maximize is remembered per thread: come back to a thread you left maximized and it still is.
- The title bar names a project's conversation after the project, with its icon. Superego's shows its mark.
- A project's conversation, before its first message, asks you to message the project by its name, with no profile chip: it runs on the project's Conversation profile.
- Home has Give me a briefing beside its modes: Superego says what needs you, what landed, what's running and what runs next, across every project and machine.
- All schedules opens from ⌘K, and from Home's Next up heading.
- The pane map in the title bar shows what's in view: drag it to scroll the panes, or click a bar to jump to a pane.

### Projects

- **Projects.** Make a folder a project with New project (⌘K, or + in the sidebar): name it and give it an icon (an emoji, any Phosphor icon by name, or an image). It can create a folder that doesn't exist yet. From a shell: `superego project add`.
- A project is one project on all your machines: a checkout elsewhere joins it by its committed `.superego/project.json`, or by the same git remote (not a fork's), and a rename, icon or setting reaches every machine. New project on such a folder offers to add it to that project or keep it apart; `superego project unjoin` undoes a join.
- Add a folder on another machine to a project: `superego project path add <dir> -m <machine>`.
- Rename a project or change its icon with Edit project…; set the profile its threads start with, and what extensions add, in Project settings…. `superego profile default` sets it too, and New thread shows which profile it'll use.
- **A project's conversation.** Each project has one on each machine, the thread its row opens. It's titled after what it's working on, with its board beside it, and runs on Lead unless you pick another Conversation profile in Project settings.
- Only the project's row (or New project) starts its conversation: ⌘N or New thread… in a project starts a thread like any, whatever profile the project's conversation runs on.
- Before its first message, a project's empty conversation lets you pick its machine, profile, model and thinking beside Attach, and suggests up to three ways to start (Settings → General → Prompt suggestions decides whether your other machines' conversations are used for them).
- A project on several machines lists each machine's conversation under it. Machines show as a two-letter chip in their colour; point at one for its name. A machine offline keeps its projects listed, muted.
- A thread started where the projects list or a repository's `.superego/project.json` can't be read starts anyway, and says why in the thread.
- Fix two repositories with the same folder name sharing a worktrees folder: a project's worktrees go under its own.

### Lead

- **Lead.** A profile that runs a project's work through lanes, each a thread working in a worktree of its own, and keeps a board of it beside the conversation, drawn as a git graph: what landed above a Now line, the lanes at work, the plan below, gates for your OK and scheduled checks. Pick it in New thread or make it your default; set how many lanes run at once, and as which profile, in Settings → Projects.
- A decision or a lane's question shows on the board with its options, and as a card in the thread: answer it in either. Answer in your own words with Other…, Mention it (m) to talk it over in the thread, or Show context (o) to see where it was asked. Clear landed (x) takes what's done off the plan.
- A lane's report stays on its board row with its proof: the checks it ran (and whether they came after its last edit), the screenshots it looked at, and what's worth knowing. A lane whose proof falls short isn't landed until it runs its checks again, unless the project lands it anyway and says why.
- Land a lane from the board (l) or from its own thread: it's rebased onto main if main moved on, then fast-forwarded onto main in your main checkout. When it can't land (uncommitted work, a conflict, main on another branch), it says why and names the files. Landed but not marked merged (so archiving would keep its branch), the board's row and the lane's thread say so too.
- Landing rebases in Superego's data folder, not the system's temp folder, and clears what a daemon stopped mid-land left behind.
- A project's conversation is quiet about routine: it lands lanes, archives them and files their reports without a message to you, and speaks for a decision, a failure, a caveat worth reading, a wave done or a push. A failure always stays in sight and leaves the thread unread.
- Write to a lane yourself and it's yours: the project is told once and stops hearing from it.
- **Lanes on other machines.** Ask for a lane on another machine you reach over ssh ("start it on workbox"): it works in a worktree from this machine's main, the project hears the moment it finishes, fails or asks, and it lands here like any lane. Its board row and sidebar line carry the machine's chip. Both machines need this version.
- Set which machines take lanes in Settings → Projects → Lanes may run on, and where a project's lanes run in its Project settings (Lanes run on).
- A lane's title bar says where it's from ("from Superego on Mac"); click it to go there. A lane on another machine whose project conversation is gone becomes an ordinary thread there after three days.
- Name this machine in Settings → This machine: it's what lanes on other machines call it.

### Threads and messages

- A thread woken by an extension or another thread (a lane's report, a schedule, a process ending) is unread only if its agent said something, and each routine stretch is one line ("Landed Docs, Icons"); open it to see it.
- Messages from another thread or an extension fold into one line saying whose they are; click to read the whole message.
- A thread opened beside another (⌘-click a thread link) is read-only there and says so. Its questions can still be answered, and Open thread shows it in full.
- Mentioning a thread with @ shows its profile beside its title.
- Archive a thread from the message box with `/archive`.
- Hold ⌥ while dropping files on the message box to type their paths instead of attaching them.
- Wrap long lines in a message's code blocks with the button beside Copy; it sticks for every block. Plain text and Markdown blocks wrap by default and code doesn't; change either in Settings → Appearance.
- Clicking a suggestion sends it; right-click one to edit it first.
- Suggestions are sharper: none while the agent is still at it, short answers to what it asked, `$ship` or `$commit` when work isn't landed, and Archive or a scheduled check when those fit. Archive isn't offered while a thread has uncommitted or unpushed work, or threads of its own at work, nor for a pull request that isn't the thread's own.
- Fix New thread opened as the window starts leaving the folder empty.
- Fix a thread that finishes opening behind a dialog (New thread, Commands) taking the keyboard from it.
- Fix the fold chevron of a task, a run of steps or a step sitting against the pane's edge in a narrow thread.
- Fix an empty gap between a thread's last message and the message box.
- Fix typing in the message box scrolling the thread's panes back to the start.
- Fix a hard line cutting through a thread's text under the phone's top bar.
- Fix renaming a thread from the title bar failing silently.

### Linux and Windows

- Ctrl+1–9 open projects and Ctrl+0 opens Superego. Alt+1–9 pick a question's options, send a suggestion, pick in a list and go to New thread's fields (⌃1–9 on a Mac, as before).
- Fix Ctrl+I, Ctrl+P, Ctrl+T, Ctrl+U, Ctrl+N and Ctrl+K each doing two things: they're thread details, Open a file, New browser, Unread threads, New thread and Commands, as the ⌘ ones are on a Mac; the arrow keys move through lists.

### Extensions

- **Canvas.** A board beside any thread (pane menu → Canvas). The agent puts the pages it made on it as pictures; move, resize, circle, draw on and pin notes to them, comment on the agent's notes, then Send your notes back as one message with a picture of them.
- On the canvas, Generate more… asks the agent for another round from the frames you select. Images makes images with OpenAI.
- Canvas makes images with the OpenAI key set in Settings → Canvas, else the one in Settings → Providers, or OPENAI_API_KEY in your shell. When your login shell doesn't answer, it says so rather than that there's no key.
- Sign in with Codex in Settings → Providers (Codex (ChatGPT plan)): its models, and Canvas makes images on your ChatGPT plan when there's no OpenAI API key.
- An extension that needs one of your API keys asks once, at the sidebar's foot. Allow or revoke it later on the extension's row in Settings → Extensions, or on the provider's in Settings → Providers. An extension's own provider (Replicate, say) gets a key field there too.
- The canvas works by touch: pinch with two fingers to zoom and pan in any tool, drag the board with one finger to move around it, double-tap a frame to focus it, pick words in a note to comment on them; buttons, handles and pins are finger-sized on a phone or tablet.
- Install an extension for every thread, whatever its profile: put it in a profile source's `extensions/<name>/` (or `~/.superego/user-extensions/<name>/`). Settings → Extensions lists it with a switch, and a profile can still leave it out.
- Agents start with fewer instructions: most extensions (Browser, Processes, Canvas, Terminal, GitHub, Schedules, thread tools) are a line each until the agent loads one when the work calls for it. A profile can load some from the first turn: `load: ['processes']`.
- An agent knows which extensions its thread doesn't have and why, and can tell you how to get one.
- Profiles that ship with Superego, such as Lead, show in New thread and Settings → Profiles, marked as Superego's. Make one your own with a profile of its name that `extends: 'app:<name>'`.
- A profile that extends another keeps the other's panes and tool rows. Profiles whose `extends` loop back are refused, naming the chain.
- Profiles can shape their threads' prompt suggestions with `suggestions`: `false` turns them off, `commands: { archive: false }` never suggests `/archive` (also `clear`, `schedule`), and `guidance` tells the suggesting model what kind of thread it is.
- Settings → Profiles says why a profile's UI didn't load or start, and Settings → Extensions shows an extension's error after setup (also in `superego extensions`).
- A machine whose Superego data folder was copied from this one (a cloned VM, a restored backup) is refused, with how to give it its own.
- `superego machines --timeout <seconds>` lists your machines without waiting the full 15 seconds for one that doesn't answer.
- Extensions (API 5.40): orchestrate threads: a profile's own threads through `extends` (`threads.list({ mine })`), the tool call a thread is in (`threads.activity`), threads started without an extension (`without`), the default profile for a folder (`profiles.defaultFor`), and a worktree's state (`worktrees.status`).
- Extensions (API 5.41): projects: `superego.projects` (list, get, update, `onCreated`), project settings of their own (`superego.projectSetting`), and a thread's project on its `starting` draft and in `ThreadInfo.project` (`id`, `icon`).
- Extensions (API 5.42–5.47): a profile's `scope` may be `app`; `useThreadAsks` gives another thread's questions to answer in a pane; `useComposer().send(text)`; a `profile` setting and settings declared as data (`settings`); `Project.joined`; `threads.list({ mine })` before a profile loads, `profiles.find(cwd, name)`, and `threads.send(…, { from })`.
- Extensions (API 5.48–5.54): `ProjectIcon`, `useShell()` with `newProject()`, `editProject()` and `draftThread()`; the `project.new` and `project.edit` actions, and the `project.created` and `project.made` window events; `useAllProjects()` (`offline: true` keeps an offline machine's); `projectSetting({ machine: true })`.
- Extensions (API 5.51–5.59): `ThreadInfo.archivedAt`, `thread.archived`, and the `app.navigator` action's `archived`; a draft's `heading` and `note`, the `draft.below` slot, and `thread.draft`'s `options`; `superego.complete({ fallback: false })`.
- Extensions (API 5.60–5.64): `superego.problem(message)`; `threads.activity`'s whole `command`; `focus.sidebar` (⌃T) replaces `threads.focus`; `thread.select` at a tool call or a question (`call`, `ask`); `insertInComposer(where, text)`.
- Extensions (API 5.65–5.67): threads on other machines: `thread.start`'s `parentAt`, the `thread.activity` method, `machines.watchThreads`, `machines.git.mirror` and `machines.git.fetch`, a worktree started from a ref (`worktrees: { base }`, `WorktreeStatus.tip`, `problem`), `superego.machine.name`, `describeReport` and `reportExcerpt`, `thread-reports.claim`, and `testDaemon({ reaches })`.
- Extensions (API 5.69–5.72): an ask beside the conversation (`Ask.aside`) and answered elsewhere (`pick(index, from)`, `reply.send(text, from)`); quiet notices (`threads.notice(…, { quiet: true })`) and a tool row's `done`; `silent()` in `superego/testing`; `slot(…, { children: true })`.
- Extensions (API 5.73): the core's one sidebar: `project.goto` (`index` or `project`) and `project.focus`, its head's `sidebar.heading` slot, and `superego.sidebarFilter` narrowing its projects' threads. A project's conversation per machine is the core's (`Project.conversations`, `conversationProfile`).
- Extensions (API 5.74): a notice or message can say something failed (`failed`), so it's never folded away and leaves the thread unread; `waiting` counts what waits on the user in a thread (`facts.waiting`), which a project's row shows; `threads.rename` leaves a title the user gave.
- Extensions (API 5.75): what went in 5.73 refuses with a word on what to do instead, and `HomeSection`'s `open` opens the whole of what a Home section shows. A pane kind with `conversation: true` opens beside a project's conversation as its row opens it (Lead's board), and a draft with `conversation: true` (`thread.draft`, `thread.start`) starts a project's conversation. Extensions can use the user's API keys (`superego.providerKey`): a provider of their own (Replicate, say) is listed in Settings → Providers with a key field, and another provider's key (OpenAI's, OpenRouter's) is theirs once you allow it.
- Extensions can take a still of a web page as the agent may see it (`superego.pages.capture`), send a message with files (`threads.send`'s `attachments`), and know which machine they're on (`superego.machine`). What they tell the agent alone (`context`) no longer shows in the message.
- `project.folder` tells what a folder would be as a project, and `project.create`'s `apart` keeps a new project separate from others of its remote.
- `superego extension test` runs a profile folder you're in that no source lists, opens a profile's dialogs and menus in its tests, and loads a profile that extends one of Superego's own.
- An action's files are logged by name and size, not their contents.
- `superego extension test` always type-checks a profile, also one without a `tsconfig.json`.
- `superego.jsonFile`'s `read()` gives a copy of what was last saved, not the snapshot it started with, and a failed `save()` changes nothing.
- Fix a profile's `claudeAgent` failing its type check.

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
