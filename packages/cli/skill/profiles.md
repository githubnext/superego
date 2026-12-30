# Profiles

A profile is what an agent is: a folder with a `profile.ts`, and the files it names.

| Where | Whose | Runs |
|---|---|---|
| `~/.superego/profiles/<name>/` | yours, for every folder on this machine | always |
| `<source>/profiles/<name>/` | yours, from an installed [profile source](#profile-sources) | always |
| `<project>/.superego/profiles/<name>/` | the project's, for threads in it and below (up to its repository's top) | once [allowed](#allowing) |
| the app's `profiles/<name>/` | [Superego's own](#superegos-own-profiles), read-only, for every folder | always |

A thread takes its profile when it starts and keeps it. A project's profile replaces yours of the same name, unless it
`extends` it; yours replaces Superego's of the same name the same way. Without `-P`, it gets the folder's default:

1. the project's: its `profile` setting (`superego profile default <name>` in it, or Project settings… in its row's
   right-click in the sidebar), the same on every machine that has it; else the repository's own profile named `default`
2. yours: picked in Settings → Agents & Profiles (`profile.default`), else yours named `default` (unless the default
   model is another kind of agent's, Claude Code's, which brings its own profile)
3. none: Superego's own agent, on the machine's default model

`superego profile default` says which, and whose choice it is; `profile.default` (`cwd?`) answers the same. A
worktree's threads take its project's. Only a [project](cli.md#projects) has a pick of its own: make a folder one first.

```sh
superego profile new support           # .superego/profiles/support/profile.ts here, allowed
superego profile new --user            # ~/.superego/profiles/default
superego profile default lead --user   # yours: what new threads start with
superego profile default support       # this project's (--none: none; --reset: unpick)
superego profile types                 # types for this project's existing profiles (--user: yours)
superego -P support -p "Order 1234?"   # a thread with it
```

## profile.ts

```ts
import { defineProfile } from 'superego'

export default defineProfile({
  description: 'Answers customer mail',              // shown where a profile is picked
  model: 'anthropic/claude-sonnet-4-5',              // provider/model; else the machine's default
  thinking: 'medium',
  // agent: 'claude-agent',                          // another kind of agent, for its threads' whole life
  prompt: 'You answer customer email for Acme. Be brief.',
  extensions: ['./orders.ts'],                       // daemon side
  ui: ['./ui/order.tsx'],                            // window side: defineUiExtension modules
  panes: {                                           // pane kinds its UI adds, told to the agent for pane_open
    order: 'an order, with its lines and status. Params: { id }',
  },
  without: ['agent-ui'],                             // optional extensions to leave out
  load: ['processes'],                               // extensions loaded on request that its threads have from the start
  options: { worktrees: true },                      // what its threads ask extensions for, by name
  extends: 'user:default',                           // start from your profile of that name ('app:<name>': Superego's), and add to it
  mcpServers: [                                      // the mcp-servers extension's key
    'linear',                                        // the machine's, by name
    { docs: { command: 'node', args: ['./tools/docs-mcp.js'], auth: { type: 'env', names: ['DOCS_TOKEN'] } } },  // its own
  ],
  suggestions: { commands: { archive: false }, guidance: 'Mail goes on all day: suggest the next reply.' },  // the suggestions extension's
})
```

Every field is optional and no other is taken: a misspelt key fails the type check. One that loads anyway (a key no
extension reads, a `without` naming no extension) is reported on the profile's card (its name in the title bar) and in
`profile.list`'s `problems`.

| Field | |
|---|---|
| `prompt` | the agent's instructions, after its extensions' prompt sections. With `extends`, the two are joined |
| `extensions` | its own files, as paths from the profile's folder: one outside it is refused (one for every thread is [installed](#installed-extensions) instead). What they import may be anywhere (a helper shared between profiles); a project's counts those toward what's [allowed](#allowing). Each default-exports an **agent part**, `defineExtension({ name, tools, sections })` ([tools](tools.md)), or a **daemon half**, `defineDaemonExtension({ name, setup(superego) { … } })` ([daemon](daemon.md)) |
| `ui` | window modules ([ui](ui.md)), drawn only in this profile's threads. Its own files, as `extensions`: one listed from outside its folder (`../default/run/ui.tsx`) is left out; list one of its own that imports it instead (`export { default } from '../default/run/ui.tsx'`). A file that won't load (left out, not there, doesn't compile, imports what it can't) is said on the profile's row in Settings → Agents & Profiles and in `superego extensions`, and its other files load without it. With `extends`, the other's come too, each loaded from its own folder |
| `panes` | each pane kind its UI registers, with its params, so the agent can open one. With `extends`, descriptions merge by kind: this profile's description wins |
| `without` | optional extensions (Settings → Extensions & MCP, `superego extensions`) its threads go without: the core's `coding-tools` (read, write, edit, bash), `panes` (pane_open) and `agents-md`; bundled ones such as `skills`, `thread-tools` ([thread-tools.md](thread-tools.md)), `agent-ui`, `terminal`, `mcp-servers`. No tools, prompt sections or UI of theirs. Required ones (the sidebar) can't be left out. With `extends`, its own list replaces the other's: `without: []` brings back what that one left out. A thread's agent is told what it goes without and why, so it can tell the user |
| `load` | extensions loaded on request ([bundled.md](bundled.md), installed ones too) that its threads have from their first turn, by name: their tools and instructions there without the agent loading them. With `extends`, its own list replaces the other's |
| `options` | what its threads ask extensions for, as `thread.start`'s `options` (a thread's own win): `{ worktrees: true }` gives each a git worktree. Not for threads they start ([thread-tools.md](thread-tools.md#what-a-child-gets)) |
| `model`, `thinking` | Superego's own agent's; apply where a thread hasn't chosen its own |
| `agent` | another kind of agent (an extension's `superego.agentKind`), fixed for each thread's life, or `'superego'`, Superego's own (the default). A list (`['superego', 'claude-agent']`): whichever a thread's model is of, else the machine's default model; a `model` of one of them settles on that agent, whose own key says its model (`claudeAgent: { model }`). With `extends`, its own replaces the other's; see [Claude Agent](#claude-agent), [Antigravity Agent](#antigravity-agent) |
| `extends` | `'user:<name>'`: start from your profile of that name; `'app:<name>'`: from Superego's. Its extensions, prompt, UI and panes come along, and its `without` unless this one says its own; a project's profile may extend either |

**Extensions' keys.** A bundled extension can add a key (`superego.profileKey`, [daemon.md](daemon.md));
`defineProfile`'s type lists them. It checks the value as the profile loads (a problem fails the load) and merges it
over `extends`.

**`mcpServers`** (the `mcp-servers` extension's) lists the MCP servers its threads use:

- A string names one of the machine's (Settings → Extensions & MCP → MCP servers); an unknown name is left out.
- An object defines the profile's own by name: a `command` (with `args`, `cwd`, plain `env`) or a `url` (with
  `headers`), and `auth`: `oauth`, `api-key`, or secret `env` names. Names: lower-case letters, digits and hyphens, up
  to 24. One named like a machine's replaces it here.
- A command runs in the project's root (its `cwd` default), only once the profile is allowed; changing it means
  allowing again. Secrets and OAuth: Settings → Extensions & MCP → MCP servers → From profiles, or
  `superego mcp-servers set-secret` / `sign-in`. Never in the file.
- With `extends` the lists add up, this profile's winning by name. Read each turn; a machine without the extension,
  or a profile `without` it, runs none.
- The thread's header says which it has (`3 servers`) and why any were left out; so does
  `superego mcp-servers --thread <id>`.

**`suggestions`** (the `suggestions` extension's) shapes the replies offered over the composer after each answer:

- `false`: none for its threads.
- `commands`: which of the composer's commands a suggestion may be, each allowed unless `false`: `archive`, `clear`
  (start over), `schedule`. A finished thread is offered `/archive`, else `/clear`, else nothing.
- `guidance`: a line or two (600 characters at most) on what kind of thread it is, for the model that suggests: "This
  thread leads a project: its work is ongoing; suggest the next step or question, never wrapping up."
- With `extends`, its own fields over the base's, `commands` merged by command; `false` either side is the own
  value's. Read each turn. Lead sets `commands: { archive: false, clear: false }` and guidance saying its work goes on.

**Imports.** Profile files are TypeScript (types stripped on load) or JavaScript. In a daemon module only types are
stripped, so an `enum`, a `namespace` with code or a constructor's parameter properties fail as the file loads. The
type check refuses them in every file (`erasableSyntaxOnly` in the `tsconfig.json` Superego writes; add it to one
you already have); import types as `import { type Name }`. They may import each other, Node's built-ins (`node:fs/promises`) and
`'superego'` (and `'superego/ui'`, `'react'` in UI modules). There's no `npm install`: a package or a `package.json`
`#` alias imported by name is refused, and the profile doesn't load. A file imported by path is fine wherever it is
(`node_modules` too), and counts toward what's allowed.

## Superego's own profiles

Superego ships profiles of its own, listed after yours in New thread and Settings → Agents & Profiles, marked as
Superego's. They run without being allowed, like yours, and are read-only: an app update replaces them, and a thread
running one moves onto the new version (found again by name).

To change one, make a profile of yours with its name that extends it. Yours then takes its place for new threads (no
shadowing warning) and keeps everything it has, its UI included:

```ts
// ~/.superego/profiles/lead/profile.ts
import { defineProfile } from 'superego'
export default defineProfile({ extends: 'app:lead', prompt: 'Merge with a rebase onto main.' })
```

It runs on what `lead` does, Superego's agent, Claude Agent or Antigravity, unless it says its own `agent` or `model`.
On Claude Agent or Antigravity its lanes run on the same agent, model and thinking, as the profile named for the lane or
in **Lanes run as** if that allows the agent. One named for the lane that doesn't is refused; the setting's is left out,
as the folder's default always is, and the lane runs with no profile.

### Lead

`lead` runs your work through lanes: child threads it starts (in a worktree of their own when they edit code), briefs,
follows and lands, a few at once. Its **Board** pane (`lead-board`) draws the plan as a git graph: what landed on main
above a Now line, the lanes at work branching off it and merging into what waits on them (`board_plan`'s `after`), the
plan below, with gates (your OK) and scheduled lanes. The questions it puts to you (answered with a number key there),
the lanes' own questions, stalls and failures sit on their lane, with what each lane is doing and its report until you
dismiss it. An answered question leaves the board: its
answer stays in the thread, and a lane's latest under the lane. A stalled lane's chip offers Ignore, or Remind me in 15 minutes or an hour (`i`); the lead can let one be
too (`lane_dismiss_stall`). The lead and its lanes have the thread tools, but it steers lanes through its own
(`lane_*`), and they start no threads unless briefed to. Lanes land their work the way the project's AGENTS.md says.

It's what a project's conversation runs on: the thread a project's row opens, named after the project, with the board
beside it (its pane kind's `conversation: true`). Each machine with a folder of the project has its own, kept by the core
(`Project.conversations`, a thread's id by machine): a top-level thread on the project's conversation profile (its
`conversationProfile` setting, else `lead`, else the project's default profile) becomes its machine's while that
machine names none that's live: as it starts from the window's empty conversation of the project (`thread.start`'s
`conversation`; not ⌘N, the command line or an extension), or as it runs on a profile picked for conversations (the
setting, or `lead`). Nothing touches another machine's. Without one, the window offers an empty conversation whose
first message starts it. Nothing starts one for you. Lead titles its thread after its plan (`board_plan`'s title), and counts
what waits on you in it (open questions, stalled or failed lanes) as the thread's `facts.waiting`. The window never
calls it "the lead": the project's name says who asks ("Ledger asks"). The lead threads an older daemon named (the
`leadThread` project setting, each machine's) are each machine's conversation once the daemon starts.

Each machine's are in Settings → Agents & Profiles → Lanes: **Lanes at once** (4; more queue; on Claude Agent
or Antigravity, lanes run only on Lead's machine, one at a time, taking turns with Lead) and **Lanes may run on**
(the other machines a project may start lanes on). Each project's are in its Project settings… (right-click it in the
sidebar): **Lanes run as** (one of your profiles on that machine; unpicked, the folder's default, unless that's a
Lead), **Stalled after** (15 minutes without progress before the conversation is told) and **Lanes run on**. Extended, it keeps the board and its tools; your profile adds to them (a
prompt line on how you land work, your MCP servers, your extensions), and `without: []` gives its threads the thread
tools back. It's laid out as any profile is, and a good one to read: `superego profile` lists the folder the app keeps
it in (it moves with each update), and in Superego's repository it's `profiles/lead/`.

Under an empty lead conversation, Prompt suggestions (the `suggestions` extension) offers up to three ways to start.
It asks that machine's Quick model, or a light model of its provider (none: no openers, never the default model), with
the folder named from your home (`~/dev/site`), its branch, uncommitted and unpushed work, recent commit subjects,
open tk tickets' titles, and the titles and last answers of the project's other leads on that machine. Leads on your
other machines go too only with **Include other machines in starter prompts** on (Settings → Workspace → Prompt
suggestions): what they said would reach this machine's model.

## How far a profile's UI reaches

A profile's UI is its threads': views beside them, slots and tool rows in them, panes, window actions while one of
them is shown. What's part of the app is an [installed extension](#installed-extensions)'s (or a bundled one's): a view
in the title bar; the `overlay`, `sidebar.heading`, `project.settings`, `onboarding` and `welcome` slots; narrowing the sidebar
(`sidebarFilter`); app settings; New thread fields; dividing work. A profile's UI that tries one is told so in the
window's console, and the rest of it loads. The sidebar is
the core's ([window](window.md#the-sidebar)); there are no spaces (API ^5.73): what filled the main area is a pane in a
thread.

**A project's mention sources.** A project's profile (`.superego/profiles/<name>` in the repo) adds what `@` offers to
that project's threads, whatever profile they run. Its other UI stays its own threads', and nothing of it runs until
it's allowed ([Allowing](#allowing)).

A profile of yours can still add a view beside every thread from its daemon half: a data view (`superego.view`,
`context: 'window'`) that fits `beside`, shown while the profile is loaded. A project's can't.

## Types

`profile new` and `extension new` give a profile what an editor needs; `superego profile types [name]` gives it to
existing ones (all of this project's, the one named, or yours with `--user`), and again after a fresh clone:

| File | |
|---|---|
| `tsconfig.json` | strict, JSX for React, Node's and the DOM's types. Nothing machine-specific: commit it. One you changed is left alone |
| `node_modules` | a link to `~/.superego/types/node_modules`: declarations for `superego`, `superego/ui`, `superego/unstable`, `superego/testing`, React, Node and vitest, refreshed as the app starts |
| `.gitignore` | `node_modules` |

The daemon doesn't load packages from `node_modules`. The `tsconfig.json` counts toward a project profile's allowance
(so `profile types` allows again one that was allowed); `node_modules` and `.gitignore` don't. `superego extension
test` type-checks with the same tsconfig, or, in a profile with none, with the same options for that run (nothing
written in it).

### From npm

Where there's no Superego (CI, a repo's own checks, a machine without the app), the same declarations and a runtime
for them are on npm as `@superegotools/sdk`, one version per Superego release. Install it as `superego` (npm's alias,
so `import … from 'superego'` finds it), at the version of the Superego that runs the profile (Settings → App & CLI →
About; `superego machines` lists each machine's), in the profile's folder or any folder above it:

```sh
npm install --save-dev superego@npm:@superegotools/sdk@0.17.0 react @types/react typescript vitest
npx tsc -p <profile>/tsconfig.json    # type-check, with the tsconfig `profile types` writes
npx vitest run <profile>              # the tests, on superego/testing's real daemon and test window
```

A `node_modules` folder of its own is left alone by `profile types` (it links one only where there's none). The
daemon still gives the profile its own `'superego'`, whatever is installed, and `superego extension test` its own
too: npm's is for checking and testing outside the app. A thread from a test there names no profile unless given
one: `testThread({ profile })`, with the same `ref` in `mountUi({ profile: { ref, extensions } })`.

## What 'superego' exports

```ts
import {
  defineProfile,                                     // profile.ts
  defineExtension, defineTool, section,              // agent parts
  defineSignal, canPark,                             // a tool that waits, over restarts (daemon.md#common-patterns)
  wrapTool, wrapSection, hook, GenerationTask,       // decorating other extensions' tools and sections, a model request
  defineDaemonExtension, defineAction, RpcError, spawnGroup,   // daemon halves (`runs: 'machine'` is implied)
  adoptGroup, processTable,                          // a process group that outlives the daemon, taken back
  loginShell,                                        // a command line in the user's shell, for spawnGroup (daemon.md#running-commands)
  describeReport, reportExcerpt,                     // a thread's report in thread-reports' words (machines.md)
  blockErrors, mentionHref, mentionRef,              // checking blocks; writing and linking `@<kind>:<id>` mentions
  WAKES_PER_HOUR,                                    // a thread's wake budget (daemon.md)
  decisionName, questionLine, currentDecision,       // what the user calls a `Decision`: `D9`; what a question asks, in a line; what stands where one was
  decisionWords, standingFor,                        // one in a line, for the user; what stands now for one named by its id or number
  obj, str, num, int, bool, arr, opt, lit, union, nullable, unknown,   // JSON Schema for parameters
} from 'superego'
```

## Profile sources

Keep your profiles in a repo or folder of their own and install it as a source. Its profiles are its
`profiles/<name>/profile.ts`.

```sh
superego profile install git:github.com/mikker/superego-profiles   # clone it (an https:// URL works too); again: no change
superego profile install ~/dev/superego-profiles                    # a folder, read in place
superego profile install git:github.com/acme/profiles@v1.2          # pinned: a tag, branch or commit
superego profile sources                                            # each source, its state and its profiles
superego profile update [source]                                    # git pull --ff-only (pinned ones stay)
superego profile remove <source>                                    # drop it; a git one's clone is deleted
```

- Git sources are cloned to `~/.superego/sources/<host>/<owner>/<repo>`.
- Their profiles are yours: they run without being allowed. **Installing a source is trusting its code**, so an agent
  can't install one for the user.
- `extends: 'user:<name>'`, `-P <name> --user` and `profile types --user` find them like any of yours.
- Lookup order: `~/.superego/profiles`, then each source in install order, then Superego's own. The first of a name
  wins; the other is reported as shadowed (`superego profile`, `profile sources`, Settings → Agents & Profiles),
  except one of Superego's: yours hiding it is how you make it yours.
- The list is `~/.superego/profile-sources.json` (`{ "sources": [...] }`); edits are read again, and `profile update`
  clones a listed git source that isn't cloned yet.
- Edits (or a pull) apply from each thread's next turn.

## Installed extensions

An extension you want in every thread, whatever its profile, is installed rather than listed by a profile: a folder
`extensions/<name>/` of a profile source, or `~/.superego/user-extensions/<name>/`.

```text
~/dev/superego-profiles/
  profiles/default/profile.ts
  extensions/tickets/
    daemon.ts     export default defineDaemonExtension({ name: 'tickets', … })   (or defineExtension: an agent part)
    ui.tsx        export default defineUiExtension({ name: 'tickets', … })
```

- Its name is its folder's; both halves are named so. Either half may be left out.
- It's set up as a bundled one is, for the daemon's life: Settings → Extensions & MCP lists it with a switch, a
  profile's `without` leaves it out, and its agent parts reach a thread on request (`about.load`,
  [bundled.md](bundled.md)). Its UI is the app's, drawn for every thread that has it; another machine's asks to be
  allowed here first, as a profile's.
- Like a bundled one it may register profile keys and views in any place.
- Of two of one name, `~/.superego/user-extensions`' is used, then each source's in install order.
- `superego extension test` in its folder runs its `*.test.ts` (typed by a `tsconfig.json` beside the folders, or
  the profile's options when there's none): `testDaemon({ extensions: [half] })` sets its daemon half up as installed ones are.
- A new one is set up as a thread's next turn starts. An edited or removed one is loaded again then once no thread is
  mid-run (one may be using it), or at once with `superego extension reload`. What went wrong shows in
  `superego extensions`.

## Allowing

A project's profile runs that repository's code, so the daemon refuses it until it's allowed, and again whenever any
file it runs changes: any file in its folder (`node_modules` and dotfiles aside), and every file its code imports,
wherever it is.

```sh
superego profile allow support     # in the project
```

`profile new` allows what it scaffolds; allow again after editing. Your own profiles are never asked about.

For one already approved local project profile, choose **Develop for 1 hour…** in Settings → Agents & Profiles
and confirm on this computer. Verified Superego editor and agent edits to that profile can run without another
prompt. Outside edits can end the session. Stop development in the sidebar or Settings and confirm to revoke it.
Stopping, expiry or a daemon restart leaves only the original approval, not approval for the edits. It doesn't
undo edits or code already run. Remote profiles and remote UI consent are separate.

Allowing is the user's consent, never an agent's: `profile new` and `extension new` from a thread's shell leave a
project's profile waiting. `superego profile allow [name]` there asks the user: a card in the thread names the folder
and its files, and the command waits for Allow or Don't allow. The card is there only while the command runs, ten minutes
at most: give the command a timeout that long, or run it in the background where your tool stops commands sooner. Finish
editing first: a file changed after asking means asking again. It asks only for a profile on the thread's own machine (no `-m`), and `allow-ui` is
refused. The user can also allow it in Settings → Agents & Profiles or in their own terminal.

Another machine's profile UI is asked about on this computer too, since it runs in the window with reach to every
machine: once for exactly the sources received, again after any change. Allow it from the notice in one of its
threads, or:

```sh
superego profile allow-ui default -m box     # as it is now; a name, or the profile's folder there
superego profile revoke-ui default -m box    # Settings → Manage machines… lists them too, with Revoke
```

## When changes apply

- **A thread keeps the profile it started with.** A profile made after a thread started (your first `default`, a
  project's new one) never reaches it, the thread that wrote it included: say so. Start a new thread, or move an idle
  one onto it: `superego do thread.setProfile --thread <thread> --profile <name>` (refused while it's working).
- The daemon loads a profile when a thread with it takes a turn, and again after its files change: edit, then send the
  thread a message (a run in progress keeps what it started with). `superego extension reload` loads it now and says
  why if it can't. Daemon halves are torn down (their cleanup runs) and set up again.
- The window loads a profile's UI as soon as it lists one of its threads, and again when a shown thread of it moves on
  after a change or the daemon signals a reload, even a refusal ([ui.md](ui.md#when-the-ui-loads)).

## Claude Agent

`agent: 'claude-agent'` (experimental) runs the user's own Claude Code, signed in with its own `/login`.

- Picking a Claude Agent model (`claude-agent/opus`, `sonnet`, `haiku`, where `claude` is installed) starts a thread
  on the user's `claude` profile, `{ agent: 'claude-agent' }`, made then if missing.
- Superego's model doesn't apply. Its thread, pane, question, UI, image and task tools reach Claude Code over MCP, and
  the profile's `prompt` is appended to Claude Code's.
- It loads the user's Claude Code settings. A folder's (`.claude/`, `.mcp.json`, `CLAUDE.md`, `CLAUDE.local.md` and
  what they import, plus skills in `.claude/skills` below it) load only once the user allowed them as they are, since
  they run commands: the thread asks (Allow, over its message box), and again after they change. From a terminal:
  `superego do claude-agent.allow --cwd "$PWD"`. Where another user could write a folder above (a shared `/tmp`), they
  can't be allowed.

`claudeAgent: { permissionMode, settingSources, allowedTools, disallowedTools, model, effort }`:

| Key | |
|---|---|
| `permissionMode` | `default`, `acceptEdits`, `plan`, `auto` or `bypassPermissions`; unset: the machine's (Settings → Agents & Profiles → Claude Agent; `auto` by default) |
| `settingSources` | Claude Code's `user`, `project`, `local`: narrows what it loads, never adding a folder's not allowed |
| `allowedTools`, `disallowedTools` | Claude Code's tool lists |
| `model`, `effort` | an alias or id; `low` … `max`. Apply where a thread didn't pick its own |

## Antigravity Agent

`agent: 'antigravity-agent'` (experimental) runs the user's own Antigravity CLI (`agy acp`), signed in with its own
`agy acp --login`.

- Picking an Antigravity model (`antigravity-agent/gemini-4-hydrogen`, as `agy models` lists the plan's, where `agy` is
  installed) starts a thread on the user's `antigravity` profile, `{ agent: 'antigravity-agent' }`, made then if missing.
- Superego's model and coding tools don't apply: Antigravity runs its own, asking before those its mode says to (Allow,
  Deny, or Always allow when it offers it). The profile's `prompt` is appended to Antigravity's.
- It gets the MCP servers the profile's `mcpServers` names, each as `superego-<name>`; none without the key.

`antigravityAgent: { mode, sandbox, model, effort }`:

| Key | |
|---|---|
| `mode` | `default`, `accept-edits`, `auto`, `plan` or `bypass-permissions` (Allow all: nothing is asked); unset: the machine's (Settings → Agents & Profiles → Antigravity; `auto` by default) |
| `sandbox` | `true`: `agy acp --sandbox`, its terminal restricted |
| `model`, `effort` | a base id (`gemini-4-hydrogen`); `low` … `max`. Apply where a thread didn't pick its own |

## An example

[`examples/build-queue-ui`](examples/build-queue-ui) is complete: a tool, a scoped value per thread, a Cancel action, a
view beside the thread, and tests.

A minimal one with a tool:

```ts
// .superego/profiles/support/profile.ts
import { defineProfile } from 'superego'
export default defineProfile({ prompt: 'Answer customers. Look orders up before answering.', extensions: ['./orders.ts'] })
```

```ts
// .superego/profiles/support/orders.ts
import { defineExtension, defineTool, obj, str } from 'superego'

export default defineExtension({
  name: 'orders',
  tools: [defineTool({
    name: 'find_order',
    description: 'Find an order by its number.',
    parameters: obj({ number: str() }),
    async execute({ number }) {
      const order = await fetch(`https://acme.example/orders/${number}`).then((r) => r.json())
      return { output: [{ type: 'text', text: JSON.stringify(order) }] }
    },
  })],
})
```
