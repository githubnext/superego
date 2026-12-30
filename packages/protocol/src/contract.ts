// The extension contract: what an extension is at (its own version), what it needs of the host (a range of the
// extension API), and how a client asks a machine about both. Three versions, kept apart:
//
// - the release: the code a machine runs, by its git commit (`MachineVersion`); the packages themselves are 0.0.0;
// - the extension API (`EXTENSION_API`): what `defineDaemonExtension` and `defineUiExtension` give an extension, semver;
// - the protocol (`PROTOCOL_VERSION`): the wire's generation, and within it the features added since it began.
import type { ExtensionAbout } from './app.ts'

/**
 * The extension API this build gives extensions, both halves alike. 2.0 starts the count over: all of 1.x, renamed
 * (projects, `ThreadInfo.facts`, `starting`/`started`, `beforeSend`, …), without protocol generation 1's old names.
 * 2.1: a rail view's `action` (its tab, which ⌘1–⌘9 go to) and `useRailShortcut`. Two went from 2.1 without a
 * major: the daemon half's unstable `harness` (pi-durable's own, never part of the stable API), and an extension's
 * `capabilities` with the `ext:<name>#<capability>` it answered in `has` (no extension declared any; ask for a
 * version instead).
 * 2.2: the daemon half's `quiet` (a thread whose runs someone else hears: `ThreadInfo.quiet`).
 * 2.3: daemon seams so extensions stop reaching into internals: `threads.send`'s `from` (and `OutgoingMessage.from`),
 * `threads.answering`, `threads.noteRead`/`parentRead`, `machines.add`/`update`/`remove`, `state({ publish })`,
 * `profileKey` (`ProfileInfo.brings`), and a settings section's `value`. Gone with it, without a major (generation 2
 * wasn't released before v0.1.0): the profile's `worktree` and `mcp`, `NewThread.worktree`, the `ProfileMcpServer` type
 * (now the mcp-servers extension's, whose `mcpServers` is one list), and `ProfileInfo.mcp`.
 * 2.4: `threads.idle` (wait until a thread isn't working). Gone by v0.1.0, without a major and unrecorded then: the
 * daemon half's `pane(kind, about)` (an extension describes its pane kinds in `about.panes`); the UI half's
 * `app.notify`, and `threadNotification`, `signInNotification` and `unreadCount` from 'superego/unstable' (the app
 * notifies by itself); the protocol's `reportsToParent` (`ThreadInfo.quiet` instead).
 * 2.5: `state({ publish })` takes `{ key, empty }`: a published scope reads null only until it's read, then `empty`
 * for a thread without state (its `publish: key` went without a major: agent-ui was its only user); `threads.answering`
 * passes over a user message nobody sent (a compaction's summary, a reset's handoff, a continuation); `threads.of`
 * finds a subagent's thread; `ProfileSpec` is closed (the bundled extensions' keys come with 'superego''s
 * `defineProfile`; `LoadedSpec` is a profile as loaded, extensions' keys and all), and `ProfileInfo.problems`;
 * `threads.noteRead(reader, read)` takes the thread as it was read (its `ThreadInfo`), not its id (thread-tools was its
 * only user); `superego.extensions()`, `about.secrets`, `AgentChoice.setup` and `AgentPartsThread.setup` (an agent
 * that sets the machine up, offered setup tools by capability rather than by its extension's name). 'superego/testing''s window draws a tool call's row (`render({ tool })`) and answers `toolRow`,
 * `describeRun`, `mainKind`, `linkHandler` and `urlKind`.
 * 3.0: a data view's content is blocks (`Block[]`, the schema agents draw with, from 'superego'), with `list` and
 * buttons that run the extension's actions. `ViewContent`, `ViewItem` and `ViewAction` are gone.
 * 3.1: 'superego/ui''s `Glyph` (every mark, a status's and a board's or machine's), `StatusWord`, `statusShape`, `statusWord`
 * and `STATUS_WORDS` (the words: Question, Permission, Sign in, Failed, Done, Working); `StatusGlyph` and `statusLabel` take
 * `quiet`.
 * 4.0: a tool call's `result.images` (`ToolCallProps`) are `ImageItem`s: where each image is in the transcript, its type
 * and size, not its pixels (a window reads those with `image.read` as it shows one: `ImageFrame`, `Lightbox`). A
 * transcript's images come to windows without their pixels.
 * 4.1: the thread hook `stopped(thread, { withdrawn })`: a stop withdrew messages others had queued for it.
 * 4.2: the UI half's `style(css)`: CSS owned by the extension, a profile's scoped to what that profile draws.
 * 5.0: the composer completes in the New thread dialog too, before there's a thread: a completion provider's `where`
 * (`ComposerWhere`) has the folder it writes for (`cwd`), and its `thread` only once there is one. A `sentWith`
 * component gets `{ machine, thread, items }`, as before.
 * 5.1: the UI half's `useTabGlyph` (a pane's own glyph on its tab, a spinner say); a `WebView`'s `stop()`, its state's
 * `progress` while it loads, and a framed one's `onEvent` telling whether it's loading.
 * 5.2: the daemon half's `call(id, params)`: another extension's read method on this machine.
 * 5.3: the daemon half's `agentKind({ name, runner })`: a kind of agent whose threads (a profile's `agent`) have their
 * turns run by a task of the extension's instead of a model.
 * 5.4: the UI half's `addToComposer(where, item)` (a chip in a thread's composer, its files sent with the next message);
 * a `WebView`'s `run(fn, ...args)` (a function run in its page) and `capture(rect)` (a part of it, as an image).
 * 5.5: the UI half's `theme(theme)`: a theme for code and the terminal, offered in Settings → Appearance.
 * 5.6: an agent kind's `menu` and `profile` (its group in the model menus, `ModelCatalog.agents`, and the profile a
 * thread picked there starts with); `AgentPartsThread`'s `model` and `thinking` (the thread's own); a status
 * contribution's `{ working }` (what a working thread waits on, `Status.msg`).
 * 5.7: an agent kind's `describe` (what a thread of it runs on, where its model shows: `ThreadInfo.agent`, its
 * `model`, `provider` and `thinking`), and `ThreadInfo.context` (how full a thread's context is).
 * 5.8: the daemon half's `secrets` (`get`, `onChange`: the values of its `secret` settings, a setting type that keeps
 * them in the machine's secret store, which only the user sets) and `dir` (its own folder in the data folder);
 * 'superego/testing''s `setSecret`.
 * 5.9: the `onboarding` slot's `use({ label, detail, model })`: your kind of agent's model (`<kind>/<model>`), made the
 * machine's default (the model setting may name another kind's model; new threads given none start on it, refused
 * while its kind can't run). An agent kind's `menu` may answer `{ unavailable }`: why it isn't offered here. Changed
 * within 5.9, before any release had it: `use` no longer takes `{ label, detail, profile }`.
 * 5.10: the `welcome` slot (`{ machine }`): on first-run setup, after the model, a word on what yours offers.
 * 5.11: the daemon half's `loginEnv()`: the environment of the user's login shell (its keys, its PATH), as the daemon
 * read it once, or why it couldn't.
 * 5.12: `GenerationTask` from 'superego', for an agent part's hooks on each request (`hook(GenerationTask, {
 * beforeRequest })`, which may replace the messages sent); the daemon half's `images.fit(image, limits)`, the core's own
 * image fitting.
 * 5.13: the UI half's `sidebarFilter(useFilter)` (a narrowing of the sidebar's list, which every walk of it follows), and
 * the `thread.menu` (a thread's row menu and phone sheet: `ThreadMenuItem`s) and `sidebar.heading` slots.
 * 5.14: the UI half's `codeBlock(languages, component)` (`CodeBlockProps`): fenced code blocks of a language, in
 * messages and rendered Markdown files, drawn by an extension (Mermaid's diagrams, say) rather than as code.
 * 5.15: `ConfirmDialog` and `PromptDialog` from 'superego/ui' (asking before doing something, and for a name),
 * `Button`'s `danger` variant, and `Dialog`'s `footer` and `flush` (its body now has room around it by default).
 * 5.16: mentions of an extension's things: the UI half's `composer.mention(source)` (`MentionSource`, `MentionItem`:
 * what `@` offers, written `@<kind>:<id>`, and the link a sent one is drawn as) and `composer.mentionSources(where)`, the
 * daemon half's `mention(kind, resolve)` (`MentionTarget`: what a sent one names, told to the agent) and
 * `mentionResolver(kind, thread)`; `mentionRef` and `mentionHref` from both. A completion provider's `items` is given
 * `{ signal, update }` (aborted once its answer isn't wanted; late items offered again), and a `sentWith`'s `words`
 * the message's `{ machine, thread }`.
 * 5.17: notices: the daemon half's `threads.notice(id, ThreadNotice)` tells the user something in a thread without a
 * run (an entry that makes it unread and notifies, drawn by the extension's `entry(kind)` or as text, with buttons,
 * `NoticeAction`; the agent told it as context), `Note` and `NoticeAction` from both; `HeaderChip`'s `menu`
 * (`ThreadMenuItem`s: a menu, or rows of a phone's sheet), and `ThreadBadge`'s `spelled` (how a thread's card spells a
 * mark out). Messages an extension sent, and its notices, are drawn under its title.
 * 5.18: processes that outlive the daemon: `spawnGroup`'s `outlive`, `adoptGroup(pid)` to take one back after a
 * restart (and `release()` it at teardown), and `processTable` (a pid's parent and start time, `lookup` without
 * blocking, the machine's `boot`); a daemon half's `signal.reason` at teardown (a
 * `Teardown`: `stopping`, `reload` or `failed`); a notice's `wake`, starting the agent's run on it.
 * 5.19: composer commands: the UI half's `composer.command({ name, detail, takes?, run })` adds `/<name>` to the
 * composer, run with what follows it instead of being sent (`{ send }` hands it to the agent after all).
 * 5.20: the daemon half's `reportToolCall(record)`: an agent kind telling `toolCalls` of its own agent's calls (Claude
 * Code's Bash, Read…), so they're heard as a Superego thread's are.
 * 5.21: one way each to keep state, wake the agent and know who asked: the daemon half's `jsonFile(name, options)`
 * (`JsonFile`: a JSON state file read once, saved atomically one at a time, one that doesn't read kept aside, never
 * written over, its trouble said); `threads.send`'s `context` (what the agent alone is told with the words) and `wake`,
 * and `threads.notice`'s `wake` as a `WakeBudget` (`{ source, most }`), both counted in the thread's wake budget
 * (`WAKES_PER_HOUR`) and answering `Woken` (a held notice shown saying why: `Note.held`); `DaemonContext.by`, the
 * extension that dispatched an action.
 * 5.22: presets of extensions: `ExtensionAbout`'s `group` (where Settings → Extensions & MCP lists it), `core` (in the Core
 * preset as well as Full) and `experimental` (apart from both, on unless `'off'`); a machine's preset is
 * `extensions.preset`, and each other switch follows it until the user changes it.
 * 5.23: a pane's mention: the UI half's `usePaneMention({ kind, id, title? })` (`PaneMention`) says what a pane shows,
 * and its header shows Add to message, putting `@<kind>:<id>` in the thread's composer; `mentionRef` writes the Mentions
 * extension's own kinds as `@` does (`file` and `folder` by path, `thread` by id); the daemon half's `mention`'s
 * `noun` (what one is called, to the agent: `'pull request'`), and `mentionResolver`'s answer's.
 * 5.24: browser driving: the daemon half's `pages` (bundled extensions only), `attach({ thread, pane })` to a Browser
 * pane's page in the app that shows it, sending it DevTools commands (`PAGE_COMMANDS`), and `handBack`; the UI half's
 * `tool(name, view, { group })`, a run's calls of a kind drawn together once there are more than `group.after`.
 * 5.25: browser driving beyond this computer: the daemon half's `pages.site(thread, url)` (whether the agent may use a
 * page there, and the site to ask the user about) and `pages.allow(thread, site, always?)` (the user's answer); a page
 * refused for its site says so (`site_not_allowed`, `RpcError.data` `{ site }`); `PageSession.answer` for the page's
 * dialog (`PAGE_EVENTS.dialog`); `RpcError`'s `data`; the UI half's `WebView`: the page's dialogs (`state.dialog`,
 * `PageDialog`), drawn by the extension and answered with `answerDialog`.
 * 5.26: the kit's `Diff` draws as the Changes pane does and fills what it's in, which needs a height of its own (a change
 * to what an extension using it draws).
 * 5.27: browser uploads beyond this computer: files going into a page there are refused until the user says yes to
 * them, each time (`upload_not_allowed`, `RpcError.data` `UploadRefusal`: `{ site, files }`); the daemon half's
 * `pages.allowUpload(thread, site, files)` passes their answer on. A page's own world runs script only on pages on this
 * computer or its network, and a request's body (`Network.getRequestPostData`) is no longer passed on.
 * 5.28: the UI half's `paneSuggestion(useSuggestion, { order })`: a pane worth opening beside a thread with none open
 * (`PaneSuggestion`), led with on the mat there.
 * 5.29: a pane kind's `defaultWidth` (`superego.pane(kind, { defaultWidth })`): how wide its panes start, in px or from
 * the row's room.
 * 5.30: the UI half's `asks(useAsks)`: what a thread waits on the user for (`Ask`: a question or a permission, its
 * options, a safe one and deliberate ones, answered by a pick or in words), every extension's drawn by the window at the
 * transcript's end, oldest first, with one line above the composer for the one it answers; the kit's `Question` draws
 * one answered.
 * 5.31: a pane's header gives way short of room, to a ··· (its title keeping a readable width, its @ and maximize the
 * last to go): its items say how, `PaneAction` (a button, `shrink` to its icon first), `PaneItem` (any control, its row
 * or `menu` in the ···) and `PaneTabs` (a segmented control, its choices radio rows), each with a `priority`
 * (`PANE_PRIORITY`); `PaneToolbar`, a pane's own bar under its tab that gives way the same; `data-keep` on what keeps
 * its room until they've gone.
 * 5.32: tooltips: `Tooltip`'s `kind` (`'label'`, waiting; `'detail'`, at once) and `keys` (a shortcut, as keycaps);
 * `IconButton`'s tooltip is a `Tooltip` (its `label`, with `keys`; `tooltip` for other words, `false` for none), as is
 * `RailButton`'s; `Popover`'s `tooltipKind`; `useShortcut(id, machine)` finds a machine's action's.
 * 5.33: the daemon half's `complete({ thread?, tier?, system, prompt, maxTokens?, signal?, timeout? })`, a model asked
 * once outside any turn, on the Quick model (`agent.quick`), a light one of the thread's provider, or the thread's own.
 * 5.34: preloading: the UI half's `preloadMethod(machine, method, params)` (an answer fetched ahead into the window's
 * cache, which `useMethod` shows at once, then asks again behind; its `throttleMs`), and a pane kind's `preload`, called
 * as the pane picker points at it.
 * 5.35: Home, on Ego's page: the UI half's `home.section` slot (`{ machines }`), what's worth a look now, drawn as
 * `HomeSection`s of `HomeRow`s (`useHomeAsk` for a row's ask); the `thread.lead` slot, at the head of a transcript.
 * 5.36: Processes (1.4) tells a server from a task: `kind` (`server`, meant to stay up; `task`, run to completion) on
 * `processes.start` and `processes.define` and in each `ProcessInfo`, inferred when left out; `notify` unset goes by it.
 * 5.37: Processes (1.5): a process's `restartAction` (an extension's own action that restarts it: the window's Start
 * and Restart run it, with `{ thread }`, and show its keys; refused with `forbidden` from anyone else); `processes.start`, `define` and `restart` refused with
 * `unavailable` while Processes is switched off. A notice's button that runs an action shows its keys.
 * 5.38: browser driving into frames run apart from the page (another site's, in a process of their own): the daemon
 * half's `PageSession.frames()` lists them (`PageFrame`), `send(method, params, { frame })` sends a command to one, and
 * `on`'s listener hears which one an event came from; the same rules hold there as in the page.
 * 5.39: browser driving on other machines and with no window: `pages.attach` uses the app showing the pane on any
 * computer (another machine's `localhost` forwarded there, its addresses said back in the thread's machine's terms),
 * else opens the pane's page where no window shows it; `PageSession.unseen` says so, as it changes. `pages.allow(thread,
 * site)` lets the agent use a site in that thread alone: "always" is the user's to say in the app's window, for one
 * machine's threads, never a daemon's (`always` went; `pages` is bundled-only, so nothing outside relied on it).
 * 5.40: for orchestrators (a profile that starts and watches threads of its own): the daemon half's `threads.list({
 * mine })` (a profile's half: the threads of the profiles that have it, through `extends` too), `threads.activity(id)`
 * (`ThreadActivity`: the tool call it's in now), `profiles.defaultFor(cwd)` (the profile a new thread there starts with,
 * and whether it has this half), and `NewThread.without` (optional extensions a thread goes without for its life).
 * 5.41: projects: the daemon half's `projects` (`list`, `get`, `of`, `update`, `onCreated`) and `projectSetting`
 * (a project setting of the extension's own, checked against its schema); a `starting` hook's `draft.project`;
 * `ThreadInfo.project`'s `id` and `icon`.
 * 5.42: the app's own profiles: a profile's `scope` (a thread's `profile`, `ProfileInfo`) may be `app`, one that ships
 * with the app, read-only; `extends: 'app:<name>'`. A profile extending another has the other's UI halves too.
 * 5.43: the UI half's `useThreadAsks(machineId, thread)`, another thread's asks (every extension's, oldest first), each
 * answered by its own `pick`/`reply`; `composer.sentWith`'s `read(blocks, origin)` is told how the message came
 * (`MessageOrigin`), and a message from another thread or an extension shows folded to a line, unless a reader takes
 * its words whole, and leaves out the `From [title](thread:<id>):` line signing one sent with `from`. A pane's column
 * holding the focus passes it on to what the pane marks `data-focus` once that's drawn.
 * 5.44: the UI half's `useComposer().send(text)` sends `text` now, as the composer sends what's typed.
 * 5.45: a `profile` setting type (a profile by name, or none: a machine's setting, offered as a choice of the machine's
 * profiles); a daemon half's declared `settings` (sections as data), registered while it's set up and, for the
 * profiles the user can pick, before any thread loads them; `ThreadRef`'s `glyph={false}`.
 * 5.46: projects across machines: a project of the same id on each machine that has it, kept in step (the newer
 * `updatedAt` wins), joined by a committed project file's id or an exact remote (`Project.joined`, undone with
 * `project.unjoin`); `ProjectRecord`, as machines share one. A project's default profile is its `profile` setting
 * (`PROJECT_PROFILE_SETTING`: a name, or false for none), and `ProfileDefault.project` says which project; the
 * PROJECT_PROFILES value went with the per-folder pick it carried. Worktrees of a thread in a project are under its id.
 * 5.47: `threads.list({ mine })` and `profiles.defaultFor`'s `mine` told by the profiles' profile.ts, loaded or not
 * (archived threads' too); `profiles.find(cwd, name)`; `threads.send(…, { from })` signs the message for the agent
 * (`From [title](thread:<id>):`), so callers pass bare words.
 * 5.48: the window's projects: `ProjectIcon` (an emoji, any of Phosphor's icons by name, or an image its machine sends:
 * `project.icon`); `useShell()` in `superego/ui` (`showSection(id)`, `newProject(start)`), the `section.show` and
 * `project.new` window actions, and the `project.created` window event (`first` once); `project.create` and
 * `project.update` take an `image` sent whole.
 * 5.49: `superego.pages.capture(thread, { url, width, height, scheme, scale, timeout })`, a still of a web page taken
 * off-screen by the user's app under the thread's page rules, for any extension (a profile's too: `PageCapture`);
 * `threads.send`'s `attachments`; what `threads.send`'s `context` tells the agent alone is left out of the message as a
 * window draws it (`MessageData.context`); an action's `attachments` are logged without their data. 'superego/testing''s
 * `testDaemon({ pages: { capture } })`, an app taking stills.
 * 5.50: a sidebar view's `useSteps` (`SidebarSteps`): what ⌘⇧] and ⌘⇧[ step through while it's the window's sidebar, the
 * threads it lists as it shows them; `useAllProjects()` in `superego/ui`, every connected machine's projects.
 * 5.51: `ThreadInfo.archivedAt` (when an archived thread was put away); the `app.navigator` window action's `archived`
 * (opens it with the archived threads listed too, as ⌥A does).
 * 5.52: a sidebar view's `useCovers`, the threads whose unread it shows itself, and `SidebarRailProps.covered`: other
 * sidebars' rail buttons leave those out of their marks while it shows (Threads' dot beside Projects).
 * 5.53: `useShell().editProject({ machine, id })` and the `project.edit` window action: the Edit project dialog, a
 * project's name and icon.
 * 5.54: a project setting each machine has its own (`projectSetting({ machine: true })`): `Project.machineSettings`, by
 * machine id, kept in step across machines entry by entry, set with `projects.update(id, { here })`; the daemon half's
 * `machine` (its daemon's id and hostname). The UI half's drafts, a thread not started yet in the main area:
 * `useShell().draftThread(draft)` (the `thread.draft` window action), `useSelection().draft`, `NewThreadStart.title`;
 * the `project.made` window event (New project made one, or added a folder to one, in this window).
 * 5.55: a draft's `heading` and `note` (`useShell().draftThread`, `thread.draft`: what its screen says of it), and the
 * `draft.below` slot under its composer, where `useComposer()` is the draft's (sending starts the thread).
 * 5.56: `useAllProjects({ offline: true })`: a machine not connected too, with the last projects the window heard from
 * it, as `useAllThreads` keeps its threads.
 * 5.57: the `thread.draft` window action's `model` and `thinking` (what the draft starts with, as `draftThread`'s); a
 * draft's profile, model and thinking picked under its composer, `draft.below`'s `draft` with them.
 * 5.58: `superego.complete`'s `fallback: false`: a quick completion only on the Quick model or a light one, else
 * `no_model`, never the thread's own (or the default).
 * 5.59: the `thread.draft` window action's `options` (the profile's, as `draftThread`'s); `useAllProjects({ offline:
 * true })`'s lists kept across reloads, with the threads they name as that machine's own in `useAllThreads()` and who
 * it is (`machine`) in `useMachines()`.
 * 5.60: the daemon half's `problem(message)`: something gone wrong after setup, shown where the extension's problems are
 * (Settings, `superego extensions`).
 * 5.61: `ThreadActivity.command`: the call's `command` argument whole (every line), where `subject` is its first line cut
 * short.
 * 5.62: a window action's context (`WindowContext`): `focusSidebar(id?)` shows and focuses a sidebar by its id,
 * `sidebars()` lists the window's, `leaveSidebar()` gives the prompt the keyboard back. ⌃T and Esc in a sidebar are the
 * shell's (`focus.sidebar`): a view that wants Esc handles it and calls `preventDefault`.
 * 5.63: the window action `thread.select` takes `call` (a tool call's id) or `ask` (a question's id): the thread is
 * shown scrolled to it, lit, settling once it's in view.
 * 5.64: `insertInComposer(where, text)` (`superego/ui`): words (a mention) put in a thread's draft where its caret was,
 * its composer given the keyboard.
 * 5.65: other machines' threads and git, for a lead's lanes there: `NewThread.parentAt`/`ThreadInfo.parentAt` (a parent
 * on another machine, by its daemon id), `ThreadDraft.parentAt`; `machines.git.mirror` and `machines.git.fetch`; the
 * protocol's `thread.activity`; a relayed `thread.start`/`thread.send` of an extension's is that extension's message
 * (`by`); Worktrees 1.3's `options: { worktrees: { base } }` and `WorktreeStatus.tip`; `testDaemon({ reaches })`.
 * 5.66: another machine's threads followed live (`machines.watchThreads`); this machine's name (`machine.name`, Settings
 * → This machine), which names `machines.git.mirror`'s ref (a rename moves it); a project setting declared again replaces
 * the one before, and `projectSetting` returns how to withdraw it; 'superego' exports Thread reports' wording
 * (`describeReport`, `reportExcerpt`).
 * 5.67: `machines.git.mirror` writes `refs/superego/mirrors/<this daemon's id>/main` (`GitMirror.ref`, its `name` gone):
 * renaming this machine no longer moves it, and no machine's name can collide with a remote's or another machine's;
 * `machines.git.fetch` fetches into a ref of each fetch's own.
 * 5.68: `choiceKeys(n)` (`superego/ui`): the key that picks the nth of what's offered (⌃n on macOS, Alt+n elsewhere),
 * for `keyLabel`; off macOS an app's own ⌃ shortcut gives way to a `mod` one on the same key.
 * 5.69: an ask `aside` (`Ask.aside`: its card answers it, the composer stays the thread's), and where an ask was
 * answered when that was elsewhere (`AnsweredFrom`: `Ask.pick(index, from)`, `Ask.reply.send(text, from)`), for its
 * thread to say so.
 * 5.70: extensions loaded on request (`ExtensionAbout.load`): a non-core one's tools and prompt sections reach a thread's
 * agent once it loads them (`load_extension`), unless it says `load: 'always'`.
 * 5.71: a quiet notice (`ThreadNotice.quiet`, `Note.quiet`: routine, it never makes its thread unread); a thread is
 * done (unread) only for what's worth a look: an answer, a notice that isn't quiet and didn't wake the agent, or the end
 * of a run the user started. A run that something else started (a report, an extension's wake) and that ended without
 * a word leaves it as it was; a window folds a stretch of such runs to one line, which a tool row's `done` names
 * (`ToolRow.done`: "Landed Docs, Icons").
 * 5.72: a profile's slot drawn in the threads its threads started too (`slot(…, { children: true })`): a lead's Land in
 * its lanes, here or on another machine.
 * 5.73: one sidebar, the core's: its projects, Superego's conversation and Settings, with no rail. Gone without a major,
 * as everything in the extension API is experimental for now: the places `sidebar`, `rail` and `drawer` (a view that
 * fits only those is refused, said on its extension's row in Settings; a layout naming them has them dropped), with a
 * view's `railButton`, `useSteps`, `useCovers`, `action` and `withoutSidebar`, `SidebarRailProps`, `SidebarSteps`,
 * `RailButton`, `useRailShortcut` and the `app.tab1`–`app.tab9` actions (⌘1–⌘9 go to the sidebar's projects:
 * `project.goto`, `project.goto1`–`project.goto9`; ⌘0 to Superego: `superego.open`); spaces (`superego.space`, `SpaceKind`, `SpaceProps`,
 * `useSpaceTitle`, the `space.open` action, `LinkWhere.project`: a pane instead); sections (`section.show`,
 * `useShell().showSection`); the core's `core.picker`; a window action's context's `space`, `openSpace`, `hasSpace`,
 * `docked`, `redock`, `showSection`, `sidebars()` and `railTabs()` (`focusSidebar()` takes no id; `projectsShown()`
 * and `openProject(id)` are new); a data view's `sidebar` place (`DataPlace`). `superego.sidebarFilter` narrows the
 * sidebar's projects' threads; the `sidebar.heading` slot is its head's; `thread.badge` and `thread.menu` its threads'
 * lines'. The project focus is the core's `project.focus` (was `projects-sidebar.focus`).
 * 5.74: a project's conversation is the core's: `Project.conversations` (each machine's, a thread's id by the machine's
 * daemon id) and `Project.conversationProfile` (the profile one starts on there), `project.update`'s `conversation`;
 * the daemon half's `waiting(count)`, summed into a thread's `facts.waiting` (`WAITING_FACT`: what waits on the user
 * there besides its own status), and `threads.rename(id, title)` (not over a title the user gave: it answers false); a
 * notice's and a message's `failed` (`ThreadNotice.failed`, `threads.send`'s `failed`; `Note.failed`,
 * `MessageData.failed`): a failure, never routine.
 * 5.75: what went in 5.73 refuses with a word on what to do instead ("superego.space is gone in 5.73: make it a pane"),
 * said on its extension's row in Settings (a profile's own UI's on its row in Settings → Agents & Profiles), and its exports
 * (`RailButton`, `useRailShortcut`, `useSpaceTitle`, `useSpace`, `useProjectSpaces`) are stubs that do so; a data
 * view's gone places are dropped, the rest taken. `HomeSection`'s `open`: its heading opens the whole of what it shows
 * a part of. Ego is `superego-agent` ("Superego agent"): its actions `superego-agent.open` (⌘0, the sidebar's
 * Superego row), `superego-agent.ask` and `superego-agent.clear`, its thread's fact `facts['superego-agent']`; the
 * core's `superego.open` is gone. A pane kind's `conversation`: opened beside a project's conversation as its row opens
 * it (Lead's board), the core knowing no profile's panes. `thread.start`'s and a draft's `conversation`: the window's
 * empty conversation of a project, the only start that makes a thread the project's conversation (⌘N's doesn't).
 * The Threads list's leftovers went: `useProjects()` gives `projects` and `pins` (its `sidebar`, `lastThread` and
 * `hold` are gone), a window action's context lost `sidebar`, `lastThread` and `fold()` and has `projectShown()` (the
 * project the sidebar lists the shown thread under), and `superego/unstable` lost `useFold`, `fold`, `shownRows`,
 * `NarrowedFooter`, `showProject`, `SORT`, `sortOf`, `GROUP_BY_NAME`, `groupProjects` and `unreadList` (`useProjects().projects`
 * and the protocol's `unreadThreads` instead): each refuses with the word as it's read,
 * called or imported ("useFold is gone in 5.75: the sidebar folds its own projects"). Provider keys: the daemon half's
 * `providers` (its own, listed in Settings → Models & Providers with a key field, `ProviderAuthInfo.extension`) and
 * `providerKeys` (others' it reads), and `providerKey(provider, { ask? })`: a provider's API key (stored, else from the
 * login shell's environment; never an OAuth sign-in's token but a key-minting one's), its own freely, another's once
 * the user allows it (`extensions.grantKey`, `KEY_ASKS`, `KeyReader`), any for a bundled one. `providerSignIn(provider)`:
 * a bundled extension's requests with a sign-in (Codex's), made by the daemon, the token never handed over.
 * 5.76: `pane:<kind>` links (the core's): `LinkWhere.openPane(kind)`, opening a pane kind that shows something by
 * itself beside the thread, or bringing it forward, for a link handler to follow one the place's way.
 * 5.77: an app section's Settings page may be `workspace` or `notifications` too (`AppSettingsTab`); an older app shows
 * it on General.
 * 5.78: `Lightbox` and `useImageSource` (with `LoadedImage`) on 'superego/ui', from `superego/unstable`: an image or a
 * set of them over the whole window, to zoom, pan and go through, each read whole from its thread's machine.
 * 5.79: `superego.window.projects`, each machine's projects (their conversations there with them); a completion's
 * `detail` may be drawn (an icon with its words), and its `end` says something quieter at the row's end.
 * 5.80: a run of work an extension divides (`WorkRun`) says whether the agent `answered` after it.
 * 5.81: a project setting may be a profile, picked from the project's (`projectSetting`'s `profile`,
 * `ProjectSettingInfo.profile`); `settings.retire(key)` takes a setting of an extension's own that it no longer declares
 * out of the settings, answering its value, to carry it over elsewhere once.
 * 5.82: cards (`superego.cards`, `Card`, `CardAction`): what an extension puts before the user about a thread, its face
 * as blocks, its lifecycle kept by the core (the `deck`); `useThreadCards`, `useProjectCards` and `useAllCards`
 * (`DeckCard`), and `cardVersion` (a card's `version` from what it shows), on 'superego/ui'. A project's page (`useSelection().select({ project })`, `useSelection().project`), its
 * slots `project.section` and `project.facts` (`ProjectSlotProps`, drawn as `ProjectSection`, `ProjectSectionRow` and
 * `ProjectFact`), and panes pinned to a project (`Project.pins`, `project.pin`, `project.unpin`, `project.movePin`). A
 * card's face may be an agent's form (`Card.form`), answering it; its tone may be `permission`.
 * 5.83: asks are gone, cards having taken their place (a card that `waits` is drawn and answered as an ask was). Gone
 * without a major, as 5.73's were: `superego.asks` refuses with a word ("superego.asks is gone in 5.83: use cards"),
 * said on its extension's row in Settings and (a window telling its machine, `ui-problems`) in `superego extensions`,
 * and `useThreadAsks` is a stub that does so ("use useThreadCards"); `Ask` is gone, and `AskOption` is `CardOption`.
 * A profile's `project.section` and `project.facts` are drawn on the page of a project whose conversation runs it, given
 * that conversation (`ProjectSlotProps.conversation`).
 * A project's page is the extension's that claims it (`superego.projectPage`, `ProjectPageProps`): while it's on, a
 * project's row opens the page, else its conversation, as before 5.82 (the bundled Project pages, off until turned on,
 * is the one); the sidebar's `sidebar.section` slot, a group above its projects.
 * 5.84: app extensions (not profiles) can add a window-wide page to the sidebar footer with `superego.destination`
 * (`UiApi.destination`, `Destination` from 'superego/ui').
 * 5.85: snoozed threads (`ThreadInfo.snoozed`, `unsnoozed`): `threads.list` lists them with the rest unless given
 * `snoozed` (true: only those; false: none of them).
 * 5.86: `ThreadDraft.agent`: the resolved external agent kind in `starting(draft)` (including profile-free `noProfile: true`
 * vendor starts and flexible roles; extensions supporting older hosts can fall back to `draft.profile?.spec.agent`).
 * Agent capabilities (`AgentCapability` on `AgentKindOffer.capabilities`, `AgentKindDescription.capabilities`,
 * `ThreadInfo.agent.capabilities`, and `AgentKindMenu.capabilities`, plus `AgentKindThread.without`), in-thread model
 * switching (`thread.setModel`, `ThreadInfo.chosen`), and read-only runtime prediction (`thread.resolve`,
 * `ThreadResolution`).
 * 5.87: cards and the deck that kept them are gone, asks back in their place: `superego.asks` (`Ask`, `AskAction`,
 * `AskOption`, `AskTone`), each something its thread waits on the user for, drawn at its end and answered as a card that
 * `waits` was; `useThreadAsks` (`ThreadAsk`), what another thread waits on the user for (a lead's board). Gone without a
 * major, as 5.73's and 5.83's were: `superego.cards`, `Card`, `CardAction`, `CardOption`, `CardTone`, `useThreadCards`,
 * `useProjectCards`, `useAllCards`, `DeckCard` and `cardVersion` (a card's `version` and `waits`, an action's `ends`),
 * and the protocol's `deck` feature, its `deck.*` actions and `deck` value.
 * 5.88: projects' pages are gone, without a major, as 5.73's, 5.83's and 5.87's went: `superego.projectPage`
 * (`ProjectPageProps`), a project's place in the main area (`useSelection().select({ project })`,
 * `useSelection().project`, `Showable`), the slots `project.section`, `project.facts` and `sidebar.section`
 * (`ProjectSlotProps`, `ProjectSection`, `ProjectSectionRow`, `ProjectFact`), and panes pinned to a project
 * (`Project.pins`, `ProjectRecord.pins`, `ProjectPin`, `project.pin`, `project.unpin`, `project.movePin`).
 * 5.89: the `composer.footer` slot, in the composer's footer row at its right end (after Queue and Stop): small ghost
 * buttons.
 * 5.90: `HeaderChip`'s `label` and `icon`, its row's name and icon in a phone's thread sheet (where a chip with a
 * `menu` opens it as a page of the sheet), and `ThreadMenuItem`'s `danger`, apart at the end of the sheet in red.
 * 5.91: `LinkWhere.openFile`'s `source`, a file opened in the kind that shows any file (the editor) though another
 * takes it, and `sourceKind`.
 * 5.92: a pane kind described as a `PaneKindAbout` (`ExtensionAbout.panes`): what of an open one's params its agent may
 * be told (`shares`), or that it's `private`; and `OutgoingMessage.view`, what the sending window showed beside the
 * thread (`PaneView`), for send transforms.
 * 5.93: a `PaneKindAbout`'s `key` (the params that name what an open one shows: opening the same again keeps it),
 * `read` and `acts` (`PaneActAbout`: what `pane_read` and `pane_act` may do in an open one), and the UI's
 * `usePaneActs`, which does them in the window, the user's keys through the same handlers.
 * 5.94: a `PaneKindAbout`'s `instead`: what reads or acts in an open one where `pane_read` and `pane_act` don't, or why
 * nothing does, told to the agent with the kind and with their refusal.
 * 5.95: a `PaneKindAbout`'s `resume` (`PaneResumeAbout`: where an open one comes back to, on any device, and the params a
 * checkpoint replaces), and the UI's `usePaneResume`, which keeps and restores it.
 * 5.96: places and sleeping machines, for an extension that makes machines: `superego.place` (`PlaceSpec`: a place to
 * start a thread besides the machines, "New cloud VM", which the extension makes ready while the thread shows how it
 * goes; its models worked out from the names of the keys there, `PlaceOutline`), and the machines it owns (`machines.own`, `MachineOwner`: how one is started, stopped, looked at and deleted,
 * and what must come home before that; `machines.sleep` and `refresh`; `machines.add`'s `kind` and `thread`), with
 * `JobHandle` for what the user follows and answers; `secrets.move`. A `MachineEntry`'s `state` may be `asleep` or `waking`, and it says its `owner`, `kind`, `thread`
 * and `sleep`; `ThreadInfo.copy` and `movedTo`. `CloudIcon` and `MoonIcon` on 'superego/ui'. A daemon
 * that has them announces the features `places` and `away`.
 * 5.97: a process on a machine an extension made asks something of this computer, answered by the extension:
 * `MachineOwner.asked` (`MachineQuestion`), over the link there is, with `superego ask-home` there (a machine whose daemon
 * announces `home-ask`). `secrets.set`, a secret an extension was given itself. The `project.settings` slot: rows of an
 * extension's own among a project's settings.
 * 5.98: a machine an extension made is put away without being started, where it's certain nothing is lost:
 * `MachineOwner.pack`, asked as it goes to sleep, brings here what must outlive it; `stop` is given that and may answer a
 * sign of that sleep (`Stopped`), `slept` says which one it's in, and `archive` works by the `pack` (`MachineArchive.pack`), or
 * answers `start`.
 * 5.99: decisions, a project's (`Decision`, `decisionName`): kept by the Decisions extension, drawn as one row wherever
 * they turn up. The slots `project.badge` (on a project's row in the sidebar) and `board.section` (a section of a board of
 * lanes), a composer item's `words` (what its chip writes at the head of the message), `projects.onChange`, `Project.was`,
 * a `key` to say one thing once under (`threads.send`, `notice`, `sent`), `OutgoingMessage.requestId` and `threads.message`.
 * 5.100: a pane kind's `quiet` (`PaneKindAbout`): open as a matter of course (a board in every thread of its sort), so
 * never named in a message's `<panes_open>` block; still listed by `pane_list`. And that block comes only with a message
 * a window sent (with its `view`): none with one an extension or a lane sent.
 * 5.101: the daemon half's `completeModel({ thread?, tier?, fallback? })`: the model `complete` would ask, asking nothing.
 * 5.102: `superego.parked` (`ParkedCalls`), the tool calls parked on a signal of an extension's, to show and to wake, over
 * restarts; pi-durable's `defineSignal`, to define one; and `canPark`, whether a tool's call can wait so.
 * Also a `WebView`'s `onOpenWindow`, what becomes of a window its page opens (unset, the user's browser, as before).
 * 5.103: `Decision.clearedFrom`, the boards a standing decision was cleared from.
 * 5.104: panes minimized in one window, still open: `minimizePane`, `expandPane`, `useMinimizedPanes`, and `useKeptPage`,
 * a pane's web page as the window keeps it, drawn or not. A `WebView`'s `drivingControls`: Take over and Stop over the
 * page while the agent drives it. Its `access` event: whether the agent may use the site it's on. The daemon half's
 * `pages.onTaken` (bundled extensions'): the pages the user has, over an app's or a daemon's restart; `pages.handBack` is of one pane.
 * 5.105: `link` previews on hover and keyboard focus; `withPreview` for custom link drawings.
 * 5.106: the daemon half's `profiles.resolve(cwd, name)`: one profile loaded, for the agents it may run on and what it
 * goes without; `profiles.find` and `profiles.defaultFor` still load nothing.
 * 5.107: `TerminalOutput` on 'superego/ui': what a command printed, in the theme's terminal colours. A data view's icons
 * `play` and `stop` (a window from before leaves out a view that names one).
 * 5.108: `loginShell(command, { shell? })` on 'superego': how to run a command line in the user's login, interactive
 * shell, for `spawnGroup`: nothing started in the background outlives a stop, and SIGTERM ends it.
 * 5.109: `expose: ['cli']` on the daemon half's `method`, `value`, `scopedValue` and `state`'s `publish`: `superego call`
 * and `superego get` may read it. Left out, they refuse it, as every one from before.
 * Minor: something added (an extension that uses it asks for `^5.<minor>`); major: something an extension could rely
 * on changed or went, the rule from 2.5 on. Some minors above took things away all the same (5.73, 5.75, 5.83, 5.87 and
 * 5.88 the most, each saying what): lapses from the rule, and `^5` still lets in an extension that used those. An
 * extension whose `api` range this doesn't satisfy is refused when it's set up.
 */
export const EXTENSION_API = '5.109.0'

/** What a machine says of an extension set up there: `hello.extensions` and `features.changed` carry one each. */
/** `title`: what the window calls it (over a message it sent, a notice of its), when it says. */
export type ExtensionManifest = Pick<ExtensionAbout, 'name' | 'version' | 'api' | 'title'>

/** The version an extension counts as when it says none (a profile's may not). */
export const UNVERSIONED = '0.0.0'

/**
 * Bundled extensions that were renamed, old name → new: Studio is Canvas, and Ego the Superego agent, from 5.75. What
 * was kept under the old name moves to the new: a machine's as its daemon starts (the daemon's renamed.ts), a window's
 * own state as it loads (the app's local-state.ts).
 */
export const RENAMED_EXTENSIONS: Readonly<Record<string, string>> = { studio: 'canvas', ego: 'superego-agent' }

type Triple = [number, number, number]
const VERSION = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/
const PARTIAL = /^(0|[1-9]\d*)(?:\.(0|[1-9]\d*))?(?:\.(0|[1-9]\d*))?$/

/** `major.minor.patch`, or nothing when `text` isn't one (no prereleases, no build metadata). */
export function parseVersion(text: string): Triple | undefined {
  const m = VERSION.exec(text)
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : undefined
}

const compare = (a: Triple, b: Triple) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2]
/** `a` against `b`: negative when older, positive when newer. Versions that don't parse count as 0.0.0. */
export const compareVersion = (a: string, b: string) => compare(parseVersion(a) ?? [0, 0, 0], parseVersion(b) ?? [0, 0, 0])

type Test = (v: Triple) => boolean
/** The tests one comparator stands for: `^1.2`, `~1.2.3`, `>=1.2`, `<2`, `1.2` (1.2.x), `*`. */
function comparator(text: string): Test | undefined {
  if (text === '*' || text === 'x') return () => true
  const [, op = '', rest = ''] = /^(\^|~|>=|<=|>|<|=)?(.*)$/.exec(text)!
  const m = PARTIAL.exec(rest)
  if (!m) return undefined
  const parts = [m[1], m[2], m[3]].filter((p) => p !== undefined).map(Number)
  const low: Triple = [parts[0]!, parts[1] ?? 0, parts[2] ?? 0]
  const at = (v: Triple) => compare(v, low)
  // The version after the last part given: `1` → 2.0.0, `1.2` → 1.3.0, `1.2.3` → 1.2.4.
  const next = (n: number): Triple => n === 1 ? [low[0] + 1, 0, 0] : n === 2 ? [low[0], low[1] + 1, 0] : [low[0], low[1], low[2] + 1]
  const below = (high: Triple) => (v: Triple) => at(v) >= 0 && compare(v, high) < 0
  switch (op) {
    case '>=': return (v) => at(v) >= 0
    case '>': return parts.length === 3 ? (v) => at(v) > 0 : (v) => compare(v, next(parts.length)) >= 0
    case '<': return (v) => at(v) < 0
    case '<=': return parts.length === 3 ? (v) => at(v) <= 0 : (v) => compare(v, next(parts.length)) < 0
    // The leftmost part that isn't zero stays: ^1.2 is 1.x from 1.2, ^0.2 is 0.2.x, ^0.0.3 is 0.0.3 only.
    case '^': return below(low[0] > 0 || parts.length === 1 ? next(1) : low[1] > 0 || parts.length === 2 ? next(2) : next(3))
    case '~': return below(parts.length === 1 ? next(1) : next(2))
    default: return parts.length === 3 ? (v) => at(v) === 0 : below(next(parts.length))
  }
}

/** A range as a test, or nothing when it isn't one: comparators joined by spaces (all hold), sets by `||` (any). */
function compileRange(range: string): Test | undefined {
  const sets = range.trim().split('||').map((set) => set.trim().split(/\s+/).filter(Boolean).map(comparator))
  if (!sets.length || sets.some((set) => !set.length || set.some((test) => !test))) return undefined
  return (v) => sets.some((set) => set.every((test) => test!(v)))
}

/** Whether `range` is one `satisfies` understands. */
export const validRange = (range: string) => compileRange(range) !== undefined

/** Whether `version` is in `range` (`^1.2`, `>=1 <3`, `~1.4 || ^2`); false when either doesn't parse. */
export function satisfies(version: string, range: string): boolean {
  const v = parseVersion(version)
  const test = compileRange(range)
  return Boolean(v && test?.(v))
}

/**
 * What's wrong with how an extension says its versions, for this host: a version that isn't one, a range that isn't
 * one, or an API range `host` isn't in. Nothing when it can be set up.
 */
export function contractProblem(about: Pick<ExtensionAbout, 'name' | 'version' | 'api' | 'panes'>, host = EXTENSION_API): string | undefined {
  if (about.version !== undefined && !parseVersion(about.version)) return `Extension ${about.name}'s version "${about.version}" isn't major.minor.patch`
  // A pane kind described as an object (5.92) is dropped, unsaid, by an older host: an extension that describes one
  // asks for a host that reads it.
  const described = Object.entries(about.panes && typeof about.panes === 'object' ? about.panes : {}).find(([, kind]) => typeof kind === 'object' && kind !== null)
  if (described && (about.api === undefined || (validRange(about.api) && satisfies('5.91.0', about.api)))) {
    return `Extension ${about.name} describes pane kind ${described[0]} as an object, which needs extension API ^5.92: ask for it in its api`
  }
  // So are its `key`, `read` and `acts` (5.93) by a host before them.
  const acting = Object.entries(about.panes && typeof about.panes === 'object' ? about.panes : {})
    .find(([, kind]) => typeof kind === 'object' && kind !== null && (kind.key !== undefined || kind.read !== undefined || kind.acts !== undefined))
  if (acting && (about.api === undefined || (validRange(about.api) && satisfies('5.92.0', about.api)))) {
    return `Extension ${about.name} gives pane kind ${acting[0]} a key, read or acts, which need extension API ^5.93: ask for it in its api`
  }
  // And its `instead` (5.94).
  const instead = Object.entries(about.panes && typeof about.panes === 'object' ? about.panes : {})
    .find(([, kind]) => typeof kind === 'object' && kind !== null && kind.instead !== undefined)
  if (instead && (about.api === undefined || (validRange(about.api) && satisfies('5.93.0', about.api)))) {
    return `Extension ${about.name} says what pane kind ${instead[0]} has instead, which needs extension API ^5.94: ask for it in its api`
  }
  // And its `resume` (5.95).
  const resuming = Object.entries(about.panes && typeof about.panes === 'object' ? about.panes : {})
    .find(([, kind]) => typeof kind === 'object' && kind !== null && kind.resume !== undefined)
  if (resuming && (about.api === undefined || (validRange(about.api) && satisfies('5.94.0', about.api)))) {
    return `Extension ${about.name} says where pane kind ${resuming[0]} resumes, which needs extension API ^5.95: ask for it in its api`
  }
  // And its `quiet` (5.100).
  const quiet = Object.entries(about.panes && typeof about.panes === 'object' ? about.panes : {})
    .find(([, kind]) => typeof kind === 'object' && kind !== null && kind.quiet !== undefined)
  if (quiet && (about.api === undefined || (validRange(about.api) && satisfies('5.99.0', about.api)))) {
    return `Extension ${about.name} says pane kind ${quiet[0]} is quiet, which needs extension API ^5.100: ask for it in its api`
  }
  if (about.api === undefined) return undefined
  if (!validRange(about.api)) return `Extension ${about.name}'s api "${about.api}" isn't a version range (^1, ^1.2, >=1 <3)`
  if (!satisfies(host, about.api)) return `Extension ${about.name} needs extension API ${about.api}, and this Superego has ${host}: update ${newerSatisfies(host, about.api) ? 'Superego' : 'the extension'}`
  return undefined
}

/** Whether a host newer than `host` could be in `range`: then it's the host that's behind, not the extension. */
export function newerSatisfies(host: string, range: string) {
  const [major, minor] = parseVersion(host) ?? [0, 0, 0]
  const later = [
    ...Array.from({ length: 50 }, (_, k) => `${major}.${minor + k + 1}.0`),
    ...Array.from({ length: 10 }, (_, k) => [`${major + k + 1}.0.0`, `${major + k + 1}.99.0`]).flat(),
  ]
  return later.some((v) => satisfies(v, range))
}

/** An extension's manifest, from how it declares itself: only what it says. */
export const manifestOf = ({ name, version, api }: ExtensionAbout): ExtensionManifest => ({
  name, ...(version ? { version } : {}), ...(api ? { api } : {}),
})

/** What a machine offers, as a client keeps it from `hello` and `features.changed`: nothing before it has said. */
export type Offer = { features?: string[]; extensions?: ExtensionManifest[] }

/** The version a machine's `name` extension is at: `UNVERSIONED` when it says none, nothing when it isn't there (or is off). */
export function extensionVersion(offer: Offer | undefined, name: string): string | undefined {
  const extension = offer?.extensions?.find((e) => e.name === name)
  return extension && (extension.version ?? UNVERSIONED)
}

/**
 * Whether a machine offers `feature`: a protocol feature (one in `FEATURES`), an extension set up and on there
 * (`ext:git`), or one at a version in a range (`ext:git@^1.2`; an extension that says no version counts as 0.0.0).
 */
export function offers(offer: Offer | undefined, feature: string): boolean {
  const m = /^ext:([a-z][a-z0-9-]*)(?:@(.+))?$/.exec(feature)
  if (!m) return offer?.features?.includes(feature) ?? false
  const [, name, range] = m
  const version = extensionVersion(offer, name!)
  return version !== undefined && (range === undefined || satisfies(version, range))
}
