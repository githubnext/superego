# Cheat sheet

What each half of an extension registers, a line each. The [guide](guide.md) builds one; [daemon.md](daemon.md) and
[ui.md](ui.md) have the details.

| Daemon half (`superego.` in `setup`) | For |
|---|---|
| `agent(defineExtension({ tools, sections, hooks }))` → `replace(next)`, `remove()` | the agent's tools, prompt sections and hooks. `replace` takes effect from the next request, mid-run too; calling the handle removes it, so `setup: (s) => s.agent(part)` returns its cleanup |
| `action(defineAction({ id: 'x.y', params, run }))` | an intent: logged, in ⌘K. `expose: ['ui', 'cli']` for `superego do`; `keys` binds it while one of the machine's threads is shown (`thread: true` fills in `thread`) |
| `method('x.y', run, { params })` | a read for the UI; params checked first |
| `value('x.y', initial)` → `get`, `set`, `update` | live state the UI watches; in memory |
| `scopedValue('x.y', initial)` → `get(scope)`, `set(scope, next)`, `update(scope, edit)`, `delete(scope)`, `scopes()` | live state per scope (a thread's id); a window watching one scope hears only it. In memory: `delete` a thread's when done |
| `signal` | aborted at teardown: for its own timers, watchers and fetches ([lifecycle](lifecycle.md#lifecycle-and-ownership)) |
| `view('x.y', { title, icon, context, fits, default, value \| method })` | a view drawn from blocks, no UI code ([Data-only views](window.md#data-only-views)); its buttons have that machine's authority |
| `status((thread) => ({ kind: 'question' }))`, `invalidate()` | show a thread as needing you |
| `beforeSend(({ thread, text, attachments, content, by, exposure }) => [...content, block])` | add to what a message gives the agent; return nothing to leave it. `by`: the sending extension (absent for the user); `exposure`: `outside`, `cli` |
| `mention('note', ({ ref, id, thread }) => 'a line, or undefined', { noun })` | (API ^5.16) what `@note:<id>` names in a message sent, told to the agent; 2s each; `noun` (^5.23): what one is called ([Mentions](daemon.md#mentions)) |
| `settings.register({ id: 'x', settings })`, `settings.get`, `settings.snapshot`, `settings.onChange` | machine settings of its own (`x.…`); read any. Plain ones go on the half as `settings: [section]` (API ^5.45): shown before its profile loads ([Declared settings](daemon.md#declared-settings)); `type: 'profile'` picks a profile |
| `providerKey(provider)`; `providers: [...]`, `providerKeys: [...]` on the half | (API ^5.75) the user's API key for a provider: its own (Replicate, listed in Settings → Providers) freely, another's (OpenAI) once the user allows it ([keys](keys.md)) |
| `secrets.get('x.token')`, `secrets.onChange('x.token', fn)` | a `type: 'secret'` setting the user sets; clients see only set or not ([Secrets](daemon.md#secrets)) |
| `dir` | its folder, `<dataDir>/extensions/x` (0700): JSON, `node:sqlite`, a cache; kept through teardown |
| `jsonFile(name, { empty, check?, trouble })` | (API ^5.21) a JSON state file in `dir`: `read()` a copy of what it holds (as last saved), `save(data)` whole; atomic, one save at a time, a bad one kept aside, never written over ([State files](daemon.md#a-state-file)) |
| `dispatch(id, params)`, `actions(exposure)` | run any action on the machine as this extension; list them |
| `call(id, params)` | another extension's method on this machine (`skills.list`) |
| `thread({ starting, abandoned, started, turnStart, turnEnd, stopped, blocked, archiving, archived, unarchiving, unarchiveAbandoned, unarchived })` | a thread's life ([A thread's life](lifecycle.md#a-threads-life)): move it, refuse to archive it, clean up after it, hear its runs |
| `state()` → `get(id)`, `set(id, next)`, `update(id, edit)` | its own state with each thread, across restarts; `starting` gives a new one its first |
| `facts(({ id, state }) => …)` | what clients see as `thread.facts.<name>` |
| `quiet(({ id, state }) => boolean)` | its runs' ends aren't unread or notified (someone else hears them); needing you still is |
| `recap(({ thread, answer, calls }) => …)` | a run's line, for its `done` status and notification; first answer wins, else the answer's first sentence |
| `toolCalls(({ thread, call, result }) => …)` | hear each tool call once it ends; read-only ([Watching tool calls](daemon.md#watching-tool-calls)) |
| `agentFor(({ id, state, profile }) => ({ instructions, model, extensions, without }))` | choose a thread's agent; first answer wins |
| `complete({ thread, tier: 'quick', system, prompt, signal })` | (API ^5.33) ask a model once, outside any turn: `{ text, model }`; `quick` runs on the Quick model or a light one ([The agent](daemon.md#the-agent)) |
| `agentParts(({ id, hidden, owner, profile }) => [part])` | add parts to any thread's agent at each send (given with `agent(part, { always: false })`); all add up; up to 5s |
| `auth.flow(context, async (flow) => …)` → `{ flow }` | a sign-in flow for the client running an action: `flow.emit({ type: 'auth_url', url, callback })`, `await flow.prompt({ type: 'manual_code', message })`, `flow.signal`. Drawn with `SignInFlow` |
| `threads.list({ archived, hidden })`, `get(id)`, `of(conversationId)`, `conversation(id)`, `attachments(id)` | reach threads, and the folder a thread keeps files in |
| `threads.start({ …, parent, hidden, options })`, `send(id, text, { context?, wake?, attachments? })`, `lastAnswer(id)`, `idle(id)`, `entries(id, limit)`, `archive(id, { whenIdle })`, `unarchive(id)`, `clear(id)` | run threads as the thread tools do. `hidden`: an agent of its own, in no list (find it by `owner`); `entries`: not a stable shape; `clear`: start over. A message `send` sends shows your title over it |
| `threads.notice(id, { text, kind?, data?, actions?, agent?, wake?, quiet?, failed? })` | (API ^5.17) tell the user in a thread, no run (`wake`, API ^5.18: start one): unread and notified, the agent told as context; buttons send a message or dispatch an action ([Notices](notices.md#notices)). Waking: [Waking the agent](notices.md#waking-the-agent) |
| `pages.capture(thread, { url, width?, height?, scheme?, scale?, timeout? })` | (API ^5.49) a still of a web page as the thread's agent may see it: a PNG, taken off-screen by the user's app ([Stills of pages](daemon.md#stills-of-pages)) |
| `machines.list()`, `machines.call(machine, method, params)` | the other machines this daemon reaches, and a call to one (no consent actions) |
| `agentsDir`, `dataDir` | `~/.agents` (skills, `AGENTS.md`); `~/.superego` |

| UI half (`superego.` in `setup`) | For |
|---|---|
| `view('x.y', { title, icon, context, fits, default, narrow, order, component })` | UI the layout places, in `titlebar`, `beside`, `pane`, `header` ([Views and the layout](window.md#views-and-the-layout)); the sidebar is the core's |
| `slot(name, Component, { order })` | `header.chips`, `thread.badge`, `thread.menu`, `sidebar.heading`, `composer.above`, `draft.below`, `thread.lead`, `details.section`, `editor.side`, `editor.bar`, `overlay`, `home.section`, `onboarding`, `welcome` ([slots](ui.md#slots)) |
| `asks(useAsks)` | (API ^5.30) what waits on the user in a thread, drawn at the transcript's end with a line above the composer: a hook returning `Ask[]` (`{ id, at, kind?, aside?, context?, question?, detail?, line?, options?, safe?, pick?(index, from?), reply }`; ^5.69: `aside`, `from`); `<Question … picked>` draws one answered ([asking](asks.md#asking-the-user)) |
| `sidebarFilter(useFilter)` | narrow the sidebar's projects' threads: a hook returning `{ shows, title?, footer? }` or undefined ([narrowing](ui.md#narrowing-the-sidebar)) |
| `paneSuggestion(useSuggestion, { order })` | a pane to lead with on the mat beside a thread with none open: a hook returning `{ kind, params?, title, detail?, icon? }` or undefined ([suggesting](window.md#suggesting-a-pane)) |
| `newThreadField({ component, from })` | a New thread field, sent as `options.<name>` for `starting`; `from(thread)` its value for one started like `thread`. Bundled only |
| `signal` | aborted at teardown (UI reloaded or revoked) |
| `on(event, listener)` → off; `window` | `thread.status`, `select`, `focus`, `visibility`; `window` is `{ focused, visible, selection, thread, machines, threads }` now |
| `style(css)` → remove | CSS scoped to what this profile draws ([Styling](ui.md#styling)); an app extension's styles the window |
| `theme({ id, name, appearance, syntax, terminal, ui, accent })` | a theme in Settings → Appearance ([Themes](ui.md#themes)) |
| `appSetting(key)` | an app setting now, outside React |
| `pane(kind, { title, component, icon, file, menu, opens, fallback, folders, urls, defaultWidth, preload, conversation })` | a pane kind; `opens`, `folders`, `urls`: what a thread names opens in it; `fallback`: any file; `defaultWidth` (API ^5.29): how wide it starts, px or `(room) => px` ([widths](window.md#pane-widths)); `preload` (API ^5.34): fetch ahead as the pane picker points at it; `conversation` (API ^5.75): opened beside a project's conversation as its row opens it |
| `tool(name, { icon, verbs, subject, stat, meta, body, phrase, file, weight, done }, { fold })` | how a tool's calls look, described ([Tool rows](ui.md#tool-rows)) |
| `tool(name, Component, { fold, group })` | drawn whole; `fold: false` shows them outside the run's fold; `group` (API ^5.24) draws a run's calls together past a count |
| `tool('mcp__*', …)` | a prefix: tools without their own row; longest wins |
| `entry(kind, Component)` | transcript entries of a kind it writes; also draws the daemon half's notices of that `kind` (API ^5.17) |
| `codeBlock(languages, Component)` | fenced code blocks of a language, drawn yourself: `{ language, code, compact, streaming }` |
| `link({ match, open, render, target, scheme })` | claim links ([Links](window.md#links)) |
| `composer.complete({ title, word(text, caret), items(word, { machine, cwd, thread? }) })` | complete the word being typed: `{ label, detail, icon, end, insert }` |
| `composer.mention({ kind, title, icon, list \| search, href })` | (API ^5.16) things `@` offers, written `@<kind>:<id>`; sent, drawn as links (`<kind>:<id>`) ([Mentions](ui.md#mentions)) |
| `composer.command({ name, detail, takes?, run(rest, { machine, thread }) })` | (API ^5.19) `/<name>` opening a message runs it instead of sending; `{ send }` back sends that after all ([Commands](ui.md#commands)) |
| `composer.sentWith({ read(blocks, origin), component, words })` | draw what `beforeSend` added, under sent messages; `origin` (API ^5.43): `by` an extension, `from` a thread, whose messages show folded unless `read` takes every text block |
| `work(divide)` | split a run of work into titled parts; bundled only |
| `action(defineAction({ id, keys, when, run }))` | a window action with keys, in ⌘K while `when(context)` holds; a profile's only while one of its threads is shown |
| `store('open', initial, { persist })` → `get`, `set`, `use()` | state its actions and components share, kept as `<name>.open` |
| `appSettings({ id, settings, tab? })` | per-user settings in Settings → App & CLI (or `tab`: `appearance`, `workspace`, `notifications`, `hotkeys`); `useAppSetting(key)`, `context.appSetting(key)`; bundled only |
| `settings(ui, Component)` | draw under a settings section naming `ui` |
| `dispatch(id, params, { machine })` | run an action outside React |

Names: everything is `<extension>.<something>`, except tools and pane kinds.

In components ([From 'superego/ui'](ui.md#from-superegoui)): `useThreads`, `useAllThreads`, `useAllProjects` (API ^5.50), `useProjects`,
`useSelection`, `useMachines` ([Reading threads](window.md#reading-threads)), `useThreadAsks(machine.id, id)` (API ^5.43: another thread's asks), `useValue(machine, key, { scope })`,
`useMethod(machine.id, method, params, { enabled, refresh, throttleMs })`, `preloadMethod(machine.id, method, params)` (API ^5.34), `useDispatch`, `call`, `has(machine, 'ext:x@^1.2')`
(set up and on there, at a version; UI-only extensions never appear), `version(machine, 'x')`; `<PaneHeader>`,
`<PaneNote>`, `<PaneButton>`, `<PaneAction>`, `<PaneItem>`, `<PaneTabs>`, `<PaneToolbar>` (API ^5.31: a header's items giving way to its ···, [window.md](window.md#a-panes-header)), `<PaneMessage>`, `useTabNote`, `useTabGlyph`, `usePaneMention` (API ^5.23: Add to message in its header); `<HeaderChip menu?>` (API ^5.17 `menu`: `<ThreadMenuItem>`s), `<ThreadBadge>`, `<Chip>`,
`factsOf(thread, name)`; `<ThreadRef machine id>`; `transcriptLinks(machine, thread)`; `<Picker>`;
`FileEditor`, `TextEditor`, `Markdown`, `Question` (API ^5.30), `Diff`, `SignInFlow`, `Lightbox` and `useImageSource` (API ^5.78); `<ConfirmDialog>` and `<PromptDialog>` to ask (API ^5.15;
[Dialogs](ui.md#dialogs)), `<Dialog footer flush>`, `<Button variant="danger">`.

Machines update at different times. The window draws none of a UI half for a machine running its extension at another
major. A UI half calling its daemon half where there may be none (a window view) checks `has(machine, 'ext:x')` first
and says so, or offers nothing. See [Versions and compatibility](lifecycle.md#versions-and-compatibility).
