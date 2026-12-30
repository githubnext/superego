# Cheat sheet

What each half of an extension registers, a line each, linked to where it's described. The [guide](guide.md) builds
one. Names are `<extension>.<something>`, except tools and pane kinds.

| Daemon half (`superego.` in `setup`) | For |
|---|---|
| `agent(defineExtension({ tools, sections, hooks }), { always? })` | the agent's tools, prompt sections and hooks ([tools](tools.md), [The agent](daemon.md#the-agent)) |
| `action(defineAction({ id, params, run, expose?, keys?, thread?, consent? }))` | an intent: logged, in ⌘K, `superego do` with `expose: ['ui', 'cli']` ([Actions](daemon.md#actions-methods-and-values)) |
| `method(id, run, { params })`, `call(id, params)` | a read for the UI; another extension's read; `expose: ['cli']` (^5.109) offers yours to `superego call`, a value's to `superego get` |
| `value(key, initial)`, `scopedValue(key, initial)` | live state clients watch, whole or per scope (a thread, a folder) |
| `parked(signal, changed)` | the tool calls that wait on something outside, over restarts ([Waiting on the user](daemon.md#common-patterns)) |
| `view(id, { title, context, fits, value \| method })` | a view drawn from blocks, no UI code ([Data-only views](window.md#data-only-views)) |
| `dispatch(id, params)`, `actions(exposure)` | run any action on the machine as this extension; list them |
| `threads.*` | list, read, start, send to, notice, archive and watch threads ([Threads](daemon.md#threads)) |
| `threads.notice(id, notice)` | tell the user in a thread without a run, or wake its agent ([notices](notices.md)) |
| `thread({ starting, archived, … })`, `state()`, `facts()`, `waiting()` | a thread's life and the extension's state with it ([A thread's life](lifecycle.md#a-threads-life), [state](daemon.md#a-threads-life-and-state)) |
| `status()`, `invalidate()`, `quiet()`, `recap()` | a thread needing the user; whose runs someone else hears; a run's line |
| `beforeSend()`, `mention()`, `toolCalls()` | rewrite what a message gives the agent; say what `@kind:id` names ([Mentions](composer.md#what-a-mention-names)); hear tool calls ([Watching tool calls](daemon.md#watching-tool-calls)) |
| `agentFor()`, `agentParts()`, `agentKind()`, `complete()` | choose a thread's agent; add parts to any; a kind of agent ([A kind of agent](daemon.md#a-kind-of-agent)); ask a model once |
| `settings.register()`, `settings` on the half | machine settings of its own ([Declared settings](daemon.md#declared-settings)) |
| `secrets.get()`, `providerKey()` | its `secret` settings ([Secrets](keys.md#secrets)); the user's API keys ([keys](keys.md)) |
| `dir`, `jsonFile()` | its folder; a JSON state file ([A state file](daemon.md#a-state-file)) |
| `projects.*`, `projectSetting()` | the machine's projects, and a setting of its own on them ([Projects](daemon.md#projects)) |
| `machines.*` | other machines: calls, their threads, git between checkouts ([machines](machines.md)) |
| `place()`, `machines.own()` | (^5.96) offer a place to start a thread, and own the machines made for it ([Machines you make](machines.md#machines-you-make)); `asked` (^5.97) answers [what one asks](machines.md#what-a-machine-asks); `pack`, `slept` (^5.98) have one [put away asleep](machines.md#put-away-asleep) |
| `pages.capture()` | a still of a web page ([Stills of pages](daemon.md#stills-of-pages)) |
| `auth.flow()` | a sign-in flow for the client running an action |
| `signal`, `problem()` | aborted at teardown ([lifecycle](lifecycle.md#lifecycle-and-ownership)); say something failed after setup |
| `spawnGroup()`, `adoptGroup()`, `loginShell()` (^5.108) (from `'superego'`) | commands as a process group, in the user's shell if need be ([Running commands](daemon.md#running-commands)); for long-lived ones, [Processes](services.md#processes) |

| UI half (`superego.` in `setup`) | For |
|---|---|
| `pane(kind, { title, component, menu?, opens?, urls?, … })` | a kind of pane ([The setup API](ui.md#the-setup-api)) |
| `view(id, { title, context, fits, default, component })` | UI the layout places ([Views and the layout](window.md#views-and-the-layout)) |
| `slot(name, Component, { order, children })` | a place behaviour decides: chips, badges, menus, above the composer ([Slots](ui.md#slots)) |
| `tool(name, row \| Component, { fold, group })` | how a tool's calls look ([Tool rows](ui.md#tool-rows)) |
| `entry(kind, Component)`, `codeBlock(languages, Component)` | transcript entries and notices of a kind; fenced code blocks ([Code blocks](ui.md#code-blocks)) |
| `link({ match, open, render?, target?, scheme? })` | claim links ([Links](window.md#links)) |
| `asks(useAsks)` | what waits on the user in a thread, its face as blocks, drawn at its end and answered by the composer ([asks](asks.md)) |
| `action(defineAction({ id, title, keys?, when?, run }))` | a window action, with keys and in ⌘K ([Window actions](ui.md#window-actions)) |
| `composer.complete()`, `.mention()`, `.command()`, `.sentWith()` | the message box: completions, `@` mentions, `/` commands, what `beforeSend` added |
| `paneSuggestion(useSuggestion)` | a pane to lead with beside a thread with none ([Suggesting a pane](window.md#suggesting-a-pane)) |
| `on(event, listener)`, `window` | hear the window ([Hearing the window](window.md#hearing-the-window)) |
| `store(key, initial)`, `appSetting(key)` | state its actions and components share; an app setting now |
| `style(css)`, `theme(theme)` | CSS scoped to what it draws ([Styling](ui.md#styling)); a theme ([Themes](ui.md#themes)) |
| `settings(ui, Component)` | draw a daemon half's settings section |
| `dispatch(id, params, { machine })`, `signal` | run an action outside React; aborted at teardown |
| `sidebarFilter()`, `appSettings()`, `newThreadField()`, `work()` | the app's extensions only (bundled or installed): [Narrowing the sidebar](ui.md#narrowing-the-sidebar), [bundled](bundled.md) |

In components, from `'superego/ui'` ([From 'superego/ui'](ui.md#from-superegoui)):

- **machines:** `useValue`, `useMethod`, `preloadMethod`, `call`, `useDispatch`, `has`, `version`
- **threads and the window:** `useThreads`, `useAllThreads`, `useAllProjects`, `useProjects`, `useSelection`,
  `useMachines`, `useThreadAsks`, `useShell`, `useComposer`, `usePlacement` ([Reading threads](window.md#reading-threads))
- **in a pane:** `PaneHeader`, `PaneNote`, `PaneAction`, `PaneItem`, `PaneTabs`, `PaneToolbar`, `PaneMessage`,
  `useTabNote`, `useTabGlyph`, `usePaneMention` ([Inside a pane](ui.md#inside-a-pane))
- **to build from:** `Markdown`, `FileEditor`, `TextEditor`, `Diff`, `Picker`, `Question`, `ThreadRef`, `Lightbox`,
  `TerminalOutput`, `SignInFlow`, `ConfirmDialog`, `PromptDialog`, `Dialog`, `Button`, `HeaderChip`, `ThreadBadge`, `Chip`, the icons

Machines update at different times: see [Versions and compatibility](lifecycle.md#versions-and-compatibility).
