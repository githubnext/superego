# Working on Superego itself

New to this? Start with [the guide](guide.md) (`superego --skill guide`): the big picture, a first extension end to end, and testing; and [the cheat sheet](cheatsheet.md) of both halves.

For changes to the Superego repository (github.com/githubnext/superego): the core, or an extension bundled with the app.
A profile is the way to extend Superego for a project or for yourself; bundle an extension only when every Superego
user should have it.

## The repository

The repository's `docs/development.md` has the commands (`pnpm test`, `pnpm typecheck`, `pnpm check:diff`, `pnpm dev`,
`pnpm smoke <area>`), the packages and the bundled extensions; its `AGENTS.md`, the house rules. The extension API lives in `packages/daemon/src/extension.ts` (the daemon half, `DaemonApi`),
`packages/app/src/renderer/extension-api.ts` (the UI half, `UiApi`; the registry is `renderer/registry.tsx`),
`renderer/sdk-ui.ts` (what `superego/ui` exports) and `packages/protocol/src/contract.ts` (`EXTENSION_API` and what
each version added). After changing daemon code, `superego daemon restart` runs it.

## A bundled extension

A package in `extensions/<name>` with up to two halves, imported by the app at build time:

```text
extensions/orders/
  package.json        "name": "@superegotools/orders", "exports": { "./daemon": "./src/daemon.ts", "./ui": "./src/ui.tsx" }
  tsconfig.json       { "extends": "../tsconfig.json", "include": ["src", "test"] }
  src/shared.ts       what both halves agree on: `about` (what it is), tool names, value keys, setting keys, action ids, types
  src/daemon.ts       export default defineDaemonExtension({ … })   from '@superegotools/daemon'
  src/ui.tsx          export default defineUiExtension({ … })       from '@superegotools/app/ui'
  test/daemon.test.ts
```

Bundled code imports packages directly, not `'superego'`. A daemon half takes the daemon's side from `@superegotools/daemon`
(`defineDaemonExtension`, `defineAction` for machine actions, `RunRecord` and the other daemon types), and what both
sides speak from `@superegotools/protocol` (`RpcError`, `ExtensionAbout`, `ThreadInfo`); `defineExtension`, `defineTool`,
`section` from `@earendil-works/pi-durable`; schemas from `@earendil-works/pi-schema`. A UI half takes everything of
the window from `@superegotools/app/ui` (`defineAction` for window actions, hooks, components), and icons from
`@superegotools/ui`. Copy `extensions/tasks/package.json` for dependencies, and list only what `src` imports.

**Required or optional.** An extension says what it is once, in `src/shared.ts`, and spreads that into both halves:

<!-- check: module; import type { ExtensionAbout } from 'superego' -->
```ts
export const about = {
  name: 'orders', version: '1.0.0', api: '^5.22', title: 'Orders', description: 'Look orders up.', group: 'beside',
  panes: { order: 'an order, with its lines and status. Params: { id }' },   // the kinds its UI half draws, for pane_open
} satisfies ExtensionAbout
// (API ^5.92) A kind as `{ about, shares: ['id'] }`: the params of an open one the agent may be told (it's told its id
// and kind, else); `private: true` for one whose content is the user's (a terminal's), told by id and kind only. One
// described so needs `api: '^5.92'` (or later): it's refused without, as an older Superego would drop it unsaid.
// (API ^5.93) `key: ['id']`: the params that name what an open one shows, so pane_open of the same keeps it rather than
// opening another (the user's open takes its other params in; the agent's moves nothing, which its acts do). `key: []`:
// one of the kind a thread, whatever its params (a board); unset, only the very same params are the same pane.
// `read: 'the cards on screen…'` and `acts: { reveal: { about: '{ card }: show a card, marked', params: obj({ card: str() }) } }`: what pane_read and pane_act may do in an open one, done by
// its UI half's `usePaneActs` (window.md, Read and acted in). The daemon refuses the rest (a private kind, an act not here,
// args that don't fit), and another thread's pane. These need `api: '^5.93'`. (API ^5.94) `instead: 'board_read reads
// it'`: where pane_read and pane_act don't reach an open one (no read, or private), what does, or why nothing does: told
// with the kind and with their refusal. Every kind says one or the other ([by capability](#pane-kinds-by-capability)).
// (API ^5.95) `resume: { about: 'the card on screen', replaces: ['card'] }`: where an open one comes back to, on any
// device, kept by its UI half's `usePaneResume` (window.md, Where a pane was left); `replaces`, params that say where it was
// opened at, dropped once the user's own place is kept. Needs `api: '^5.95'`.
// (API ^5.100) `quiet: true`: never named in the `<panes_open>` block a message from a window comes with (pane_list
// still lists it). For a kind open in every thread of its sort that the extension's own prompt already tells the agent
// of (a lead's board); never for one whose being open says what "this" is (an editor, a diff, a page). Needs `api: '^5.100'`.
// daemon.ts: defineDaemonExtension({ ...about, setup(superego) { … } })
// ui.tsx:    defineUiExtension({ ...about, setup(superego) { … } })
```

Optional is the default, and almost always right: a machine can turn it off (Settings → Extensions & MCP lists it with
its `title` and `description`), a profile can leave it out (`without: ['orders']`), and the app works without it. A
thread that goes without it gets none of its agent parts or pane kinds, and the window draws none of its UI for that
thread (`ThreadInfo.without`): its panes already open are kept with the thread but not shown, its actions not offered.
`required: true` is for what the app is (thread rows, worktrees): never listed, never left out. Nothing else decides
this. An extension whose work is all in the window needs no daemon half (`links` and `browser` have none): the daemon
lists its `about` alone (from its `shared.ts`, which has no UI code), so every machine knows it from the start, window
or not: lists it in Settings, tells the agent of its `panes`, and lets profiles do without it. A window also declares
its extensions to each machine it connects to (`extension.declare`), for a daemon that doesn't bundle them. An
optional one also says (API ^5.22) where Settings → Extensions & MCP lists it and which preset turns it on. A machine
starts from a preset (`extensions.preset`: `core` or `full`, Full unless picked), and each switch is the preset's
until the user changes it, so an extension new to a machine follows the preset:

- `group`: what it's for, `'beside'` a thread (panes and what fills them), `'agent'` (what the agent can do and is
  told), `'thread'` (what the transcript and composer show) or `'around'` (getting around the app). Unset: listed
  under Other.
- `core: true`: in Core, the few a newcomer starts with (coding tools, Git, panes, the Superego agent…), as well as Full. Keep it for
  what a first thread needs. Unset: in Full only.
- `experimental`: in neither preset, its switch apart (setup shows it under the presets, Settings under Experimental)
  and tagged Experimental. Its default is its own: `true`, on until the user turns it off; `'off'`, off until they
  turn it on. Picking a preset leaves its switch as it is. `testDaemon` turns on an `'off'` one it's given.

An optional one is also **loaded on request** (API ^5.70): a thread's agent is told it in a line, its name and
`description` (so make that say what it's for), and `load_extension` gives it the extension's tools and prompt
sections from its next step, for the rest of the thread. Until then its tools are deferred and its sections say
nothing; its hooks, wraps and tasks apply from the start either way. `core: true` and `load: 'always'` are in every
thread from its first turn: `load: 'always'` is for one whose instructions shape every turn (`tasks`' reporting,
`mcp-servers`' list of servers), not for a capability the agent can fetch when it needs it. A scripted model
(`testDaemon`, replays) has every extension loaded from the start, so its turns can call any tool;
`testDaemon({ onRequest: true })` keeps them on request, to test that.

Where a window part and a machine part should differ, make them two extensions ([Required and
optional](lifecycle.md#required-and-optional)).

Then wire it in:

1. `app/package.json`: `"@superegotools/orders": "workspace:*"`, then `pnpm install`.
2. `app/src/daemon.ts`: add the daemon half to `extensions: [...]`; one with none, its `about` (export `./shared` from
   its `package.json`).
3. `app/src/renderer/main.tsx`: add the UI half to `mountApp(app, { extensions: [...] })`.
4. Root `tsconfig.json`: add `{ "path": "extensions/orders" }` to `references`, or `pnpm typecheck` skips it.
5. `docs/development.md`'s table of bundled extensions: a line for it.

A daemon half the app or a test configures is a factory named after it, `ordersExtension({ … })`, with the module's
default export the one most hosts want (`export default ordersExtension()`); one nothing configures is just the default
export.

Bundled extensions, and installed ones ([profiles.md](profiles.md#installed-extensions)), get more than a profile's:

- **Views in the window's places**: `titlebar` as well as `beside`, `pane` and `header`
  ([Views and the layout](window.md#views-and-the-layout)), and the app's slots (`overlay`, `sidebar.heading`,
  `onboarding`, `welcome`). A narrowing of the sidebar's threads: `superego.sidebarFilter`
  ([Narrowing the sidebar](ui.md#narrowing-the-sidebar)).
- **`superego.work(divide)`** to group a run of work in the transcript (as `tasks` does): `divide(run)` answers
  `WorkPart[]`, or undefined to leave it to the next; a run's `answered` (API ^5.80) says the agent answered after it.
- **Profile keys** (`superego.profileKey`, [daemon.md](daemon.md#the-agent)).
- **A Browser pane's page** (API ^5.24; not a profile's), from the daemon half: `superego.pages.attach({ thread, pane })` attaches to it
  in the app that shows it, on this computer or another (API ^5.39: another machine's `localhost` forwarded there, every
  address said back in the thread's machine's terms); none showing it, the most recently active app opens it where no
  window shows it, and `unseen` says so (as it changes), `{ host, page, send(method, params), on(event, fn), detach(), signal }`, for
  DevTools commands the app passes on (`PAGE_COMMANDS`: reading, input, navigation, screenshots, files for a file field,
  a response's body; script in worlds the session makes, or for a value in a local page's own). The app keeps the
  rules: local pages, and the sites the user allowed (a page or frame of another is refused, `site_not_allowed` with
  `RpcError.data` `{ site }`: ask the user, then `pages.allow(thread, site)`, API ^5.25, for that thread alone ("Always
  allow" is the user's to say to the app in its window, for one machine's threads); `pages.site(thread, url)`
  says whether one is allowed); files only from the thread's folder, and into a page beyond this computer only once the
  user says yes to them, each time (`upload_not_allowed` with `{ site, files }`, then `pages.allowUpload(thread, site,
  files)`, API ^5.27); and the user's take-over, which aborts `signal`
  (`reason.kind` `taken_over`) until `pages.handBack(thread, pane)`; `pages.onTaken(listener)` (API ^5.104) tells which
  pages the user has, over restarts, and when that isn't known (their app isn't connected). A frame of another site runs apart from the page (a
  process of its own, its node ids, worlds and coordinates its own): `frames()` lists them (`PageFrame`, `allowed` or
  not), `send(method, params, { frame })` reads and acts in one, `on`'s listener gets the frame an event came from (API
  ^5.38); input, navigation and screenshots go to the page, a point there landing in the frame. `browser` drives it,
  and asks the user (its thread's asks, `superego.asks`).
- **New thread fields**: `superego.newThreadField({ component, from })`. `component` gets `{ machine, cwd, value,
  onChange }` and draws a field in the dialog (a checkbox, say); its value goes to
  `thread.start` as `options.<name>`, for the daemon half's `starting` hook. `from(thread)` is its value for a thread
  started like that one (⌘N). Shown while the machine picked has the extension. `worktrees` has one.
- **App settings** (per user, in Settings → App & CLI, or another page of This app with `tab`: `'appearance'`,
  `'workspace'`, `'notifications'` (API ^5.77) or `'hotkeys'` (Shortcuts)): `superego.appSettings({ id, title,
  settings: [{ key: 'orders.x', … }] })`, read with `useAppSetting('orders.x')`, or `context.appSetting('orders.x')` in
  a [window action](ui.md#window-actions).
- **A settings section drawn your own way**, for what isn't a list of settings (a machine's MCP servers, its
  providers): the daemon half registers `{ id, title, ui: 'orders', settings: [], value: 'orders.list' }`, naming a
  live value of its own that it keeps current, and the UI half draws it with `superego.settings('orders', Component)`
  (given `{ target, section }`, the value as `section.data`, kept current: run actions with `{ machine: target }`, so a
  remote machine works the same). `data: () => …` instead is read with each snapshot, for what doesn't change between
  them. A sign-in of the
  extension's own runs in its daemon (`superego.auth.flow(context, run)`, answered `{ flow }`) and shows in the window
  with `<SignInFlow machine title start onClose />`. `extensions/mcp-servers` does all of it.
- **Byte streams**, for what doesn't fit JSON calls (a terminal's output and keystrokes): the daemon half accepts
  them with `superego.channel(kind, accept)` (`<name>.<kind>`; `accept(channel, params)` throws an `RpcError` to
  refuse, reads with `channel.onData`, writes with `channel.write`), and the window opens one with `channel(machine.id,
  kind, params)` from `superego/unstable`. A channel ends with its connection. `extensions/terminal` does it.
- **Changes by intent**, for a pane that shows changes: where the `diff.intents` app setting offers it, `IntentToggle`
  (By file / By intent), `useIntentsMode()`, `useIntents(machine.id, method, params, { enabled, refresh })` and
  `IntentDiff` from `superego/unstable`, over a daemon method answering `IntentsAnswer` (`@superegotools/protocol`) that
  groups the whole diff with `intentGrouper` from `@superegotools/daemon`: on the thread's own model (the Quick model, for
  another kind of agent's thread), and only when the user says to (`group: true`). `extensions/git` (`git.intents`) and
  `extensions/github` (`github.intents`) do it.
- **Sign-in requests** (bundled only): `superego.providerSignIn(provider)`, a provider's API with the user's sign-in,
  the token kept by the daemon ([keys](keys.md)).
- Whether a machine has it, and at which version: `has(machine, 'ext:orders@^1.2')`
  ([Versions and compatibility](lifecycle.md#versions-and-compatibility)).

## Pane kinds, by capability

What the agent can do in an open pane of each bundled kind: read it (`pane_read`), move what it shows (`pane_act`,
never taking the keyboard), and what a pane brings back when it's opened again (its params, kept with the thread; what
else, each window keeps for itself). Where it can't, why, and what does instead. A kind that says so in its `about`
(`read`, `acts`, `instead`) is told to the agent with it; the rest is said here until its kind says it. A new kind gets a
row (`docs.test.ts` checks every one has), and conforms to what it declares (`checkPaneKind`, [guide.md](guide.md#a-pane-kind-against-what-it-declares)).

| Kind | Read | Navigate | Restore |
|---|---|---|---|
| `editor` (core) | the file, the lines on screen and selected, unsaved edits, a rev | `reveal { line, to?, path? }`; Go to line (⌘⌥G) | the file (`path`); its scroll in each window |
| `diff` (git: Changes) | the files, the hunks of those loaded, what's on screen, a rev | `reveal { path, hunk \| line, to?, side? }`; ⌥↓ ⌥↑ | the base and view (`base`, `view`); folds and scroll in each window |
| `folder` (files) | the tree as drawn: its rows by path, the folders open, the one selected, those on screen | `reveal { path }`: the folders on the way opened, selected | the folder (`path`); not resumed yet (no `resume`): the folders open and where the tree was scrolled aren't kept, it opens folded |
| `processes` | what it lists (id, name, state), the one selected, its output following or not; the output is `process_logs`' | `select { id }`, `follow { id? }` | the one selected (`id`); not resumed yet (no `resume`): where its output was scrolled to isn't kept, it follows the end |
| `terminal` | no, private: `terminal_read`, of one the agent opened or the user mentions (`instead`) | no: a reveal would be keystrokes in the user's shell | the shell, run by the machine: a window attaching is replayed its output |
| `browser` | no: `browser_snapshot` and the browser tools, with the page's site rules and the user's takeover (`instead`) | the browser tools | the address (`url` or `path`); sign-ins stay in the app that has them |
| `thread` (core) | no: thread-tools' `thread_read` reads a thread | no | the thread (`thread`, `machine`) |
| `canvas` | no: `canvas_read` reads the canvas | no | its rounds and notes, kept by canvas; where it was looking isn't |
| `github-activity`, `pull-request` (github) | no: the github tools read the same | no | the address (`url`, `job`); the pull request's tab, per window |
| `ui` (agent-ui) | no: the agent drew it (`open_ui`), and redraws it by id (`update_ui`) | no | its blocks; what was typed into them isn't kept |
| `profile-source` (core) | no: the agent reads the file | no | the file |

## Tests

Use `superego/testing` (`@superegotools/sdk/testing`; [Testing](guide.md#testing)): `testDaemon({ extensions:
[yours], model: [callTool(…), say(…)] })` runs the daemon half against a real daemon with a scripted model, and
`mountUi({ extensions: [yours], machines: [fakeMachine({ … }) or daemonMachine(daemon)] })` the UI half in the window's
own registry and shell. No test opens a daemon by hand: `extensions/tasks/test/daemon.test.ts` is a short one to copy,
`extensions/agent-ui/test/daemon.test.ts` a longer one, `extensions/terminal/test/daemon.test.ts` one that opens
channels. What a test needs that `testDaemon` lacks goes in it (`packages/sdk/src/testing`), not in the test. A fixed
sleep is only for "nothing happened" where nothing says so, with a comment.

Pure logic (parsing, dividing work, a composer provider's `word`, a `sentWith` reader) gets plain unit tests; see
`extensions/skills/test/names.test.ts`. `pnpm test` runs everything under `packages/*/test` and
`extensions/*/test`.

## Conventions

- Comments explain why and what something is for, in plain words, at the top of each file.
- Name things after what the user sees: thread, pane, project, machine.
- Name your CSS classes after the extension (`.orders-list`, `.orders-list__row`). The window's own look comes through
  its components (`PaneMessage`, `PaneNote`, `PaneAction`, `PaneItem`, `PaneTabs`, `PaneButton`, `HeaderChip`, `ThreadBadge`, `Chip`, `DiffStat`), never its
  class names, and a fact through `factsOf<T>(thread, about)`.
- Keep this skill (`packages/cli/skill/`) and `docs/` in step when the extension API, profiles or commands change.
