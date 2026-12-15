# Getting started

## Install

On Apple Silicon Macs and Linux desktops (x64 or arm64), run:

```bash
curl -fsSL https://githubnext.github.io/superego/install.sh | bash
```

Open `Superego.app` or `Superego-linux-<arch>.AppImage` in `~/Applications`. The installer checks the latest
release’s SHA-256 and signature. It won’t open or replace the app, change your checkout, or install a service or
command. On Linux it needs Python 3 and either minisign or OpenSSL 3 or newer. If the Linux files aren’t ready
yet, try again after the release build finishes.

### Superego on macOS

On Apple Silicon you can also use Homebrew:

```bash
brew install --cask mikker/tap/superego
```

Or download `Superego-<version>-mac-arm64.zip` (older releases: `Superego-<version>-arm64.zip`) from
[the latest release](https://github.com/githubnext/superego/releases/latest), unzip it and move Superego to
Applications. It updates itself after that.

### Superego on Linux

To install by hand, download `Superego-linux-x64.AppImage` (or `-arm64`), make it executable and run it (it needs FUSE, which
most desktops have: on Ubuntu, `sudo apt install fuse3`). Keep it in a folder you can write to, like your home folder:
it updates itself in place. Or, without FUSE, unpack the `.tar.gz` and run `superego` in it, which doesn't update
itself: download the next release when it's out.

An AppImage doesn't add itself to your desktop's app launcher. To launch it from there (and have the dock group its
windows under its icon), add it with [AppImageLauncher](https://github.com/TheAssassin/AppImageLauncher) or
[Gear Lever](https://flathub.org/apps/it.mijorus.gearlever).

One Superego runs a computer's daemon. If another (a checkout, another copy of the app) runs it, its service or the
`superego` command, the sidebar's foot says so: Use this app switches them over (asking first while agents work),
Leave it keeps them.

### Superego on Windows (WSL)

On Windows, Superego runs as the Linux app inside WSL, its windows on your desktop. One command sets it all up: open
PowerShell (Start → type PowerShell) and run

```powershell
irm https://github.com/githubnext/superego/releases/latest/download/install-wsl.ps1 | iex
```

It needs Windows 11, or Windows 10 21H2 or later, and:

- **Virtualization on** in the PC's firmware (BIOS/UEFI), which WSL needs. If it's off, the script says so and how to
  turn it on (a restart into the firmware settings, "SVM Mode" on AMD, "Intel Virtualization Technology" on Intel),
  and stops. Some games' anti-cheat and some drivers behave differently with it on.
- **WSL**: if it isn't there, the script installs it (Windows may ask for permission) and asks you to restart. After
  you sign in again it carries on by itself; if it doesn't, run the command again.

Then it makes a WSL distribution of Superego's own, `superego` (Ubuntu 24.04, with a Linux user named after yours,
which uses `sudo` without a password), installs what the app needs in it and the newest release's AppImage (checked
against the release's signature), puts the `superego` command in `~/.local/bin`, and adds Superego to the Start menu.
Then it opens Superego. Next time, open it from the Start menu; it updates itself like any AppImage.

- **Run the command again** to repair or update everything it set up; it skips what's done.
- **A terminal in it:** `wsl -d superego`. Keep your projects there (`\\wsl.localhost\superego\home\<you>` in
  Explorer): folders on `C:` are slow from Linux.
- **To uninstall**, which removes the distribution and everything in it (your threads and settings, and any projects
  you keep there) after asking:

  ```powershell
  & ([scriptblock]::Create((irm https://github.com/githubnext/superego/releases/latest/download/install-wsl.ps1))) -Uninstall
  ```

Saved as a file, the script takes `-Uninstall`, `-NoLaunch`, `-Distro <name>` and `-AppImage <file or URL>` (a build to
try, installed without checking its signature): `powershell -ExecutionPolicy Bypass -File install-wsl.ps1 -NoLaunch`.

Under WSL, Windows shows no tray icon for Linux apps (closing the last window quits), and on two screens at different
scales the app keeps the main screen's.

## Set up a model

The first window opens on model setup. If the computer already has a working model (a key in your environment, say),
setup sends it a test request and is done once it answers, or says why it didn't. Otherwise it lists what it found:

- an API key in your environment or shell startup files (`OPENAI_API_KEY` in `~/.zshrc`);
- Ollama or LM Studio at its default address;
- Claude Code, installed and signed in (experimental). Choosing it makes Claude Code the default for new threads, on a
  profile named `claude`, unless you picked a default profile, or the project has one. Not signed in yet: run `claude`, then
  `/login`, and choose Check again.

Or connect another way:

| Choose | Needs |
|---|---|
| Sign in with ChatGPT, GitHub Copilot or OpenRouter | your browser. For GitHub Enterprise, choose Signing in to GitHub Enterprise? and enter its address |
| Paste an API key | a key, or a shell line like `export OPENAI_API_KEY="sk-…"`. It's tested before it's saved. A Claude subscription token (`sk-ant-oat…`) isn't an API key |
| A local model server | its address, speaking the OpenAI API (`localhost:11434`) |
| More providers | Amazon Bedrock, Google Vertex AI, Azure, the rest, or an OpenAI-compatible endpoint of your own |

Once a provider works, its recommended model becomes the default. Star the models you use most: they come first in
every model menu.

Below the model, setup introduces the Superego agent, which builds tools, panes and boards for you (Open Superego, or
the Superego row at the foot of the sidebar), and the extensions to start with: Core, the few a newcomer needs, or
Full, all of them; the experimental ones (Claude Agent, Antigravity) are switched apart. Change them later in
Settings → Extensions & MCP.

To open setup again: Set up models… in Settings → Models & Providers, or in `⌘K`. A message that can't be sent for
want of a model offers it too.

### On another machine

Each machine has its own providers. Pick it in Settings, then Set up models… on its Models & Providers page; or pick
the machine at the top of setup. Browser sign-in works the same; if the browser doesn't come back, open Browser didn't come back? and
paste the address it ended on.

## Your first thread

New thread (`⌘N`): pick a project (or Any folder… for anywhere else), say what to work on, and if you like a
profile and a model. The daemon runs the thread, so it keeps working when you close the window or quit. The sidebar
shows each thread's status; `⌘U` lists what finished, failed or needs you.

In a git repository, tick In a worktree of its own to work on a new branch, apart from your checkout.

To make a folder a project, choose + at the top of the sidebar (New project): a name, an icon and the folder. Before
you have any, the sidebar lists the folders you've used, each with Make it a project. A project's row opens its
page, its conversation the first line there; the conversation can split bigger work into threads of its own ([Overview](overview.md#projects)).

## Next

- [Overview](overview.md): projects, threads, panes, the Superego agent and the keys.
- [Machines](machines.md): other computers, and the app on a phone.
- [The command](../packages/cli/skill/cli.md): `superego` in a terminal.
- [Profiles](../packages/cli/skill/profiles.md): an agent as files.
- [Claude Agent and Antigravity](claude-agent.md): threads on your own Claude Code or Antigravity CLI.
