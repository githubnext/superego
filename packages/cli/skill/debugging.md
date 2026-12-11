# When something doesn't work

## Where errors go

| What failed | Where it says so |
|---|---|
| a profile or its daemon halves didn't load | the command or message that started a turn: `superego start -P <name>`, `superego send <thread> …`, the app's composer; the profile's row in Settings → Agents & Profiles; `superego extensions`. Also `~/.superego/daemon.log` |
| an extension's setup, or something after it (`superego.problem`) | its row in Settings → Extensions & MCP (a profile's, the profile's row in Settings → Agents & Profiles) and `superego extensions` |
| a tool threw | the transcript, as the tool call's error result (the model sees it too) |
| an action threw | its caller: `superego do …` prints it; `superego actions log` keeps the latest, with errors |
| a profile's UI didn't load or set up | the profile's row in Settings → Agents & Profiles; fetching its files (a module missing, a path outside the profile) only in the window's console |
| a component threw | in its place ("<name> failed to draw", with Retry); the error in the window's console (View → Toggle Developer Tools, ⌥⌘I) |
| the daemon itself | `~/.superego/daemon.log` |

To load a profile without a model, `superego start . -P <name>`: it prints the error if it can't load (else it starts
an empty thread; archive it). `SUPEREGO_MODEL=faux` in the daemon's environment makes turns echo.

## What loaded

```sh
superego extensions                   # every extension here: its version and the API it needs, where it's from, how it stands
superego extensions --thread 12       # and what thread 12 goes without, and why
superego extension reload             # load the profile's changes now, and say why if it doesn't load
```

`superego extensions` shows, for each extension:

- where it's from: the core, bundled, installed, a profile and its file, or a window (no daemon half);
- its state: `set up`, `off`, or `failed`, `refused` or `timed out` with the error, and its problems since;
- what it registered (methods, actions and keys, values, views and their sources, hooks) and who watches its values;
- each profile's load (a project's not allowed says so);
- with `--thread`, why the thread goes without each it lacks: switched off, its profile's `without`, another
  extension's `agentFor`, or another profile's.

`--json` gives it as data (`extension.inspect`).

## Common causes

- **"allow it first"**: a project's profile changed since it was allowed. The user allows it in the window (where the
  thread asks, or Settings → Agents & Profiles) or with `superego profile allow <name>` in their own terminal. An
  agent can't: tell them.
- **"No profile …"**: profiles are looked for from the thread's folder up to its repository's top (the folder alone
  outside one), then yours ([profiles](profiles.md)); never in a folder another user can write. Check with
  `superego profile` in that folder.
- **"must export default …"**: `profile.ts` exports `defineProfile({ … })`; each `extensions` module exports an
  extension with a `name`; each `ui` module exports `defineUiExtension({ name, setup })`.
- **"must name things \"orders.<name>\""**: a daemon half's actions and values start with its own name.
- **"Action … is already defined"**: two extensions (or two profiles) define the same id; ids are per machine.
- **A module "imports X"**: a profile imports only `'superego'`, Node's built-ins and its own files; its UI only what
  [ui.md](ui.md#what-a-module-can-import) lists.
- **A change doesn't show**: send the thread a message ([When changes apply](profiles.md#when-changes-apply)).
  Superego's own code needs `superego daemon restart`.
- **A pane kind isn't found**: the profile's UI registers it, only for that profile's threads. Check `ui` in
  `profile.ts`, and Settings → Agents & Profiles.
- **The agent never opens the pane**: describe it under `panes` in `profile.ts`, with its params, and say in `prompt`
  when to open it.

## Looking around

```sh
superego daemon status         # running, on the installed build, and this install's?
superego threads --json        # each thread's status, profile and folder
superego read <thread> --wait  # a thread's state and last answer, once it stops working
superego actions --all         # every action registered, extensions' included
superego actions log           # recent actions, from anywhere, with errors
superego settings              # this machine's settings, incl. which extensions are on
tail -f ~/.superego/daemon.log
```
