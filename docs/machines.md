# Machines

Each machine runs its own daemon, with its own agents, providers, settings and MCP servers. The app reaches other
machines over ssh (or any command that pipes stdio); a project there works like a local one. Any daemon can also serve
the window to a browser or a phone.

## Add a machine

Settings → Manage machines… → Add, or:

```sh
superego machines add <ssh-target> [--name N] [--command C]
superego machines add --via '<command>' [--name N]   # any command piping stdio to the far side
```

The app runs `ssh <target> superego connect --start`, so the machine needs `superego` on its `PATH`. If a
non-interactive ssh shell lacks `~/.local/bin` on its `PATH`, give the full path:
`--command '~/.local/bin/superego connect --start'`.

### Install Superego there

One install owns a machine: its daemon, the service that keeps it running, and `~/.local/bin/superego`.

| On | Install |
|---|---|
| macOS | The app, from [the releases](https://github.com/githubnext/superego/releases/latest), in Applications; then its Settings → App & CLI → Command line → Install. |
| Linux | From a checkout of Superego here: `ssh <host> 'bash -s -- --release' < scripts/install-machine.sh`. It clones `~/dev/superego` there when missing (with `gh` or git, signed in to GitHub there) and checks out the newest release (needs Node 22.18 or later). |

From a checkout here, the same command sets up a Mac too: it downloads the app with `gh` (signed in there) and installs
the app's command line, taking the machine over from a checkout. The app goes where it is (of a copy in each
Applications folder, the one in use; it refuses to guess), else in `~/Applications`; it refuses while the app is open,
which updates itself. `--release <version>` installs another version.

A checkout on a Mac only by request: `scripts/install-machine.sh` there refuses a Mac with the app, or a
`~/.local/bin/superego` of another install, and fails when another install's service or daemon keeps running this
computer's daemon, unless given `--checkout`; then it takes over the daemon (through this install's service), the
service and the command line, says so, and keeps doing so on updates.

`superego daemon status` on the machine says when another install has any of them, and what switches it.

### Update it

A machine on another version gets a dot beside its name in the sidebar and in Settings → Manage machines…. Update there,
`⌘K` Update Superego on a machine, or `superego machines update <host>`. The daemon restarts, so it asks first if
agents are working; they resume after. A Mac running the app downloads it with `gh` there; without `gh` (set up from
the website), update it in the app there, which updates itself.

For a checkout installed with `--checkout`, keep it on a branch. Updates stop before pulling if the wrapper names
one checkout but runs another, or if the checkout is detached at a release tag. For a custom bin directory, use the
absolute path to its `superego` wrapper over SSH, or set `SUPEREGO_BIN` in the remote environment for `via`.

#### One-time upgrade from v0.17.0

Do not use automatic updates for these two cases. The old updater passes the same flags as a deliberate manual
install, so even a newly pulled installer cannot tell the difference:

- **SSH with a custom `--checkout` wrapper:** the v0.17.0 app or CLI starting the update passes `--checkout` without
  the wrapper directory. If `SUPEREGO_BIN` is unset there, it can overwrite an unrelated `~/.local/bin/superego`.
  Upgrade the initiating app or CLI first, or update the remote checkout by hand as below.
- **`via` with a `--checkout` install detached at a release tag:** the remote v0.17.0 CLI checks out the newest tag
  and passes `--release`, which can switch a Mac to the app. Updating the initiating client alone does not fix this.

To migrate by hand, wait for agents to finish. On the remote machine, verify the intended checkout and wrapper,
switch the checkout to the branch you want to follow if detached, then run `git pull --ff-only` there. Once the
checkout has the updated CLI, run `SUPEREGO_BIN="$HOME/custom-bin" scripts/install-machine.sh --checkout` there,
substituting the actual wrapper directory (`$HOME/.local/bin` by default). This explicitly takes over the service
and daemon. A matching v0.17.0 `via` install already on a branch can update without this step: the new installer
preserves its marker but won't replace a foreign service or daemon without an explicit `--checkout`.

### Log in

ssh runs without a terminal, sharing one connection per host. A host that wants a password, a code or a hardware key
shows as "needs login": run `superego machines login <machine>` (or Log in in Settings → Manage machines…). The connection
then lasts four hours. A changed or unknown host key shows ssh's message; Trust this machine accepts a reinstalled one
at the same address.

### Keep the daemon running

```sh
superego daemon install    # on the machine: a systemd user unit (with lingering) or a launchd agent
```

It refuses to replace another install's service or running daemon unless given `--replace` (or a yes in a terminal),
and while agents work in that daemon unless given `--now` too. Replacing writes this install's service over the other's,
stops the other's daemon, waits up to a minute for it to exit, and starts this one's; it fails if the old daemon is still
running.

It then outlives logouts and reboots; Settings → Manage machines… warns when a remote daemon won't ("Stops at logout
and reboot"). Under a service,
`superego daemon stop` stays stopped until the next connection. A service has no ssh agent, so that daemon's own links
to other machines may need `superego machines login <machine>` there.

### Your shell's environment

However it was started (the Dock, a service, ssh), the daemon reads your login shell's environment as it starts
(as `$SHELL -ilc` sees it), so what `~/.zshrc` exports reaches agents' commands, processes, MCP servers and providers: the
`PATH` mise or Homebrew set, `NPM_CONFIG_REGISTRY`, API keys. What the daemon was started with wins; the `PATH` is the
shell's, then the daemon's. A startup file can skip slow parts while `SUPEREGO_RESOLVING_ENVIRONMENT=1`. If the shell
can't be read, the machine's row in Settings → Manage machines… says why, and the daemon goes on without it. A restart
reads it afresh.

The daemon reads the providers' own variables (`ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, …) when Settings stores no key.
A restart also adds the environment of the shell asking for it. Where keys are sealed per boot (a
[workbox](https://github.com/githubnext/workboxes)), restart from a terminal on the box after each boot:
`box run superego daemon restart`.

## Agents on other machines

An agent's thread tools take a `machine`; a thread started there belongs to that machine. Each daemon reaches the
machines in its own `~/.superego/machines.json`. An agent whose window is on another computer is told that its
`localhost` isn't yours.

### A lead's lanes on another machine

A lead can run a lane on a machine its own reaches over ssh: `lane_start` with `machine: 'workbox'`, say. The lane
works in the project's checkout there (add one with `superego project path add <dir> -m workbox`), always in a worktree
(`worktree: false` is refused there) that starts from this machine's `main` as it is now, committed but unpushed: the
lead copies it there as `refs/superego/mirrors/<this machine's id>/main`, and again whenever main moves. The ref is
named by the machine's id, not its name (Settings → Remote & Access → This machine → Name), so renaming this machine doesn't move it from
under lanes at work, and no name can clash with a remote of that checkout (`origin`) or another machine's copy.

- The lead hears from it as from a lane here: when it finishes, fails or asks something, at once, and after this
  machine slept as soon as it's back; told once, even if the lead's daemon stops or a tick fails between noticing and
  telling. A machine out of reach for two minutes is said once, and once it's back (with the next report, not waking
  the lead for that alone); a shorter blip, such as a laptop waking before its links are back, isn't said at all. Its
  lanes aren't counted stalled meanwhile.
- Write to it there yourself and it's yours: the lead is told once, and hears no more of it.
- A lane whose lead hasn't read it for three days (the lead archived, or its machine gone for good) is let go: an
  ordinary thread there, unread once it finishes, until its lead reads it again.
- `lane_send`, `lane_read`, `lane_list` and `lane_archive` reach it there. Archiving removes its worktree, and its
  branch once landed. Archived there (or from the board) with work not landed, the lead is told, with its branch, and
  the board keeps it ("archived, not merged") until it's unarchived and landed, or let go with `lane_archive`.
- It doesn't merge: it rebases onto that copy of main once, right before it reports, runs the checks there, commits
  and reports. The lead lands it with `lane_land`, which fetches its branch and fast-forwards main in the main checkout
  here (the first `git worktree list` names). If main moved past it meanwhile, its branch is rebased onto main here,
  in a scratch worktree, and landed so; its branch there counts as merged, and archiving deletes it. Only a rebase that
  conflicts sends the lane back, the files named, and nothing moves. Nothing lands while the lane has uncommitted work, or while the main checkout is on another branch (main isn't
  mirrored then either) or has uncommitted changes to files the branch changes. On the board, a lane there that's done with work to land has Land (l),
  which does the same and tells the lead.
- The board draws lanes there as rows, the machine's chip after the title. A lane whose machine is out of reach stays,
  muted, saying since when.
- A project can name the machine its lanes run on (Project settings → Lanes run on): the lead starts them there
  unless it names another, or `machine: 'here'`. Once lanes may no longer run on that machine, lanes start here.
- The lane cap is each machine's. Settings → Agents & Profiles → Lanes may run on limits which machines take
  lanes (every machine this one reaches, unless set).
- Machines reached through a command (`via`) don't take lanes yet: git needs ssh to reach their checkout. An ssh
  target with a port (`ssh://box:2222`) or an IPv6 address works too.
- Machines are told apart by the id in their data folder (`machine-id`). A machine whose data folder was copied from
  another (a cloned VM, a restored backup) is refused until it has its own: delete `machine-id` there and restart its
  daemon.

### localhost on another machine

A Browser pane at `localhost:<port>` on another machine loads that machine's page. The app listens on the same port
here (another if it's taken; the pane's header says) and forwards each connection. Cookies and redirects work as they
would there, and your own browser here reaches the forward too, while the app runs.

Doesn't work: a page calling another of the machine's ports (open that one too), absolute links to a port that was
taken here, anything reaching the machine from outside (webhooks, OAuth callbacks to a public address), and a browser
on Web access.

### Profiles from other machines

Another machine's profile UI runs in your window only once you allow it, for exactly the files received; any change
asks again. Until then its threads work without it, and a notice over the message box offers Allow. Allowed, it has
the window's full authority over every machine.

```sh
superego profile allow-ui <name> -m <machine>   # or Allow on the notice; Settings → Manage machines… lists them, with Revoke
```

In a browser on Web access (and the iPhone app), Allow works the same: the machine serving the page keeps what that
browser allowed, for its paired device alone; unpairing the device forgets it. The command line allows for the desktop
app's windows only.

A data view (blocks from a daemon half) runs no code in the window and needs no allowing; its buttons still run that
machine's actions.

## Projects on several machines

A project is the same project on every machine that has it, by its id; each machine keeps its own copy, with its own
paths (`superego project -m <machine>`). A rename, an icon (an image too) or a setting changes it on every connected
machine that has it; one that was off catches up when it's reached again, and the newer change wins.

A checkout on another machine joins a project by itself when:

- its repository commits a `.superego/project.json`: the same `id`, wherever it's checked out;
- else its `origin` is exactly the project's remote (`git@github.com:acme/web.git` and
  `https://github.com/acme/web` are the same). A fork, another owner's, never matches. A checkout joins once a thread
  has worked in it there; two projects made apart with one remote become the one made first.

Undo a join by remote with
`superego project unjoin <project> -m <machine>`: the checkout is in no project again (or its own project again, if it was one), and stays apart.

Add a path on another machine yourself:

```sh
superego project path add ~/dev/acme -m workbox    # this folder's project, at ~/dev/acme on workbox
```

The daemon that reaches the other machines (the one on your computer) keeps them in step, also with no window open.

## In a browser or on a phone

Settings → Remote & Access → Web access serves the app on this computer, or over Tailscale at `https://<machine>.<tailnet>.ts.net`
(Tailscale 1.94 or later; the daemon sets up `tailscale serve`). Then **Pair a device**: scan the QR code or open the
link on it, within 5 minutes. A page saved to a phone's home screen has its own cookies, so it asks for the code shown
beside the link.

Over Tailscale, a device logged in as you can skip the code: it's listed as waiting, and gets in once you approve it
from a device already in.

```sh
superego web pair                 # a link, a QR code and a code
superego web devices              # rename, approve or revoke them in Settings → Remote & Access too
superego web approve <device>
```

Revoking closes a device's connections at once; one unused for 90 days is forgotten. Connected, on the same page,
lists who is connected now: windows, browsers, command lines, other machines' daemons.

A browser shows every machine the serving daemon reaches; adding, removing, logging in to and updating machines stay in
the desktop app.

On a phone the window is laid out for a finger ([How the window is put together](interface.md#on-a-phone)). Swipe
between the thread and its panes. A desktop browser notifies once you allow it; a phone's browser doesn't yet.

## Storage

Settings → Remote & Access → Storage shows what a machine's data folder holds (the database, attachments, Canvas
images, archived threads' files, worktrees) and cleans up: archived threads' files, leftover worktrees (one with
uncommitted changes only once you confirm), and compacting the database.
