# The daemon half

New here? Start with [the guide](guide.md) and the [cheat sheet](cheatsheet.md).

A daemon half runs in the machine's daemon, beside the agents. Besides tools, it can define **actions** (intents the
UI and command line run, and the Superego agent lists), **methods** (reads for a pane), **live values** (state clients watch), **pane
kinds** described to the agent, a thread's **blocked** status, and reach **threads**. A profile lists it in
`extensions`, like an agent part; a `setup` function tells them apart.

<!-- check: module; declare function lookUp(number: string): Promise<{ status: string } | undefined>; declare function refund(number: string): Promise<void> -->
```ts
import { defineDaemonExtension, defineAction, defineExtension, defineTool, obj, str, RpcError } from 'superego'

export default defineDaemonExtension({
  name: 'orders',                       // lowercase; prefixes its actions and values: orders.<something>
  // The pane kinds its UI draws, told to the agent so pane_open can open them.
  panes: { order: 'an order, with its lines and status. Params: { id }' },
  setup(superego) {
    // Tools for the agent, with access to everything in this closure.
    superego.agent(defineExtension({ name: 'orders', tools: [/* defineTool(…) */] }))

    // A read: a pane calls it (call(machine.id, 'orders.find', { number })). Not logged, not an action.
    superego.method('orders.find', async ({ number }) => {
      const order = await lookUp(number)
      if (!order) throw new RpcError('not_found', `No order ${number}`)
      return order                      // any JSON; the caller gets it
    }, { params: obj({ number: str() }) })

    // An action: an intent, run from the UI (dispatch) or the command line (superego do orders.refund --number 12).
    superego.action(defineAction({
      id: 'orders.refund', title: 'Refund an order', expose: ['ui', 'cli'],
      params: obj({ number: str() }),
      async run({ number }) { await refund(number); return null },
    }))

    // A live value: clients watch orders.recent and get every change.
    const recent = superego.value<string[]>('orders.recent', [])
    recent.update((list) => ['1234', ...list].slice(0, 10))

    return () => { /* cleanup: runs when the profile reloads or the daemon stops */ }
  },
})
```

## Setup and teardown

`setup` runs when its profile loads (a thread's first turn, a window listing one of its threads, or an interrupted run
resuming) and again after its files change, the previous set-up torn down first. Everything it registers goes at
teardown, so register freely; keep `setup` quick (15s at most) and never await work that loads a profile in it. The
whole story, with what to clean up and what stays: [lifecycle](lifecycle.md#lifecycle-and-ownership).

## Running commands

Run commands with `spawnGroup(command, args, { cwd, signal, grace? })` from `'superego'`, not `spawn`: the command and
everything it starts are one process group. `stop()` (or `signal` aborting) sends the group SIGTERM, then SIGKILL
after `grace` (5s), and resolves once none of it is left; `exited` resolves with `{ code, stopped }` once the whole
group is gone. Stopping a shell alone leaves what it started running. On Windows it ends the tree at once
(`taskkill /T /F`).

Its environment is the daemon's, which has taken in the user's login shell's (their PATH, the keys their `~/.zshrc`
exports: [cli.md](cli.md#environment)), however the daemon was started. It runs the command itself, not through their
shell: no aliases or shell functions.

(API ^5.108) To run a command line as their terminal would, with their aliases and functions, wrap it in
`loginShell(command, { shell? })`, not `$SHELL -ilc` yourself:

<!-- check: daemon; declare const cwd: string; import { loginShell } from 'superego' -->
```ts
const { file, args } = loginShell('pnpm build && pnpm test')
const run = spawnGroup(file, args, { cwd, signal: superego.signal })
```

An interactive shell puts background jobs in groups of their own and ignores SIGTERM; in sh, bash, zsh, ksh, dash and
mksh, `loginShell` undoes both, so `stop()` reaches everything at once (exit code 143), and leaves out what the shell
says of having no terminal. In fish it only turns job control off; another shell gets the command as it is. The user's
startup files run first (slow for some), and what they print comes before the command's output. POSIX only.

(API ^5.18) What should outlive the daemon (it restarts on every update): `spawnGroup(…, { outlive: true })`, its
output to a file rather than a pipe, its leader's pid, `(await processTable.lookup(pid)).start` and
`await processTable.boot()` kept; after a restart, check the machine hasn't booted since and the pid is still that
process, and take it back with `adoptGroup(pid, { grace, start })` (`exited`, `stop()`). At teardown, `release()` it:
it runs on for the next daemon. Most extensions want the bundled Processes instead ([Processes](services.md#processes)):
it does all of this, and the user sees and stops them.

## The API

### Actions, methods and values

| | |
|---|---|
| `action(defineAction({ id, title, params?, expose?, keys?, thread?, consent?, run }))` | an action `<name>.<action>`, logged (an `attachments` param's files by name, type and size: API ^5.49). `consent: true`: the user's to run alone (answering an ask): refused to a thread's shell and to every extension. `expose`: `['ui']` (default) for the window; add `'cli'` for the command line (and the Superego agent); `'outside'` makes it a `superego mcp` tool, only for what's safe to hand any MCP client. `run(params, context)` returns JSON or throws `RpcError(code, message, { hint })`. Who's asking: `context.from`, a thread's agent (from its shell); `context.by` (API ^5.21), the extension that dispatched it; neither, the user `keys: 'mod+shift+b'` binds it in the window while one of this machine's threads is shown; `thread: true` fills in its `thread` |
| `dispatch(id, params)`, `actions(exposure?)` | run any action on this machine as this extension (`settings.set`, another extension's); list them (`'cli'`: what `superego do` runs) |
| `method(name, run, { params?, expose? })` | a read `<name>.<method>` that clients `call`; params checked first. Not logged, not in ⌘K. `expose: ['cli']` (API ^5.109): `superego call` may run it, only for one that changes nothing and spends nothing; else the command line refuses it |
| `call(id, params)` | call another extension's method on this machine (`skills.list`); rejects if none has it |
| `value(key, initial, { expose? })` | a live value `<name>.<key>`: `get()`, `set(next)`, `update(fn)`. In memory. UI: `useValue(machine, key)` (null until published). `expose: ['cli']` (API ^5.109; on `scopedValue` and `state`'s `publish` too): `superego get` prints it |
| `scopedValue(key, initial, { expose? })` | a live value per scope: `get(scope)`, `set(scope, next)`, `update(scope, fn)`, `delete(scope)`, `scopes()`. UI: `useValue(machine, key, { scope })`, which hears only that scope. Use it for anything per thread. A scope is any non-empty string: a thread's id, or what several threads share, a folder (`thread.cwd`) or a project's id, so threads in one checkout watch one runner. Nothing forgets a scope for you: `delete` it when its last thread is done with it (an `archived` hook). In memory |
| `parked(signal, changed)` | (API ^5.102) the tool calls parked on a signal of yours, `list()`, and `signal(call, value)` to wake one: see [Waiting on the user](#common-patterns) |
| `view(id, { title, icon?, context, fits, default?, narrow?, order?, value \| method, about? })` | a view drawn from blocks, no UI code: see [Data-only views](window.md#data-only-views) |

### Threads

| | |
|---|---|
| `threads.list({ archived?, hidden?, snoozed?, mine? })` | every thread: `{ id, title, cwd, status, profile, facts, … }`; or the archived or hidden ones. Snoozed ones run on and are listed (`snoozed`, API ^5.85: only them, or `false`, none). `mine` (a profile's half only): those of the profiles that list it, through `extends` too, loaded or not |
| `threads.get(id)`, `threads.rename(id, title)` | one thread, archived too (`not_found` if none); title it (API ^5.74), not over a title the user gave: answers whether it did |
| `threads.of(conversationId)` | the thread a tool call belongs to: `threads.of(api.conversationId)` |
| `threads.conversation(id)` | its pi-durable conversation, to submit to or watch |
| `threads.attachments(id)` | the folder on this machine where a thread keeps its files. Clients read one with `file.read` by absolute path (an image with `image.read`, thumbnail or whole) |
| `threads.start({ cwd?, title?, prompt?, profile?, noProfile?, parent?, hidden?, options?, without? })` | start a thread as `thread.start` does, hooks too. `parent`: a child. `hidden`: in no list, no profile, an agent of the extension's own (the Superego agent's); find it by `owner` in `list({ hidden: true })`; it takes no messages while the extension is off. `options`: for `starting` hooks, by name. `without` (API ^5.40): optional extensions it goes without for its life, besides its profile's (`['thread-tools']`) |
| `threads.send(id, text, { whenBusy?, exposure?, from?, context?, wake?, attachments?, failed? })` | send a message (after its run, if working), drawn outlined, under your extension's title. `exposure`: whom for, from an action's context; `from`: the thread it's from, which signs it for the agent (`From [title](thread:<id>):`, API ^5.47): pass bare words. Both kept, for transforms. `context` (API ^5.21): what the agent alone is told with the words (a window doesn't show it, API ^5.49); `attachments` (API ^5.49): files, `{ name, mimeType, data }` (base64), kept as a window's are; `wake` (API ^5.21): unattended, within the [wake budget](notices.md#waking-the-agent); `failed` (API ^5.74): it says something failed, [never routine](notices.md#notices). Answers `{ woke, held? }` |
| `threads.notice(id, { text, kind?, data?, actions?, agent?, wake?, quiet?, failed? })` | (API ^5.17) tell the user something in a thread without a run (`wake`, API ^5.18: and start its agent's run on it): [Notices](notices.md#notices). Answers `{ woke, held? }` (API ^5.21) |
| `threads.activity(id)` | (API ^5.40) the tool call it's in now: `{ tool, subject?, command?, since }` (`subject`: a command's first line, a path, a URL…; `command` (^5.61): the whole command; `since`: when this daemon first saw it running), or undefined; Claude Agent's too |
| `threads.lastAnswer(id)`, `threads.entries(id, limit?)` | its last answer as text; its newest transcript entries since last cleared, newest first (pi-durable's records: not a stable shape) |
| `threads.answering(conversationId, callId)` | how the message a tool call answers came: `{ by?, from?, exposure? }` (`{}` for a window's user). Undefined if the call isn't found. To act for the user alone, require no `by`, no `from`, and `exposure` not `outside` |
| `threads.idle(id, { signal? })` | wait until it isn't working (run ended, or needs the user); resolves to its info (as it is, if `signal` aborts) |
| `threads.noteRead(reader, read)`, `threads.parentRead(thread)` | record that `reader` read a thread as `read` (its `ThreadInfo`) said it stood (kept in memory, for its parent only, if it wasn't working); whether a thread's parent has read it as of `thread.activeAt` or later |
| `threads.archive(id, { whenIdle? })`, `threads.unarchive(id)` | `archive` resolves to `{ notes }`, each extension's hooks' notes by name. `whenIdle`: once its run ends, across restarts too, its notes then said in the thread (a thread archiving itself) |
| `threads.clear(id)` | start a thread over: run stopped, new context, transcript starting after this, panes closed |

### A thread's life and state

| | |
|---|---|
| `thread({ starting, abandoned, started, turnStart, turnEnd, stopped, blocked, archiving, archived, unarchiving, unarchiveAbandoned, unarchived })` | hooks into a thread's life: [A thread's life](lifecycle.md#a-threads-life) |
| `state<T>({ publish? })` | its own state with each thread, kept across restarts: `get(id)`, `set(id, next \| undefined)`, `update(id, edit)`. `publish: { key: '<name>.<key>', empty }` also publishes it as a scoped live value, read when a scope is first watched and kept current: null until read (or while the extension is off there), then `empty` for a thread with no state, else the state; a failed read is logged and stays null |
| `facts(({ id, state }) => …)` | what clients see of a thread as `thread.facts.<name>`; nothing for undefined |
| `status((threadId) => …)` | `{ kind: 'question' \| 'permission' \| 'auth', msg? }` while a thread needs the user (it shows blocked); or `{ working: 'Waiting: …' }` (API ^5.6), what its run waits on besides the user. Call `invalidate()` when its inputs change |
| `waiting(({ id, state }) => number \| undefined)` | (API ^5.74) what waits on the user in a thread, summed into `thread.facts.waiting`; `invalidate()` on change |
| `quiet(({ id, state }) => boolean)` | a thread whose runs someone else hears (thread-reports' child): its finishing or failing isn't unread or notified; needing the user still is. Worked out with its info; `invalidate()` when its inputs change |
| `recap(({ thread, answer, calls }) => …)` | a line saying what a run did (`calls`: `{ name, arguments, failed }`, oldest first), carried by its `done` status and notification. First answer wins; default: the answer's first sentence. Quick, no side effects |
| `toolCalls(({ thread, call, result }) => …)` | hear each tool call once it ends: [Watching tool calls](#watching-tool-calls) |
| `reportToolCall({ thread, call, result })` | (API ^5.20) an agent kind's: tell `toolCalls` of a call its own agent made. See [A kind of agent](#a-kind-of-agent) |
| `beforeSend(({ thread, text, attachments, content, by, exposure, from }) => …)` | rewrite what a message gives the agent before its turn. `content`: blocks so far (`{ type: 'text', text }`, `{ type: 'image', data, mimeType }`), text first; return new blocks, or nothing. `by`: the sending extension (absent for the user's); `exposure`: `outside`, `cli`, or what `threads.send` passed; `from`: the sending thread (a child's prompt: its parent); `view` (API ^5.92): what the sending window showed beside the thread (`PaneView`: the pane last worked in, those on screen, lines selected in one), absent but for a window's message. Run in order, each given the last one's; a throw fails the send |
| `mention(kind, ({ ref, kind, id, thread }) => …)` | (API ^5.16) say what `@<kind>:<id>` names in a message sent: [Mentions](#mentions) |

Hooks, `state`, `facts`, `beforeSend`, `mention` and `toolCalls` skip threads that go without the extension; a profile's apply
only to its own threads.

### The agent

| | |
|---|---|
| `agent(part, { always? })` | give this profile's agents a part ([tools](tools.md)). Answers a handle: `replace(next)` swaps it (threads get it from their next request, mid-run too), `remove()`; calling it removes it, so `setup: (s) => s.agent(part)` returns its cleanup. `always: false`: only to threads `agentFor` or `agentParts` give it to |
| `agentFor(({ id, state, profile }) => …)` | choose a thread's agent: `{ instructions?, model?, thinking?, extensions?, without?, setup? }`, or nothing. First answer wins; quick, no side effects. `setup`: an agent that sets the machine up (the Superego agent); others' `agentParts` see it |
| `agentParts(({ id, hidden, owner, profile, setup, model, thinking }) => …)` | add parts to whatever agent a thread has, at every send; every extension's add up, after `agentFor`'s and before the profile's. `profile`: `{ ref, spec }` as loaded now. Answers parts given with `agent(part, { always: false })`, or nothing. May be async, up to 5s; a throw or a late answer adds nothing that turn |
| `agentKind({ name, runner, menu?, profile?, describe? })` | (API ^5.3) a kind of agent: see [below](#a-kind-of-agent) |
| `complete({ thread?, tier?, fallback?, system, prompt, maxTokens?, signal?, timeout? })` | (API ^5.33) ask a model once, outside any turn (the thread sees nothing): `{ text, model, truncated }`. `tier: 'quick'` (the default) runs on the user's Quick model, else a light model of the thread's provider, else the thread's own (not with `fallback: false`, API ^5.58: it rejects `no_model` instead); `'thread'` on the thread's own (none given: the machine's default). Cut off by `signal`, teardown, or `timeout` (60s quick, 180s thread); rejects with an `RpcError` whose `kind` says why: `cancelled`, `timeout`, `no_model`, `scripted` (a test's replayed model), `rejected`, `model_failed` |
| `completeModel({ thread?, tier?, fallback? })` | (API ^5.101) the model `complete` would ask for the same, `provider/model`, asking it nothing: to name it before its tokens are spent, or keep an answer by it. Rejects `no_model` as `complete` would |
| `profileKey(key, { check?, merge?, brings?, title? })` | a profile key of its own (`mcpServers` is mcp-servers'), camelCase, not the core's. `check(value)` says why a value won't do (the load fails); `merge(base, own)` for `extends` (default: own replaces); `brings(value)` names what it brings (`profile.list`'s `brings`, by `title`). Read it as `agentParts`' `profile.spec[key]` or `starting`'s `draft.profile.spec[key]`. Bundled only |
| `projectSetting({ key, title, description?, schema \| profile, machine? })` | (API ^5.41) a project setting of its own (camelCase; not the core's): `project.update` checks a value against `schema` (`obj`, `str`, …); listed in the `project.settings` value. Read it from a project's `settings`. (API ^5.54) `machine: true`: each machine has its own: read `project.machineSettings[id]`, set with `projects.update(id, { here })`. (API ^5.81) `profile: { nullLabel? }` instead of `schema`: a profile's name, picked in Project settings from the project's profiles on that machine |

### Settings, secrets and files

| | |
|---|---|
| `settings.register({ id, title, settings, ui?, data? \| value? })` | a settings section `<name>`, keys `<name>.<key>`. `ui` names a UI-half component for it. `data` is read with each snapshot (for watchers, again only once a setting it reads changes: an async one's are `dataReads: [keys]`, else any); or `value: '<name>.<key>'`, a live value given to the component as `section.data`, kept current. A profile's half's is there while its profile is loaded: [declare](#declared-settings) a plain one instead |
| `settings.get(key)`, `settings.snapshot()`, `settings.onChange(fn)` | read any setting; all, with sections (a `value` section's as `data`); hear changes |
| `settings.retire(key)` | (API ^5.81) take a setting of its own that no section declares any longer out of the settings, answering its value (undefined: none): to carry it over elsewhere (a project setting) once, leaving nothing behind |
| `secrets.get(key)`, `secrets.onChange(key, fn)` | (API ^5.8) one of its own `secret` settings, or undefined while unset; hear it set, replaced or cleared. See [Secrets](#secrets) |
| `secrets.set(key, value)` | (API ^5.97) keep a secret it was given itself (a key a sign-in ended with) under a key a section of its declares (`hidden`); `null` forgets it. One the user types is theirs to set |
| `dir` | (API ^5.8) its folder, `<dataDir>/extensions/<name>`, made 0700 when first read: JSON files, a `node:sqlite` database, a cache. Kept through teardown, being switched off and its profile going (`superego extensions` lists orphaned ones). The Superego agent never reads its files, so the extension's own credentials (a refresh token) may go there |
| `jsonFile(name, { empty, check?, trouble })` | (API ^5.21) its JSON state file, `name` in `dir`: [A state file](#a-state-file) |
| `dataDir`, `agentsDir` | the data folder (`~/.superego`); the agents' folder (`~/.agents`, or `SUPEREGO_AGENTS`): `skills/`, `AGENTS.md` |
| `images.fit(image, limits?)` | (API ^5.12) an image (`{ data, mimeType }`, base64) fitted within `{ maxWidth, maxHeight, maxBytes, jpegQuality }` (unset: 2000×2000, 4.5 MB, 80), as the core fits what it sends a model: as it is when it fits, else scaled down and encoded again (PNG, then JPEG at falling qualities). `{ data, mimeType, resized? }`, or undefined when it can't be. On a worker |
| `loginEnv()` | (API ^5.11) the user's login shell's environment as it read (`$SHELL -ilc`: their `~/.zshrc`'s keys, the PATH with mise's, Homebrew's and npm's programs): `{ env }`, or `{ error }` when the shell didn't answer. The daemon reads it once as it starts and takes it into its own environment, so `process.env` and what `spawnGroup` starts have it already ([cli.md](cli.md#environment)). A failed read is tried again by the next to ask |
| `providerKey(provider, { ask? })` | (API ^5.75) a provider's API key, to call its API yourself: stored in Settings → Models & Providers, else from the login shell's environment. Your own providers' (`providers`) freely, another's (`providerKeys`) once the user allows it: [keys](keys.md) |

### Declared settings

(API ^5.45) A section that is plain data (no computed type, no `data`) goes on the half itself, as `settings`, in
`settings.register`'s shape, `hidden` a boolean. It's registered while the half is set up and, for a profile the user
can pick (theirs, their sources', Superego's), from the daemon's start, before any thread loads the profile: Settings
shows it, and `settings.get` reads it, from the first. Its `setup` doesn't run for that.

A `profile` setting is one of the machine's profiles by name, or `null` for none (shown as `nullLabel`, else "None"). A
machine's setting only: clients see it as a `choice` of the profiles there are now.

<!-- check: module -->
```ts
import { defineDaemonExtension } from 'superego'

export default defineDaemonExtension({
  name: 'crew',
  settings: [{ id: 'crew', title: 'Crew', settings: [
    { key: 'crew.size', title: 'Crew size', default: 3, type: { type: 'number', min: 1, max: 9 } },
    { key: 'crew.as', title: 'Members run as', default: null, type: { type: 'profile', nullLabel: "The folder's default" } },
  ] }],
  setup(superego) {
    superego.method('crew.as', async () => superego.settings.get<string | null>('crew.as'))
  },
})
```

### Projects

| | |
|---|---|
| `projects.list()`, `projects.get(id)` | this machine's projects: `{ id, name, icon?, remote?, settings, machineSettings?, conversations?, conversationProfile?, paths, repo?, joined?, createdAt, updatedAt }`; `get` throws `not_found`. One id on several machines is one project. `machineSettings`: `{ [machine id]: { key: value } }`, each machine's own; `conversations` (API ^5.74): `{ [machine id]: thread id }` (profiles.md, Lead) |
| `projects.of(dir)` | the project a folder belongs to (by its main checkout), or undefined |
| `projects.update(id, { name?, icon?, settings?, here?, conversation? })` | rename it, give it an icon (emoji, icon name or image path; null: none), set settings (null: unset), over its `.superego/project.json`. `here`: this machine's own `machine: true` settings; `conversation` (API ^5.74): its conversation here (null: none) |
| `projects.onChange(() => …)` | (API ^5.99) hear every change to them: read `list` again |
| `projects.onCreated((project) => …)` | hear each project made on this machine (New project, `superego project add`, `project.create`), not one found by its project file. A throw is this extension's problem |

A `starting` hook's draft has `project` when the thread starts in one. See [Projects](cli.md#projects).

### Machines, sign-in and the rest

| | |
|---|---|
| `machines.list()`, `machines.call(machine, method, params)` | the machines this daemon reaches (`machines.json`, link states); call one as a client would (`thread.start`), as this extension: consent actions refused. Empty if none. More: [machines](machines.md) |
| `machines.add({ label?, target?, command?, via? })`, `machines.update(id, { label?, enabled?, target?, command? })`, `machines.remove(id)` | change that list (shared with the app and `superego machines`); `add` and `update` answer the entry. Refused where the daemon reaches no other machines, and with `via` or `command` (the user's consent: Settings → Manage machines… or their own terminal) |
| `place(spec)`, `machines.own(owner)`, `machines.sleep(id)`, `machines.refresh(id)`, `secrets.move(from, to)` | (API ^5.96) offer a place to start a thread, and own the machines made for it: [Machines you make](machines.md#machines-you-make) |
| `auth.flow(context, async (flow) => …)` | a sign-in flow from an action, for the client that ran it (`auth.event`, `auth.respond`, `auth.cancel`). Answers `{ flow }` to return. `flow.emit(event)` (`auth_url` with an optional loopback `callback`, `device_code`, `info`, `progress`), `await flow.prompt({ type, message })` (`text`, `secret`, `select`, `manual_code`), `flow.signal`. Ends `done` on resolve, `failed` on throw. The window draws it with `SignInFlow` ([ui](ui.md)) |
| `extensions()` | the app's extensions here (core, bundled, windows'; not profiles'): `{ name, title?, description?, version?, optional, on, secrets? }` (`on`: its switch here, the machine's preset's unless the user changed it). `secrets`: files in the data folder an extension says hold keys (`about.secrets`), which the Superego agent never reads |
| `profiles.defaultFor(cwd)` | (API ^5.40) the profile a new thread in `cwd` starts with when it names none (`profile.default`: the project's `profile` setting, else its repository's `default`, else the user's): `{ name, scope, dir }`, or undefined for none. For a profile's half, `mine` too: whether that profile has this half (so an orchestrator doesn't start another of itself), by its profile.ts, nothing loaded |
| `profiles.find(cwd, name)` | (API ^5.47) the profile `name` a thread in `cwd` would start as (the project's before yours), with `mine` as above; undefined when there's none |
| `profiles.resolve(cwd, name)` | (API ^5.106) as `find`, but loads that one profile, running its code: also `agents` (the kinds its threads may run on, `'superego'` for Superego's own) and `without`, those of one it extends included. Throws when it isn't allowed or doesn't load, so `find` first to turn one down unloaded |
| `app` | `{ name, id }` |
| `machine` | (API ^5.54) `{ id, hostname, name }`: `id`, stable, as clients, machines and `machineSettings` know it; `name` (^5.66), as the others do |
| `signal` | aborted at teardown (profile reloaded or gone, daemon stopping); (API ^5.18) its `reason.why` says which: `'stopping'`, `'reload'` or `'failed'` (its setup) |
| `problem(message)` | (API ^5.60) tell the user something failed after setup, with no thread or window to say it in (a migration): shown in Settings and `superego extensions`, and logged; gone on restart |

### A kind of agent

`superego.agentKind({ name, runner, menu?, profile?, describe? })` (API ^5.3): threads whose profile says
`agent: '<name>'` (the extension's name, or `<name>.<kind>`) have every turn run by `runner`, a pi-durable task,
instead of a model. Claude Agent (`extensions/claude-agent`) is one.

- The runner reads the conversation (`runtime.context`), appends the turn's entries (`AssistantEntry`,
  `ToolResultEntry`), may stream its answer (`pi.live.generation.message`, a deferred commit), and completes with
  `{ entryId }` of its answer, or fails with why.
- The daemon owns the run: status, Stop (its `abort` handler, after `runtime.signal`), messages sent meanwhile. An
  agent that takes messages mid-turn places them with `placeSteers(tx, conversationId, runtime.settings, runtime.now())`
  (watch `InboxDoc`).
- A thread keeps its kind for life; `thread.setProfile` moves one only while it has no conversation.
- `menu()` (API ^5.6): its group in the model menus, `{ title, description?, models: [{ value, label, thinking }], unavailable? }`,
  or `{ unavailable }` saying why it isn't offered, or nothing; async up to 3s. Its models are `<name>/<model>`. Made
  the machine's default, it starts new threads only while listed available; else they're refused with `unavailable`.
- `profile: { name, make() }`: the profile a thread started on one of its models runs with, made if missing. The
  thread's model and thinking reach `agentParts` (`model`, `thinking`).
- `superego.reportToolCall({ thread, call: { id, name, args }, result: { isError, text? } })` (API ^5.20): calls the
  runner's agent makes itself, not through Superego's tool round, don't reach `toolCalls` on their own: report each as
  it ends, named as its transcript has it (Superego's names where the tool is the same, its arguments as theirs:
  `bash`'s `command`). Throws for a thread not of this extension's kinds.
- `describe({ id, model?, thinking?, profile?, state? })` (API ^5.7): what a thread runs on, where its model shows:
  `{ model, provider?, thinking?, about?, context? }` ("Claude Opus", `anthropic`, `high`, "runs your Claude Code",
  `{ tokens, max }`), as `ThreadInfo.agent`, `model`, `provider`, `thinking`, `context`. Asked as the info is made:
  keep it quick.

## Secrets

A key or token is a setting of type `secret` in the extension's section. Its value lives in the machine's secret store;
every client (the window, `superego settings`, the Superego agent, `settings.get` over RPC, snapshots) sees only `true` or `false`.

- The user sets it in Settings (Save, Replace, Clear) or with `superego secrets set <key>` in their own terminal. That's
  a consent action (`secrets.set`), refused to a thread's shell and to every extension (`dispatch`, `machines.call`),
  here or on another machine. The action log shows `•••`, and a `validate` message never contains it.
- Secrets, like `dir`, belong to the name: two profiles' extensions of one name share them.
- A secret's key is the extension's name, a dot, then lowercase letters, digits, `.`, `_` or `-` (`mail.api-token`);
  others are refused at registration.

<!-- check: daemon; declare function connect(token: string): void -->
```ts
superego.settings.register({ id: 'mail', title: 'Mail', settings: [
  { key: 'mail.token', title: 'API token', description: 'From your mail provider’s settings.', type: { type: 'secret', placeholder: 'fmu1-…' } },
] })
const reconnect = async () => { const token = await superego.secrets.get('mail.token'); if (token) connect(token) }
superego.secrets.onChange('mail.token', () => void reconnect())
void reconnect()
```

| Where | Store |
|---|---|
| macOS | the login keychain (`security`): a generic password, service `superego-secrets-<hash of the data folder>`, account the key |
| Linux with a Secret Service | `secret-tool` (GNOME Keyring, KWallet) |
| neither, or `SUPEREGO_SECRETS=file` | AES-256-GCM, each value bound to its key, in `~/.superego/secrets.json`, key in `~/.superego/secrets.key`, both 0600 |

`secrets.json` also records which keys are set and where, so a snapshot never asks the keychain. Settings shows where
each is kept.

It keeps tokens out of settings, snapshots, `superego settings`, the data folder as the Superego agent reads it, transcripts and logs.
It isn't a vault: code running as the user can read the keychain (`security find-generic-password`) or the key file,
and an allowed project profile has that reach.

A key in a `string` setting is plain text everywhere (a string's `secret: true` is gone; such a setting is refused).
Change its type to `secret` under the same key: the value moves into the store at the next setup.

## Common patterns

**A tool that needs the thread's folder:**

<!-- check: daemon -->
```ts
const where = defineTool({
  name: 'where', description: "Say the thread's folder.", parameters: obj({}),
  async execute(args, api) {
    const { cwd } = await superego.threads.get(superego.threads.of(api.conversationId)!)
    return { output: [{ type: 'text', text: cwd }] }
  },
})
```

(`api.env?.cwd` is the same folder, without a lookup.)

**Data for a pane:** the pane calls a method with the thread's id; the method returns JSON. Keep actions for changes.
See [ui](ui.md).

**A file, as it changes:** Node's `watchFile` hears one made, changed or removed, its folder not there yet too, and
saves that replace it. Publish it as a live value; the UI half reads `useValue(machine, 'builds.config', { scope: dir })`.

<!-- check: daemon; import { readFile } from 'node:fs/promises'; import { unwatchFile, watchFile } from 'node:fs'; import { join } from 'node:path' -->
```ts
const config = superego.scopedValue<string | null>('builds.config', null)
const follow = (dir: string) => {
  const file = join(dir, '.superego', 'run.json')
  const read = async () => config.set(dir, await readFile(file, 'utf8').catch(() => null))
  watchFile(file, { interval: 1000 }, read)
  superego.signal.addEventListener('abort', () => unwatchFile(file, read))
  return read()
}
```

**Waiting on the user** (as `agent-ui` does; API ^5.102): the tool parks its call rather than waiting in `execute`, so
the question and its answer outlive a restart. Define the answer (`defineSignal({ name: '<name>.answered', version, schema })`);
`execute` reads it (`api.readSignal(Answered, 'answer', context)`), and with none yet returns
`{ kind: 'sleep', signals: [Answered.key('answer')], checkpoint: question }`. `superego.parked(Answered, changed)` lists
the calls that wait (`list()`, each `checkpoint` what it parked with; those from before a restart too): publish them as a
live value as `setup` runs and on each `changed`, contribute `status` so the thread shows blocked, and have an action
(`<name>.answer`) wake one with `signal(call, value)`, which answers `delivered` once and `duplicate` or `closed` to a
later one. Mark the tool `replay: 'safe'`: it runs again with the answer. In a Claude Agent or Antigravity thread a call
can't park (`await canPark(api, context)` is false): wait in `execute` there, a resolver in a `Map`, as long as the turn
lasts.

## Mentions

(API ^5.16) `superego.mention(kind, resolve)` says what a mention of yours names, once a message with one is sent
(`@note:roadmap`, `@canvas:"Fox & Rhino"`: your UI half offers them, `composer.mention`, [composer](composer.md#mentions)).
The bundled Mentions extension asks `resolve` with `{ ref, kind, id, thread }` (the id unquoted) and tells the agent
in the block that goes with the message, a line each: `<ref> is a <kind>: <what resolve said>`, or what one is called
in place of the kind, given `mention(kind, resolve, { noun })` (API ^5.23: `'pull request'`, a few words with no colon,
comma or full stop). Say what it is and how
to read it, in a line; nothing inlined. Answer `undefined` for one that names nothing: it stays as typed, and isn't
drawn as a link. Each answer gets 2s: a slower one, or a throw, counts as nothing (logged), and never holds up the
send. `kind` is lowercase letters, digits and dashes, one resolver per kind (not `thread`, `file` or `folder`).
`mentionResolver(kind, thread)` finds the resolver a thread has, for an extension that reads mentions itself.

```ts
import { defineDaemonExtension } from 'superego'

export default defineDaemonExtension({
  name: 'notes', api: '^5.16',
  setup(superego) {
    superego.mention('note', async ({ id }) => {
      const note = await fetch(`http://localhost:4000/notes/${encodeURIComponent(id)}`).then((r) => r.ok ? r.json() as Promise<{ title: string }> : undefined)
      return note && `${JSON.stringify(note.title)}. Read it with note_read (slug: ${JSON.stringify(id)}).`
    })
  },
})
```

## Stills of pages

(API ^5.49) `superego.pages.capture(thread, { url, width?, height?, scheme?, scale?, timeout? })` takes a still of a web
page as the thread's agent may see it, for any extension (a profile's too): a link's preview, a page's look before and
after a change, a design's directions side by side.

- The user's Superego app takes it (the most recently used one, on any computer), on a page of its own that no window
  shows, in the session of the thread's Browser panes (their sign-ins), and lets it go after.
- `url` is the thread's machine's address: its `localhost` is its own, as the agent's pages are. Laid out at
  `width`×`height` CSS pixels (1280×800), in `scheme` (`'light'` or `'dark'`, as `prefers-color-scheme`; the page's own
  unless given), drawn at `scale` (1), once it has loaded and come to rest, or as it is after `timeout` ms (15s, at
  most 60s).
- The rules are the agent's: the page and every frame in it local to the thread's machine, or of a site the user let
  the agent use in the thread. Else it's refused, `site_not_allowed` with `{ site }` in the error's `data`.
- It answers `{ data, mimeType: 'image/png', width, height, url }` (`data` base64; the size in pixels; the address it
  ended at), or throws: `no_page` when no app is open, `failed` when the page didn't load (nothing answers there),
  `invalid_params` for a size, scale or address that won't do.

<!-- check: daemon; import { writeFile } from 'node:fs/promises'; import { join } from 'node:path' -->
```ts
const still = await superego.pages.capture('t1', { url: 'http://localhost:5173/deck?v=a', width: 1280, height: 800, scheme: 'dark' })
await writeFile(join(superego.dir, 'deck-a.png'), Buffer.from(still.data, 'base64'))
```

In a test, `testDaemon({ pages: { capture } })` is an app that takes them ([Testing](guide.md#testing)).

## A state file

(API ^5.21) What an extension keeps across restarts that isn't a thread's (`state`) nor a setting goes in one JSON
file of its own: `superego.jsonFile(name, { empty, check?, trouble })`, `name` a file in `dir`.

- `read()` returns a fresh copy of the latest committed state (`empty` when none, then each save that landed; a failed
  save changes nothing). A file that doesn't parse or fails `check` is moved to `<name>.bad-<time>` (`bad` holds its
  text) and never overwritten; if moving fails, saves are refused until it's fixed or removed.
- `save(data)` whole, on every change: written atomically (a temporary file, renamed), one save at a time, the saves
  made meanwhile going as one, the newest (give a function to have it asked as it's written). Waits for `read`.
- `trouble(message)` is told what's wrong (it didn't read, a save failed) and, with `undefined`, that it's right again:
  show it where the user looks, a live value your Settings section reads. It's logged too. A failed save also rejects.
- Teardown waits for the last save, after your cleanup (which may save once more); saves after it are refused.

<!-- check: daemon -->
```ts
type Kept = { version: 1; orders: string[] }
const problem = superego.value<string | null>('orders.problem', null)
const file = superego.jsonFile<Kept>('orders.json', {
  empty: { version: 1, orders: [] },
  check: (data) => Array.isArray((data as Kept).orders) ? undefined : 'it has no list of orders',
  trouble: (message) => problem.set(message ?? null),
})
const kept = await file.read()
kept.orders.push('1234')
await file.save(kept)
```

## Watching tool calls

`superego.toolCalls(fn)` calls `fn({ thread, call: { id, name, args }, result: { isError, text? } })` after each tool
call, errors too (`text`: what the model was told). It only watches: the run doesn't wait, and a throw is logged. It
hears a Claude Agent thread's calls too, Claude Code's own included, named as Superego's where they're the same tool
(`bash` with its `command`, `read`, `edit` and `write` with their `path`; their other arguments Claude Code's: an
`edit`'s are `old_string` and `new_string`); its other tools by Claude Code's names (`Grep`, `Skill`, `Agent`). This
one marks threads that ran `sqlite3`, for the [sidebar mark in ui.md](ui.md#a-mark-in-the-sidebar):

```ts
// db.ts; in profile.ts: extensions: ['./db.ts']
import { defineDaemonExtension } from 'superego'

export default defineDaemonExtension({
  name: 'db',
  setup(superego) {
    const touched = superego.state<{ why: string }>()
    superego.facts(({ state }) => state)              // clients see it as thread.facts.db
    superego.toolCalls(async ({ thread, call }) => {
      const command = String((call.args as { command?: unknown }).command ?? '')
      if (call.name === 'bash' && /\bsqlite3\b/.test(command)) await touched.set(thread, { why: command.slice(0, 80) })
    })
  },
})
```

## Trying it

```sh
superego actions --all | grep orders     # registered? (after a thread with the profile took a turn)
superego do orders.refund --number 1234  # run an action as the UI would
superego actions log                     # recent runs, with errors
superego call orders.find --number 1234  # read a method with expose: ['cli']
superego get orders.recent               # a live value with expose: ['cli'] (--thread <thread>: a thread's)
```
