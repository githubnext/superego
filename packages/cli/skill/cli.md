# The superego command

Every command talks to a machine's daemon, starting this computer's if it isn't running.

| Option | |
|---|---|
| `-m <machine>` | work on another machine (name or id from `superego machines`); default: this computer |
| `--json` | JSON instead of a table: use it whenever a program (or you) reads the output |
| `--help` | one command's usage, options and examples (`superego extension test --help`); `superego help` lists every command |

Settings → App & CLI → Command line installs `superego` in `~/.local/bin`. `superego --skill` prints this skill
(`superego --skill > ~/.agents/skills/superego/SKILL.md` installs it); `superego --skill <topic>` prints one topic.

## Threads

```sh
superego [dir] [-p prompt] [-P profile] [-w]         # start a thread in dir (default: here) and open it in the app
superego start [dir] [-p prompt] [-P profile] [-w]   # the same without the app; prints the id (also: new)
superego open <thread>                               # show a thread in the app
superego send <thread> <text...>                     # send a message
superego threads [--archived|--snoozed]              # list them (also: ls)
superego snooze <thread> [--until <when>]            # out of the list while it runs on; back at <when> or once it needs you
superego unsnooze <thread>                           # back in the list now
superego read <thread> [--wait]                      # its state and last answer; --wait: once it stops working
superego unread [--count]                            # what's done, failed or needs you, unseen: the app icon's count
```

- `-P <profile>`: without it, the folder's `default` profile, the project's before yours, or none.
- `-w`: a git worktree of its own, `~/.superego/worktrees/<project id>/<slug>` (outside a project, `<repo>`) on branch `superego/<slug>`.
- With `-m`, `dir` is a path on that machine.
- `superego do thread.start --parent <thread> …` starts a child, nested under that thread. Inside a thread, agents
  have the [thread tools](thread-tools.md).

A thread's status is `idle`, `working`, `done`, `blocked` (waiting on the user) or `error`. Blocked with kind `auth`
waits for sign-in: its provider rejected the machine's credentials, and it goes on once they change (`superego threads`
says which provider).

```sh
id=$(superego start . -p "Summarise the open TODOs")
superego read "$id" --wait                          # also waits for the answer to a message just sent
superego send "$id" "Now the tests" && superego read "$id" --wait   # --json: { thread, answer }
```

`read` prints the last answer, not the transcript; `superego open <id>` shows that.

`superego unread` counts as the app icon does, across every connected machine. It never starts the daemon (none
running: 0), so a status bar can poll `superego unread --count`, or `--json` for
`{ count, threads: [{ machine, id, title, state }] }`.

## Actions

`superego actions` lists the actions a machine takes from the command line, with parameters (`?` optional, `a|b`
choices); `--all` adds the window's.

```sh
superego do <action> --<param> <value> ...      # values coerced to the action's schema
superego do <action> --params '<json object>'   # all at once, for nested values
superego actions log                            # the latest runs, from anywhere, with errors
```

| Action | Does |
|---|---|
| `thread.start` `cwd? title? prompt? profile? noProfile? model? thinking? attachments? parent? options?` | start a thread; without `profile`, the folder's default (`noProfile`: none); `options: { worktrees: true }` gives it a worktree; also `without` (optional extensions it goes without for life), `parentAt` ([machines](machines.md#a-thread-there-for-one-here)), `requestId` (asked again with the same one, as after a lost connection: the thread made the first time; `thread.replace` and `thread.handoff` take it too; one made whose first message was refused answers `{ thread, refused }`) |
| `thread.send` `thread text whenBusy?=steer\|followUp` | send a message |
| `thread.stop` `thread` | stop the agent and its queued messages. Answers `{ returned }`: the user's own (each its `content` and `attachments`), to write again; others' are withdrawn, and the transcript says so |
| `thread.compact` `thread instructions?` | summarize the conversation so far to free its context, `instructions` saying what to keep. Waits until it's done; refused while it's too short to compact |
| `thread.rename` `thread title`, `thread.archive` `thread`, `thread.unarchive` `thread` | `thread.archive` answers `{ notes }`, what extensions did (removed its worktree, say). The Superego agent is never archived |
| `thread.snooze` `thread until?`, `thread.unsnooze` `thread` | snooze: out of `thread.list` (listed with `snoozed: true`) while it runs on, schedules and processes too; back by itself at `until` (ms since the epoch), or as soon as it needs the user (a question, a failure, something new to read: not a routine wake that ends silently), they write to it or look at it. Answers `{ at, until? }`; `thread.unsnooze` answers `{ unsnoozed }`. `ThreadInfo.unsnoozed.woke` says why one came back (`needed`, `time`, `user`) |
| `thread.setProfile` `thread profile? noProfile?` | move an idle thread onto another profile (refused while it works) |
| `thread.retry` `thread lean? compact?`, `thread.handoff` `thread`, `thread.fork` `thread before? at?` | run a failed turn again (`lean`: without old images and long output; `compact` first); go on in a fresh thread from a handoff its model writes; branch a thread at a transcript entry. Each of the last two answers the new `thread` |
| `pane.open` `thread kind title? params?` | open a pane: `editor`, `thread`; `diff` (git); `browser` (`{ url }` or `{ path }`); a profile's own |
| `pane.close` `thread pane`, `pane.focus` `thread pane?` | |
| `pane.move` `thread pane to` | move a pane (`to`: 0 is first) |
| `pane.resize` `thread pane? width? last?` | the thread's column (no `pane`) or a pane's width, a share of the window (no `width`: the default; `last`: the thread's alone) |
| `profile.list` `cwd? user?`, `profile.allow` `cwd? name?` | `user`: yours only |
| `profile.default` `cwd?`, `profile.setDefault` `id profile? noProfile?` | the profile new threads in a folder start with, and whose choice it is; pick a project's (by its id), its `profile` setting (neither: unpick). Yours is the `profile.default` setting |
| `profile.sources`, `profile.install` `source`, `profile.remove` `source`, `profile.update` `source?` | profile sources (`install` is the user's consent) |
| `project.list`, `project.get` `id? path?` | this machine's projects; one by id, or the one a folder belongs to (null: none) |
| `project.create` `path name? icon? apart? create?`, `project.update` `id name? icon? settings? here?` | make a project of a folder (`apart`: projects of the same remote it stays separate from; `create`: make the folder first); rename it, give it an icon (null: none), set its settings (a key null: unset), or this machine's own (`here`) |
| `project.folder` `path` | what a folder would be as a project: its root, its remote, and the project it's in already (none there: `not_found` if `create` would make it) |
| `project.addPath` `id path`, `project.removePath` `id path`, `project.remove` `id` | its paths on this machine; remove it (its threads stay, outside any project) |
| `project.records`, `project.join` `project path?`, `project.unjoin` `id` | projects as machines share them; take one in (with `path`: at that folder; else by its remote); undo a join by remote |
| `project.cloneTarget` `name url? remote? id? path?`, `project.clone` `project url path?` | where a clone of another machine's project would go here (`path`; in `dir`, the `machine.projectsDir` setting when `configured`, else where most projects are, else home; `existing`: `same-repo` or `conflict`); clone it there (`url`: its `originUrl`) and join it, or take a checkout there as it is (`attached`) |
| `superego-agent.ask` `prompt?` | ask Superego's own agent (one hidden thread per machine) |
| `superego-agent.clear` | empty the Superego agent's thread |

```sh
superego do pane.open --params '{"thread":"<thread>","kind":"editor","params":{"path":"README.md"}}'
```

Extensions' actions (`agent-ui.answer`, `vault.graph`) are listed too.

## Reading from extensions

`get` prints a live value of an extension's as it is now; `call` runs one of its methods (reads) and prints the answer.
Each only what its extension offers the command line; `superego extensions` lists that under each.

```sh
superego get processes.list --thread <thread>       # one thread's part of a value kept by thread
superego get builds.config --folder .               # a folder's (`--scope <scope>`: any other, a project's id say)
superego get github.status                          # one value for the whole machine
superego call worktrees.status --thread <thread>    # params as `do` takes them, `--params '<json object>'` too
```

- Superego's own: the values `processes.list` and `github.status`; the methods `git.bases`, `git.diff`,
  `processes.list`, `skills.list` and `worktrees.status`. None changes anything or calls a model.
- Yours: `expose: ['cli']` where you register it ([daemon](daemon.md#actions-methods-and-values)). It's there once the
  profile has loaded (a thread on it took a turn).
- Refused: what an extension doesn't offer, the core's own methods and values, and actions, which `do` runs by what
  they allow the command line.
- Text prints as it is, anything else as JSON; `--json` always prints JSON.
- A value kept by scope, asked without one, prints every scope's by its name. One kept in a thread's state needs
  `--thread`.

## Asking home

On a machine an extension made (a cloud VM), `superego ask-home <question> ['<json>'|-]` asks the computer it belongs to
something its extension there answers ([what a machine asks](machines.md#what-a-machine-asks)), and prints the answer as
JSON. That computer asleep or offline, or refusing: exit 1, saying why.

## Outside agents

`superego mcp` serves a machine's actions to agents outside Superego, as an MCP server on stdio:

```sh
claude mcp add superego -- superego mcp         # or {"command": "superego", "args": ["mcp"]} in a client's config
superego mcp -m <machine>                       # one server per machine
```

- Each action exposed to `outside` is a tool named for its id with `_` for `.` (`thread_start`), its schema the
  action's. It runs with `exposure: 'outside'` (`superego actions log` shows it so).
- Exposed: `thread.send`, `thread.stop`, `thread.retry`, `thread.handoff`, `thread.rename`, `thread.archive`,
  `thread.unarchive`, `pane.open`, `profile.list`, `profile.default`, `project.list`, `project.get`,
  `superego-agent.ask`, and `thread.start` once the machine allows it:
  `superego settings set outside.startThreads true` (Settings → Agents & Profiles → Outside agents → Can start threads; off by default).
- Its own tools: `thread_list` (`archived?`) and `thread_read` (`thread wait?`; the Superego agent's thread too).
- The Superego agent runs no command for an outside agent (nor for another thread or an extension), whatever that setting says.
- Nothing that changes settings, signs in, allows a profile, writes files or restarts the daemon. An extension's action
  becomes a tool by adding `'outside'` to its `expose`.
- The tool list follows the machine's extensions and settings (`tools/list_changed`).

## Profiles

```sh
superego profile                    # the profiles a thread here could start with
superego profile new [name]         # .superego/profiles/<name>/profile.ts here, allowed (an agent's waits for the user)
superego profile new [name] --user  # ~/.superego/profiles/<name>: yours, everywhere
superego profile types [name]       # types for an editor: tsconfig.json, node_modules → ~/.superego/types (--user: yours)
superego profile default [name]     # which profile new threads here start with; name one for this project
                                    #   (--user: yours; --none: none for it; --reset: unpick)
superego profile allow [name]       # let this project's profile run (again, after it changed)
superego profile allow-ui <name> -m <machine>   # let that machine's profile UI run in this window, as it is now
superego profile revoke-ui <name> -m <machine>
superego profile install <source>   # yours from git (git:<host>/<owner>/<repo>[@ref]) or a folder: trusted code
superego profile remove <source>    # drop it (a git one's clone too)
superego profile update [source]    # git pull --ff-only the git sources
superego profile sources            # each source, its state and profiles
```

`new`'s `name` defaults to `default`; `allow`'s, to the folder's default profile. See [profiles](profiles.md).

Allowing is the user's consent. From an agent's shell (marked by `SUPEREGO_THREAD`), `profile allow` asks them in the
thread and waits for their answer ([allowing](profiles.md#allowing)). `profile allow-ui`, `machines trust`, `web pair`
and every `consent` action are refused: tell the user what to allow and where.

## Projects

```sh
superego project                          # this machine's projects: icon, name, id, paths, remote
superego project add [dir] [--name N] [--icon I]   # make one of a folder (in a repository: its main checkout)
superego project rename [project] <name>  # a project by id, name or a folder in it; default: the one you're in
superego project icon [project] <icon>    # an emoji, an icon's name (rocket-launch) or an image file; --reset: none
superego project path [add|rm] [project] <dir>     # its paths on this machine
superego project path add [project] <dir> -m box   # on another machine: this computer's project joins it there
superego project unjoin [project]         # undo its joining another machine's by remote, here
superego project rm [project]             # remove it here; its threads stay, outside any project
```

A project is a name, an icon and settings over one or more folders (paths). A thread belongs to the project whose path
is its root: its repository's main checkout (worktrees included), else its folder; `ThreadInfo.project` then has the
project's `id`, `name` and `icon`. Threads anywhere else work as ever, by folder. Projects are only ever made on
purpose, except a repository whose root has a committed `.superego/project.json`, which is one wherever it's checked
out, by its id:

```json
{ "id": "acme-web", "name": "Acme", "icon": "icon.svg", "settings": { "profile": "lead" } }
```

Its icon image is a path from `.superego/`. What the user sets (rename, icon, settings) wins over the file, which stays
as it is. Each machine keeps its own in `~/.superego/projects.json`, an icon image of the user's in
`~/.superego/projects/<id>/`. The same id on several machines is one project, kept in step (the newer change wins);
a checkout elsewhere with exactly its remote joins it (`Project.joined: 'remote'`), a fork's never. A daemon keeps
its projects in step with every machine it reaches; one that was off catches up when it's reached again.

Settings: `profile`, the profile its new threads start with (a name, or `false` for none; `superego profile default`),
and those extensions declare (`superego.projectSetting`), edited in the window from its row's right-click in the
sidebar (Project settings…).

In the window, New project (⌘K, or Make it a project on a folder row of the sidebar's Folders you've used) makes one
of a folder, with a name and an icon. A window draws an image icon by asking its machine (`project.icon`: `{ type, data }`, up to 1 MB; a
repository's image only from its `.superego/`); `project.create` and `project.update` also take an image sent whole
(`image: { name, data }`, base64), for a window on another machine.

## Extensions

```sh
superego extension new <name>              # an agent tool, in a daemon half, in this project's default profile
superego extension new <name> --ui         # a pane, UI half only
superego extension new <name> --badge      # a sidebar mark: a daemon half sets a thread's fact, a UI half draws it
superego extension new <name> --tool --ui  # an agent tool, and a pane of what it did
superego extension test [name] [--timeout s]   # check the profile's types and run its tests (or one extension's); a file over 60s stops
superego extension reload                  # load the profile's changes now
superego extensions [--thread <thread>]    # every extension here, and what it registered
```

Each acts on the profile `-P` names, else the one whose folder you're in, else the folder's default profile (`new`
makes this project's `default` when there's none); `--user`, yours. What `new` makes passes `extension test`. See
[the guide](guide.md).

## Machines

```sh
superego machines [--timeout s]                # each, whether it answers (in 15s), and whether it runs another version
superego machines add <ssh-target> [--name N] [--command C]
superego machines add --via '<command>' [--name N]   # any command piping stdio to the far side
superego machines login <machine>              # ssh in this terminal (password, code); links then use that connection
superego machines rm|enable|disable|trust <machine>
superego machines wake <machine>               # one an extension made, asleep: writing to a thread there wakes it too
superego machines update <machine> [--now]     # run install-machine.sh there; --now even while agents work
```

A remote machine needs `superego` installed (`scripts/install-machine.sh` in the Superego repo); the app runs
`ssh <target> superego connect --start`. `superego daemon install` there runs its daemon as a service (systemd user
unit, launchd agent) that outlives logouts and reboots.

## Settings and sign-in

```sh
superego settings                     # every setting and its value
superego settings set <key> <value>   # JSON or plain text; --all: every enabled machine
superego settings reset <key>
superego secrets                      # extensions' secrets: set or not (never values); and unclaimed ones still set
superego secrets set <key>            # prompted without echo, or from stdin; refused from a thread's shell
superego secrets clear <key>
superego layout                       # the window's layout.json: the views, the places each fits, where they are
superego providers                    # every provider and how it's signed in, signed-in first
superego providers key <provider>     # sign in with an API key (prompted, or from stdin)
superego providers sign-out <provider>
superego providers retry [provider]   # retry the threads waiting for sign-in now
superego providers add --name Ollama --base-url http://localhost:11434/v1 [--key -] [--model <id>...]
superego providers remove <provider>  # one you added
superego models                       # the signed-in providers' models, favourites (★) first
superego models favourite <provider/model>   # or unfavourite
```

- Each machine has its own settings: models, providers, favourites, which extensions are on.
- OAuth sign-in (ChatGPT, GitHub Copilot, OpenRouter) is in the app's Settings.
- Added providers are OpenAI-compatible endpoints, in `~/.superego/models.json` in pi's format
  (`providers.<id>.{ name, baseUrl, api, models: [{ id }] }`); keys in `auth.json`.
- Credentials in the environment count too (`GROQ_API_KEY`, `AWS_PROFILE`, …).

## MCP servers

The servers a machine's agents use (Settings → Extensions & MCP → MCP servers; the bundled `mcp-servers` extension):

```sh
superego mcp-servers                         # each, and how it stands
superego mcp-servers --thread <thread>       # the servers its last turn had, those left out, and why
superego mcp-servers logs <name> [--lines N] # its log (secrets hidden)
superego mcp-servers restart <name>
superego mcp-servers set-secret <name> [VAR] # its API key or a secret env var (prompted, or from stdin)
superego mcp-servers sign-in <name>          # OAuth: open the page it prints, or paste where the browser ends up
superego mcp-servers sign-out <name>
```

## Web access

```sh
superego settings set web.access local       # off | local (this computer) | tailscale (https://<machine>.<tailnet>.ts.net)
superego web pair                            # a link, its QR code, and a code: one device, once, within 5 minutes
superego web devices                         # paired devices, and yours on the tailnet (approved or waiting)
superego web approve <device>                # let in a waiting device of yours on the tailnet
superego web revoke <device>                 # its connections close at once
superego web rename <device> <name>
```

A paired browser holds an HttpOnly cookie; addresses carry no secret. With `tailscale`, the daemon runs
`tailscale serve` (Tailscale 1.94 or later) to a socket only you and tailscaled can open. A device logged in to
Tailscale as you may skip pairing, once approved. Devices unused for 90 days are forgotten.

## The daemon

```sh
superego daemon status            # running? on the installed build? another install's, or failing? (--json)
superego daemon restart [--now]   # onto the installed code; --now interrupts working agents (they resume)
superego daemon stop
superego daemon install           # as a service; --replace another install's (--now even while agents work in it)
superego daemon uninstall         # remove the service, stopping its daemon
superego daemon                   # run it in the foreground
superego connect [--start]        # bridge stdio to this computer's daemon (what ssh runs from another machine)
superego app profile [--seconds 10] [--window <id>] [--no-trace]   # profile the running app's windows; prints the hot spots
```

Data in `~/.superego` (`SUPEREGO_HOME`), log in `~/.superego/daemon.log`. One daemon per data folder: a second one
started there leaves at once, naming the one already running.

One install (the app, a checkout) owns a computer's daemon, its service and `~/.local/bin/superego`. `daemon status`
says when another has any of them, and what switches it over.

## Environment

| Variable | |
|---|---|
| `SUPEREGO_HOME` | data folder (default `~/.superego`) |
| `SUPEREGO_MODEL` | default model; `faux` echoes, for trying things without a provider |
| `SUPEREGO_CWD` | default folder for new threads |
| `SUPEREGO_AGENTS` | where skills and `AGENTS.md` live (default `~/.agents`) |
| `SUPEREGO_CLAUDE` | the `claude` Claude Agent threads run (default: the one on the login shell's `PATH`) |
| `SUPEREGO_SECRETS` | `file`: keep extensions' secrets encrypted in the data folder, not in the keychain |

The daemon reads your login shell's environment as it starts (`$SHELL -ilc`, 5s at most) and gives it to everything it starts (agents' commands, processes, MCP servers), under its own: what the daemon was started with wins, its PATH is the shell's and then the daemon's. While it reads, `SUPEREGO_RESOLVING_ENVIRONMENT=1` is set, so a `~/.zshrc` can skip slow or interactive parts: `[[ -n $SUPEREGO_RESOLVING_ENVIRONMENT ]] && return`. Change your shell's startup files, then `superego daemon restart` to take them in.
